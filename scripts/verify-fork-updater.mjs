import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { runInNewContext } from 'node:vm';
import { extractFile } from '@electron/asar';
import { parse } from 'yaml';
import { verifyUpdateManifest } from '../packages/electron/scripts/verify-update-manifest.mjs';

const github = { provider: 'github', owner: 'emoculan', repo: 'openchamber' };
const mirror = { provider: 'generic', url: 'https://github.com/emoculan/openchamber/releases/latest/download/' };

const checkBundledFeeds = (archive, entry) => {
  // Bun embeds a separate copy in each unminified entry. Only run the feed module
  // from the local build, without starting Electron or the detached server.
  const bundle = extractFile(archive, entry).toString('utf8');
  const sections = bundle.split(/^\/\/ (?:[^\r\n]+\/)?updater-feed\.mjs\r?$/m);
  if (sections.length !== 2) throw new Error(`Expected one updater-feed module in ${entry}`);
  const [module] = sections[1].split(/^\/\/ /m, 1);
  const feeds = runInNewContext(`${module}
    ['github', 'mirror'].map(source => resolveUpdaterFeed({ environment: {}, channel: 'stable', source }));
  `, Object.create(null), {
    filename: entry, timeout: 1000, microtaskMode: 'afterEvaluate',
    contextCodeGeneration: { strings: false, wasm: false },
  });
  if (!isDeepStrictEqual(structuredClone(feeds), [github, mirror])) {
    throw new Error(`The stable updater and fallback in ${entry} must both use the fork`);
  }
};

export const checkForkConfig = (config, manifest, version) => {
  const expected = `OpenChamber-${version}-linux-x86_64.AppImage`;
  if (config.provider !== github.provider || config.owner !== github.owner || config.repo !== github.repo ||
    config.host || config.protocol || config.url) {
    throw new Error('Packaged update configuration must point to github.com/emoculan/openchamber');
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
    const extract = (name) => {
      execFileSync(artifact, ['--appimage-extract', `resources/${name}`], { cwd, timeout: 30000 });
      return join(cwd, 'squashfs-root/resources', name);
    };
    const config = parse(readFileSync(extract('app-update.yml'), 'utf8'));
    checkForkConfig(config, parse(readFileSync(manifestPath, 'utf8')), version);
    const archive = extract('app.asar');
    checkBundledFeeds(archive, 'dist-bundle/main.mjs');
    checkBundledFeeds(archive, 'dist-bundle/service.mjs');
    console.log(`Verified the packaged fork updater and local Linux x64 artifact for ${version}`);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  verifyForkPackage(process.argv[2], process.argv[3] || 'packages/electron/dist');
}
