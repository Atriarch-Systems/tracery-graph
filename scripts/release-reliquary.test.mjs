// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { PACKAGES, loadPackages, releaseReliquary } from './release-reliquary.mjs';

const project = 'Atriarch-Systems/tracery-graph';
const origin = 'https://reliquary.example';
const registry = 'https://registry.npmjs.org';
const releases = '/service/rest/atriarch/v1/distribution/releases';
const hosted = '/repository/npm-hosted';
const hash = 'b'.repeat(64);
const now = 1_800_000_000_000;
const json = (data, status = 200, headers) => Response.json(data, { status, headers });
const tgz = pkg => `${pkg.name.split('/')[1]}-${pkg.version}.tgz`;
const location = pkg => `/${pkg.name}/-/${tgz(pkg)}`;

// Small real gzip/tar files, no package manager or archive extraction needed.
function entry(name, text) {
  const data = Buffer.from(text);
  const header = Buffer.alloc(512);
  header.write(name);
  header.write(data.length.toString(8).padStart(11, '0'), 124);
  header.fill(32, 148, 156);
  header.write('0', 156);
  header.write('ustar', 257);
  header.write(header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, '0') + '\0 ', 148);
  return Buffer.concat([header, data, Buffer.alloc((512 - data.length % 512) % 512)]);
}

function fixture(t, { version, extra, duplicate = false } = {}) {
  const directory = mkdtempSync(path.join(tmpdir(), 'tracery-release-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const packages = PACKAGES.map((name, i) => {
    const pkg = { name, version: (i === 4 && version) || (i === 1 ? '0.3.3' : '0.1.3') };
    const manifest = {
      ...pkg, publishConfig: { access: 'public' }, repository: { url: `https://github.com/${project}.git` },
      dependencies: i ? { [PACKAGES[0]]: '^0.1.3' } : {},
      scripts: { prepack: 'exit 1' }, ...(i === 4 && extra),
    };
    const file = entry('package/package.json', JSON.stringify(manifest));
    const bytes = gzipSync(Buffer.concat([
      entry('package/NOTICE', 'Apache-2.0'), file, ...(duplicate ? [file] : []), Buffer.alloc(1024),
    ]));
    const filename = `atriarch-systems-${tgz(pkg)}`;
    writeFileSync(path.join(directory, filename), bytes);
    return {
      ...pkg, filename, files: ['NOTICE', 'package.json'],
      sha256: createHash('sha256').update(bytes).digest('hex'),
      integrity: `sha512-${createHash('sha512').update(bytes).digest('base64')}`,
    };
  });
  writeFileSync(path.join(directory, 'packages.json'), JSON.stringify(packages));
  return { directory, packages, bytes: pkg => readFileSync(path.join(directory, pkg.filename)) };
}

