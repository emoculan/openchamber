# OpenCode Hooks — Development and PR Handoff / Geliştirme ve PR Dosyası

> Branch / Dal: `feat/hook-management`
>
> Worktree: `/tmp/openchamber-opencode-hooks`
>
> Base: `e4c510179` (`main`)
>
> Status / Durum: implementation and focused checks complete; committed on `feat/hook-management`; independent review, runtime matrix and final PR evidence still pending. / Uygulama ve odaklı kontroller tamam; değişiklikler `feat/hook-management` dalında commit edildi; bağımsız inceleme, runtime matrisi ve nihai PR kanıtları bekliyor.

This document is the bilingual working record for the OpenCode Hooks feature. The English section is the reviewer-facing handoff; the Turkish section mirrors it for the maintainer. The module-level contract lives in [`packages/web/server/lib/hooks/DOCUMENTATION.md`](../packages/web/server/lib/hooks/DOCUMENTATION.md).

Bu belge OpenCode Hooks özelliği için çift dilli çalışma kaydıdır. İngilizce bölüm inceleyiciye yönelik teslim notudur; Türkçe bölüm aynı içeriği geliştirici için tekrarlar. Modül sözleşmesi [`packages/web/server/lib/hooks/DOCUMENTATION.md`](../packages/web/server/lib/hooks/DOCUMENTATION.md) dosyasındadır.

---

## English

### 1. What and why

OpenChamber had no first-class way to define user hooks or approve hook commands before they run. This branch adds an OpenChamber-native hooks system:

- Settings → OpenCode → **Hooks**, next to Plugins, manages global and project hook definitions.
- Hooks are grouped by package/custom category instead of rendering one card per hook. The list shows approval and enabled state, supports creating, editing, toggling, approving and deleting hooks, and switches between global and project scope.
- Hook commands never run unless the hook is **enabled** and its current **fingerprint** is approved for that scope.
- The server owns definitions, approvals and execution. OpenCode only forwards events through a managed or external plugin bridge, so edits and approvals apply on the next callback without rewriting plugins or restarting OpenCode.
- v1 exposes 11 events: `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PermissionRequest`, `PreCompact`, `SessionStart`, `Interrupt`, `SessionEnd`, `Stop`, `ModelRequest`, `ModelResolve`. Experimental or loose OpenCode mappings are visibly labeled.

The feature was built OpenChamber-native rather than as a Codex-compatible copy. The stdin/exit contract is intentionally Codex-like, but approvals, storage, runner ownership and plugin delivery belong to OpenChamber.

### 2. Architecture and data flow

1. **Settings UI** (`HooksPage.tsx`, `useHooksSettings.ts`, `lib/hooks.ts`) loads and saves scopes through `GET/PUT /api/hooks`. Writes send `{ hooks, approveIds }`; only ids named in `approveIds` receive a new approval record.
2. **Runtime** (`runtime.ts`) reads global hooks from `<dataDir>/hooks.json`, project hooks from `.openchamber/project.json` under `hooks`, and approvals from `<dataDir>/hook-approvals.json`. Project approvals live outside the repository, keyed by canonical project directory.
3. **Resolution** includes only hooks that are enabled and whose approval record matches the current fingerprint. Changing any executable field — including `enabled` — invalidates the old approval. A malformed or unreadable approvals file is never treated as approval.
4. **Runner** (`runner.ts`) executes matching hooks sequentially: global hooks, then the owning project's hooks. The project root is the working directory. Each command receives one JSON object on stdin plus `OPENCHAMBER_HOOK_EVENT`, `OPENCHAMBER_HOOK_ID` and `OPENCHAMBER_HOOK_NAME`. Timeouts kill the process tree; output is capped at 64 KiB per stream; the overall run budget is 840,000 ms.
5. **OpenCode plugin** (`plugin.ts`) is materialized for managed OpenCode and embedded in the external local plugin bridge. It registers OpenCode hooks, reads definitions on every callback, applies decisions for actionable events, and fires observe-only events without delaying OpenCode.
6. **Callback route** `POST /api/openchamber/hooks/event` requires the same-machine agent-tool authorization and a Bearer token before parsing JSON. Blocking events (`UserPromptSubmit`, `PreToolUse`, `PermissionRequest`) fail closed when a configured callback fails or times out; an inactive bridge stays a no-op.

