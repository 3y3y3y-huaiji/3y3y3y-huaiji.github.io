#!/usr/bin/env node
// 零依赖 Cloudflare Zone 只读体检与声明式调优脚本。
// 使用独立密钥 CF_ZONE_TUNE_TOKEN 与 CF_ZONE_ID，与 Pages 部署密钥彻底隔离。
// 支持模式：audit（只读快照）、dry-run（配置对比计划）、apply（按声明式配置增量下发）、purge-cache（清理边缘缓存）。

import fs from 'node:fs';
import path from 'node:path';

import {
    asCloudflareApiToken,
    asCloudflareZoneId,
    type CloudflareApiToken,
    type CloudflareZoneId,
} from './domain-ids.js';
import { ROOT } from './root.js';

export const VALID_MODES = ['audit', 'dry-run', 'apply', 'purge-cache'] as const;
export type TuneMode = (typeof VALID_MODES)[number];

export const CF_API_BASE = 'https://api.cloudflare.com/client/v4';
export const CACHE_RULES_PHASE = 'http_request_cache_settings';

export const INTERESTING_SETTINGS: readonly string[] = [
    'ssl',
    'always_use_https',
    'automatic_https_rewrites',
    'min_tls_version',
    'tls_1_3',
    'opportunistic_encryption',
    'opportunistic_onion',
    'http3',
    '0rtt',
    'ipv6',
    'websockets',
    'brotli',
    'early_hints',
    'security_header',
    'cache_level',
    'browser_cache_ttl',
    'always_online',
    'rocket_loader',
    'email_obfuscation',
    'hotlink_protection',
    'security_level',
    'challenge_ttl',
    'speed_brain',
    'crawler_hints',
];

export interface CfZoneSetting {
    id: string;
    value: unknown;
    editable?: boolean;
    modified_on?: string | null;
}

export interface CfDnsRecord {
    id?: string;
    type: string;
    name: string;
    content?: string;
    proxied?: boolean;
    ttl?: number;
}

export interface SanitizedDnsRecord {
    type: string;
    name: string;
    proxied: boolean;
    ttl: number;
    target: string;
}

export interface CfCacheRule {
    ref: string;
    description: string;
    expression: string;
    action: 'set_cache_settings';
    action_parameters: Record<string, unknown>;
    enabled: boolean;
}

export interface CfLiveRule {
    id?: string;
    ref?: string;
    description?: string;
    expression?: string;
    action?: string;
    action_parameters?: Record<string, unknown>;
    enabled?: boolean;
}

export interface ZoneTuneConfig {
    zone: string;
    settings: Record<string, unknown>;
    smart_tiered_cache?: 'on' | 'off';
    cache_rules?: CfCacheRule[];
    notes?: string;
}

export interface SettingChange {
    id: string;
    current: unknown;
    desired: unknown;
}

export interface SettingsDiffResult {
    unchanged: string[];
    toUpdate: SettingChange[];
    nonEditable: SettingChange[];
    unknown: string[];
}

export interface CacheRulesMergeResult {
    unchangedRefs: string[];
    changedRules: SettingChange[];
    mergedRules: Array<Record<string, unknown>>;
}

export interface EndpointProbe<T = unknown> {
    http_status: number;
    ok: boolean;
    result: T | null;
    errors: Array<{ code?: number; message?: string }>;
}

export interface AuditSnapshot {
    generated_at: string;
    zone_id_masked: string;
    token_status: string;
    zone_meta: {
        name: string | null;
        status: string | null;
        plan: string | null;
        paused: boolean | null;
    };
    key_settings: Record<string, { value: unknown; editable: boolean }>;
    total_settings: number;
    editable_settings: number;
    tiered_caching: { http_status: number; value: unknown };
    smart_tiered_cache: { http_status: number; value: unknown };
    universal_ssl: { http_status: number; enabled: boolean | null };
    rulesets: {
        http_status: number;
        phases: Array<{ phase: string; kind: string; name: string }>;
    };
    dns_records: {
        http_status: number;
        records: SanitizedDnsRecord[];
    };
}

