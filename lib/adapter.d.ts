import { LlmAdapter, type GenerateOptions, type LlmModelInfo, type LlmProviderInfo, type LlmResolvedModelInfo, type StreamChunk } from '@deepseek-ai/dsh-llm';
import type { Meet2AiConfig } from './config.js';
import type { KeyRing } from './keyring.js';
export declare const PROVIDER_ID = "meet2ai";
/**
 * meet2ai 中转站适配器。一个实例对应站点上的一个分组(一组一把 Key),
 * DSH 的模型选择器里因此会看到「meet2ai · 分组名」。
 *
 * 请求映射:DSH 的对话消息 → OpenAI Chat Completions 流式请求;
 * 响应映射:SSE 事件流 → DSH 的 StreamChunk 块协议。
 */
export declare class Meet2AiAdapter extends LlmAdapter {
    private readonly config;
    private readonly keyring;
    /** 本实例负责的 provider id:meet2ai 或 meet2ai-2 */
    private readonly providerId;
    constructor(config: Meet2AiConfig, keyring: KeyRing, 
    /** 本实例负责的 provider id:meet2ai 或 meet2ai-2 */
    providerId: string);
    providerInfo(provider: string): LlmProviderInfo;
    /**
     * 模型列表来自站点 `/v1/models`:站点只返回这个 Key 的分组能用的模型,
     * 所以用户在模型选择器里看到的都是能直接跑的。没绑定 Key 时返回空,
     * 面板会告诉用户先去粘贴 Key。
     */
    listModels(): Promise<LlmModelInfo[]>;
    /**
     * 站点上新模型时插件不用跟着发版:目录里没有的 id 也放行,
     * 只给保守的上下文/输出默认值。
     */
    resolveModel(_provider: string, model: string): Promise<LlmResolvedModelInfo>;
    stream(options: GenerateOptions): AsyncIterable<StreamChunk>;
    /** 建流前的网络与状态码校验:把站点错误翻译成用户能照着做的提示 */
    private openStream;
    private requestStream;
}
/** DSH 对话消息 → OpenAI Chat Completions 请求体 */
export declare function buildRequestBody(options: GenerateOptions): Record<string, unknown>;
