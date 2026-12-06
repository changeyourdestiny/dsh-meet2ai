import type { RelayClient, RelayUser } from './account.js';
import type { StoredKey } from './store.js';
export interface OnboardInput {
    client: RelayClient;
    /** all = 站点全部分组;entitled = 只建账号当前所属分组 */
    scope: 'all' | 'entitled';
    /** 已经存过的 Key:同分组的直接复用,不重复建令牌 */
    existing?: StoredKey[];
    onProgress?: (info: {
        done: number;
        total: number;
        group: string;
    }) => void;
}
export interface OnboardOutput {
    user: RelayUser;
    keys: StoredKey[];
    /** 建失败的组合:不影响其他分组 */
    failures: Array<{
        group: string;
        message: string;
    }>;
    /** 本次目标分组清单 */
    groups: string[];
    /** 站点上的全部分组 */
    siteGroups: string[];
    /** 账号自己在站点上的分组 */
    entitled: string[];
    created: number;
    reused: number;
}
export declare function tokenNameFor(group: string): string;
/**
 * 一键接入:登录后读分组 → 每个分组一把 Key → 落成 StoredKey[]。
 *
 * 幂等:同名令牌(DSH-<分组>)已存在就复用,不会每次登录都堆一堆令牌。
 * 容错:某个分组建 Key 失败只记进 failures,其余分组照常完成。
 */
export declare function onboard(input: OnboardInput): Promise<OnboardOutput>;
