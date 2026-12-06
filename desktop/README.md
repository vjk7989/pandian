# Pandian desktop

## Apple Silicon app

The first launch opens the set-up screen, **Set up Pandian on this Mac**;
**Continue**, then **Continue on this Mac**, opens the full Pandian workspace.
The assistant, project and document views, model picker, workflows, tabular
reviews and history use the same frontend as the server deployment. Existing
local accounts, documents, settings and conversations use their original data
paths. To use a Pandian server that you or your firm runs instead, choose
**Pandian → Change Server…** (⌘⇧,). The app has no default server and does not
open a Pandian-hosted one.

The bundled backend uses Pi for streaming OpenAI Responses and local Ollama
chat completions. Select the model and configure credentials through Pandian’s
existing controls. Other provider adapters retain their existing behavior.
For regular Assistant turns, Pi Durable records the reserved message and its
terminal result before the backend updates the chat history in Postgres. On
restart Pandian can repair an interrupted write in the original conversation.
If generation was interrupted before a result existed, the chat shows that
it was interrupted and lets you continue.

### Build and test

With Node 22.19 or newer, Go, and the macOS command line build tools installed,
run from the repository root:

```sh
npm ci --prefix backend
npm ci --prefix frontend
npm ci --prefix desktop
npm run dist --prefix desktop
npm run e2e:local --prefix desktop
npm run e2e:workspace-pi --prefix desktop
npm run e2e:pi-recovery --prefix desktop
```

`dist` fetches the native services, builds the backend and frontend, stages
them, and packages `desktop/dist/mac-arm64/Pandian.app`. The packaged tests use
isolated workspaces. The Pi chat test selects a loopback model using the regular
picker, calls Pandian’s workflow tool, and reopens the saved answer.
`e2e:pi-recovery` kills the app while an answer is streaming and again after
the answer exists but before the database has it, then checks what the reopened
chat shows; it also covers Stop and provider refusals.

`e2e:pi-live` runs the same workspace against a real provider: a rejected
key, a plain answer, web search, a document question with citations, a
follow-up, Stop, a project chat and the history after a relaunch. It needs a
key and is skipped without one:

```sh
PANDIAN_E2E_OPENAI_KEY=sk-... npm run e2e:pi-live --prefix desktop
PANDIAN_E2E_PROVIDER=anthropic PANDIAN_E2E_PROVIDER_KEY=... npm run e2e:pi-live --prefix desktop
```

`PANDIAN_E2E_PROVIDER` is `openai` (default), `anthropic`, `google`, `mistral`,
`xai` or `openrouter`; `PANDIAN_E2E_MODEL` picks another row in the model picker.
The table of providers, with the remaining variables, is at the top of
`e2e/live-providers.mjs`; only OpenAI has been run end to end. The web search
question is asked with nothing set up. DuckDuckGo may refuse automated
searches, so the step passes on either an answer with a source link or the
app's "search unavailable" notice with the turn ending normally, prints which,
and names its screenshot after it.

The key is typed into Settings and stored only in the run's temporary
workspace; it is never printed, and the saved field is masked in screenshots.
All packaged suites write screenshots to `desktop/e2e/artifacts/`.

Set `PANDIAN_E2E_VIDEO_DIR=/some/dir` to record each window the suites launch
through Playwright (`e2e:pi-*`, `e2e:workspace-pi`, `e2e:shell`, `e2e:file-access`) as a `.webm`;
the paths are printed at the end. Recording needs Playwright's ffmpeg, once:
`npx playwright-core install ffmpeg` from `desktop/`. Frames are taken
from the page four times a second and encoded when the suite ends, so a launch
`e2e:pi-recovery` kills on purpose still has a video up to the kill.

`dist:shell` builds the portable shell; `dist:win` targets Windows x64.
A build without the bundled stack has nothing to run on the computer, so its
first launch shows the connection screen, **Connect to a Pandian server**, for a
self-hosted server. `e2e:shell` checks that screen and a loopback server page
in that smaller package.

