import { ApiError, NetError, apiJson, errorCodeOf, errorMessageOf } from './http.js'
import { normalizeKey } from './keyring.js'

/**
 * 站点控制台(new-api)接口客户端。
 *
 * 对话用的是 sk- 令牌,而"注册 / 登录 / 建令牌 / 读分组"这套是控制台接口,
 * 鉴权靠登录后站点下发的 session Cookie。Node 的 fetch 不会自动存 Cookie,
 * 所以这里自己维护一个极简 Cookie 罐。
 */
export interface RelayUser {
  id?: number
  username?: string
  displayName?: string
  email?: string
  /** 站点上这个账号所属的分组,可能是逗号分隔的多个 */
  group?: string
  quota?: number
  usedQuota?: number
}

export interface SiteGroup {
  name: string
  desc?: string
  ratio?: number
}

export interface TokenSummary {
  id: number
  name: string
  group?: string
  key?: string
}

export class RelayClient {
  private cookies = new Map<string, string>()
  /** 站点的控制台接口除了会话 Cookie,还要求 New-Api-User: <用户id> 这个头 */
  private userId?: number

  constructor(
    private readonly baseURL: string,
    private readonly timeoutMs = 20_000,
    seedCookie = '',
    seedUserId?: number,
  ) {
    if (seedCookie) this.absorbCookieHeader(seedCookie)
    if (typeof seedUserId === 'number' && seedUserId > 0) this.userId = seedUserId
  }

  get currentUserId(): number | undefined {
    return this.userId
  }

  get cookieHeader(): string {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ')
  }

  get hasSession(): boolean {
    return this.cookies.has('session')
  }

  private absorbCookieHeader(header: string): void {
    for (const part of header.split(';')) {
      const eq = part.indexOf('=')
      if (eq <= 0) continue
      const name = part.slice(0, eq).trim()
      const value = part.slice(eq + 1).trim()
      if (name) this.cookies.set(name, value)
    }
  }

  private absorbSetCookie(res: Response): void {
    const anyHeaders = res.headers as any
    const list: string[] =
      typeof anyHeaders.getSetCookie === 'function'
        ? anyHeaders.getSetCookie()
        : res.headers.get('set-cookie')
          ? [String(res.headers.get('set-cookie'))]
          : []
    for (const raw of list) {
      const first = raw.split(';')[0]
      const eq = first.indexOf('=')
      if (eq <= 0) continue
      const name = first.slice(0, eq).trim()
      const value = first.slice(eq + 1).trim()
      if (!name) continue
      // 站点清 Cookie 时会下发空值 + Max-Age=0
      if (!value || /max-age=0/i.test(raw)) this.cookies.delete(name)
      else this.cookies.set(name, value)
    }
  }

  /** 统一请求:带 Cookie 罐、统一解包 new-api 的 {success,message,data} 结构 */
  private async request(
    path: string,
    opts: { method?: string; body?: unknown; timeoutMs?: number } = {},
  ): Promise<any> {
    // 站点的敏感接口有限流:被 429 打回时等一会儿再试一次,别把用户晾在那儿
    try {
      return await this.requestOnce(path, opts)
    } catch (e) {
      if (e instanceof ApiError && e.status === 429) {
        await new Promise((r) => setTimeout(r, 2000))
        return this.requestOnce(path, opts)
      }
      throw e
    }
  }

