import assert from 'node:assert/strict';
import test from 'node:test';

import {
    asAixivId,
    asCloudflareApiToken,
    asCloudflareZoneId,
    asHttpsUrl,
    asIndexNowKey,
    asZenodoDoi,
    isAixivId,
    isCloudflareApiToken,
    isCloudflareZoneId,
    isHttpsUrl,
    isIndexNowKey,
    isZenodoDoi,
    tryAixivId,
    tryCloudflareApiToken,
    tryCloudflareZoneId,
    tryHttpsUrl,
    tryIndexNowKey,
    tryZenodoDoi,
} from './domain-ids.js';

test('CloudflareZoneId accepts 32-char hex and rejects invalid values', () => {
    const valid = '0123456789abcdef0123456789abcdef';
    assert.equal(isCloudflareZoneId(valid), true);
    assert.equal(isCloudflareZoneId('0123456789ABCDEF0123456789ABCDEF'), true);
    assert.equal(isCloudflareZoneId('short'), false);
    assert.equal(isCloudflareZoneId('g123456789abcdef0123456789abcdef'), false);
    assert.equal(tryCloudflareZoneId(`  ${valid.toUpperCase()}  `), valid);
    assert.equal(tryCloudflareZoneId('not-a-zone-id'), null);
    assert.equal(asCloudflareZoneId(valid), valid);
    assert.throws(() => asCloudflareZoneId('bad'), /CloudflareZoneId/);
});

test('CloudflareApiToken accepts non-empty trimmed secret without whitespace', () => {
    assert.equal(isCloudflareApiToken('cf-token-secret_123'), true);
    assert.equal(isCloudflareApiToken(''), false);
    assert.equal(isCloudflareApiToken(' leadingspace'), false);
    assert.equal(isCloudflareApiToken('has space'), false);
    assert.equal(tryCloudflareApiToken('  secret-token  '), 'secret-token');
    assert.equal(tryCloudflareApiToken('   '), null);
    assert.equal(tryCloudflareApiToken('two words'), null);
    assert.equal(asCloudflareApiToken('secret-token'), 'secret-token');
    assert.throws(() => asCloudflareApiToken(''), /CloudflareApiToken/);
});

test('AixivId accepts both canonical aixiv.XXXXXX.XXXXXX and legacy YYMM.NNNNN formats', () => {
    assert.equal(isAixivId('aixiv.261231.000123'), true);
    assert.equal(isAixivId('2612.12265'), true);
    assert.equal(isAixivId('draft'), false);
    assert.equal(isAixivId('aixiv.2612.123'), false);
    assert.equal(tryAixivId('  2612.07860  '), '2612.07860');
    assert.equal(tryAixivId('bad-id'), null);
    assert.equal(asAixivId('aixiv.261231.000001'), 'aixiv.261231.000001');
    assert.throws(() => asAixivId(''), /AixivId/);
});

test('ZenodoDoi accepts 10.5281/zenodo.<digits> only', () => {
    const valid = '10.5281/zenodo.25579596';
    assert.equal(isZenodoDoi(valid), true);
    assert.equal(isZenodoDoi('10.1000/other.123'), false);
    assert.equal(isZenodoDoi('10.5281/zenodo.abc'), false);
    assert.equal(tryZenodoDoi(` ${valid} `), valid);
    assert.equal(tryZenodoDoi('invalid'), null);
    assert.equal(asZenodoDoi(valid), valid);
    assert.throws(() => asZenodoDoi('10.5281/zenodo.'), /ZenodoDoi/);
});

test('IndexNowKey requires 32-char lowercase hex', () => {
    const valid = 'f074d9151054ea483c715d2881ad4b07';
    assert.equal(isIndexNowKey(valid), true);
    assert.equal(isIndexNowKey(valid.toUpperCase()), false);
    assert.equal(isIndexNowKey('short'), false);
    assert.equal(tryIndexNowKey(` ${valid} `), valid);
    assert.equal(tryIndexNowKey('F074D9151054EA483C715D2881AD4B07'), null);
    assert.equal(asIndexNowKey(valid), valid);
    assert.throws(() => asIndexNowKey('not-hex'), /IndexNowKey/);
});

test('HttpsUrl accepts valid https URLs and rejects http or malformed strings', () => {
    const valid = 'https://blog.sumingkai.de5.net/sitemap.xml';
    assert.equal(isHttpsUrl(valid), true);
    assert.equal(isHttpsUrl('http://blog.sumingkai.de5.net/'), false);
    assert.equal(isHttpsUrl('not a url'), false);
    assert.equal(isHttpsUrl(` ${valid}`), false);
    assert.equal(tryHttpsUrl(`  ${valid}  `), valid);
    assert.equal(tryHttpsUrl('ftp://example.com/file'), null);
    assert.equal(asHttpsUrl(valid), valid);
    assert.throws(() => asHttpsUrl('http://example.com'), /HttpsUrl/);
});
