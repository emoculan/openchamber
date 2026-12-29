# Spaces tests on an isolated Linux host

2026-12-29 · Verification · `spaces-test-fixes` · Base `2c8f3119fa2724878dadcc2e99002e2da88c91de`

All 23 previous failures passed by name. The three files ran 259 tests successfully and skipped the macOS ACL test on Linux. The full project run also passed. These changes affect tests and documentation only. The SSH checks use a stand-in executable and the network checks use local TCP sockets. They do not exercise a live Docker host.

## Reproduce

Run `bash docs/evidence/spaces/isolated-tests.sh` at the checkout root with workspace dependencies installed, Node, Bubblewrap and unprivileged user namespaces available. The [script](isolated-tests.sh) gives the process its own root, temporary directory, home, PID namespace and network. It uses the checkout's web test runner. Pass web test paths to replace the three default files.

```sh
bash docs/evidence/spaces/isolated-tests.sh server/lib/nodes/file-sealing.test.js opencode-server/http1-fetch.test.mjs
bun run --cwd packages/ui test src/lib/codemirror
```

## What failed

- The host root appeared to belong to UID 65534 in the original namespace. The [SSH owner check](../../../packages/web/server/lib/spaces/places/ssh-connections.ts) refused to share connections. A private root owned by the test user restored the 20 SSH cases and the [host case](../../../packages/web/server/lib/spaces/host.test.js) before any test edits.
- Without a first lease, the [SSH helper](../../../packages/web/server/lib/spaces/places/ssh-connections.test.js) retried indefinitely and held the worker open. Its wait now expires after 8 seconds. Test cleanup also ends the helper if the runner times out sooner.
- The [gatekeeper checks](../../../packages/web/server/lib/spaces/gatekeeper-program.test.js) had only `127.0.0.1` available for both sides of a bind assertion. They prefer a non-loopback IPv4 address and use `127.0.0.2` as the second bind address when needed. They still require successful connections on the designated listeners and `ECONNREFUSED` on the other address.

## Findings from the full run

The [proxy test](../../../packages/web/opencode-server/http1-fetch.test.mjs) expects an unknown name for `proxied.invalid`. With no reachable DNS server the resolver returned `EAI_AGAIN`. File-only resolution returns `ENOTFOUND`. The private hosts file includes `localhost` and `localhost.` because the [file transfer test](../../../packages/web/server/lib/nodes/file-sealing.test.js) uses the latter without a LAN interface. Neither test needed an expectation change.

One [Python scope test](../../../packages/ui/src/lib/codemirror/stickyScope.test.ts) failed under load. It and the [import link test](../../../packages/ui/src/lib/codemirror/importLinks.test.ts) finished parsing but read the tree from the original editor state. Long headers reproduced both failures without timing assumptions. The tests now check that parsing completed and apply an empty transaction before querying the tree.

## Evidence

Logs are in the local `20261229-spaces-tests-Yo7p9fnI` archive. The full run used a disposable home, private root, loopback-only networking, file-only name resolution, Node 24.22.3, Bun 1.5.0 and Git 2.56.1. The browser tests used a read-only mount of Chrome 159.0.8154.112. The standalone script used Node 26.15.0. The original 43 hook files matched the prior patch by Git object ID in `logs/contents.log`.

| Check | Result | Log under `logs/` |
| --- | --- | --- |
| Four representative cases before edits | 4 failed with the host root, 2 network cases failed with the private root | `original.log`, `private-root-before.log` |
| SSH and host before edits with the private root | Exit 0, 39 passed, 1 skipped | `ssh-before.log` |
| Untrusted root with a 4.5 second test timeout | Before cleanup the outer timeout stopped the runner at 17 seconds, exit 124. After cleanup the runner reported the expected failure and exited 1 on its own. | `cleanup-before.log`, `cleanup-after.log` |
| Untrusted root with the normal test timeout | The helper wait expired after 8 seconds and the runner exited 1 on its own | `cleanup-deadline.log` |
| All listeners forced to the wildcard address in a disposable network namespace | Both bind checks caught the unwanted connection, expected exit 1 | `wildcard-control.log` |
| Three test files and the standalone script | Both exited 0, 259 passed, 1 skipped | `spaces.log`, `reproduce-verified.log` |
| Match the original failures by file and full test name | 23 of 23 passed | `previous-failures.log`, `by-name.json` |
| File transfer and HTTP proxy checks | Both failures reproduced separately, 9 passed together with the final hosts file | `http-before.log`, `local-name-summary.log`, `names-reproduced.log` |
| Editor checks | Both new cases failed before the fix. All 17 files passed after it. | `parse-probe.json`, `editor-before.log`, `editor-after.log` |
| `bun run check:changed -- --base 2c8f3119fa2724878dadcc2e99002e2da88c91de` | Exit 0, no new findings | `quality-all.log` |
| `bun run test` | Exit 0. The first six packages passed 2,497 files. Web passed 18,652 tests and skipped 210. The bundled server passed 61 and skipped 1. | `full-summary.log` |
