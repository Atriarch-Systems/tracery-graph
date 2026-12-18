#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copy this file into Tracery's scripts/. Only the publish command can contact npm.
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';

export const PACKAGES = ['core', 'visualizer', 'client', 'react', 'hub']
  .map(name => `@atriarch-systems/tracery-${name}`);
const PROJECT = 'Atriarch-Systems/tracery-graph';
const REGISTRY = 'https://registry.npmjs.org';
const API = '/service/rest/atriarch/v1';
const RELEASES = `${API}/distribution/releases`;
const STABLE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const HASH = /^[0-9a-f]{64}$/;
const MIB = 1024 * 1024;

// Only locally constructed messages are safe to print. Parser, network and npm
// errors can contain bearer tokens, registry responses or package contents.
class ReleaseError extends Error {}
function check(value, message) {
  if (!value) throw new ReleaseError(message);
}
const digest = (algorithm, bytes, encoding = 'hex') => createHash(algorithm).update(bytes).digest(encoding);
const identity = ({ name, version, sha256, integrity }) => ({ name, version, sha256, integrity });
const label = pkg => `${pkg.name}@${pkg.version}`;
const filename = pkg => `${pkg.name.split('/')[1]}-${pkg.version}.tgz`;
const assetPath = pkg => `/${pkg.name}/-/${filename(pkg)}`;
const packagePath = pkg => `/${pkg.name.replace('/', '%2f')}`;

function readRegular(file, limit) {
  const info = lstatSync(file);
  check(info.isFile() && info.size > 0 && info.size <= limit, 'Expected a bounded regular release artifact');
  return readFileSync(file);
}

// Tracery npm packs contain short, regular files. Never unpack to the workspace,
// read package.json from the checkout, or execute code in the release artifact.
function packedManifest(bytes) {
  const tar = gunzipSync(bytes, { maxOutputLength: 64 * MIB });
  let manifest;
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every(byte => byte === 0)) break;
    const field = (start, length) => header.toString('utf8', start, start + length).split('\0')[0];
    const size = field(124, 12).trim();
    const checksum = header.reduce((sum, byte, i) => sum + (i >= 148 && i < 156 ? 32 : byte), 0);
    check(/^[0-7]+$/.test(size) && Number.parseInt(field(148, 8), 8) === checksum,
      'Invalid tar header');
    const name = field(0, 100);
    check([0, 48].includes(header[156]) && !field(345, 155) && name.startsWith('package/') &&
      !name.includes('\\') && !name.split('/').some(part => ['', '.', '..'].includes(part)),
    'Unsupported tar entry');
    offset += 512;
    const length = Number.parseInt(size, 8);
    check(offset + length <= tar.length, 'Truncated tarball');
    if (name === 'package/package.json') {
      check(!manifest && length <= MIB, 'Invalid or repeated package manifest');
      manifest = JSON.parse(tar.toString('utf8', offset, offset + length));
    }
    offset += Math.ceil(length / 512) * 512;
  }
  check(manifest && offset + 1024 <= tar.length && !tar.subarray(offset).some(Boolean),
    'Incomplete or ambiguous npm tarball');
  return manifest;
}

function verifyBytes(pkg, bytes) {
  check(digest('sha256', bytes) === pkg.sha256 &&
    `sha512-${digest('sha512', bytes, 'base64')}` === pkg.integrity,
  `Artifact digest mismatch for ${label(pkg)}`);
}

export function loadPackages(directory) {
  const packages = JSON.parse(readRegular(path.join(directory, 'packages.json'), MIB));
  check(Array.isArray(packages) && packages.length === PACKAGES.length &&
    packages.every((pkg, i) => pkg.name === PACKAGES[i]), 'Unexpected Tracery package set or order');
  return packages.map(pkg => {
    const version = pkg.version;
    check(typeof version === 'string' && version.length <= 128 && STABLE.test(version.split('-')[0]) &&
      version.split('-')[0].split('.').every(number => Number.isSafeInteger(Number(number))) &&
      (!version.includes('-') || version.slice(version.indexOf('-') + 1).split('.').every(
        part => /^[0-9a-z-]+$/i.test(part) && !/^0\d+$/.test(part))), 'Invalid package version');
    check(pkg.filename === `atriarch-systems-${filename(pkg)}`, 'Unexpected tarball filename');
    const bytes = readRegular(path.join(directory, pkg.filename), 16 * MIB);
    verifyBytes(pkg, bytes);
    const manifest = packedManifest(bytes);
    check(manifest.name === pkg.name && manifest.version === version,
      `Packed identity mismatch for ${label(pkg)}`);
    return { ...identity(pkg), filename: pkg.filename, bytes, manifest };
  });
}

