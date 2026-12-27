import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';
import { checkForkConfig } from './verify-fork-updater.mjs';

const workflow = parse(readFileSync(new URL('../.github/workflows/fork-release.yml', import.meta.url), 'utf8'));
const { sync, build, report } = workflow.jobs;
const step = (job, id) => job.steps.find((s) => s.id === id);
const fork = { owner: 'emoculan', repo: 'openchamber' };
const bot = { login: 'github-actions[bot]' };
const app = 'OpenChamber-2.12.1-linux-x86_64.AppImage';

const runReport = async ({ env = {}, issues = [], stepName = 'Run focused Electron release tests', lookupFails = false } = {}) => {
  const writes = [];
  const messages = [];
  const context = { repo: fork, runId: 1234, serverUrl: 'https://github.com' };
  const github = {
    request: async (path, options) => {
      assert.ok(path.includes('/attempts/'));
      assert.equal(options.attempt_number, 2);
      if (!stepName) throw new Error('No job details available');
      return { data: { jobs: [{ name: env.JOB || 'build', conclusion: 'failure', steps: [
        { name: 'Setup', conclusion: 'success' }, { name: stepName, conclusion: 'failure' },
      ] }] } };
    },
    paginate: async (_, query) => {
      assert.equal(query.state, 'open');
      assert.equal(query.owner, fork.owner);
      if (lookupFails) throw new Error('Issue lookup failed');
      return issues;
    },
    rest: { issues: {
      listForRepo: 'issue list',
      create: async (args) => { writes.push(args); return { data: { number: 42 } }; },
      update: async (args) => { writes.push(args); return { data: { number: args.issue_number } }; },
    } },
  };
  const core = {
    warning: (message) => messages.push(message),
    error: (message) => messages.push(message),
    info: (message) => messages.push(message),
  };
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
  const script = new AsyncFunction('github', 'context', 'core', 'process', report.steps[0].with.script);
  await script(github, context, core, { env: {
    TAG: 'v2.12.1', JOB: 'build', GITHUB_RUN_ATTEMPT: '2', ...env,
  } });
  assert.equal(writes.length, 1);
  assert.equal(writes[0].owner, fork.owner);
  assert.equal(writes[0].repo, fork.repo);
  assert.match(writes[0].body, /actions\/runs\/1234\/attempts\/2/);
  return writes[0];
};

test('the failure reporter is independent of checkout and has no contents write access', () => {
  assert.deepEqual(report.needs, ['sync', 'build']);
  assert.match(report.if, /failure\(\)/);
  assert.match(report.if, /!cancelled\(\)/);
  assert.deepEqual(report.permissions, { actions: 'read', issues: 'write' });
  assert.equal(report.steps.length, 1);
  assert.match(report.steps[0].uses, /^actions\/github-script@[a-f0-9]{40}$/);
  assert.equal(workflow.permissions.issues, undefined);
});

test('the failed step and version survive setup, test, publication and feed failures', async () => {
  for (const stepName of ['Checkout fork/release', 'Push merged branch', 'Run focused Electron release tests',
    'Build Linux x64 AppImage', 'Publish fork release', 'Check published fork manifest']) {
    const job = /Checkout|Push|Check published/.test(stepName) ? 'sync' : 'build';
    const issue = await runReport({ stepName, env: { JOB: job } });
    assert.ok(issue.body.includes(stepName));
    assert.ok(issue.body.includes(job));
    assert.ok(issue.title.includes('v2.12.1'));
  }
});

test('repeat failures update only the matching bot issue, even if a different step failed', async () => {
  const first = await runReport();
  const issues = [
    { ...first, number: 1, user: { login: 'someone' } },
    { ...first, number: 2, user: bot, pull_request: {} },
    { ...first, number: 3, user: bot, body: 'Different report' },
    { ...first, number: 4, user: bot },
  ];
  const next = await runReport({ issues, stepName: 'Publish fork release' });
  assert.equal(next.issue_number, 4);
  assert.ok(next.body.includes('Publish fork release'));
  assert.equal((await runReport({ issues, env: { TAG: 'v2.12.2' } })).issue_number, undefined);
  await assert.rejects(runReport({ lookupFails: true }), /Issue lookup failed/);
});

