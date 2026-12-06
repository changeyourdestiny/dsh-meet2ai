import { KeyRing, maskKey } from './keyring.js';
import type { StoredKey, StoredState } from './store.js';
/** 面板 HTTP 路由:挂在 dsh 的 webServer 上,同源请求,先过 dsh 自己的登录 */
export declare const PANEL_PATH = "/api-meet2ai/panel";
export interface PanelLinks {
    site: string;
    login: string;
    register: string;
    token: string;
    topup: string;
    pricing: string;
}
export interface PanelDeps {
    baseURL: string;
    requestTimeoutMs: number;
    keyring: KeyRing;
    links: PanelLinks;
    getState(): StoredState;
    /** 保存新状态(写盘 + 热挂 provider) */
    applyState(next: StoredState): void | Promise<void>;
    /** 手动 Key:校验并保存 */
    saveManualKey(key: string, group: string): Promise<StoredKey[]>;
    /** 解绑:清本地状态 */
    clearAll(): void | Promise<void>;
}
type PanelResult = {
    ok: boolean;
    code?: string;
    msg?: string;
    [key: string]: unknown;
};
/** 面板动作入口:纯函数式,方便单元测试与 HTTP 层复用 */
export declare function handlePanelAction(deps: PanelDeps, body: any): Promise<PanelResult>;
/**
 * 账号分组提示。
 *
 * new-api 的分组语义(站点源码 service/group.go:GetUserUsableGroups):
 * 用户能用的分组 = 站点分组表 ∪ 用户自己的分组。所以新注册用户被放在 `default`
 * 这种不在分组表里的容器分组是正常的 —— 他照样能给站点全部分组建令牌,
 * 计价时按令牌所属分组取倍率(取不到按 1 算),不会 403。
 * 真正建不出 Key 的只有一种情况:站点一个分组都没返回。
 */
export declare function groupWarnings(accountGroup: string | undefined, siteGroups: string[]): string[];
/**
 * 把面板路由挂到 dsh webServer。服务不存在(纯 CLI 运行)时返回空清理函数。
 * 所有注册与处理都包在 try/catch:面板坏了不能影响 dsh 本身。
 */
export declare function registerPanel(ws: any, deps: PanelDeps): () => void;
/** 把请求里参与来源校验的头摘出来,403 时写进提示与日志,方便用户截图报障 */
export declare function originDetail(req: any): string;
export { maskKey };
