/**
 * 分组倍率缓存。
 *
 * 站点 /api/user/groups 返回的是「当前账号用这个分组时的实际倍率」
 * (new-api: service.GetUserGroupRatio —— VIP 用户会走 GroupGroupRatio,普通用户走 GroupRatio),
 * 面板每次刷新状态时顺手更新,模型选择器据此在每个模型后面挂一个 ×倍率 的角标。
 */
const ratios = new Map<string, number>()
let updatedAt = 0

export function setRatios(entries: Array<{ name?: string; group?: string; ratio?: number }>): void {
  let changed = false
  for (const item of entries) {
    const group = String(item?.name ?? item?.group ?? '').trim()
    const ratio = typeof item?.ratio === 'number' && Number.isFinite(item.ratio) ? item.ratio : undefined
    if (!group || ratio === undefined) continue
    if (ratios.get(group) !== ratio) {
      ratios.set(group, ratio)
      changed = true
    }
  }
  if (changed) updatedAt = Date.now()
}

export function getRatio(group: string): number | undefined {
  if (!group) return undefined
  return ratios.get(group)
}

export function ratioUpdatedAt(): number {
  return updatedAt
}

/** 0.3625 → ×0.3625,1 → ×1,7.8 → ×7.8(去掉多余的 0) */
export function formatRatio(ratio: number): string {
  if (!Number.isFinite(ratio)) return ''
  return '×' + String(Number(ratio.toFixed(4)))
}