export interface CliOptions {
    mode: TuneMode;
    configPath: string;
    outDir: string;
    purgeUrls: string[];
}

export function maskId(id: string): string {
    const trimmed = id.trim();
    if (trimmed.length < 10) return '***';
    return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
}

export function deepEqual(a: unknown, b: unknown): boolean {
    if (Object.is(a, b)) return true;
    if (typeof a !== typeof b || a === null || b === null) return false;
    if (Array.isArray(a) || Array.isArray(b)) {
        if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
        return a.every((item, index) => deepEqual(item, b[index]));
    }
    if (typeof a === 'object' && typeof b === 'object') {
        const objA = a as Record<string, unknown>;
        const objB = b as Record<string, unknown>;
        const keysA = Object.keys(objA).sort();
        const keysB = Object.keys(objB).sort();
        if (keysA.length !== keysB.length) return false;
        return keysA.every((key, idx) => key === keysB[idx] && deepEqual(objA[key], objB[key]));
    }
    return false;
}

function validateCacheRule(raw: unknown, index: number): CfCacheRule {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        throw new Error(`cache_rules[${index}] 必须是 JSON 对象`);
    }
    const obj = raw as Record<string, unknown>;
    if (typeof obj.ref !== 'string' || obj.ref.trim().length === 0) {
        throw new Error(`cache_rules[${index}] 缺少非空字符串字段 ref`);
    }
    if (typeof obj.description !== 'string' || obj.description.trim().length === 0) {
        throw new Error(`cache_rules[${index}] 缺少非空字符串字段 description`);
    }
    if (typeof obj.expression !== 'string' || obj.expression.trim().length === 0) {
        throw new Error(`cache_rules[${index}] 缺少非空字符串字段 expression`);
    }
    if (obj.action !== 'set_cache_settings') {
        throw new Error(`cache_rules[${index}].action 仅支持 "set_cache_settings"`);
    }
    if (
        typeof obj.action_parameters !== 'object' ||
        obj.action_parameters === null ||
        Array.isArray(obj.action_parameters)
    ) {
        throw new Error(`cache_rules[${index}] 缺少对象字段 action_parameters`);
    }
    if (typeof obj.enabled !== 'boolean') {
        throw new Error(`cache_rules[${index}].enabled 必须是布尔值`);
    }
    return {
        ref: obj.ref.trim(),
        description: obj.description.trim(),
        expression: obj.expression.trim(),
        action: 'set_cache_settings',
        action_parameters: obj.action_parameters as Record<string, unknown>,
        enabled: obj.enabled,
    };
}

export function validateZoneConfig(raw: unknown): ZoneTuneConfig {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        throw new Error('配置文件根节点必须是 JSON 对象');
    }
    const obj = raw as Record<string, unknown>;
    if (typeof obj.zone !== 'string' || obj.zone.trim().length === 0) {
        throw new Error('配置文件缺少非空字符串字段 zone');
    }
    if (typeof obj.settings !== 'object' || obj.settings === null || Array.isArray(obj.settings)) {
        throw new Error('配置文件缺少对象字段 settings');
    }
    let smartTiered: 'on' | 'off' | undefined;
    if (obj.smart_tiered_cache !== undefined) {
        if (obj.smart_tiered_cache !== 'on' && obj.smart_tiered_cache !== 'off') {
            throw new Error('smart_tiered_cache 仅支持 "on" 或 "off"');
        }
        smartTiered = obj.smart_tiered_cache;
    }
    let cacheRules: CfCacheRule[] | undefined;
    if (obj.cache_rules !== undefined) {
        if (!Array.isArray(obj.cache_rules)) {
            throw new Error('cache_rules 必须是数组');
        }
        const seenRefs = new Set<string>();
        cacheRules = obj.cache_rules.map((item, idx) => {
            const rule = validateCacheRule(item, idx);
            if (seenRefs.has(rule.ref)) {
                throw new Error(`cache_rules 中存在重复的 ref：${rule.ref}`);
            }
            seenRefs.add(rule.ref);
            return rule;
        });
    }
    return {
        zone: obj.zone.trim(),
        settings: obj.settings as Record<string, unknown>,
        smart_tiered_cache: smartTiered,
        cache_rules: cacheRules,
        notes: typeof obj.notes === 'string' ? obj.notes : undefined,
    };
}