## Full local workspace on Apple Silicon

The self-contained build includes the web app, backend, database, authentication,
filesystem storage and a validated workflow catalog. **Continue** on the set-up
screen, then **Continue on this Mac**, opens a persistent local workspace without
creating an account on any server or filling out a practice questionnaire.
Optional profile details remain in Settings. Self-hosted server connections
remain available from **Pandian → Change Server…**.

This section describes the Apple Silicon build; Windows x64 has its own section
below. All local services bind to loopback; their
environment excludes shell provider credentials and reporting configuration.
Cookie-session requests go through the bundled frontend's same-origin API proxy.
Workflow assets ship with the application, so the initial workspace requires no
runtime catalog download. Local Ollama models appear in the existing model picker
when Ollama is running. Provider keys can be configured in Pandian’s Settings.

Run `npm test --prefix desktop` for the environment/catalog/gateway checks and
the schema-upgrade test, and `npm run e2e:local --prefix desktop` for the
packaged first-run flow followed by a returning-user relaunch (see "Tests"
below). The local guest uses the same authenticated API as other accounts; its
random credentials remain in this installation. Removing app data removes the
workspace.

`dist:local` produces an ad-hoc signed developer build. A public drag-to-Applications
download must use `dist:local:signed` with an Apple Developer certificate and
notarization credentials.
LibreOffice-dependent document conversions still require LibreOffice; chat,
PDF/text reading and basic workspace operations do not require it.

When hosting the Pandian web workspace, the desktop shell provides native menus,
window-state persistence, in-app downloads, OAuth popups, and a connection
screen when the server is unreachable.

The shell's bundled pages can change the connection and start the local stack.
Those operations are denied to the hosted web app and child frames. The local
frontend's main frame has one additional read-only bridge: it can obtain this
installation's generated guest credentials for **Continue on this Mac**. A
normal browser or a remote deployment receives no local guest credentials.

## Native PostgREST linkage

`local:fetch` and `local:stage` relocate the pinned macOS PostgREST binary to
`@loader_path/pg/lib/libpq.5.dylib`, including previously cached downloads.
The helper rejects unexpected non-system dependencies and audits the complete
bundled dependency closure. It does not require Homebrew or a `DYLD_*` override.
Load-command changes invalidate the arm64 binary's signature, so the helper
applies and verifies an ad-hoc signature for development. If a prior build
stopped between relocation and signing, rerunning repairs the signature only
after the dependency audit passes. Already-valid signatures are preserved. Run this before
release packaging: `dist:local:signed` must still apply Developer ID signatures
and notarize the complete app. Never patch an already signed release in place.

After fetching native binaries on macOS, run the relocation regression:

```bash
PANDIAN_NATIVE_BIN="$PWD/desktop/local-stack/bin" node --test desktop/src/local/postgrest-linkage.test.js
```

`PANDIAN_NATIVE_BIN` must point to fetched, staged, or packaged output that is
already relocated, with `postgrest` beside `pg/`. The test first audits that
actual input without modifying it, including its signature. Unmodified upstream
binaries fail even on a host with Homebrew installed. A separate mutable-copy
regression restores the upstream load command, checks repair, interrupted
signing recovery, unsafe-dependency rejection and idempotence, then moves the
copy to a path containing spaces and runs it with an empty environment.

CI runs the full regression after native fetch and the read-only input audit
again against the packaged app. Without `PANDIAN_NATIVE_BIN`, this native
integration test skips in the ordinary unit suite.

## Shortcuts

| Shortcut | Action                          |
| -------- | ------------------------------- |
| ⌘N       | New Chat (`/assistant`)         |
| ⌘1       | Assistant                       |
| ⌘2       | Projects                        |
| ⌘3       | Library                         |
| ⌘4       | Tabular Review                  |
| ⌘5       | Workflows                       |
| ⌘6       | History                         |
| ⌘,       | Settings (product settings page)|
| ⌘⇧,      | Change Server… (connect screen) |
| ⌘⇧H      | Home                            |
| ⌘[       | Back                            |
| ⌘]       | Forward                         |