function checkPublic(pkg) {
  const { private: internal, publishConfig, repository } = pkg.manifest;
  check(STABLE.test(pkg.version) && (internal === undefined || internal === false) &&
    publishConfig?.access === 'public' && Object.keys(publishConfig).length === 1 &&
    repository?.url === `https://github.com/${PROJECT}.git`, `Not a public Tracery release: ${label(pkg)}`);
  for (const section of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    for (const [name, spec] of Object.entries(pkg.manifest[section] ?? {})) {
      check((!name.startsWith('@atriarch-systems/') || PACKAGES.includes(name)) &&
        typeof spec === 'string' && !/[:/\\@]/.test(spec), `Non-public dependency in ${label(pkg)}`);
    }
  }
}

function config(env, operation) {
  check(env.RELIQUARY_BASE_URL, 'Set RELIQUARY_BASE_URL to the trusted Reliquary origin');
  const base = new URL(env.RELIQUARY_BASE_URL);
  const local = env.RELIQUARY_ALLOW_LOOPBACK_HTTP === 'true' && base.protocol === 'http:' &&
    ['127.0.0.1', '[::1]'].includes(base.hostname) && ['stage', 'preview'].includes(operation) && env.RELIQUARY_TOKEN;
  check((base.protocol === 'https:' || local) && !/(^|\.)npmjs\.(org|com)\.?$/.test(base.hostname) &&
    !base.username && !base.password &&
    !base.search && !base.hash && base.pathname === '/', 'Expected a trusted HTTPS Reliquary origin');
  const repository = env.RELIQUARY_REPOSITORY ?? 'npm-hosted';
  const rule_id = env.RELIQUARY_RULE_ID ?? 'tracery';
  check(rule_id.length <= 64 && [repository, rule_id].every(item => /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(item)),
    'Invalid repository or rule ID');
  const transport = { deliver: 'npm', publish: 'github' }[operation];
  return { origin: base.origin, repository, rule_id, transport };
}