  private async requestOnce(
    path: string,
    opts: { method?: string; body?: unknown; timeoutMs?: number } = {},
  ): Promise<any> {
    const { method = 'GET', body, timeoutMs } = opts
    const url = this.baseURL.replace(/\/+$/, '') + path
    const headers: Record<string, string> = {}
    if (this.cookies.size > 0) headers.cookie = this.cookieHeader
    if (typeof this.userId === 'number' && this.userId > 0) headers['new-api-user'] = String(this.userId)
    if (body !== undefined) headers['content-type'] = 'application/json'

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs ?? this.timeoutMs)
    let res: Response
    try {
      res = await fetch(url, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      })
    } catch (e) {
      const detail = e instanceof Error ? e.message : String(e)
      throw new NetError(`连不上 ${this.baseURL}: ${detail}`, 'NETWORK', url)
    } finally {
      clearTimeout(timer)
    }
    this.absorbSetCookie(res)

    const text = await res.text()
    let data: any = null
    try {
      data = text ? JSON.parse(text) : null
    } catch {
      data = null
    }

    if (!res.ok) {
      throw new ApiError(errorMessageOf(data, `站点返回 HTTP ${res.status}`), res.status, errorCodeOf(data))
    }
    // new-api 习惯用 200 + success:false 表达业务失败
    if (data && typeof data === 'object' && data.success === false) {
      throw new ApiError(errorMessageOf(data, '站点拒绝了这次请求'), res.status)
    }
    return data
  }

  /** 登录;成功后 Cookie 罐里就带着 session 了 */
  async login(username: string, password: string): Promise<RelayUser> {
    const data = await this.request('/api/user/login', {
      method: 'POST',
      body: { username, password },
    })
    const payload = data?.data
    if (payload?.require_2fa) {
      throw new ApiError('该账号开了两步验证(2FA),插件里没法自动登录。请到站点关掉 2FA,或改用手动粘贴 API Key。', 401)
    }
    if (!this.hasSession) {
      throw new ApiError('登录请求成功但没有拿到会话,站点可能改过 Cookie 策略。请改用手动粘贴 API Key。', 401)
    }
    // 后续每个控制台请求都要带 New-Api-User,id 只能从登录响应里拿
    if (typeof payload?.id === 'number' && payload.id > 0) this.userId = payload.id
    if (!this.userId) {
      throw new ApiError(
        '站点登录没返回用户 id(控制台接口要求 New-Api-User 头)。请到站点「令牌」页复制一个 Key,用面板底部的手动方式接入。',
        401,
      )
    }
    return {
      id: this.userId,
      username: String(payload?.username ?? username),
      displayName: String(payload?.display_name ?? payload?.username ?? username),
      group: typeof payload?.group === 'string' ? payload.group : undefined,
    }
  }

  /** 发邮箱验证码(注册用);站点要求先填邮箱 */
  async sendEmailCode(email: string): Promise<string> {
    const data = await this.request(`/api/verification?email=${encodeURIComponent(email)}`, {
      method: 'GET',
    })
    return String(data?.message ?? '')
  }

  /** 注册。站点注册成功不会自动登录,调用方随后要再 login 一次 */
  async register(input: {
    username: string
    password: string
    email: string
    code: string
    affCode?: string
  }): Promise<void> {
    await this.request('/api/user/register', {
      method: 'POST',
      body: {
        username: input.username,
        password: input.password,
        email: input.email,
        verification_code: input.code,
        aff_code: input.affCode ?? '',
      },
    })
  }

  /** 当前账号信息(需要已登录) */
  async self(): Promise<RelayUser> {
    const data = await this.request('/api/user/self')
    const d = data?.data ?? {}
    if (typeof d.id === 'number' && d.id > 0 && !this.userId) this.userId = d.id
    return {
      id: typeof d.id === 'number' ? d.id : this.userId,
      username: typeof d.username === 'string' ? d.username : undefined,
      displayName: String(d.display_name ?? d.username ?? ''),
      email: typeof d.email === 'string' ? d.email : undefined,
      group: typeof d.group === 'string' ? d.group : undefined,
      quota: typeof d.quota === 'number' ? d.quota : undefined,
      usedQuota: typeof d.used_quota === 'number' ? d.used_quota : undefined,
    }
  }

  /** 站点上的全部分组(公开接口,不需要登录) */
  async siteGroups(): Promise<SiteGroup[]> {
    const data = await this.request('/api/user/groups')
    const raw = data?.data ?? {}
    const out: SiteGroup[] = []
    if (Array.isArray(raw)) {
      for (const item of raw) {
        const name = typeof item === 'string' ? item : String(item?.name ?? item?.group ?? '')
        if (name) out.push({ name })
      }
      return out
    }
    for (const [name, info] of Object.entries(raw as Record<string, any>)) {
      if (!name) continue
      out.push({
        name,
        desc: typeof info?.desc === 'string' ? info.desc : undefined,
        ratio: typeof info?.ratio === 'number' ? info.ratio : undefined,
      })
    }
    return out
  }

  /** 当前账号可用的分组:站点把多个分组用逗号拼在 user.group 里 */
  async entitledGroups(): Promise<string[]> {
    const user = await this.self()
    const raw = String(user.group ?? '')
    return raw
      .split(',')
      .map((g) => g.trim())
      .filter((g) => g.length > 0)
  }

  /** 新建令牌(不带 Key 返回);站点侧按名字查回来再取完整 Key */
  async createToken(name: string, group: string): Promise<void> {
    await this.request('/api/token/', {
      method: 'POST',
      body: {
        name,
        remain_quota: 0,
        expired_time: -1,
        unlimited_quota: true,
        model_limits_enabled: false,
        model_limits: '',
        allow_ips: '',
        group,
      },
    })
  }

  /** 列出账号下的令牌(站点返回的是掩码 Key) */
  async listTokens(): Promise<TokenSummary[]> {
    const data = await this.request('/api/token/?p=1&size=100')
    const raw = data?.data
    const items: any[] = Array.isArray(raw?.items) ? raw.items : Array.isArray(raw) ? raw : []
    const out: TokenSummary[] = []
    for (const item of items) {
      const id = Number(item?.id)
      if (!Number.isFinite(id) || id <= 0) continue
      out.push({
        id,
        name: String(item?.name ?? ''),
        group: typeof item?.group === 'string' ? item.group : undefined,
        key: typeof item?.key === 'string' ? item.key : undefined,
      })
    }
    return out
  }

  /**
   * 批量取完整 Key:一次请求拿回所有令牌的 Key,
   * 比逐个取少撞站点的敏感接口限流(逐个取会触发 CriticalRateLimit)。
   */
  async tokenKeys(ids: number[]): Promise<Map<number, string>> {
    const out = new Map<number, string>()
    const wanted = ids.filter((id) => Number.isFinite(id) && id > 0)
    if (wanted.length === 0) return out
    const data = await this.request('/api/token/batch/keys', {
      method: 'POST',
      body: { ids: wanted.slice(0, 100) },
    })
    const map = data?.data?.keys
    if (!map || typeof map !== 'object') return out
    for (const [key, value] of Object.entries(map as Record<string, unknown>)) {
      const id = Number(key)
      const normalized = normalizeKey(String(value ?? ''))
      if (id > 0 && normalized) out.set(id, normalized)
    }
    return out
  }

  /** 取某个令牌的完整 Key(批量接口不可用时的兜底) */
  async tokenKey(id: number): Promise<string> {
    const data = await this.request(`/api/token/${id}/key`, { method: 'POST' })
    const raw = data?.data
    const key = typeof raw?.key === 'string' ? raw.key : typeof raw === 'string' ? raw : ''
    return normalizeKey(key)
  }

