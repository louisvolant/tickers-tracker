// Offline test suite for scripts/cf-waf-scanner-block.mjs.
//
// No credentials, no network beyond 127.0.0.1: a fake Cloudflare v4 API
// (which rejects the infix `ends_with "…"` and the `matches` operator exactly
// like the real Free-plan endpoint) plus fake zone origins. The deploy flow
// itself is exercised through run() with injected fetch/dns/sleep/log.
//
// Run with: npm run test:waf

import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  run,
  buildExpression,
  buildRule,
  selfCheckExpression,
  clausesForPath,
  analyzeEntrypoint,
  maskBody,
  classifyProbeStatus,
  CONTAINS_TOKENS,
  ENDS_WITH_TOKENS,
  MUST_BLOCK_PATHS,
  PROBE_BAIT_PATHS,
  DEFAULT_MUST_KEEP_PATHS,
  FIELD,
  RULE_REF,
  RULE_DESCRIPTION,
} from './cf-waf-scanner-block.mjs';

const ZONE = '11112222333344445555666677778888';
const OTHER_ZONE = '99998888777766665555444433332222';
const TOKEN = 'test-token';
const EXPRESSION = buildExpression();

// ---------------------------------------------------------------------------
// Fake Cloudflare v4 API
// ---------------------------------------------------------------------------

// Mirrors the real Free-plan validation errors.
function expressionError(rule) {
  if (!rule || typeof rule.expression !== 'string') {
    return { code: 10021, message: 'missing expression' };
  }
  const e = rule.expression;
  if (/\bmatches\b/.test(e)) {
    return { code: 10021, message: 'not entitled: the use of operator Matches is not allowed' };
  }
  if (/\b(ends_with|starts_with)\s+"/.test(e)) {
    return { code: 10021, message: 'Filter parsing error: expected ComparisonOp' };
  }
  if (e.length >= 4096) {
    return { code: 10021, message: 'expression exceeds the 4096 character limit' };
  }
  return null;
}

/**
 * Fake Cloudflare v4 API. State shape:
 *   { [zoneId]: { name?, ruleset: null | { id, rules: [...] }, apiError? } }
 * GET /zones/{id} always answers 403/9109 like a WAF-only token would.
 */
function startFakeApi(state) {
  const calls = [];
  let ruleSeq = 0;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const body = raw ? JSON.parse(raw) : null;
      const url = new URL(req.url, 'http://127.0.0.1');
      const p = url.pathname;
      calls.push({ method: req.method, path: p, body });
      const json = (status, payload) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(payload));
      };
      if (!p.startsWith('/client/v4')) {
        return json(404, { success: false, errors: [{ code: 9999, message: 'unhandled' }] });
      }
      const route = p.slice('/client/v4'.length);

      if (route === '/user/tokens/verify') {
        if ((req.headers.authorization || '') === `Bearer ${TOKEN}`) {
          return json(200, { success: true, errors: [], result: { status: 'active' } });
        }
        return json(403, {
          success: false,
          errors: [{ code: 1000, message: 'Invalid API Token' }],
        });
      }

      let m = route.match(/^\/zones$/);
      if (m && req.method === 'GET') {
        const name = url.searchParams.get('name');
        const hits = Object.entries(state)
          .filter(([id, z]) => z.name && (!name || z.name === name))
          .map(([id, z]) => ({ id, name: z.name }));
        return json(200, { success: true, errors: [], result: hits });
      }

      // Zone > Zone > Read is not implied by WAF Edit: a WAF-only token
      // always gets 403/9109 here, even for a perfectly valid zone id.
      m = route.match(/^\/zones\/([0-9a-f]{32})$/);
      if (m) {
        return json(403, {
          success: false,
          errors: [{ code: 9109, message: 'not entitled to read this zone' }],
        });
      }

      m = route.match(
        /^\/zones\/([0-9a-f]{32})\/rulesets\/phases\/http_request_firewall_custom\/entrypoint$/
      );
      if (m) {
        const z = state[m[1]];
        if (!z) {
          return json(403, {
            success: false,
            errors: [{ code: 9109, message: 'not found or not entitled' }],
          });
        }
        if (z.apiError) return json(z.apiError.status, { success: false, errors: z.apiError.errors });
        if (!z.ruleset) {
          return json(404, {
            success: false,
            errors: [{ code: 7003, message: 'could not find the phase entrypoint ruleset' }],
          });
        }
        return json(200, { success: true, errors: [], result: z.ruleset });
      }

      m = route.match(/^\/zones\/([0-9a-f]{32})\/rulesets$/);
      if (m && req.method === 'POST') {
        const z = state[m[1]];
        const invalid = (body.rules ?? [body]).map(expressionError).find(Boolean);
        if (invalid) return json(400, { success: false, errors: [invalid] });
        const rules = (body.rules ?? [body]).map((r) => ({ id: `rule_${++ruleSeq}`, ...r }));
        z.ruleset = {
          id: `rs_${m[1].slice(0, 8)}`,
          name: body.name,
          kind: body.kind,
          phase: body.phase,
          rules,
        };
        return json(201, { success: true, errors: [], result: z.ruleset });
      }

      m = route.match(/^\/zones\/([0-9a-f]{32})\/rulesets\/([^/]+)\/rules$/);
      if (m && req.method === 'POST') {
        const z = state[m[1]];
        const invalid = expressionError(body);
        if (invalid) return json(400, { success: false, errors: [invalid] });
        const rule = { id: `rule_${++ruleSeq}`, ...body };
        z.ruleset.rules.push(rule);
        return json(201, { success: true, errors: [], result: rule });
      }

      m = route.match(/^\/zones\/([0-9a-f]{32})\/rulesets\/([^/]+)\/rules\/([^/]+)$/);
      if (m && req.method === 'PATCH') {
        const z = state[m[1]];
        const invalid = expressionError(body);
        if (invalid) return json(400, { success: false, errors: [invalid] });
        const rule = z.ruleset.rules.find((r) => r.id === m[3]);
        if (!rule) {
          return json(404, {
            success: false,
            errors: [{ code: 7004, message: 'could not find the rule' }],
          });
        }
        Object.assign(rule, body);
        return json(200, { success: true, errors: [], result: rule });
      }

      return json(404, { success: false, errors: [{ code: 9999, message: `unhandled ${route}` }] });
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        calls,
        state,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