Actionable events apply decisions; observe-only events ignore decisions in v1. `PostToolUse` cannot modify a tool result, and model events expose only non-secret routing fields.

### 3. Persisted and external contracts

| Contract | Location / shape | Notes |
| --- | --- | --- |
| Global hook definitions | `<dataDir>/hooks.json` | Unknown top-level fields survive rewrites. |
| Project hook definitions | `.openchamber/project.json` → `hooks` | Written through the project config runtime; approvals are not stored in the repository. |
| Approvals | `<dataDir>/hook-approvals.json` | Global under `global`; project under `projects[<canonical project directory>]`. |
| Hooks API | `GET/PUT /api/hooks` | Read routes report invalid/unreadable state; writes fail with `409` without changing files. |
| Hook callback | `POST /api/openchamber/hooks/event` | Authorized; 2 MiB body limit; validates `{ event, directory?, sessionID?, data? }`. |
| Plugin materialization | `<instance>/hooks/openchamber-hooks` | Managed plugin is regenerated per instance; external bridge setup is dormant when `OPENCHAMBER_AGENT_TOOL_URL` is set. |

Validation limits: up to 100 hooks per scope, unique ids matching `^[A-Za-z0-9._-]{1,80}$`, names 1–120 trimmed characters, commands 1–20,000 trimmed characters, matchers up to 500 characters and valid JavaScript regexes, timeouts 1,000–300,000 ms (default 60,000), events restricted to the catalogue.

### 4. UI and runtime surfaces

- **Shared UI:** Settings page under OpenCode next to Plugins; package/custom grouping; dialogs for create/edit/delete; target-scoped state reset when switching global/project scope; search entries; page title/metadata; 17 locale catalogs with parity test.
- **Web / Desktop Electron:** shared Settings UI; server routes, runner, managed plugin and external bridge run in the web server used by both.
- **VS Code:** the Hooks page is hidden in VS Code; shared server contracts remain available.
- **Mobile:** `hooks` is registered in the mobile settings navigation so the page is reachable in the shared mobile UI.
- **Relay:** no relay code or transport changes.

### 5. Decisions worth remembering

- Fingerprint approval instead of id-only approval: external edits cannot silently run a changed command.
- Approvals stored outside the repository: checked-in project files cannot self-approve commands.
- Server-owned execution: one enforcement point for UI and plugin; no plugin rewrite needed for edits.
- Blocking prompt rejection uses a thrown error from OpenCode's prompt hook because the pinned OpenCode release has no typed rejection API. This is labeled experimental.
- Blocking callback failures fail closed; observe-only callbacks are fire-and-forget.
- Model request headers are not forwarded because they can contain credentials.
- The UI groups hooks by the package suffix in `Name (Event)` when the suffix is a valid event name; otherwise it falls back to the translated Custom/Özel group.

Full rationale and event mapping table: [`packages/web/server/lib/hooks/DOCUMENTATION.md`](../packages/web/server/lib/hooks/DOCUMENTATION.md).

### 6. Verification performed so far

| Check | Result |
| --- | --- |
| `NODE_OPTIONS=--max-old-space-size=6144 PATH="/tmp/opencode/bun/node_modules/.bin:$PATH" bun run check:changed` | Passed (type-check, lint, dead code, ratchet, file size). The larger heap is needed in this environment. |
| UI focused tests (`bun test` on `HooksPage.test.tsx` and `hooks-settings.i18n.test.ts`) | 6 pass, 0 fail, 2,469 `expect()` calls. |
| Server focused tests (`bun x vitest run` from `packages/web` on hooks tests and opencode bridge/config tests) | 6 files, 107 tests passed. |
| Live callback checks before the worktree restart | `UserPromptSubmit` → 200 `{"ran":3}`; `PreToolUse` → 200 `{"ran":2}`. |
| Isolated dev preview after restart | `/health` ready on API `3901`, managed OpenCode on `39767`; `/api/hooks` returned 15 global hooks, all approved and enabled. |
| Plugin load check | Managed OpenCode loaded `cbm-augment.ts`, `superpowers-loader`, `hindsight-wrapper` and `openchamber-hooks`; old global plugins were not loaded in that run. |
| UI visual check | Grouped Hooks page captured locally at `/tmp/opencode/hooks-grouped-preview.png` (not committed). |
| Isolation check | Packaged OpenChamber PID `99008` and existing service PID `93870` remained untouched. |

