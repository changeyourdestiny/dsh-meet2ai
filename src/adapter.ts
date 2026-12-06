import {
  LlmAdapter,
  LlmError,
  ToolCallId,
  attributionHeaders,
  type ContentBlock,
  type FinishReason,
  type GenerateOptions,
  type LlmModelInfo,
  type LlmProviderInfo,
  type LlmResolvedModelInfo,
  type StreamChunk,
  type TokenUsage,
} from '@deepseek-ai/dsh-llm'
import { loadCatalog, modelLimits, toLlmModels } from './catalog.js'
import type { Meet2AiConfig } from './config.js'
import { errorCodeOf, errorMessageOf } from './http.js'
import type { KeyRing } from './keyring.js'
import { markQuotaError, markSessionUsed } from './signal.js'
import { getRatio } from './ratios.js'

/** 中转站 Chat Completions 端点(OpenAI 兼容) */
const CHAT_PATH = '/v1/chat/completions'

/** 可重试的状态码:上游排队/限流,等一会儿通常就好了 */
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504])

export const PROVIDER_ID = 'meet2ai'

/**
 * meet2ai 中转站适配器。一个实例对应站点上的一个分组(一组一把 Key),
 * DSH 的模型选择器里因此会看到「meet2ai · 分组名」。
 *
 * 请求映射:DSH 的对话消息 → OpenAI Chat Completions 流式请求;
 * 响应映射:SSE 事件流 → DSH 的 StreamChunk 块协议。
 */
export class Meet2AiAdapter extends LlmAdapter {
  constructor(
    private readonly config: Meet2AiConfig,
    private readonly keyring: KeyRing,
    /** 本实例负责的 provider id:meet2ai 或 meet2ai-2 */
    private readonly providerId: string,
  ) {
    super()
  }

  providerInfo(provider: string): LlmProviderInfo {
    const entry = this.keyring.find(provider) ?? this.keyring.find(this.providerId)
    const group = entry?.group ?? ''
    return { id: provider, name: group ? `meet2ai · ${group}` : 'meet2ai 中转站' }
  }

  /**
   * 模型列表来自站点 `/v1/models`:站点只返回这个 Key 的分组能用的模型,
   * 所以用户在模型选择器里看到的都是能直接跑的。没绑定 Key 时返回空,
   * 面板会告诉用户先去粘贴 Key。
   */
  async listModels(): Promise<LlmModelInfo[]> {
    const key = this.keyring.find(this.providerId)?.key ?? ''
    if (!key) return []
    try {
      const models = await loadCatalog(this.config.baseURL, key, {
        timeoutMs: this.config.requestTimeout * 1000,
      })
      const group = this.keyring.find(this.providerId)?.group ?? ''
      return toLlmModels(this.providerId, models, getRatio(group))
    } catch (e) {
      console.warn('[meet2ai] 读取模型目录失败', e instanceof Error ? e.message : e)
      return []
    }
  }