function normalizeLiveRuleForCompare(rule: CfLiveRule): Record<string, unknown> {
    return {
        ref: rule.ref ?? '',
        description: rule.description ?? '',
        expression: rule.expression ?? '',
        action: rule.action ?? '',
        action_parameters: rule.action_parameters ?? {},
        enabled: rule.enabled ?? true,
    };
}

function preserveUnmanagedLiveRule(rule: CfLiveRule): Record<string, unknown> {
    const preserved: Record<string, unknown> = {
        action: rule.action ?? 'set_cache_settings',
        expression: rule.expression ?? '',
        enabled: rule.enabled ?? true,
    };
    if (rule.ref !== undefined) preserved.ref = rule.ref;
    if (rule.description !== undefined) preserved.description = rule.description;
    if (rule.action_parameters !== undefined) preserved.action_parameters = rule.action_parameters;
    return preserved;
}

export function mergeManagedCacheRules(
    desiredRules: readonly CfCacheRule[],
    liveRules: readonly CfLiveRule[],
): CacheRulesMergeResult {
    const managedRefs = new Set(desiredRules.map((rule) => rule.ref));
    const liveByRef = new Map<string, CfLiveRule>();
    const unmanagedLive: Array<Record<string, unknown>> = [];

    for (const live of liveRules) {
        if (typeof live.ref === 'string' && managedRefs.has(live.ref)) {
            liveByRef.set(live.ref, live);
        } else {
            unmanagedLive.push(preserveUnmanagedLiveRule(live));
        }
    }

    const unchangedRefs: string[] = [];
    const changedRules: SettingChange[] = [];

    for (const desired of desiredRules) {
        const live = liveByRef.get(desired.ref);
        const normalizedDesired: Record<string, unknown> = {
            ref: desired.ref,
            description: desired.description,
            expression: desired.expression,
            action: desired.action,
            action_parameters: desired.action_parameters,
            enabled: desired.enabled,
        };
        if (live && deepEqual(normalizeLiveRuleForCompare(live), normalizedDesired)) {
            unchangedRefs.push(desired.ref);
        } else {
            changedRules.push({
                id: `cache_rule:${desired.ref}`,
                current: live ? normalizeLiveRuleForCompare(live) : null,
                desired: normalizedDesired,
            });
        }
    }

    const mergedRules: Array<Record<string, unknown>> = [
        ...unmanagedLive,
        ...desiredRules.map((rule) => ({
            ref: rule.ref,
            description: rule.description,
            expression: rule.expression,
            action: rule.action,
            action_parameters: rule.action_parameters,
            enabled: rule.enabled,
        })),
    ];

    return { unchangedRefs, changedRules, mergedRules };
}

export function computeSettingsDiff(
    desired: Record<string, unknown>,
    liveItems: readonly CfZoneSetting[],
): SettingsDiffResult {
    const liveMap = new Map<string, CfZoneSetting>();
    for (const item of liveItems) {
        liveMap.set(item.id, item);
    }

    const unchanged: string[] = [];
    const toUpdate: SettingChange[] = [];
    const nonEditable: SettingChange[] = [];
    const unknown: string[] = [];

    for (const key of Object.keys(desired).sort()) {
        const desiredVal = desired[key];
        const live = liveMap.get(key);
        if (!live) {
            unknown.push(key);
            continue;
        }
        if (deepEqual(live.value, desiredVal)) {
            unchanged.push(key);
            continue;
        }
        const change: SettingChange = { id: key, current: live.value, desired: desiredVal };
        if (live.editable === false) {
            nonEditable.push(change);
        } else {
            toUpdate.push(change);
        }
    }

    return { unchanged, toUpdate, nonEditable, unknown };
}