Isolated preview settings: data `/tmp/opencode/openchamber-electron-preview`, user data `/tmp/opencode/openchamber-electron-preview-ud`, host `127.0.0.1`, UI `5173`, API `3901`, isolated `OPENCODE_CONFIG_DIR=/tmp/opencode/openchamber-electron-preview/opencode-config`.

### 7. Remaining work before opening a PR

1. Run the independent `review-changes` review of the finished diff and address findings.
2. Check the applicable issue state and acceptance per [`CONTRIBUTING.md`](../CONTRIBUTING.md): new feature behavior needs an accepted feature request or a maintainer-approved scope; link `Fixes #N` or `Part of #N`.
3. Inspect recent merged PRs and follow [`PULL_REQUEST_TEMPLATE.md`](../.github/PULL_REQUEST_TEMPLATE.md) exactly.
4. Complete the runtime matrix in a running build:
   - Web and Desktop Electron: exercise the changed Settings path and record what was seen.
   - VS Code: verify the Hooks page stays hidden.
   - Hosted mobile / Capacitor mobile: exercise the mobile Settings navigation if claimed; otherwise state that the shared UI is the same code and where it was run.
   - Relay: state that it does not run here unless the final diff touches relay code.
5. Refresh visual evidence for the current HEAD: wide/narrow settings states, light/dark themes, grouped list, dialogs and approval state. Upload screenshots/recordings with `node scripts/pr-evidence.mjs`; never commit images, recordings or logs to the branch.
6. Re-run the required checks on the final HEAD after review fixes.
7. Keep fixes on `feat/hook-management` (never on `main`) as new commits; push/open PR only with authorization.

### 7a. Commit packages

The branch is split into reviewable commits:

1. `feat(hooks): add hook definitions and approval runtime` — event catalogue, validation, fingerprints, definition storage and approvals.
2. `feat(hooks): add hook runner, callback API and plugin source` — command runner, authorized callback route, plugin materialization source, server wiring and module documentation.
3. `feat(opencode): deliver approved hooks through plugins` — managed and external OpenCode plugin integration and tests.
4. `feat(i18n): add hooks settings translations` — 17 locale catalogs and key/placeholder parity test.
5. `feat(ui): add Hooks settings page with package grouping` — Settings UI, API client, target-scoped state, navigation/search/metadata wiring and UI tests.
6. `docs(hooks): add bilingual development and PR handoff` — this bilingual development/PR record.

### 8. File map

- `packages/web/server/lib/hooks/` — events, runtime, runner, plugin, routes, tests and module `DOCUMENTATION.md`.
- `packages/web/server/lib/opencode/managed-config-file.ts` — materializes the managed hooks plugin.
- `packages/web/server/lib/opencode/external-plugin-bridge.ts` — embeds hooks setup in the external plugin bridge.
- `packages/web/server/lib/server-frame/common-request-middleware.ts` — `/api/hooks` body parsing.
- `packages/web/server/lib/server-frame/feature-routes-runtime.ts`, `packages/web/server/runtime.ts` — runtime and route wiring.
- `packages/ui/src/components/sections/hooks/` — `HooksPage.tsx`, tests and exports.
- `packages/ui/src/hooks/useHooksSettings.ts`, `useTargetScopedState.ts` — target-keyed loading and state reset.
- `packages/ui/src/lib/hooks.ts`, `packages/ui/src/lib/settings/search-hooks.ts` — API client and settings search.
- `packages/ui/src/lib/i18n/messages/hooks-settings.i18n.ts` and 17 locale catalogs — UI strings and parity test.
- `packages/ui/src/components/views/SettingsView.tsx`, `packages/ui/src/lib/settings/metadata.ts`, `pageTitle.ts`, `search.ts`, `packages/ui/src/apps/mobileSettingsNavigation.ts` — navigation, metadata, title and search wiring.
- `packages/ui/src/components/sections/DOCUMENTATION.md` — UI module documentation.
- `packages/web/server/lib/opencode/DOCUMENTATION.md` — managed/external plugin contract update.