On macOS the web workspace also has Back and Forward buttons beside the window
controls; they are part of the web app and hidden in a browser. The trackpad's
swipe-between-pages gesture does the same, on macOS only.

Use Ctrl in place of ⌘ on Windows. These product shortcuts apply in the web workspace.

⌘1–⌘5 follow the sidebar's own order; ⌘, goes to the product's settings page
per mac convention, so the shell's server picker lives on ⌘⇧,.

## Popups, OAuth, downloads

Three kinds of "leave the current page" exist, and the shell treats them
differently on purpose:

- **Script-driven popups** (`window.open("about:blank", …)`) become real
  child windows — this is how the MCP connector OAuth flow works: the app
  opens a blank popup, steers it through third-party consent pages, and the
  API-origin callback reports back via `window.opener.postMessage`. The whole
  chain stays inside the popup (bouncing any hop to the system browser would
  sever `window.opener` and strand the flow). Child windows are fenced: they
  never get the shell preload, http(s)-only navigation, and their own popups
  obey the same policy.
- **External links** (`target="_blank"` to a foreign origin) open in the
  default browser, as before.
- **Same-window navigations to a foreign origin** are probed with a 1-byte
  ranged GET: if the response says attachment/binary (the app's presigned
  document URLs), it downloads in-app to `~/Downloads` (no save dialog,
  Finder-style ` (2)` collision naming, dock bounce on completion);
  otherwise it opens in the default browser.

## Run against a server (dev)

To develop against a separate local frontend, start the stack per the repo
README and retarget the shell:

```bash
cd desktop
npm ci
npm start -- --server-url=http://localhost:3000
```

### Overrides (automation / e2e)

`--server-url=<url>` takes precedence over `PANDIAN_SERVER_URL`, `--local` and
saved workspace settings. A fresh installation opens the local workspace, or
the connection screen in a build without the bundled stack. Saved settings
from earlier versions open the same, except a saved self-hosted server, which
reopens that server. A saved Pandian-hosted address is
ignored and left in the file, and such an address is refused on the connect
screen and at launch. `src/workspace.js` holds these rules.
Settings live under Electron’s user data directory, normally
`~/Library/Application Support/Pandian` on macOS and `%APPDATA%\Pandian` on Windows.
Tests can select a separate profile with `PANDIAN_USER_DATA_DIR`.

| Variable                    | Effect                                          |
| --------------------------- | ----------------------------------------------- |
| `PANDIAN_SERVER_URL`           | server URL (overridden only by `--server-url=`) |
| `PANDIAN_DOWNLOAD_DIR`         | download folder instead of `~/Downloads`        |
| `PANDIAN_E2E_CAPTURE_EXTERNAL` | file path; would-be "open in browser" URLs are appended here instead of opening tabs |
| `PANDIAN_E2E_DOWNLOAD_LOG`     | file path; each finished download appends a JSONL line (`state`, `savePath`, `url`) — needed because an attached CDP automation client diverts downloads away from `setSavePath` |

## Launch the packaged Mac app

```bash
open dist/mac-arm64/Pandian.app
```

The development build uses an ad-hoc signature that macOS can verify locally.
Public releases use the Developer ID signing and notarization workflow below.

To connect to a separate Pandian deployment, use the connect screen (⌘⇧,) or
supply its server URL at launch.

```bash
open dist/mac-arm64/Pandian.app --args --server-url=http://localhost:3100
# or, without packaging:
npm start -- --server-url=http://localhost:3100
```

## Self-contained local mode