// ---------------------------------------------------------------------------
// Fake zone origins
// ---------------------------------------------------------------------------

function startFakeOrigin(handler) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    requests.push(url.pathname);
    const r = handler(url.pathname);
    res.writeHead(r.status, { 'content-type': 'text/plain' });
    res.end(r.body ?? '');
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        requests,
        host: `127.0.0.1:${server.address().port}`,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

const plainNotFound = () => ({ status: 404, body: 'origin not found page' });
// Simulates the deployed WAF: clause-matching paths → 403, must-keep paths
// served like a real site (200), everything else a real 404.
const wafEnforced = (p) => {
  if (clausesForPath(p).length) return { status: 403, body: 'blocked by the waf' };
  if (DEFAULT_MUST_KEEP_PATHS.includes(p)) return { status: 200, body: `real page ${p}` };
  return plainNotFound();
};

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

function baseState() {
  return {
    [ZONE]: {
      name: 'fixture-zone.test',
      ruleset: { id: 'rs_fixture', name: 'fixture zone ruleset', kind: 'zone', rules: [] },
    },
  };
}

function makeRunner(api, { env = {}, argv = [], dns = null, snapshotDir } = {}) {
  const logs = [];
  const input = {
    apiBase: `http://127.0.0.1:${api.port}/client/v4`,
    httpProto: 'http',
    env: { CLOUDFLARE_API_TOKEN: TOKEN, CLOUDFLARE_ZONE_ID: ZONE, ...env },
    argv,
    log: (line) => logs.push(line),
    sleep: async () => {},
    dnsLookup: dns ?? (async () => [{ address: '127.0.0.1', family: 4 }]),
    snapshotDir: snapshotDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'cf-waf-test-')),
  };
  return { logs, input };
}

const writeCalls = (api) =>
  api.calls.filter((c) => ['POST', 'PATCH', 'PUT', 'DELETE'].includes(c.method));

function didNotCallZoneRead(api) {
  return !api.calls.some((c) => /^\/client\/v4\/zones\/[0-9a-f]{32}$/.test(c.path));
}

// ---------------------------------------------------------------------------
// Expression shape
// ---------------------------------------------------------------------------

