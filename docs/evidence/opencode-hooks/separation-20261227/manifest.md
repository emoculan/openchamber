# Separating hook development from the fork release

2026-12-27 · Recovery, independent review and Linux verification

The release history already includes hooks. The fork owner wants them on `feat/hook-management` until a separate integration decision. Preserve the stable upstream tree, the fork updater and release automation. No previously published package changes in this recovery.

## Compared trees

- The [feature implementation](https://github.com/emoculan/openchamber/commit/09ec0e0e6a065cfde7bcc0bda0a9474cb0bc28bf) keeps the consent, callback, agent and memory work from the [integration candidate](https://github.com/emoculan/openchamber/commit/50e88c3a820561dd0c6205190a410fe70286b5c2) on the pinned upstream 2.12.1 tree `39b3bfa64c`. The fork's eight release paths stay out of the feature. The remaining differences are two historical log whitespace cleanups and nine reviewed paths for single-instance hook registration, shared consent validation, settings dependencies and their documentation. The prior [integration](../pr-20261227/manifest.md) and [consent](../session-consent-20261227/manifest.md) archives retain their verified checksums.
- The [removal](https://github.com/emoculan/openchamber/commit/4b9cdccaa865ecb449d74082a1a583228a6186f8) starts from the remote fork release `ad75c5534b`. It restores 45 paths to upstream and removes 41 added paths. The release instructions and an obsolete sentence in future release notes change separately. [Workflow checks](release-workflow.log) compare the original bytes, parse YAML and check all 11 shell blocks. Both triggers and the six fork Electron files are unchanged. No release job was dispatched.
- Independent review checked callback authentication, settings registration, validation on both session paths, the eight-file release difference and the workflow comparison. To integrate hooks later, first reverse the removal on a new integration branch, then integrate the feature and test again. Git already considers part of the feature merged.

## Desktop comparison

The two Linux x64 AppImages ran under Wayland in independent temporary homes. Both used their packaged OpenCode 2.6.7, the local provider fixture and a previously approved global hook with a matching fingerprint. Each session had to find the same package file. Both hook configuration and approval files remained byte-identical in each home.

| Tested package | File search and hook behavior | Screens |
| --- | --- | --- |
| [Feature](feature-build.log) | [Approved hook executed](feature-legacy.log), missing callback credentials returned 401 and the hook page was visible. | [Settings](feature-settings.png) · [Session](feature-chat.png) |
| [Recovery](release-build.log) | [File search succeeded](release-legacy.log) without a hook call, notice or consent form. Both settings methods and the event callback returned 404. [First smoke run](release-acceptance.log) also passed. | [Settings](release-settings.png) · [Session](release-chat.png) |

The feature's [interactive test](feature-acceptance.log) rejected the [initial request](pending.png), allowed [one retry](retry.png) and checked its [result](complete.png). The next request was [still pending after 126 seconds](waiting.png). A late session grant allowed that call and a [repeat](session.png). A new session asked again and dismissal blocked the call. The [event record](callbacks.log) contains five pre-tool events and three post-tool events. The Turkish card showed the target and reason with exactly three choices and no raw JSON.

| Local AppImage | SHA-256 |
| --- | --- |
| Feature | `a144595b1fd49d1791528afca07d47dde56be6227468e708fa8362a5a7670fed` |
| Recovery | `97cacf0fd60b34d558ea9dbceb64dcc9028d2d408a17d37e411f24290e392920` |

## Checks

| Command or scope | Result |
| --- | --- |
| `bun install --frozen-lockfile` in each checkout | [Feature](feature-install.log) and [recovery](release-install.log) used separate installations. |
| `bun run check:changed -- --base <base>` | [Feature](feature-final-quality.log) against `39b3bfa64c` and [recovery](release-quality.log) against `ad75c5534b` passed. [Initial findings](feature-quality-before.log) on file growth, runtime type checks and React dependencies were resolved [before adding the desktop scripts](feature-quality.log). |
| `bun x vitest run` in packages/web | [147 hooks and bridge](feature-bridge.log), [271 feature server](feature-server.log) and [293 recovery server and bridge](release-server.log) passed. Server tests covered managed configuration, server frame, create, fork inheritance and workflow sessions. |
| `bun test --conditions=openchamber-source` for each affected UI suite | [236 feature cases in ten files](feature-ui.log) and [mobile settings and fork inheritance](navigation.log) passed. Navigation totals were 24 on the feature and 23 on recovery. |
| `bun run test:architecture` and `bun run test:updater` in packages/electron | [55 and 61 passed](release-electron.log) on recovery. One macOS-only bundle permissions check skipped on Linux. An [earlier headless run](release-electron-headless.log) lacked xvfb-run. The repeat used the Wayland display. |
| Memory and agent integration on the feature | [298 memory cases and native and plugin probes](feature-memory.log), [OpenCode with a fixture graph and provider](feature-cbm-live.log), [three Hindsight probes](feature-hindsight.log) and [35 triage tests](feature-triage.log) passed. The Hindsight probes used synthetic HTTP endpoints. No production memory service was exercised. |
| Local packaging in packages/electron | Ran `build:web-assets`, `verify:opencode-server`, `bundle:main`, `node ./scripts/package.mjs --linux AppImage --x64 --publish never`, `verify:opencode-server:packaged`, `verify:linux-appimage` and `verify-update-manifest.mjs` in each checkout. Both packages, three native modules per package and both update manifests passed. |

These checks target affected code on Linux. See [earlier broader suite results](../release-readiness-20261227/manifest.md#broader-suite) for unrelated web baseline failures. No native phone or macOS build was exercised.

## Hosted mobile and web

The [final quality check](feature-hosted-quality.log) includes this test. The [browser test](hosted.mjs) used fresh Chrome profiles against each of the packaged servers. It opened the sessions drawer and settings through touch at 390 × 844 on `/mobile.html`, then used the mouse at 1440 × 1050 on `/`. In each light and dark view it found the neighboring Plugins and Skills entries. [Feature results](feature-hosted.log) show the hook entry and the existing approved hook. [Recovery results](release-hosted.log) show that the entry is absent. Neither configuration file changed and navigation never invoked the hook.

| View | Feature | Hook details | Recovery |
| --- | --- | --- | --- |
| Mobile light | [Settings](feature-mobile-light.png) | [Approved hook](feature-mobile-light-hook.png) | [Settings](release-mobile-light.png) |
| Mobile dark | [Settings](feature-mobile-dark.png) | [Approved hook](feature-mobile-dark-hook.png) | [Settings](release-mobile-dark.png) |
| Web light | [Settings](feature-web-light.png) | [Approved hook](feature-web-light-hook.png) | [Settings](release-web-light.png) |
| Web dark | [Settings](feature-web-dark.png) | [Approved hook](feature-web-dark-hook.png) | [Settings](release-web-dark.png) |

To repeat, use a fresh instance of the paired launcher below and run the same command with `hosted.mjs` in place of `release.mjs`. This test expects Google Chrome for Linux under `/opt/google/chrome`.

## Reproduce the paired run

From each checkout root, set `proof` to the absolute path of this directory in the feature checkout. Set `image` to the absolute path of that checkout's AppImage and `socket` to the absolute Wayland display socket. Use a private file for the [launcher](start-release.mjs) output.

```sh
umask 077
launch=$(mktemp)
node "$proof/start-release.mjs" "$socket" "$image" >"$launch" &
launcher=$!
```

The first line of the launch file supplies the loopback ports and isolated root. Wait for the debugger page and for the desktop health response to report `isOpenCodeReady` and a nonzero `openCodePort`. Run [the comparison](release.mjs) with `EXPECT_HOOKS=yes node "$proof/release.mjs" "$launch"` for the feature and `EXPECT_HOOKS=no node "$proof/release.mjs" "$launch"` for recovery. Create an empty `done` file inside that fixture root and wait for the launcher to exit. For the timed observation follow the [consent exercise](../session-consent-20261227/manifest.md#reproduce-the-live-run) on the feature package in a separate fresh fixture.

Run `sha256sum -c SHA256SUMS` from this directory to check the [archived files](SHA256SUMS). Raw application logs, launch data, binaries and the pre-change Git bundle stay outside Git.