`src/local/supervisor.js` is docker-compose.yml reimplemented as a process
tree: Postgres 17 → GoTrue (its own auth migrations) → product schema,
migration ledger and bundled workflows → PostgREST → a server-only Node gateway
proxy → the backend → the Next standalone frontend. All services bind to
loopback on fixed ports (42810–42815). The supervisor supplies service URLs at
runtime; browser requests use the frontend's same-origin `/api` gateway.
The product uses the same web application and backend as the compose stack,
with filesystem storage and explicit local runtime configuration.

Per-install secrets (JWT secret, anon/service keys, DB password, signing
secrets and local guest credentials) are minted on first run into
`userData/local/secrets.json`; no installation secrets ship in the build. The
Supabase gateway accepts only this installation's anon or service-role API key
and rejects browser requests. Keys remain in the server processes; no placeholder
key or Supabase token is baked into frontend JavaScript. Documents are plain files
under `userData/local/storage` (backend `STORAGE_DRIVER=fs`); downloads use
expiring HMAC blob-token URLs instead of S3 presigning. Postgres data lives
in `userData/local/pgdata`; each service logs to `userData/local/logs/`. On Windows the `local` directory is `%LOCALAPPDATA%\Pandian\local` and on
Linux `$XDG_DATA_HOME/Pandian/local` (default `~/.local/share/Pandian/local`),
unless `PANDIAN_USER_DATA_DIR` is set.

```bash
npm run local:fetch    # once: postgres + postgrest binaries, gotrue built from source (needs go)
npm run local:build    # backend tsc + offline workflow bundle + frontend standalone
npm run start:local    # dev-mode launch straight into local mode
PANDIAN_E2E_DEV=1 npm run e2e:local   # fresh-userData first-run e2e, dev mode

npm run local:stage    # stage built app into local-stack/app for packaging
npm run dist:local     # package Pandian.app WITH the whole stack inside (ad-hoc signed)
npm run e2e:local      # same first-run e2e against the PACKAGED app
node scripts/check-app-size.mjs   # the packaged app's size per part, against its budget
```

Packaging ships bundles, not dependency trees. `local:stage` bundles the
backend with esbuild (`scripts/bundle-backend.mjs`): `dist/` holds `main.js`
(the API and its worker threads) and the parser children `process.js` and
`googleDriveExtractChild.js`, and `node_modules/` keeps only `pdfjs-dist` and
the root of `@earendil-works/pi-codemode`, which load files beside their own
modules, with their dependencies. The license files of the bundled packages ship
beside the bundle (`dist/THIRD_PARTY_NOTICES.txt` in the backend). The bundles are not
minified; a stack frame's line in `main.js` follows a `// node_modules/...` or
`// dist/...` comment naming the module it comes from.

Known limits (deliberate v1 scope): password reset by email needs an SMTP
server, so it's unavailable in local mode (stated on the connect screen);
LLM calls still need a per-user API key (Settings → API Keys) or a local
Ollama; docx→pdf renditions activate only if LibreOffice is installed (the
supervisor auto-detects `/Applications/LibreOffice.app`) — without it the
product falls back to client-side docx preview, as designed.

`local:fetch` also downloads the upstream license/copyright files for the exact
PostgreSQL, native packager, PostgREST and GoTrue versions, even when their binaries
are already cached. `local:stage` verifies and includes those notices alongside
Pandian's root `LICENSE` and `SOURCE.json` with source URLs and the build commit.
The staged files live in `local-stack/app/` and travel with the application.

## Self-contained local mode on Windows

The same local stack runs on Windows 10 and 11, x64 only. Other Windows
architectures do not offer it.

**Installer.** The Windows build is a per-user NSIS installer, so it needs no
administrator rights. It installs to `%LOCALAPPDATA%\Programs\pandian-desktop`
(the folder name comes from `package.json` `"name"`). Uninstalling keeps the
workspace. The installer is unsigned for now, so SmartScreen and Defender may
warn before it runs.

