import type { RelayClient } from './account.js';
/**
 * 站内充值(new-api 的易支付通道)。
 *
 * 站点自己画二维码的方式是:收银台页把 info(一段 base64 JSON)里的 url
 * 交给 https://z-pay.cn/qrcode/<encodeURIComponent(btoa(url))>.jpg 生成图片。
 * 我们照同样的算法在服务端先把这张图的地址算出来,前端直接 <img> 即可,
 * 不需要在插件里塞二维码库,也不需要把收银台页面嵌 iframe(它禁止被嵌)。
 */
export interface TopupMethod {
    type: string;
    name: string;
}
export interface TopupConfig {
    enabled: boolean;
    methods: TopupMethod[];
    /** 站点预设的充值金额(单位与站点钱包页一致,本站是人民币元) */
    amounts: number[];
    minTopup: number;
    discount: Record<string, number>;
}
export interface TopupOrder {
    amount: number;
    method: string;
    /** 站点订单号,用于轮询支付结果 */
    tradeNo: string;
    /** 实付金额(站点算好的,含折扣) */
    money: number;
    /** 收银台地址:万一算不出二维码,让用户点这个 */
    cashierUrl: string;
    /** 二维码图片地址(z-pay 生成) */
    qrUrl?: string;
    /** 二维码里真正编码的支付地址 */
    payUrl?: string;
}
/** 站点充值配置(带 60s 缓存,面板轮询不会把站点打爆) */
export declare function loadTopupConfig(client: RelayClient, baseURL: string, force?: boolean): Promise<TopupConfig>;
/** 收银台地址 = 站点给的 url + 带签名的表单参数 */
export declare function buildCashierUrl(url: string, params: Record<string, unknown>): string;
/** 从收银台 URL 的 info 参数里解出真正要扫的支付地址 */
export declare function payUrlFromCashier(cashierUrl: string): string | undefined;
/** 二维码图片地址:和收银台自己画的完全一致 */
export declare function qrImageFor(payUrl: string): string;
/**
 * 下单 + 算二维码。
 * 站点会先把订单写进数据库(pending),用户扫码支付后由站点的回调把额度加上。
 */
export declare function createTopup(input: {
    client: RelayClient;
    baseURL: string;
    amount: number;
    method: string;
    timeoutMs?: number;
}): Promise<TopupOrder>;
/** 查这笔订单现在什么状态(站点:GET /api/user/topup/self&keyword=<tradeNo>) */
export declare function readTopupStatus(client: RelayClient, tradeNo: string): Promise<{
    status: string;
    paid: boolean;
    order?: any;
}>;
