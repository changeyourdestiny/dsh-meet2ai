import { ApiError, apiJson } from './http.js'

/**
 * 余额与用量。中转站是 New API 系,兼容 OpenAI 的账单接口:
 *   GET /v1/dashboard/billing/subscription → 剩余额度(美元)
 *   GET /v1/dashboard/billing/usage         → 区间内已消耗(美分)
 * 站点关掉账单接口时降级为「不支持」,面板只给跳转链接,不影响对话。
 */
export interface QuotaInfo {
  /** 站点是否支持账单接口 */
  supported: boolean
  /** 剩余额度(美元);不限额时见 unlimited */
  remainUsd?: number
  /** 区间内已消耗(美元) */
  usedUsd?: number
  /** 令牌不限额(站点返回极大值) */
  unlimited?: boolean
  /** 统计区间天数 */
  windowDays?: number
  /** 不支持或读取失败时的原因 */
  note?: string
}

const UNLIMITED_THRESHOLD = 1_000_000

function ymd(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/** 读余额与近 N 天用量;任何一步失败都不抛给 UI,只降低 supported */
export async function getQuota(
  baseURL: string,
  apiKey: string,
  opts: { timeoutMs?: number; windowDays?: number } = {},
): Promise<QuotaInfo> {
  const timeoutMs = opts.timeoutMs ?? 20_000
  const windowDays = opts.windowDays ?? 30
  let sub: any
  try {
    sub = await apiJson(baseURL, '/v1/dashboard/billing/subscription', { key: apiKey, timeoutMs })
  } catch (e) {
    if (e instanceof ApiError) {
      return { supported: false, note: `站点未开放账单接口(HTTP ${e.status}),余额请在站点查看` }
    }
    return { supported: false, note: e instanceof Error ? e.message : String(e) }
  }

  const hard = Number(sub?.hard_limit_usd ?? sub?.soft_limit_usd ?? NaN)
  if (!Number.isFinite(hard)) {
    return { supported: false, note: '站点账单接口未返回额度字段,余额请在站点查看' }
  }

  let usedUsd: number | undefined
  try {
    const end = new Date()
    const start = new Date(end.getTime() - windowDays * 86400_000)
    const usage = await apiJson(
      baseURL,
      `/v1/dashboard/billing/usage?start_date=${ymd(start)}&end_date=${ymd(end)}`,
      { key: apiKey, timeoutMs },
    )
    const cents = Number(usage?.total_usage ?? usage?.totalUsage ?? NaN)
    if (Number.isFinite(cents)) usedUsd = cents / 100
  } catch {
    // 用量读不到只影响显示,余额仍然有效
  }

  if (hard >= UNLIMITED_THRESHOLD) {
    return { supported: true, unlimited: true, usedUsd, windowDays }
  }
  return {
    supported: true,
    remainUsd: Math.max(0, hard),
    usedUsd,
    windowDays,
  }
}

/** 美元金额格式化:面板与工具文案共用 */
export function formatUsd(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return '—'
  if (value >= 1000) return '$' + value.toFixed(0)
  if (value >= 1) return '$' + value.toFixed(2)
  return '$' + value.toFixed(4)
}
