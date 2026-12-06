import type { RelayClient, RelayUser } from './account.js'
import type { StoredKey } from './store.js'

/** 站点令牌名上限是 50 字,统一用这个前缀,方便识别是插件建的 */
const TOKEN_PREFIX = 'DSH-'

/** 每建一个令牌/取一次 Key 之间的间隔,避免撞站点的接口限流 */
const STEP_DELAY_MS = 220

export interface OnboardInput {
  client: RelayClient
  /** all = 站点全部分组;entitled = 只建账号当前所属分组 */
  scope: 'all' | 'entitled'
  /** 已经存过的 Key:同分组的直接复用,不重复建令牌 */
  existing?: StoredKey[]
  onProgress?: (info: { done: number; total: number; group: string }) => void
}

export interface OnboardOutput {
  user: RelayUser
  keys: StoredKey[]
  /** 建失败的组合:不影响其他分组 */
  failures: Array<{ group: string; message: string }>
  /** 本次目标分组清单 */
  groups: string[]
  /** 站点上的全部分组 */
  siteGroups: string[]
  /** 账号自己在站点上的分组 */
  entitled: string[]
  created: number
  reused: number
}

export function tokenNameFor(group: string): string {
  return (TOKEN_PREFIX + group).slice(0, 50)
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * 一键接入:登录后读分组 → 每个分组一把 Key → 落成 StoredKey[]。
 *
 * 幂等:同名令牌(DSH-<分组>)已存在就复用,不会每次登录都堆一堆令牌。
 * 容错:某个分组建 Key 失败只记进 failures,其余分组照常完成。
 */
export async function onboard(input: OnboardInput): Promise<OnboardOutput> {
  const { client, scope, existing = [], onProgress } = input
  const user = await client.self()

  const siteGroups = await client.siteGroups()
  const siteOrder = siteGroups.map((g) => g.name)
  let entitled: string[] = []
  try {
    entitled = await client.entitledGroups()
  } catch {
    entitled = []
  }

  let groups: string[]
  if (scope === 'entitled' && entitled.length > 0) {
    groups = entitled
  } else if (siteOrder.length > 0) {
    groups = siteOrder
  } else {
    groups = entitled
  }

  const byGroup = new Map(existing.filter((k) => k.key).map((k) => [k.group, k]))
  const keys: StoredKey[] = []
  const failures: Array<{ group: string; message: string }> = []
  const pending: Array<{ group: string; name: string }> = []
  let reused = 0
  let created = 0

  // 先把已有的 Key 放回去,只给缺的分组排队建令牌
  for (const group of groups) {
    const hit = byGroup.get(group)
    if (hit) {
      keys.push(hit)
      reused++
      continue
    }
    pending.push({ group, name: tokenNameFor(group) })
  }

  // 站点上可能已经有同名令牌(比如上次中断了):先认领,再考虑新建
  let existingTokens = new Map<string, { id: number; name: string }>()
  if (pending.length > 0) {
    try {
      for (const t of await client.listTokens()) {
        existingTokens.set(t.name, { id: t.id, name: t.name })
      }
    } catch {
      // 列不出来不影响新建
    }
  }

  const needKey: Array<{ group: string; tokenId: number; name: string }> = []
  for (const item of pending) {
    const found = existingTokens.get(item.name)
    if (found) {
      needKey.push({ group: item.group, tokenId: found.id, name: item.name })
      continue
    }
    try {
      await client.createToken(item.name, item.group)
      created++
    } catch (e) {
      failures.push({ group: item.group, message: e instanceof Error ? e.message : String(e) })
    }
    await wait(STEP_DELAY_MS)
  }

  // 新建的令牌要重新列一次才能拿到 id
  if (needKey.length < pending.length - failures.length) {
    try {
      for (const t of await client.listTokens()) {
        existingTokens.set(t.name, { id: t.id, name: t.name })
      }
    } catch {
      // 列不出来时下面按名字找不到就记为失败
    }
    const queued = new Set(needKey.map((n) => n.name))
    for (const item of pending) {
      if (queued.has(item.name)) continue
      if (failures.some((f) => f.group === item.group)) continue
      const found = existingTokens.get(item.name)
      if (found) {
        needKey.push({ group: item.group, tokenId: found.id, name: item.name })
        queued.add(item.name)
      } else {
        failures.push({ group: item.group, message: '令牌已创建但站点列表里没找到它,请到站点「令牌」页手动复制 Key' })
      }
    }
  }

  // 取完整 Key:优先批量接口(一次请求),拿不到的再逐个补
  let done = reused
  const total = groups.length
  let batch: Map<number, string> = new Map()
  if (needKey.length > 0) {
    try {
      batch = await client.tokenKeys(needKey.map((n) => n.tokenId))
    } catch {
      batch = new Map()
    }
  }
  for (const item of needKey) {
    try {
      let key = batch.get(item.tokenId) ?? ''
      if (!key) {
        key = await client.tokenKey(item.tokenId)
        await wait(STEP_DELAY_MS)
      }
      if (!key) throw new Error('站点没有返回 Key')
      keys.push({ group: item.group, key, tokenId: item.tokenId, name: item.name, createdAt: Date.now() })
    } catch (e) {
      failures.push({ group: item.group, message: e instanceof Error ? e.message : String(e) })
    }
    done++
    onProgress?.({ done, total, group: item.group })
  }
  for (let i = done; i < total; i++) onProgress?.({ done: i + 1, total, group: '' })

  // 按站点分组顺序输出,界面上的顺序才稳定
  const order = new Map(groups.map((g, i) => [g, i]))
  keys.sort((a, b) => (order.get(a.group) ?? 999) - (order.get(b.group) ?? 999))

  return { user, keys, failures, groups, siteGroups: siteOrder, entitled, created, reused }
}
