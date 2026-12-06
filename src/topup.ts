import { ApiError } from './http.js'
import type { RelayClient } from './account.js'

/**
 * 站内充值(new-api 的易支付通道)。
 *
 * 站点自己画二维码的方式是:收银台页把 info(一段 base64 JSON)里的 url
 * 交给 https://z-pay.cn/qrcode/<encodeURIComponent(btoa(url))>.jpg 生成图片。
 * 我们照同样的算法在服务端先把这张图的地址算出来,前端直接 <img> 即可,
 * 不需要在插件里塞二维码库,也不需要把收银台页面嵌 iframe(它禁止被嵌)。
 */

export interface TopupMethod {
  type: string
  name: string
}

export interface TopupConfig {
  enabled: boolean
  methods: TopupMethod[]
  /** 站点预设的充值金额(单位与站点钱包页一致,本站是人民币元) */
  amounts: number[]
  minTopup: number
  discount: Record<string, number>
}

export interface TopupOrder {
  amount: number
  method: string
  /** 站点订单号,用于轮询支付结果 */
  tradeNo: string
  /** 实付金额(站点算好的,含折扣) */
  money: number
  /** 收银台地址:万一算不出二维码,让用户点这个 */
  cashierUrl: string
  /** 二维码图片地址(z-pay 生成) */
  qrUrl?: string
  /** 二维码里真正编码的支付地址 */
  payUrl?: string
}

const INFO_TTL_MS = 60_000
let infoCache: { at: number; base: string; cfg: TopupConfig } | null = null

/** 这些支付方式是「跳转到服务商的托管收银台」,站点 /api/user/pay 不接,不能在我们的二维码里用 */
const HOSTED_CHECKOUT_METHODS = new Set(['stripe', 'creem', 'waffo', 'waffo_pancake'])

/** 站点充值配置(带 60s 缓存,面板轮询不会把站点打爆) */
export async function loadTopupConfig(
  client: RelayClient,
  baseURL: string,
  force = false,
): Promise<TopupConfig> {
  if (!force && infoCache && infoCache.base === baseURL && Date.now() - infoCache.at < INFO_TTL_MS) {
    return infoCache.cfg
  }
  const raw = (await client.topupInfo()) ?? {}
  const methods: TopupMethod[] = []
  for (const item of Array.isArray(raw.pay_methods) ? raw.pay_methods : []) {
    const type = String(item?.type ?? '').trim()
    if (!type || HOSTED_CHECKOUT_METHODS.has(type)) continue
    methods.push({ type, name: String(item?.name ?? type) })
  }
  const amounts: number[] = []
  for (const item of Array.isArray(raw.amount_options) ? raw.amount_options : []) {
    const value = Number(item)
    if (Number.isFinite(value) && value > 0) amounts.push(value)
  }
  const minRaw = Number(raw.min_topup)
  const cfg: TopupConfig = {
    enabled: Boolean(raw.enable_online_topup) && methods.length > 0,
    methods,
    amounts,
    minTopup: Number.isFinite(minRaw) && minRaw > 0 ? minRaw : 0,
    discount: raw.discount && typeof raw.discount === 'object' ? (raw.discount as Record<string, number>) : {},
  }
  infoCache = { at: Date.now(), base: baseURL, cfg }
  return cfg
}

