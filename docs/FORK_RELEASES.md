# Fork release pipeline

This fork publishes Linux x64 AppImage builds for upstream OpenChamber stable releases from `fork/release`.

## Branches

- `main`: upstream mirror; releases are not built from it.
- `fork/release` (default branch): upstream stable tag `v2.12.0` + OpenChamber hooks + fork updater feed and release workflow.

## Updater feed

All desktop updater feed constants in `packages/electron/updater-feed.mjs` point to `emoculan/openchamber` releases. Stable checks try the generic mirror feed (`releases/latest/download/`) first, then the GitHub provider; both resolve to fork releases. There is no fallback to upstream `openchamber/openchamber` or `downloads.openchamber.dev`.

The Canary feed points to the fork's `canary` release path. The fork does not publish Canary releases yet, so switching to Canary is not offered an update rather than receiving an upstream build.

## Release workflow

`.github/workflows/fork-release.yml` runs every hour (`17 * * * *`) and through `workflow_dispatch` with an optional `tag` input.

1. Reads the latest upstream published stable release (`draft=false`, `prerelease=false`, `vX.Y.Z`) or the requested stable tag.
2. Skips work when the fork already has a published release for that tag with both `OpenChamber-<version>-linux-x86_64.AppImage` and `latest-linux.yml`.
3. Merges the upstream release tag into `fork/release`. If the merge conflicts, it aborts the merge, pushes nothing, fails the workflow, and opens one fork issue (reused on later runs) with the conflicting files, recent commits, and merge output.
4. Builds and verifies the Linux x64 AppImage and its manifest on `ubuntu-latest`; .deb, .rpm, macOS, Windows, and arm64 outputs are not built.
5. Creates a draft release, uploads the AppImage and `latest-linux.yml`, verifies both assets, and only then publishes it as a non-draft, non-prerelease latest release. Failed builds never create or publish a release, and drafts stay invisible to updaters.
6. Fetches the public `releases/latest/download/latest-linux.yml` URL after publishing and checks that it reports the released version.

The workflow needs an Actions secret named `FORK_RELEASE_TOKEN` whose token has `repo` and `workflow` scopes. A `GITHUB_TOKEN` push cannot update upstream `.github/workflows/` files included in a release-tag merge. Release publishing and issue reporting use `GITHUB_TOKEN`.

Other workflows inherited from upstream are disabled in the fork so tag, push, and scheduled events only run `Fork Release`.