  /**
   * 站点上新模型时插件不用跟着发版:目录里没有的 id 也放行,
   * 只给保守的上下文/输出默认值。
   */
  async resolveModel(_provider: string, model: string): Promise<LlmResolvedModelInfo> {
    const id = String(model ?? '').trim()
    if (!id) throw new LlmError('模型 id 为空', 'NO_MODEL')
    const limits = modelLimits(id)
    return {
      provider: this.providerId,
      id,
      name: id,
      context: { contextWindow: limits.contextWindow },
      defaultMaxTokens: limits.maxTokens,
    }
  }

  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    // 记下这个会话确实用过中转站:余额提示只在这样的会话里显示
    markSessionUsed(options.sessionId)
    const key = this.keyring.require(this.providerId)
    const body = buildRequestBody(options)
    yield* this.requestStream(options, key, body)
  }

  /** 建流前的网络与状态码校验:把站点错误翻译成用户能照着做的提示 */
  private async openStream(
    options: GenerateOptions,
    key: string,
    body: Record<string, unknown>,
  ): Promise<Response> {
    const url = this.config.baseURL.replace(/\/+$/, '') + CHAT_PATH
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      authorization: `Bearer ${key}`,
      accept: 'text/event-stream',
      ...attributionHeaders(),
    }

    let res: Response
    try {
      res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: options.signal,
      })
    } catch (e) {
      if (options.signal?.aborted) throw new LlmError('请求已取消', 'ABORTED')
      throw new LlmError(
        `无法连接 meet2ai 站点: ${e instanceof Error ? e.message : String(e)}`,
        'NETWORK',
      )
    }

    if (!res.ok) {
      let raw = ''
      try {
        raw = (await res.text()).slice(0, 600)
      } catch {
        /* 忽略读取失败 */
      }
      let data: any = null
      try {
        data = raw ? JSON.parse(raw) : null
      } catch {
        data = null
      }
      const detail = errorMessageOf(data, raw.slice(0, 300))
      const code = errorCodeOf(data)
      const model = String(body.model ?? '')

      if (res.status === 401) {
        throw new LlmError(
          `API Key 无效或已被删除(${detail})。打开 DSH 设置 → meet2ai 面板,重新粘贴 Key。`,
          'AUTH',
          { status: 401 },
        )
      }
      if (res.status === 402 || /quota|额度|余额|insufficient/i.test(`${code} ${detail}`)) {
        markQuotaError()
        throw new LlmError(
          `meet2ai 额度不足(${detail})。点会话标题栏上的「余额」按钮就能扫码充值,不用离开 DSH。`,
          'QUOTA',
          { status: res.status },
        )
      }
      if (res.status === 403) {
        throw new LlmError(
          `当前 Key 无权调用模型 ${model}(${detail})。可能是这个模型不在你的分组里:在站点「令牌」页确认分组,或到设置 → meet2ai 面板点「刷新模型」后换个模型。`,
          'NO_MODEL',
          { status: 403 },
        )
      }
      if (RETRYABLE_STATUS.has(res.status)) {
        throw new LlmError(`meet2ai 暂时不可用(${res.status}): ${detail}`, 'BAD_GATEWAY', {
          status: res.status,
        })
      }
      throw new LlmError(`meet2ai 请求失败(${res.status}): ${detail}`, 'BAD_GATEWAY', {
        status: res.status,
      })
    }

    // 上游错误经常被网关以 200 + 普通 JSON(而非 SSE)返回,这里必须识破,
    // 否则前端会拿到一个没有任何 data: 行的流,只显示"已完成"却没有输出。
    const ctype = res.headers.get('content-type') ?? ''
    if (!ctype.includes('event-stream')) {
      let raw = ''
      try {
        raw = (await res.text()).slice(0, 600)
      } catch {
        /* 忽略读取失败 */
      }
      let data: any = null
      try {
        data = JSON.parse(raw)
      } catch {
        data = null
      }
      const detail = errorMessageOf(data, raw.slice(0, 300))
      throw new LlmError(`上游拒绝了这次请求:${detail}。换一个模型重试,或稍后再试。`, 'BAD_GATEWAY', {
        status: res.status,
      })
    }
    if (!res.body) {
      throw new LlmError('meet2ai 返回了空响应体', 'BAD_GATEWAY', { status: res.status })
    }
    return res
  }

  private async *requestStream(
    options: GenerateOptions,
    key: string,
    body: Record<string, unknown>,
  ): AsyncGenerator<StreamChunk> {
    // 429/5xx 多为"该模型瞬时排队",自动重试两轮即可吃掉大部分偶发失败
    let res: Response | null = null
    let lastError: LlmError | null = null
    const retryableCodes = ['BAD_GATEWAY', 'NETWORK']
    for (let attempt = 0; attempt < 3; attempt++) {
      if (options.signal?.aborted) {
        yield { type: 'finish', reason: { kind: 'aborted', failure: { message: '请求已取消', code: 'ABORTED' } } }
        return
      }
      try {
        res = await this.openStream(options, key, body)
        break
      } catch (e) {
        if (options.signal?.aborted) {
          yield { type: 'finish', reason: { kind: 'aborted', failure: { message: '请求已取消', code: 'ABORTED' } } }
          return
        }
        if (!(e instanceof LlmError) || !retryableCodes.includes(e.code)) throw e
        lastError = e
        if (attempt === 2) break
        const wait = attempt === 0 ? 800 : 2000
        console.warn(`[meet2ai] 上游失败,${wait / 1000} 秒后自动重试`, e.code)
        await new Promise((r) => setTimeout(r, wait))
      }
    }
    if (!res) {
      throw new LlmError(
        `${lastError?.message ?? '上游失败'} (已自动重试 2 次仍失败:通常是该模型上游资源紧张,等一分钟再试,或在模型选择器换一个模型)`,
        'BAD_GATEWAY',
        { status: (lastError as any)?.status },
      )
    }

    const bodyStream = res.body
    if (!bodyStream) throw new LlmError('meet2ai 返回了空响应体', 'BAD_GATEWAY', { status: res.status })
    const reader = bodyStream.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let nextBlockIndex = 0
    let textBlock: { index: number; parts: string[] } | null = null
    let reasoningBlock: { index: number; parts: string[] } | null = null
    const toolBlocks = new Map<number, { index: number; id: string; name: string; parts: string[] }>()
    let usage: TokenUsage | undefined
    let finishReason: string | undefined

    try {
      let streamEnded = false
      while (!streamEnded) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''
        for (const rawLine of lines) {
          const line = rawLine.trim()
          if (!line.startsWith('data:')) continue
          const payload = line.slice(5).trim()
          if (payload === '[DONE]') {
            streamEnded = true
            break
          }
          let evt: any
          try {
            evt = JSON.parse(payload)
          } catch {
            continue
          }
          // 网关用 SSE 帧转述上游错误时直接抛出来,别当成"空回复"吞掉
          if (evt && typeof evt === 'object' && evt.error) {
            const em = evt.error as any
            const text = String(em?.message ?? (typeof em === 'string' ? em : JSON.stringify(em)))
            const code = String(em?.code ?? '')
            if (/quota|额度|余额|insufficient/i.test(`${code} ${text}`)) {
              markQuotaError()
              throw new LlmError(
                `meet2ai 额度不足:${text.slice(0, 200)}。点会话标题栏上的「余额」按钮就能扫码充值,不用离开 DSH。`,
                'QUOTA',
                { status: res.status },
              )
            }
            throw new LlmError(`上游错误: ${text.slice(0, 300)}`, 'BAD_GATEWAY', { status: res.status })
          }
          if (!evt || !Array.isArray(evt.choices) || evt.choices.length === 0) {
            // 部分网关流式末尾会推 usage-only 帧
            if (evt?.usage) usage = mapUsage(evt.usage)
            continue
          }
          const choice = evt.choices[0]
          const delta = choice.delta ?? {}

          // 可见文本
          if (typeof delta.content === 'string' && delta.content.length > 0) {
            if (!textBlock) {
              const index = nextBlockIndex++
              textBlock = { index, parts: [] }
              yield { type: 'block-start', index, blockType: 'text' }
            }
            textBlock.parts.push(delta.content)
            yield { type: 'text-delta', index: textBlock.index, text: delta.content }
          }

          // 推理内容(DeepSeek / GLM / 部分推理模型用 reasoning_content)
          const reason =
            typeof delta.reasoning_content === 'string'
              ? delta.reasoning_content
              : typeof delta.reasoning === 'string'
                ? delta.reasoning
                : ''
          if (reason.length > 0) {
            if (!reasoningBlock) {
              const index = nextBlockIndex++
              reasoningBlock = { index, parts: [] }
              yield { type: 'block-start', index, blockType: 'reasoning' }
            }
            reasoningBlock.parts.push(reason)
            yield { type: 'reasoning-delta', index: reasoningBlock.index, text: reason }
          }

          // 工具调用
          if (Array.isArray(delta.tool_calls)) {
            for (const tc of delta.tool_calls) {
              if (!tc || typeof tc !== 'object') continue
              const callIndex = typeof tc.index === 'number' ? tc.index : 0
              let entry = toolBlocks.get(callIndex)
              if (!entry) {
                const index = nextBlockIndex++
                entry = { index, id: tc.id ?? '', name: tc.function?.name ?? '', parts: [] }
                toolBlocks.set(callIndex, entry)
                yield { type: 'block-start', index, blockType: 'tool-call' }
              }
              if (typeof tc.id === 'string' && tc.id) entry.id = tc.id
              if (typeof tc.function?.name === 'string' && tc.function.name) entry.name = tc.function.name
              const deltaArgs = tc.function?.arguments ?? ''
              if (typeof deltaArgs === 'string' && deltaArgs.length > 0) {
                entry.parts.push(deltaArgs)
                yield {
                  type: 'tool-call-delta',
                  index: entry.index,
                  id: ToolCallId(entry.id),
                  name: entry.name || undefined,
                  argumentsDelta: deltaArgs,
                }
              }
            }
          }

          // 流末尾 usage
          if (evt.usage) usage = mapUsage(evt.usage)

          // 结束原因
          if (choice.finish_reason) {
            finishReason = choice.finish_reason
            streamEnded = true
            break
          }
        }
      }
    } catch (e) {
      if (options.signal?.aborted) {
        yield { type: 'finish', reason: { kind: 'aborted', failure: { message: '请求已取消', code: 'ABORTED' } } }
        return
      }
      if (e instanceof LlmError) throw e
      throw new LlmError(
        `meet2ai 流式响应中断: ${e instanceof Error ? e.message : String(e)}`,
        'STREAM_ERROR',
      )
    } finally {
      try {
        reader.releaseLock()
      } catch {
        /* 已释放则忽略 */
      }
    }

    // 收尾:关闭所有未结束的输出块
    if (!textBlock && !reasoningBlock && toolBlocks.size === 0) {
      throw new LlmError(
        '上游返回了空回复(既没有文字也没有工具调用)。这个模型可能上游渠道异常或不在你的分组里,换一个模型重试。',
        'BAD_GATEWAY',
        { status: res.status },
      )
    }
    if (textBlock) {
      yield {
        type: 'block-end',
        index: textBlock.index,
        block: { type: 'text', text: textBlock.parts.join('') },
      }
    }
    if (reasoningBlock) {
      yield {
        type: 'block-end',
        index: reasoningBlock.index,
        block: { type: 'reasoning', text: reasoningBlock.parts.join('') },
      }
    }
    for (const entry of toolBlocks.values()) {
      yield {
        type: 'block-end',
        index: entry.index,
        block: { type: 'tool-call', id: ToolCallId(entry.id), name: entry.name, arguments: entry.parts.join('') },
      }
    }
    if (usage) yield { type: 'usage', usage }
    yield { type: 'finish', reason: mapFinishReason(finishReason) }
  }
}

