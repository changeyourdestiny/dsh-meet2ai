import { LlmError } from '@deepseek-ai/dsh-llm'
import type { StoredKey } from './store.js'

/** 一把可以拿去请求站点的 Key,连同它归属的分组 */
export interface GroupKey {
  /** DSH 里的 provider id,形如 meet2ai / meet2ai-2 */
  providerId: string
  /** 分组名;空串表示手动 Key(不绑分组) */
  group: string
  key: string
}

/** 清洗用户粘贴的 Key:去掉空格/引号/多余的 Bearer 前缀,补上缺失的 sk- */
export function normalizeKey(raw: string): string {
  let key = String(raw ?? '').trim()
  key = key.replace(/^["'`]/, '').replace(/["'`]$/, '')
  key = key.replace(/\s+/g, '')
  key = key.replace(/^bearer/i, '').trim()
  if (!key) return ''
  if (!/^sk-/i.test(key)) key = 'sk-' + key
  return key
}

/** Key 掩码:短 Key 只留前缀,避免把可用凭证显示在界面上 */
export function maskKey(key: string): string {
  const k = String(key ?? '')
  if (!k) return ''
  if (k.length <= 14) return k.slice(0, 6) + '****'
  return k.slice(0, 7) + '****' + k.slice(-4)
}

/**
 * 多分组的 Key 集合。每个分组在 DSH 里就是一个独立 provider,
 * 这样模型选择器里能按分组挑模型,而每组用的 Key 正是站点上给该组建的令牌。
 */
export class KeyRing {
  private items: GroupKey[] = []
  private byProvider = new Map<string, GroupKey>()

  /** 用本机状态重建;provider id 按"有分组用序号,无分组用裸 meet2ai"分配 */
  replace(keys: StoredKey[]): void {
    const list: GroupKey[] = []
    let index = 0
    for (const item of keys) {
      const key = normalizeKey(item.key)
      if (!key) continue
      const group = String(item.group ?? '').trim()
      const providerId = group ? `meet2ai-${++index}` : 'meet2ai'
      list.push({ providerId, group, key })
    }
    this.items = list
    this.byProvider = new Map(list.map((k) => [k.providerId, k]))
  }

  get all(): GroupKey[] {
    return this.items
  }

  get empty(): boolean {
    return this.items.length === 0
  }

  /** 主 Key:优先第一个分组 Key,没有分组就用第一把 */
  get primary(): GroupKey | undefined {
    return this.items[0]
  }

  find(providerId: string): GroupKey | undefined {
    return this.byProvider.get(providerId)
  }

  /** 给面板看的分组列表 */
  describe(): Array<{ providerId: string; group: string; keyMasked: string }> {
    return this.items.map((k) => ({ providerId: k.providerId, group: k.group, keyMasked: maskKey(k.key) }))
  }

  /** 取一把可用 Key;没有时给出可执行的下一步提示 */
  require(providerId?: string): string {
    const hit = providerId ? this.byProvider.get(providerId) : this.primary
    if (hit) return hit.key
    throw new LlmError(
      '还不没有可用的 meet2ai Key:打开 DSH 设置 → meet2ai 面板,用邮箱注册/登录接入,或直接粘贴 Key。',
      'AUTH',
    )
  }
}