test('expression shape: 74 clauses, 3977 chars, function-form ends_with, no http.host', () => {
  const expression = EXPRESSION;
  assert.equal(expression.length, 3977);
  assert.ok(expression.length < 4096);

  const clauses = expression.split(' or ');
  assert.equal(clauses.length, 74);
  assert.equal(
    clauses.filter((c) => c.startsWith(`${FIELD} contains `)).length,
    39
  );
  assert.equal(clauses.filter((c) => c.startsWith('ends_with(')).length, 35);

  for (const clause of clauses) {
    assert.match(
      clause,
      /^lower\(http\.request\.uri\.path\) contains "[^"]+"$|^ends_with\(lower\(http\.request\.uri\.path\), "[^"]+"\)$/,
      `clause does not fully parse: ${clause}`
    );
  }

  assert.equal(/\bmatches\b/.test(expression), false);
  assert.equal(/\b(ends_with|starts_with)\s+"/.test(expression), false);
  assert.equal(expression.includes('http.host'), false);

  assert.ok(selfCheckExpression(expression).ok);
});

test('expression self-check: clause counts, exact length and probe budget', () => {
  assert.equal(CONTAINS_TOKENS.length, 39);
  assert.equal(ENDS_WITH_TOKENS.length, 35);
  assert.equal(MUST_BLOCK_PATHS.length + PROBE_BAIT_PATHS.length, 97);
  // 74 clauses = 39 contains + 35 ends_with( is asserted by the shape test.
});

test('expression self-check refuses a non-conforming assembly', () => {
  // An extra clause breaks counts, length and round-trip.
  const tampered = `${EXPRESSION} or lower(http.request.uri.path) contains "/extra"`;
  const c1 = selfCheckExpression(tampered);
  assert.equal(c1.ok, false);
  assert.ok(c1.errors.some((e) => e.includes('clause count')));

  // The `matches` operator is not allowed on the Free plan.
  const c2 = selfCheckExpression('lower(http.request.uri.path) matches ".*"');
  assert.ok(c2.errors.some((e) => e.includes('matches')));

  // Infix ends_with is rejected by the real API; the self-check must too.
  const c3 = selfCheckExpression('lower(http.request.uri.path) ends_with ".php"');
  assert.ok(c3.errors.some((e) => e.includes('function form')));

  // Leftover characters make the clause unparseable.
  const c4 = selfCheckExpression('garbage');
  assert.ok(c4.errors.some((e) => e.includes('unparseable')));
});

test('every must-block path trips a clause; no must-keep path does', () => {
  for (const p of MUST_BLOCK_PATHS) {
    assert.ok(
      clausesForPath(p).length > 0,
      `${p} must be blocked by at least one clause`
    );
  }
  for (const p of DEFAULT_MUST_KEEP_PATHS) {
    assert.equal(clausesForPath(p).length, 0, `${p} must stay reachable`);
  }
  // The spec's own example: `.log` must not catch /blog.
  assert.equal(clausesForPath('/blog').length, 0);
});

test('the rule object carries a neutral identity', () => {
  const rule = buildRule(EXPRESSION);
  assert.equal(rule.ref, 'probe_paths_block');
  assert.equal(rule.description, 'Block scanner probe paths at the edge');
  assert.equal(rule.action, 'block');
  assert.equal(rule.enabled, true);
  assert.equal(rule.expression.length, 3977);
});

// ---------------------------------------------------------------------------
// Soft-404 masking
// ---------------------------------------------------------------------------

test('masking neutralizes the probed path, hex blobs and digits', () => {
  const a = maskBody('page for /info.php ts 1699999999', '/info.php');
  const b = maskBody('page for /users.sql ts 1700000001', '/users.sql');
  assert.equal(a, b);

  assert.equal(maskBody('error 0xdeadbeef', null), maskBody('error 0xfeedface', null));
});

test('classification: 404 ok, 401/403 protected, 200 soft-404 vs conflict', () => {
  assert.equal(classifyProbeStatus({ status: 404, maskedBody: '', maskedNotFoundBody: '' }), 'ok');
  assert.equal(classifyProbeStatus({ status: 403, maskedBody: '', maskedNotFoundBody: '' }), 'protected');
  assert.equal(
    classifyProbeStatus({ status: 200, maskedBody: 'same', maskedNotFoundBody: 'same' }),
    'soft-404'
  );
  assert.equal(
    classifyProbeStatus({ status: 200, maskedBody: 'same', maskedNotFoundBody: 'other' }),
    'conflict'
  );
  assert.equal(classifyProbeStatus({ status: 302, maskedBody: '', maskedNotFoundBody: '' }), 'redirect');
  assert.equal(classifyProbeStatus({ status: 0, maskedBody: '', maskedNotFoundBody: '' }), 'unreachable');
});

