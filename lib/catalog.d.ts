import type { LlmModelInfo } from '@deepseek-ai/dsh-llm';
export interface CatalogEntry {
    id: string;
    /** 站点给的归属方,仅用于展示;多数中转站为空 */
    ownedBy?: string;
}
/** 判断一个 id 是否像对话模型:排除生图/向量/语音这类 DSH 对话流装不下的模型 */
export declare function isChatModel(id: string): boolean;
/** 把站点返回体整理成模型清单,去重并保持站点给的顺序(站点按热度排好) */
export declare function parseModels(payload: any): CatalogEntry[];
/**
 * 读取模型目录:带 Key 请求 /v1/models,结果缓存 5 分钟。
 * 传 force 时忽略缓存(面板上的「刷新」按钮)。
 */
export declare function loadCatalog(baseURL: string, apiKey: string, opts?: {
    timeoutMs?: number;
    force?: boolean;
}): Promise<CatalogEntry[]>;
/** 面板/工具用:上一次成功读到的目录(没有就是空) */
export declare function cachedCatalog(baseURL: string, apiKey: string): CatalogEntry[];
/** 清缓存(换了 Key 或站点加了模型时) */
export declare function clearCatalogCache(): void;
/** 模型目录 → DSH 的模型信息(provider 路由固定由适配器给定) */
/**
 * 模型目录 → DSH 的模型信息。传了分组倍率就在模型名后面挂一个 ×倍率 角标,
 * 选择器里能直接看到这个分组的价格倍数(倍率取的是站点给当前账号算的实际值)。
 */
export declare function toLlmModels(provider: string, models: CatalogEntry[], ratio?: number): LlmModelInfo[];
/**
 * 上下文窗口与输出上限的估算。DSH 用它做上下文预算,
 * 估小了只是提前压缩,估大了会撞上游报错,所以这里只给保守值。
 */
export declare function modelLimits(id: string): {
    contextWindow: number;
    maxTokens: number;
};
