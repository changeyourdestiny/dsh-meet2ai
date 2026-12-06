/**
 * 进程内的小信号。
 *
 * 适配器在真正被站点因「额度不足」拒掉时记一笔;面板的 status 会把它带给前端,
 * 前端据此自动弹出扫码充值。不落盘:重启后余额本来就是最新的,不需要历史。
 */
let quotaErrorAt = 0

export function markQuotaError(): void {
  quotaErrorAt = Date.now()
}

export function readQuotaError(): number {
  return quotaErrorAt
}

/**
 * 哪些会话真的用过 meet2ai。
 *
 * 用途:会话标题栏的余额胶囊、每轮对话末尾的额度行,只在「这个会话确实调过中转站」时显示,
 * 用户拿 DSH 跑本地或别家模型时不该看到中转站的余额。
 * 适配器在每次请求开始时记一笔(带 sessionId),进程内保留 24 小时、最多 500 个会话。
 */
const SESSION_TTL_MS = 24 * 60 * 60 * 1000
const SESSION_MAX = 500
const usedSessions = new Map<string, number>()

export function markSessionUsed(sessionId: unknown): void {
  const id = typeof sessionId === 'string' ? sessionId.trim() : ''
  if (!id) return
  usedSessions.set(id, Date.now())
  if (usedSessions.size <= SESSION_MAX) return
  const cutoff = Date.now() - SESSION_TTL_MS
  for (const [key, at] of usedSessions) {
    if (at < cutoff) usedSessions.delete(key)
  }
  while (usedSessions.size > SESSION_MAX) {
    const oldest = usedSessions.keys().next().value
    if (oldest === undefined) break
    usedSessions.delete(oldest)
  }
}

export function readSessions(): Record<string, number> {
  const out: Record<string, number> = {}
  const cutoff = Date.now() - SESSION_TTL_MS
  for (const [key, at] of usedSessions) {
    if (at >= cutoff) out[key] = at
  }
  return out
}
