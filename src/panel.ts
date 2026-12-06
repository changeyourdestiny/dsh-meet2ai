import { RelayClient } from './account.js'
import { clearCatalogCache, loadCatalog } from './catalog.js'
import { ApiError, NetError, apiJson } from './http.js'
import { KeyRing, maskKey, normalizeKey } from './keyring.js'
import { onboard } from './onboard.js'
import { proxyState } from './proxy.js'
import type { StoredKey, StoredState } from './store.js'
import { getQuota } from './quota.js'
import { createTopup, loadTopupConfig, readTopupStatus } from './topup.js'
import { readQuotaError, readSessions } from './signal.js'
import { setRatios } from './ratios.js'

/** 面板 HTTP 路由:挂在 dsh 的 webServer 上,同源请求,先过 dsh 自己的登录 */
export const PANEL_PATH = '/api-meet2ai/panel'

export interface PanelLinks {
  site: string
  login: string
  register: string
  token: string
  topup: string
  pricing: string
}

export interface PanelDeps {
  baseURL: string
  requestTimeoutMs: number
  keyring: KeyRing
  links: PanelLinks
  getState(): StoredState
  /** 保存新状态(写盘 + 热挂 provider) */
  applyState(next: StoredState): void | Promise<void>
  /** 手动 Key:校验并保存 */
  saveManualKey(key: string, group: string): Promise<StoredKey[]>
  /** 解绑:清本地状态 */
  clearAll(): void | Promise<void>
}

type PanelResult = { ok: boolean; code?: string; msg?: string; [key: string]: unknown }

const fail = (msg: string, code = 'ERROR'): PanelResult => ({ ok: false, code, msg })

/** 邮箱粗校验:只挡住明显不是邮箱的输入,最终仍由站点判定 */
function looksLikeEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value)
}

/**
 * 站点对账号字段的限制(实测 meet2ai):用户名 ≤20、密码 8~20、邮箱 ≤50。
 * 用户名留空时用邮箱前缀自动生成一个,保证"填邮箱就能注册"。
 */
const USERNAME_MAX = 20
const PASSWORD_MIN = 8
const PASSWORD_MAX = 20
const EMAIL_MAX = 50

function deriveUsername(email: string): string {
  const local = String(email).split('@')[0] ?? ''
  const base = local.toLowerCase().replace(/[^a-z0-9_.-]/g, '').slice(0, 14)
  if (base.length >= 3) return base
  return ('user' + Math.random().toString(36).slice(2, 6)).slice(0, USERNAME_MAX)
}

function withSuffix(username: string): string {
  const suffix = Math.random().toString(36).slice(2, 6)
  return (username.slice(0, USERNAME_MAX - suffix.length) + suffix).slice(0, USERNAME_MAX)
}

/** 面板动作入口:纯函数式,方便单元测试与 HTTP 层复用 */
export async function handlePanelAction(deps: PanelDeps, body: any): Promise<PanelResult> {
  const action = String(body?.action ?? '')
  try {
    switch (action) {
      case 'status':
        return await doStatus(deps)
      case 'refresh':
        return await doStatus(deps, { force: true })
      case 'sendCode':
        return await doSendCode(deps, body)
      case 'register':
        return await doRegister(deps, body)
      case 'login':
        return await doLogin(deps, body)
      case 'sync':
        return await doSync(deps, body)
      case 'save':
        return await doSaveKey(deps, body)
      case 'topup':
        return await doTopup(deps, body)
      case 'topupStatus':
        return await doTopupStatus(deps, body)
      case 'clear':
        await deps.clearAll()
        return { ok: true, msg: '已解绑,本机不再保存 Key', bound: false, links: deps.links, baseURL: deps.baseURL }
      default:
        return fail(`未知操作:${action || '(空)'}`, 'BAD_ACTION')
    }
  } catch (e) {
    if (e instanceof ApiError) {
      return fail(e.message, e.status === 401 ? 'AUTH' : 'API')
    }
    if (e instanceof NetError) {
      console.warn('[meet2ai] 面板网络失败', { code: e.code, detail: e.detail, baseURL: deps.baseURL })
      return fail(e.message, 'NETWORK')
    }
    return fail(e instanceof Error ? e.message : String(e), 'ERROR')
  }
}

