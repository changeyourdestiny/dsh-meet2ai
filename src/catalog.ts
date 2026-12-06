import type { LlmModelInfo } from '@deepseek-ai/dsh-llm'
import { apiJson } from './http.js'
import { formatRatio } from './ratios.js'

/**
 * 模型目录:直接问站点 `GET /v1/models`(带用户的 Key 请求,站点只会返回
 * 这个 Key 所属分组能用的模型),不在插件里写死清单 —— 站长在后台上新模型,
 * 用户刷新一下就能看到,不用等插件发版。
 */

/** 目录缓存时长:模型选择器会被反复调用,避免每次都打接口 */
const CACHE_MS = 5 * 60_000

/** 明显不是对话模型的 id(生图/向量/语音/视频/审核),不放进 DSH 的模型选择器 */
const NOT_CHAT =
  /(?:^|[-_/.])(embed|embedding|embeddings|rerank|moderation|tts|whisper|transcribe|transcription|speech|audio|realtime|dall-e|dalle|image|images|imagen|midjourney|mj|flux|stable-diffusion|sdxl|seedream|video|sora|veo|kling|runway|upscale|paint)(?:$|[-_/.])/i

export interface CatalogEntry {
  id: string
  /** 站点给的归属方,仅用于展示;多数中转站为空 */
  ownedBy?: string
}

interface CacheEntry {
  key: string
  at: number
  models: CatalogEntry[]
}

let cache: CacheEntry | null = null

/** 判断一个 id 是否像对话模型:排除生图/向量/语音这类 DSH 对话流装不下的模型 */
export function isChatModel(id: string): boolean {
  const value = String(id ?? '').trim()
  if (!value) return false
  return !NOT_CHAT.test(value)
}

/** 把站点返回体整理成模型清单,去重并保持站点给的顺序(站点按热度排好) */
export function parseModels(payload: any): CatalogEntry[] {
  const list = Array.isArray(payload?.data) ? payload.data : Array.isArray(payload) ? payload : []
  const out: CatalogEntry[] = []
  const seen = new Set<string>()
  for (const item of list) {
    const id = typeof item === 'string' ? item : String(item?.id ?? '')
    if (!isChatModel(id) || seen.has(id)) continue
    seen.add(id)
    const ownedBy = typeof item?.owned_by === 'string' ? item.owned_by : undefined
    out.push(ownedBy ? { id, ownedBy } : { id })
  }
  return out
}

/**
 * 读取模型目录:带 Key 请求 /v1/models,结果缓存 5 分钟。
 * 传 force 时忽略缓存(面板上的「刷新」按钮)。
 */
export async function loadCatalog(
  baseURL: string,
  apiKey: string,
  opts: { timeoutMs?: number; force?: boolean } = {},
): Promise<CatalogEntry[]> {
  const cacheKey = `${baseURL}|${apiKey.slice(-8)}`
  if (!opts.force && cache && cache.key === cacheKey && Date.now() - cache.at < CACHE_MS) {
    return cache.models
  }
  const payload = await apiJson(baseURL, '/v1/models', {
    key: apiKey,
    timeoutMs: opts.timeoutMs ?? 20_000,
  })
  const models = parseModels(payload)
  cache = { key: cacheKey, at: Date.now(), models }
  return models
}

/** 面板/工具用:上一次成功读到的目录(没有就是空) */
export function cachedCatalog(baseURL: string, apiKey: string): CatalogEntry[] {
  const cacheKey = `${baseURL}|${apiKey.slice(-8)}`
  return cache && cache.key === cacheKey ? cache.models : []
}

/** 清缓存(换了 Key 或站点加了模型时) */
export function clearCatalogCache(): void {
  cache = null
}

/** 模型目录 → DSH 的模型信息(provider 路由固定由适配器给定) */
/**
 * 模型目录 → DSH 的模型信息。传了分组倍率就在模型名后面挂一个 ×倍率 角标,
 * 选择器里能直接看到这个分组的价格倍数(倍率取的是站点给当前账号算的实际值)。
 */
export function toLlmModels(provider: string, models: CatalogEntry[], ratio?: number): LlmModelInfo[] {
  const badge = typeof ratio === 'number' && Number.isFinite(ratio)
    ? { text: formatRatio(ratio), tone: 'neutral' as const }
    : undefined
  return models.map((m) => {
    const info: LlmModelInfo = { provider, id: m.id, name: m.id }
    // badge 是 DSH 0.2.2 起才有的字段:老宿主的类型里没有,运行时给了也不会报错(会被忽略)
    if (badge) (info as LlmModelInfo & { badge?: typeof badge }).badge = badge
    return info
  })
}

/**
 * 上下文窗口与输出上限的估算。DSH 用它做上下文预算,
 * 估小了只是提前压缩,估大了会撞上游报错,所以这里只给保守值。
 */
export function modelLimits(id: string): { contextWindow: number; maxTokens: number } {
  const s = String(id ?? '').toLowerCase()
  if (/gemini|gemma/.test(s)) return { contextWindow: 1_000_000, maxTokens: 8_192 }
  if (/claude/.test(s)) return { contextWindow: 200_000, maxTokens: 8_192 }
  if (/kimi|moonshot/.test(s)) return { contextWindow: 200_000, maxTokens: 8_192 }
  return { contextWindow: 200_000, maxTokens: 8_192 }
}
