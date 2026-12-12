#!/usr/bin/env node
/**
 * Cloudflare WAF scanner-noise block — reusable, idempotent deploy script.
 *
 * Deploys ONE WAF custom rule per zone that blocks background internet
 * scanner probe paths at the edge (leaked-config files, dumped archives,
 * WordPress/PHP/Adminer doors, cloud credential files, actuator endpoints…).
 *
 * Usage:
 *   CLOUDFLARE_ZONE_ID=<zone id> CLOUDFLARE_API_TOKEN=<token> npm run waf:noise
 *   CLOUDFLARE_ZONE_ID=<zone id> CLOUDFLARE_API_TOKEN=<token> npm run waf:noise -- --apply
 *
 * Options:
 *   --zone <id|domain>     repeatable; overrides CLOUDFLARE_ZONE_ID
 *   --domain <hostname>    repeatable; opt-in HTTP checks against a hostname
 *   --keep <path>          repeatable; extra path that must stay reachable
 *   --apply                write (dry-run by default)
 *   --verify               acceptance checks without writing
 *   --force                deploy despite reported probe conflicts
 *
 * Environment:
 *   CLOUDFLARE_ZONE_ID              one or several zone ids (comma/space separated)
 *   CLOUDFLARE_API_TOKEN            token with Zone > WAF > Edit
 *   CLOUDFLARE_ZONE_DOMAIN_TESTING  optional comma-separated hostnames for the
 *                                   opt-in HTTP checks
 *
 * HTTP checks are strictly opt-in: without --domain / CLOUDFLARE_ZONE_DOMAIN_TESTING
 * the script issues ZERO requests against zone hostnames (deploy only, it
 * reports skipped=1). CLOUDFLARE_ZONE_DOMAIN (without _TESTING) is a legacy
 * trap and is deliberately never read.
 *
 * Design notes:
 *   - Free plan: the `matches` operator is not entitled, so the expression
 *     uses ONLY the `contains` operator and the ends_with() function form
 *     (an infix `ends_with "…"` is rejected with "expected ComparisonOp"),
 *     and stays under the 4,096 character limit.
 *   - GET /zones/{id} needs Zone > Zone > Read, which WAF Edit does not
 *     imply: a 403/9109 there says nothing about the zone id. This script
 *     never relies on that endpoint; only a 9109 on the WAF entrypoint itself
 *     is reported as "wrong zone id, or the token's Zone Resources exclude
 *     this zone".
 *   - Non-destructive upsert, matched by ref then description: identical
 *     rule -> no-op with zero write calls; different -> PATCH of that one
 *     rule; absent -> POST; missing entrypoint ruleset (404 without a 9109
 *     error code) -> ruleset creation. The whole ruleset is never PUT and
 *     other rules are never touched.
 *   - Free plan allows 5 custom rules per zone: at 5 existing rules the
 *     script stops and reports instead of overwriting one.
 *
 * Exit codes: 0 ok/no-op, 1 API or config error, 2 refused (conflict, rule
 * limit, unreachable testing host), 3 acceptance checks failed.
 */

import { parseArgs } from 'node:util';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { lookup as realDnsLookup } from 'node:dns/promises';

// ---------------------------------------------------------------------------
// Rule assembly
// ---------------------------------------------------------------------------

export const FIELD = 'lower(http.request.uri.path)';

export const CONTAINS_TOKENS = [
  '.env', '/.git', '/.aws', '/.svn', '/.hg', '/.docker', '/.ds_store', '/.npmrc',
  '/.netrc', '/.pgpass', '/.esmtprc', '/.htaccess', '/.htpasswd', '/.cpbackup',
  '/.bash_history', '/.idea', '/.vscode', '/secrets', '/phpinfo', '/phpmyadmin',
  '/adminer', '/actuator', '/id_rsa', '/id_dsa', '/id_ecdsa', '/administrator',
  '/server-status', '/cgi-bin', '/wp-admin', '/wp-content', '/wp-includes',
  '/wp-json', '/var/task', '/build_id', '/.my.cnf', '.tfstate', '/etc/passwd',
  'credentials', '/firebase-adminsdk',
];

export const ENDS_WITH_TOKENS = [
  '.php', '.phtml', '.sql', '.bak', '.rar', '.7z', '.zip', '.tar', '.gz', '.tgz',
  '.pem', '.key', '.log', '.old', '.orig', '.save', '.swp', '.ini', '.inc',
  '.conf', '/appsettings.json', '/aws-config.js', '/config.rb',
  '/config.properties', '/env.js', '/gatsby-config.js', '/package.json',
  '/package-lock.json', '/route.xml', '/web.config', '/amplify.yaml',
  '/amplify.yml', '.yml', '/settings.py', '/composer.json',
];

export const RULE_REF = 'probe_paths_block';
export const RULE_DESCRIPTION = 'Block scanner probe paths at the edge';
export const RULE_ACTION = 'block';