/** 建一个带会话 Cookie 的站点客户端 */
function clientFor(deps: PanelDeps): RelayClient {
  const state = deps.getState()
  return new RelayClient(
    deps.baseURL,
    deps.requestTimeoutMs,
    state.session?.cookie ?? '',
    state.account?.id,
  )
}

/**
 * 账号分组提示。
 *
 * new-api 的分组语义(站点源码 service/group.go:GetUserUsableGroups):
 * 用户能用的分组 = 站点分组表 ∪ 用户自己的分组。所以新注册用户被放在 `default`
 * 这种不在分组表里的容器分组是正常的 —— 他照样能给站点全部分组建令牌,
 * 计价时按令牌所属分组取倍率(取不到按 1 算),不会 403。
 * 真正建不出 Key 的只有一种情况:站点一个分组都没返回。
 */
export function groupWarnings(accountGroup: string | undefined, siteGroups: string[]): string[] {
  if (siteGroups.length > 0) return []
  const own = String(accountGroup ?? '')
    .split(',')
    .map((g) => g.trim())
    .filter(Boolean)
  const who = own.length > 0 ? `账号分组:${own.join('、')}` : '账号分组为空'
  return [`站点没有返回任何可用分组(${who}),插件没法按分组建 Key。请站长检查站点后台的分组与倍率配置。`]
}

/** 站点额度单位:每 1 美元对应多少 quota(/api/status 的 quota_per_unit,默认 500000) */
async function quotaUnit(deps: PanelDeps): Promise<number> {
  try {
    const status = await apiJson(deps.baseURL, '/api/status', { timeoutMs: 8000 })
    const unit = Number(status?.data?.quota_per_unit)
    if (Number.isFinite(unit) && unit > 0) return unit
  } catch {
    // 读不到就用 new-api 的默认值
  }
  return 500000
}

/** 组装面板要显示的一切:账号、每个分组的 Key、余额、可用模型、站点链接 */
async function doStatus(deps: PanelDeps, opts: { force?: boolean } = {}): Promise<PanelResult> {
  const state = deps.getState()
  const proxy = proxyState()
  const base = {
    baseURL: deps.baseURL,
    links: deps.links,
    proxy: proxy.active ? proxy.url : '',
    account: state.account ?? null,
    groups: deps.keyring.describe(),
    keyCount: deps.keyring.all.length,
  }
  if (deps.keyring.empty) return { ok: true, bound: false, ...base }

  // 模型数(用第一把 Key 问站点;各组模型集合不同,这里只给个量级)
  let modelCount = 0
  let modelsNote = ''
  const primary = deps.keyring.primary
  if (primary) {
    try {
      const models = await loadCatalog(deps.baseURL, primary.key, {
        timeoutMs: deps.requestTimeoutMs,
        force: opts.force,
      })
      modelCount = models.length
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) modelsNote = '第一把 Key 已失效,请在站点「令牌」页确认或重新接入'
      else modelsNote = e instanceof Error ? e.message : String(e)
    }
  }

  // 余额:能读到账号信息就用账号额度换算,否则用 OpenAI 账单接口
  let quota: any = { supported: false, note: '余额请在站点查看' }
  let sessionValid = false
  let warnings: string[] = []
  let topup: any = null
  if (state.session?.cookie) {
    try {
      const client = new RelayClient(
        deps.baseURL,
        deps.requestTimeoutMs,
        state.session.cookie,
        state.account?.id,
      )
      const self = await client.self()
      sessionValid = true
      const unit = await quotaUnit(deps)
      const remain = typeof self.quota === 'number' ? self.quota / unit : undefined
      const used = typeof self.usedQuota === 'number' ? self.usedQuota / unit : undefined
      quota = {
        supported: remain !== undefined,
        remainUsd: remain,
        usedUsd: used,
        windowDays: 0,
        note: remain === undefined ? '站点未返回额度字段' : undefined,
      }
      try {
        const site = await client.siteGroups()
        setRatios(site)
        warnings = groupWarnings(self.group, site.map((g) => g.name))
      } catch {
        // 分组表读不到就不提示
      }
      try {
        topup = await loadTopupConfig(client, deps.baseURL, Boolean(opts.force))
      } catch {
        // 充值配置读不到不影响其它信息
      }
    } catch {
      sessionValid = false
    }
  }
  if (!sessionValid && primary) {
    quota = await getQuota(deps.baseURL, primary.key, { timeoutMs: deps.requestTimeoutMs })
  }

  return {
    ok: true,
    bound: true,
    modelCount,
    modelsNote,
    quota,
    sessionValid,
    warnings,
    topup,
    quotaErrorAt: readQuotaError(),
    sessions: readSessions(),
    ...base,
  }
}

