# Explicit OpenCode V2 Codebase Memory repair

- Date: 2026-12-27
- Role: implementer and tester
- Work package: hook recovery, explicitly extended to the generated CBM plugin's V2 callback.
- Result: the reviewed V2 repair was applied locally using an independent guarded installer. OpenCode 1.x and the vendor binary remain unchanged. No shared running process was restarted.

The V2 callback resolves the current session identity and canonical directory on each completed tool. It rejects missing, mismatched, or invalid lookups and discards results if the session moves while a subprocess is running. Lifecycle attempts are coalesced per session and canonical directory and count as delivered only when nonempty context from a successful, unsignalled subprocess is appended to a valid result. The next completed callback can retry an empty, failed, aborted or unappendable attempt.

The external hook maintenance checkout holds the durable `hooks/agent-memory/install/prepare-opencode-cbm-v2.py` and `cbm-v2-setup.txt` fragment, plus `hooks/agent-memory/tests/test_prepare_opencode_cbm_v2.py` and `cbm-v2-acceptance.mjs`. The existing owned reader integration test was updated only to exercise the new vendor behavior. The generated plugin is still managed by its package; an unknown regenerated hash is rejected by the independent installer until explicitly reviewed. No automatic reapplication is installed.

## Verification

| Evidence | Command / scope | Result |
| --- | --- | --- |
| [cbm-v2-patcher-tests.log](cbm-v2-patcher-tests.log) | `CBM_REVIEWED_ORIGINAL=<private-original-backup> python3 -IB -S hooks/agent-memory/tests/test_prepare_opencode_cbm_v2.py` in the hook maintenance checkout | 4 pass, exit 0 |
| [cbm-v2-callback-tests.log](cbm-v2-callback-tests.log) | `node docs/evidence/opencode-hooks/cbm-v2-acceptance.mjs <installed-patched-cbm> <private-original-backup>` | PASS, exit 0; exact V1 source prefix and V1 callback, current canonical `read/grep/glob` cwd sentinels, no stale fallback, concurrent delivery once, empty/failed/signalled subprocess retry, cancellation and malformed output handled |
| [cbm-v2-model-context-tests.log](cbm-v2-model-context-tests.log) | `node <hook-maintenance-checkout>/hooks/agent-memory/tests/model-context-acceptance.mjs <owned-reader> <patched-cbm>` | PASS, exit 0; reader regressions and vendor retry/directory behavior |
| [cbm-v2-live-installed.log](cbm-v2-live-installed.log) | `node docs/evidence/opencode-hooks/cbm-v2-live-acceptance.mjs <reader> <patched-cbm> <opencode-binary> <reader-original-backup> <adapter> <reader-intermediate-backup> <cbm-original-backup>` | PASS, exit 0; actual isolated OpenCode catalog one active reader and CBM plugin, no backup plugin, initial/post-tool graph 1, moved old 0/new 1, persisted history intact, failure 0/retry 1 |
| [cbm-v2-graph-smoke.log](cbm-v2-graph-smoke.log) | Read-only MCP status, exact Function lookup and coverage on main and feature | Both indexes ready and correct checkout SHA; both had tracked local changes, so graph freshness was reported stale at check time |

The standalone callback and live provider fixtures isolate the vendor subprocess rather than touching a real graph database. The separate MCP lookup verifies both exact projects but does not establish that a previously running plugin has reloaded. The package-generated V2 source was modified only after the exact preimage was verified.

- Original vendor source SHA256: `b8fbc35a4eb8df10011a886dbb5618b20b33d0ee21ffa88fdf273ce928924437`.
- Repaired V2 source SHA256: `9683708eb13e473bffcc20eed48bc8bbe69233c6d0668cb99276119b739afea5`.
- Private rollback: hidden original backup in the local OpenCode plugin folder, suffix `.cbm-v2-backup-20261227T152655965228Z`, verified mode `0600` and original SHA256. The deployed source mode was preserved at `0600`. The fixture catalog did not load the backup.

The exact prior reader repair from [CBM-MEMORY-RECOVERY.md](CBM-MEMORY-RECOVERY.md) remains independent. Historical or unproven tool output stays intact. No broad tool-result stripping, automatic transcript retention, paid provider call, or production restart was introduced.