// Assembly invariants, re-verified before any API call.
export const EXPECTED_CONTAINS_CLAUSES = 39;
export const EXPECTED_ENDS_WITH_CLAUSES = 35;
export const EXPECTED_CLAUSES = 74;
export const EXPECTED_EXPRESSION_LENGTH = 3977;
export const MAX_EXPRESSION_LENGTH = 4096;
export const MAX_CUSTOM_RULES_PER_ZONE = 5;

/**
 * The WAF custom rule expression: one flat OR-chain (no parentheses) built
 * from the two clause templates over lower(http.request.uri.path).
 */
export function buildExpression() {
  const clauses = [
    ...CONTAINS_TOKENS.map((token) => `${FIELD} contains "${token}"`),
    ...ENDS_WITH_TOKENS.map((token) => `ends_with(${FIELD}, "${token}")`),
  ];
  return clauses.join(' or ');
}

/**
 * Every clause a given request path would trip, with the template spelled out
 * so conflict reports can tell the operator exactly what to trim.
 */
export function clausesForPath(rawPath) {
  const p = String(rawPath).toLowerCase();
  const hits = [];
  for (const token of CONTAINS_TOKENS) {
    if (p.includes(token)) hits.push({ kind: 'contains', token });
  }
  for (const token of ENDS_WITH_TOKENS) {
    if (p.endsWith(token)) hits.push({ kind: 'ends_with', token });
  }
  return hits;
}

export function describeClauses(clauses) {
  return clauses.map((c) => `${c.kind} "${c.token}"`).join(' + ');
}

function expectedClauses() {
  return [
    ...CONTAINS_TOKENS.map((token) => `${FIELD} contains "${token}"`),
    ...ENDS_WITH_TOKENS.map((token) => `ends_with(${FIELD}, "${token}")`),
  ];
}

// Paths that must all be blocked once the rule is live. Also used verbatim as
// the first block of the pre-flight probe.
export const MUST_BLOCK_PATHS = [
  '/.env', '/.ENV', '/.git/config', '/.envec2', '/application.env', '/info.php',
  '/wp-config.php.orig', '/db_backup.sql.gz', '/users.sql', '/backup.rar',
  '/BUILD_ID', '/secrets', '/actuator/env', '/var/task/amplify.yaml',
  '/.aws/credentials', '/appsettings.json', '/config.rb', '/localhost.key',
  '/error.log', '/.DS_Store', '/wp-login.php', '/wp-admin/', '/.htpasswd',
  '/.npmrc', '/.git-credentials', '/.netrc', '/composer.json',
  '/wp-config.php', '/package.json', '/terraform.tfstate', '/web.config',
  '/secrets.json', '/.my.cnf', '/settings.py', '/docker-compose.yml',
  '/etc/passwd', '/database.yml', '/.env.bak', '/.git/HEAD',
  '/gcp-credentials.json', '/firebase-adminsdk.json', '/_profiler/phpinfo',
];

// Paths that must stay reachable. No clause may match any of them (which is
// why every suffix token keeps its leading dot or slash: `.log` never
// catches `/blog`). Extend per zone with --keep.
export const DEFAULT_MUST_KEEP_PATHS = [
  '/', '/blog', '/manifest.json', '/sitemap.xml', '/robots.txt', '/favicon.ico',
];

// Classic bait completing the pre-flight probe to ~97 requests per hostname.
export const PROBE_BAIT_PATHS = [
  '/index.php', '/wp-json/', '/xmlrpc.php', '/readme.html', '/license.txt',
  '/wp-login', '/admin', '/administrator/index.php', '/phpinfo.php',
  '/info.phtml',
  '/.env.local', '/.env.production', '/.env.development', '/.env.example',
  '/.env.backup', '/.env.save', '/.env.old', '/.env.orig', '/.env.txt',
  '/.git/index', '/.git/config.txt', '/.git/logs/HEAD', '/.svn/entries',
  '/.hg/store',
  '/.docker/config.json', '/.DS_Store.bak', '/.npmrc.backup',
  '/.netrc.backup',
  '/.pgpass', '/.esmtprc', '/.bashrc', '/.profile', '/.sh_history',
  '/.mysql_history',
  '/.ssh/id_rsa', '/.ssh/id_dsa', '/.ssh/authorized_keys',
  '/.ssh/known_hosts',
  '/.aws/config', '/.azure/credentials.json', '/.ssh/environment',
  '/server-info', '/cgi-bin/printenv', '/cgi-bin/test-cgi', '/actuator/health',
  '/actuator/heapdump', '/api/.env', '/debug.log', '/access.log',
  '/error_log',
  '/backup.zip', '/dump.sql', '/database.sql', '/db.sql', '/composer.lock',
];

// A distinct 200 on these means a PHP/WordPress front door is live behind the
// zone: the block rule would take the site down, so nothing is written — not
// even with --force.
export const FRONT_DOOR_PATHS = ['/index.php', '/wp-json/'];