// ---------------------------------------------------------------------------
// Entrypoint analysis (pure)
// ---------------------------------------------------------------------------

function entry(status, payload) {
  return { ok: Boolean(payload?.success), status, payload };
}

test('entrypoint analysis: noop / patch / add / create / limit / wrong zone', () => {
  const identical = entry(200, {
    success: true,
    result: { id: 'rs1', rules: [buildRule(EXPRESSION)] },
  });
  assert.equal(analyzeEntrypoint(identical, EXPRESSION).kind, 'noop');

  const stale = entry(200, {
    success: true,
    result: {
      id: 'rs1',
      rules: [{ id: 'rule_9', ...buildRule(EXPRESSION), expression: 'stale' }],
    },
  });
  const patchPlan = analyzeEntrypoint(stale, EXPRESSION);
  assert.equal(patchPlan.kind, 'patch-rule');
  assert.equal(patchPlan.ruleId, 'rule_9');

  const absent = entry(200, { success: true, result: { id: 'rs1', rules: [] } });
  assert.equal(analyzeEntrypoint(absent, EXPRESSION).kind, 'add-rule');

  // 9109 has priority over 404: only the WAF endpoint's 9109 means wrong zone.
  assert.equal(
    analyzeEntrypoint(
      entry(404, { success: false, errors: [{ code: 9109, message: 'nope' }] }),
      EXPRESSION
    ).kind,
    'wrong-zone'
  );
  assert.equal(
    analyzeEntrypoint(
      entry(404, { success: false, errors: [{ code: 7003, message: 'missing' }] }),
      EXPRESSION
    ).kind,
    'create-ruleset'
  );

  const full = entry(200, {
    success: true,
    result: {
      id: 'rs1',
      rules: [1, 2, 3, 4, 5].map((i) => ({
        id: `n${i}`,
        ref: `other_${i}`,
        description: `other ${i}`,
        expression: 'ip.src eq 1.1.1.1',
        action: 'skip',
        enabled: false,
      })),
    },
  });
  assert.equal(analyzeEntrypoint(full, EXPRESSION).kind, 'refused-limit');
});

// ---------------------------------------------------------------------------
// Deploy flow through the fake API
// ---------------------------------------------------------------------------

test('dry-run performs zero write calls and reports skipped=1 without a hostname', async () => {
  const api = await startFakeApi(baseState());
  try {
    const { logs, input } = makeRunner(api, { argv: [] });
    const code = await run(input);
    assert.equal(code, 0);
    assert.equal(writeCalls(api).length, 0);
    assert.ok(logs.some((l) => l.includes('skipped=1')));
    assert.ok(logs.some((l) => l.includes('would POST')));
  } finally {
    await api.close();
  }
});

test('apply creates exactly one rule and reports skipped=1 (no hostname)', async () => {
  const api = await startFakeApi(baseState());
  try {
    const { logs, input } = makeRunner(api, { argv: ['--apply'] });
    const code = await run(input);
    assert.equal(code, 0);

    const writes = writeCalls(api);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].method, 'POST');
    assert.ok(writes[0].path.endsWith(`/rulesets/rs_fixture/rules`));
    assert.equal(writes[0].body.ref, RULE_REF);
    assert.equal(writes[0].body.expression.length, 3977);
    assert.equal(api.state[ZONE].ruleset.rules.length, 1);
    assert.ok(logs.some((l) => l.includes('skipped=1')));
  } finally {
    await api.close();
  }
});

test('re-run against the deployed rule is a no-op with zero write calls', async () => {
  const api = await startFakeApi(baseState());
  try {
    const first = makeRunner(api, { argv: ['--apply'] });
    assert.equal(await run(first.input), 0);
    const writesAfterFirst = writeCalls(api).length;

    const second = makeRunner(api, { argv: ['--apply'], snapshotDir: first.input.snapshotDir });
    const code = await run(second.input);
    assert.equal(code, 0);
    assert.equal(writeCalls(api).length, writesAfterFirst);
    assert.ok(second.logs.some((l) => l.includes('no-op')));
  } finally {
    await api.close();
  }
});