### 9. Known open items

- Independent review is still required before publishing nontrivial code.
- Visual evidence is incomplete for PR intake (only one local grouped screenshot exists; no before/after or light/dark/narrow set yet).
- Runtime rows for VS Code and mobile have not been exercised live in this worktree yet.
- The feature issue link / accepted feature request has not been recorded in this document yet.
- Changes are committed on `feat/hook-management`; `main` is untouched at `e4c510179`.

---

## Türkçe

### 1. Ne ve neden

OpenChamber'da kullanıcıların kanca (hook) tanımlaması ve kanca komutlarının çalışmadan önce onaylanması için birinci sınıf bir yol yoktu. Bu dal OpenChamber'a özgü bir kanca sistemi ekler:

- Ayarlar → OpenCode → **Kancalar** sayfası, Eklentiler'in yanında global ve proje kanca tanımlarını yönetir.
- Kancalar tek tek kartlar yerine paket/özel kategoriye göre gruplanır. Liste onay ve etkin durumunu gösterir; kanca oluşturma, düzenleme, açma/kapama, onaylama ve silmeyi destekler ve global/proje kapsamı arasında geçiş yapar.
- Bir kanca komutu yalnızca kanca **etkinse** ve güncel **parmak izi** o kapsam için onaylıysa çalışır.
- Tanımlar, onaylar ve çalıştırma sunucunun sahipliğindedir. OpenCode yalnızca yönetilen veya harici eklenti köprüsü üzerinden olayları iletir; böylece düzenlemeler ve onaylar eklentiyi yeniden yazmadan veya OpenCode'u yeniden başlatmadan bir sonraki geri çağırmada uygulanır.
- v1 11 olay sunar: `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PermissionRequest`, `PreCompact`, `SessionStart`, `Interrupt`, `SessionEnd`, `Stop`, `ModelRequest`, `ModelResolve`. Deneysel veya gevşek OpenCode eşlemeleri görünür biçimde etiketlenir.

Özellik Codex uyumlu bir kopya olarak değil, OpenChamber'a özgü olarak geliştirildi. stdin/exit sözleşmesi bilinçli olarak Codex benzeridir; ancak onaylar, depolama, çalıştırıcı sahipliği ve eklenti teslimi OpenChamber'a aittir.

### 2. Mimari ve veri akışı

1. **Ayarlar arayüzü** (`HooksPage.tsx`, `useHooksSettings.ts`, `lib/hooks.ts`) kapsamları `GET/PUT /api/hooks` üzerinden yükler ve kaydeder. Yazma istekleri `{ hooks, approveIds }` gönderir; yalnızca `approveIds` içinde adı geçen kimlikler yeni onay kaydı alır.
2. **Çalışma zamanı** (`runtime.ts`) global kancaları `<dataDir>/hooks.json`, proje kancalarını `.openchamber/project.json` içindeki `hooks` anahtarından ve onayları `<dataDir>/hook-approvals.json` dosyasından okur. Proje onayları depo dışında, kanonik proje dizini anahtarıyla tutulur.
3. **Çözümleme** yalnızca etkin olan ve onay kaydı güncel parmak iziyle eşleşen kancaları dahil eder. Çalıştırılabilir herhangi bir alanın değişmesi — `enabled` dahil — eski onayı geçersiz kılar. Bozuk veya okunamayan onay dosyası asla onay sayılmaz.
4. **Çalıştırıcı** (`runner.ts`) eşleşen kancaları sırayla çalıştırır: önce global kancalar, sonra sahibi olan projenin kancaları. Çalışma dizini proje köküdür. Her komut stdin'de tek bir JSON nesnesi ve `OPENCHAMBER_HOOK_EVENT`, `OPENCHAMBER_HOOK_ID`, `OPENCHAMBER_HOOK_NAME` ortam değişkenlerini alır. Zaman aşımları süreç ağacını sonlandırır; her akış için çıktı 64 KiB ile sınırlanır; toplam çalışma bütçesi 840.000 ms'dir.
5. **OpenCode eklentisi** (`plugin.ts`) yönetilen OpenCode için üretilir ve harici yerel eklenti köprüsüne gömülür. OpenCode kancalarını kaydeder, her geri çağırmada tanımları okur, işlem gerektiren olaylarda kararları uygular ve yalnızca gözlem olaylarını OpenCode'u geciktirmeden ateşler.
6. **Geri çağırma rotası** `POST /api/openchamber/hooks/event`, JSON ayrıştırmadan önce aynı makine ajan aracı yetkilendirmesi ve Bearer belirteci ister. Engelleyici olaylar (`UserPromptSubmit`, `PreToolUse`, `PermissionRequest`) yapılandırılmış geri çağırma başarısız olur veya zaman aşımına uğrarsa kapalı kalır (fail closed); etkin olmayan köprü işlem yapmaz.

