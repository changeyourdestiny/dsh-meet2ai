import type { Context } from '@deepseek-ai/cordis'
import { Config, DEFAULT_BASE_URL } from './config.js'
import type { Meet2AiConfig } from './config.js'
import { Meet2AiAdapter } from './adapter.js'
import { RelayClient } from './account.js'
import { setRatios } from './ratios.js'
import { KeyRing, normalizeKey } from './keyring.js'
import { registerPanel, type PanelLinks } from './panel.js'
import { applyProxy, resolveProxy, setProbeUrl, watchProxy } from './proxy.js'
import { clearState, loadState, saveState, type StoredKey, type StoredState } from './store.js'
import { createRelayTools } from './tools.js'

export const name = 'meet2ai'

export const inject = ['llm']

export { Config }

function trimSlash(url: string): string {
  return String(url || DEFAULT_BASE_URL).trim().replace(/\/+$/, '') || DEFAULT_BASE_URL
}

/** 把配置里的相对路径拼成完整站点链接 */
function buildLinks(config: Meet2AiConfig): PanelLinks {
  const base = trimSlash(config.baseURL)
  return {
    site: base,
    login: base + '/login',
    register: base + '/register',
    token: base + String(config.tokenPath || '/console/token'),
    topup: base + String(config.topupPath || '/console/topup'),
    pricing: base + '/pricing',
  }
}

/** 插件行被 Cordis 加载后的入口 */
export function apply(ctx: Context, config: Meet2AiConfig) {
  const baseURL = trimSlash(config.baseURL)
  const effective: Meet2AiConfig = { ...config, baseURL }

  // 受限网络:配置了代理(或环境变量里有)就把 fetch 换成走代理的版本,先于任何请求生效
  applyProxy(resolveProxy(effective.proxy))
  setProbeUrl(baseURL)

  let state: StoredState = loadState()

  // 插件配置里显式写了 apiKey:当成额外的一把"手动 Key"并进来(不覆盖面板里已经接入的)
  const configKey = normalizeKey(String(config.apiKey ?? ''))
  if (configKey && !state.keys.some((k) => k.key === configKey)) {
    state = { ...state, keys: [...state.keys, { group: '', key: configKey, name: '插件配置里的 Key' }] }
  }

  const keyring = new KeyRing()
  keyring.replace(state.keys)

  const disposers: Array<() => void> = []
  /** providerId → 注销函数:分组增减时要热挂/热卸 */
  const providers = new Map<string, () => void>()

  /** 按当前 Key 集合热挂 provider:每个分组在 DSH 里是一个独立 provider */
  function syncProviders(): void {
    const wanted = new Set(keyring.all.map((k) => k.providerId))
    for (const [id, dispose] of [...providers]) {
      if (wanted.has(id)) continue
      try {
        dispose()
      } catch {
        // 已释放则忽略
      }
      providers.delete(id)
    }
    for (const id of wanted) {
      if (providers.has(id)) continue
      try {
        const adapter = new Meet2AiAdapter(effective, keyring, id)
        providers.set(id, ctx.llm.registerAdapter([id], adapter))
      } catch (e) {
        console.warn('[meet2ai] provider 注册失败', id, e)
      }
    }
  }

  syncProviders()

  // 启动时用已保存的会话拉一次分组倍率:模型选择器要在用户打开面板之前就能显示 ×倍率
  if (state.session?.cookie) {
    const session = state.session.cookie
    const userId = state.account?.id
    void (async () => {
      try {
        const client = new RelayClient(baseURL, effective.requestTimeout * 1000, session, userId)
        setRatios(await client.siteGroups())
      } catch (e) {
        console.warn('[meet2ai] 启动时读取分组倍率失败', e instanceof Error ? e.message : e)
      }
    })()
  }

  // 断网期间每 30 秒重新探测本机代理:事后打开加速器就能自动接上,不用重启 DSH
  disposers.push(
    watchProxy((s) => {
      console.warn('[meet2ai] 本机代理已恢复,自动接管', s.url)
    }),
  )

  const links = buildLinks(effective)

  /** 状态变更的统一出口:落盘 → 重建 KeyRing → 热挂 provider */
  function applyState(next: StoredState): void {
    state = next
    try {
      if (next.keys.length === 0 && !next.account && !next.session) clearState()
      else saveState(next)
    } catch (e) {
      console.warn('[meet2ai] 保存本机状态失败', e)
    }
    keyring.replace(state.keys)
    syncProviders()
  }

  // 查余额/查模型工具:宿主存在 tools 服务时注册,headless 无 tools 时静默跳过
  const tools = (ctx as any).get?.('tools') as
    | { register(definition: unknown): () => void }
    | undefined
  if (tools) {
    for (const tool of createRelayTools({
      baseURL,
      requestTimeoutMs: effective.requestTimeout * 1000,
      keyring,
      getState: () => state,
      topupUrl: links.topup,
    })) {
      disposers.push(tools.register(tool))
    }
  }

  // 设置页面板:宿主有 webServer 时挂自己的 HTTP 路由(注册/登录/建 Key/余额/充值)
  const ctxAny = ctx as any
  try {
    if (typeof ctxAny.inject === 'function') {
      ctxAny.inject(['webServer'], (webCtx: any) => {
        const dispose = registerPanel(webCtx?.webServer, {
          baseURL,
          requestTimeoutMs: effective.requestTimeout * 1000,
          keyring,
          links,
          getState: () => state,
          applyState,
          async saveManualKey(key: string, group: string): Promise<StoredKey[]> {
            const rest = state.keys.filter((k) => k.group !== group)
            const entry: StoredKey = {
              group,
              key,
              name: group ? `DSH-${group}`.slice(0, 50) : '手动 Key',
              createdAt: Date.now(),
            }
            applyState({ ...state, keys: [...rest, entry] })
            return state.keys
          },
          clearAll() {
            applyState({ keys: [] })
          },
        })
        disposers.push(dispose)
      })
    }
  } catch {
    // 纯 CLI 环境没有 webServer:面板不可用,对话能力不受影响
  }

  ctx.on('dispose' as any, () => {
    for (const dispose of disposers) {
      try {
        dispose()
      } catch {
        // 已释放则忽略
      }
    }
    for (const dispose of providers.values()) {
      try {
        dispose()
      } catch {
        // 已释放则忽略
      }
    }
  })
}
