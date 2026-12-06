export declare function setRatios(entries: Array<{
    name?: string;
    group?: string;
    ratio?: number;
}>): void;
export declare function getRatio(group: string): number | undefined;
export declare function ratioUpdatedAt(): number;
/** 0.3625 → ×0.3625,1 → ×1,7.8 → ×7.8(去掉多余的 0) */
export declare function formatRatio(ratio: number): string;