async function readBody(response, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    check(size <= limit, 'Registry response exceeds the size limit');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

// Never follow a registry, tarball or identity redirect. Retry only a marked
// transient Reliquary error and preserve the exact key and request body.
async function request(io, url, { method = 'GET', headers = {}, body, missing, binaryLimit, retry } = {}) {
  if (body !== undefined) {
    headers = { ...headers, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() };
    body = JSON.stringify(body);
  }
  for (let attempt = 0; ; attempt++) {
    const response = await io.fetcher(url, {
      method, headers, body, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(30_000),
    });
    if (response.status === 404 && missing) {
      await response.body?.cancel();
      return null;
    }
    if (response.ok) {
      const bytes = await readBody(response, binaryLimit ?? 4 * MIB);
      if (binaryLimit) return bytes;
      return bytes.length ? JSON.parse(bytes) : {};
    }
    let problem;
    try { problem = JSON.parse(await readBody(response, 64 * 1024)); } catch { /* no response text */ }
    const after = response.headers.get('Retry-After');
    const delay = !after ? 0 : /^\d+$/.test(after) ? Number(after) * 1000 : Date.parse(after) - io.now();
    if (retry && problem?.retryable === true && attempt < 2 && delay <= 30_000) {
      await io.sleep(Math.max(1000 * 2 ** attempt, delay));
      continue;
    }
    const code = retry && /^[a-z][a-z_]{0,32}\.[a-z_]{1,64}$/.test(problem?.code) ? problem.code : 'request.failed';
    const id = retry && /^[0-9a-f-]{32,36}$/i.test(problem?.request_id) ? ` (${problem.request_id})` : '';
    throw new ReleaseError(`HTTP ${response.status} ${code}${id}`);
  }
}

async function connect(io) {
  const { env } = io;
  const headers = {
    'X-Agent-Session': 'tracery-release',
    'X-Agent-Run': env.GITHUB_RUN_ID ?? randomUUID(),
  };
  let token = env.RELIQUARY_TOKEN;
  if (io.transport) {
    const ref = env.GITHUB_REF;
    const runner = io.transport === 'npm' ? 'self-hosted' : 'github-hosted';
    check(!token && env.GITHUB_ACTIONS === 'true' && env.RUNNER_ENVIRONMENT === runner &&
      env.GITHUB_REPOSITORY === PROJECT && env.GITHUB_SERVER_URL === 'https://github.com' &&
      env.GITHUB_WORKFLOW_REF === `${PROJECT}/.github/workflows/release.yaml@${ref}` &&
      ((env.GITHUB_EVENT_NAME === 'workflow_dispatch' && ref === 'refs/heads/main') ||
        (env.GITHUB_EVENT_NAME === 'push' && ref === `refs/tags/v${io.packages.at(-1).version}`)),
    `Publishing requires the protected Tracery release workflow on a ${runner} runner and OIDC`);
  }
  if (!token) {
    check(env.RELIQUARY_CI_AUDIENCE && env.ACTIONS_ID_TOKEN_REQUEST_URL &&
      env.ACTIONS_ID_TOKEN_REQUEST_TOKEN, 'Missing Reliquary credentials or GitHub OIDC configuration');
    const issuer = new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL);
    check(issuer.protocol === 'https:' && issuer.hostname.endsWith('.actions.githubusercontent.com') &&
      !issuer.username && !issuer.password && !issuer.port && !issuer.hash, 'Invalid GitHub OIDC endpoint');
    issuer.searchParams.set('audience', env.RELIQUARY_CI_AUDIENCE);
    const jwt = await request(io, issuer.href, {
      headers: { Authorization: `Bearer ${env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}` },
    });
    check(typeof jwt.value === 'string' && jwt.value.length, 'Missing GitHub identity');
    const result = await request(io, `${io.origin}${API}/ci-token`, {
      headers, method: 'POST', body: { token: jwt.value },
    });
    check(typeof result.password === 'string' && result.password.startsWith('atr_ci_'),
      'Reliquary did not grant CI access');
    token = result.password;
  }
  return (route, options) => request(io, io.origin + route, {
    retry: true, ...options, headers: { ...headers, Authorization: `Bearer ${token}` },
  });
}

function publishDocument(pkg, tag) {
  const dist = { integrity: pkg.integrity, shasum: digest('sha1', pkg.bytes) };
  return {
    _id: pkg.name, name: pkg.name, 'dist-tags': { [tag]: pkg.version },
    access: tag === 'latest' ? 'public' : 'restricted',
    versions: { [pkg.version]: { ...pkg.manifest, dist } },
    _attachments: {
      [filename(pkg)]: { content_type: 'application/octet-stream',
        length: pkg.bytes.length, data: pkg.bytes.toString('base64') },
    },
  };
}

// Don't move latest backwards, even for independently versioned workspaces.
function newer(version, current) {
  if (typeof current !== 'string' || current.length > 128 || !STABLE.test(current)) return false;
  const next = version.split('.').map(BigInt);
  const prior = current.split('.').map(BigInt);
  const diff = next.findIndex((part, i) => part !== prior[i]);
  return diff >= 0 && next[diff] > prior[diff];
}

function existing(pkg, doc, tag = 'latest') {
  if (doc === null) return false;
  const object = value => value && typeof value === 'object' && !Array.isArray(value);
  check(doc.name === pkg.name && object(doc.versions) && object(doc['dist-tags']),
    `Invalid registry metadata for ${pkg.name}`);
  const version = doc.versions[pkg.version];
  if (Object.hasOwn(doc.versions, pkg.version)) {
    check(version?.name === pkg.name && version.version === pkg.version &&
      version.dist?.integrity === pkg.integrity, `Conflicting immutable version ${label(pkg)}`);
    return true;
  }
  const latest = doc['dist-tags'].latest;
  check(tag !== 'latest' || latest === undefined || newer(pkg.version, latest),
    `Refusing to replace latest for ${pkg.name}`);
  return false;
}