test('a stale rule is PATCHed in place; neighbour rules are untouched', async () => {
  const state = baseState();
  const neighbours = [
    { id: 'n1', ref: 'other_a', description: 'other a', expression: 'ip.src eq 1.1.1.1', action: 'skip', enabled: false },
    { id: 'rule_stale', ...buildRule('lower(http.request.uri.path) contains "/.env"') },
    { id: 'n2', ref: 'other_b', description: 'other b', expression: 'ip.src eq 2.2.2.2', action: 'skip', enabled: true },
  ];
  state[ZONE].ruleset.rules = neighbours;
  const neighboursBefore = JSON.parse(JSON.stringify([neighbours[0], neighbours[2]]));
  const api = await startFakeApi(state);

  try {
    const { logs, input } = makeRunner(api, { argv: ['--apply'] });
    const code = await run(input);
    assert.equal(code, 0);

    const writes = writeCalls(api);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].method, 'PATCH');
    assert.ok(writes[0].path.endsWith(`/rulesets/rs_fixture/rules/rule_stale`));

    const patched = api.state[ZONE].ruleset.rules.find((r) => r.id === 'rule_stale');
    assert.equal(patched.expression, EXPRESSION);
    assert.deepEqual(
      api.state[ZONE].ruleset.rules.filter((r) => r.id !== 'rule_stale'),
      neighboursBefore
    );
    assert.ok(logs.some((l) => l.includes('updated the block rule in place')));
  } finally {
    await api.close();
  }
});

test('the fake API rejects the infix ends_with and the matches operator like the real one', async () => {
  const api = await startFakeApi(baseState());
  try {
    const infix = { ...buildRule(EXPRESSION), expression: 'lower(http.request.uri.path) ends_with ".php"' };
    const res1 = await fetch(`http://127.0.0.1:${api.port}/client/v4/zones/${ZONE}/rulesets/rs_fixture/rules`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify(infix),
    });
    const payload1 = await res1.json();
    assert.equal(res1.status, 400);
    assert.ok(payload1.errors[0].message.includes('expected ComparisonOp'));

    const matcher = { ...buildRule(EXPRESSION), expression: 'http.request.uri.path matches ".*"' };
    const res2 = await fetch(`http://127.0.0.1:${api.port}/client/v4/zones/${ZONE}/rulesets/rs_fixture/rules`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify(matcher),
    });
    const payload2 = await res2.json();
    assert.equal(res2.status, 400);
    assert.ok(payload2.errors[0].message.includes('operator Matches is not allowed'));
  } finally {
    await api.close();
  }
});

test('a missing entrypoint ruleset (404, no 9109) is created with the block rule', async () => {
  const state = baseState();
  state[ZONE].ruleset = null;
  const api = await startFakeApi(state);
  try {
    const { logs, input } = makeRunner(api, { argv: ['--apply'] });
    const code = await run(input);
    assert.equal(code, 0);

    const writes = writeCalls(api);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].method, 'POST');
    assert.ok(writes[0].path.endsWith(`/zones/${ZONE}/rulesets`));
    assert.equal(writes[0].body.kind, 'zone');
    assert.equal(writes[0].body.phase, 'http_request_firewall_custom');
    assert.equal(writes[0].body.rules.length, 1);
    assert.equal(writes[0].body.rules[0].ref, RULE_REF);
    assert.ok(logs.some((l) => l.includes('created the entrypoint ruleset')));
  } finally {
    await api.close();
  }
});

test('at the 5-custom-rule limit the script refuses instead of overwriting one', async () => {
  const state = baseState();
  state[ZONE].ruleset.rules = [1, 2, 3, 4, 5].map((i) => ({
    id: `n${i}`,
    ref: `other_${i}`,
    description: `other ${i}`,
    expression: 'ip.src eq 1.1.1.1',
    action: 'skip',
    enabled: false,
  }));
  const api = await startFakeApi(state);
  try {
    const { logs, input } = makeRunner(api, { argv: ['--apply'] });
    const code = await run(input);
    assert.equal(code, 2);
    assert.equal(writeCalls(api).length, 0);
    assert.equal(api.state[ZONE].ruleset.rules.length, 5);
    assert.ok(logs.some((l) => l.includes('refused') && l.includes('5 custom rules')));
  } finally {
    await api.close();
  }
});

