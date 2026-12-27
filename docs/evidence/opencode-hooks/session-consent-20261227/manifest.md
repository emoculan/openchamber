# Hook decisions in a live session

2026-12-27 · Implementation, review and verification · Hook management, PR 2

This run supersedes the expiry and single-call-only behavior in the earlier [integration run](../pr-20261227/manifest.md). The fork owner chose an untimed question, a short explanation and three decisions. A user can reject a call, allow it once or allow that same action in the current session. No project or permanent choice is available.

## What changed

- [The plugin](../../../../packages/web/server/lib/hooks/plugin-consent.ts) waits until the user answers, the form closes, the session stops or the active bridge changes. [Execution](../../../../packages/web/server/lib/hooks/plugin.ts) checks the request again after delivering notices. Session grants live in plugin memory and are cleared on session deletion or bridge replacement.
- [The runner](../../../../packages/web/server/lib/hooks/runner.ts) reruns all applicable guards. Reuse requires matching request inputs, directory, tool, agent, execution mode, guard definitions and full reasons. A denial takes precedence. Older callbacks without a policy identifier cannot grant session access.
- [The presenter](../../../../packages/ui/src/lib/opencode/hook-consent.ts) shows the action, target and reason in place of the serialized payload. [The shared snapshot schema](../../../../packages/ui/src/lib/opencode/session-status.ts) preserves only the display fields for this metadata kind. An independent review rechecked the missing policy, command directory, unabridged reasons and overview metadata after correction.

## Checks

The feature check starts at `669b591385`. The combined checkout starts at `b5ef0b1400` and includes the reviewed workflow resolution. The same twelve file changes were applied to both. Commands below exited 0 except for the expected initial failures. Personal paths have been removed from the logs.

| Check | Result |
|---|---|
| New plugin cases against the previous implementation | [Three failures](before.log), including a denied call after simulated waiting |
| `bun x vitest run server/lib/hooks server/lib/opencode/external-plugin-bridge.test.js` in packages/web | 147 passed in both [feature](feature-bridge.log) and [integration](pr-bridge.log) |
| `bun test --conditions=openchamber-source <file>` per file in packages/ui | 236 passed across ten files in both [feature](feature-ui.log) and [integration](pr-ui.log). Tests emit existing React and KaTeX warnings. |
| `bun run check:changed -- --base 669b591385ba562096e36cae731281d43fc09857` | [Feature passed](feature-quality.log) |
| `bun run check:changed -- --base ad75c5534b1e857c8ee3ee14078aab19c31db91d` | [Integration passed](pr-quality.log), including 17 locales. The lint report notes warnings outside the changed UI files. |
| Linux packaging and manifest verification | [Passed](build.log). The last type annotation used the OpenCode JSON value type. Bun's transpiler produced [identical JavaScript](emit.log) before and after that annotation. |
| Linux desktop and bundled OpenCode 2.6.7 | [Passed](acceptance.log). [Five pre hooks, three post hooks](callbacks.log). |

The desktop session used the Linux x64 AppImage with SHA-256 `00253c8890df0cbe1880bf992d7696a024b7ec93b6483543b707c7418e9aa318`. From packages/electron under Bun 1.5.0 with the prepared OpenCode server and `VERSION=2.12.1`, run `bun run build:web-assets`, `bun run verify:opencode-server`, `bun run bundle:main`, `node ./scripts/package.mjs --linux AppImage --x64 --publish never`, `bun run verify:opencode-server:packaged`, `bun run verify:linux-appimage` and `node ./scripts/verify-update-manifest.mjs dist/latest-linux.yml 2.12.1 dist/OpenChamber-2.12.1-linux-x86_64.AppImage`.

## Reproduce the live run

From the integration checkout use [the isolated launcher](../release-readiness-20261227/start.mjs) as described in [the desktop instructions](../release-readiness-20261227/manifest.md#linux-desktop). Keep the launcher output in a private file. Check that the loopback desktop health response reports `isOpenCodeReady` and a nonzero `openCodePort`. Use `node docs/evidence/opencode-hooks/session-consent-20261227/exercise.mjs <launcher-output>` for this [exercise](exercise.mjs). It uses an isolated project and local provider. After the last assertion, create the `done` marker in the temporary root from the launcher output to close the fixture.

1. Reject the [first request](pending.png). The tool reports an error without any post hook.
2. Allow the [retry](retry.png) once. The [result](complete.png) contains the fixture file. The same operation in the same session asks again.
3. Leave the new card unanswered for 126 seconds. [The same form](waiting.png) is still pending, with no additional result. Allow for the session. The late answer succeeds and the next identical call [completes without a new form](session.png). Both hooks still run.
4. Repeat the operation in a new session. Dismissing its new request leaves the post count at three.

This run covers the affected suites and Linux desktop. The [broader baseline](../release-readiness-20261227/manifest.md#broader-suite) records separate web failures. No live account, memory bank, application installation or update channel was used for this test. Check the archive with `sha256sum -c SHA256SUMS` from this directory.