// A closed in-memory transport. Every request, including npm and OIDC, goes here.
function service(t, options) {
  const { directory, packages, bytes } = fixture(t, options);
  const transport = options?.transport ?? 'github';
  const token = 'atr_ci_' + randomUUID();
  const github = randomUUID();
  const env = {
    RELIQUARY_BASE_URL: origin, RELIQUARY_NPM_TAG: 'latest', RELIQUARY_PLAN_HASH: hash,
    GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: transport === 'npm' ? 'self-hosted' : 'github-hosted',
    GITHUB_SERVER_URL: 'https://github.com',
    GITHUB_REPOSITORY: project, GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main',
    GITHUB_WORKFLOW_REF: `${project}/.github/workflows/release.yaml@refs/heads/main`,
    RELIQUARY_CI_AUDIENCE: 'test-audience', ACTIONS_ID_TOKEN_REQUEST_TOKEN: github,
    ACTIONS_ID_TOKEN_REQUEST_URL: 'https://vstoken.actions.githubusercontent.com/test?api-version=2.0',
    NODE_AUTH_TOKEN: randomUUID(), HTTPS_PROXY: 'https://proxy.example', NPM_CONFIG_REGISTRY: 'https://other.example',
  };
  const plan = {
    mode: 'automatic', rule_id: 'tracery', repository: 'npm-hosted', transport, destination: registry,
    eligible: true, packages: packages.map(({ name, version, sha256, integrity }) =>
      ({ name, version, sha256, integrity, path: location({ name, version }), reason: null })),
  };
  const lease = {
    status: 'running', plan: structuredClone(plan), lease_id: 'c'.repeat(64), lease_until: now + 600_000,
    results: packages.map(({ name, version }) => ({ name, version, status: 'pending', provenance_required: true })),
  };
  const delivery = { id: hash, rule_id: plan.rule_id, transport, status: 'succeeded', plan: structuredClone(plan) };
  const queued = { ...structuredClone(delivery), status: 'queued' };
  const progress = [];
  const requests = [];
  const commands = [];
  const delays = [];
  const staged = new Map();
  const published = new Map();
  const add = (pkg, integrity = pkg.integrity, proof = true) => {
    const attestations = { url: registry + '/-/npm/v1/attestations/example', provenance: { predicateType: 'https://slsa.dev/provenance/v1' } };
    const dist = { integrity, ...(proof && { attestations }) };
    published.set(pkg.name, { name: pkg.name, 'dist-tags': { latest: pkg.version },
      versions: { [pkg.version]: { name: pkg.name, version: pkg.version, dist } } });
  };
  const io = { env, now: () => now, sleep: async ms => { delays.push(ms); } };
  io.fetcher = async (address, init) => {
    const url = new URL(address);
    const pathname = decodeURIComponent(url.pathname);
    const { method, headers, body } = init;
    const data = body && JSON.parse(body);
    requests.push({ origin: url.origin, pathname, method, data, key: headers['Idempotency-Key'] });
    assert.equal(init.redirect, 'error');
    if (method !== 'GET') assert.ok(headers['Idempotency-Key']);
    if (url.origin === registry) {
      assert.equal(headers.Authorization, undefined);
      assert.equal(method, 'GET');
      const pkg = packages.find(p => pathname === '/' + p.name || pathname === `/${p.name}/${p.version}`);
      assert.ok(pkg);
      const doc = published.get(pkg.name);
      if (!doc) return json({}, 404);
      return json(pathname.endsWith('/' + pkg.version) ? doc.versions[pkg.version] : doc);
    }
    if (url.origin === 'https://vstoken.actions.githubusercontent.com') {
      assert.equal(headers.Authorization, 'Bearer ' + github);
      assert.equal(url.searchParams.get('audience'), env.RELIQUARY_CI_AUDIENCE);
      return json({ value: 'mock-jwt' });
    }
    assert.equal(url.origin, new URL(env.RELIQUARY_BASE_URL).origin);
    assert.ok(headers['X-Agent-Session'] && headers['X-Agent-Run']);
    if (pathname.endsWith('/ci-token')) {
      assert.equal(headers.Authorization, undefined);
      assert.deepEqual(data, { token: 'mock-jwt' });
      return json({ password: token }, 201);
    }
    assert.equal(headers.Authorization, 'Bearer ' + token);
    if (pathname === releases) {
      assert.deepEqual(data.packages, packages.map(({ name, version, sha256, integrity }) => ({ name, version, sha256, integrity })));
      if (!data.dry_run) assert.equal(data.plan_hash, hash);
      return json({ plan, plan_hash: hash, delivery: data.dry_run ? null : queued });
    }
    if (pathname === `${releases}/${hash}`) {
      assert.equal(method, 'GET');
      assert.equal(data, undefined);
      return json({ delivery: { ...delivery, ...progress.shift() } });
    }
    if (pathname === `${releases}/${hash}/authorize`) {
      assert.deepEqual(data, {});
      return json(lease);
    }
    if (pathname === `${releases}/${hash}/verify`) {
      assert.deepEqual(data, { lease_id: lease.lease_id });
      return json({ delivery });
    }
    const pkg = packages.find(item => pathname === hosted + location(item) || pathname === `${hosted}/${item.name}`);
    assert.ok(pkg);
    if (method === 'PUT') {
      const attachment = data._attachments[tgz(pkg)];
      assert.deepEqual(Buffer.from(attachment.data, 'base64'), bytes(pkg));
      assert.equal(attachment.length, bytes(pkg).length);
      assert.equal(data.versions[pkg.version].dist.integrity, pkg.integrity);
      staged.set(pkg.name, data);
      return json({ ok: true });
    }
    if (pathname.endsWith('.tgz')) return new Response(bytes(pkg));
    return staged.has(pkg.name) ? json(staged.get(pkg.name)) : json({}, 404);
  };
  io.run = (command, args, opts) => {
    assert.equal(command, 'npm');
    const pkg = packages.find(p => p.filename === path.basename(args[1]));
    assert.deepEqual(readFileSync(args[1]), bytes(pkg));
    assert.equal(opts.shell, false);
    assert.equal(opts.stdio, 'ignore');
    assert.equal(opts.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN, github);
    for (const key of ['NODE_AUTH_TOKEN', 'NPM_CONFIG_REGISTRY', 'HTTPS_PROXY', 'RELIQUARY_TOKEN']) {
      assert.equal(opts.env[key], undefined);
    }
    for (const flag of ['publish', '--provenance', '--access', 'public', '--ignore-scripts', '--registry', registry + '/', '--tag', 'latest']) {
      assert.ok(args.includes(flag));
    }
    commands.push(args[1]);
    add(pkg);
    return { status: 0 };
  };
  return {
    packages, plan, lease, delivery, queued, progress, io, env, requests, commands, staged, published, add, delays,
    asAgent: () => { env.RELIQUARY_TOKEN = token; },
    invoke: operation => releaseReliquary(operation, directory, io),
    publicReads: () => requests.filter(req => req.origin === registry),
    submitted: () => requests.filter(req => req.pathname === releases && !req.data.dry_run),
  };
}

