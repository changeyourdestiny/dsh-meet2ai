export interface StoredKey {
    /** 分组名,空串表示"不分组的默认 Key"(手动粘贴的 Key 就是这种) */
    group: string;
    /** sk- 开头的完整 Key */
    key: string;
    /** 站点侧的令牌 id,用于后续取完整 Key 或删除 */
    tokenId?: number;
    /** 站点侧的令牌名 */
    name: string;
    createdAt?: number;
}
export interface StoredAccount {
    id?: number;
    username?: string;
    displayName?: string;
    email?: string;
    /** 账号当前分组(站点返回的原始字符串,可能是逗号分隔的多个) */
    group?: string;
}
export interface StoredState {
    baseURL?: string;
    account?: StoredAccount;
    keys: StoredKey[];
    /** 登录得到的会话 Cookie,缓存起来省一次登录;失效就重新登 */
    session?: {
        cookie: string;
        at: number;
    };
    updatedAt?: number;
}
/** 读取本机状态;不存在/损坏/旧格式都尽量兼容 */
export declare function loadState(): StoredState;
/** 保存(权限 600);Windows 上 chmod 不生效但不报错 */
export declare function saveState(state: StoredState): void;
/** 解绑:删掉本机状态文件 */
export declare function clearState(): void;
export declare const statePath: string;