test('failure before version resolution still reports without exposing raw manual input or runner logs', async () => {
  const issue = await runReport({ env: { JOB: 'sync', TAG: '' }, stepName: null });
  assert.match(issue.title, /latest/i);
  assert.ok(issue.body.includes('sync'));
  const invalid = await runReport({ env: { JOB: 'sync', TAG: 'bad\n@all' } });
  assert.doesNotMatch(invalid.title + invalid.body, /@all/);
});

const atTemp = (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'fork-workflow-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  return cwd;
};

const shell = (t, cwd, body, env = {}) => {
  const result = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', body], {
    cwd, encoding: 'utf8', timeout: 15000,
    env: {
      PATH: process.env.PATH, HOME: cwd, RUNNER_TEMP: cwd, GITHUB_OUTPUT: join(cwd, 'output'),
      GIT_CONFIG_NOSYSTEM: '1', FORK_REPOSITORY: 'emoculan/openchamber',
      UPSTREAM_REPOSITORY: 'openchamber/openchamber', TARGET_BRANCH: 'fork/release', ...env,
    },
  });
  assert.ifError(result.error);
  if (result.status === null) t.diagnostic(result.stderr);
  return result;
};

test('a conflicting source tag aborts the real merge, with paths preserved for a single issue', async (t) => {
  const dir = atTemp(t);
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: '1' } }).trim();
  git('init', '-q', '-b', 'base');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  const commit = (value) => {
    writeFileSync(join(dir, 'conflicting file.txt'), value + '\n');
    git('add', '.');
    git('commit', '-qm', value);
  };
  commit('base');
  git('switch', '-qc', 'fork/release');
  commit('fork');
  const head = git('rev-parse', 'HEAD');
  git('switch', '-q', 'base');
  commit('upstream');
  git('tag', 'v2.12.1');
  git('switch', '-q', 'fork/release');
  git('config', 'url.file://' + dir + '.insteadOf', 'https://github.com/openchamber/openchamber.git');
  const run = shell(t, dir, step(sync, 'merge').run, { TAG: 'v2.12.1', GIT_ALLOW_PROTOCOL: 'file' });
  assert.equal(run.status, 1, run.stderr);
  assert.equal(git('rev-parse', 'HEAD'), head);
  assert.equal(git('diff', '--name-only', '--diff-filter=U'), '');
  const details = readFileSync(join(dir, 'output'), 'utf8').match(/^details=(.*)$/m)?.[1];
  assert.ok(details, run.stderr);
  const issue = await runReport({ env: { JOB: 'sync', MERGE_DETAILS: details },
    issues: [{ user: bot, number: 12, title: 'Upstream release merge conflict: v2.12.1' }] });
  assert.equal(issue.issue_number, 12);
  assert.match(issue.body, /conflicting file\.txt/);
  assert.match(issue.body, /nothing was pushed/i);
});

const version = '2.12.1';
const config = { ...fork, provider: 'github' };
const manifest = { version, files: [{ url: app, sha512: 'abc' }], path: app, sha512: 'abc' };
const manifestText = `version: ${version}\nfiles:\n  - url: ${app}\n    sha512: abc\npath: ${app}\nsha512: abc\n`;
const digest = (text) => 'sha256:' + createHash('sha256').update(text).digest('hex');

test('a fork build rejects upstream metadata and absolute update URLs with a matching basename', () => {
  checkForkConfig(config, manifest, version);
  for (const change of [{ owner: 'openchamber' }, { host: 'other.example' }, { provider: 'generic' }]) {
    assert.throws(() => checkForkConfig({ ...config, ...change }, manifest, version), /configuration/);
  }
  const external = 'https://other.example/' + app;
  for (const change of [{ path: external }, { files: [{ url: external, sha512: 'abc' }] },
    { sha512: 'mismatch' }, { version: '9.9.9' }, { files: [...manifest.files, ...manifest.files] }]) {
    assert.throws(() => checkForkConfig(config, { ...manifest, ...change }, version), /manifest/);
  }
});

