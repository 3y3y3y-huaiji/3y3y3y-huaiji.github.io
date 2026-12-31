import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
    buildIndexNowPayload,
    DEFAULT_ORIGIN,
    diffSitemapUrls,
    parseSitemapUrls,
    readKeyFromStaticDir,
} from './submit-indexnow.js';

test('parseSitemapUrls 解析 URL 与 lastmod 并还原 &amp;', () => {
    const xml = `<?xml version="1.0" encoding="utf-8"?>
    <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
      <url><loc>https://blog.sumingkai.de5.net/</loc><lastmod>2026-12-30T10:00:00+08:00</lastmod></url>
      <url><loc>https://blog.sumingkai.de5.net/posts/?a=1&amp;b=2</loc></url>
    </urlset>`;
    const parsed = parseSitemapUrls(xml);
    assert.equal(parsed.size, 2);
    assert.equal(parsed.get('https://blog.sumingkai.de5.net/'), '2026-12-30T10:00:00+08:00');
    assert.equal(parsed.get('https://blog.sumingkai.de5.net/posts/?a=1&b=2'), '');
});

test('diffSitemapUrls 增量过滤未变更与异源 URL，全量模式返回全部同源 URL', () => {
    const prev = new Map<string, string>([
        ['https://blog.sumingkai.de5.net/', '2026-12-25'],
        ['https://blog.sumingkai.de5.net/about/', '2026-12-26'],
    ]);
    const next = new Map<string, string>([
        ['https://blog.sumingkai.de5.net/', '2026-12-25'],
        ['https://blog.sumingkai.de5.net/about/', '2026-12-31'],
        ['https://blog.sumingkai.de5.net/papers/', '2026-12-31'],
        ['https://other.example.com/leak/', '2026-12-31'],
    ]);

    assert.deepEqual(diffSitemapUrls(prev, next, DEFAULT_ORIGIN, false), [
        'https://blog.sumingkai.de5.net/about/',
        'https://blog.sumingkai.de5.net/papers/',
    ]);
    assert.deepEqual(diffSitemapUrls(prev, next, DEFAULT_ORIGIN, true), [
        'https://blog.sumingkai.de5.net/',
        'https://blog.sumingkai.de5.net/about/',
        'https://blog.sumingkai.de5.net/papers/',
    ]);
});

test('buildIndexNowPayload 构造合法 IndexNow 请求体', () => {
    const payload = buildIndexNowPayload({
        origin: 'https://blog.sumingkai.de5.net/',
        key: 'f074d9151054ea483c715d2881ad4b07',
        urlList: ['https://blog.sumingkai.de5.net/'],
    });
    assert.deepEqual(payload, {
        host: 'blog.sumingkai.de5.net',
        key: 'f074d9151054ea483c715d2881ad4b07',
        keyLocation: 'https://blog.sumingkai.de5.net/f074d9151054ea483c715d2881ad4b07.txt',
        urlList: ['https://blog.sumingkai.de5.net/'],
    });
});

test('readKeyFromStaticDir 校验唯一 32 位 hex 密钥文件且内容一致', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'indexnow-key-'));
    try {
        const key = '0123456789abcdef0123456789abcdef';
        fs.writeFileSync(path.join(tmpDir, `${key}.txt`), `${key}\n`, 'utf8');
        assert.equal(readKeyFromStaticDir(tmpDir), key);

        fs.writeFileSync(path.join(tmpDir, `${key}.txt`), 'mismatch\n', 'utf8');
        assert.throws(() => readKeyFromStaticDir(tmpDir), /不一致/);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});