İşlem gerektiren olaylar kararları uygular; yalnızca gözlem olayları v1'de kararları yok sayar. `PostToolUse` araç sonucunu değiştiremez; model olayları yalnızca gizli olmayan yönlendirme alanlarını açığa çıkarır.

### 3. Kalıcı ve harici sözleşmeler

| Sözleşme | Konum / biçim | Notlar |
| --- | --- | --- |
| Global kanca tanımları | `<dataDir>/hooks.json` | Bilinmeyen üst düzey alanlar yeniden yazımda korunur. |
| Proje kanca tanımları | `.openchamber/project.json` → `hooks` | Proje yapılandırma çalışma zamanı üzerinden yazılır; onaylar depoda tutulmaz. |
| Onaylar | `<dataDir>/hook-approvals.json` | Global için `global`; proje için `projects[<kanonik proje dizini>]`. |
| Kancalar API'si | `GET/PUT /api/hooks` | Okuma rotaları geçersiz/okunamayan durumu bildirir; yazmalar dosyaları değiştirmeden `409` döner. |
| Kanca geri çağırma | `POST /api/openchamber/hooks/event` | Yetkili; 2 MiB gövde sınırı; `{ event, directory?, sessionID?, data? }` doğrulanır. |
| Eklenti üretimi | `<instance>/hooks/openchamber-hooks` | Yönetilen eklenti her örnek için yeniden üretilir; `OPENCHAMBER_AGENT_TOOL_URL` tanımlıyken harici köprü kurulumu pasiftir. |

Doğrulama sınırları: kapsam başına en fazla 100 kanca, `^[A-Za-z0-9._-]{1,80}$` ile eşleşen benzersiz kimlikler, 1–120 kırpılmış karakter isim, 1–20.000 kırpılmış karakter komut, en fazla 500 karakter ve geçerli JavaScript düzenli ifadesi olan eşleyiciler, 1.000–300.000 ms zaman aşımı (varsayılan 60.000), katalogla sınırlı olaylar.

### 4. Arayüz ve çalışma zamanı yüzeyleri

- **Paylaşılan arayüz:** OpenCode altında Eklentiler'in yanında Ayarlar sayfası; paket/özel gruplama; oluşturma/düzenleme/silme diyalogları; global/proje kapsamı değişince hedefe bağlı durum sıfırlama; arama kayıtları; sayfa başlığı/üst verisi; eşlik testli 17 dil kataloğu.
- **Web / Desktop Electron:** paylaşılan Ayarlar arayüzü; sunucu rotaları, çalıştırıcı, yönetilen eklenti ve harici köprü her ikisinin kullandığı web sunucusunda çalışır.
- **VS Code:** Kancalar sayfası VS Code'da gizlenir; paylaşılan sunucu sözleşmeleri kullanılabilir kalır.
- **Mobil:** `hooks`, paylaşılan mobil arayüzde sayfaya ulaşılabilmesi için mobil ayarlar gezintisine kaydedilir.
- **Relay:** relay kodu veya taşıma değişikliği yoktur.

### 5. Hatırlanması gereken kararlar

- Yalnızca kimlik yerine parmak izi onayı: harici düzenlemeler değişen bir komutu sessizce çalıştıramaz.
- Onayların depo dışında tutulması: depoya işlenen proje dosyaları kendi komutlarını onaylayamaz.
- Sunucu sahipliğinde çalıştırma: arayüz ve eklenti için tek zorlama noktası; düzenlemeler için eklenti yeniden yazılmaz.
- Engelleyici istem reddi, sabitlenmiş OpenCode sürümünde tipli ret API'si olmadığı için OpenCode'un istem kancasından hata fırlatılarak yapılır. Bu deneysel olarak etiketlenir.
- Engelleyici geri çağırma hataları kapalı kalır; yalnızca gözlem geri çağırmaları ateşle-unut çalışır.
- Model istek başlıkları kimlik bilgisi içerebildiği için iletilmez.
- Arayüz kancaları `Ad (Olay)` adındaki paket sonekine göre gruplar; sonek geçerli bir olay adıysa paket grubu, değilse çevrilmiş Özel grubu kullanılır.