async function readBack(io, pkg) {
  const bytes = await io.local(io.repositoryPath + assetPath(pkg), { binaryLimit: pkg.bytes.length });
  verifyBytes(pkg, bytes);
  return bytes;
}

async function stage(io) {
  const tag = io.env.RELIQUARY_NPM_TAG;
  const pending = [];
  for (const pkg of io.packages) {
    const doc = await io.local(io.repositoryPath + packagePath(pkg), { missing: true });
    if (existing(pkg, doc, tag)) await readBack(io, pkg);
    else pending.push(pkg);
  }
  for (const pkg of pending) {
    await io.local(io.repositoryPath + packagePath(pkg), { method: 'PUT', body: publishDocument(pkg, tag) });
    await readBack(io, pkg);
  }
  return { tag, uploaded: pending.map(label), verified: io.packages.map(label) };
}

function validatePlan(io, plan, mode) {
  check(plan?.rule_id === io.rule_id && plan.repository === io.repository &&
    plan.destination === REGISTRY && ['github', 'npm'].includes(plan.transport) &&
    (!io.transport || plan.transport === io.transport) &&
    ['preview', 'manual', 'automatic'].includes(plan.mode) &&
    typeof plan.eligible === 'boolean' && (!mode || (plan.mode === mode && plan.eligible)) &&
    Array.isArray(plan.packages) && plan.packages.length === io.packages.length,
  'Unrecognized or ineligible distribution plan');
  io.packages.forEach((pkg, i) => {
    const item = plan.packages[i];
    check(item && Object.entries(identity(pkg)).every(([k, v]) => item[k] === v) &&
      item.path === assetPath(pkg) && (!plan.eligible || !item.reason),
    `Plan does not match tested package ${label(pkg)}`);
  });
}

function checkLease(io, lease) {
  const remaining = lease.lease_until - io.now() - 5000;
  check(remaining > 0, 'Distribution lease expired. Start a fresh attempt');
  return remaining;
}