test('checks both digests, exact filenames, package set, order and packed identity before authentication', t => {
  const { packages, directory } = fixture(t);
  assert.deepEqual(loadPackages(directory).map(p => p.version), ['0.1.3', '0.3.3', '0.1.3', '0.1.3', '0.1.3']);
  const replace = data => writeFileSync(path.join(directory, 'packages.json'), JSON.stringify(data));
  for (const field of ['sha256', 'integrity', 'filename']) {
    replace([{ ...packages[0], [field]: '../other.tgz' }, ...packages.slice(1)]);
    assert.throws(() => loadPackages(directory), /digest mismatch|filename/);
  }
  replace(packages.toReversed());
  assert.throws(() => loadPackages(directory), /package set/);
  replace(packages.slice(1));
  assert.throws(() => loadPackages(directory), /package set/);
  assert.throws(() => loadPackages(fixture(t, { duplicate: true }).directory), /repeated/);
  assert.throws(() => loadPackages(fixture(t, { extra: { name: 'other' } }).directory), /identity/);
});

test('stages once in order, serves all exact tarballs on repeated runs, never stages source or publishes publicly', async t => {
  const f = service(t);
  f.asAgent();
  assert.equal((await f.invoke('stage')).uploaded.length, 5);
  assert.equal((await f.invoke('stage')).uploaded.length, 0);
  assert.deepEqual(Array.from(f.staged.keys()), PACKAGES);
  const puts = f.requests.filter(req => req.method === 'PUT');
  assert.equal(puts.length, 5);
  assert.equal(new Set(puts.map(req => req.key)).size, 5);
  assert.equal(f.requests.filter(req => req.pathname.endsWith('.tgz')).length, 10);
  const { data } = puts.at(-1);
  assert.deepEqual(data['dist-tags'], { latest: '0.1.3' });
  assert.equal(data.access, 'public');
  assert.deepEqual(data.versions['0.1.3'].dependencies, { [PACKAGES[0]]: '^0.1.3' });
  assert.deepEqual(Object.keys(data._attachments), ['tracery-hub-0.1.3.tgz']);
  assert.ok(f.requests.every(req => req.origin === origin));
  assert.deepEqual(f.commands, []);
});

