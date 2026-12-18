// Use only in the disposable, unprivileged npm validation checkout.
// The separate container and public release jobs always use the original source.
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { deployManifestErrors } from './release-context.mjs';
import { PACKAGES } from './release-reliquary.mjs';

const projects = ['', 'packages/visualizer', 'packages/core', 'packages/client', 'packages/react',
  'apps/hub', 'apps/hub/web', 'examples/embedded', 'examples/generator'];
const manifestPath = dir => dir ? dir + '/package.json' : 'package.json';
const schema = 'apps/hub/openapi.json';
const chart = 'apps/hub/helm/Chart.yaml';
const image = 'apps/hub/k8s/deployment.yaml';
export const inputs = [...projects.map(manifestPath), 'package-lock.json', chart, image, schema];

export function betaRun(env) {
  if (env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || env.GITHUB_REF !== 'refs/heads/main' ||
    env.RELEASE_OPERATION !== 'validate' || env.RELIQUARY_BETA !== 'true' ||
    !/^[1-9]\d{0,14}$/.test(env.GITHUB_RUN_ID ?? '')) {
    throw Error('Private beta numbering requires an opted-in main validation run');
  }
  return env.GITHUB_RUN_ID;
}

function versionFor(version, run) {
  const match = /^0\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-beta\.(?:0|[1-9]\d*))?$/.exec(version);
  if (!match || !Number.isSafeInteger(Number(match[2]) + 1)) throw Error('Unexpected Tracery version');
  // An explicitly prepared beta already has an immutable, user-selected identity.
  return match[3] ? version : `0.${match[1]}.${Number(match[2]) + 1}-beta.${run}`;
}

export function betaFiles(files, env) {
  const run = betaRun(env);
  const lock = JSON.parse(files['package-lock.json']);
  const manifests = projects.map(dir => [dir, JSON.parse(files[manifestPath(dir)])]);
  const byName = new Map(manifests.map(([, pkg]) => [pkg.name, pkg]));
  const root = byName.get('atriarch-tracery');
  if (!root || root.version !== byName.get('@atriarch-systems/tracery-hub')?.version ||
    lock.version !== root.version || deployManifestErrors(root.version, files[chart], files[image]).length) {
    throw Error('Mismatched root, hub, lockfile or deployment versions');
  }
  const before = root.version;
  const document = JSON.parse(files[schema]);
  if (document.info?.version !== before) throw Error('Hub OpenAPI version is stale');
  const versions = new Map(PACKAGES.map(name => [name, versionFor(byName.get(name)?.version, run)]));
  const next = versions.get('@atriarch-systems/tracery-hub');
  const edits = {};
  for (const [dir, pkg] of manifests) {
    const record = lock.packages[dir];
    if (!record || record.version !== pkg.version) throw Error(`Lockfile differs from ${pkg.name}`);
    const nextVersion = dir === '' || dir === 'apps/hub/web' ? next : versions.get(pkg.name);
    if (nextVersion) pkg.version = record.version = nextVersion;
    for (const key of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
      for (const [name, range] of Object.entries(pkg[key] ?? {})) {
        if (!versions.has(name)) continue;
        if (record[key]?.[name] !== range) throw Error(`Lockfile differs for ${name}`);
        pkg[key][name] = record[key][name] = versions.get(name);
      }
    }
    edits[manifestPath(dir)] = JSON.stringify(pkg, null, 2) + '\n';
  }
  // Preserve the checked-in routes so the normal schema drift test still runs.
  document.info.version = next;
  edits[schema] = JSON.stringify(document, null, 2) + '\n';
  lock.version = next;
  edits['package-lock.json'] = JSON.stringify(lock, null, 2) + '\n';
  edits[chart] = files[chart].replace(/^appVersion:.*$/m, `appVersion: "${next}"`);
  edits[image] = files[image].replaceAll('tracery-hub:' + before, 'tracery-hub:' + next);
  if (deployManifestErrors(next, edits[chart], edits[image]).length) throw Error('Invalid beta manifests');
  return { edits, versions: Object.fromEntries(versions) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const files = Object.fromEntries(inputs.map(file => [file, readFileSync(file, 'utf8')]));
  const { edits, versions } = betaFiles(files, process.env);
  for (const [file, text] of Object.entries(edits)) writeFileSync(file, text);
  console.log(JSON.stringify(versions, null, 2));
}
