// 冒烟测试一:模型目录、流式映射、错误映射、余额。
// 全部打本地假站点(test/mock-server.mjs),不出网、不花钱、不碰真实 home。
import assert from 'node:assert/strict'
// 把 home 指到临时目录,测试永远不碰用户真实的 ~/.dsh-meet2ai
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join as joinPath } from 'node:path'
const TEST_HOME = mkdtempSync(joinPath(tmpdir(), 'dsh-meet2ai-test-'))
process.env.USERPROFILE = TEST_HOME
process.env.HOME = TEST_HOME

import { GOOD_API_KEY, startMockServer } from './mock-server.mjs'

const BUILD = '../.test-build/'
const { Meet2AiAdapter } = await import(BUILD + 'adapter.js')
const { KeyRing, normalizeKey, maskKey } = await import(BUILD + 'keyring.js')
const { parseModels, isChatModel, modelLimits } = await import(BUILD + 'catalog.js')
const { getQuota, formatUsd } = await import(BUILD + 'quota.js')
const { LlmError } = await import('@deepseek-ai/dsh-llm')

let passed = 0
let failed = 0
async function test(name, fn) {
  try {
    await fn()
    passed++
    console.log('PASS  ' + name)
  } catch (e) {
    failed++
    console.log('FAIL  ' + name + '\n      ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n      ') : e))
  }
}

const cfg = (baseURL) => ({
  baseURL,
  apiKey: '',
  requestTimeout: 20,
  proxy: '',
  tokenPath: '/console/token',
  topupPath: '/console/topup',
})

function ringWith(key, group = '') {
  const ring = new KeyRing()
  ring.replace(key ? [{ group, key, name: 'test' }] : [])
  return ring
}

const userMessage = (text) => ({
  provider: 'meet2ai-1',
  model: 'claude-sonnet-5',
  messages: [{ role: 'user', content: [{ type: 'text', text }] }],
})

function collect(adapter, options) {
  const chunks = []
  return (async () => {
    for await (const chunk of adapter.stream(options)) chunks.push(chunk)
    return chunks
  })()
}

// ---------- 纯函数 ----------
await test('normalizeKey 清洗粘贴内容', () => {
  assert.equal(normalizeKey('  sk-abc  '), 'sk-abc')
  assert.equal(normalizeKey('abc123'), 'sk-abc123')
  assert.equal(normalizeKey('Bearer sk-xyz'), 'sk-xyz')
  assert.equal(normalizeKey('"sk-q"'), 'sk-q')
  assert.equal(normalizeKey(''), '')
})

await test('maskKey 只露头尾', () => {
  assert.equal(maskKey('sk-1234567890abcdef'), 'sk-1234****cdef')
  assert.equal(maskKey('short'), 'short****')
})

await test('KeyRing 每组一个 provider,分组名跟着走', () => {
  const ring = new KeyRing()
  ring.replace([
    { group: '常用GPT', key: 'sk-aaaaaaaaaaaaaaaa', name: 'a' },
    { group: 'JH-国产模型', key: 'sk-bbbbbbbbbbbbbbbb', name: 'b' },
    { group: '', key: 'sk-cccccccccccccccc', name: 'c' },
  ])
  assert.deepEqual(ring.all.map((k) => k.providerId), ['meet2ai-1', 'meet2ai-2', 'meet2ai'])
  assert.equal(ring.find('meet2ai-2').group, 'JH-国产模型')
  assert.equal(ring.describe()[0].keyMasked, 'sk-aaaa****aaaa')
  assert.throws(() => new KeyRing().require(), (e) => e instanceof LlmError && e.code === 'AUTH')
})

await test('isChatModel 过滤生图/向量模型', () => {
  assert.equal(isChatModel('claude-sonnet-5'), true)
  assert.equal(isChatModel('gpt-image-1'), false)
  assert.equal(isChatModel('text-embedding-3-large'), false)
  assert.equal(isChatModel('whisper-1'), false)
  assert.equal(isChatModel('gemini-2.5-pro'), true)
})

await test('parseModels 去重并保留站点顺序', () => {
  const list = parseModels({
    data: [{ id: 'b-model', owned_by: 'x' }, { id: 'a-model' }, { id: 'b-model' }, { id: 'gpt-image-2' }],
  })
  assert.deepEqual(list.map((m) => m.id), ['b-model', 'a-model'])
})

await test('modelLimits 给保守默认值', () => {
  assert.equal(modelLimits('gemini-3-pro').contextWindow, 1000000)
  assert.equal(modelLimits('claude-sonnet-5').contextWindow, 200000)
  assert.equal(modelLimits('whatever').maxTokens, 8192)
})

// ---------- 正常链路 ----------
const okServer = await startMockServer()

await test('listModels 只给对话模型,provider 跟着分组', async () => {
  const ring = ringWith(GOOD_API_KEY, '常用GPT')
  const adapter = new Meet2AiAdapter(cfg(okServer.baseURL), ring, 'meet2ai-1')
  const models = await adapter.listModels()
  assert.deepEqual(models.map((m) => m.id), ['claude-sonnet-5', 'gpt-5.4', 'deepseek-v4-pro', 'gemini-2.5-pro'])
  assert.equal(models[0].provider, 'meet2ai-1')
  assert.match(adapter.providerInfo('meet2ai-1').name, /常用GPT/)
})

await test('没有 Key 时模型列表为空,调用给出可执行提示', async () => {
  const ring = ringWith('')
  const adapter = new Meet2AiAdapter(cfg(okServer.baseURL), ring, 'meet2ai')
  assert.deepEqual(await adapter.listModels(), [])
  await assert.rejects(() => collect(adapter, userMessage('hi')), (e) => {
    assert.ok(e instanceof LlmError)
    assert.equal(e.code, 'AUTH')
    assert.match(e.message, /设置/)
    return true
  })
})