const assets = [
  { name: app, size: 5, state: 'uploaded', digest: digest('local') },
  { name: 'latest-linux.yml', size: manifestText.length, state: 'uploaded', digest: digest(manifestText) },
];
const release = { tag_name: 'v' + version, draft: false, prerelease: false, assets, target_commitish: 'checked', author: bot };
const lookup = `
gh() {
  case "$*" in
    'api repos/openchamber/openchamber/releases/latest') echo "$UPSTREAM" ;;
    'api repos/emoculan/openchamber/releases/tags/v2.12.1') echo "$LOCAL" ;;
    *) exit 71 ;;
  esac
}
`;
const localManifest = `
curl() {
  [[ "$*" == *'https://github.com/emoculan/openchamber/releases/latest/download/latest-linux.yml -o '* ]] || exit 72
  printf '%s' "$PUBLIC_MANIFEST" > "\${!#}"
}
`;

test('resolution ignores upstream binaries, requires a stable tag and pins the build to the synced commit', (t) => {
  const resolve = (upstream, local, input = '') => {
    const cwd = atTemp(t);
    const run = shell(t, cwd, lookup + step(sync, 'target').run, {
      UPSTREAM: JSON.stringify(upstream), LOCAL: JSON.stringify(local), INPUT_TAG: input,
    });
    return { status: run.status, output: run.status === 0 ? readFileSync(join(cwd, 'output'), 'utf8') : '' };
  };
  assert.match(resolve(release, { ...release, assets: [] }).output, /should_release=true/);
  assert.match(resolve(release, release).output, /should_release=false/);
  assert.equal(resolve(release, release, '../unexpected').status, 1);
  for (const bad of [{ draft: true }, { prerelease: true }, { tag_name: 'v2.12.1-beta' }]) {
    assert.equal(resolve({ ...release, ...bad }, release).status, 1);
  }
  assert.equal(build.steps[0].with.ref, '${{ needs.sync.outputs.release_sha }}');
});

test('an already published version is still checked for missing or stale public updater content', (t) => {
  // Use the runner's yq when present. A local checkout can use its existing YAML dependency.
  const tools = `
  if ! command -v yq >/dev/null; then
    yq() { node --input-type=module -e '
      import { parseAllDocuments } from "${import.meta.resolve('yaml')}";
      import { readFileSync } from "node:fs";
      for (const doc of parseAllDocuments(readFileSync(process.argv[1], "utf8"))) {
        if (doc.errors.length) throw doc.errors[0];
        console.log(JSON.stringify(doc.toJS()));
      }
    ' "$3"; }
  fi
  `;
  const verify = (text, expected = manifestText) => shell(t, atTemp(t), tools + localManifest + step(sync, 'published').run, {
    VERSION: version, DIGEST: digest(expected), PUBLIC_MANIFEST: text, INPUT_TAG: '',
  });
  assert.equal(verify(manifestText).status, 0);
  for (const text of ['', manifestText + '# changed', manifestText.replace(app, 'other.AppImage')]) {
    assert.equal(verify(text).status, 1);
  }
  const second = manifestText.replace('path:', '  - url: https://other.example/wrong.AppImage\npath:');
  assert.equal(verify(second, second).status, 1);
});

// Exercise the production shell unchanged, with only the Git, GitHub and HTTP transports replaced.
const publication = `
git() { [[ "$*" == 'rev-parse HEAD' ]] && echo checked; }
gh() {
  echo "$*" >> calls
  case "$*" in
    'api repos/emoculan/openchamber/releases?per_page=100')
      if [[ -e created ]]; then echo "[$DRAFT]"; else echo "$EXISTING"; fi ;;
    'api repos/emoculan/openchamber/git/ref/tags/v2.12.1')
      if [[ -e promoted && -n "$PUBLISHED_REF" ]]; then echo "$PUBLISHED_REF"
      elif [[ -e created && -n "$DRAFT_REF" ]]; then echo "$DRAFT_REF"
      elif [[ -n "$REF" ]]; then echo "$REF"
      else echo 'HTTP 404' >&2; return 1; fi ;;
    'api repos/openchamber/openchamber/releases/tags/v2.12.1') echo "$UPSTREAM" ;;
    'release create v2.12.1 '*)
      [[ "$*" == *'--repo emoculan/openchamber --target checked --draft'* ]] || exit 73
      [[ "$*" == *"packages/electron/dist/$APP packages/electron/dist/latest-linux.yml" ]] || exit 74
      touch created ;;
    'api repos/emoculan/openchamber/releases/100') echo "$DRAFT" ;;
    'api --method PATCH repos/emoculan/openchamber/releases/100 '*) touch promoted; echo "$PUBLISHED" ;;
    *) exit 75 ;;
  esac
}
`;

