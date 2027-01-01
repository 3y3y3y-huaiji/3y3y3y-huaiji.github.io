#!/usr/bin/env node
// 零依赖 IndexNow 增量提交通道（移植自 Qedium/lean-init-ide，替代易误推噪声路径的 Cloudflare Crawler Hints）。
// 默认对比部署前线上 sitemap.xml 与本次构建产物 public/sitemap.xml，仅推送新增或 <lastmod> 变化的同源 URL；
// 传入 `--all`（或 INDEXNOW_FULL=1）时全量推送 sitemap 中的全部站点 URL。

import fs from 'node:fs';
import path from 'node:path';

import { asHttpsUrl, asIndexNowKey, tryIndexNowKey, type HttpsUrl, type IndexNowKey } from './domain-ids.js';
import { ROOT } from './root.js';

export const DEFAULT_ORIGIN: HttpsUrl = asHttpsUrl('https://blog.sumingkai.de5.net');
export const INDEXNOW_ENDPOINT: HttpsUrl = asHttpsUrl('https://api.indexnow.org/indexnow');
export const MAX_URLS_PER_BATCH = 10_000;

export function parseSitemapUrls(xml: string): Map<string, string> {
    const entries = new Map<string, string>();
    const urlRe = /<url\b[^>]*>([\s\S]*?)<\/url>/gi;
    let match: RegExpExecArray | null;
    while ((match = urlRe.exec(xml)) !== null) {
        const block = match[1] ?? '';
        const locMatch = /<loc>\s*([^<\s]+)\s*<\/loc>/i.exec(block);
        const rawLoc = locMatch?.[1];
        if (rawLoc === undefined) continue;
        const loc = rawLoc.trim().replace(/&amp;/g, '&');
        const lastmodMatch = /<lastmod>\s*([^<\s]+)\s*<\/lastmod>/i.exec(block);
        const lastmod = lastmodMatch?.[1]?.trim() ?? '';
        entries.set(loc, lastmod);
    }
    return entries;
}

export function diffSitemapUrls(
    previousMap: Map<string, string>,
    nextMap: Map<string, string>,
    origin: HttpsUrl | string = DEFAULT_ORIGIN,
    full: boolean = false,
): string[] {
    const host = new URL(asHttpsUrl(origin)).host;
    const result: string[] = [];
    for (const [loc, lastmod] of nextMap.entries()) {
        let url: URL;
        try {
            url = new URL(loc);
        } catch {
            continue;
        }
        if (url.host !== host) continue;
        if (full) {
            result.push(loc);
            continue;
        }
        if (!previousMap.has(loc) || previousMap.get(loc) !== lastmod) {
            result.push(loc);
        }
    }
    return result;
}

export function buildIndexNowPayload({
    origin = DEFAULT_ORIGIN,
    key,
    urlList,
}: {
    origin?: HttpsUrl | string;
    key: IndexNowKey | string;
    urlList: string[];
}): { host: string; key: IndexNowKey; keyLocation: HttpsUrl; urlList: string[] } {
    const validOrigin = asHttpsUrl(origin);
    const validKey = asIndexNowKey(key);
    const host = new URL(validOrigin).host;
    return {
        host,
        key: validKey,
        keyLocation: asHttpsUrl(`${validOrigin.replace(/\/$/, '')}/${validKey}.txt`),
        urlList,
    };
}

export function readKeyFromStaticDir(staticDir: string): IndexNowKey {
    const envKey = tryIndexNowKey(process.env.INDEXNOW_KEY ?? '');
    if (envKey !== null) return envKey;
    const matches = fs.readdirSync(staticDir).filter((name) => /^[0-9a-f]{32}\.txt$/.test(name));
    const keyFile = matches[0];
    if (matches.length !== 1 || keyFile === undefined) {
        throw new Error(`期望 static/ 下存在唯一 32 位十六进制 IndexNow key 文件，实际找到 ${matches.length} 个`);
    }
    const expectedKey = asIndexNowKey(keyFile.slice(0, -4));
    const content = fs.readFileSync(path.resolve(staticDir, keyFile), 'utf8').trim();
    if (content !== expectedKey) {
        throw new Error(`IndexNow key 文件内容与文件名不一致：${keyFile}`);
    }
    return expectedKey;
}

