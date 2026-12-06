import type { KeyRing } from './keyring.js';
import type { StoredState } from './store.js';
export interface RelayToolDeps {
    baseURL: string;
    requestTimeoutMs: number;
    keyring: KeyRing;
    getState(): StoredState;
    topupUrl: string;
}
/**
 * 注册给模型用的工具:查余额、查模型目录。
 * 用户在对话里说"我还剩多少额度""有没有 claude 模型"时可以直接查真实数据。
 */
export declare function createRelayTools(deps: RelayToolDeps): import("@deepseek-ai/dsh-tools").ToolDefinition[];
