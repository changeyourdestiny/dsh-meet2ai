import Schema from '@deepseek-ai/schemastery'

/** 默认站点地址;换别名域名时只改这里或插件配置即可 */
export const DEFAULT_BASE_URL = 'https://meet2ai.com'

/**
 * 插件运行配置。中转站是 New API 系(OpenAI 兼容),鉴权用 API Key(sk- 开头),
 * 不像账号制站点那样需要登录换令牌,所以这里只需要站点地址 + Key。
 */
export interface Meet2AiConfig {
  /** 站点地址,不带末尾斜杠,例如 https://meet2ai.com */
  baseURL: string
  /** API Key;留空时使用面板里粘贴保存的本机 Key */
  apiKey: string
  /** 非流式请求超时秒数(查模型/查余额) */
  requestTimeout: number
  /** HTTP 代理,如 http://127.0.0.1:7890;留空则读 HTTPS_PROXY 环境变量 */
  proxy: string
  /** 站内「令牌」页路径,面板上的取 Key 链接用它 */
  tokenPath: string
  /** 站内「充值/钱包」页路径,面板上的充值链接用它 */
  topupPath: string
}

export const Config = Schema.object({
  baseURL: Schema.string()
    .default(DEFAULT_BASE_URL)
    .description('中转站地址(不带末尾斜杠)'),
  apiKey: Schema.string()
    .default('')
    .description('meet2ai API Key(sk- 开头);也可以留在 DSH 设置页的 meet2ai 面板里粘贴'),
  requestTimeout: Schema.number()
    .default(60)
    .description('非流式请求超时(秒):查模型、查余额'),
  proxy: Schema.string()
    .default('')
    .description('HTTP 代理,如 http://127.0.0.1:7890;留空则读 HTTPS_PROXY 环境变量,都没有就走直连'),
  tokenPath: Schema.string()
    .default('/console/token')
    .description('站内「令牌」页路径,面板「获取 API Key」按钮用它'),
  topupPath: Schema.string()
    .default('/console/topup')
    .description('站内「充值/钱包」页路径,面板「去充值」按钮用它'),
})
