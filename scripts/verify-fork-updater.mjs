import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { resolveUpdaterFeed } from '../packages/electron/updater-feed.mjs';
import { verifyUpdateManifest } from '../packages/electron/scripts/verify-update-manifest.mjs';

export const checkForkConfig = (config, manifest, version) => {
  const expected = `OpenChamber-${version}-linux-x86_64.AppImage`;
  if (config.provider !== 'github' || config.owner !== 'emoculan' || config.repo !== 'openchamber' ||
    config.host || config.protocol || config.url) {
    throw new Error('Packaged update configuration must point to github.com/emoculan/openchamber');
  }
  const stable = resolveUpdaterFeed({ channel: 'stable', source: 'github' });
  const mirror = resolveUpdaterFeed({ channel: 'stable', source: 'mirror' });
  if (stable.provider !== config.provider || stable.owner !== config.owner || stable.repo !== config.repo ||
    mirror.provider !== 'generic' || mirror.url !== 'https://github.com/emoculan/openchamber/releases/latest/download/') {
    throw new Error('The stable updater and fallback must both use the fork');
  }
  // The shared verifier checks the artifact's basename. An absolute URL can have the same basename.
  if (manifest.version !== version || manifest.files?.length !== 1 ||
    manifest.files[0].url !== expected || manifest.path !== expected ||
    !manifest.sha512 || manifest.files[0].sha512 !== manifest.sha512) {
    throw new Error('The update manifest must describe exactly the local fork AppImage');
  }
};

const verifyForkPackage = (version, directory) => {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Expected a stable release version');
  const manifestPath = resolve(directory, 'latest-linux.yml');
  const artifact = resolve(directory, `OpenChamber-${version}-linux-x86_64.AppImage`);
  verifyUpdateManifest({ manifestPath, artifactPaths: [artifact], expectedVersion: version });
  const cwd = mkdtempSync(join(tmpdir(), 'fork-updater-'));
  try {
    execFileSync(artifact, ['--appimage-extract', 'resources/app-update.yml'], { cwd, timeout: 30000 });
    const config = parse(readFileSync(join(cwd, 'squashfs-root/resources/app-update.yml'), 'utf8'));
    checkForkConfig(config, parse(readFileSync(manifestPath, 'utf8')), version);
    console.log(`Verified the packaged fork updater and local Linux x64 artifact for ${version}`);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  verifyForkPackage(process.argv[2], process.argv[3] || 'packages/electron/dist');
}