export function sanitizeDnsRecord(rec: CfDnsRecord): SanitizedDnsRecord {
    const type = rec.type.toUpperCase();
    const rawContent = rec.content ?? '';
    const target = type === 'TXT' ? `[redacted: ${rawContent.length} chars]` : rawContent;
    return {
        type,
        name: rec.name,
        proxied: Boolean(rec.proxied),
        ttl: typeof rec.ttl === 'number' ? rec.ttl : 1,
        target,
    };
}

export function parsePurgeUrls(raw: string): string[] {
    return raw
        .split(/[\r\n,]+/)
        .map((item) => item.trim())
        .filter((item) => item.length > 0);
}

export function parseArgs(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): CliOptions {
    const getOpt = (flag: string): string | null => {
        const idx = argv.indexOf(flag);
        const value = idx >= 0 ? argv[idx + 1] : undefined;
        return value !== undefined && value.length > 0 ? value : null;
    };

    const rawMode = (getOpt('--mode') ?? env.CF_TUNE_MODE ?? 'audit').trim();
    if (!(VALID_MODES as readonly string[]).includes(rawMode)) {
        throw new Error(`不支持的模式: ${rawMode}（可选值: ${VALID_MODES.join(', ')}）`);
    }

    const configPath = path.resolve(ROOT, getOpt('--config') ?? path.join('cloudflare', 'zone-settings.json'));
    const outDir = path.resolve(ROOT, getOpt('--out-dir') ?? 'cf-zone-reports');
    const purgeRaw = getOpt('--urls') ?? env.CF_PURGE_URLS ?? '';

    return {
        mode: rawMode as TuneMode,
        configPath,
        outDir,
        purgeUrls: parsePurgeUrls(purgeRaw),
    };
}

export function formatAuditMarkdown(snapshot: AuditSnapshot): string {
    const lines: string[] = [
        '## Cloudflare Zone 只读体检快照',
        '',
        `- 域名：\`${snapshot.zone_meta.name ?? 'unknown'}\`（Zone ID：\`${snapshot.zone_id_masked}\`）`,
        `- 套餐 / 状态：\`${snapshot.zone_meta.plan ?? 'unknown'}\` / \`${snapshot.zone_meta.status ?? 'unknown'}\``,
        `- 令牌状态：\`${snapshot.token_status}\`（可编辑配置项 ${snapshot.editable_settings}/${snapshot.total_settings}）`,
        `- Tiered Caching：\`${JSON.stringify(snapshot.tiered_caching.value)}\`（HTTP ${snapshot.tiered_caching.http_status}）；Smart Topology：\`${JSON.stringify(snapshot.smart_tiered_cache.value)}\`（HTTP ${snapshot.smart_tiered_cache.http_status}）`,
        `- Universal SSL：\`${String(snapshot.universal_ssl.enabled)}\`（HTTP ${snapshot.universal_ssl.http_status}）`,
        '',
        '### 关键区域配置',
        '',
        '| 配置项 | 当前值 | 可编辑 |',
        '| --- | --- | --- |',
    ];

    for (const key of Object.keys(snapshot.key_settings)) {
        const entry = snapshot.key_settings[key];
        if (entry === undefined) continue;
        const val = typeof entry.value === 'string' ? entry.value : JSON.stringify(entry.value);
        lines.push(`| \`${key}\` | \`${val}\` | ${entry.editable ? '是' : '否'} |`);
    }

    lines.push('', '### Rulesets（规则集）', '');
    if (snapshot.rulesets.phases.length === 0) {
        lines.push(`未检测到自定义规则集（HTTP ${snapshot.rulesets.http_status}）。`);
    } else {
        lines.push('| Phase | Kind | 名称 |', '| --- | --- | --- |');
        for (const phase of snapshot.rulesets.phases) {
            lines.push(`| \`${phase.phase}\` | \`${phase.kind}\` | ${phase.name} |`);
        }
    }

    lines.push('', '### DNS 记录概览（TXT 已脱敏）', '');
    if (snapshot.dns_records.records.length === 0) {
        lines.push(`未读取到 DNS 记录（HTTP ${snapshot.dns_records.http_status}）。`);
    } else {
        lines.push('| 类型 | 名称 | 代理 / 目标 |', '| --- | --- | --- |');
        for (const rec of snapshot.dns_records.records) {
            const proxyFlag = rec.proxied ? 'Proxied' : 'DNS-only';
            lines.push(`| \`${rec.type}\` | \`${rec.name}\` | ${proxyFlag} · \`${rec.target}\` |`);
        }
    }

    return `${lines.join('\n')}\n`;
}