/**
 * Re-verify the assembled expression before any API call. Refuses to start
 * unless the rule matches the validated design exactly.
 */
export function selfCheckExpression(expression) {
  const errors = [];
  const clauses = expression.split(' or ');
  const containsRe = /^lower\(http\.request\.uri\.path\) contains "[^"]+"$/;
  const endsRe = /^ends_with\(lower\(http\.request\.uri\.path\), "[^"]+"\)$/;

  if (clauses.length !== EXPECTED_CLAUSES) {
    errors.push(`clause count is ${clauses.length}, expected ${EXPECTED_CLAUSES}`);
  }
  const containsClauses = clauses.filter((c) => containsRe.test(c));
  const endsClauses = clauses.filter((c) => endsRe.test(c));
  if (containsClauses.length !== EXPECTED_CONTAINS_CLAUSES) {
    errors.push(`contains clauses: ${containsClauses.length}, expected ${EXPECTED_CONTAINS_CLAUSES}`);
  }
  if (endsClauses.length !== EXPECTED_ENDS_WITH_CLAUSES) {
    errors.push(`ends_with clauses: ${endsClauses.length}, expected ${EXPECTED_ENDS_WITH_CLAUSES}`);
  }
  if (containsClauses.length + endsClauses.length !== clauses.length) {
    errors.push('unparseable clause(s): every clause must fully match one of the two templates (no leftover characters)');
  }

  const expected = expectedClauses();
  if (clauses.length !== expected.length || clauses.some((c, i) => c !== expected[i])) {
    errors.push('clauses do not round-trip the configured token lists');
  }

  if (expression.length !== EXPECTED_EXPRESSION_LENGTH) {
    errors.push(`expression length is ${expression.length}, expected ${EXPECTED_EXPRESSION_LENGTH}`);
  }
  if (expression.length >= MAX_EXPRESSION_LENGTH) {
    errors.push('expression reaches the 4096 character limit');
  }
  if (/\bmatches\b/.test(expression)) {
    errors.push('the `matches` operator is not allowed on the Free plan');
  }
  if (/\b(ends_with|starts_with)\s+"/.test(expression)) {
    errors.push('ends_with/starts_with must use the function form, not the infix operator');
  }
  if (expression.includes('http.host')) {
    errors.push('the rule must not reference http.host: a zone rule covers the apex and every proxied subdomain');
  }

  for (const p of MUST_BLOCK_PATHS) {
    if (clausesForPath(p).length === 0) {
      errors.push(`must-block path ${p} would not be blocked by any clause`);
    }
  }
  for (const p of DEFAULT_MUST_KEEP_PATHS) {
    const hits = clausesForPath(p);
    if (hits.length > 0) {
      errors.push(`must-keep path ${p} would be blocked by: ${describeClauses(hits)}`);
    }
  }

  return { ok: errors.length === 0, errors };
}

/** The canonical rule object (neutral identity, no project names). */
export function buildRule(expression) {
  return {
    ref: RULE_REF,
    description: RULE_DESCRIPTION,
    action: RULE_ACTION,
    enabled: true,
    expression,
  };
}

// ---------------------------------------------------------------------------
// Soft-404 masking and probe classification
// ---------------------------------------------------------------------------

/**
 * Mask everything that legitimately differs between two renderings of the
 * same "not found" answer: the probed path itself, hex blobs and digits
 * (timestamps, cache busters, build hashes).
 */
export function maskBody(body, probedPath) {
  let s = typeof body === 'string' ? body : '';
  if (probedPath) {
    s = s.split(probedPath).join('<path>');
    s = s.split(probedPath.toLowerCase()).join('<path>');
  }
  s = s.replace(/0x[0-9a-f]+/gi, '<hex>');
  s = s.replace(/[0-9a-f]{8,}/gi, '<hex>');
  s = s.replace(/\d+/g, '<num>');
  return s;
}

export function classifyProbeStatus({ status, maskedBody, maskedNotFoundBody }) {
  if (status === 404 || status === 410) return 'ok';
  if (status === 401 || status === 403) return 'protected';
  if (status === 200) {
    if (typeof maskedNotFoundBody === 'string' && maskedBody === maskedNotFoundBody) {
      return 'soft-404';
    }
    return 'conflict';
  }
  if (status >= 300 && status < 400) return 'redirect';
  if (status >= 500) return 'server-error';
  return 'unreachable'; // includes status 0 (network error)
}

// ---------------------------------------------------------------------------
// Cloudflare v4 API helpers
// ---------------------------------------------------------------------------

function formatErrors(status, errors) {
  const detail =
    Array.isArray(errors) && errors.length > 0
      ? errors.map((e) => `[code ${e.code}] ${e.message ?? ''}`).join('; ')
      : '(no error payload)';
  return `HTTP ${status}; ${detail}`;
}

