// 真实站点探针(只读、不花钱):验证我们的 HTTP 层和 meet2ai 的真实返回形状对得上。
// 用一个假的 Key 请求 /v1/models,预期 401;再用 /api/status 验证连通性。
import { ApiError, apiJson } from '../.test-build/http.js'

const BASE = process.env.MEET2AI_BASE || 'https://meet2ai.com'

const status = await apiJson(BASE, '/api/status', { timeoutMs: 20000 })
console.log('api/status ->', status?.data?.version ?? '(no version)', '| announcements:', (status?.data?.announcements ?? []).length)

try {
  await apiJson(BASE, '/v1/models', { key: 'sk-definitely-not-a-real-key-0000', timeoutMs: 20000 })
  console.log('v1/models -> 意外成功,说明站点没校验 Key')
} catch (e) {
  if (e instanceof ApiError) {
    console.log('v1/models -> HTTP', e.status, '| code:', JSON.stringify(e.code), '| msg:', e.message)
  } else {
    console.log('v1/models -> 非 HTTP 错误:', e && e.message)
  }
}

try {
  await apiJson(BASE, '/v1/dashboard/billing/subscription', { key: 'sk-definitely-not-a-real-key-0000', timeoutMs: 20000 })
} catch (e) {
  console.log('billing/subscription ->', e instanceof ApiError ? 'HTTP ' + e.status : '网络错误')
}