function parseArgs(argv: string[]): {
    full: boolean;
    dryRun: boolean;
    origin: HttpsUrl;
    sitemapPath: string;
    prevSitemapPath: string | null;
} {
    const full = argv.includes('--all') || process.env.INDEXNOW_FULL === '1';
    const dryRun = argv.includes('--dry-run');
    const getOpt = (flag: string): string | null => {
        const idx = argv.indexOf(flag);
        const value = idx >= 0 ? argv[idx + 1] : undefined;
        return value !== undefined && value.length > 0 ? value : null;
    };
    const origin = asHttpsUrl((getOpt('--origin') || process.env.SITE_ORIGIN || DEFAULT_ORIGIN).replace(/\/$/, ''));
    const sitemapPath = path.resolve(ROOT, getOpt('--sitemap') || path.join('public', 'sitemap.xml'));
    const prevRaw = getOpt('--prev-sitemap');
    const prevSitemapPath = prevRaw ? path.resolve(ROOT, prevRaw) : null;
    return { full, dryRun, origin, sitemapPath, prevSitemapPath };
}

async function fetchLiveSitemap(origin: HttpsUrl): Promise<string> {
    const sitemapUrl = `${origin}/sitemap.xml`;
    const res = await fetch(sitemapUrl, {
        headers: { 'user-agent': 'sumingkai-blog-indexnow/1.0' },
        signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
        throw new Error(`拉取线上 sitemap 失败：HTTP ${res.status} (${sitemapUrl})`);
    }
    return res.text();
}

async function main(): Promise<void> {
    const { full, dryRun, origin, sitemapPath, prevSitemapPath } = parseArgs(process.argv.slice(2));
    if (!fs.existsSync(sitemapPath)) {
        throw new Error(`未找到构建产物 ${sitemapPath}，请先执行构建`);
    }

    const key = readKeyFromStaticDir(path.resolve(ROOT, 'static'));
    const nextMap = parseSitemapUrls(fs.readFileSync(sitemapPath, 'utf8'));

    let previousMap = new Map<string, string>();
    if (!full) {
        if (prevSitemapPath && fs.existsSync(prevSitemapPath)) {
            const rawPrev = fs.readFileSync(prevSitemapPath, 'utf8');
            if (rawPrev.includes('<urlset')) {
                previousMap = parseSitemapUrls(rawPrev);
                console.log(`已读取部署前 sitemap 快照（${previousMap.size} 条），本次构建共 ${nextMap.size} 条`);
            }
        } else {
            try {
                previousMap = parseSitemapUrls(await fetchLiveSitemap(origin));
                console.log(`已读取线上 sitemap（${previousMap.size} 条），本次构建共 ${nextMap.size} 条`);
            } catch (err) {
                const message = err instanceof Error ? err.message : String(err);
                console.warn(`[IndexNow] ${message}；非全量模式下跳过本次提交以避免误推全量。`);
                return;
            }
        }
    } else {
        console.log(`全量模式：准备推送 sitemap.xml 全部 ${nextMap.size} 条 URL`);
    }

    const changedUrls = diffSitemapUrls(previousMap, nextMap, origin, full);
    if (changedUrls.length === 0) {
        console.log('[IndexNow] 无新增或 lastmod 变更的 URL，跳过推送。');
        return;
    }

    console.log(`[IndexNow] 待推送 ${changedUrls.length} 条 URL（前 5 条示例）：`);
    for (const u of changedUrls.slice(0, 5)) console.log(`  - ${u}`);

    if (dryRun) {
        console.log('[IndexNow] dry-run 模式，未实际发送 HTTP 请求。');
        return;
    }

    for (let i = 0; i < changedUrls.length; i += MAX_URLS_PER_BATCH) {
        const batch = changedUrls.slice(i, i + MAX_URLS_PER_BATCH);
        const payload = buildIndexNowPayload({ origin, key, urlList: batch });
        const res = await fetch(INDEXNOW_ENDPOINT, {
            method: 'POST',
            headers: { 'content-type': 'application/json; charset=utf-8' },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(15_000),
        });
        if (res.status !== 200 && res.status !== 202) {
            const text = await res.text().catch(() => '');
            throw new Error(`IndexNow API 返回异常状态 HTTP ${res.status}: ${text.slice(0, 300)}`);
        }
        console.log(
            `[IndexNow] 批次 ${Math.floor(i / MAX_URLS_PER_BATCH) + 1} 推送成功：HTTP ${res.status}（${batch.length} 条）`,
        );
    }
}

if (require.main === module) {
    main().catch((err: unknown) => {
        console.error('[IndexNow] 提交失败：', err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
    });
}
