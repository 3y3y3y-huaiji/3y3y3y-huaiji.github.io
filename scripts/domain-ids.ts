/**
 * GOV-09 v20270101.3 零依赖 Branded Types 与边界校验原语。
 * 在外部输入边界（环境变量、API 响应、配置文件、CLI 参数）一次性完成校验与品牌化，
 * 下游函数仅接收已证明合法的品牌类型。
 */

declare const cloudflareZoneIdBrand: unique symbol;
declare const cloudflareApiTokenBrand: unique symbol;
declare const aixivIdBrand: unique symbol;
declare const zenodoDoiBrand: unique symbol;
declare const indexNowKeyBrand: unique symbol;
declare const httpsUrlBrand: unique symbol;

export type CloudflareZoneId = string & { readonly [cloudflareZoneIdBrand]: 'CloudflareZoneId' };
export type CloudflareApiToken = string & { readonly [cloudflareApiTokenBrand]: 'CloudflareApiToken' };
export type AixivId = string & { readonly [aixivIdBrand]: 'AixivId' };
export type ZenodoDoi = string & { readonly [zenodoDoiBrand]: 'ZenodoDoi' };
export type IndexNowKey = string & { readonly [indexNowKeyBrand]: 'IndexNowKey' };
export type HttpsUrl = string & { readonly [httpsUrlBrand]: 'HttpsUrl' };

const HEX_32_RE = /^[0-9a-f]{32}$/;
const HEX_32_CI_RE = /^[0-9a-f]{32}$/i;
// 兼容 aiXiv 规范格式（aixiv.YYMMDD.NNNNNN）与当前 data/papers.json 存量格式（YYMM.NNNNN）。
const AIX_ID_RE = /^(?:aixiv\.\d{6}\.\d{6}|\d{4}\.\d{5})$/;
const ZENODO_DOI_RE = /^10\.5281\/zenodo\.\d+$/;

export function isCloudflareZoneId(value: unknown): value is CloudflareZoneId {
    return typeof value === 'string' && HEX_32_CI_RE.test(value);
}

export function tryCloudflareZoneId(value: string): CloudflareZoneId | null {
    const trimmed = value.trim().toLowerCase();
    return HEX_32_RE.test(trimmed) ? (trimmed as CloudflareZoneId) : null;
}

export function asCloudflareZoneId(value: string): CloudflareZoneId {
    const parsed = tryCloudflareZoneId(value);
    if (parsed === null) {
        throw new Error(`非法 CloudflareZoneId：期望 32 位十六进制字符串，实际长度 ${value.trim().length}`);
    }
    return parsed;
}

export function isCloudflareApiToken(value: unknown): value is CloudflareApiToken {
    return typeof value === 'string' && value.length > 0 && value.trim() === value && !/\s/.test(value);
}

export function tryCloudflareApiToken(value: string): CloudflareApiToken | null {
    const trimmed = value.trim();
    return trimmed.length > 0 && !/\s/.test(trimmed) ? (trimmed as CloudflareApiToken) : null;
}

export function asCloudflareApiToken(value: string): CloudflareApiToken {
    const parsed = tryCloudflareApiToken(value);
    if (parsed === null) {
        throw new Error('非法 CloudflareApiToken：必须为非空且不含空白字符的字符串');
    }
    return parsed;
}

export function isAixivId(value: unknown): value is AixivId {
    return typeof value === 'string' && AIX_ID_RE.test(value);
}

export function tryAixivId(value: string): AixivId | null {
    const trimmed = value.trim();
    return AIX_ID_RE.test(trimmed) ? (trimmed as AixivId) : null;
}

export function asAixivId(value: string): AixivId {
    const parsed = tryAixivId(value);
    if (parsed === null) {
        throw new Error(`非法 AixivId：${value}（期望 aixiv.XXXXXX.XXXXXX 或 XXXX.XXXXX）`);
    }
    return parsed;
}

export function isZenodoDoi(value: unknown): value is ZenodoDoi {
    return typeof value === 'string' && ZENODO_DOI_RE.test(value);
}

export function tryZenodoDoi(value: string): ZenodoDoi | null {
    const trimmed = value.trim();
    return ZENODO_DOI_RE.test(trimmed) ? (trimmed as ZenodoDoi) : null;
}

export function asZenodoDoi(value: string): ZenodoDoi {
    const parsed = tryZenodoDoi(value);
    if (parsed === null) {
        throw new Error(`非法 ZenodoDoi：${value}（期望 10.5281/zenodo.<digits>）`);
    }
    return parsed;
}

export function isIndexNowKey(value: unknown): value is IndexNowKey {
    return typeof value === 'string' && HEX_32_RE.test(value);
}

export function tryIndexNowKey(value: string): IndexNowKey | null {
    const trimmed = value.trim();
    return HEX_32_RE.test(trimmed) ? (trimmed as IndexNowKey) : null;
}

export function asIndexNowKey(value: string): IndexNowKey {
    const parsed = tryIndexNowKey(value);
    if (parsed === null) {
        throw new Error(`非法 IndexNowKey：期望 32 位小写十六进制字符串，实际长度 ${value.trim().length}`);
    }
    return parsed;
}

export function isHttpsUrl(value: unknown): value is HttpsUrl {
    if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) {
        return false;
    }
    try {
        return new URL(value).protocol === 'https:';
    } catch {
        return false;
    }
}

export function tryHttpsUrl(value: string): HttpsUrl | null {
    const trimmed = value.trim();
    return isHttpsUrl(trimmed) ? (trimmed as HttpsUrl) : null;
}

export function asHttpsUrl(value: string): HttpsUrl {
    const parsed = tryHttpsUrl(value);
    if (parsed === null) {
        throw new Error(`非法 HttpsUrl：${value}（期望合法 https:// URL）`);
    }
    return parsed;
}