Tam gerekçeler ve olay eşleme tablosu: [`packages/web/server/lib/hooks/DOCUMENTATION.md`](../packages/web/server/lib/hooks/DOCUMENTATION.md).

### 6. Şimdiye kadar yapılan doğrulamalar

| Kontrol | Sonuç |
| --- | --- |
| `NODE_OPTIONS=--max-old-space-size=6144 PATH="/tmp/opencode/bun/node_modules/.bin:$PATH" bun run check:changed` | Geçti (tip kontrolü, lint, ölü kod, ratchet, dosya boyutu). Bu ortamda daha büyük heap gerekiyor. |
| Odaklı arayüz testleri (`HooksPage.test.tsx` ve `hooks-settings.i18n.test.ts` üzerinde `bun test`) | 6 geçti, 0 başarısız, 2.469 `expect()` çağrısı. |
| Odaklı sunucu testleri (`packages/web` altında kanca testleri ve opencode köprü/yapılandırma testleri için `bun x vitest run`) | 6 dosya, 107 test geçti. |
| Worktree yeniden başlatması öncesi canlı geri çağırma kontrolleri | `UserPromptSubmit` → 200 `{"ran":3}`; `PreToolUse` → 200 `{"ran":2}`. |
| Yeniden başlatma sonrası izole dev önizleme | API `3901` üzerinde `/health` hazır, yönetilen OpenCode `39767`; `/api/hooks` 15 global kanca döndürdü, tamamı onaylı ve etkin. |
| Eklenti yükleme kontrolü | Yönetilen OpenCode `cbm-augment.ts`, `superpowers-loader`, `hindsight-wrapper` ve `openchamber-hooks` eklentilerini yükledi; o çalıştırmada eski global eklentiler yüklenmedi. |
| Görsel arayüz kontrolü | Gruplanmış Kancalar sayfası yerel olarak `/tmp/opencode/hooks-grouped-preview.png` dosyasına kaydedildi (commit edilmedi). |
| İzolasyon kontrolü | Paketli OpenChamber PID `99008` ve mevcut servis PID `93870` dokunulmadan kaldı. |

İzole önizleme ayarları: veri `/tmp/opencode/openchamber-electron-preview`, kullanıcı verisi `/tmp/opencode/openchamber-electron-preview-ud`, host `127.0.0.1`, arayüz `5173`, API `3901`, izole `OPENCODE_CONFIG_DIR=/tmp/opencode/openchamber-electron-preview/opencode-config`.

### 7. PR açmadan önce kalan işler

1. Tamamlanan diff için bağımsız `review-changes` incelemesini çalıştır ve bulguları gider.
2. [`CONTRIBUTING.md`](../CONTRIBUTING.md) uyarınca ilgili issue durumunu ve kabul kapsamını kontrol et: yeni özellik davranışı için kabul edilmiş özellik isteği veya bakımcı onaylı kapsam gerekir; `Fixes #N` ya da `Part of #N` bağla.
3. Son birleştirilmiş PR'ları incele ve [`PULL_REQUEST_TEMPLATE.md`](../.github/PULL_REQUEST_TEMPLATE.md) şablonunu tam uygula.
4. Çalışan bir derlemede çalışma zamanı matrisini tamamla:
   - Web ve Desktop Electron: değişen Ayarlar yolunu çalıştır ve görüleni kaydet.
   - VS Code: Kancalar sayfasının gizli kaldığını doğrula.
   - Hosted mobil / Capacitor mobil: iddia edilecekse mobil Ayarlar gezintisini çalıştır; aksi halde paylaşılan arayüzün aynı kod olduğunu ve nerede çalıştırıldığını belirt.
   - Relay: son diff relay koduna dokunmuyorsa burada çalışmadığını belirt.
