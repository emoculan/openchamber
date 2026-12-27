# Fork release pipeline

This fork publishes Linux x64 AppImage builds for upstream OpenChamber stable releases from `fork/release`.

## Branches

- `main`: upstream mirror; never commit fork changes or build releases from it.
- `feat/hook-management`: feature and upstream-contribution branch. It contains only OpenChamber hooks work, is based on `upstream/main`, is rebased onto upstream when needed, and is pushed to `origin` so it is not local-only. Upstream pull requests come from this branch.
- `fork/release` (default branch): release integration branch containing the latest merged upstream stable tag, fork-only release changes (updater feed, release workflow, and release docs), and feature branches merged with real merge commits.

## Branch workflow

1. Develop hooks on `feat/hook-management`. Keep fork-only release infrastructure out of it so the upstream pull request stays focused.
2. Integrate a feature into `fork/release` with `git merge --no-ff feat/hook-management`; never cherry-pick feature commits onto `fork/release` and never edit feature code directly there. Cherry-picks create duplicate commits and make later upstream merges unnecessarily conflict.
3. Keep both branches on `origin`. The release branch must always be an integration of pushed history, not unpublished local commits.
4. When the upstream sync conflicts, resolve the conflict on `fork/release` in a merge commit, run the focused hook server tests and web server type-check, then push and rerun `Fork Release`.
5. After an upstream pull request is merged, retire its feature commits from `feat/hook-management` and let later upstream stable syncs bring them into `fork/release`.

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

The artifact and updater manifest are written to `packages/electron/dist/`. Local verification logs for the current build are archived in [`docs/evidence/opencode-hooks/MANIFEST.md`](evidence/opencode-hooks/MANIFEST.md).
