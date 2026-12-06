/** 站点明确回了错误码(4xx/5xx) */
export declare class ApiError extends Error {
    readonly status: number;
    readonly code?: string | undefined;
    constructor(message: string, status: number, code?: string | undefined);
}
/**
 * 传输层错误(连不上、被重置、证书不信任)。与 ApiError 区分开:
 * 前者是"到不了站点",后者是"站点明确回了错误码"。
 */
export declare class NetError extends Error {
    readonly code: string;
    readonly detail: string;
    constructor(message: string, code: string, detail: string);
}
export interface ApiRequestOptions {
    method?: string;
    /** API Key(不带 Bearer 前缀) */
    key?: string;
    body?: unknown;
    timeoutMs?: number;
    signal?: AbortSignal;
    headers?: Record<string, string>;
}
/** 从站点返回体里抠出人能看懂的错误文案(New API 有 error.message / message / msg 几种) */
export declare function errorMessageOf(data: any, fallback: string): string;
/** 从站点返回体里抠出错误码(insufficient_user_quota / invalid_api_key 等) */
export declare function errorCodeOf(data: any): string;
/**
 * 请求站点 JSON 接口。所有请求都带 DSH 归属头(user-agent),
 * 鉴权用 Authorization: Bearer <apiKey>。
 * 传输失败时按候选域名重试一次,并把最底层错误码写进报错文案与诊断文件。
 */
export declare function apiJson(baseURL: string, path: string, opts?: ApiRequestOptions): Promise<any>;