async function doSendCode(deps: PanelDeps, body: any): Promise<PanelResult> {
  const email = String(body?.email ?? '').trim()
  if (!looksLikeEmail(email)) return fail('请先填一个正确的邮箱地址', 'BAD_INPUT')
  const client = new RelayClient(deps.baseURL, deps.requestTimeoutMs)
  const message = await client.sendEmailCode(email)
  return { ok: true, msg: message || `验证码已发送到 ${email},去邮箱看一下(可能在垃圾箱)` }
}

/**
 * 注册:站点要求邮箱验证码。注册成功后站点不会自动登录,
 * 所以这里立刻用同样的账号密码登录,接着按分组建 Key。
 */
async function doRegister(deps: PanelDeps, body: any): Promise<PanelResult> {
  const email = String(body?.email ?? '').trim()
  const password = String(body?.password ?? '')
  const code = String(body?.code ?? '').trim()
  if (!looksLikeEmail(email)) return fail('请填一个正确的邮箱地址', 'BAD_INPUT')
  if (email.length > EMAIL_MAX) return fail(`邮箱太长了(站点上限 ${EMAIL_MAX} 个字符)`, 'BAD_INPUT')
  if (password.length < PASSWORD_MIN) return fail(`密码至少 ${PASSWORD_MIN} 位(站点限制)`, 'BAD_INPUT')
  if (password.length > PASSWORD_MAX) return fail(`密码最多 ${PASSWORD_MAX} 位(站点限制)`, 'BAD_INPUT')
  if (!code) return fail('请填邮箱里收到的验证码', 'BAD_INPUT')

  let username = String(body?.username ?? '').trim() || deriveUsername(email)
  if (username.length > USERNAME_MAX) return fail(`用户名最多 ${USERNAME_MAX} 个字符(站点限制)`, 'BAD_INPUT')

  const client = new RelayClient(deps.baseURL, deps.requestTimeoutMs)
  let registered = false
  // 站点说"用户已存在"时,如果密码对得上,直接按登录处理:用户很可能上次已经注册成功、
  // 只是卡在下一步登录(本站要 New-Api-User 头的那个老问题),这时不该再建一个账号。
  let alreadyLoggedIn = false
  let lastError: unknown = null
  // 用户名撞车时自动换一个再试,别让用户卡在"用户已存在"
  for (let attempt = 0; attempt < 3 && !registered && !alreadyLoggedIn; attempt++) {
    try {
      await client.register({ username, password, email, code, affCode: String(body?.affCode ?? '') })
      registered = true
    } catch (err) {
      lastError = err
      const message = err instanceof Error ? err.message : String(err)
      if (/exist|已存在|已被注册|重复/i.test(message)) {
        // 只用用户自己填的邮箱试,不能拿可能撞车的用户名去试(会登进别人的账号)
        for (const identity of [email]) {
          try {
            await client.login(identity, password)
            alreadyLoggedIn = true
            break
          } catch (loginErr) {
            lastError = loginErr
          }
        }
        if (alreadyLoggedIn) break
        if (attempt < 2) {
          username = withSuffix(username)
          continue
        }
      }
      throw err
    }
  }
  if (!registered && !alreadyLoggedIn) {
    return fail(`注册失败:${lastError instanceof Error ? lastError.message : String(lastError)}`, 'REGISTER')
  }

  // 注册接口不返回登录态:紧跟着登录一次(上面已经登上就不用再登)。站点允许邮箱或用户名登录
  let loggedIn = alreadyLoggedIn
  for (const identity of alreadyLoggedIn ? [] : [username, email]) {
    try {
      await client.login(identity, password)
      loggedIn = true
      break
    } catch (err) {
      lastError = err
    }
  }
  if (!loggedIn) {
    return fail(
      `注册成功了,但自动登录失败:${lastError instanceof Error ? lastError.message : String(lastError)}` +
        `。请到 ${deps.links.site} 用这个邮箱和密码登录一次,然后回面板点「已有账号登录」。`,
      'AUTH',
    )
  }
  const result = await finishOnboard(deps, client, String(body?.scope ?? 'all'))
  if (alreadyLoggedIn && result.ok) {
    result.msg = '这个邮箱在站点上已经注册过了,已直接用同样的密码登录并接入。' + result.msg
  }
  return result
}

