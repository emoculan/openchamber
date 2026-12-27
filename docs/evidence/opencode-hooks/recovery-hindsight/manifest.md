# Hindsight recovery verification

Date 2026-12-27 UTC. Work package OpenChamber hook recovery, `feat/hook-management`. Role Hindsight integration and verification.

## Outcome

The installed local Hindsight no-LLM endpoint was healthy and connected to its database. The existing legacy bank was left untouched. The new project bank initially returned HTTP 404 from an otherwise verified endpoint. Hindsight 1.3.2 calls `_require_bank_exists` before retrieval and raises a bank-specific 404 for a missing bank. The no-LLM wrapper verifies the policy response header before interpreting that error.

The user authorized one fixed branch decision in the new project bank. Its synchronous explicit MCP retain returned a successful acknowledgment. A read-only verification returned exactly one matching result. No other real memory data was written or retrieved as part of the fixture tests. The real fact text, bank ID, document ID, and credentials are omitted here.

The installed client and its source now map an exact verified new-bank recall 404 to an empty result. An unmatched bank name, a generic or malformed 404, an unverified policy header, a legacy-bank recall 404 and a retain 404 still fail. No service restart or vendor change was performed for this client fix.

## Source and deployment

- `../hooks/plugins/hindsight-wrapper/memory-client.mjs`
- `../hooks/plugins/hindsight-wrapper/tests/session-memory.test.mjs`
- `~/.local/share/hindsight/session-memory/memory-client.mjs`

The source files were added in the existing sibling branch staging area before this task. The recovery change was applied only to working copies and the installed client. The preexisting staged blobs and other files were preserved. Each target was checked before replacement. The installed and source client SHA-256 after deployment is `cc5cf6035927f767e61c01859be7cef6d8ed222834a03d926810b3743c8a2a81`. The source test SHA-256 is `62f7c1d08008d60bfcb36d2c0ee991539f69b0bb11e27e3f6ff293c1481d1eb7`.

Rollback copies and a hash manifest are under the private local Hindsight `missing-bank-fix-backup-20261227T145337543901Z` directory. The previous client SHA-256 is `5bc566fd9594cebe9f30195fb5657d1bbfd1aaefd42f37d5c1d36dd1692a7816`; the previous source test SHA-256 is `283202d67d1bf280efc5144455281b76b543c501a527863406f7a14558063759`. Restore only the specific files from that backup if needed, after checking that they have not changed concurrently.

## Reproducible checks

The three Python fixtures require OpenCode 2.6.7, Node and Python 3. They create isolated temporary homes, use only loopback HTTP, disable model catalog downloads and automatic updates, and terminate their own OpenCode process group. `HINDSIGHT_MCP_SERVER` can identify another installed wrapper path. The fixture credentials are generated locally and never logged. The fixture scripts in this directory are the successful test scripts with portable runtime paths and generated fixture credentials.

| Command | Result | Evidence |
| --- | --- | --- |
| `python3 -I -S probe.py` | Exit 0. Both directory-scoped MCP registries connected. Explicit fake recall/retain and privacy rejects passed. | [registry-e2e.log](registry-e2e.log) |
| `python3 -I -S model-probe.py` | Exit 0. A deterministic fake model selected direct MCP recall, received the fixture sentinel, and received the opt-out rejection in a separate session. | [model-e2e.log](model-e2e.log) |
| `python3 -I -S codemode-probe.py` | Exit 0. The production-default Code Mode namespace was visible, search returned the exact signature, and actual MCP invocation returned a fixture sentinel. The opt-out invocation failed without a second fake recall. | [codemode-e2e.log](codemode-e2e.log) |
| `node ../hooks/plugins/hindsight-wrapper/tests/session-memory.test.mjs` (isolated environment) | Exit 0. 11 tests passed, including exact missing-bank and other 404 handling. | [wrapper-tests.log](wrapper-tests.log) |
| Scoped `git diff --check` in the sibling repository | Exit 0. | [deployment-verification.log](deployment-verification.log) |
| Installed client with mocked fetch | Exit 0. Exact missing-bank empty; generic and unverified 404 reject. | [deployment-verification.log](deployment-verification.log) |
| Local Hindsight GET status and authorized MCP retain/read-back | Healthy no-LLM status; synchronous retain and one exact matching recall. | [live-verification.log](live-verification.log) |