/** 站点充值配置(GET /api/user/topup/info):可用的支付方式、预设金额、最低额度都由站点决定 */
  async topupInfo(): Promise<any> {
    const data = await this.request('/api/user/topup/info')
    return data?.data ?? {}
  }

  /**
   * 创建在线充值订单(易支付)。
   * 站点返回 { url, data },data 是带签名的表单参数,要拼到 url 后面才是收银台地址。
   * 站点这里用 200 + message:'error' 表示失败(没有 success 字段),所以单独判。
   */
  async createPay(amount: number, method: string): Promise<{ url: string; params: Record<string, any> }> {
    const data = await this.request('/api/user/pay', {
      method: 'POST',
      body: { amount, payment_method: method },
    })
    if (data?.message === 'error') {
      throw new ApiError(String(data?.data ?? '站点拒绝创建充值订单'), 400)
    }
    const url = String(data?.url ?? '')
    const params = data?.data
    if (!url || !params || typeof params !== 'object') {
      throw new ApiError('站点没有返回支付地址,请到站点钱包页充值', 502)
    }
    return { url, params: params as Record<string, any> }
  }

  /** 当前账号的充值订单(站点:GET /api/user/topup/self) */
  async topupOrders(size = 20): Promise<any[]> {
    const data = await this.request(`/api/user/topup/self?p=1&size=${Math.max(1, Math.min(100, size))}`)
    const raw = data?.data
    if (Array.isArray(raw?.items)) return raw.items
    return Array.isArray(raw) ? raw : []
  }
}

/** 站点地址拼路径的小工具 */
export function joinUrl(baseURL: string, path: string): string {
  return String(baseURL).replace(/\/+$/, '') + path
}

export { apiJson }