export function formatDiffMarkdown(diff: SettingsDiffResult, mode: 'dry-run' | 'apply'): string {
    const title = mode === 'apply' ? '## Cloudflare Zone 配置应用结果' : '## Cloudflare Zone Dry-Run 变更计划';
    const lines: string[] = [
        title,
        '',
        `- 待更新：${diff.toUpdate.length} 项；已一致：${diff.unchanged.length} 项；不可编辑：${diff.nonEditable.length} 项；未知项：${diff.unknown.length} 项`,
        '',
    ];

    if (diff.toUpdate.length > 0) {
        lines.push('| 配置项 | 当前值 | 目标值 |', '| --- | --- | --- |');
        for (const item of diff.toUpdate) {
            lines.push(
                `| \`${item.id}\` | \`${JSON.stringify(item.current)}\` | \`${JSON.stringify(item.desired)}\` |`,
            );
        }
        lines.push('');
    }
    if (diff.nonEditable.length > 0) {
        lines.push(`不可编辑项（已跳过）：${diff.nonEditable.map((item) => `\`${item.id}\``).join('、')}`, '');
    }
    if (diff.unknown.length > 0) {
        lines.push(`未知配置项（需修正）：${diff.unknown.map((id) => `\`${id}\``).join('、')}`, '');
    }

    return `${lines.join('\n')}\n`;
}

async function cfRequest<T>(
    token: CloudflareApiToken,
    endpoint: string,
    init: { method?: 'GET' | 'PATCH' | 'POST' | 'PUT'; body?: unknown } = {},
): Promise<EndpointProbe<T>> {
    const headers: Record<string, string> = {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
    };
    if (init.body !== undefined) {
        headers['Content-Type'] = 'application/json';
    }
    const res = await fetch(`${CF_API_BASE}${endpoint}`, {
        method: init.method ?? 'GET',
        headers,
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
        signal: AbortSignal.timeout(15_000),
    });
    const parsed = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        result?: T;
        errors?: Array<{ code?: number; message?: string }>;
    };
    return {
        http_status: res.status,
        ok: res.ok && Boolean(parsed.success),
        result: parsed.result ?? null,
        errors: Array.isArray(parsed.errors) ? parsed.errors : [],
    };
}

function appendStepSummary(markdown: string): void {
    const summaryPath = process.env.GITHUB_STEP_SUMMARY;
    if (summaryPath) {
        fs.appendFileSync(summaryPath, markdown, 'utf8');
    }
}

async function runAudit(token: CloudflareApiToken, zoneId: CloudflareZoneId, outDir: string): Promise<void> {
    const [verifyRes, zoneRes, settingsRes, tieredRes, smartTieredRes, sslRes, rulesetsRes, dnsRes] = await Promise.all(
        [
            cfRequest<{ status?: string }>(token, '/user/tokens/verify'),
            cfRequest<{ name?: string; status?: string; paused?: boolean; plan?: { name?: string } }>(
                token,
                `/zones/${zoneId}`,
            ),
            cfRequest<CfZoneSetting[]>(token, `/zones/${zoneId}/settings`),
            cfRequest<{ value?: unknown }>(token, `/zones/${zoneId}/argo/tiered_caching`),
            cfRequest<{ value?: unknown }>(token, `/zones/${zoneId}/cache/tiered_cache_smart_topology_enable`),
            cfRequest<{ enabled?: boolean }>(token, `/zones/${zoneId}/ssl/universal/settings`),
            cfRequest<Array<{ phase?: string; kind?: string; name?: string }>>(token, `/zones/${zoneId}/rulesets`),
            cfRequest<CfDnsRecord[]>(token, `/zones/${zoneId}/dns_records?per_page=100`),
        ],
    );

    const allSettings = Array.isArray(settingsRes.result) ? settingsRes.result : [];
    const keySettings: Record<string, { value: unknown; editable: boolean }> = {};
    const byId = new Map<string, CfZoneSetting>(allSettings.map((item) => [item.id, item]));
    for (const id of INTERESTING_SETTINGS) {
        const found = byId.get(id);
        if (found) {
            keySettings[id] = { value: found.value, editable: Boolean(found.editable) };
        }
    }

    const editableCount = allSettings.filter((item) => Boolean(item.editable)).length;
    const rawRulesets = Array.isArray(rulesetsRes.result) ? rulesetsRes.result : [];
    const rawDns = Array.isArray(dnsRes.result) ? dnsRes.result : [];

    const snapshot: AuditSnapshot = {
        generated_at: new Date().toISOString(),
        zone_id_masked: maskId(zoneId),
        token_status: verifyRes.ok ? (verifyRes.result?.status ?? 'active') : `error(${verifyRes.http_status})`,
        zone_meta: {
            name: zoneRes.result?.name ?? null,
            status: zoneRes.result?.status ?? null,
            plan: zoneRes.result?.plan?.name ?? null,
            paused: typeof zoneRes.result?.paused === 'boolean' ? zoneRes.result.paused : null,
        },
        key_settings: keySettings,
        total_settings: allSettings.length,
        editable_settings: editableCount,
        tiered_caching: {
            http_status: tieredRes.http_status,
            value: tieredRes.result?.value ?? null,
        },
        smart_tiered_cache: {
            http_status: smartTieredRes.http_status,
            value: smartTieredRes.result?.value ?? null,
        },
        universal_ssl: {
            http_status: sslRes.http_status,
            enabled: typeof sslRes.result?.enabled === 'boolean' ? sslRes.result.enabled : null,
        },
        rulesets: {
            http_status: rulesetsRes.http_status,
            phases: rawRulesets.map((rs) => ({
                phase: rs.phase ?? 'unknown',
                kind: rs.kind ?? 'unknown',
                name: rs.name ?? 'unnamed',
            })),
        },
        dns_records: {
            http_status: dnsRes.http_status,
            records: rawDns.map(sanitizeDnsRecord),
        },
    };

    const markdown = formatAuditMarkdown(snapshot);
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'cf-zone-audit.json'), `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
    fs.writeFileSync(path.join(outDir, 'cf-zone-audit.md'), markdown, 'utf8');
    appendStepSummary(markdown);
    console.log(markdown);

    if (!verifyRes.ok || !settingsRes.ok) {
        throw new Error(
            `Cloudflare 只读体检失败：verify=${verifyRes.http_status}, settings=${settingsRes.http_status}`,
        );
    }
}