await test('流式:文本 + 推理 + 工具调用 + usage + finish', async () => {
  const ring = ringWith(GOOD_API_KEY, '常用GPT')
  const adapter = new Meet2AiAdapter(cfg(okServer.baseURL), ring, 'meet2ai-1')
  const chunks = await collect(adapter, userMessage('现在几点'))

  assert.equal(chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join(''), '你好,世界')
  assert.equal(chunks.filter((c) => c.type === 'reasoning-delta').map((c) => c.text).join(''), '想一想')

  const toolEnd = chunks.find((c) => c.type === 'block-end' && c.block.type === 'tool-call')
  assert.equal(toolEnd.block.name, 'get_time')
  assert.equal(toolEnd.block.arguments, '{"tz":"Asia/Shanghai"}')

  assert.deepEqual(chunks.find((c) => c.type === 'usage').usage, {
    inputTokens: 70,
    outputTokens: 20,
    cacheReadTokens: 30,
  })
  assert.deepEqual(chunks.find((c) => c.type === 'finish').reason, { kind: 'tool-calls' })
})

await test('余额:剩余额度与近 30 天消耗', async () => {
  const quota = await getQuota(okServer.baseURL, GOOD_API_KEY, { timeoutMs: 5000 })
  assert.equal(quota.supported, true)
  assert.equal(quota.remainUsd, 12.5)
  assert.equal(quota.usedUsd, 12.34)
  assert.equal(formatUsd(12.5), '$12.50')
  assert.equal(formatUsd(0.0123), '$0.0123')
})

await okServer.close()

// ---------- 失败链路 ----------
const authServer = await startMockServer()
await test('401:Key 失效给出换 Key 的提示', async () => {
  const ring = ringWith('sk-dead-key-0000000000', 'x')
  const adapter = new Meet2AiAdapter(cfg(authServer.baseURL), ring, 'meet2ai-1')
  await assert.rejects(() => collect(adapter, userMessage('hi')), (e) => {
    assert.equal(e.code, 'AUTH')
    assert.match(e.message, /Key/)
    return true
  })
})
await authServer.close()

const quotaServer = await startMockServer({ mode: 'quota' })
await test('403 insufficient_user_quota → QUOTA 且提示充值/换分组', async () => {
  const ring = ringWith(GOOD_API_KEY, 'g')
  const adapter = new Meet2AiAdapter(cfg(quotaServer.baseURL), ring, 'meet2ai-1')
  await assert.rejects(() => collect(adapter, userMessage('hi')), (e) => {
    assert.equal(e.code, 'QUOTA')
    assert.match(e.message, /额度/)
    return true
  })
})
await quotaServer.close()

const nonsseServer = await startMockServer({ mode: 'nonsse' })
await test('200 + 非 SSE 的错误体 → BAD_GATEWAY(不能当空回复)', async () => {
  const ring = ringWith(GOOD_API_KEY, 'g')
  const adapter = new Meet2AiAdapter(cfg(nonsseServer.baseURL), ring, 'meet2ai-1')
  await assert.rejects(() => collect(adapter, userMessage('hi')), (e) => {
    assert.equal(e.code, 'BAD_GATEWAY')
    return true
  })
})
await nonsseServer.close()

const emptyServer = await startMockServer({ mode: 'empty' })
await test('空回复 → 明确报错,不静默成功', async () => {
  const ring = ringWith(GOOD_API_KEY, 'g')
  const adapter = new Meet2AiAdapter(cfg(emptyServer.baseURL), ring, 'meet2ai-1')
  await assert.rejects(() => collect(adapter, userMessage('hi')), (e) => {
    assert.equal(e.code, 'BAD_GATEWAY')
    assert.match(e.message, /空回复/)
    return true
  })
})
await emptyServer.close()

await test('站点没有账单接口 → supported=false 但仍可用对话', async () => {
  const quota = await getQuota('http://127.0.0.1:1', GOOD_API_KEY, { timeoutMs: 500 })
  assert.equal(quota.supported, false)
  assert.ok(quota.note)
})

const { toLlmModels } = await import(BUILD + 'catalog.js')
const { setRatios, getRatio, formatRatio } = await import(BUILD + 'ratios.js')

await test('模型列表:分组倍率挂成 ×倍率 角标', async () => {
  setRatios([
    { name: '常用GPT', ratio: 0.3625 },
    { name: 'grok', ratio: 1 },
  ])
  assert.equal(formatRatio(0.3625), '×0.3625')
  assert.equal(formatRatio(1), '×1')
  assert.equal(formatRatio(7.8), '×7.8')
  assert.equal(getRatio('常用GPT'), 0.3625)
  assert.equal(getRatio('不存在的分组'), undefined)

  const models = [{ id: 'gpt-5.6' }, { id: 'claude-sonnet-4-6' }]
  const withRatio = toLlmModels('meet2ai-1', models, 0.3625)
  assert.equal(withRatio.length, 2)
  assert.equal(withRatio[0].name, 'gpt-5.6')
  assert.equal(withRatio[0].badge.text, '×0.3625')
  assert.equal(withRatio[0].badge.tone, 'neutral')
  assert.equal(withRatio[0].id, 'gpt-5.6')

  const noRatio = toLlmModels('meet2ai-1', models)
  assert.equal(noRatio[0].badge, undefined)
})

console.log('\n' + passed + ' passed, ' + failed + ' failed')
if (failed > 0) process.exit(1)