async function doLogin(deps: PanelDeps, body: any): Promise<PanelResult> {
  const username = String(body?.username ?? '').trim()
  const password = String(body?.password ?? '')
  if (!username || !password) return fail('账号和密码不能为空', 'BAD_INPUT')
  const client = new RelayClient(deps.baseURL, deps.requestTimeoutMs)
  await client.login(username, password)
  return finishOnboard(deps, client, String(body?.scope ?? 'all'))
}

/** 用已保存的会话重新同步分组(站点新增分组、或上次有失败项时用) */
async function doSync(deps: PanelDeps, body: any): Promise<PanelResult> {
  const state = deps.getState()
  if (!state.session?.cookie) {
    return fail('登录状态已过期,请在面板里重新输入一次账号密码', 'SESSION_EXPIRED')
  }
  const client = new RelayClient(
    deps.baseURL,
    deps.requestTimeoutMs,
    state.session.cookie,
    state.account?.id,
  )
  try {
    await client.self()
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) {
      return fail('登录状态已过期,请在面板里重新输入一次账号密码', 'SESSION_EXPIRED')
    }
    throw e
  }
  return finishOnboard(deps, client, String(body?.scope ?? 'all'))
}

/** 登录/注册成功后的公共收尾:按分组建 Key → 落盘 → 热挂 provider */
async function finishOnboard(
  deps: PanelDeps,
  client: RelayClient,
  scope: string,
): Promise<PanelResult> {
  const state = deps.getState()
  const started = Date.now()
  const result = await onboard({
    client,
    scope: scope === 'entitled' ? 'entitled' : 'all',
    existing: state.keys,
  })

  const next: StoredState = {
    baseURL: deps.baseURL,
    account: {
      id: result.user.id,
      username: result.user.username,
      displayName: result.user.displayName,
      email: result.user.email,
      group: result.user.group,
    },
    keys: result.keys,
    session: { cookie: client.cookieHeader, at: started },
  }
  await deps.applyState(next)

  const warnings = groupWarnings(result.user.group, result.siteGroups)
  const okCount = result.keys.length
  const failCount = result.failures.length
  const msg =
    `接入完成:${okCount} 个分组已建好 Key` +
    (result.reused ? `(复用 ${result.reused} 个已有)` : '') +
    (failCount ? `,${failCount} 个分组建 Key 失败` : '') +
    '。在会话的模型选择器里选「meet2ai · 分组名」即可使用。'

  return {
    ok: true,
    msg,
    bound: okCount > 0,
    scope: scope === 'entitled' ? 'entitled' : 'all',
    groups: deps.keyring.describe(),
    keyCount: deps.keyring.all.length,
    created: result.created,
    reused: result.reused,
    failures: result.failures,
    warnings,
    account: next.account,
    links: deps.links,
    baseURL: deps.baseURL,
  }
}

/**
 * 面板:创建充值订单,并把二维码图片地址算好。
 * 额度用尽时前端拿这个接口弹二维码,用户不用离开 DSH。
 */
async function doTopup(deps: PanelDeps, body: any): Promise<PanelResult> {
  const state = deps.getState()
  if (!state.session?.cookie) {
    return fail('登录状态已过期,请在面板里重新输入一次账号密码', 'SESSION_EXPIRED')
  }
  const amount = Number(body?.amount)
  const method = String(body?.method ?? '').trim()
  if (!Number.isFinite(amount) || amount <= 0) return fail('充值金额不对', 'BAD_INPUT')
  if (!method) return fail('请先选一个支付方式', 'BAD_INPUT')
  const client = new RelayClient(
    deps.baseURL,
    Math.max(deps.requestTimeoutMs, 20_000),
    state.session.cookie,
    state.account?.id,
  )
  try {
    await client.self()
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) {
      return fail('登录状态已过期,请重新输入一次账号密码再充值', 'SESSION_EXPIRED')
    }
    throw e
  }

  const order = await createTopup({
    client,
    baseURL: deps.baseURL,
    amount,
    method,
    timeoutMs: 15_000,
  })
  return {
    ok: true,
    msg: order.qrUrl ? '二维码已生成,用手机扫码支付' : '请在浏览器里打开收银台完成支付',
    tradeNo: order.tradeNo,
    money: order.money,
    amount: order.amount,
    method: order.method,
    qrUrl: order.qrUrl ?? '',
    cashierUrl: order.cashierUrl,
  }
}

