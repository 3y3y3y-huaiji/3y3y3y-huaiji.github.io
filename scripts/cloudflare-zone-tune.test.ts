import assert from 'node:assert/strict';
import test from 'node:test';

import {
    computeSettingsDiff,
    deepEqual,
    formatAuditMarkdown,
    formatDiffMarkdown,
    maskId,
    mergeManagedCacheRules,
    parseArgs,
    sanitizeDnsRecord,
    validateZoneConfig,
    type CfCacheRule,
} from './cloudflare-zone-tune.js';

const SAMPLE_CACHE_RULE: CfCacheRule = {
    ref: 'blog_html_edge_cache',
    description: 'Cache static HTML pages on blog.sumingkai.de5.net',
    expression:
        '(http.host eq "blog.sumingkai.de5.net" and (http.request.uri.path.extension eq "" or http.request.uri.path.extension eq "html"))',
    action: 'set_cache_settings',
    action_parameters: {
        cache: true,
        edge_ttl: { mode: 'override_origin', default: 7200 },
        browser_ttl: { mode: 'respect_origin' },
    },
    enabled: true,
};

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

test('validateZoneConfig validates required fields, smart_tiered_cache, and cache_rules', () => {
    const cfg = validateZoneConfig({
        zone: 'sumingkai.de5.net',
        settings: { http3: 'on' },
        smart_tiered_cache: 'on',
        cache_rules: [SAMPLE_CACHE_RULE],
    });
    assert.equal(cfg.zone, 'sumingkai.de5.net');
    assert.deepEqual(cfg.settings, { http3: 'on' });
    assert.equal(cfg.smart_tiered_cache, 'on');
    assert.equal(cfg.cache_rules?.length, 1);
    assert.equal(cfg.cache_rules?.[0]?.ref, 'blog_html_edge_cache');

    assert.throws(() => validateZoneConfig(null), /JSON 对象/);
    assert.throws(() => validateZoneConfig({ zone: '', settings: {} }), /zone/);
    assert.throws(() => validateZoneConfig({ zone: 'sumingkai.de5.net', settings: [] }), /settings/);
    assert.throws(
        () => validateZoneConfig({ zone: 'sumingkai.de5.net', settings: {}, smart_tiered_cache: 'auto' }),
        /smart_tiered_cache/,
    );
    assert.throws(
        () =>
            validateZoneConfig({
                zone: 'sumingkai.de5.net',
                settings: {},
                cache_rules: [SAMPLE_CACHE_RULE, SAMPLE_CACHE_RULE],
            }),
        /重复的 ref/,
    );
    assert.throws(
        () =>
            validateZoneConfig({
                zone: 'sumingkai.de5.net',
                settings: {},
                cache_rules: [{ ...SAMPLE_CACHE_RULE, action: 'block' }],
            }),
        /set_cache_settings/,
    );
});

test('mergeManagedCacheRules preserves unmanaged rules and detects idempotent match', () => {
    const unmanaged = {
        id: 'cf-generated-id',
        ref: 'manual_rule',
        description: 'Manual rule kept intact',
        expression: '(http.host eq "other.sumingkai.de5.net")',
        action: 'set_cache_settings',
        action_parameters: { cache: false },
        enabled: true,
    };

    const initial = mergeManagedCacheRules([SAMPLE_CACHE_RULE], [unmanaged]);
    assert.deepEqual(initial.unchangedRefs, []);
    assert.equal(initial.changedRules.length, 1);
    assert.equal(initial.changedRules[0]?.id, 'cache_rule:blog_html_edge_cache');
    assert.equal(initial.mergedRules.length, 2);
    assert.equal(initial.mergedRules[0]?.ref, 'manual_rule');
    assert.equal(initial.mergedRules[1]?.ref, 'blog_html_edge_cache');

    const synced = mergeManagedCacheRules(
        [SAMPLE_CACHE_RULE],
        [unmanaged, { ...SAMPLE_CACHE_RULE, id: 'server-rule-id' }],
    );
    assert.deepEqual(synced.unchangedRefs, ['blog_html_edge_cache']);
    assert.equal(synced.changedRules.length, 0);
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