test('explicit beta and preview only ever contact Reliquary when using an agent token', async t => {
  const f = service(t, { version: '0.1.4-beta.2' });
  f.asAgent();
  await assert.rejects(f.invoke('stage'), /Not a public/);
  delete f.env.RELIQUARY_NPM_TAG;
  await assert.rejects(f.invoke('stage'), /RELIQUARY_NPM_TAG/);
  assert.equal(f.requests.length, 0);
  f.env.RELIQUARY_NPM_TAG = 'beta';
  await f.invoke('stage');
  assert.deepEqual(f.staged.get(PACKAGES.at(-1))['dist-tags'], { beta: '0.1.4-beta.2' });
  f.plan.mode = 'preview';
  f.plan.eligible = false;
  f.plan.packages.at(-1).reason = 'prerelease';
  const result = await f.invoke('preview');
  assert.deepEqual(result.blocked, [{ package: PACKAGES.at(-1) + '@0.1.4-beta.2', reason: 'prerelease' }]);
  assert.equal(result.eligible, false);
  assert.equal(result.plan_hash, hash);
  assert.equal(f.requests.at(-1).data.dry_run, true);
  assert.ok(f.requests.every(req => req.origin === origin));
  await assert.rejects(f.invoke('publish'), /reviewed stable/);
  assert.deepEqual(f.commands, []);
});

test('loopback previews support both transports with explicit test credentials, never live operations or OIDC', async t => {
  const f = service(t);
  f.env.RELIQUARY_BASE_URL = 'http://127.0.0.1:8080';
  await assert.rejects(f.invoke('preview'), /HTTPS/);
  f.env.RELIQUARY_ALLOW_LOOPBACK_HTTP = 'true';
  await assert.rejects(f.invoke('preview'), /HTTPS/);
  f.asAgent();
  for (const transport of ['github', 'npm']) {
    f.plan.transport = transport;
    const preview = await f.invoke('preview');
    assert.equal(preview.plan_hash, hash);
    assert.equal(preview.transport, transport);
  }
  assert.ok(f.requests.every(req => req.origin === f.env.RELIQUARY_BASE_URL && req.data.dry_run));
  await assert.rejects(f.invoke('publish'), /HTTPS/);
  await assert.rejects(f.invoke('deliver'), /HTTPS/);
  f.env.RELIQUARY_BASE_URL = 'http://registry.example';
  await assert.rejects(f.invoke('preview'), /HTTPS/);
  f.env.RELIQUARY_BASE_URL = 'https://user@registry.example';
  await assert.rejects(f.invoke('preview'), /HTTPS/);
  f.env.RELIQUARY_BASE_URL = registry;
  await assert.rejects(f.invoke('preview'), /HTTPS/);
});

test('deliver submits one reviewed release and gates success on authenticated reads of the same worker delivery', async t => {
  const f = service(t, { transport: 'npm' });
  f.progress.push({ status: 'queued' }, { status: 'running' });
  const result = await f.invoke('deliver');
  assert.deepEqual(result, { status: 'succeeded', plan_hash: hash, transport: 'npm' });
  assert.deepEqual(f.delays, [5000, 5000]);
  assert.deepEqual(f.requests.map(req => req.pathname), [
    '/test', '/service/rest/atriarch/v1/ci-token', releases, releases,
    ...Array(3).fill(`${releases}/${hash}`),
  ]);
  assert.equal(f.submitted().length, 1);
  assert.notEqual(f.requests[2].key, f.requests[3].key);
  assert.equal(f.publicReads().length, 0);
  assert.deepEqual(f.commands, []);
});

