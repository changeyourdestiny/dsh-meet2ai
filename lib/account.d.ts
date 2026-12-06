import { apiJson } from './http.js';
/**
 * 站点控制台(new-api)接口客户端。
 *
 * 对话用的是 sk- 令牌,而"注册 / 登录 / 建令牌 / 读分组"这套是控制台接口,
 * 鉴权靠登录后站点下发的 session Cookie。Node 的 fetch 不会自动存 Cookie,
 * 所以这里自己维护一个极简 Cookie 罐。
 */
export interface RelayUser {
    id?: number;
    username?: string;
    displayName?: string;
    email?: string;
    /** 站点上这个账号所属的分组,可能是逗号分隔的多个 */
    group?: string;
    quota?: number;
    usedQuota?: number;
}
export interface SiteGroup {
    name: string;
    desc?: string;
    ratio?: number;
}
export interface TokenSummary {
    id: number;
    name: string;
    group?: string;
    key?: string;
}
export declare class RelayClient {
    private readonly baseURL;
    private readonly timeoutMs;
    private cookies;
    /** 站点的控制台接口除了会话 Cookie,还要求 New-Api-User: <用户id> 这个头 */
    private userId?;
    constructor(baseURL: string, timeoutMs?: number, seedCookie?: string, seedUserId?: number);
    get currentUserId(): number | undefined;
    get cookieHeader(): string;
    get hasSession(): boolean;
    private absorbCookieHeader;
    private absorbSetCookie;
    /** 统一请求:带 Cookie 罐、统一解包 new-api 的 {success,message,data} 结构 */
    private request;
    private requestOnce;
    /** 登录;成功后 Cookie 罐里就带着 session 了 */
    login(username: string, password: string): Promise<RelayUser>;
    /** 发邮箱验证码(注册用);站点要求先填邮箱 */
    sendEmailCode(email: string): Promise<string>;
    /** 注册。站点注册成功不会自动登录,调用方随后要再 login 一次 */
    register(input: {
        username: string;
        password: string;
        email: string;
        code: string;
        affCode?: string;
    }): Promise<void>;
    /** 当前账号信息(需要已登录) */
    self(): Promise<RelayUser>;
    /** 站点上的全部分组(公开接口,不需要登录) */
    siteGroups(): Promise<SiteGroup[]>;
    /** 当前账号可用的分组:站点把多个分组用逗号拼在 user.group 里 */
    entitledGroups(): Promise<string[]>;
    /** 新建令牌(不带 Key 返回);站点侧按名字查回来再取完整 Key */
    createToken(name: string, group: string): Promise<void>;
    /** 列出账号下的令牌(站点返回的是掩码 Key) */
    listTokens(): Promise<TokenSummary[]>;
    /**
     * 批量取完整 Key:一次请求拿回所有令牌的 Key,
     * 比逐个取少撞站点的敏感接口限流(逐个取会触发 CriticalRateLimit)。
     */
    tokenKeys(ids: number[]): Promise<Map<number, string>>;
    /** 取某个令牌的完整 Key(批量接口不可用时的兜底) */
    tokenKey(id: number): Promise<string>;
    /** 站点充值配置(GET /api/user/topup/info):可用的支付方式、预设金额、最低额度都由站点决定 */
    topupInfo(): Promise<any>;
    /**
     * 创建在线充值订单(易支付)。
     * 站点返回 { url, data },data 是带签名的表单参数,要拼到 url 后面才是收银台地址。
     * 站点这里用 200 + message:'error' 表示失败(没有 success 字段),所以单独判。
     */
    createPay(amount: number, method: string): Promise<{
        url: string;
        params: Record<string, any>;
    }>;
    /** 当前账号的充值订单(站点:GET /api/user/topup/self) */
    topupOrders(size?: number): Promise<any[]>;
}
/** 站点地址拼路径的小工具 */
export declare function joinUrl(baseURL: string, path: string): string;
export { apiJson };
