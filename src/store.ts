import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/**
 * 本机状态文件:账号信息 + 每个分组一把 Key。
 * 只写在当前用户目录(`~/.dsh-meet2ai/creds.json`,权限 600),
 * 不进插件包、不进对话、不进日志;界面上只显示掩码。
 */
const DIR = join(homedir(), '.dsh-meet2ai')
const FILE = join(DIR, 'creds.json')

export interface StoredKey {
  /** 分组名,空串表示"不分组的默认 Key"(手动粘贴的 Key 就是这种) */
  group: string
  /** sk- 开头的完整 Key */
  key: string
  /** 站点侧的令牌 id,用于后续取完整 Key 或删除 */
  tokenId?: number
  /** 站点侧的令牌名 */
  name: string
  createdAt?: number
}

export interface StoredAccount {
  id?: number
  username?: string
  displayName?: string
  email?: string
  /** 账号当前分组(站点返回的原始字符串,可能是逗号分隔的多个) */
  group?: string
}

export interface StoredState {
  baseURL?: string
  account?: StoredAccount
  keys: StoredKey[]
  /** 登录得到的会话 Cookie,缓存起来省一次登录;失效就重新登 */
  session?: { cookie: string; at: number }
  updatedAt?: number
}

const EMPTY: StoredState = { keys: [] }

/** 读取本机状态;不存在/损坏/旧格式都尽量兼容 */
export function loadState(): StoredState {
  try {
    const raw = readFileSync(FILE, 'utf8')
    const parsed = JSON.parse(raw) as any
    if (!parsed || typeof parsed !== 'object') return { ...EMPTY }
    const keys: StoredKey[] = []
    if (Array.isArray(parsed.keys)) {
      for (const item of parsed.keys) {
        if (item && typeof item.key === 'string' && item.key) {
          keys.push({
            group: String(item.group ?? ''),
            key: String(item.key),
            tokenId: typeof item.tokenId === 'number' ? item.tokenId : undefined,
            name: String(item.name ?? 'DSH'),
            createdAt: typeof item.createdAt === 'number' ? item.createdAt : undefined,
          })
        }
      }
    }
    // 0.1.x 的老格式只有一个 apiKey:当成"默认分组"的一把 Key
    if (keys.length === 0 && typeof parsed.apiKey === 'string' && parsed.apiKey) {
      keys.push({ group: '', key: parsed.apiKey, name: '手动 Key' })
    }
    return {
      baseURL: typeof parsed.baseURL === 'string' ? parsed.baseURL : undefined,
      account: parsed.account && typeof parsed.account === 'object' ? parsed.account : undefined,
      keys,
      session:
        parsed.session && typeof parsed.session?.cookie === 'string'
          ? { cookie: parsed.session.cookie, at: Number(parsed.session.at ?? 0) }
          : undefined,
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : undefined,
    }
  } catch {
    return { ...EMPTY }
  }
}

/** 保存(权限 600);Windows 上 chmod 不生效但不报错 */
export function saveState(state: StoredState): void {
  mkdirSync(DIR, { recursive: true })
  const payload = JSON.stringify({ ...state, updatedAt: Date.now() }, null, 2)
  writeFileSync(FILE, payload, { encoding: 'utf8', mode: 0o600 })
  try {
    chmodSync(FILE, 0o600)
  } catch {
    // Windows 不支持该权限位,忽略
  }
}

/** 解绑:删掉本机状态文件 */
export function clearState(): void {
  try {
    rmSync(FILE, { force: true })
  } catch {
    // 删不掉不影响内存里的解绑
  }
}

export const statePath = FILE