test('9109 on zone-read does not block the deploy; the zone-read endpoint is never needed', async () => {
  const api = await startFakeApi(baseState());
  try {
    const { logs, input } = makeRunner(api, { argv: ['--apply'] });
    const code = await run(input);
    assert.equal(code, 0);
    assert.equal(api.state[ZONE].ruleset.rules.length, 1);
    // The fake 9109s GET /zones/{id}; the deploy never depends on it.
    assert.ok(didNotCallZoneRead(api));
    assert.ok(logs.some((l) => l.includes('token: active')));
  } finally {
    await api.close();
  }
});

test('a 9109 on the WAF entrypoint reports the wrong zone id or token scope', async () => {
  const api = await startFakeApi(baseState());
  try {
    const { logs, input } = makeRunner(api, {
      env: { CLOUDFLARE_ZONE_ID: 'ffffffffffffffffffffffffffffffff' },
      argv: ['--apply'],
    });
    const code = await run(input);
    assert.equal(code, 1);
    assert.equal(writeCalls(api).length, 0);
    assert.ok(logs.some((l) => l.includes("wrong zone id, or the token's Zone Resources exclude this zone")));
  } finally {
    await api.close();
  }
});

test('API errors are surfaced with status and error code/message', async () => {
  const state = baseState();
  state[ZONE].apiError = { status: 500, errors: [{ code: 5410, message: 'internal boom' }] };
  const api = await startFakeApi(state);
  try {
    const { logs, input } = makeRunner(api, { argv: ['--apply'] });
    const code = await run(input);
    assert.equal(code, 1);
    assert.equal(writeCalls(api).length, 0);
    assert.ok(logs.some((l) => l.includes('HTTP 500')));
    assert.ok(logs.some((l) => l.includes('[code 5410]')));
    assert.ok(logs.some((l) => l.includes('internal boom')));
  } finally {
    await api.close();
  }
});

test('an inactive token is refused before any zone call', async () => {
  const api = await startFakeApi(baseState());
  try {
    const { logs, input } = makeRunner(api, { env: { CLOUDFLARE_API_TOKEN: 'wrong-token' } });
    const code = await run(input);
    assert.equal(code, 1);
    assert.ok(logs.some((l) => l.includes('token verification failed')));
    assert.equal(api.calls.filter((c) => c.path.includes('/rulesets')).length, 0);
  } finally {
    await api.close();
  }
});

test('missing token or zone id is a config error', async () => {
  const api = await startFakeApi(baseState());
  try {
    const base = makeRunner(api);
    assert.equal(await run({ ...base.input, env: { CLOUDFLARE_ZONE_ID: ZONE } }), 1);
    assert.equal(await run({ ...base.input, env: { CLOUDFLARE_API_TOKEN: TOKEN } }), 1);
  } finally {
    await api.close();
  }
});

test('--zone <domain> resolves through the API and overrides CLOUDFLARE_ZONE_ID', async () => {
  const state = baseState();
  state[ZONE].name = 'fixture-zone.test';
  state[OTHER_ZONE] = { ruleset: null };
  const api = await startFakeApi(state);
  try {
    const { input } = makeRunner(api, {
      env: { CLOUDFLARE_ZONE_ID: OTHER_ZONE },
      argv: ['--zone', 'fixture-zone.test'],
    });
    const code = await run(input);
    assert.equal(code, 0);
    const planCall = api.calls.find((c) => c.path.endsWith('/entrypoint'));
    assert.ok(planCall.path.startsWith(`/client/v4/zones/${ZONE}/`));
  } finally {
    await api.close();
  }
});

// ---------------------------------------------------------------------------
// Opt-in HTTP checks
// ---------------------------------------------------------------------------

test('without a testing hostname the script makes zero requests to the origin', async () => {
  const api = await startFakeApi(baseState());
  const origin = await startFakeOrigin(plainNotFound);
  try {
    const { logs, input } = makeRunner(api, { argv: ['--apply'] });
    const code = await run(input);
    assert.equal(code, 0);
    assert.equal(origin.requests.length, 0);
    assert.ok(logs.some((l) => l.includes('skipped=1')));
  } finally {
    await api.close();
    await origin.close();
  }
});

