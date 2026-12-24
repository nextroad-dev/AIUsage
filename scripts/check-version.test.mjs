import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { assertVersions } from './check-version.mjs';

test('ordinary checks require package and app versions to agree', () => {
  assert.doesNotThrow(() => assertVersions('1.2.0', '1.2.0'));
  assert.throws(() => assertVersions('1.0.0', '1.2.0'), /package.json version/);
});

test('missing or malformed versions cannot pass by matching each other', () => {
  for (const version of [undefined, null, 120, '', '1.2', 'v1.2.0', '1.2.0-beta.1']) {
    assert.throws(() => assertVersions(version, version), /Invalid package.json version/);
  }
});

test('a release requires the exact vX.Y.Z tag for the app version', () => {
  assert.doesNotThrow(() => assertVersions('1.2.0', '1.2.0', 'v1.2.0'));
  for (const tag of ['v1.1.0', 'v1.2.1', '1.2.0', 'v1.2', 'v1.2.0-beta.1', '', 'main']) {
    assert.throws(() => assertVersions('1.2.0', '1.2.0', tag), /Release tag/);
  }
});

test('a matching release tag cannot hide a package version mismatch', () => {
  assert.throws(() => assertVersions('1.0.0', '1.2.0', 'v1.2.0'), /package.json version/);
});

test('the CLI validates repository versions and fails a mismatched release before a build', () => {
  const script = fileURLToPath(new URL('./check-version.mjs', import.meta.url));
  for (const args of [[], ['v1.2.0']]) {
    const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  }
  const result = spawnSync(process.execPath, [script, 'v1.1.0'], { encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Release tag v1.1.0 must equal v1.2.0/);
});

function workflowJob(workflow, name) {
  const jobs = workflow.slice(workflow.indexOf('\njobs:\n'));
  const match = jobs.match(new RegExp(`^  ${name}:\\n([\\s\\S]*?)(?=^  [a-z][a-z_-]*:|$(?![\\s\\S]))`, 'm'));
  assert.ok(match, `Missing workflow job ${name}`);
  return match[1];
}

function readWorkflow(name) {
  return readFileSync(new URL(`../.github/workflows/${name}.yml`, import.meta.url), 'utf8');
}

test('CI and release checks include the version assertion and fail on verification errors', () => {
  const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(packageJson.scripts['check:versions'], 'node scripts/check-version.mjs');
  assert.match(packageJson.scripts.check, /^npm run check:versions && /);
  assert.match(packageJson.scripts.check, /npm run test:scripts/);
  for (const name of ['ci', 'android-apk', 'ios-unsigned']) {
    const check = workflowJob(readWorkflow(name), 'check');
    assert.match(check, /^      - run: npm ci$/m, name);
    assert.match(check, /^      - run: npm run check$/m, name);
    assert.match(check, /^        run: npm test --prefix tools\/probe$/m, name);
    assert.doesNotMatch(check, /continue-on-error: true[\s\S]*?npm run check/, name);
  }
});

test('release jobs are gated by successful checks before native builds and publication', () => {
  for (const [name, chain] of [
    ['android-apk', ['check', 'build', 'sign', 'release']],
    ['ios-unsigned', ['check', 'ipa', 'release']],
  ]) {
    const workflow = readWorkflow(name);
    for (let i = 1; i < chain.length; i++) {
      const job = workflowJob(workflow, chain[i]);
      assert.match(job, new RegExp(`^    needs: ${chain[i - 1]}$`, 'm'), `${name}: ${chain[i]}`);
      assert.doesNotMatch(job, /^    if:.*(?:always\(|!cancelled\()/m, name);
    }
  }
});

test('tagged releases validate the version of the ref that is built, including Android manual rebuilds', () => {
  const android = readWorkflow('android-apk');
  const androidCheck = workflowJob(android, 'check');
  assert.match(android, /^  RELEASE_TAG: \$\{\{ inputs\.release_tag \|\| github\.ref_name \}\}$/m);
  for (const name of ['check', 'build', 'release']) {
    assert.match(workflowJob(android, name), /^          ref: \$\{\{ inputs\.release_tag \|\| github\.ref \}\}$/m);
  }
  assert.match(androidCheck, /if: inputs\.release_tag != '' \|\| startsWith\(github\.ref, 'refs\/tags\/'\)\n        run: node scripts\/check-version\.mjs "\$RELEASE_TAG"/);
  assert.match(androidCheck, /if: inputs\.release_tag != ''\n        run: test "\$\(git rev-parse HEAD\)" = "\$\(git rev-parse "refs\/tags\/\$RELEASE_TAG\^\{commit\}"\)"/);

  const iosCheck = workflowJob(readWorkflow('ios-unsigned'), 'check');
  assert.match(iosCheck, /if: startsWith\(github\.ref, 'refs\/tags\/'\)/);
  assert.match(iosCheck, /^          RELEASE_TAG: \$\{\{ github\.ref_name \}\}$/m);
  assert.match(iosCheck, /^        run: node scripts\/check-version\.mjs "\$RELEASE_TAG"$/m);
});
