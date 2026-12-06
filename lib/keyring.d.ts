import type { StoredKey } from './store.js';
/** 一把可以拿去请求站点的 Key,连同它归属的分组 */
export interface GroupKey {
    /** DSH 里的 provider id,形如 meet2ai / meet2ai-2 */
    providerId: string;
    /** 分组名;空串表示手动 Key(不绑分组) */
    group: string;
    key: string;
}
/** 清洗用户粘贴的 Key:去掉空格/引号/多余的 Bearer 前缀,补上缺失的 sk- */
export declare function normalizeKey(raw: string): string;
/** Key 掩码:短 Key 只留前缀,避免把可用凭证显示在界面上 */
export declare function maskKey(key: string): string;
/**
 * 多分组的 Key 集合。每个分组在 DSH 里就是一个独立 provider,
 * 这样模型选择器里能按分组挑模型,而每组用的 Key 正是站点上给该组建的令牌。
 */
export declare class KeyRing {
    private items;
    private byProvider;
    /** 用本机状态重建;provider id 按"有分组用序号,无分组用裸 meet2ai"分配 */
    replace(keys: StoredKey[]): void;
    get all(): GroupKey[];
    get empty(): boolean;
    /** 主 Key:优先第一个分组 Key,没有分组就用第一把 */
    get primary(): GroupKey | undefined;
    find(providerId: string): GroupKey | undefined;
    /** 给面板看的分组列表 */
    describe(): Array<{
        providerId: string;
        group: string;
        keyMasked: string;
    }>;
    /** 取一把可用 Key;没有时给出可执行的下一步提示 */
    require(providerId?: string): string;
}