/** DSH 对话消息 → OpenAI Chat Completions 请求体 */
export function buildRequestBody(options: GenerateOptions): Record<string, unknown> {
  const messages: Record<string, unknown>[] = []
  for (const msg of options.messages) {
    if (msg.role === 'system') {
      const text = contentToText(msg.content)
      if (text) messages.push({ role: 'system', content: text })
    } else if (msg.role === 'developer') {
      // developer 消息主要是工具增删标记;文本并入 system,兼容各网关
      const text = contentToText(msg.content)
      if (text) messages.push({ role: 'system', content: text })
    } else if (msg.role === 'user') {
      messages.push({ role: 'user', content: contentToText(msg.content) || '' })
    } else if (msg.role === 'assistant') {
      const text = contentToText(msg.content)
      const toolCalls = msg.content
        .filter((b): b is Extract<ContentBlock, { type: 'tool-call' }> => b.type === 'tool-call')
        .map((b) => ({ id: b.id, type: 'function', function: { name: b.name, arguments: b.arguments } }))
      const m: Record<string, unknown> = { role: 'assistant', content: text || null }
      if (toolCalls.length > 0) m.tool_calls = toolCalls
      messages.push(m)
    } else if (msg.role === 'tool') {
      messages.push({
        role: 'tool',
        tool_call_id: msg.toolCallId,
        content: contentToText(msg.content) || '',
      })
    }
  }

  const body: Record<string, unknown> = {
    model: options.model,
    messages,
    stream: true,
    // 中转站仅在 stream_options.include_usage=true 时返回流式 usage,
    // 站点据此按真实 prompt/completion tokens 扣费。
    stream_options: { include_usage: true },
  }
  if (typeof options.temperature === 'number') body.temperature = options.temperature
  if (typeof options.maxTokens === 'number') body.max_tokens = options.maxTokens
  if (options.stop && options.stop.length > 0) body.stop = options.stop
  if (options.tools && options.tools.length > 0) {
    body.tools = options.tools.map((t) => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }))
    body.tool_choice = 'auto'
  }
  return body
}