test('worker delivery refuses the wrong runner, identity, plan hash, mode or transport before submission', async t => {
  for (const mutate of [
    f => { f.env.RUNNER_ENVIRONMENT = 'github-hosted'; },
    f => { f.env.GITHUB_REPOSITORY = 'other/tracery'; },
    f => { f.env.GITHUB_WORKFLOW_REF = 'other'; },
    f => { f.env.GITHUB_EVENT_NAME = 'pull_request'; },
    f => { f.asAgent(); }, f => { delete f.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN; },
    f => { f.env.RELIQUARY_NPM_TAG = 'beta'; },
    f => { f.env.RELIQUARY_PLAN_HASH = 'c'.repeat(64); },
    f => { f.plan.mode = 'manual'; }, f => { f.plan.mode = 'preview'; },
    f => { f.plan.eligible = false; }, f => { f.plan.transport = 'github'; },
    f => { f.plan.packages.reverse(); }, f => { f.plan.packages[0].version = '1.2.3'; },
  ]) {
    const f = service(t, { transport: 'npm' });
    mutate(f);
    await assert.rejects(f.invoke('deliver'));
    assert.equal(f.submitted().length, 0);
    assert.equal(f.publicReads().length, 0);
    assert.equal(f.commands.length, 0);
  }
});

test('worker apply and every status response must match the exact plan even if marked succeeded', async t => {
  for (const mutate of [
    f => { f.queued.plan.transport = 'github'; }, f => { f.queued.rule_id = 'different'; },
    f => { f.delivery.id = 'e'.repeat(64); }, f => { f.delivery.rule_id = 'other'; },
    f => { f.delivery.transport = 'github'; }, f => { f.delivery.plan.transport = 'github'; },
    f => { f.delivery.plan.mode = 'manual'; }, f => { f.delivery.plan.eligible = false; },
    f => { f.delivery.plan.repository = 'other'; }, f => { f.delivery.plan.packages.reverse(); },
    f => { f.delivery.plan.packages[3].sha256 = '0'.repeat(64); },
    f => { f.delivery.plan.packages[4].integrity = 'different'; },
    f => { f.delivery.plan.packages[0].version = '2.0.0'; },
    f => { f.progress.push({ status: 'running', plan: null }); },
  ]) {
    const f = service(t, { transport: 'npm' });
    mutate(f);
    await assert.rejects(f.invoke('deliver'), /Delivery does not match|distribution plan|Plan does not match/);
    assert.equal(f.submitted().length, 1);
    assert.equal(f.publicReads().length, 0);
    assert.equal(f.commands.length, 0);
  }
});

test('worker retry, terminal failures and timeout stop the workflow with safe recovery instructions', async t => {
  for (const status of ['retry', 'failed', 'blocked', 'unknown']) {
    const f = service(t, { transport: 'npm' });
    f.progress.push({ status, code: 'arbitrary upstream message' });
    await assert.rejects(f.invoke('deliver'), {
      message: 'Worker delivery incomplete. Inspect Distribution before resuming the same reviewed release',
    });
    assert.equal(f.delays.length, 0);
    assert.equal(f.submitted().length, 1);
    assert.equal(f.publicReads().length, 0);
    assert.equal(f.commands.length, 0);
  }
  const f = service(t, { transport: 'npm' });
  f.progress.push({ status: 'running' });
  let time = now;
  f.io.now = () => time;
  f.io.sleep = async () => { time += 600_000; };
  await assert.rejects(f.invoke('deliver'), /timed out.*resuming the same reviewed release/);
  assert.equal(f.requests.filter(req => req.pathname === `${releases}/${hash}`).length, 1);
  assert.equal(f.commands.length, 0);
});

test('a rejected CI role never falls back to a direct npm publish', async t => {
  const f = service(t, { transport: 'npm' });
  const fetcher = f.io.fetcher;
  f.io.fetcher = (url, init) => url.endsWith(releases) && JSON.parse(init.body).dry_run === false
    ? json({ code: 'auth.forbidden', detail: 'arbitrary upstream message', retryable: false }, 403)
    : fetcher(url, init);
  await assert.rejects(f.invoke('deliver'), { message: 'HTTP 403 auth.forbidden' });
  assert.equal(f.requests.length, 3);
  assert.equal(f.publicReads().length, 0);
  assert.equal(f.commands.length, 0);
});

