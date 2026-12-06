// 冒烟测试三:入口契约 + 面板全流程(注册 → 每组建 Key → 热挂 provider → 解绑)
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join as joinPath } from 'node:path'
import { Readable } from 'node:stream'
const TEST_HOME = mkdtempSync(joinPath(tmpdir(), 'dsh-meet2ai-test-'))
process.env.USERPROFILE = TEST_HOME
process.env.HOME = TEST_HOME

import { CODE, GOOD_API_KEY, startMockServer } from './mock-server.mjs'

let passed = 0
let failed = 0
async function test(name, fn) {
  try {
    await fn()
    passed++
    console.log('PASS  ' + name)
  } catch (e) {
    failed++
    console.log('FAIL  ' + name + '\n      ' + (e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n      ') : e))
  }
}

const server = await startMockServer()
const plugin = await import('../lib/index.js')

const adapters = new Map()
const tools = []
const routes = []
let disposedProviders = 0

const ctx = {
  llm: {
    registerAdapter(ids, adapter) {
      const id = ids[0]
      adapters.set(id, adapter)
      return () => {
        adapters.delete(id)
        disposedProviders++
      }
    },
  },
  get(name) {
    if (name !== 'tools') return undefined
    return {
      register(definition) {
        tools.push(definition)
        return () => tools.splice(tools.indexOf(definition), 1)
      },
    }
  },
  inject(names, cb) {
    assert.deepEqual(names, ['webServer'])
    cb({
      webServer: {
        register(route) {
          routes.push(route)
          return () => routes.splice(routes.indexOf(route), 1)
        },
      },
    })
  },
  on() {},
}

const config = {
  baseURL: server.baseURL,
  apiKey: '',
  requestTimeout: 20,
  proxy: '',
  tokenPath: '/console/token',
  topupPath: '/console/topup',
}

plugin.apply(ctx, config)

function makeReq(body, headers = {}) {
  const req = Readable.from([Buffer.from(JSON.stringify(body))])
  req.method = 'POST'
  req.headers = Object.assign({ host: '127.0.0.1:51420', 'content-type': 'application/json' }, headers)
  return req
}
function makeRes() {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    writeHead(status, headers) {
      this.statusCode = status
      this.headers = headers || {}
    },
    setHeader(k, v) {
      this.headers[k] = v
    },
    end(text) {
      this.body = text || ''
    },
  }
}
async function callPanel(body, headers = {}) {
  const res = makeRes()
  await routes[0].handler(makeReq(body, Object.assign({ host: '127.0.0.1:51420' }, headers)), res)
  return { status: res.statusCode, data: JSON.parse(res.body || '{}') }
}

await test('导出 name / inject / Config 符合插件约定', () => {
  assert.equal(plugin.name, 'meet2ai')
  assert.deepEqual(plugin.inject, ['llm'])
  assert.equal(typeof plugin.apply, 'function')
  assert.ok(plugin.Config)
})

await test('注册了两个工具 + 面板路由', () => {
  assert.deepEqual(tools.map((t) => t.name).sort(), ['meet2ai_models', 'meet2ai_quota'])
  assert.equal(routes.length, 1)
  assert.equal(routes[0].path, '/api-meet2ai/panel')
})

await test('未接入:没有 provider,status 显示未绑定', async () => {
  assert.equal(adapters.size, 0)
  const { data } = await callPanel({ action: 'status' })
  assert.equal(data.ok, true)
  assert.equal(data.bound, false)
  assert.equal(data.links.topup, server.baseURL + '/console/topup')
})

await test('注册新账号 → 自动每个分组建一把 Key → 热挂 provider', async () => {
  const { data } = await callPanel({
    action: 'register',
    email: 'fresh@example.com',
    password: 'pass123456',
    code: CODE,
    username: 'fresh',
    scope: 'all',
  })
  assert.equal(data.ok, true, JSON.stringify(data))
  assert.equal(data.keyCount, server.groups.length)
  assert.equal(data.created, server.groups.length)
  assert.deepEqual(data.failures, [])
  assert.equal(adapters.size, server.groups.length)
  assert.deepEqual([...adapters.keys()].sort(), ['meet2ai-1', 'meet2ai-2', 'meet2ai-3'])
  assert.match(adapters.get('meet2ai-1').providerInfo('meet2ai-1').name, new RegExp('meet2ai · '))
})

await test('status:显示账号、分组掩码、余额(按站点 quota_per_unit 换算)', async () => {
  const { data } = await callPanel({ action: 'status' })
  assert.equal(data.bound, true)
  assert.equal(data.account.username, 'fresh')
  assert.equal(data.groups.length, server.groups.length)
  assert.match(data.groups[0].keyMasked, /^sk-toke\*\*\*\*/)
  assert.equal(data.sessionValid, true)
  // 新账号 quota=0 → 余额 $0.00
  assert.equal(data.quota.remainUsd, 0)
})

await test('每个分组的 provider 都能列模型', async () => {
  for (const [id, adapter] of adapters) {
    const models = await adapter.listModels()
    assert.ok(models.length >= 1, id + ' 应该有模型')
    assert.equal(models[0].provider, id)
  }
})

await test('会话维度:调过中转站的会话会被记下来(额度提示只给这些会话)', async () => {
  const adapter = adapters.get('meet2ai-1')
  const chunks = []
  for await (const chunk of adapter.stream({
    provider: 'meet2ai-1',
    model: 'claude-sonnet-5',
    sessionId: 'sess-abc',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
  })) chunks.push(chunk)
  assert.ok(chunks.length > 0)
  const { data } = await callPanel({ action: 'status' })
  assert.ok(data.sessions, 'status 要带 sessions')
  assert.equal(typeof data.sessions['sess-abc'], 'number')
  assert.ok(data.sessions['sess-abc'] > 0)
  assert.equal(data.sessions['sess-other'], undefined)
})

await test('已有账号登录:复用同名令牌,不重复建', async () => {
  const before = server.tokens.length
  const { data } = await callPanel({
    action: 'login',
    username: 'demo@example.com',
    password: 'demo123456',
    scope: 'all',
  })
  assert.equal(data.ok, true, JSON.stringify(data))
  assert.equal(data.reused, server.groups.length)
  assert.equal(data.created, 0)
  assert.equal(server.tokens.length, before)
  assert.equal(data.account.username, 'demo')
  assert.equal(data.keyCount, server.groups.length)
})

await test('站点限制:密码不足 8 位 / 用户名超长直接拦下', async () => {
  const short = await callPanel({ action: 'register', email: 'short@example.com', password: '123456', code: CODE })
  assert.equal(short.data.ok, false)
  assert.equal(short.data.code, 'BAD_INPUT')
  assert.match(short.data.msg, /8 位/)

  const longName = await callPanel({
    action: 'register',
    email: 'long@example.com',
    password: 'pass123456',
    code: CODE,
    username: 'a'.repeat(21),
  })
  assert.equal(longName.data.ok, false)
  assert.equal(longName.data.code, 'BAD_INPUT')
  assert.match(longName.data.msg, /20/)
})

await test('用户名留空时用邮箱前缀自动生成', async () => {
  const { data } = await callPanel({
    action: 'register',
    email: 'auto.name+tag@example.com',
    password: 'pass123456',
    code: CODE,
  })
  // + 和 . 会被清洗掉,只留下合法字符
  assert.equal(data.ok, true, JSON.stringify(data))
  assert.match(data.account.username, /^[a-z0-9_.-]{1,20}$/)
})

await test('用户名撞车时自动换一个再注册', async () => {
  const first = await callPanel({
    action: 'register',
    email: 'dup1@example.com',
    password: 'pass123456',
    code: CODE,
    username: 'dupuser',
  })
  assert.equal(first.data.ok, true, JSON.stringify(first.data))

  const second = await callPanel({
    action: 'register',
    email: 'dup2@example.com',
    password: 'pass123456',
    code: CODE,
    username: 'dupuser',
  })
  assert.equal(second.data.ok, true, JSON.stringify(second.data))
  assert.notEqual(second.data.account.username, 'dupuser')
})

await test('邮箱已注册过再点注册:自动改用登录,不重复建账号', async () => {
  const email = 'again@example.com'
  const first = await callPanel({ action: 'register', email, password: 'pass123456', code: CODE })
  assert.equal(first.data.ok, true, JSON.stringify(first.data))
  // 同一邮箱再点一次「注册」:站点会说用户已存在,面板应改用同样的密码登录,而不是换个用户名再建一个
  const second = await callPanel({ action: 'register', email, password: 'pass123456', code: CODE })
  assert.equal(second.data.ok, true, JSON.stringify(second.data))
  assert.equal(second.data.account.username, first.data.account.username)
  assert.match(second.data.msg, /已经注册过/)
})

await test('失败项会带回面板(不炸整个流程)', async () => {
  const { data } = await callPanel({
    action: 'register',
    email: 'bad@example.com',
    password: 'pass123456',
    code: '999999',
  })
  assert.equal(data.ok, false)
  assert.match(data.msg, /验证码/)
})

await test('充值:status 带上站点充值配置', async () => {
  const { data } = await callPanel({ action: 'status' })
  assert.equal(data.ok, true, JSON.stringify(data))
  assert.ok(data.topup, 'status 要带 topup 配置')
  assert.equal(data.topup.enabled, true)
  assert.ok(data.topup.methods.length >= 2)
  assert.deepEqual(data.topup.amounts, [10, 25, 50, 100])
})

await test('充值:下单拿到二维码地址', async () => {
  const { data } = await callPanel({ action: 'topup', amount: 10, method: 'wxpay' })
  assert.equal(data.ok, true, JSON.stringify(data))
  assert.match(data.tradeNo, /^MOCKTRADE/)
  assert.match(data.qrUrl, /^https:\/\/z-pay\.cn\/qrcode\//)
  assert.equal(data.money, 10)
})

await test('充值:付完之后 topupStatus 报告已支付与新余额', async () => {
  const order = await callPanel({ action: 'topup', amount: 25, method: 'alipay' })
  assert.equal(order.data.ok, true, JSON.stringify(order.data))
  const before = await callPanel({ action: 'status' })
  const paid = await fetch(server.baseURL + '/epay/mark-paid?trade=' + encodeURIComponent(order.data.tradeNo))
  assert.equal(paid.status, 200)
  const { data } = await callPanel({ action: 'topupStatus', tradeNo: order.data.tradeNo })
  assert.equal(data.ok, true)
  assert.equal(data.paid, true)
  assert.ok(data.remainUsd > (before.data.quota.remainUsd ?? 0), '支付后余额要变大')
})

await test('手动粘贴 Key:校验后作为默认 provider', async () => {
  const { data } = await callPanel({ action: 'save', apiKey: GOOD_API_KEY })
  assert.equal(data.ok, true, JSON.stringify(data))
  assert.ok(adapters.has('meet2ai'))
  assert.ok(data.keyCount >= 1)
})

await test('unbind 解绑:清空 Key 并卸掉所有 provider', async () => {
  const { data } = await callPanel({ action: 'clear' })
  assert.equal(data.bound, false)
  assert.equal(adapters.size, 0)
  assert.ok(disposedProviders >= 1)
})

await test('方法不对 405 / 跨站 403', async () => {
  const res = makeRes()
  const req = makeReq({ action: 'status' })
  req.method = 'GET'
  await routes[0].handler(req, res)
  assert.equal(res.statusCode, 405)

  const blocked = await callPanel({ action: 'status' }, { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' })
  assert.equal(blocked.status, 403)
  assert.equal(blocked.data.code, 'ORIGIN')
})

await test('headless(无 tools / webServer)也能加载', () => {
  const bare = {
    llm: { registerAdapter: () => () => {} },
    get: () => undefined,
    inject: () => {
      throw new Error('no webServer')
    },
    on: () => {},
  }
  assert.doesNotThrow(() => plugin.apply(bare, config))
})

await server.close()
console.log('\n' + passed + ' passed, ' + failed + ' failed')
if (failed > 0) process.exit(1)