**Building from source.** Git Bash and Go are required, plus Node 22.19 or
newer. Run the scripts with `bash desktop/scripts/...`, not `npm run`: on
Windows `npm run` can pick WSL's bash instead of Git Bash. GoTrue is built from
source as `gotrue.exe`, with the carried SO_REUSEPORT patch
(`scripts/patches/gotrue-v2.189.0-windows-reuseport.patch`).

**Native binaries.** `scripts/win-dll-closure.mjs` makes `postgrest.exe`,
`gotrue.exe` and the Postgres build self-sufficient. It audits their DLL imports
with a pure-Node PE reader, copies the libpq closure next to them, adds the
app-local VC++ runtime (`VCRUNTIME140.dll` and friends, copied from System32)
and prunes the Postgres DLLs nothing imports. Anything an import names that
Windows does not provide fails the audit.

**Postgres.** It runs through `pg_ctl`, not as a supervised child, because
`postgres.exe` refuses an elevated (administrator) token and Windows has no
SIGINT for a fast shutdown. Start is `pg_ctl start -w`, stop is
`pg_ctl stop -m fast -w`, and a cluster still running at launch is stopped
first. New clusters use the builtin `C.UTF-8` locale.

**PostgREST** starts with `LC_ALL=C`: its libpq's libintl does a
non-thread-safe default-locale lookup when no locale variable is set, and the
runtime's threads race on it and abort (ADR-23).