/** 面板:轮询这笔订单是否已支付(顺带把最新余额带回去) */
async function doTopupStatus(deps: PanelDeps, body: any): Promise<PanelResult> {
  const state = deps.getState()
  if (!state.session?.cookie) {
    return fail('登录状态已过期,请重新输入一次账号密码', 'SESSION_EXPIRED')
  }
  const tradeNo = String(body?.tradeNo ?? '').trim()
  if (!tradeNo) return fail('缺少订单号', 'BAD_INPUT')
  const client = new RelayClient(
    deps.baseURL,
    deps.requestTimeoutMs,
    state.session.cookie,
    state.account?.id,
  )
  const result = await readTopupStatus(client, tradeNo)
  let remainUsd: number | undefined
  try {
    const self = await client.self()
    const unit = await quotaUnit(deps)
    if (typeof self.quota === 'number' && unit > 0) remainUsd = self.quota / unit
  } catch {
    // 读不到余额不影响「订单已支付」这个结论
  }
  return {
    ok: true,
    tradeNo,
    status: result.status,
    paid: result.paid,
    remainUsd: remainUsd ?? null,
  }
}
async function doSaveKey(deps: PanelDeps, body: any): Promise<PanelResult> {
  const key = normalizeKey(String(body?.apiKey ?? body?.key ?? ''))
  const group = String(body?.group ?? '').trim()
  if (!key) return fail('请先粘贴 API Key(sk- 开头)', 'BAD_INPUT')
  if (key.length < 16) return fail('这个 Key 看起来不完整,请回到站点「令牌」页整串复制', 'BAD_INPUT')

  try {
    clearCatalogCache()
    await loadCatalog(deps.baseURL, key, { timeoutMs: deps.requestTimeoutMs, force: true })
  } catch (e) {
    if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
      return fail(`Key 校验失败:${e.message}。确认复制完整,并且令牌没被禁用。`, 'AUTH')
    }
    if (e instanceof NetError) return fail(`连不上站点,Key 没保存:${e.message}`, 'NETWORK')
    return fail(`Key 校验失败:${e instanceof Error ? e.message : String(e)}`, 'API')
  }

  const keys = await deps.saveManualKey(key, group)
  return {
    ok: true,
    msg: 'Key 已保存',
    bound: keys.length > 0,
    groups: deps.keyring.describe(),
    keyCount: deps.keyring.all.length,
    links: deps.links,
    baseURL: deps.baseURL,
  }
}

/**
 * 把面板路由挂到 dsh webServer。服务不存在(纯 CLI 运行)时返回空清理函数。
 * 所有注册与处理都包在 try/catch:面板坏了不能影响 dsh 本身。
 */
export function registerPanel(ws: any, deps: PanelDeps): () => void {
  if (!ws || typeof ws.register !== 'function') return () => {}
  const disposers: Array<() => void> = []
  try {
    disposers.push(
      ws.register({
        kind: 'exact',
        path: PANEL_PATH,
        handler: async (req: any, res: any) => {
          try {
            if (!sameOrigin(req)) {
              console.warn('[meet2ai] 来源校验失败', originDetail(req))
              return writeJson(res, 403, fail(`来源校验失败:${originDetail(req)}`, 'ORIGIN'))
            }
            if (String(req?.method ?? '').toUpperCase() !== 'POST') {
              return writeJson(res, 405, fail('只接受 POST', 'METHOD'))
            }
            let body: any
            try {
              body = await readJson(req)
            } catch {
              return writeJson(res, 400, fail('请求格式错误', 'BAD_JSON'))
            }
            const out = await handlePanelAction(deps, body)
            writeJson(res, 200, out)
          } catch (e) {
            writeJson(res, 500, fail(e instanceof Error ? e.message : String(e), 'PANEL'))
          }
        },
      }),
    )
  } catch {
    // 注册失败(宿主版本差异)时面板不可用,但对话与模型能力不受影响
  }
  return () => {
    for (const dispose of disposers) {
      try {
        dispose()
      } catch {
        // 已释放则忽略
      }
    }
  }
}