function surfaceApiErrors(action, res) {
  if (res.networkError) return `${action}: network error: ${res.networkError}`;
  return `${action}: ${formatErrors(res.status, res.payload?.errors ?? [])}`;
}

function apiErrorsInclude(res, code) {
  return (res.payload?.errors ?? []).some((e) => e.code === code);
}

async function cfFetch(io, token, method, pathname, body) {
  const url = `${io.apiBase}${pathname}`;
  let res;
  try {
    res = await io.fetch(url, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
  } catch (err) {
    return { ok: false, status: 0, payload: null, networkError: String(err?.message ?? err) };
  }
  let payload = null;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }
  return { ok: Boolean(payload?.success), status: res.status, payload };
}

/**
 * Classify the entrypoint into an upsert plan. Only a 9109 on this WAF
 * endpoint itself means "wrong zone id, or the token's Zone Resources
 * exclude this zone" — a 9109 on GET /zones/{id} says nothing (that
 * endpoint needs Zone > Zone > Read, which WAF Edit does not imply).
 */
export function analyzeEntrypoint(entry, expression) {
  const status = entry.status;
  const errors = entry.payload?.errors ?? [];

  if (apiErrorsInclude(entry, 9109)) {
    return { kind: 'wrong-zone', status, errors };
  }
  if (status === 404 && !entry.ok) {
    // No entrypoint ruleset yet (404 without a 9109 error code).
    return { kind: 'create-ruleset' };
  }
  if (!entry.ok) {
    return { kind: 'api-error', status, errors };
  }

  const ruleset = entry.payload?.result;
  const rules = Array.isArray(ruleset?.rules) ? ruleset.rules : [];
  const ours =
    rules.find((r) => r.ref === RULE_REF) ??
    rules.find((r) => r.description === RULE_DESCRIPTION);

  if (ours) {
    const identical =
      ours.expression === expression &&
      ours.action === RULE_ACTION &&
      ours.enabled === true &&
      ours.ref === RULE_REF &&
      ours.description === RULE_DESCRIPTION;
    if (identical) {
      return { kind: 'noop', rulesetId: ruleset.id, ruleId: ours.id };
    }
    return { kind: 'patch-rule', rulesetId: ruleset.id, ruleId: ours.id };
  }

  if (rules.length >= MAX_CUSTOM_RULES_PER_ZONE) {
    return { kind: 'refused-limit', rulesetId: ruleset.id, count: rules.length };
  }
  return { kind: 'add-rule', rulesetId: ruleset.id, ruleCount: rules.length };
}

function planCode(plan) {
  if (plan.kind === 'refused-limit') return 2;
  if (plan.kind === 'wrong-zone' || plan.kind === 'api-error') return 1;
  return 0;
}

function describePlan(zone, plan) {
  const label = `zone ${zone.label}`;
  switch (plan.kind) {
    case 'noop':
      return `[${label}] identical rule already deployed (rule ${plan.ruleId}) — no-op, zero write calls`;
    case 'add-rule':
      return `[${label}] would POST /zones/${zone.id}/rulesets/${plan.rulesetId}/rules — add the block rule (${plan.ruleCount} existing rule(s))`;
    case 'patch-rule':
      return `[${label}] would PATCH /zones/${zone.id}/rulesets/${plan.rulesetId}/rules/${plan.ruleId} — deployed rule differs, updating in place (other rules untouched)`;
    case 'create-ruleset':
      return `[${label}] would POST /zones/${zone.id}/rulesets — entrypoint ruleset missing (404), creating it (kind zone, phase http_request_firewall_custom, 1 rule)`;
    case 'refused-limit':
      return `[${label}] refused: ${plan.count} custom rules already exist (Free plan limit is ${MAX_CUSTOM_RULES_PER_ZONE}) — not overwriting one`;
    case 'wrong-zone':
      return `[${label}] ${formatErrors(plan.status, plan.errors)} — wrong zone id, or the token's Zone Resources exclude this zone`;
    case 'api-error':
      return `[${label}] ${formatErrors(plan.status, plan.errors)}`;
    default:
      return `[${label}] unknown plan ${plan.kind}`;
  }
}

// ---------------------------------------------------------------------------
// Origin probing
// ---------------------------------------------------------------------------

const PROBE_CONCURRENCY = 8;

async function probeOnce(io, host, probePath) {
  const url = `${io.httpProto}://${host}${probePath}?cb=${randomUUID()}`;
  try {
    const res = await io.fetch(url, {
      method: 'GET',
      redirect: 'manual',
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
      headers: { 'user-agent': 'cf-waf-scanner-block/1.0 (deployment checks)' },
    });
    let body = '';
    try {
      body = (await res.text()).slice(0, 65_536);
    } catch {
      body = '';
    }
    return { status: res.status, body };
  } catch {
    return { status: 0, body: '' };
  }
}

