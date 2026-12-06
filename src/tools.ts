import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { RelayClient } from './account.js'
import { loadCatalog } from './catalog.js'
import type { KeyRing } from './keyring.js'
import { formatUsd, getQuota } from './quota.js'
import type { StoredState } from './store.js'

export interface RelayToolDeps {
  baseURL: string
  requestTimeoutMs: number
  keyring: KeyRing
  getState(): StoredState
  topupUrl: string
}

function textBlock(text: string): ContentBlock[] {
  return [{ type: 'text', text }]
}

/** 账号余额:有会话就用站点账号额度换算,没有就退回 OpenAI 账单接口 */
async function readQuota(deps: RelayToolDeps): Promise<{
  supported: boolean
  remainUsd?: number
  usedUsd?: number
  unlimited?: boolean
  note?: string
  windowDays?: number
}> {
  const state = deps.getState()
  if (state.session?.cookie) {
    try {
      const client = new RelayClient(
        deps.baseURL,
        deps.requestTimeoutMs,
        state.session.cookie,
        state.account?.id,
      )
      const self = await client.self()
      let unit = 500000
      try {
        const { apiJson } = await import('./http.js')
        const status = await apiJson(deps.baseURL, '/api/status', { timeoutMs: 8000 })
        const parsed = Number(status?.data?.quota_per_unit)
        if (Number.isFinite(parsed) && parsed > 0) unit = parsed
      } catch {
        // 用默认单位
      }
      if (typeof self.quota === 'number') {
        return {
          supported: true,
          remainUsd: self.quota / unit,
          usedUsd: typeof self.usedQuota === 'number' ? self.usedQuota / unit : undefined,
          windowDays: 0,
        }
      }
    } catch {
      // 会话失效就走下面的兜底
    }
  }
  const primary = deps.keyring.primary
  if (!primary) return { supported: false, note: '还没有可用的 Key' }
  return getQuota(deps.baseURL, primary.key, { timeoutMs: deps.requestTimeoutMs })
}

function quotaText(quota: {
  supported: boolean
  remainUsd?: number
  usedUsd?: number
  unlimited?: boolean
  note?: string
  windowDays?: number
}): string {
  if (!quota.supported) return `站点没有返回额度信息(${quota.note ?? '未知原因'}),余额请到站点查看。`
  const parts: string[] = []
  if (quota.unlimited) parts.push('当前账号不限额额度。')
  else parts.push(`剩余额度:${formatUsd(quota.remainUsd)}`)
  if (quota.usedUsd !== undefined) {
    parts.push(quota.windowDays ? `近 ${quota.windowDays} 天消耗:${formatUsd(quota.usedUsd)}` : `累计消耗:${formatUsd(quota.usedUsd)}`)
  }
  return parts.join(',')
}

/**
 * 注册给模型用的工具:查余额、查模型目录。
 * 用户在对话里说"我还剩多少额度""有没有 claude 模型"时可以直接查真实数据。
 */