const publish = (t, changes = {}) => {
  const dir = atTemp(t);
  const dist = join(dir, 'packages/electron/dist');
  mkdirSync(dist, { recursive: true });
  writeFileSync(join(dist, app), 'local');
  writeFileSync(join(dist, 'latest-linux.yml'), manifestText);
  const run = shell(t, dir, publication + localManifest + step(build, 'publish').run, {
    TAG: 'v' + version, VERSION: version, APP: app, PUBLIC_MANIFEST: manifestText,
    REF: '', DRAFT_REF: '', PUBLISHED_REF: JSON.stringify({ object: { sha: 'checked' } }),
    DRAFT: JSON.stringify({ ...release, id: 100, draft: true }),
    UPSTREAM: JSON.stringify({ ...release, body: 'Release notes', html_url: 'https://example.invalid' }),
    PUBLISHED: JSON.stringify(release), EXISTING: '[]', ...changes,
  });
  return { ...run, calls: readFileSync(join(dir, 'calls'), 'utf8') };
};

test('only the verified fork assets are promoted and the public manifest must match the local bytes', (t) => {
  const good = publish(t);
  assert.equal(good.status, 0, good.stderr);
  assert.match(good.calls, /--method PATCH/);
  assert.doesNotMatch(good.calls, /download|DELETE/);
  const changed = publish(t, { PUBLIC_MANIFEST: manifestText + '# changed' });
  assert.equal(changed.status, 1);
  assert.match(changed.stdout, /public fork manifest/);
  for (const item of assets) {
    const damaged = assets.map((a) => a === item ? { ...a, digest: digest('wrong bytes') } : a);
    const rejected = publish(t, { DRAFT: JSON.stringify({ ...release, id: 100, draft: true, assets: damaged }) });
    assert.equal(rejected.status, 1);
    assert.doesNotMatch(rejected.calls, /--method PATCH/);
  }
});

test('a retry never deletes an existing tag or draft even if that draft was created by this workflow', (t) => {
  for (const change of [
    { REF: JSON.stringify({ object: { sha: 'different' } }) },
    { EXISTING: JSON.stringify([release]) },
    { EXISTING: JSON.stringify([{ ...release, draft: true, id: 99 }]) },
    { EXISTING: JSON.stringify([{ ...release, draft: true, id: 91, author: { login: 'someone' } }]) },
  ]) {
    const rejected = publish(t, change);
    assert.equal(rejected.status, 1);
    assert.doesNotMatch(rejected.calls, /DELETE|PATCH|release create/);
  }
});

test('tag changes and unrelated drafts stop publication, including changes after the initial lookup', (t) => {
  const other = JSON.stringify({ object: { sha: 'other' } });
  for (const change of [
    { DRAFT_REF: other },
    ...[{ tag_name: 'v9.9.9' }, { target_commitish: 'other' }, { author: { login: 'someone' } }]
      .map((item) => ({ DRAFT: JSON.stringify({ ...release, id: 100, draft: true, ...item }) })),
  ]) {
    const run = publish(t, change);
    assert.equal(run.status, 1);
    assert.doesNotMatch(run.calls, /--method PATCH/);
  }
  for (const change of [
    { PUBLISHED_REF: other }, { PUBLISHED_REF: '' },
    { PUBLISHED: JSON.stringify({ ...release, assets: [{ ...assets[0], digest: 'different' }, assets[1]] }) },
  ]) {
    const run = publish(t, change);
    assert.equal(run.status, 1);
    assert.match(run.calls, /--method PATCH/);
  }
});

test('a later build failure also reuses the earlier merge issue for the same release', async () => {
  const issue = await runReport({ issues: [{ user: bot, number: 16, title: 'Upstream release merge conflict: v2.12.1' }] });
  assert.equal(issue.issue_number, 16);
});