## Scope and limitations

The fixture proves OpenCode API registration, directory-local MCP startup, direct and Code Mode model selection, and the model seeing the tool result using a synthetic loopback provider and backend. It does not use a real model or provider account. The actual no-LLM local backend was separately verified through the authorized single factual record. The new client handling takes effect when a fresh MCP process loads its module; existing long-running processes were left running. Other recovery agents own the Hindsight backend/service and OpenChamber hook runtime.

## Helper warning recovery

The user authorized both locally maintained helper warning fixes on 2026-12-27 UTC. Agent Memory now emits the fixed warning `Agent Memory context is unavailable.` only when an unexpected exception is already caught and the adapter explicitly sets `AGENT_MEMORY_REPORT_HOOK_WARNING=1`. Hindsight emits `Hindsight context is unavailable.` on an unexpected CLI failure only when `HINDSIGHT_REPORT_HOOK_WARNING=1`. Both use `hookSpecificOutput.warning`, return exit zero, and include no raw exception or memory data. Expected ignore, malformed-input, disabled, opt-out and out-of-scope paths stay quiet. Native Codex invokes the helpers without these opt-ins.

The source and deployed Agent Memory versions have different context construction responsibilities. Each was changed independently so the deployed vault and handoff behavior was preserved. Hindsight's durable source, installed nested module and installed trampoline share the same warning behavior. No service restart or memory operation was part of this change.

| Path | Original SHA-256 | Deployed or working SHA-256 |
| --- | --- | --- |
| `../hooks/hooks/agent-memory/src/agent_memory/hooks.py` | `37dd06ec90fbde6722c69c177383ac22adf5c28c85a6409dfa68f21afd0dbb73` | `948eb8d6257fa03d2f16c005fa840cd8ef8e47f8c5befbfd46b862c184493fef` |
| `~/.codex/codex-agent-memory/src/agent_memory/hooks.py` | `99f5fc7e6803c4f229890c7e97d4baef6edbbb5253ef8f3f95bddf7aef135eb3` | `2b209c2b6dafddd00466c9f09b6d06d4c47ca7cb7db7bdbddf598c7f95429f91` |
| `../hooks/hooks/agent-memory/tests/test_hook_warnings.py` | New test | `ead5bf53caf6d02390773550eee884843c2ab95b43e99a79d4b85e19cbc057d3` |
| `../hooks/plugins/hindsight-wrapper/codex-hook.mjs` and `~/.local/share/hindsight/session-memory/codex-hook.mjs` | `8765ee8d727bb94f5085165a4709e4ef79987a9a3eebf7366b48b208b9215d5c` | `cd888ed795ea006aea9e5969f99e713cadccf1783e27e8f1af125a0af1b72745` |
| `~/.local/share/hindsight/codex-hook.mjs` | `74deddebbcd6e1955eef60b5222fc9d802f80a38e35fafd77f65d5fa9b00ee8c` | `b43bec0b52fbad7a901efbb7f07d07cbb5a369809eb7430d328958402ce638fa` |
| `../hooks/plugins/hindsight-wrapper/tests/test_hook_warning.py` | New test | `39fd405619ace87c1fb5957d98f56fd9d9d6d880b5abdafd98388d92e65dce90` |

The prior staged source blobs `fafc85bbf7f504be6704ad4241c97dbae1571f4a` and `b95b913acc4ce8763c915b3c433ce4a47ad5cd92` were checked before each atomic replacement and preserved. New source tests were added as unstaged files. Original files and a manifest are in the private local Hindsight `helper-warning-fix-backup-20261227T150846946077Z` directory. Restore only the recorded files after verifying their current hash against the manifest, and remove only the newly added tests if rolling back the source updates.

The seven postdeployment commands exited zero. Agent Memory source and actual installed helper each passed three mocked tests. Hindsight source, actual installed nested helper and actual installed trampoline each passed the CLI fault and normal/expected-skip scenarios. The Hindsight existing Node suite passed all 11 cases and scoped source `git diff --check` passed. The tests use fixture HOME and inputs, deliberate synthetic faults, and no actual memory read/write. [Helper warning verification log](helper-warning-verification.log)