async function runPlanOrApply(
    token: CloudflareApiToken,
    zoneId: CloudflareZoneId,
    configPath: string,
    outDir: string,
    mode: 'dry-run' | 'apply',
): Promise<void> {
    if (!fs.existsSync(configPath)) {
        throw new Error(`找不到声明式配置文件：${configPath}`);
    }
    const config = validateZoneConfig(JSON.parse(fs.readFileSync(configPath, 'utf8')));
    const [settingsRes, smartTieredRes, cacheRulesetRes] = await Promise.all([
        cfRequest<CfZoneSetting[]>(token, `/zones/${zoneId}/settings`),
        config.smart_tiered_cache !== undefined
            ? cfRequest<{ value?: unknown }>(token, `/zones/${zoneId}/cache/tiered_cache_smart_topology_enable`)
            : Promise.resolve(null),
        config.cache_rules !== undefined
            ? cfRequest<{ id?: string; rules?: CfLiveRule[] }>(
                  token,
                  `/zones/${zoneId}/rulesets/phases/${CACHE_RULES_PHASE}/entrypoint`,
              )
            : Promise.resolve(null),
    ]);
    if (!settingsRes.ok || !Array.isArray(settingsRes.result)) {
        throw new Error(`读取线上 Zone 配置失败：HTTP ${settingsRes.http_status}`);
    }

    const diff = computeSettingsDiff(config.settings, settingsRes.result);
    if (config.smart_tiered_cache !== undefined) {
        const liveSmart = smartTieredRes?.ok ? smartTieredRes.result?.value : null;
        if (deepEqual(liveSmart, config.smart_tiered_cache)) {
            diff.unchanged.push('smart_tiered_cache');
        } else {
            diff.toUpdate.push({
                id: 'smart_tiered_cache',
                current: liveSmart,
                desired: config.smart_tiered_cache,
            });
        }
    }

    let cacheRulesMerge: CacheRulesMergeResult | null = null;
    if (config.cache_rules !== undefined) {
        if (cacheRulesetRes && !cacheRulesetRes.ok && cacheRulesetRes.http_status !== 404) {
            throw new Error(
                `读取线上 Cache Ruleset 失败：HTTP ${cacheRulesetRes.http_status} ${JSON.stringify(cacheRulesetRes.errors)}（请确认 CF_ZONE_TUNE_TOKEN 已授予 Zone > Cache Rules > Edit 权限）`,
            );
        }
        const liveRules =
            cacheRulesetRes?.ok && Array.isArray(cacheRulesetRes.result?.rules) ? cacheRulesetRes.result.rules : [];
        cacheRulesMerge = mergeManagedCacheRules(config.cache_rules, liveRules);
        for (const ref of cacheRulesMerge.unchangedRefs) {
            diff.unchanged.push(`cache_rule:${ref}`);
        }
        for (const change of cacheRulesMerge.changedRules) {
            diff.toUpdate.push(change);
        }
    }

    const markdown = formatDiffMarkdown(diff, mode);

    fs.mkdirSync(outDir, { recursive: true });
    const artifactPrefix = mode === 'apply' ? 'cf-zone-apply' : 'cf-zone-plan';
    fs.writeFileSync(path.join(outDir, `${artifactPrefix}.json`), `${JSON.stringify(diff, null, 2)}\n`, 'utf8');
    fs.writeFileSync(path.join(outDir, `${artifactPrefix}.md`), markdown, 'utf8');
    appendStepSummary(markdown);
    console.log(markdown);

    if (diff.unknown.length > 0) {
        throw new Error(`配置中包含未知 Cloudflare 设置项：${diff.unknown.join(', ')}`);
    }

    if (mode === 'dry-run') {
        return;
    }

    if (diff.toUpdate.length === 0) {
        console.log('线上配置已与声明式配置完全一致，无需变更。');
        return;
    }

    const standardItems = diff.toUpdate
        .filter((item) => item.id !== 'smart_tiered_cache' && !item.id.startsWith('cache_rule:'))
        .map((item) => ({ id: item.id, value: item.desired }));
    const smartChange = diff.toUpdate.find((item) => item.id === 'smart_tiered_cache');

    if (standardItems.length > 0) {
        const patchRes = await cfRequest<CfZoneSetting[]>(token, `/zones/${zoneId}/settings`, {
            method: 'PATCH',
            body: { items: standardItems },
        });
        if (!patchRes.ok) {
            throw new Error(
                `下发 Cloudflare 配置失败：HTTP ${patchRes.http_status} ${JSON.stringify(patchRes.errors)}`,
            );
        }
        console.log(`已成功应用 ${standardItems.length} 项 Cloudflare Zone 配置。`);
    }

    if (smartChange) {
        const smartPatchRes = await cfRequest<{ value?: unknown }>(
            token,
            `/zones/${zoneId}/cache/tiered_cache_smart_topology_enable`,
            {
                method: 'PATCH',
                body: { value: smartChange.desired },
            },
        );
        if (!smartPatchRes.ok) {
            throw new Error(
                `下发 Smart Tiered Cache 失败：HTTP ${smartPatchRes.http_status} ${JSON.stringify(smartPatchRes.errors)}`,
            );
        }
        console.log(`已成功设置 smart_tiered_cache=${String(smartChange.desired)}。`);
    }

    if (cacheRulesMerge && cacheRulesMerge.changedRules.length > 0) {
        const putRes = await cfRequest<{ id?: string; rules?: CfLiveRule[] }>(
            token,
            `/zones/${zoneId}/rulesets/phases/${CACHE_RULES_PHASE}/entrypoint`,
            {
                method: 'PUT',
                body: { rules: cacheRulesMerge.mergedRules },
            },
        );
        if (!putRes.ok) {
            throw new Error(
                `下发 Cache Ruleset 失败：HTTP ${putRes.http_status} ${JSON.stringify(putRes.errors)}（请确认 CF_ZONE_TUNE_TOKEN 已授予 Zone > Cache Rules > Edit 权限）`,
            );
        }
        console.log(`已成功应用 ${cacheRulesMerge.changedRules.length} 条 Cloudflare Cache Rule。`);
    }
}

