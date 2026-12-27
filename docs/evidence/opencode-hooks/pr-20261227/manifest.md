# Hook approval review

2026-12-27 · Implementation and verification · Hook management

The review of the integration preview found two cases where a form could expose credential-shaped input or a stale approval could survive a change during notification delivery. The plugin now rejects common access key and authentication header patterns before creating a form and checks the live request again before applying the input. The managed and external bridges share this implementation.

- [Plugin](../../../../packages/web/server/lib/hooks/plugin.ts) and [regressions](../../../../packages/web/server/lib/hooks/plugin.test.js). The tests use synthetic values and pause notification delivery to change the callback, input or directory. The positive control keeps all three unchanged.
- From packages/web, `bun x vitest run server/lib/hooks/plugin.test.js -t 'credential-bearing|after notice delivery'` on the original implementation [failed all seven regressions](before-fix.log), exit 1.
- After the fix and positive control, `bun x vitest run server/lib/hooks server/lib/opencode/external-plugin-bridge.test.js` [passed all 142 cases](feature-bridge.log), exit 0.
- At the root, `bun run check:changed -- --base 975a668a00de358e9ecd621f6cf9c458186574b3` [passed](feature-quality.log), exit 0.

Credential patterns cannot identify arbitrary secrets. Keep credentials out of hook reasons and tool inputs. No user sessions or memory banks were used.
