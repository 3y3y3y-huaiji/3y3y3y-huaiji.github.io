import assert from 'node:assert/strict';
import test from 'node:test';

import {
    computeSettingsDiff,
    deepEqual,
    formatAuditMarkdown,
    formatDiffMarkdown,
    maskId,
    parseArgs,
    sanitizeDnsRecord,
    validateZoneConfig,
} from './cloudflare-zone-tune.js';

test('maskId masks long IDs and short strings safely', () => {
    assert.equal(maskId('0123456789abcdef0123456789abcdef'), '0123...cdef');
    assert.equal(maskId('short'), '***');
});

test('deepEqual compares nested objects regardless of key order', () => {
    assert.equal(
        deepEqual(
            { strict_transport_security: { enabled: true, max_age: 31536000 } },
            { strict_transport_security: { max_age: 31536000, enabled: true } },
        ),
        true,
    );
    assert.equal(deepEqual({ a: 1 }, { a: 2 }), false);
});

test('validateZoneConfig validates required fields and smart_tiered_cache', () => {
    const cfg = validateZoneConfig({
        zone: 'sumingkai.de5.net',
        settings: { http3: 'on' },
        smart_tiered_cache: 'on',
    });
    assert.equal(cfg.zone, 'sumingkai.de5.net');
    assert.deepEqual(cfg.settings, { http3: 'on' });
    assert.equal(cfg.smart_tiered_cache, 'on');

    assert.throws(() => validateZoneConfig(null), /JSON 对象/);
    assert.throws(() => validateZoneConfig({ zone: '', settings: {} }), /zone/);
    assert.throws(() => validateZoneConfig({ zone: 'sumingkai.de5.net', settings: [] }), /settings/);
    assert.throws(
        () => validateZoneConfig({ zone: 'sumingkai.de5.net', settings: {}, smart_tiered_cache: 'auto' }),
        /smart_tiered_cache/,
    );
});

test('computeSettingsDiff classifies unchanged, toUpdate, nonEditable, and unknown', () => {
    const live = [
        { id: 'http3', value: 'on', editable: true },
        { id: 'early_hints', value: 'off', editable: true },
        { id: 'polish', value: 'off', editable: false },
    ];
    const desired = {
        http3: 'on',
        early_hints: 'on',
        polish: 'lossless',
        nonexistent_flag: 'on',
    };

    const diff = computeSettingsDiff(desired, live);
    assert.deepEqual(diff.unchanged, ['http3']);
    assert.deepEqual(diff.toUpdate, [{ id: 'early_hints', current: 'off', desired: 'on' }]);
    assert.deepEqual(diff.nonEditable, [{ id: 'polish', current: 'off', desired: 'lossless' }]);
    assert.deepEqual(diff.unknown, ['nonexistent_flag']);
});

test('sanitizeDnsRecord redacts TXT record content while preserving other targets', () => {
    const txt = sanitizeDnsRecord({
        type: 'TXT',
        name: 'sumingkai.de5.net',
        content: 'google-site-verification=secret-token',
        proxied: false,
        ttl: 1,
    });
    assert.equal(txt.target, '[redacted: 37 chars]');

    const cname = sanitizeDnsRecord({
        type: 'CNAME',
        name: 'blog.sumingkai.de5.net',
        content: 'sumingkai-blog.pages.dev',
        proxied: true,
        ttl: 1,
    });
    assert.equal(cname.target, 'sumingkai-blog.pages.dev');
    assert.equal(cname.proxied, true);
});

test('parseArgs handles modes and rejects invalid mode', () => {
    const parsed = parseArgs(['--mode', 'dry-run', '--urls', 'https://blog.sumingkai.de5.net/']);
    assert.equal(parsed.mode, 'dry-run');
    assert.deepEqual(parsed.purgeUrls, ['https://blog.sumingkai.de5.net/']);

    assert.throws(() => parseArgs(['--mode', 'destroy']), /不支持的模式/);
});

test('formatAuditMarkdown and formatDiffMarkdown produce structured markdown', () => {
    const auditMd = formatAuditMarkdown({
        generated_at: '2026-12-31T00:00:00.000Z',
        zone_id_masked: '1234...abcd',
        token_status: 'active',
        zone_meta: { name: 'sumingkai.de5.net', status: 'active', plan: 'Free Website', paused: false },
        key_settings: { http3: { value: 'on', editable: true } },
        total_settings: 1,
        editable_settings: 1,
        tiered_caching: { http_status: 200, value: 'on' },
        smart_tiered_cache: { http_status: 200, value: 'on' },
        universal_ssl: { http_status: 200, enabled: true },
        rulesets: { http_status: 200, phases: [] },
        dns_records: { http_status: 200, records: [] },
    });
    assert.match(auditMd, /Cloudflare Zone 只读体检快照/);
    assert.match(auditMd, /sumingkai\.de5\.net/);

    const diffMd = formatDiffMarkdown(
        {
            unchanged: ['http3'],
            toUpdate: [{ id: 'early_hints', current: 'off', desired: 'on' }],
            nonEditable: [],
            unknown: [],
        },
        'dry-run',
    );
    assert.match(diffMd, /Dry-Run 变更计划/);
    assert.match(diffMd, /early_hints/);
});