async function runPurgeCache(
    token: CloudflareApiToken,
    zoneId: CloudflareZoneId,
    urls: readonly string[],
    outDir: string,
): Promise<void> {
    const payload = urls.length > 0 ? { files: [...urls] } : { purge_everything: true };
    const res = await cfRequest<{ id?: string }>(token, `/zones/${zoneId}/purge_cache`, {
        method: 'POST',
        body: payload,
    });
    const summary = [
        '## Cloudflare 边缘缓存清理',
        '',
        `- 模式：${urls.length > 0 ? `指定 ${urls.length} 条 URL` : '全站清理（purge_everything）'}`,
        `- 结果：HTTP ${res.http_status}（${res.ok ? '成功' : '失败'}）`,
        '',
    ].join('\n');

    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(
        path.join(outDir, 'cf-zone-purge.json'),
        `${JSON.stringify({ ok: res.ok, http_status: res.http_status, mode: urls.length > 0 ? 'urls' : 'all', count: urls.length }, null, 2)}\n`,
        'utf8',
    );
    appendStepSummary(summary);
    console.log(summary);

    if (!res.ok) {
        throw new Error(`清理 Cloudflare 缓存失败：HTTP ${res.http_status} ${JSON.stringify(res.errors)}`);
    }
}

async function main(): Promise<void> {
    const options = parseArgs(process.argv.slice(2));
    const rawToken = (process.env.CF_ZONE_TUNE_TOKEN ?? '').trim();
    const rawZoneId = (process.env.CF_ZONE_ID ?? '').trim();
    if (!rawToken || !rawZoneId) {
        throw new Error('缺少环境变量 CF_ZONE_TUNE_TOKEN 或 CF_ZONE_ID');
    }
    const token = asCloudflareApiToken(rawToken);
    const zoneId = asCloudflareZoneId(rawZoneId);

    if (options.mode === 'audit') {
        await runAudit(token, zoneId, options.outDir);
    } else if (options.mode === 'dry-run' || options.mode === 'apply') {
        await runPlanOrApply(token, zoneId, options.configPath, options.outDir, options.mode);
    } else {
        await runPurgeCache(token, zoneId, options.purgeUrls, options.outDir);
    }
}

if (require.main === module) {
    main().catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        console.error(`cloudflare-zone-tune: ${message}`);
        process.exit(1);
    });
}
