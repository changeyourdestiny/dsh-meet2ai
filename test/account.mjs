// 冒烟测试二:控制台接口 + 一键接入(登录 → 按分组建 Key → 幂等复用)。
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join as joinPath } from 'node:path'
const TEST_HOME = mkdtempSync(joinPath(tmpdir(), 'dsh-meet2ai-test-'))
process.env.USERPROFILE = TEST_HOME
process.env.HOME = TEST_HOME

import { CODE, startMockServer } from './mock-server.mjs'

const BUILD = '../.test-build/'
const { RelayClient } = await import(BUILD + 'account.js')
const { onboard, tokenNameFor } = await import(BUILD + 'onboard.js')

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
const client = () => new RelayClient(server.baseURL, 10_000)

await test('登录:拿到会话与账号信息', async () => {
  const c = client()
  const user = await c.login('demo@example.com', 'demo123456')
  assert.equal(user.username, 'demo')
  assert.ok(c.hasSession)
  assert.match(c.cookieHeader, /session=/)
  const self = await c.self()
  assert.equal(self.email, 'demo@example.com')
  assert.equal(self.quota, 2500000)
})

await test('登录失败:错误密码给出站点原文', async () => {
  const c = client()
  await assert.rejects(() => c.login('demo@example.com', 'wrong'), /用户名或密码错误|incorrect/i)
})

await test('未登录访问 self → 401', async () => {
  const c = client()
  await assert.rejects(() => c.self(), (e) => {
    assert.equal(e.status, 401)
    return true
  })
})

await test('只带会话、不带 New-Api-User → 站点拒绝(线上踩过的坑)', async () => {
  const good = client()
  await good.login('demo@example.com', 'demo123456')
  assert.ok(good.currentUserId > 0, '登录后必须拿到用户 id')

  // 只把 Cookie 传下去、不传 id,复现线上那个 401
  const bare = new RelayClient(server.baseURL, 10_000, good.cookieHeader)
  await assert.rejects(() => bare.self(), /New-Api-User/)

  // 带上 id 就正常
  const withId = new RelayClient(server.baseURL, 10_000, good.cookieHeader, good.currentUserId)
  const self = await withId.self()
  assert.equal(self.username, 'demo')
})

await test('分组:公开接口能读到站点全部分组', async () => {
  const c = client()
  const groups = await c.siteGroups()
  assert.deepEqual(groups.map((g) => g.name), server.groups)
})

await test('注册:验证码错 → 失败;验证码对 → 注册并登录', async () => {
  const c = client()
  const message = await c.sendEmailCode('new@example.com')
  assert.match(message, /验证码/)

  await assert.rejects(
    () => c.register({ username: 'newbie', password: 'pass123456', email: 'new@example.com', code: '000000' }),
    /验证码/,
  )

  await c.register({ username: 'newbie', password: 'pass123456', email: 'new@example.com', code: CODE })
  // 站点注册不会自动登录,必须自己登一次
  assert.equal(c.hasSession, false)
  const user = await c.login('new@example.com', 'pass123456')
  assert.equal(user.username, 'newbie')
  assert.ok(c.hasSession)
})

await test('一键接入:每个分组一把 Key', async () => {
  const c = client()
  await c.login('demo@example.com', 'demo123456')
  const result = await onboard({ client: c, scope: 'all' })
  assert.deepEqual(result.groups, server.groups)
  assert.equal(result.keys.length, server.groups.length)
  for (const key of result.keys) {
    assert.match(key.key, /^sk-token-\d+-/)
    assert.ok(key.tokenId > 0)
    assert.equal(key.name, tokenNameFor(key.group))
  }
  assert.deepEqual(result.failures, [])
  assert.equal(result.created, server.groups.length)
  // 取 Key 走批量接口:3 个分组只该有 1 次批量调用、0 次逐个调用
  assert.ok(server.stats.batchKeyCalls >= 1)
  assert.equal(server.stats.singleKeyCalls, 0)
})

await test('再接入一次:复用已有 Key,不重复建令牌', async () => {
  const c = client()
  await c.login('demo@example.com', 'demo123456')
  const before = server.tokens.length
  const result = await onboard({ client: c, scope: 'all', existing: server.__existing ?? [] })
  // 这次没有 existing,但站点上已有同名令牌 → 认领而不是新建
  assert.equal(server.tokens.length, before)
  assert.equal(result.keys.length, server.groups.length)
  assert.equal(result.created, 0)
})