/** 内容块 → 纯文本(图片/文件按占位符处理,推理与工具块不回传) */
function contentToText(content: readonly ContentBlock[]): string {
  const parts: string[] = []
  for (const block of content) {
    switch (block.type) {
      case 'text':
        parts.push(block.text)
        break
      case 'image':
        parts.push('[图片]')
        break
      case 'file':
        parts.push('[文件]')
        break
      case 'reasoning':
      case 'tool-call':
      case 'tool-addition':
      case 'tool-removal':
        break
    }
  }
  return parts.join('\n')
}

/** 上游 usage → DSH TokenUsage(按 DSH 约定,缓存命中从输入中扣除) */
function mapUsage(u: any): TokenUsage {
  const promptTokens = typeof u.prompt_tokens === 'number' ? u.prompt_tokens : 0
  const completionTokens = typeof u.completion_tokens === 'number' ? u.completion_tokens : 0
  const cached = u.prompt_tokens_details?.cached_tokens
  const cacheReadTokens = typeof cached === 'number' && cached > 0 ? cached : undefined
  return {
    inputTokens: Math.max(0, promptTokens - (cacheReadTokens ?? 0)),
    outputTokens: completionTokens,
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
  }
}

/** OpenAI finish_reason → DSH FinishReason */
function mapFinishReason(reason: string | undefined): FinishReason {
  switch (reason) {
    case 'tool_calls':
    case 'function_call':
      return { kind: 'tool-calls' }
    case 'length':
      return { kind: 'max-tokens' }
    default:
      return { kind: 'stop' }
  }
}