5. Güncel HEAD için görsel kanıtları yenile: geniş/dar ayarlar durumları, açık/koyu temalar, gruplanmış liste, diyaloglar ve onay durumu. Ekran görüntülerini/videoları `node scripts/pr-evidence.mjs` ile yükle; görsel, video veya günlükleri dala asla commit etme.
6. İnceleme düzeltmelerinden sonra gerekli kontrolleri son HEAD üzerinde yeniden çalıştır.
7. Düzeltmeleri `feat/hook-management` dalında yeni commit'ler olarak tut (`main` asla), itme/PR açma yalnızca yetkiyle yapılır.

### 7a. Commit paketleri

Dal, incelenebilir commit'lere bölünmüştür:

1. `feat(hooks): add hook definitions and approval runtime` — olay kataloğu, doğrulama, parmak izleri, tanım depolama ve onaylar.
2. `feat(hooks): add hook runner, callback API and plugin source` — komut çalıştırıcı, yetkili geri çağırma rotası, eklenti üretim kaynağı, sunucu bağlantıları ve modül belgesi.
3. `feat(opencode): deliver approved hooks through plugins` — yönetilen ve harici OpenCode eklenti entegrasyonu ve testleri.
4. `feat(i18n): add hooks settings translations` — 17 dil kataloğu ve anahtar/yer tutucu eşlik testi.
5. `feat(ui): add Hooks settings page with package grouping` — Ayarlar arayüzü, API istemcisi, hedefe bağlı durum, gezinti/arama/üst veri bağlantıları ve arayüz testleri.
6. `docs(hooks): add bilingual development and PR handoff` — bu çift dilli geliştirme/PR kaydı.

### 8. Dosya haritası

- `packages/web/server/lib/hooks/` — olaylar, çalışma zamanı, çalıştırıcı, eklenti, rotalar, testler ve modül `DOCUMENTATION.md`.
- `packages/web/server/lib/opencode/managed-config-file.ts` — yönetilen kancalar eklentisini üretir.
- `packages/web/server/lib/opencode/external-plugin-bridge.ts` — kancalar kurulumunu harici eklenti köprüsüne gömer.
- `packages/web/server/lib/server-frame/common-request-middleware.ts` — `/api/hooks` gövde ayrıştırma.
- `packages/web/server/lib/server-frame/feature-routes-runtime.ts`, `packages/web/server/runtime.ts` — çalışma zamanı ve rota bağlantıları.
- `packages/ui/src/components/sections/hooks/` — `HooksPage.tsx`, testler ve dışa aktarımlar.
- `packages/ui/src/hooks/useHooksSettings.ts`, `useTargetScopedState.ts` — hedefe bağlı yükleme ve durum sıfırlama.
- `packages/ui/src/lib/hooks.ts`, `packages/ui/src/lib/settings/search-hooks.ts` — API istemcisi ve ayar araması.
- `packages/ui/src/lib/i18n/messages/hooks-settings.i18n.ts` ve 17 dil kataloğu — arayüz metinleri ve eşlik testi.
- `packages/ui/src/components/views/SettingsView.tsx`, `packages/ui/src/lib/settings/metadata.ts`, `pageTitle.ts`, `search.ts`, `packages/ui/src/apps/mobileSettingsNavigation.ts` — gezinti, üst veri, başlık ve arama bağlantıları.
- `packages/ui/src/components/sections/DOCUMENTATION.md` — arayüz modül belgesi.
- `packages/web/server/lib/opencode/DOCUMENTATION.md` — yönetilen/harici eklenti sözleşmesi güncellemesi.

### 9. Bilinen açık işler

- Önemsiz olmayan kodu yayınlamadan önce bağımsız inceleme hâlâ zorunlu.
- PR kabulü için görsel kanıtlar eksik (yalnızca bir yerel gruplanmış ekran görüntüsü var; öncesi/sonrası ve açık/koyu/dar seti henüz yok).
- VS Code ve mobil runtime satırları bu worktree'de henüz canlı çalıştırılmadı.
- Özellik issue bağlantısı / kabul edilmiş özellik isteği bu belgeye henüz kaydedilmedi.
- Değişiklikler `feat/hook-management` dalında commit edildi; `main` `e4c510179` konumunda dokunulmadan duruyor.