/** Bounded-concurrency map that preserves order. */
async function pool(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(Math.max(limit, 1), items.length) }, async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      results[i] = await worker(items[i], i);
    }
  });
  await Promise.all(runners);
  return results;
}

/**
 * Opt-in pre-flight probe (~97 GETs per hostname, cache-busting query
 * string). Refuses (instead of "all clear") when a hostname does not
 * resolve or when every probe request fails.
 */
async function preflightProbe({ io, hostnames, force }) {
  const report = [];
  const conflicts = [];
  const frontDoors = [];
  let anyResponse = false;

  for (const host of hostnames) {
    // DNS first: a hostname that does not resolve proves nothing about the zone.
    try {
      await io.dnsLookup(stripPort(host), { all: true });
    } catch (err) {
      report.push(
        `refused: testing hostname ${host} does not resolve (${err?.code ?? err?.message ?? 'lookup failed'}) — the zone is NOT treated as all clear`
      );
      return { refusal: true, report };
    }

    // Reference "not found" answer of this origin (a random path matches no clause).
    const refPath = `/${randomUUID()}`;
    const ref = await probeOnce(io, host, refPath);
    if (ref.status > 0) anyResponse = true;
    const refMasked = maskBody(ref.body, refPath);

    const paths = [...MUST_BLOCK_PATHS, ...PROBE_BAIT_PATHS];
    const results = await pool(paths, PROBE_CONCURRENCY, (p) => probeOnce(io, host, p));

    let ok = 0;
    let soft404 = 0;
    let protectedCount = 0;
    let noted = 0;

    for (let i = 0; i < paths.length; i++) {
      if (results[i].status > 0) anyResponse = true;
      const verdict = classifyProbeStatus({
        status: results[i].status,
        maskedBody: maskBody(results[i].body, paths[i]),
        maskedNotFoundBody: refMasked,
      });
      if (verdict === 'ok') ok++;
      else if (verdict === 'soft-404') { ok++; soft404++; }
      else if (verdict === 'protected') protectedCount++;
      else if (verdict === 'conflict') {
        if (FRONT_DOOR_PATHS.includes(paths[i])) {
          frontDoors.push({ host, path: paths[i] });
        } else {
          conflicts.push({ host, path: paths[i], clauses: clausesForPath(paths[i]) });
        }
      } else noted++;
    }
    report.push(
      `probe ${host}: ${paths.length} GETs — ok=${ok} (soft-404=${soft404}), protected=${protectedCount}, noted=${noted}, conflicts=${conflicts.length}`
    );
  }

  if (frontDoors.length > 0) {
    for (const fd of frontDoors) {
      report.push(
        `HARD STOP: ${fd.host}${fd.path} answered HTTP 200 with its own content — a PHP/WordPress front door is live behind this zone and the block rule would take the site down. No writes performed (not overridable with --force).`
      );
    }
    return { refusal: true, report };
  }

  if (!anyResponse) {
    report.push('refused: every probe request failed — the check proved nothing, so the zone is NOT treated as all clear');
    return { refusal: true, report };
  }

  if (conflicts.length > 0) {
    for (const c of conflicts) {
      report.push(
        `conflict: ${c.host}${c.path} answered HTTP 200 with distinct content; clauses to trim if this file is legit: ${describeClauses(c.clauses)}`
      );
    }
    if (!force) {
      report.push('refused: resolve the conflicts above (or trim the listed clauses), or re-run with --force to deploy anyway');
      return { refusal: true, report };
    }
    report.push('warning: --force given, deploying despite the conflicts above');
  }

  return { refusal: false, report };
}

// ---------------------------------------------------------------------------
// Snapshots (.cf-waf/<zone_id>.json, gitignored) and acceptance
// ---------------------------------------------------------------------------

function snapshotFile(io, zoneId) {
  return path.join(io.snapshotDir, `${zoneId}.json`);
}

function writeSnapshot(io, zoneId, data) {
  try {
    fs.mkdirSync(io.snapshotDir, { recursive: true });
    fs.writeFileSync(snapshotFile(io, zoneId), `${JSON.stringify(data, null, 2)}\n`);
  } catch (err) {
    io.log(`warning: could not write the snapshot for zone ${zoneId}: ${err.message}`);
  }
}

