/**
 * 余额与用量。中转站是 New API 系,兼容 OpenAI 的账单接口:
 *   GET /v1/dashboard/billing/subscription → 剩余额度(美元)
 *   GET /v1/dashboard/billing/usage         → 区间内已消耗(美分)
 * 站点关掉账单接口时降级为「不支持」,面板只给跳转链接,不影响对话。
 */
export interface QuotaInfo {
    /** 站点是否支持账单接口 */
    supported: boolean;
    /** 剩余额度(美元);不限额时见 unlimited */
    remainUsd?: number;
    /** 区间内已消耗(美元) */
    usedUsd?: number;
    /** 令牌不限额(站点返回极大值) */
    unlimited?: boolean;
    /** 统计区间天数 */
    windowDays?: number;
    /** 不支持或读取失败时的原因 */
    note?: string;
}
/** 读余额与近 N 天用量;任何一步失败都不抛给 UI,只降低 supported */
export declare function getQuota(baseURL: string, apiKey: string, opts?: {
    timeoutMs?: number;
    windowDays?: number;
}): Promise<QuotaInfo>;
/** 美元金额格式化:面板与工具文案共用 */
export declare function formatUsd(value: number | undefined): string;
