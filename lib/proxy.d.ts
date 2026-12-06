/**
 * 插件内全局代理:DSH 的 Node 进程不读系统代理/PAC,
 * 公司网络或经过加速器时浏览器能开网页、插件却连不上,差的就是这一层。
 * 配置了 proxy 后把 globalThis.fetch 换成走 ProxyAgent 的实现,
 * 查模型、查余额、对话流式请求全部自动走代理。
 */
export interface ProxyState {
    active: boolean;
    url: string;
    error: string;
}
export declare function setProbeUrl(baseURL: string): void;
/** 代理地址优先级:显式配置 > HTTPS_PROXY/HTTP_PROXY/ALL_PROXY 环境变量 */
export declare function resolveProxy(configProxy: string): string;
/** 启用代理,幂等;代理写错时只记录状态不抛异常,插件本身照常加载 */
export declare function applyProxy(proxy: string): ProxyState;
export declare function proxyState(): ProxyState;
/** 解析 tasklist CSV,取出代理相关进程的 PID */
export declare function parseProxyPids(tasklistCsv: string): number[];
/** 解析 tasklist CSV,取出代理相关进程名(给报错文案用) */
export declare function parseProxyNames(tasklistCsv: string): string[];
/** 解析 netstat 输出,取出指定 PID 正在监听的本地端口 */
export declare function parseListeningPorts(netstatOut: string, pids: number[]): number[];
/** 从正在运行的代理客户端直接反查端口,mihomo/clash 端口改成 9790 也能找到 */
export declare function discoverProxyPorts(): Promise<number[]>;
/** 本机正在运行的代理客户端名称 */
export declare function listProxyProcs(): Promise<string[]>;
/** 本机检测到的代理进程与端口,给报错文案和诊断文件用 */
export declare function envReport(): {
    procs: string[];
    ports: number[];
};
/** 最近一次自动探测的结果,错误为空表示该端口可用 */
export declare function lastScan(): Array<{
    url: string;
    code: string;
}>;
/** 记录一次直连失败:后台守护据此开始/继续寻找代理 */
export declare function noteFailure(): void;
/** 代理还在但连不通(关了加速器或换了端口):退回直连状态,让下一轮重新探测 */
export declare function markProxyDead(): void;
/** 清掉"已扫描过"的缓存,允许重新探测 */
export declare function resetAuto(): void;
/**
 * 直连失败后自动找一个能用的本地代理并接管。
 * 先按进程反查真实端口,再退回常见端口;全部并行探测,最坏也只等一个超时周期。
 */
export declare function autoProxy(): Promise<ProxyState | null>;
/**
 * 后台守护:失败过之后每 30 秒重新探测一次,客户事后打开加速器就能自动接上,
 * 不用重装插件或重启 DSH。平时完全静默。
 */
export declare function watchProxy(onRecover: (s: ProxyState) => void, intervalMs?: number): () => void;
/** 给报错文案用的一句话总结:区分"没开加速器"和"端口类型不对"两种情况 */
export declare function scanSummary(): string;
