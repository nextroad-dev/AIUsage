import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export function assertVersions(packageVersion, appVersion, releaseTag) {
  if (typeof packageVersion !== 'string' || !/^\d+\.\d+\.\d+$/.test(packageVersion)) {
    throw new Error(`Invalid package.json version ${packageVersion}`);
  }
  if (packageVersion !== appVersion) {
    throw new Error(`package.json version ${packageVersion} must equal app.json version ${appVersion}`);
  }
  if (releaseTag !== undefined && (!/^v\d+\.\d+\.\d+$/.test(releaseTag) || releaseTag !== `v${appVersion}`)) {
    throw new Error(`Release tag ${releaseTag} must equal v${appVersion}`);
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const appJson = JSON.parse(readFileSync(new URL('../app.json', import.meta.url), 'utf8'));
  assertVersions(packageJson.version, appJson.expo.version, process.argv[2]);
}