function readSnapshot(io, zoneId) {
  try {
    return JSON.parse(fs.readFileSync(snapshotFile(io, zoneId), 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Acceptance checks: every must-block path answers 403, every must-keep path
 * is still served (compared against the pre-apply snapshot when present; a
 * status of 0 is never a pass).
 */
async function runAcceptance({ io, zoneChecks, hostnames, keepPaths }) {
  const failures = [];

  for (const { zone, deployed } of zoneChecks) {
    if (!deployed) continue;
    const snapshot = readSnapshot(io, zone.id);

    for (const host of hostnames) {
      const blockResults = await pool(MUST_BLOCK_PATHS, PROBE_CONCURRENCY, (p) =>
        probeOnce(io, host, p)
      );
      MUST_BLOCK_PATHS.forEach((p, i) => {
        if (blockResults[i].status !== 403) {
          failures.push(`acceptance: ${host}${p} → HTTP ${blockResults[i].status || 0}, expected 403`);
        }
      });

      const keepResults = await pool(keepPaths, PROBE_CONCURRENCY, (p) =>
        probeOnce(io, host, p)
      );
      keepPaths.forEach((p, i) => {
        const status = keepResults[i].status;
        const snapStatus = snapshot?.hostnames?.[host]?.keep?.[p];
        if (typeof snapStatus === 'number') {
          if (status !== snapStatus) {
            failures.push(
              `acceptance: ${host}${p} → HTTP ${status || 0}, expected the pre-apply status ${snapStatus} (must-keep paths must stay served; 0 is never a pass)`
            );
          }
        } else if (!(status >= 200 && status < 400)) {
          failures.push(
            `acceptance: ${host}${p} → HTTP ${status || 0}, expected a served status (2xx/3xx; 0 is never a pass)`
          );
        }
      });
    }
  }

  if (failures.length > 0) {
    for (const f of failures.slice(0, 40)) io.log(f);
    if (failures.length > 40) io.log(`… and ${failures.length - 40} more acceptance failures`);
    return 3;
  }
  io.log(
    `acceptance: ok (${hostnames.length} hostname(s): must-block paths → 403, must-keep paths served)`
  );
  return 0;
}

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------

function dedupe(items) {
  return [...new Set(items)];
}

function stripPort(host) {
  const m = /^(.*[^:]):\d+$/.exec(host);
  return m ? m[1] : host;
}

async function defaultDnsLookup(host, opts) {
  return realDnsLookup(host, opts);
}

function aggregate(codes) {
  return codes.reduce((a, b) => Math.max(a, b), 0);
}

/**
 * The whole flow, fully injectable for the offline test suite. Returns the
 * process exit code: 0 ok/no-op, 1 API or config error, 2 refused, 3
 * acceptance checks failed.
 */
export async function run(options = {}) {
  const io = {
    fetch: options.fetch ?? globalThis.fetch,
    dnsLookup: options.dnsLookup ?? defaultDnsLookup,
    sleep: options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    log: options.log ?? ((line) => console.log(line)),
    apiBase: (options.apiBase ?? 'https://api.cloudflare.com/client/v4').replace(/\/+$/, ''),
    httpProto: options.httpProto ?? 'https',
    snapshotDir: options.snapshotDir ?? path.join(process.cwd(), '.cf-waf'),
    env: options.env ?? process.env,
    argv: options.argv ?? process.argv.slice(2),
  };

  // 1. Build and self-check the expression before anything else.
  const expression = buildExpression();
  const check = selfCheckExpression(expression);
  if (!check.ok) {
    for (const e of check.errors) io.log(`self-check failed: ${e}`);
    io.log('refusing to start: the rule assembly does not match the validated design');
    return 1;
  }
  io.log(
    `expression: ${EXPECTED_CLAUSES} clauses (${EXPECTED_CONTAINS_CLAUSES} contains + ${EXPECTED_ENDS_WITH_CLAUSES} ends_with), ${expression.length} chars, under the ${MAX_EXPRESSION_LENGTH} limit`
  );

  // 2. Parse arguments and configuration.
  let args;
  try {
    args = parseArgs({
      args: io.argv,
      allowPositionals: false,
      options: {
        zone: { type: 'string', multiple: true },
        domain: { type: 'string', multiple: true },
        keep: { type: 'string', multiple: true },
        apply: { type: 'boolean' },
        verify: { type: 'boolean' },
        force: { type: 'boolean' },
      },
    });
  } catch (err) {
    io.log(`config error: ${err.message}`);
    return 1;
  }

  const token = io.env.CLOUDFLARE_API_TOKEN;
  if (!token) {
    io.log('config error: CLOUDFLARE_API_TOKEN is required');
    return 1;
  }

  const zoneInputs = dedupe(
    (
      args.values.zone && args.values.zone.length
        ? args.values.zone
        : String(io.env.CLOUDFLARE_ZONE_ID ?? '').split(/[\s,]+/)
    ).filter(Boolean)
  );
  if (zoneInputs.length === 0) {
    io.log('config error: provide CLOUDFLARE_ZONE_ID (one or several, comma/space separated) or --zone <id|domain>');
    return 1;
  }

  if (args.values.apply && args.values.verify) {
    io.log('config error: --apply and --verify are mutually exclusive');
    return 1;
  }
  const mode = args.values.apply ? 'apply' : args.values.verify ? 'verify' : 'dry-run';
  const force = Boolean(args.values.force);

  // Opt-in testing hostnames. CLOUDFLARE_ZONE_DOMAIN (without _TESTING) is a
  // legacy trap and is deliberately never read.
  const hostnames = dedupe(
    [
      ...(args.values.domain ?? []),
      ...String(io.env.CLOUDFLARE_ZONE_DOMAIN_TESTING ?? '').split(/[\s,]+/),
    ].filter(Boolean)
  );

  const keepPaths = dedupe([...DEFAULT_MUST_KEEP_PATHS, ...(args.values.keep ?? [])]);
  const keepConflicts = keepPaths.filter((p) => clausesForPath(p).length > 0);
  if (keepConflicts.length > 0) {
    for (const p of keepConflicts) {
      io.log(
        `config error: must-keep path ${p} is matched by the rule (clauses: ${describeClauses(clausesForPath(p))}) — remove the --keep entry or trim the clauses`
      );
    }
    return 1;
  }

  // 3. Validate the token before touching anything.
  const tokenCheck = await cfFetch(io, token, 'GET', '/user/tokens/verify');
  if (!tokenCheck.ok || tokenCheck.payload?.result?.status !== 'active') {
    io.log(surfaceApiErrors('token verification failed', tokenCheck));
    return 1;
  }
  io.log('token: active');

  // 4. Resolve zone targets (ids, or domains through the API).
  const zones = [];
  const configErrorCodes = [];
  for (const input of zoneInputs) {
    if (/^[0-9a-f]{32}$/i.test(input)) {
      zones.push({ id: input.toLowerCase(), label: input.toLowerCase() });
      continue;
    }
    const res = await cfFetch(io, token, 'GET', `/zones?name=${encodeURIComponent(input)}`);
    if (!res.ok) {
      io.log(`zone "${input}": ${surfaceApiErrors('could not list zones', res)}`);
      if (apiErrorsInclude(res, 9109)) {
        io.log(
          `zone "${input}": this token cannot list zones (Zone > Zone > Read is not implied by WAF Edit) — pass the zone id directly`
        );
      }
      configErrorCodes.push(1);
      continue;
    }
    const hit = res.payload?.result?.[0];
    if (!hit?.id) {
      io.log(`zone "${input}": no zone found for this domain`);
      configErrorCodes.push(1);
      continue;
    }
    zones.push({ id: String(hit.id).toLowerCase(), label: input });
  }
  if (zones.length === 0) {
    io.log('config error: no usable zone target');
    return aggregate([1, ...configErrorCodes]);
  }

  // 5. Analyze each zone's entrypoint.
  const zonePlans = [];
  let anyWritePlanned = false;
  for (const zone of zones) {
    const entry = await cfFetch(
      io,
      token,
      'GET',
      `/zones/${zone.id}/rulesets/phases/http_request_firewall_custom/entrypoint`
    );
    const plan = analyzeEntrypoint(entry, expression);
    zonePlans.push({ zone, plan });
    io.log(describePlan(zone, plan));
    if (plan.kind === 'add-rule' || plan.kind === 'patch-rule' || plan.kind === 'create-ruleset') {
      anyWritePlanned = true;
    }
  }

  // 6. Pre-flight probe (opt-in). A no-op re-run does not need a hostname:
  // the probe is skipped with the reason printed below.
  if (hostnames.length === 0) {
    // No HTTP requests against any zone hostname in this run.
  } else if (!anyWritePlanned && mode !== 'verify') {
    io.log('pre-flight probe: skipped — the identical rule is already deployed, nothing would change');
  } else {
    const probe = await preflightProbe({ io, hostnames, force });
    for (const line of probe.report) io.log(line);
    if (probe.refusal) return 2;
  }

  if (mode === 'dry-run') {
    io.log(`dry-run: no writes performed${hostnames.length === 0 ? '' : ' (probe above was read-only)'}`);
    if (hostnames.length === 0) {
      io.log('acceptance: skipped=1 (no testing hostname provided — set CLOUDFLARE_ZONE_DOMAIN_TESTING or pass --domain)');
    }
    return aggregate([...zonePlans.map((z) => planCode(z.plan)), ...configErrorCodes]);
  }

  if (mode === 'verify') {
    const verifyCodes = [];
    for (const { zone, plan } of zonePlans) {
      if (plan.kind === 'wrong-zone' || plan.kind === 'api-error') {
        verifyCodes.push(1);
        continue;
      }
      if (plan.kind === 'refused-limit') {
        verifyCodes.push(2);
        continue;
      }
      if (plan.kind !== 'noop') {
        io.log(`check failed: the rule is not identically deployed on zone ${zone.label} (plan: ${plan.kind})`);
        verifyCodes.push(3);
      }
    }
    if (hostnames.length === 0) {
      io.log('acceptance: skipped=1 (no testing hostname provided — set CLOUDFLARE_ZONE_DOMAIN_TESTING or pass --domain)');
      return aggregate([...verifyCodes, ...configErrorCodes]);
    }
    const accCode = await runAcceptance({
      io,
      zoneChecks: zonePlans.map(({ zone, plan }) => ({ zone, deployed: plan.kind === 'noop' })),
      hostnames,
      keepPaths,
    });
    return aggregate([...verifyCodes, accCode, ...configErrorCodes]);
  }

  // mode === 'apply'
  // 7. Pre-apply snapshot of the must-keep paths (per zone, per hostname),
  //    stored under .cf-waf/<zone_id>.json for the post-apply comparison.
  if (hostnames.length > 0 && anyWritePlanned) {
    for (const { zone, plan } of zonePlans) {
      if (plan.kind !== 'add-rule' && plan.kind !== 'patch-rule' && plan.kind !== 'create-ruleset') continue;
      const data = { version: 1, hostnames: {} };
      for (const host of hostnames) {
        const results = await pool(keepPaths, PROBE_CONCURRENCY, (p) => probeOnce(io, host, p));
        const keep = {};
        keepPaths.forEach((p, i) => {
          keep[p] = results[i].status;
        });
        data.hostnames[host] = { keep };
      }
      writeSnapshot(io, zone.id, data);
      io.log(`snapshot: stored pre-apply must-keep statuses for zone ${zone.label} (${hostnames.length} hostname(s))`);
    }
  } else if (hostnames.length > 0 && !anyWritePlanned) {
    io.log('snapshot: skipped — the identical rule is already deployed, nothing will change');
  }

  // 8. Execute the planned writes (never PUT, never touching other rules).
  const rule = buildRule(expression);
  const writeResults = [];
  for (const { zone, plan } of zonePlans) {
    if (plan.kind === 'noop') {
      io.log(`[zone ${zone.label}] no-op: identical rule already deployed, zero write calls`);
      writeResults.push({ zone, deployed: true, code: 0 });
      continue;
    }
    if (plan.kind === 'refused-limit' || plan.kind === 'wrong-zone' || plan.kind === 'api-error') {
      // Already reported during analysis; nothing to write.
      writeResults.push({ zone, deployed: false, code: planCode(plan) });
      continue;
    }

    let res;
    if (plan.kind === 'create-ruleset') {
      res = await cfFetch(io, token, 'POST', `/zones/${zone.id}/rulesets`, {
        name: `${zone.label} WAF`,
        kind: 'zone',
        phase: 'http_request_firewall_custom',
        rules: [rule],
      });
      if (!res.ok) {
        io.log(surfaceApiErrors(`[zone ${zone.label}] ruleset creation failed`, res));
        writeResults.push({ zone, deployed: false, code: 1 });
        continue;
      }
      io.log(`[zone ${zone.label}] created the entrypoint ruleset ${res.payload?.result?.id} with the block rule`);
    } else if (plan.kind === 'add-rule') {
      res = await cfFetch(
        io,
        token,
        'POST',
        `/zones/${zone.id}/rulesets/${plan.rulesetId}/rules`,
        rule
      );
      if (!res.ok) {
        io.log(surfaceApiErrors(`[zone ${zone.label}] rule creation failed`, res));
        writeResults.push({ zone, deployed: false, code: 1 });
        continue;
      }
      io.log(`[zone ${zone.label}] added the block rule (${res.payload?.result?.id})`);
    } else {
      res = await cfFetch(
        io,
        token,
        'PATCH',
        `/zones/${zone.id}/rulesets/${plan.rulesetId}/rules/${plan.ruleId}`,
        rule
      );
      if (!res.ok) {
        io.log(surfaceApiErrors(`[zone ${zone.label}] rule update failed`, res));
        writeResults.push({ zone, deployed: false, code: 1 });
        continue;
      }
      io.log(`[zone ${zone.label}] updated the block rule in place (${plan.ruleId})`);
    }
    writeResults.push({ zone, deployed: true, code: 0 });
  }

  // 9. Acceptance checks after a 5 s propagation wait.
  if (hostnames.length === 0) {
    io.log('acceptance: skipped=1 (no testing hostname provided)');
    return aggregate([...writeResults.map((w) => w.code), ...configErrorCodes]);
  }
  if (!writeResults.some((w) => w.deployed)) {
    io.log('acceptance: not run — no zone ended up with the rule deployed');
    return aggregate([...writeResults.map((w) => w.code), ...configErrorCodes]);
  }

  io.log('acceptance: waiting 5 s for edge propagation…');
  await io.sleep(5_000);
  const accCode = await runAcceptance({
    io,
    zoneChecks: writeResults.map(({ zone, deployed }) => ({ zone, deployed })),
    hostnames,
    keepPaths,
  });
  return aggregate([...writeResults.map((w) => w.code), accCode, ...configErrorCodes]);
}

// CLI entry point (skipped when imported by the test suite).
const invokedAsScript =
  typeof process !== 'undefined' &&
  process.argv &&
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedAsScript) {
  run().then((code) => {
    process.exitCode = code;
  });
}