**Data and logs.** The workspace lives under `%LOCALAPPDATA%\Pandian\local`,
not the roaming profile, because it holds a live Postgres cluster: `pgdata`,
`storage`, `secrets.json` and `logs\`. (Settings stay in `%APPDATA%\Pandian`.
With `PANDIAN_USER_DATA_DIR` set, as the test suites do, everything stays under
that directory.) Each service logs to `%LOCALAPPDATA%\Pandian\local\logs\<service>.log`; if the stack fails to start, the error and stack are
appended to `logs\boot.log`, which is the first place to look.

**Ports.** The services bind to fixed loopback ports 42810-42815. If the
workspace cannot start because Windows has reserved them (Hyper-V and WSL can),
list the reserved ranges with:

```bash
netsh int ipv4 show excludedportrange protocol=tcp
```

and release or move whichever range overlaps 42810-42815.

**Path length.** The staged local stack must keep every path within 190
characters (259 minus room for the install prefix), which
`scripts/check-app-size.mjs` enforces at packaging time.

**Known limits.** `e2e:workspace-pi` and `e2e:pi-recovery` are POSIX-only and do
not run on Windows. The set-up screen ("Set up Pandian on this Mac") is
macOS-only; on Windows the first launch goes straight to the progress page.

## Self-contained local mode on Linux

The same local stack runs on Linux x64 only, on glibc-based distributions. CI
tests it on Ubuntu 24.04.

**Packages.** The Linux build produces a `.deb` and an AppImage. The `.deb`
installs under `/opt/Pandian` (electron-builder uses the product name), with
the executable at `/opt/Pandian/pandian`; CI reads the real path from the
package listing before it checks the install. The AppImage runs from wherever
you put it, after `chmod +x`.

**Ubuntu 24.04 and the sandbox.** Ubuntu 24.04 restricts unprivileged user
namespaces through AppArmor, which Electron's sandbox needs, so the app may not
start. Either allow them system-wide:

```bash
sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0
```

(add `kernel.apparmor_restrict_unprivileged_userns=0` to a file in
`/etc/sysctl.d/` to keep it across reboots), or add an AppArmor profile for the
installed `/opt/Pandian/pandian` binary that grants the `userns` permission.
CI uses the sysctl on its Ubuntu 24.04 runner before the packaged e2e, which
runs under a virtual display (`xvfb-run`).

**Data and logs.** The workspace lives under `$XDG_DATA_HOME/Pandian/local`,
falling back to `~/.local/share/Pandian/local`: `pgdata`, `storage`,
`secrets.json` and `logs/`. Each service logs to `logs/<service>.log`; if the
stack fails to start, the error and stack are appended to `logs/boot.log`.
Settings stay in Electron's user data directory. With `PANDIAN_USER_DATA_DIR`
set, as the test suites do, everything stays under that directory instead.
Uninstalling keeps the workspace.

**Building from source.** Node 22.19 or newer and bash are enough; there is no
Go step, because `local:fetch` downloads the official GoTrue and PostgREST
release binaries. Staging drops the musl-only native packages, which are dead
weight under Electron's glibc.

**Extraction.** On Linux the backend normally launches its document-extraction
child through `prlimit` with an address-space limit. Under Electron that limit
is omitted, because Electron's V8 reserves far more virtual address space at
startup and the child would crash with SIGTRAP; the data limit, core limit and
heap cap still apply (ADR-24).

**Ports.** The services bind to the same fixed loopback ports, 42810-42815.

**OpenSSL.** The bundled Postgres build ships OpenSSL 1.1, used only by the
`pgcrypto` extension (ADR-22).

## Signing & notarization (for a distributable release)

The development builds use an ad-hoc signature for local testing. To hand a `.dmg` to end users
without the "damaged" Gatekeeper block, the build must be **signed with a
Developer ID and notarized by Apple**. Only the org that owns the Apple Developer
account can do this — the certificate is org-held and never needs to touch a
contributor's machine. The config is already wired (`electron-builder.release.json`,
`assets/entitlements.mac.plist`); the release build is `npm run dist:signed`, which
signs and notarizes when three environment variables are present.

### One-time setup (org account holder)

1. **Apple Developer Program membership** ($99/yr) for the org.
   `developer.apple.com` → Account → enroll (as an Organization).

2. **Create a "Developer ID Application" certificate.** In Xcode:
   Settings → Accounts → (add the org Apple ID) → *Manage Certificates…* → **+**
   → **Developer ID Application**. This installs the certificate **and its
   private key** into the login keychain. (No Xcode? `developer.apple.com` →
   Certificates → **+** → *Developer ID Application*, then double-click the
   downloaded `.cer` to import — but the machine that generated the CSR must
   hold the private key.)

   Confirm it's there:
   ```bash
   security find-identity -v -p codesigning
   # → look for "Developer ID Application: <Org Name> (TEAMID)"
   ```

3. **Note the Team ID** (10 chars): `developer.apple.com` → Membership details.

4. **Create a notarization credential** — an app-specific password is simplest:
   `appleid.apple.com` → Sign-In and Security → **App-Specific Passwords** →
   generate one (label it e.g. `notarytool`). Copy the `xxxx-xxxx-xxxx-xxxx`
   value. *(For CI, prefer an App Store Connect API key instead — see below.)*

### Build a signed + notarized release

With the certificate in the keychain, set the three env vars and run the signed
build. electron-builder signs with the Developer ID cert, submits to Apple's
notary service, waits for the ticket, and **staples** it to the app:

```bash
export APPLE_ID="appleid@your-org.com"
export APPLE_APP_SPECIFIC_PASSWORD="xxxx-xxxx-xxxx-xxxx"
export APPLE_TEAM_ID="ABCDE12345"

