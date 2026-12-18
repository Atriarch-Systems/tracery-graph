import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { inputs, betaFiles, betaRun } from './release-beta.mjs';
import { releaseContext } from './release-context.mjs';
import { PACKAGES } from './release-reliquary.mjs';

const env = { GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main',
  GITHUB_RUN_ID: '357', RELEASE_OPERATION: 'validate', RELIQUARY_BETA: 'true' };

test('numbering refuses tags, other branches, public operations and invalid run numbers', () => {
  assert.equal(betaRun(env), '357');
  for (const update of [
    { GITHUB_EVENT_NAME: 'push' }, { GITHUB_REF: 'refs/tags/v0.1.2' }, { GITHUB_REF: 'refs/heads/test' },
    { RELEASE_OPERATION: 'publish' }, { RELIQUARY_BETA: 'false' }, { GITHUB_RUN_ID: '35.7' },
    { GITHUB_RUN_ID: '01' }, { GITHUB_RUN_ID: '' }, { GITHUB_RUN_ID: '1\nmore' },
  ]) assert.throws(() => betaRun({ ...env, ...update }));
});

const readFiles = () => Object.fromEntries(inputs.map(file =>
  [file, readFileSync(new URL('../' + file, import.meta.url), 'utf8')]));

test('numbering is repeatable, keeps already prepared betas and pins all workspace consumers', () => {
  const files = readFiles();
  const { edits, versions } = betaFiles(files, env);
  assert.deepEqual(Object.keys(versions), PACKAGES);
  const schema = JSON.parse(files['apps/hub/openapi.json']);
  schema.info.version = versions[PACKAGES.at(-1)];
  assert.deepEqual(JSON.parse(edits['apps/hub/openapi.json']), schema);
  for (const version of Object.values(versions)) {
    assert.match(version, /^0\.\d+\.\d+-beta\.\d+$/);
    assert.throws(() => releaseContext({ event: 'workflow_dispatch', ref: 'refs/heads/main',
      operation: 'publish', version, reliquaryBeta: true }, version));
  }
  const lock = JSON.parse(edits['package-lock.json']);
  for (const file of inputs.filter(file => file.endsWith('package.json'))) {
    const pkg = JSON.parse(edits[file]);
    const record = lock.packages[file.replace(/\/?package.json$/, '')];
    assert.equal(record.version, pkg.version);
    if (versions[pkg.name]) assert.equal(pkg.version, versions[pkg.name]);
    for (const [dep, range] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) {
      if (versions[dep]) assert.equal(range, versions[dep]);
    }
  }
  assert.deepEqual(betaFiles(edits, { ...env, GITHUB_RUN_ID: '358' }).edits, edits);
  const changed = JSON.parse(files['package-lock.json']);
  changed.packages['apps/hub'].dependencies[PACKAGES[0]] = 'unrelated';
  assert.throws(() => betaFiles({ ...files, 'package-lock.json': JSON.stringify(changed) }, env), /Lockfile/);
});

test('stable packages receive distinct beta numbers without modifying external dependencies', () => {
  const files = readFiles();
  const lock = JSON.parse(files['package-lock.json']);
  const file = 'packages/visualizer/package.json';
  const visualizer = JSON.parse(files[file]);
  visualizer.version = lock.packages['packages/visualizer'].version = '0.5.0';
  files[file] = JSON.stringify(visualizer);
  files['package-lock.json'] = JSON.stringify(lock);
  const { edits, versions } = betaFiles(files, env);
  assert.equal(versions[visualizer.name], '0.5.1-beta.357');
  assert.equal(betaFiles(files, { ...env, GITHUB_RUN_ID: '358' }).versions[visualizer.name], '0.5.1-beta.358');
  const updated = JSON.parse(edits['package-lock.json']);
  for (const [key, item] of Object.entries(lock.packages)) {
    if (key.includes('node_modules/')) assert.deepEqual(updated.packages[key], item);
  }
});