test('preflights every package before the first write and publishes authorized tarballs in order, then verifies', async t => {
  const f = service(t);
  f.lease.results[1].status = 'existing';
  f.lease.results[1].provenance_required = false;
  f.add(f.packages[1], undefined, false); // Historical visualizer without provenance.
  const run = f.io.run;
  f.io.run = (...args) => {
    assert.equal(f.requests.filter(req => req.pathname.endsWith('.tgz')).length, 5);
    assert.ok(f.publicReads().length >= 5);
    return run(...args);
  };
  const result = await f.invoke('publish');
  assert.equal(result.status, 'succeeded');
  assert.equal(f.submitted().length, 1);
  assert.deepEqual(f.commands.map(file => path.basename(file)), f.packages.filter((_, i) => i !== 1).map(pkg => pkg.filename));
  assert.ok(f.commands.every(file => !existsSync(file)));
  assert.ok(f.requests.at(-1).pathname.endsWith('/verify'));
  const writes = f.requests.filter(req => req.method !== 'GET');
  assert.equal(new Set(writes.map(req => req.key)).size, writes.length);
});

test('manual approval uses the authorize endpoint only and completed deliveries do not publish again', async t => {
  const f = service(t);
  f.plan.mode = f.lease.plan.mode = 'manual';
  f.lease.status = 'succeeded';
  delete f.lease.lease_id;
  delete f.lease.lease_until;
  f.lease.results.forEach(item => { item.status = 'verified'; });
  assert.equal((await f.invoke('publish')).replay, true);
  assert.equal(f.submitted().length, 0);
  assert.ok(f.requests.at(-1).pathname.endsWith('/authorize'));
  assert.equal(f.publicReads().length, 0);
  assert.equal(f.commands.length, 0);
});

test('requires the protected workflow, matched artifacts and current lease before any public request', async t => {
  for (const mutate of [
    f => { f.env.GITHUB_REPOSITORY = 'other/repo'; }, f => { f.env.GITHUB_EVENT_NAME = 'pull_request'; },
    f => { f.env.RUNNER_ENVIRONMENT = 'self-hosted'; }, f => { f.env.ACTIONS_ID_TOKEN_REQUEST_URL = 'https://other.example/'; },
    f => { f.asAgent(); }, f => { f.env.RELIQUARY_PLAN_HASH = 'e'.repeat(64); },
    f => { f.plan.eligible = false; }, f => { f.plan.mode = 'preview'; },
    f => { f.plan.transport = 'npm'; }, f => { f.plan.destination = 'https://other.example'; },
    f => { f.lease.plan.packages[1].integrity = 'sha512-mismatch'; },
    f => { f.lease.plan.packages[2].sha256 = 'e'.repeat(64); },
    f => { f.lease.plan.packages[3].path = '//other.example/asset'; },
    f => { f.lease.results.reverse(); }, f => { f.lease.lease_until = now; },
    f => { f.lease.status = 'retry'; }, f => { f.lease.status = 'succeeded'; },
  ]) {
    const f = service(t);
    mutate(f);
    await assert.rejects(f.invoke('publish'));
    assert.equal(f.publicReads().length, 0);
    assert.equal(f.commands.length, 0);
  }
});

test('private or redirected package config never reaches publish', async t => {
  for (const extra of [{ private: true }, { publishConfig: { access: 'public', registry: 'https://other.example' } }]) {
    const f = service(t, { extra });
    await assert.rejects(f.invoke('publish'), /Not a public/);
    assert.equal(f.requests.length, 0);
  }
  for (const dependencies of [{ '@atriarch-systems/internal': '1.0.0' }, { other: 'file:../internal' }]) {
    const f = service(t, { extra: { dependencies } });
    await assert.rejects(f.invoke('publish'), /Non-public dependency/);
    assert.equal(f.requests.length, 0);
  }
});

test('existing hosted conflict at the end of the ordered set prevents all new uploads', async t => {
  const f = service(t);
  f.asAgent();
  const pkg = f.packages.at(-1);
  f.add(pkg, 'sha512-other');
  f.staged.set(pkg.name, f.published.get(pkg.name));
  await assert.rejects(f.invoke('stage'), /Conflicting immutable/);
  assert.ok(f.requests.every(req => req.method === 'GET'));
});