npm run dist:signed
# → dist/Pandian-<version>-arm64.dmg  and  .zip  (signed, notarized, stapled)
```

Notarization typically takes a few minutes; electron-builder blocks until Apple
returns the ticket. Verify the result:

```bash
codesign --verify --deep --strict --verbose=2 "dist/mac-arm64/Pandian.app"
xcrun stapler validate                          "dist/mac-arm64/Pandian.app"
spctl -a -vvv -t install                        "dist/mac-arm64/Pandian.app"
# the spctl line should print: source=Notarized Developer ID
```

A user who downloads that `.dmg` gets a normal double-click launch — no
"damaged" warning, no Terminal workaround.

### Doing it in CI (recommended for real releases)

So the certificate lives only as encrypted secrets and never on a laptop:

- Export the cert **with its private key** as a `.p12`
  (Keychain Access → right-click the identity → Export), base64-encode it, and
  store it as a secret (`MAC_CERT_P12_BASE64`) plus its export password
  (`MAC_CERT_PASSWORD`).
- In the workflow, decode it and either set `CSC_LINK`/`CSC_KEY_PASSWORD` (which
  electron-builder imports into a temp keychain automatically) or import it
  yourself with `security import`.
- Provide notary creds as secrets. For CI an **App Store Connect API key** is
  cleaner than an app-specific password: `developer.apple.com` → Users and
  Access → Integrations → **App Store Connect API** → generate a key with
  *Developer* access, download the `.p8` once, and set `APPLE_API_KEY` (path to
  the `.p8`), `APPLE_API_KEY_ID`, and `APPLE_API_ISSUER`; electron-builder's
  `notarize` picks these up in place of the Apple-ID trio.
- Run `npm run dist:signed` and upload the `dmg`/`zip` as release assets.

> The signed path is documented and pre-wired but **can only be exercised with
> the org's certificate**. The development build and the packaged e2e run in CI
> on every change (`.github/workflows/desktop.yml`, see "Tests" below); the
> signed build is the one step CI cannot take.

### Signing the self-contained build (`dist:local:signed`)

The self-contained app is harder to sign than the plain shell for one
reason: **notarization requires every nested Mach-O in the bundle to carry
its own hardened-runtime signature** — that's postgres and its ~10 dylibs,
gotrue, postgrest, and any native `.node` modules in the backend's
production dependencies. electron-builder signs only the binaries it is
told about (`mac.binaries`), and the exact set changes whenever a pinned
version changes, so the config is **generated, never hand-maintained**:

```bash
# prereqs: certificate in the keychain + the three APPLE_* env vars,
# exactly as in the section above, then:
npm run local:fetch && npm run local:build && npm run local:stage
npm run dist:local:signed
# = node scripts/make-signed-local-config.mjs   (scans local-stack/ for
#     Mach-O files → writes electron-builder.release.local.json with
#     extraResources + mac.binaries filled in)
#   electron-builder --mac --config electron-builder.release.local.json
```

Verify the result the same way as the shell build, plus spot-check a nested
binary and run the packaged first-run e2e against the signed app:

```bash
codesign --verify --deep --strict --verbose=2 dist/mac-arm64/Pandian.app
codesign -dv dist/mac-arm64/Pandian.app/Contents/Resources/local-stack/bin/pg/bin/postgres
xcrun stapler validate dist/mac-arm64/Pandian.app
spctl -a -vvv -t install dist/mac-arm64/Pandian.app   # → Notarized Developer ID
npm run e2e:local                                   # full boot inside the signed app
```

Two constraints worth knowing before touching anything here:
- The dylib version-name **symlinks** in `pg/lib` must survive into the
  bundle (electron-builder preserves them; the generator skips them because
  codesign resolves links — signing a link twice fails the build). The
  supervisor re-hydrates missing links at boot from `pg-symlinks.json`, but
  a **signed** bundle is sealed: hydration writing into Resources would
  break the signature, so links must be intact at packaging time. If
  `codesign --verify` fails after a repackage, check the links first.
- The entitlements file is shared with the shell build. Postgres, Go
  binaries, and Node run fine under the hardened runtime with the existing
  entitlements; do not add `com.apple.security.cs.*` exceptions
  speculatively — notarization gets stricter about them every year.

### If you choose *not* to sign

Distributing the ad-hoc signed `.dmg` still works, it's just rougher for the
downloader: the app opens as **System Settings → Privacy & Security → "Open
Anyway"**, or from Terminal with
`xattr -dr com.apple.quarantine /Applications/Pandian.app`. (macOS 15 Sequoia
removed the old Control-click → Open shortcut, so it's the Settings pane or the
`xattr` command now.) Nothing about the app is degraded — signing is purely the
download-trust gate.

## Icon

The dock icon is the Pandian logo (`frontend/src/app/icon.svg`) on a light
Big-Sur-style plate. `assets/icon.html` is the source of truth; regenerate
`assets/icon-1024.png` with:

```bash
npm run icon   # renders via Electron's Chromium; electron-builder makes the .icns
```

## Tests

`npm test` (`node --test src/local/*.test.js`) is fast and has no services to
start, with one deliberate exception:

- `src/local/upgrade.test.js` is the desktop counterpart of the repo's
  `schema-drift.yml` job, run through the app's **own** migration runner
  (`src/local/schema.js`) instead of psql. It boots a throwaway cluster from
  the fetched Postgres (`PANDIAN_LOCAL_FETCH_ONLY=postgres npm run local:fetch`
  gets just that, no Go needed), builds an installation from the pinned
  schema baseline plus the ledger such an install carries, upgrades it with
  `applySchema`, and requires the result to fingerprint identically to a
  fresh install through the same code. It also states the trap that took
  every existing workspace down once: a migration Postgres refuses inside a
  transaction block (`CREATE INDEX CONCURRENTLY`, #505) must fail under a
  one-transaction-per-file runner and succeed under `sql.js`. Without the
  binaries it skips; CI sets `PANDIAN_REQUIRE_LOCAL_STACK=1` so a missing fetch
  fails instead of skipping.

`npm run e2e:local` drives the **packaged** app (or `PANDIAN_E2E_DEV=1` for
`electron .`) through the cold first run — initdb, signup, onboarding,
project, upload, blob-token download, background text extraction, guest
sign-in twice — then quits it for real (postgres fast shutdown) and relaunches
on the same userData: the returning-user path must land in the product without
a login, replay no migrations, and still show the project and document.
Fresh-only suites never see that path, which is how the upgrade regression
above shipped.

The extraction step polls the local postgres (port 42810, password from
`userData/local/secrets.json`) for up to 120 s until the uploaded PDF's
`document_version_texts` row is `ready` with text and zero textless pages.
Only the isolated parser child writes that row; the versions API's page counts
are measured in-process at upload and stay correct even when every extraction
fails. Before #799 the child's environment allowlist dropped
`ELECTRON_RUN_AS_NODE`, so in the packaged app the child relaunched Pandian
instead of parsing, while this suite passed. A failure here names the document,
the text row and job status, and points at that cause; the screenshot is
`local-04b-extracted.png`. DOCX extraction through LibreOffice is not covered.

CI (`.github/workflows/desktop.yml`) runs both on Apple Silicon runners: the
unit job on every desktop/backend/frontend change, and the packaged job — the
full fetch → build → stage → package → e2e pipeline, ad-hoc signed — on the same
triggers. Screenshots land in the `desktop-local-e2e` artifact.

## E2E (shell flows against a running stack)

With the docker-compose stack running and the app packaged:

```bash
npm run e2e
```

Launches the **packaged** `Pandian.app` (not `electron .`, so packaging
regressions fail too) with a CDP port, drives it with Playwright: asserts the
shell connects and routes an anonymous user to `/login`, signs up a fresh
user through the real UI (local stack autoconfirms), creates a project via
the wizard, and drops screenshots in `e2e/artifacts/`. Native menu items
can't be driven over CDP — menu coverage is manual.

## Needs a human / product decision

- **Signing & notarization** — config is wired (see above); needs the org's
  Apple Developer ID to actually run.
- **Release CI** — `desktop.yml` builds and tests the development app on every
  change; a release job that signs, notarizes and publishes the `.dmg`
  needs the org certificate (see above) and is still to be added.
- **Auto-update** (electron-updater) — the `zip` target is already emitted for
  it; wiring it up is a follow-up decision.
- **`pandian://` deep links** — the email-change confirmation link still opens in
  the browser; a protocol handler would keep it in-app.
- Native drag-out of documents, dock badge for running reviews — nice follow-ups.