test('with CLOUDFLARE_ZONE_DOMAIN_TESTING the probe runs against every hostname', async () => {
  const api = await startFakeApi(baseState());
  const originA = await startFakeOrigin(plainNotFound);
  const originB = await startFakeOrigin(plainNotFound);
  try {
    const { logs, input } = makeRunner(api, {
      env: { CLOUDFLARE_ZONE_DOMAIN_TESTING: `${originA.host},${originB.host}` },
      argv: [],
    });
    const code = await run(input);
    assert.equal(code, 0);
    // ~97 probes + one 404-reference request per hostname, zero writes.
    assert.ok(originA.requests.length >= 97);
    assert.ok(originB.requests.length >= 97);
    assert.equal(writeCalls(api).length, 0);
    assert.ok(logs.some((l) => l.includes(`probe ${originA.host}`)));
  } finally {
    await api.close();
    await originA.close();
    await originB.close();
  }
});

test('the legacy CLOUDFLARE_ZONE_DOMAIN (no _TESTING) is ignored', async () => {
  const api = await startFakeApi(baseState());
  const origin = await startFakeOrigin(plainNotFound);
  try {
    const { logs, input } = makeRunner(api, {
      // A hostname that would make any DNS- or probe-based check fail loudly.
      env: { CLOUDFLARE_ZONE_DOMAIN: 'legacy-trap.invalid' },
      argv: ['--apply'],
      dns: async () => {
        throw Object.assign(new Error('lookup failed'), { code: 'ENOTFOUND' });
      },
    });
    const code = await run(input);
    assert.equal(code, 0); // would be 2 (refused) if the legacy var were read
    assert.equal(origin.requests.length, 0);
    assert.equal(api.state[ZONE].ruleset.rules.length, 1);
    assert.ok(logs.some((l) => l.includes('skipped=1')));
  } finally {
    await api.close();
    await origin.close();
  }
});

test('an unresolvable testing hostname makes the script refuse (exit 2, zero writes)', async () => {
  const api = await startFakeApi(baseState());
  try {
    const { logs, input } = makeRunner(api, {
      env: { CLOUDFLARE_ZONE_DOMAIN_TESTING: 'ghost.invalid' },
      argv: ['--apply'],
      dns: async () => {
        throw Object.assign(new Error('lookup failed'), { code: 'ENOTFOUND' });
      },
    });
    const code = await run(input);
    assert.equal(code, 2);
    assert.equal(writeCalls(api).length, 0);
    assert.equal(api.state[ZONE].ruleset.rules.length, 0);
    assert.ok(logs.some((l) => l.includes('ghost.invalid') && l.includes('refused')));
  } finally {
    await api.close();
  }
});

test('a testing hostname where every probe fails proves nothing: refused', async () => {
  const api = await startFakeApi(baseState());
  try {
    // Resolvable in DNS but nothing listens on the port.
    const { logs, input } = makeRunner(api, {
      env: { CLOUDFLARE_ZONE_DOMAIN_TESTING: '127.0.0.1:1' },
      argv: ['--apply'],
    });
    const code = await run(input);
    assert.equal(code, 2);
    assert.equal(writeCalls(api).length, 0);
    assert.ok(logs.some((l) => l.includes('proved nothing')));
  } finally {
    await api.close();
  }
});

test('a PHP/WordPress front door is a hard stop, even with --force', async () => {
  const api = await startFakeApi(baseState());
  const origin = await startFakeOrigin((p) =>
    p === '/index.php'
      ? { status: 200, body: '<html>Welcome to WordPress. Proudly powered.</html>' }
      : plainNotFound()
  );
  try {
    for (const argv of [['--apply'], ['--apply', '--force']]) {
      const { logs, input } = makeRunner(api, { argv, env: { CLOUDFLARE_ZONE_DOMAIN_TESTING: origin.host } });
      const code = await run(input);
      assert.equal(code, 2, `argv=${argv.join(' ')}`);
      assert.equal(writeCalls(api).length, 0);
      assert.equal(api.state[ZONE].ruleset.rules.length, 0);
      assert.ok(logs.some((l) => l.includes('HARD STOP') && l.includes(origin.host)));
    }
  } finally {
    await api.close();
    await origin.close();
  }
});

