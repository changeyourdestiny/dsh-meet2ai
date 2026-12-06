import type { Context } from '@deepseek-ai/cordis';
import { Config } from './config.js';
import type { Meet2AiConfig } from './config.js';
export declare const name = "meet2ai";
export declare const inject: string[];
export { Config };
/** 插件行被 Cordis 加载后的入口 */
export declare function apply(ctx: Context, config: Meet2AiConfig): void;