/** 收银台地址 = 站点给的 url + 带签名的表单参数 */
export function buildCashierUrl(url: string, params: Record<string, unknown>): string {
  const query = Object.entries(params)
    .filter(([, value]) => value !== undefined && value !== null)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`)
    .join('&')
  if (!query) return url
  return url + (url.includes('?') ? '&' : '?') + query
}

/** 从收银台 URL 的 info 参数里解出真正要扫的支付地址 */
export function payUrlFromCashier(cashierUrl: string): string | undefined {
  let raw = ''
  try {
    const parsed = new URL(cashierUrl)
    raw = parsed.searchParams.get('info') ?? ''
  } catch {
    const at = cashierUrl.indexOf('info=')
    if (at < 0) return undefined
    raw = cashierUrl.slice(at + 5).split('&')[0]
  }
  if (!raw) return undefined
  try {
    const decoded = JSON.parse(Buffer.from(raw, 'base64').toString('utf8'))
    const url = typeof decoded?.url === 'string' ? decoded.url : ''
    const alt = typeof decoded?.url2 === 'string' ? decoded.url2 : ''
    return url || alt || undefined
  } catch {
    return undefined
  }
}

/** 二维码图片地址:和收银台自己画的完全一致 */
export function qrImageFor(payUrl: string): string {
  const base64 = Buffer.from(payUrl, 'utf8').toString('base64')
  return 'https://z-pay.cn/qrcode/' + encodeURIComponent(base64) + '.jpg'
}

/** 跟 3~5 次 302,拿到收银台最终地址(二维码就藏在这个地址的 info 参数里) */
async function followRedirects(url: string, timeoutMs: number, maxHops = 6): Promise<string> {
  let current = url
  for (let hop = 0; hop < maxHops; hop++) {
    let res: Response
    try {
      res = await fetch(current, {
        method: 'GET',
        redirect: 'manual',
        headers: { 'user-agent': 'Mozilla/5.0 (meet2ai-dsh-plugin)' },
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (e) {
      throw new ApiError(`连不上支付网关: ${e instanceof Error ? e.message : String(e)}`, 502)
    }
    const location = res.headers.get('location')
    if (res.status >= 300 && res.status < 400 && location) {
      try {
        current = new URL(location, current).toString()
      } catch {
        return current
      }
      continue
    }
    return current
  }
  return current
}

/**
 * 下单 + 算二维码。
 * 站点会先把订单写进数据库(pending),用户扫码支付后由站点的回调把额度加上。
 */
export async function createTopup(input: {
  client: RelayClient
  baseURL: string
  amount: number
  method: string
  timeoutMs?: number
}): Promise<TopupOrder> {
  const { client, baseURL, amount, method } = input
  const timeoutMs = input.timeoutMs ?? 15_000

  const cfg = await loadTopupConfig(client, baseURL, true)
  if (!cfg.enabled) throw new ApiError('站长还没有开启在线充值,请到站点钱包页看看其它充值方式', 400)
  if (!cfg.methods.some((m) => m.type === method)) throw new ApiError('这个支付方式站点已经关闭了,换一个再试', 400)
  if (cfg.minTopup > 0 && amount < cfg.minTopup) {
    throw new ApiError(`站点最低充 ${cfg.minTopup},请选更大的金额`, 400)
  }

  const pay = await client.createPay(amount, method)
  const cashierUrl = buildCashierUrl(pay.url, pay.params)
  const finalUrl = await followRedirects(cashierUrl, timeoutMs)
  const payUrl = payUrlFromCashier(finalUrl)
  const money = Number(pay.params?.money)
  const order: TopupOrder = {
    amount,
    method,
    tradeNo: String(pay.params?.out_trade_no ?? ''),
    money: Number.isFinite(money) ? money : amount,
    cashierUrl,
  }
  if (payUrl) {
    order.payUrl = payUrl
    order.qrUrl = qrImageFor(payUrl)
  }
  return order
}

/** 查这笔订单现在什么状态(站点:GET /api/user/topup/self&keyword=<tradeNo>) */
export async function readTopupStatus(
  client: RelayClient,
  tradeNo: string,
): Promise<{ status: string; paid: boolean; order?: any }> {
  if (!tradeNo) return { status: 'unknown', paid: false }
  const orders = await client.topupOrders(50)
  const hit = orders.find((item) => String(item?.trade_no ?? '') === tradeNo)
  if (!hit) return { status: 'pending', paid: false }
  const status = String(hit?.status ?? '')
  return { status, paid: status === 'success', order: hit }
}