test('a soft-404 (200 identical to the 404 page after masking) is not a conflict', async () => {
  const api = await startFakeApi(baseState());
  // The origin answers 200 to everything with the same app-shell body.
  const origin = await startFakeOrigin((p) => ({
    status: 200,
    body: `<html>app shell for ${p} build 12345</html>`,
  }));
  try {
    const { logs, input } = makeRunner(api, {
      env: { CLOUDFLARE_ZONE_DOMAIN_TESTING: origin.host },
      argv: [], // dry-run: probe is read-only
    });
    const code = await run(input);
    assert.equal(code, 0);
    assert.ok(logs.some((l) => l.includes('soft-404=97')));
    assert.ok(!logs.some((l) => l.includes('conflict:')));
    assert.equal(writeCalls(api).length, 0);
  } finally {
    await api.close();
    await origin.close();
  }
});

test('full apply with checks: deploy, snapshot, acceptance pass, then idempotent re-run', async () => {
  const api = await startFakeApi(baseState());
  const origin = await startFakeOrigin(wafEnforced);
  const snapshotDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-waf-test-'));
  try {
    const first = makeRunner(api, {
      env: { CLOUDFLARE_ZONE_DOMAIN_TESTING: origin.host },
      argv: ['--apply'],
      snapshotDir,
    });
    assert.equal(await run(first.input), 0);
    assert.equal(api.state[ZONE].ruleset.rules.length, 1);
    const snapshot = JSON.parse(fs.readFileSync(path.join(snapshotDir, `${ZONE}.json`), 'utf8'));
    assert.equal(snapshot.version, 1);
    assert.ok(snapshot.hostnames[origin.host].keep['/'] === 200);
    assert.ok(first.logs.some((l) => l.includes('acceptance: ok')));

    // Idempotent re-run with the same hostname: probe skipped with the reason.
    const second = makeRunner(api, {
      env: { CLOUDFLARE_ZONE_DOMAIN_TESTING: origin.host },
      argv: ['--apply'],
      snapshotDir,
    });
    assert.equal(await run(second.input), 0);
    assert.equal(writeCalls(api).length, 1); // still exactly one write in total
    assert.ok(second.logs.some((l) => l.includes('pre-flight probe: skipped')));
    assert.ok(second.logs.some((l) => l.includes('acceptance: ok')));
  } finally {
    await api.close();
    await origin.close();
  }
});

test('acceptance fails (exit 3) when the origin still answers 404 to must-block paths', async () => {
  const api = await startFakeApi(baseState());
  const origin = await startFakeOrigin(plainNotFound); // no WAF in front
  try {
    const { logs, input } = makeRunner(api, {
      env: { CLOUDFLARE_ZONE_DOMAIN_TESTING: origin.host },
      argv: ['--apply'],
    });
    const code = await run(input);
    assert.equal(code, 3);
    assert.ok(logs.some((l) => l.includes('acceptance:') && l.includes('expected 403')));
  } finally {
    await api.close();
    await origin.close();
  }
});

test('--verify checks without writing', async () => {
  const state = baseState();
  state[ZONE].ruleset.rules = [buildRule(EXPRESSION)];
  const api = await startFakeApi(state);
  const origin = await startFakeOrigin(wafEnforced);
  try {
    const { logs, input } = makeRunner(api, {
      env: { CLOUDFLARE_ZONE_DOMAIN_TESTING: origin.host },
      argv: ['--verify'],
    });
    const code = await run(input);
    assert.equal(code, 0);
    assert.equal(writeCalls(api).length, 0);
    assert.ok(logs.some((l) => l.includes('acceptance: ok')));
  } finally {
    await api.close();
    await origin.close();
  }
});

test('--verify fails (exit 3) when the rule is not deployed', async () => {
  const api = await startFakeApi(baseState());
  try {
    const { logs, input } = makeRunner(api, { argv: ['--verify'] });
    const code = await run(input);
    assert.equal(code, 3);
    assert.ok(logs.some((l) => l.includes('check failed')));
  } finally {
    await api.close();
  }
});

test('--apply and --verify are mutually exclusive', async () => {
  const api = await startFakeApi(baseState());
  try {
    const { logs, input } = makeRunner(api, { argv: ['--apply', '--verify'] });
    assert.equal(await run(input), 1);
    assert.ok(logs.some((l) => l.includes('mutually exclusive')));
  } finally {
    await api.close();
  }
});