await test('scope=entitled 只建账号所属分组', async () => {
  const c = client()
  await c.login('demo@example.com', 'demo123456')
  const entitled = await c.entitledGroups()
  const result = await onboard({ client: c, scope: 'entitled' })
  assert.deepEqual(result.groups, entitled)
  assert.equal(result.keys.length, entitled.length)
})

await test('已有 Key 直接复用,不联网建令牌', async () => {
  const c = client()
  await c.login('demo@example.com', 'demo123456')
  const existing = server.groups.map((group, i) => ({
    group,
    key: 'sk-existing-' + i + '-aaaaaaaaaaaa',
    name: tokenNameFor(group),
  }))
  const before = server.tokens.length
  const result = await onboard({ client: c, scope: 'all', existing })
  assert.equal(server.tokens.length, before)
  assert.equal(result.reused, server.groups.length)
  assert.deepEqual(result.keys.map((k) => k.key), existing.map((k) => k.key))
})

await test('某个分组取 Key 失败不影响其他分组', async () => {
  const c = client()
  await c.login('demo@example.com', 'demo123456')
  // 让批量接口故意漏掉一把 Key,逐个兜底也失败 → 只该有 1 个失败项
  const originalBatch = c.tokenKeys.bind(c)
  c.tokenKeys = async (ids) => {
    const full = await originalBatch(ids)
    const first = [...full.keys()][0]
    if (first !== undefined) full.delete(first)
    return full
  }
  c.tokenKey = async () => {
    throw new Error('mock: 逐个取 Key 也失败')
  }
  const result = await onboard({ client: c, scope: 'all' })
  assert.equal(result.failures.length, 1, JSON.stringify(result.failures))
  assert.equal(result.keys.length, server.groups.length - 1)
  assert.match(result.failures[0].message, /mock/)
})

await test('分组提示:default 这种容器分组不该报错(线上误报过的坑)', async () => {
  const { groupWarnings } = await import(BUILD + 'panel.js')
  // 站点分组表里没有 default,但 new-api 的可用分组 = 站点分组表 ∪ 账号自己的分组,
  // 账号照样能用所有分组建 Key、调模型 —— 这里必须保持沉默,不然会把人吓去改站点配置。
  assert.deepEqual(groupWarnings('default', ['常用GPT', 'grok']), [])
  assert.deepEqual(groupWarnings(undefined, ['常用GPT']), [])
  // 真正有问题的情况:站点一个分组都没返回
  const warn = groupWarnings('default', [])
  assert.equal(warn.length, 1)
  assert.match(warn[0], /分组/)
})

const { buildCashierUrl, payUrlFromCashier, qrImageFor, createTopup, readTopupStatus } = await import(BUILD + 'topup.js')

await test('充值:收银台地址拼接与二维码地址算法', async () => {
  assert.equal(buildCashierUrl('https://x.test/submit', { a: 1, b: 'c d' }), 'https://x.test/submit?a=1&b=c%20d')
  assert.equal(buildCashierUrl('https://x.test/submit?z=1', { a: 2 }), 'https://x.test/submit?z=1&a=2')
  const payUrl = 'https://pay.test/wx?O_id=7&sign=abc'
  const cashier = 'https://gate.test/pay.html?info=' + encodeURIComponent(Buffer.from(JSON.stringify({ url: payUrl })).toString('base64'))
  assert.equal(payUrlFromCashier(cashier), payUrl)
  assert.equal(qrImageFor(payUrl), 'https://z-pay.cn/qrcode/' + encodeURIComponent(Buffer.from(payUrl).toString('base64')) + '.jpg')
})

await test('充值:下单 → 跟随 302 拿到二维码 → 轮询到支付成功', async () => {
  const c = client()
  await c.login('demo@example.com', 'demo123456')
  const order = await createTopup({ client: c, baseURL: server.baseURL, amount: 10, method: 'wxpay' })
  assert.match(order.tradeNo, /^MOCKTRADE/)
  assert.match(String(order.qrUrl), /^https:\/\/z-pay\.cn\/qrcode\//)
  assert.equal(order.money, 10)
  assert.equal((await readTopupStatus(c, order.tradeNo)).paid, false)
  const res = await fetch(server.baseURL + '/epay/mark-paid?trade=' + encodeURIComponent(order.tradeNo))
  assert.equal(res.status, 200)
  const done = await readTopupStatus(c, order.tradeNo)
  assert.equal(done.paid, true)
  assert.equal(done.status, 'success')
})

await server.close()
console.log('\n' + passed + ' passed, ' + failed + ' failed')
if (failed > 0) process.exit(1)
