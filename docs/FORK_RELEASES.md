# Fork release pipeline

This fork publishes Linux x64 AppImage builds for upstream OpenChamber stable releases from `fork/release`.

## Branches

- `main`: upstream mirror; never commit fork changes or build releases from it.
- `feat/hook-management` holds the hook implementation, the settings page, consent controls and verification evidence. Keep this work on the feature branch until the maintainer requests integration.
- `fork/release` is the fork's default branch. It tracks the merged upstream stable version, the fork updater feeds, the release workflow and these instructions.

## Branch workflow

1. Develop and test a feature on its own branch. Push it to the fork before proposing integration. Keep the fork's release and updater changes out of the feature.
2. Open a pull request against `fork/release` only at the maintainer's request. Use a merge commit for approved features so that Git can track their history.
3. If an upstream sync conflicts, resolve it in a release integration checkout, verify the affected behavior and the Linux package, then submit the resolution for review. Keep `main` as the upstream mirror.
4. The earlier hook changes are already in the release history. To bring hooks back, first reverse the hook removal from `4b9cdccaa8` on a separate integration branch. Then integrate the current feature, check for changes since the removal and test both the callbacks and the updater before review. Merging only the latest feature commits can omit the earlier work.

The published fork tag `v2.12.1` points to the build from before hook removal. Keep the published tag and assets intact. The next eligible upstream stable version will use the release branch at build time.

## Updater feed

All desktop updater feed constants in `packages/electron/updater-feed.mjs` point to `emoculan/openchamber` releases. Stable checks try the generic mirror feed (`releases/latest/download/`) first, then the GitHub provider; both resolve to fork releases. There is no fallback to upstream `openchamber/openchamber` or `downloads.openchamber.dev`.

The Canary feed points to the fork's `canary` release path. The fork does not publish Canary releases yet, so switching to Canary is not offered an update rather than receiving an upstream build.

## Release workflow

Only the fork's default branch `fork/release` can run [Fork Release](../.github/workflows/fork-release.yml). The schedule requests minute 17 of every hour. A manual run can specify a stable `vX.Y.Z` tag.

1. Resolve the latest published upstream stable release or the requested stable tag. Fetch the tag's Git source directly. The workflow never downloads an upstream OpenChamber installer or updater manifest.
2. For an existing release, check the public manifest against GitHub's SHA-256 digest and the expected version and filename. Download the AppImage and compare its size and SHA-256 with GitHub and its size and SHA-512 with the manifest. The scheduled check downloads the full package from the desktop client's latest URL each hour. A manual run with a tag checks that version's URLs. A draft, incomplete release or mismatch stops the run before checkout and triggers the failure report.
3. Merge the source into `fork/release` and pin the build to the exact resulting commit. An unresolved merge stops before push.
4. Build the Linux x64 AppImage on Ubuntu. Run the Electron tests and check the local artifact, the embedded updater settings and the manifest. The verifier reads the packaged desktop and background service bundles from `app.asar` and calls each copy of the stable feed resolver. Both the mirror and GitHub fallback must use the fork. The manifest must name exactly the local package.
5. Upload the AppImage and `latest-linux.yml` as a draft. Verify the two asset digests against the local bytes before publishing. A conflicting tag or existing draft needs inspection. The workflow never deletes a release, draft or tag on retry.
6. Compare the public manifest byte for byte with the verified local file. A failure here can happen after publication. Check the live release before retrying.

### Failure reporting and scheduling

A separate job reports failures in sync or build, including setup, checks, publishing and public feed verification. It runs without a checkout. The report links to the exact run attempt and includes the failed step when available. Merge reports include up to 20 paths. Repeated failures refresh the same open bot issue for that tag. Before the tag is known the report uses `latest`. Cancellations do not create issues. If issue lookup fails, the job fails visibly without creating duplicates.

The sync job uses the `FORK_RELEASE_TOKEN` secret to push upstream changes that include workflow files. Keep its repository and workflow permissions valid. Publishing uses `GITHUB_TOKEN`. Only the reporter requests issue write access. Check the Actions run if reporting itself fails.

No local development is needed for the next stable update. [GitHub schedules](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule) may be delayed or dropped and stop after 60 days without activity in a public repository. The latest check can skip intervening releases. A disabled workflow cannot open its own issue. Re-enable it in Actions and run it manually to catch up. Keep inherited publishing workflows disabled.

### Temporary development packages

Build an isolated copy of the selected feature revision. Use the fork's `packages/electron/updater-feed.mjs` and the fork publisher in `packages/electron/package.json` in that copy, with the corresponding feed and detached update tests. Keep the feature changes and its version intact. Run the package check below from the release checkout with the development build's absolute dist directory. Back up the installed AppImage, test the temporary build on the device and remove it when testing ends. A future fork update replaces the whole application. Only changes integrated into the release branch ship in that update.

Use the package check only on trusted local builds. It runs the AppImage extractor and the bundled updater code. If Bun changes its module markers or a bundle lacks a unique updater module, verification stops. The public release check only downloads and hashes the package.

```sh
node scripts/verify-fork-updater.mjs "$VERSION" "$DIST_DIRECTORY"
node --test scripts/fork-release-workflow.test.mjs
```

## Local packaging

A local Linux x64 AppImage can be built from a clean `fork/release` checkout with the workflow's build steps; no publishing is performed:

```bash
cd packages/electron
export VERSION=2.12.1 OPENCHAMBER_TARGET_ARCH=x64
bun run build:web-assets
bun run prepare:opencode-server
bun run verify:opencode-server
bun run prepare:ripgrep
bun run build:notifier
bun run bundle:main
bun run rebuild:native
node ./scripts/package.mjs --linux AppImage --x64 --publish=never
bun run verify:opencode-server:packaged
bun run verify:linux-appimage
node ./scripts/verify-update-manifest.mjs \
  dist/latest-linux.yml "$VERSION" \
  "dist/OpenChamber-${VERSION}-linux-x86_64.AppImage"
```

The artifact and updater manifest are written to `packages/electron/dist/`. See the [branch separation checks](https://github.com/emoculan/openchamber/blob/13922d3e34c9348f5df11f62b12aff2509b1ab35/docs/evidence/opencode-hooks/separation-20261227/manifest.md) for the two isolated desktop runs and updater tests.
