# Hook notice live UI verification / Hook notice canlı arayüz doğrulaması

- Date / Tarih: 2026-12-27
- Branch / Dal: `fork/release` (hook notices merged from `feat/hook-management` at `e2ec69616e`, merge `1b138c8e98`)
- Runtime / Çalışma zamanı: Linux x64 `OpenChamber-2.12.1-linux-x86_64.AppImage`, launched with an isolated temporary `HOME`, `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_CACHE_HOME`, and Electron user-data directory; verified through Electron CDP on port `9224` and local OpenChamber API.
- Locale / Dil: `tr` (default UI). No user configuration or running production instance was modified.

## Scenarios / Senaryolar

| Scenario / Senaryo | Temporary hook and trigger / Geçici kanca ve tetikleme | Observed result / Gözlenen sonuç |
| --- | --- | --- |
| Failed `SessionStart` | Global `SessionStart` hook `exit 7`; new session created through `/api/session` | Red banner row rendered at top of session timeline: title `Kanca başarısız oldu: SessionStart`, summary `Verify Fail: error — Hook command exited with code 7`. Screenshot: [`hook-notice-fail-live.png`](hook-notice-fail-live.png). |
| Failed `UserPromptSubmit` | Global `UserPromptSubmit` hook `exit 7`; prompt submitted through `/api/session/:id/prompt` (blocked as expected) | Second red banner row rendered: title `Kanca başarısız oldu: UserPromptSubmit` with the same hook error summary; see [`hook-notice-fail-live.png`](hook-notice-fail-live.png). |
| Expanded error detail | Clicked the `SessionStart` error row | Row expanded to show `Verify Fail: error — Hook command exited with code 7`, `Event: SessionStart`, `Status: error`, and `Verify Fail (global) [verify-fail]: error — Hook command exited with code 7; exit code 7`. Screenshot: [`hook-notice-fail-expanded-live.png`](hook-notice-fail-expanded-live.png). |
| Successful `SessionStart` | Global `SessionStart` hook `exit 0`; new session created | Single grey summary row `Kanca tamamlandı: SessionStart` with `Ran 1 hook for SessionStart.` and outcome detail. Screenshot: [`hook-notice-ok-live.png`](hook-notice-ok-live.png). |

## Computed styles from Electron renderer / Electron renderer'dan hesaplanan stiller

| Element / Öğe | Computed value / Hesaplanan değer |
| --- | --- |
| Error title (`Kanca başarısız oldu: …`) | `font-weight: 600`, color `rgb(219, 95, 78)` |
| Error row container | background `rgba(218, 91, 74, 0.125)`, border `0.833333px solid rgba(218, 91, 74, 0.314)` |
| Success title (`Kanca tamamlandı: …`) | `font-weight: 400`, color `rgb(148, 145, 135)` |
| Success row container | transparent background, border width `0px` |

Note: the first successful-hook attempt printed `ok` and failed JSON validation (`Hook returned invalid JSON output`), correctly producing an error notice; repeating with `exit 0` produced the intended grey success row. The temporary hooks lived only in the isolated profile.
