// 客户端面板契约测试:在沙箱里加载 client/index.js,
// 验证 __ModuleLoader__ 协议、导出形状、settings.section 注册、首屏渲染不炸。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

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

const source = readFileSync(new URL('../client/index.js', import.meta.url), 'utf8')

function makeReact() {
  const calls = []
  const React = {
    createElement(type, props, ...children) {
      return { type, props: props || {}, children: children.flat() }
    },
    useState(initial) {
      return [typeof initial === 'function' ? initial() : initial, () => {}]
    },
    useEffect() {
      /* 不跑副作用:首屏渲染不依赖网络 */
    },
    Fragment: 'Fragment',
    createContext(value) {
      return { Provider: 'Provider', _value: value }
    },
  }
  React.__calls = calls
  return React
}

function load() {
  let captured = null
  const win = {
    __ModuleLoader__: {
      load(entry) {
        captured = entry
      },
    },
  }
  const sandbox = {
    window: win,
    document: { documentElement: { lang: 'zh-CN' }, createElement: () => ({}), body: {} },
    navigator: { language: 'zh-CN', clipboard: { writeText: () => Promise.resolve() } },
    localStorage: { getItem: () => null, setItem: () => {} },
    fetch: async () => ({ json: async () => ({ ok: true }) }),
    console,
    setTimeout,
    JSON,
    Object,
    String,
    Number,
    Boolean,
    Array,
    Math,
    isFinite,
    encodeURIComponent,
  }
  vm.createContext(sandbox)
  vm.runInContext(source, sandbox, { filename: 'client/index.js' })
  assert.ok(captured, '必须调用 window.__ModuleLoader__.load({ id, factory })')
  const React = makeReact()
  const moduleExports = captured.factory((id) => {
    if (id === 'react') return React
    throw new Error('unexpected require: ' + id)
  })
  return { entry: captured, moduleExports, React }
}

const { entry, moduleExports, React } = load()

await test('__ModuleLoader__ 的 id 与包名一致', () => {
  assert.equal(entry.id, 'dsh-meet2ai')
})

await test('导出 name / inject / apply', () => {
  assert.equal(moduleExports.name, 'dsh-meet2ai')
  // 数组来自 vm 的 Realm,用值比较而不是 deepEqual(避免原型不同)
  assert.equal(moduleExports.inject.length, 1)
  assert.equal(moduleExports.inject[0], 'slots')
  assert.equal(typeof moduleExports.apply, 'function')
})

await test('apply 注册四个槽位,设置页标签是 meet2ai', () => {
  const registered = []
  const injected = []
  const ctx = {
    slots: {
      inject(name, fn) {
        injected.push(name)
        fn()
      },
      register(spec, component) {
        registered.push({ spec, component })
      },
    },
  }
  moduleExports.apply(ctx)
  // 设置页 + 会话标题栏余额 + 每轮用量行 + 充值弹层
  assert.deepEqual(injected, [
    'settings.section',
    'conversation.session.header.utilities',
    'conversation.chat.turnTail',
    'shell.overlay',
  ])
  assert.equal(registered.length, 4)
  const names = registered.map((item) => item.spec.name)
  assert.deepEqual(names, injected)
  const { spec, component } = registered[0]
  assert.equal(spec.name, 'settings.section')
  assert.equal(spec.id, 'dsh-meet2ai')
  assert.equal(spec.label(), 'meet2ai')
  assert.equal(typeof component, 'function')
})
await test('首屏(未加载完)渲染不抛异常', () => {
  const registered = []
  moduleExports.apply({
    slots: {
      inject: (_n, fn) => fn(),
      register: (spec, component) => registered.push({ spec, component }),
    },
  })
  const tree = registered[0].component()
  assert.ok(tree && tree.type, '需要返回一棵 React 元素树')
  const text = JSON.stringify(tree, (k, v) => (typeof v === 'function' ? '[fn]' : v))
  assert.match(text, /meet2ai/)
})

await test('slots 服务缺失时只告警不抛', () => {
  const origWarn = console.warn
  let warned = 0
  console.warn = () => {
    warned++
  }
  try {
    assert.doesNotThrow(() => moduleExports.apply({}))
  } finally {
    console.warn = origWarn
  }
  assert.equal(warned, 1)
})

await test('四个槽位组件首屏都能渲染(不联网)', () => {
  const registered = []
  moduleExports.apply({
    slots: { inject: (_n, fn) => fn(), register: (spec, component) => registered.push({ spec, component }) },
  })
  for (const item of registered) {
    const tree = item.component({ sessionId: 's1', seq: 3 })
    assert.ok(tree === null || tree.type, item.spec.name + ' 需要返回元素或 null')
  }
})

console.log('\n' + passed + ' passed, ' + failed + ' failed')
if (failed > 0) process.exit(1)