test('a new npm publish missing provenance stops before the next package or verification', async t => {
  const f = service(t);
  const run = f.io.run;
  f.io.run = (...args) => {
    const result = run(...args);
    f.add(f.packages[0], undefined, false);
    return result;
  };
  await assert.rejects(f.invoke('publish'), /Missing npm provenance/);
  assert.equal(f.commands.length, 1);
  assert.ok(!f.requests.some(req => req.pathname.endsWith('/verify')));
});

test('refuses redirected requests and changed readback before public preflight', async t => {
  for (const operation of ['stage', 'publish']) {
    const f = service(t);
    const fetcher = f.io.fetcher;
    f.io.fetcher = (url, options) => url.endsWith('.tgz') ? new Response('altered') : fetcher(url, options);
    await assert.rejects(f.invoke(operation), /digest mismatch/);
    assert.equal(f.publicReads().length, 0);
    assert.equal(f.commands.length, 0);
  }
  const f = service(t);
  f.asAgent();
  f.io.fetcher = async (_, options) => {
    assert.equal(options.redirect, 'error');
    return new Response('sensitive body', { status: 307, headers: { Location: 'https://other.example' } });
  };
  await assert.rejects(f.invoke('stage'), { message: 'HTTP 307 request.failed' });
});

test('retryable errors honor Retry-After and preserve the original Idempotency-Key', async t => {
  const f = service(t);
  f.asAgent();
  const keys = [];
  const fetcher = f.io.fetcher;
  f.io.fetcher = async (url, options) => {
    keys.push(options.headers['Idempotency-Key']);
    if (keys.length === 1) return json({ retryable: true, code: 'rate_limit.exceeded' }, 429, { 'Retry-After': '3' });
    return fetcher(url, options);
  };
  await f.invoke('preview');
  assert.equal(keys.length, 2);
  assert.equal(keys[0], keys[1]);
  assert.deepEqual(f.delays, [3000]);
});

test('a late conflict or a newer latest tag blocks all npm writes', async t => {
  const f = service(t);
  const pkg = f.packages.at(-1);
  f.add(pkg, 'sha512-mismatch');
  await assert.rejects(f.invoke('publish'), /Conflicting immutable/);
  f.published.set(pkg.name, { name: pkg.name, versions: {}, 'dist-tags': { latest: '0.1.10' } });
  await assert.rejects(f.invoke('publish'), /replace latest/);
  assert.equal(f.commands.length, 0);
});

test('keeps requiring provenance for newly appeared packages and interrupted releases', async t => {
  for (const status of ['pending', 'existing']) {
    const f = service(t);
    f.lease.results[0].status = status;
    f.lease.results[0].provenance_required = status === 'existing';
    f.add(f.packages[0], undefined, false);
    await assert.rejects(f.invoke('publish'), /Missing npm provenance/);
    assert.equal(f.commands.length, 0);
    assert.equal(f.delays.length, 11);
    assert.ok(!f.requests.some(req => req.pathname.endsWith('/verify')));
  }
});

test('resumes interrupted publication, reconciles ambiguous status and gates on independent verification', async t => {
  const f = service(t);
  const run = f.io.run;
  f.io.run = (...args) => f.commands.length === 1 ? { status: 1 } : run(...args);
  await assert.rejects(f.invoke('publish'), /npm publish failed/);
  assert.equal(f.commands.length, 1);
  f.lease.results[0] = { ...f.lease.results[0], status: 'existing', provenance_required: true };
  f.io.run = (...args) => { run(...args); return { status: 1 }; };
  f.delivery.status = 'retry';
  await assert.rejects(f.invoke('publish'), /has not verified/);
  assert.deepEqual(f.commands.map(file => path.basename(file)), f.packages.map(pkg => pkg.filename));
  assert.ok(f.requests.at(-1).pathname.endsWith('/verify'));
});
