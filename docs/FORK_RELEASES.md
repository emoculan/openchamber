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

`.github/workflows/fork-release.yml` runs every hour (`17 * * * *`) and through `workflow_dispatch` with an optional `tag` input.

1. Reads the latest upstream published stable release (`draft=false`, `prerelease=false`, `vX.Y.Z`) or the requested stable tag.
2. Skips work when the fork already has a published release for that tag with both `OpenChamber-<version>-linux-x86_64.AppImage` and `latest-linux.yml`.
3. Merges the upstream release tag into `fork/release`. If the merge conflicts, it aborts the merge, pushes nothing, fails the workflow, and opens one fork issue (reused on later runs) with the conflicting file paths.
4. Builds and verifies the Linux x64 AppImage and its manifest on `ubuntu-latest`; .deb, .rpm, macOS, Windows, and arm64 outputs are not built.
5. Creates a draft release, uploads the AppImage and `latest-linux.yml`, verifies both assets, and only then publishes it as a non-draft, non-prerelease latest release. Failed builds never create or publish a release, and drafts stay invisible to updaters.
6. Fetches the public `releases/latest/download/latest-linux.yml` URL after publishing and checks that it reports the released version.

The workflow needs an Actions secret named `FORK_RELEASE_TOKEN` whose token has `repo` and `workflow` scopes. A `GITHUB_TOKEN` push cannot update upstream `.github/workflows/` files included in a release-tag merge. Release publishing and issue reporting use `GITHUB_TOKEN`.

Other workflows inherited from upstream are disabled in the fork so tag, push, and scheduled events only run `Fork Release`.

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