function publishTarball(io, lease, pkg, bytes) {
  // Isolate npm from the checkout's .npmrc, registry tokens and proxy variables.
  // It receives only the GitHub job identity needed for Trusted Publishing.
  const cwd = mkdtempSync(path.join(tmpdir(), 'tracery-publish-'));
  try {
    const file = path.join(cwd, pkg.filename);
    writeFileSync(file, bytes, { mode: 0o600, flag: 'wx' });
    const env = { HOME: cwd, npm_config_userconfig: path.join(cwd, 'userconfig'),
      npm_config_globalconfig: path.join(cwd, 'globalconfig') };
    for (const key of [
      'PATH', 'CI', 'RUNNER_ENVIRONMENT', 'ACTIONS_ID_TOKEN_REQUEST_URL', 'ACTIONS_ID_TOKEN_REQUEST_TOKEN',
      'GITHUB_ACTIONS', 'GITHUB_SERVER_URL', 'GITHUB_REPOSITORY', 'GITHUB_REPOSITORY_ID',
      'GITHUB_REPOSITORY_OWNER_ID', 'GITHUB_WORKFLOW_REF', 'GITHUB_EVENT_NAME', 'GITHUB_REF',
      'GITHUB_SHA', 'GITHUB_RUN_ID', 'GITHUB_RUN_ATTEMPT',
    ]) if (io.env[key] !== undefined) env[key] = io.env[key];
    const result = io.run('npm', ['publish', file, '--registry', `${REGISTRY}/`, '--tag', 'latest',
      '--access', 'public', '--provenance', '--ignore-scripts', '--fetch-retries=0', '--logs-max=0'],
    { cwd, env, shell: false, stdio: 'ignore', timeout: Math.min(checkLease(io, lease), 120_000) });
    return result.status === 0;
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

async function requireAttestation(io, lease, pkg, success) {
  for (let attempt = 0; attempt < 12; attempt++) {
    checkLease(io, lease);
    const version = await request(io, `${REGISTRY}${packagePath(pkg)}/${pkg.version}`, { missing: true });
    if (version) {
      check(version.name === pkg.name && version.version === pkg.version &&
        version.dist?.integrity === pkg.integrity, `npm integrity conflict for ${label(pkg)}`);
      const proof = version.dist.attestations;
      if (typeof proof?.url === 'string' && proof.url.startsWith(`${REGISTRY}/-/npm/v1/attestations/`) &&
        ['https://slsa.dev/provenance/v1', 'https://slsa.dev/provenance/v0.2']
          .includes(proof.provenance?.predicateType)) return;
    } else {
      check(success, `npm publish failed for ${label(pkg)}. Reconcile before retrying`);
    }
    if (attempt < 11) await io.sleep(10_000);
  }
  throw new ReleaseError(`Missing npm provenance attestation for ${label(pkg)}`);
}

async function publish(io, hash, mode) {
  const route = `${RELEASES}/${hash}`;
  const lease = await io.local(`${route}/authorize`, { method: 'POST', body: {} });
  validatePlan(io, lease.plan, mode);
  const complete = lease.status === 'succeeded';
  const allowed = complete ? ['verified', 'existing'] : ['pending', 'existing'];
  check((complete || lease.status === 'running') && Array.isArray(lease.results) &&
    lease.results.length === io.packages.length &&
    io.packages.every((pkg, i) => {
      const item = lease.results[i];
      return item?.name === pkg.name && item.version === pkg.version && allowed.includes(item.status) &&
        typeof item.provenance_required === 'boolean';
    }), 'Invalid distribution preflight results');
  if (complete) return { status: 'succeeded', plan_hash: hash, replay: true };
  check(typeof lease.lease_id === 'string' && HASH.test(lease.lease_id) && Number.isSafeInteger(lease.lease_until),
    'No distribution lease was granted');
  checkLease(io, lease);

  // Refetch the approved bytes from Reliquary. Preflight every npm version
  // before the first write, then check again immediately before each publish.
  const entries = [];
  for (const [index, pkg] of io.packages.entries()) {
    entries.push({ pkg, bytes: await readBack(io, pkg), result: lease.results[index] });
  }
  const onNpm = async pkg => {
    checkLease(io, lease);
    return existing(pkg, await request(io, REGISTRY + packagePath(pkg), { missing: true }));
  };
  for (const entry of entries) {
    entry.exists = await onNpm(entry.pkg);
    check(entry.exists || entry.result.status === 'pending', 'npm version disappeared after authorization');
  }
  const published = [];
  for (const { pkg, bytes, result, exists } of entries) {
    let success = true;
    if (!exists && !await onNpm(pkg)) {
      success = publishTarball(io, lease, pkg, bytes);
      published.push(label(pkg));
    }
    if (result.status === 'pending' || result.provenance_required) {
      // Includes ambiguous CLI outcomes and packages published by a previous attempt.
      await requireAttestation(io, lease, pkg, success);
    }
  }
  checkLease(io, lease);
  const { delivery } = await io.local(`${route}/verify`, {
    method: 'POST', body: { lease_id: lease.lease_id },
  });
  check(delivery?.id === hash && delivery.status === 'succeeded',
    'Reliquary has not verified this release. Inspect Distribution before a fresh attempt');
  return { status: delivery.status, plan_hash: hash, published };
}

function validateWorkerDelivery(io, hash, delivery) {
  check(delivery?.id === hash && delivery.rule_id === io.rule_id && delivery.transport === 'npm',
    'Delivery does not match the reviewed rule and transport');
  validatePlan(io, delivery.plan, 'automatic');
  check(['queued', 'running', 'succeeded'].includes(delivery.status),
    'Worker delivery incomplete. Inspect Distribution before resuming the same reviewed release');
}

// The worker holds the only npm credential. A successful submission just queues
// work. Gate the rest of the workflow on the independently verified delivery.
async function awaitWorker(io, hash, submitted) {
  validateWorkerDelivery(io, hash, submitted);
  const deadline = io.now() + 10 * 60_000;
  for (let poll = 0; poll < 120 && io.now() < deadline; poll++) {
    const { delivery } = await io.local(`${RELEASES}/${hash}`);
    validateWorkerDelivery(io, hash, delivery);
    if (delivery.status === 'succeeded') return { status: 'succeeded', plan_hash: hash, transport: 'npm' };
    if (poll < 119) await io.sleep(5000);
  }
  throw new ReleaseError('Delivery check timed out. Inspect Distribution before resuming the same reviewed release');
}

export async function releaseReliquary(operation, directory, {
  env = process.env, fetcher = fetch, run = spawnSync, now = Date.now, sleep: delay = sleep,
} = {}) {
  check(['stage', 'preview', 'publish', 'deliver'].includes(operation),
    'Usage: node scripts/release-reliquary.mjs stage|preview|publish|deliver [artifacts/npm]');
  const io = { env, fetcher, run, now, sleep: delay, ...config(env, operation), packages: loadPackages(directory) };
  io.repositoryPath = `/repository/${io.repository}`;
  if (operation === 'stage') {
    check(['latest', 'beta'].includes(env.RELIQUARY_NPM_TAG), 'Set RELIQUARY_NPM_TAG to latest or beta');
    if (env.RELIQUARY_NPM_TAG === 'latest') io.packages.forEach(checkPublic);
  }
  if (io.transport) {
    check(HASH.test(env.RELIQUARY_PLAN_HASH) && (!env.RELIQUARY_NPM_TAG || env.RELIQUARY_NPM_TAG === 'latest'),
      'Publishing requires a reviewed stable release plan hash');
    io.packages.forEach(checkPublic);
  }
  io.local = await connect(io);
  if (operation === 'stage') return stage(io);

  const manifest = { rule_id: io.rule_id, packages: io.packages.map(identity) };
  const submit = input => io.local(RELEASES, { method: 'POST', body: { ...manifest, ...input } });
  const { plan, plan_hash } = await submit({ dry_run: true });
  check(typeof plan_hash === 'string' && HASH.test(plan_hash), 'Invalid plan hash');
  validatePlan(io, plan);
  if (operation === 'preview') {
    return {
      plan_hash, ...manifest, repository: plan.repository, destination: REGISTRY, mode: plan.mode, transport: plan.transport,
      eligible: plan.eligible, blocked: plan.packages.filter(p => p.reason).map(p => ({
        package: label(p), reason: /^[a-z_]{1,64}$/.test(p.reason) ? p.reason : 'blocked',
      })),
    };
  }
  check(plan_hash === env.RELIQUARY_PLAN_HASH && plan.eligible && plan.mode !== 'preview',
    'Release plan changed, private or preview only');
  check(operation !== 'deliver' || plan.mode === 'automatic', 'Worker delivery requires automatic mode');
  if (plan.mode === 'automatic') {
    const applied = await submit({ dry_run: false, plan_hash });
    validatePlan(io, applied.plan, plan.mode);
    check(applied.plan_hash === plan_hash && applied.delivery?.id === plan_hash, 'Mismatched delivery ID');
    if (operation === 'deliver') return awaitWorker(io, plan_hash, applied.delivery);
  }
  // Manual rules need an administrator to have approved this exact hash already.
  return publish(io, plan_hash, plan.mode);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    check(process.argv.length <= 4, 'Unexpected arguments');
    const operation = process.argv[2];
    const result = await releaseReliquary(operation, path.resolve(process.argv[3] ?? 'artifacts/npm'));
    console.log(JSON.stringify(result, null, 2));
    if (operation === 'preview' && process.env.GITHUB_OUTPUT) {
      appendFileSync(process.env.GITHUB_OUTPUT,
        `plan_hash=${result.plan_hash}\neligible=${result.eligible}\nmode=${result.mode}\ntransport=${result.transport}\n`);
    }
  } catch (error) {
    console.error(error instanceof ReleaseError ? error.message : 'Release failed. Check configuration, artifacts and connectivity.');
    process.exitCode = 1;
  }
}
