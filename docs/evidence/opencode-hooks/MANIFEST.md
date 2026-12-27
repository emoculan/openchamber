# OpenCode Hooks — Visual Evidence Manifest / Görsel Kanıt Manifestosu

- Date / Tarih: 2026-12-26
- Branch / Dal: `feat/hook-management`
- Base / Taban: `e4c510179` (`main`)
- Feature request / Özellik isteği: [#9613](https://github.com/openchamber/openchamber/issues/9613)
- Runtime / Çalışma zamanı: isolated Electron dev preview served at `http://127.0.0.1:5173` on Linux; wide evidence captured in headless Chrome, runtime matrix also exercised Desktop Electron via CDP and hosted mobile at `/mobile.html` / Linux üzerinde `http://127.0.0.1:5173` adresinde izole Electron dev önizlemesi; geniş kanıtlar headless Chrome ile alındı, runtime matrisi Desktop Electron CDP ve `/mobile.html` hosted mobil üzerinde de çalıştırıldı.
- Locale / Dil: English for review readability; preview settings restored to `tr` after capture / İnceleyici okunabilirliği için İngilizce; çekim sonrası önizleme ayarları `tr` olarak geri yüklendi.
- Wide / Geniş: 1440×1100 · Narrow / Dar: 390×844 · Themes / Temalar: light / dark
- Temporary state / Geçici durum: unapproved-hook states used a temporary `lint-check (PostToolUse)` global hook; original `hooks.json` and `hook-approvals.json` were restored afterwards (`/api/hooks`: 15 hooks, all approved and enabled) / onaysız kanca durumları geçici `lint-check (PostToolUse)` global kancasıyla alındı; ardından orijinal `hooks.json` ve `hook-approvals.json` geri yüklendi (`/api/hooks`: 15 kanca, tamamı onaylı ve etkin).
- Before state / Önceki durum: none — Settings > OpenCode > Hooks is a new page / yok — Ayarlar > OpenCode > Kancalar yeni bir sayfa.
- Commit note / Commit notu: upstream `CONTRIBUTING.md` normally expects visual evidence in the PR description and flags committed evidence on the branch; these files are archived here per explicit maintainer request for this fork branch / upstream `CONTRIBUTING.md` normalde görsel kanıtı PR açıklamasında bekler ve dala commit edilen kanıtı işaretler; bu dosyalar bu fork dalı için açık bakımcı talebiyle burada arşivlendi.

| File / Dosya | Scenario / Senaryo | Viewport / Theme |
| --- | --- | --- |
| `wide-light-hooks.png` | Wide Hooks settings page with 5 package groups / 5 paket gruplu geniş Kancalar ayarları sayfası | 1440×1100, light |
| `wide-dark-hooks.png` | Wide Hooks settings page, dark theme / Geniş Kancalar ayarları, koyu tema | 1440×1100, dark |
| `wide-light-add-dialog.png` | New hook editor dialog with validation-ready fields / Yeni kanca düzenleyici diyaloğu | 1440×1100, light |
| `wide-dark-approval-warning.png` | Approval warning notice and Approve all action / Onay uyarısı ve tümünü onayla aksiyonu | 1440×1100, dark |
| `wide-dark-approval-row.png` | Unapproved hook row with Needs approval pill / `Needs approval` etiketli onaysız kanca satırı | 1440×1100, dark |
| `wide-dark-approval-dialog.png` | Approval confirmation dialog for the unapproved hook / Onaysız kanca için onay onay diyaloğu | 1440×1100, dark |
| `narrow-light-hooks.png` | Narrow mobile Hooks settings page top / Dar mobil Kancalar ayarları üst bölümü | 390×844, light |
| `narrow-light-hooks-list.png` | Narrow mobile grouped hooks list / Dar mobil gruplu kanca listesi | 390×844, light |
| `narrow-dark-hooks.png` | Narrow mobile Hooks settings page top, dark / Dar mobil Kancalar ayarları üst, koyu | 390×844, dark |
| `narrow-dark-hooks-list.png` | Narrow mobile grouped hooks list, dark / Dar mobil gruplu kanca listesi, koyu | 390×844, dark |
| `narrow-dark-add-dialog.png` | Narrow mobile new hook editor dialog / Dar mobil yeni kanca diyaloğu | 390×844, dark |

## Verification logs / Doğrulama günlükleri

| File / Dosya | Command / Komut | Result / Sonuç |
| --- | --- | --- |
| [`hooks-final-verified.log`](hooks-final-verified.log) | Focused hooks server tests in `packages/web` / `packages/web` odaklı hooks sunucu testleri | 5 files, 89 tests passed / 5 dosya, 89 test geçti |
| [`check-changed-hook-fixes-final.log`](check-changed-hook-fixes-final.log) | `node scripts/check-changed.mjs --fast` | i18n parity, type-check, lint, ratchet, file size passed; 114 pre-existing unrelated react-hooks warnings omitted / tüm kontroller geçti; ilgisiz 114 mevcut uyarı çıkarıldı |
| [`ui-hooks-test-final.log`](ui-hooks-test-final.log) | `bun test --conditions=openchamber-source ./src/components/sections/hooks/HooksPage.test.tsx` in `packages/ui` / `packages/ui` içinde HooksPage UI testi | 8 pass, 47 expect() calls / 8 test geçti |
| [`fork-hooks-server-test.log`](fork-hooks-server-test.log) | Focused hooks server tests in `packages/web` on `fork/release` / `fork/release` üzerinde `packages/web` odaklı hooks sunucu testleri | 5 files, 89 tests passed / 5 dosya, 89 test geçti |
| [`fork-hooks-ui-test.log`](fork-hooks-ui-test.log) | Focused hooks UI and i18n tests in `packages/ui` on `fork/release` / `fork/release` üzerinde `packages/ui` odaklı hooks UI ve i18n testleri | 2 files, 9 tests passed / 2 dosya, 9 test geçti |
| [`fork-appimage-2.12.0.log`](fork-appimage-2.12.0.log) | Local Linux x64 AppImage build and verification on `fork/release` (workflow steps) / `fork/release` üzerinde yerel Linux x64 AppImage derlemesi ve doğrulaması (workflow adımları) | AppImage, packaged OpenCode server and `latest-linux.yml` verified / AppImage, paketlenmiş OpenCode sunucusu ve `latest-linux.yml` doğrulandı |

## Hook notice timeline verification / Hook notice zaman çizelgesi doğrulaması (2026-12-27)

- Feature / Özellik: hook run notices in the session timeline (`feat/hook-management` commit `e2ec69616e`, merged to `fork/release` at `1b138c8e98`).
- Runtime / Çalışma zamanı: Linux x64 AppImage 2.12.1 in an isolated temporary profile via Electron CDP; details and computed styles in [`live-hook-notices-verify.md`](live-hook-notices-verify.md).
- Logs / Günlükler:

| File / Dosya | Command / Komut | Result / Sonuç |
| --- | --- | --- |
| [`fork-hooks-notices-server-test.log`](fork-hooks-notices-server-test.log) | Focused router/plugin notice server tests in `packages/web` on `fork/release` / `packages/web` odaklı notice sunucu testleri | 4 files, 77 tests passed / 4 dosya, 77 test geçti |
| [`fork-hooks-notices-ui-test.log`](fork-hooks-notices-ui-test.log) | Focused notice UI and i18n tests in `packages/ui` on `fork/release` / `packages/ui` odaklı notice UI ve i18n testleri | 3 files, 61 tests passed / 3 dosya, 61 test geçti |
| [`fork-hooks-notices-parity-test.log`](fork-hooks-notices-parity-test.log) | Native timeline notice parity test in `packages/ui` (isolated run) / `packages/ui` yerel timeline notice parity testi (izole çalıştırma) | 83 pass, 0 fail / 83 test geçti |
| [`fork-appimage-2.12.1.log`](fork-appimage-2.12.1.log) | Local Linux x64 AppImage 2.12.1 build and verification on `fork/release` / `fork/release` üzerinde yerel Linux x64 AppImage 2.12.1 derlemesi ve doğrulaması | AppImage, packaged OpenCode server, native modules and `latest-linux.yml` verified / AppImage, paketlenmiş OpenCode sunucusu, yerel modüller ve `latest-linux.yml` doğrulandı |

- Combined UI + parity invocation note: one combined run hit the pre-existing `height: auto` vs `height: 0px` transition flake in the parity fixture; the isolated parity run archived above passed 83/83. / Birleşik UI + parity çalıştırması parity fixture'ındaki mevcut `height: auto` vs `height: 0px` geçiş dalgalanmasına takıldı; yukarıda arşivlenen izole parity çalıştırması 83/83 geçti.

| Screenshot / Ekran görüntüsü | Scenario / Senaryo |
| --- | --- |
| [`hook-notice-fail-live.png`](hook-notice-fail-live.png) | Collapsed red error rows for failed `SessionStart` and `UserPromptSubmit` hooks in the session timeline / Oturum zaman çizelgesinde başarısız `SessionStart` ve `UserPromptSubmit` kancaları için daraltılmış kırmızı hata satırları |
| [`hook-notice-fail-expanded-live.png`](hook-notice-fail-expanded-live.png) | Expanded error detail with event, status, hook identity, exit code and reason / Olay, durum, kanca kimliği, çıkış kodu ve gerekçeli genişletilmiş hata ayrıntısı |
| [`hook-notice-ok-live.png`](hook-notice-ok-live.png) | Grey success summary row for a successful `SessionStart` hook / Başarılı `SessionStart` kancası için gri başarı özet satırı |

## Release separation on 2026-12-27

The [paired Linux AppImage runs](separation-20261227/manifest.md) cover hook consent on the feature branch and the same approved configuration on the recovery branch. Both runs preserved the existing settings.