/** 取 authority 的主机名:保留 IPv6 方括号,丢掉端口 */
function hostnameOf(authority: string): string {
  const lower = authority.toLowerCase()
  if (lower.startsWith('[')) {
    const end = lower.indexOf(']')
    return end > 0 ? lower.slice(0, end + 1) : lower
  }
  const colon = lower.indexOf(':')
  return colon >= 0 ? lower.slice(0, colon) : lower
}

/** 取 authority 的端口:没写端口返回空串 */
function portOf(authority: string): string {
  const lower = authority.toLowerCase()
  if (lower.startsWith('[')) {
    const end = lower.indexOf(']')
    const rest = end > 0 ? lower.slice(end + 1) : ''
    return rest.startsWith(':') ? rest.slice(1) : ''
  }
  const colon = lower.indexOf(':')
  return colon >= 0 ? lower.slice(colon + 1) : ''
}

function isLoopbackName(name: string): boolean {
  const n = name.toLowerCase()
  return n === '127.0.0.1' || n === 'localhost' || n === '[::1]'
}

/** 把请求里参与来源校验的头摘出来,403 时写进提示与日志,方便用户截图报障 */
export function originDetail(req: any): string {
  const headers = req?.headers ?? {}
  const origin = String(headers.origin ?? '(无)') || '(空)'
  const host = String(headers.host ?? '(无)') || '(空)'
  const xfh = String(headers['x-forwarded-host'] ?? '')
  return xfh ? `Origin=${origin} Host=${host} X-Forwarded-Host=${xfh}` : `Origin=${origin} Host=${host}`
}

/**
 * 只接受同源调用,规则对齐 DSH 核心 fence 与 dshmarket:
 * 1. 没有 Origin 放行:桌面端进程内代理会剥掉 origin/host,非页面客户端也谈不上跨站;
 * 2. Origin 空值 / null / 不可解析一律拒;
 * 3. sec-fetch-site: cross-site 一律拒;
 * 4. Origin 与 Host 完全一致放行;
 * 5. 反向代理改写 Host 时,Origin 与 X-Forwarded-Host 一致也放行;
 * 6. 回环地址上 Chrome 会省略 Origin 端口,此时只比主机名(回环对回环),端口须一致。
 */
function sameOrigin(req: any): boolean {
  const headers = req?.headers ?? {}
  if (String(headers['sec-fetch-site'] ?? '').toLowerCase() === 'cross-site') return false
  const rawOrigin = headers.origin
  if (rawOrigin === undefined || rawOrigin === null) return true
  const origin = String(rawOrigin)
  if (!origin || origin === 'null') return false
  let u: URL
  try {
    u = new URL(origin)
  } catch {
    return false
  }
  const host = String(headers.host ?? hostOf(req) ?? '')
  if (!host) return true
  if (u.host === host) return true
  const forwarded = String(headers['x-forwarded-host'] ?? '').toLowerCase()
  if (forwarded && u.host === forwarded) return true
  if (isLoopbackName(hostnameOf(host)) && isLoopbackName(u.hostname)) {
    if (u.port === '') return true
    return portOf(host) === u.port
  }
  return false
}

function hostOf(req: any): string {
  try {
    return String(req?.headers?.host ?? '')
  } catch {
    return ''
  }
}

async function readJson(req: any): Promise<any> {
  if (typeof req?.json === 'function') {
    const value = await req.json()
    return value ?? {}
  }
  if (req?.body && typeof req.body === 'object') return req.body
  const chunks: any[] = []
  for await (const chunk of req) chunks.push(chunk)
  const text = Buffer.concat(chunks.map((c: any) => (Buffer.isBuffer(c) ? c : Buffer.from(String(c))))).toString(
    'utf8',
  )
  return JSON.parse(text || '{}')
}

function writeJson(res: any, status: number, data: unknown): void {
  const text = JSON.stringify(data)
  try {
    if (typeof res?.writeHead === 'function') {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(text)
      return
    }
    if (typeof res?.setHeader === 'function') {
      res.statusCode = status
      res.setHeader('content-type', 'application/json; charset=utf-8')
      res.setHeader('cache-control', 'no-store')
      res.end(text)
    }
  } catch {
    // 写响应失败不影响处理流程
  }
}

export { maskKey }