export function createRelayTools(deps: RelayToolDeps) {
  const quota = defineTool({
    name: 'meet2ai_quota',
    description:
      '查询当前 meet2ai 中转站账号的余额与消耗,以及已接入的分组数量。' +
      '用户问"我还剩多少额度""余额还有多少""花了多少"时调用。',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          bound: { type: 'boolean' },
          remainUsd: { type: 'number' },
          usedUsd: { type: 'number' },
          unlimited: { type: 'boolean' },
          groupCount: { type: 'number' },
          topupUrl: { type: 'string' },
          msg: { type: 'string' },
        },
        additionalProperties: true,
      },
      render(_args, value) {
        if (!value.bound) {
          return textBlock(
            [
              '还没有接入 meet2ai,所以查不到额度。',
              '',
              '1. 打开 DSH 设置 → meet2ai 面板;',
              '2. 用邮箱注册新账号,或登录已有账号;',
              '3. 插件会自动按分组把 Key 建好,回来再问我额度就行。',
            ].join('\n'),
          )
        }
        if (!value.ok) return textBlock(`查询失败:${value.msg || '未知错误'}`)
        return textBlock(`${value.msg || ''}\n\n充值/续费:${value.topupUrl}`)
      },
    },
    async execute(): Promise<any> {
      if (deps.keyring.empty) {
        return { ok: true, bound: false, topupUrl: deps.topupUrl, msg: '未接入' }
      }
      const groupCount = deps.keyring.all.length
      try {
        const quota = await readQuota(deps)
        return {
          ok: true,
          bound: true,
          remainUsd: quota.remainUsd,
          usedUsd: quota.usedUsd,
          unlimited: quota.unlimited,
          groupCount,
          topupUrl: deps.topupUrl,
          msg: `${quotaText(quota)}${groupCount ? `,已接入 ${groupCount} 个分组` : ''}`,
        }
      } catch (e) {
        return { ok: false, bound: true, groupCount, topupUrl: deps.topupUrl, msg: String((e as Error)?.message ?? '') }
      }
    },
  })

  const models = defineTool({
    name: 'meet2ai_models',
    description:
      '列出当前接入分组里能用的模型(可按关键词过滤,例如 claude、gemini、deepseek)。' +
      '用户问"你有哪几个模型""有没有 claude 可用"时调用;不要凭记忆回答站点模型清单。',
    parameters: {
      keyword: {
        type: 'string',
        description: '可选的关键词过滤,不区分大小写,例如 claude / gpt / gemini / deepseek',
      },
      group: {
        type: 'string',
        description: '可选:只看某个分组(例如 常用GPT);不填则看第一个分组',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          bound: { type: 'boolean' },
          group: { type: 'string' },
          total: { type: 'number' },
          models: { type: 'array', items: { type: 'string' } },
          msg: { type: 'string' },
        },
        additionalProperties: true,
      },
      render(args, value) {
        if (!value.bound) return textBlock('还没有接入 meet2ai:请在 设置 → meet2ai 面板里注册或登录。')
        if (!value.ok) return textBlock(`读取模型清单失败:${value.msg || '未知错误'}`)
        const list = value.models ?? []
        const where = value.group ? `分组「${value.group}」` : '当前分组'
        if (!list.length) {
          return textBlock(`${where}里没有匹配"${String(args.keyword ?? '')}"的模型,该分组共 ${value.total ?? 0} 个模型。`)
        }
        return textBlock(`${where}可用 ${value.total ?? list.length} 个模型,匹配 ${list.length} 个:` + '\n' + list.join('、'))
      },
    },
    async execute(args): Promise<any> {
      if (deps.keyring.empty) return { ok: true, bound: false, total: 0, models: [], group: '', msg: '' }
      const want = String(args.group ?? '').trim()
      const entry = want ? deps.keyring.all.find((k) => k.group === want) : deps.keyring.primary
      if (!entry) {
        return {
          ok: false,
          bound: true,
          total: 0,
          models: [],
          group: want,
          msg: `没有叫「${want}」的分组。已接入:${deps.keyring.all.map((k) => k.group).filter(Boolean).join('、')}`,
        }
      }
      try {
        const list = await loadCatalog(deps.baseURL, entry.key, {
          timeoutMs: deps.requestTimeoutMs,
          force: true,
        })
        const keyword = String(args.keyword ?? '').trim().toLowerCase()
        const ids = list.map((m) => m.id)
        const matched = keyword ? ids.filter((id) => id.toLowerCase().includes(keyword)) : ids
        return { ok: true, bound: true, group: entry.group, total: ids.length, models: matched.slice(0, 80), msg: '' }
      } catch (e) {
        return { ok: false, bound: true, group: entry.group, total: 0, models: [], msg: String((e as Error)?.message ?? '') }
      }
    },
  })

  return [quota, models]
}
