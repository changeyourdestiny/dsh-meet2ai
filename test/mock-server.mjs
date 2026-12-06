// 本地假中转站(new-api 形状):给冒烟测试用,不出网、不花钱。
// 覆盖:对话流(/v1/chat/completions)、模型列表(/v1/models)、账单接口、
// 以及控制台那套(登录/注册/验证码/分组/建令牌/取 Key)。
import { createServer } from 'node:http'

export const GOOD_API_KEY = 'sk-test-good-0123456789abcdef'
export const CODE = '123456'

function sse(res, frames) {
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' })
  for (const frame of frames) res.write('data: ' + JSON.stringify(frame) + '\n\n')
  res.write('data: [DONE]\n\n')
  res.end()
}

function json(res, status, body, headers = {}) {
  res.writeHead(status, Object.assign({ 'content-type': 'application/json; charset=utf-8' }, headers))
  res.end(JSON.stringify(body))
}

function mask(key) {
  return key.slice(0, 7) + '****' + key.slice(-4)
}

/**
 * @param {{ mode?: 'ok'|'authfail'|'quota'|'nonsse'|'empty', models?: string[], groups?: string[], loginGroup?: string }} opts
 */
export async function startMockServer(opts = {}) {
  const mode = opts.mode ?? 'ok'
  const models =
    opts.models ??
    ['claude-sonnet-5', 'gpt-5.4', 'deepseek-v4-pro', 'text-embedding-3-large', 'gpt-image-1', 'gemini-2.5-pro']
  const groups = opts.groups ?? ['常用GPT', 'JH-国产模型', 'ClaudeCode限时满血特价']

  /** username -> user */
  const users = new Map()
  /** session id -> username */
  const sessions = new Map()
  /** token 记录 */
  const tokens = []
  let nextUser = 1
  let nextToken = 1
  let nextSession = 1
  let nextTrade = 1
  /** 充值订单(给面板的扫码充值用) */
  const topups = []
  /** 调用计数:测试用它确认走了批量接口而不是逐个取 */
  const stats = { batchKeyCalls: 0, singleKeyCalls: 0 }

  // 预置一个老用户,给"已有账号登录"用
  users.set('demo@example.com', {
    id: nextUser++,
    username: 'demo',
    email: 'demo@example.com',
    password: 'demo123456',
    group: opts.loginGroup ?? groups.join(','),
    quota: 2_500_000,
    used_quota: 500_000,
  })

  const keyOf = (id) => 'sk-token-' + String(id).padStart(4, '0') + '-abcdefghijklmnop'

  /**
   * 控制台鉴权:和真实 new-api 一样 —— 会话 Cookie 之外还**必须**带 New-Api-User 头。
   * 少了这个头就返回 "New-Api-User header not provided",这正是线上踩过的坑。
   */
  const authUser = (req, res) => {
    const raw = String(req.headers.cookie ?? '')
    const m = /(?:^|;\s*)session=([^;]+)/.exec(raw)
    const name = m ? sessions.get(m[1]) : null
    const user = name ? users.get(name) : null
    if (!user) {
      json(res, 401, { success: false, message: 'Unauthorized, not logged in and no access token provided' })
      return null
    }
    const uid = req.headers['new-api-user']
    if (uid === undefined || String(uid) === '') {
      json(res, 401, { success: false, message: 'Unauthorized, New-Api-User header not provided' })
      return null
    }
    if (Number(uid) !== user.id) {
      json(res, 401, { success: false, message: 'Unauthorized, user id mismatch' })
      return null
    }
    return user
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const path = url.pathname
    const method = (req.method ?? 'GET').toUpperCase()

    const readBody = async () => {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const text = Buffer.concat(chunks).toString('utf8')
      try {
        return text ? JSON.parse(text) : {}
      } catch {
        return {}
      }
    }

    // ---------- 公开 ----------
    if (path === '/api/status') return json(res, 200, { success: true, data: { version: 'mock', quota_per_unit: 500000 } })

    if (path === '/api/user/groups') {
      const data = {}
      for (const g of groups) data[g] = { desc: '', ratio: 1 }
      return json(res, 200, { success: true, data })
    }

    if (path === '/api/verification') {
      const email = url.searchParams.get('email') ?? ''
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
        return json(res, 200, { success: false, message: '无效的参数' })
      }
      return json(res, 200, { success: true, message: '验证码已发送' })
    }

    // ---------- 注册 / 登录 ----------
    if (path === '/api/user/register' && method === 'POST') {
      const body = await readBody()
      if (String(body.verification_code ?? '') !== CODE) {
        return json(res, 200, { success: false, message: '验证码错误或已过期' })
      }
      const email = String(body.email ?? '')
      const username = String(body.username ?? email)
      if (users.has(email) || [...users.values()].some((u) => u.username === username)) {
        return json(res, 200, { success: false, message: '用户已存在' })
      }
      users.set(email, {
        id: nextUser++,
        username,
        email,
        password: String(body.password ?? ''),
        group: opts.loginGroup ?? groups.join(','),
        quota: 0,
        used_quota: 0,
      })
      return json(res, 200, { success: true, message: '' })
    }

    if (path === '/api/user/login' && method === 'POST') {
      const body = await readBody()
      const id = String(body.username ?? '')
      const user = users.get(id) ?? [...users.values()].find((u) => u.username === id)
      if (!user || user.password !== String(body.password ?? '')) {
        return json(res, 200, { success: false, message: '用户名或密码错误,或用户已被封禁' })
      }
      const sid = 's' + nextSession++
      sessions.set(sid, [...users.entries()].find(([, u]) => u === user)[0])
      return json(
        res,
        200,
        { success: true, message: '', data: { id: user.id, username: user.username, display_name: user.username, group: user.group } },
        { 'set-cookie': 'session=' + sid + '; Path=/; HttpOnly; SameSite=Lax' },
      )
    }

    // ---------- 需要登录 ----------
    if (path === '/api/user/self') {
      const user = authUser(req, res)
      if (!user) return undefined
      return json(res, 200, {
        success: true,
        data: {
          id: user.id,
          username: user.username,
          display_name: user.username,
          email: user.email,
          group: user.group,
          quota: user.quota,
          used_quota: user.used_quota,
        },
      })
    }

    if (path === '/api/token/' && method === 'GET') {
      const user = authUser(req, res)
      if (!user) return undefined
      const mine = tokens.filter((t) => t.userId === user.id)
      return json(res, 200, {
        success: true,
        data: {
          items: mine.map((t) => ({ id: t.id, name: t.name, group: t.group, key: mask(keyOf(t.id)) })),
          total: mine.length,
        },
      })
    }

    if (path === '/api/token/' && method === 'POST') {
      const user = authUser(req, res)
      if (!user) return undefined
      const body = await readBody()
      const id = nextToken++
      tokens.push({ id, userId: user.id, name: String(body.name ?? ''), group: String(body.group ?? '') })
      return json(res, 200, { success: true, message: '' })
    }

    if (path === '/api/token/batch/keys' && method === 'POST') {
      const user = authUser(req, res)
      if (!user) return undefined
      const body = await readBody()
      const ids = Array.isArray(body.ids) ? body.ids.map(Number) : []
      const keys = {}
      for (const id of ids) {
        if (tokens.some((t) => t.id === id && t.userId === user.id)) keys[id] = keyOf(id)
      }
      stats.batchKeyCalls++
      return json(res, 200, { success: true, data: { keys } })
    }

    const keyMatch = /^\/api\/token\/(\d+)\/key$/.exec(path)
    if (keyMatch && method === 'POST') {
      const user = authUser(req, res)
      if (!user) return undefined
      const id = Number(keyMatch[1])
      const token = tokens.find((t) => t.id === id && t.userId === user.id)
      if (!token) return json(res, 200, { success: false, message: '令牌不存在' })
      stats.singleKeyCalls++
      return json(res, 200, { success: true, data: { key: keyOf(id) } })
    }

    // ---------- 充值(易支付) ----------
    if (path === '/api/user/topup/info') {
      const user = authUser(req, res)
      if (!user) return undefined
      return json(res, 200, {
        success: true,
        data: {
          enable_online_topup: true,
          pay_methods: [
            { name: '支付宝', type: 'alipay' },
            { name: '微信', type: 'wxpay' },
          ],
          amount_options: [10, 25, 50, 100],
          min_topup: 10,
          discount: {},
        },
      })
    }

    if (path === '/api/user/pay' && method === 'POST') {
      const user = authUser(req, res)
      if (!user) return undefined
      const body = await readBody()
      const amount = Number(body?.amount ?? 0)
      const tradeNo = 'MOCKTRADE' + nextTrade++
      topups.push({
        trade_no: tradeNo,
        user_id: user.id,
        amount,
        money: amount,
        payment_method: String(body?.payment_method ?? ''),
        status: 'pending',
      })
      const base = 'http://127.0.0.1:' + server.address().port
      return json(res, 200, {
        message: 'success',
        url: base + '/epay/submit',
        data: { out_trade_no: tradeNo, money: amount.toFixed(2), pid: '100', type: String(body?.payment_method ?? '') },
      })
    }

    if (path === '/api/user/topup/self') {
      const user = authUser(req, res)
      if (!user) return undefined
      const mine = topups.filter((item) => item.user_id === user.id)
      return json(res, 200, { success: true, data: { items: mine, total: mine.length } })
    }

        // ---------- 对话 ----------
    if (path === '/v1/models') {
      const auth = String(req.headers.authorization ?? '')
      const valid = auth.startsWith('Bearer sk-') && /test-good|token-\d+/.test(auth)
      if (!valid) return json(res, 401, { error: { message: 'Invalid token', type: 'new_api_error', code: '' } })
      return json(res, 200, {
        object: 'list',
        data: models.map((id) => ({ id, object: 'model', owned_by: 'meet2ai' })),
      })
    }

    if (path === '/v1/dashboard/billing/subscription') {
      if (!String(req.headers.authorization ?? '').includes('sk-')) {
        return json(res, 401, { error: { message: 'Invalid token' } })
      }
      return json(res, 200, {
        object: 'billing_subscription',
        hard_limit_usd: 12.5,
        soft_limit_usd: 12.5,
        system_hard_limit_usd: 12.5,
        access_until: 0,
      })
    }

    if (path === '/v1/dashboard/billing/usage') {
      if (!String(req.headers.authorization ?? '').includes('sk-')) {
        return json(res, 401, { error: { message: 'Invalid token' } })
      }
      return json(res, 200, { object: 'list', total_usage: 1234 })
    }

    if (path === '/v1/chat/completions') {
      const auth = String(req.headers.authorization ?? '')
      const valid = auth.startsWith('Bearer sk-') && /test-good|token-\d+/.test(auth)
      if (!valid) {
        return json(res, 401, { error: { message: 'Invalid token (request id: mock)', type: 'new_api_error' } })
      }
      await readBody()

      if (mode === 'quota') {
        return json(res, 403, {
          error: { message: '用户额度不足, 剩余额度: $-0.10', type: 'new_api_error', code: 'insufficient_user_quota' },
        })
      }
      if (mode === 'nonsse') return json(res, 200, { error: { message: '当前分组上游负载已饱和' } })
      if (mode === 'empty') {
        return sse(res, [{ id: 'x', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }])
      }
      return sse(res, [
        { id: 'c1', choices: [{ index: 0, delta: { reasoning_content: '想一想' } }] },
        { id: 'c1', choices: [{ index: 0, delta: { content: '你好,' } }] },
        { id: 'c1', choices: [{ index: 0, delta: { content: '世界' } }] },
        {
          id: 'c1',
          choices: [
            { index: 0, delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'get_time', arguments: '{"tz":' } }] } },
          ],
        },
        { id: 'c1', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '"Asia/Shanghai"}' } }] } }] },
        {
          id: 'c1',
          choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
          usage: { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 30 } },
        },
      ])
    }

    // ---------- 假支付网关:302 → 收银台(二维码就藏在收银台 URL 的 info 里) ----------
    if (path === '/epay/submit') {
      const base = 'http://127.0.0.1:' + server.address().port
      const info = Buffer.from(
        JSON.stringify({ title: 'TUC10.00', money: '10.00', paytype: 'wxpay', type: 'wxpay2', url: 'https://example.com/pay/mock' }),
      ).toString('base64')
      res.writeHead(302, { location: base + '/epay/pay.html?info=' + encodeURIComponent(info) })
      return res.end()
    }

    if (path === '/epay/pay.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      return res.end('<!doctype html><title>收银台</title>')
    }

    // 测试钩子:把订单标成已支付并给用户加额度(替代站点的支付回调)
    if (path === '/epay/mark-paid') {
      const tradeNo = url.searchParams.get('trade') ?? ''
      const order = topups.find((item) => item.trade_no === tradeNo)
      if (!order) return json(res, 404, { success: false, message: 'order not found' })
      order.status = 'success'
      const owner = [...users.values()].find((u) => u.id === order.user_id)
      if (owner) owner.quota += Math.round(Number(order.amount) * 500_000)
      return json(res, 200, { success: true })
    }

    return json(res, 404, { success: false, message: 'Invalid URL (mock)' })
  })

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  return {
    baseURL: 'http://127.0.0.1:' + port,
    port,
    groups,
    users,
    tokens,
    topups,
    stats,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}
