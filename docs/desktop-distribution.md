# Rajcord Windows distribution

Rajcord uses the existing Electron client and the shared hosted React UI. Windows x64 installers are built with pinned electron-builder 26.18.0; electron-updater 6.8.11 handles signed NSIS updates. Electron remains pinned to 45.1.0. The updater's YAML parser has a scoped override to patched `js-yaml` 4.3.2, also used directly to validate its packaged trust configuration. This work does not deploy the web/API or change production infrastructure.

Use Node.js 24.15.0 or later on the Node 24 LTS line for desktop packaging. The native rebuild tool needs that version to use the patched tar dependency.

Microphone approval is stored in the app profile and scoped to the configured server origin. It survives a full quit/restart; cancelling never saves approval. **Rajcord → Reset microphone permission (leaves voice)** and the equivalent tray action remove the saved grant, disconnect voice and keep unsent chat text. Windows privacy controls remain authoritative. Camera capture stays denied; screen sharing uses its separate authorized source picker. Every microphone request/check must come from the trusted main window and frame. This approval is independent of account sign-in, device selection and automatic joins. Reset is enabled only when the hosted UI has registered support for safely leaving voice; it remains disabled with older server UI versions or while signed out. Uninstall/profile preservation also preserves the saved choice until it is reset.

## Build locally

Use Windows x64, PowerShell 7, Node 24 and pnpm 11.25.0 from the repository root. The [OBS build prerequisites](screen-sharing-handoff.md#windows-obs-publisher) include Visual Studio x64 C++ tools and Windows SDK 26100 or later.

```powershell
pnpm install --frozen-lockfile
pnpm setup:desktop
pnpm desktop:obs:setup
pnpm desktop:package
pnpm desktop:audit
python scripts/audit-obs-runtime.py artifacts/desktop/win-unpacked/resources/obs-screen
```

The local qualification build is unsigned and has no automatic update feed by default. It includes the private OBS runtime and Visual C++ DLLs. Output under `artifacts/desktop/` includes `Rajcord-Setup-<version>-x64.exe`, its blockmap and `win-unpacked/Rajcord.exe`. The version in `apps/desktop/package.json` controls the executable metadata, installer name, preload version and release tag. Public installer publication is held pending [GPL review and OBS qualification](screen-sharing-handoff.md#windows-obs-publisher).

The native source manifest maps the installer DLLs to their upstream inputs. The audited installer retains the pinned OBS FFmpeg DLLs. Public distribution requires complete corresponding-source inputs, a reproduction check and a licensing decision for the combined distribution. [Source manifest](../apps/desktop/native/obs/corresponding-source.md) · [Exact installer evidence](verification.md#native-windows-sender-cutover--2026-11-23)

v0.1.2 includes AMD AMF. Rajcord offers AMF when its packaged OBS helper initializes the encoder successfully. Physical Radeon qualification for this build is deferred beyond v0.1.2. Report AMF as unverified on Rajcord v0.1.2 and use the [physical Radeon checklist](screen-sharing-handoff.md#windows-obs-publisher) for follow-up.

The desktop build includes the isolated source picker, the versioned preparation and handoff bridge, and the app-local OBS runtime. Main authenticates the session and binding, verifies the exact source and consumes one-use authority before granting capture. OBS is the Windows desktop sender, with libopus, libdatachannel, libnice and OpenSSL in the private runtime. The inventory audit checks package contents. The PE audit verifies the helper's native import chain and rejects retired transport imports. [Screen sharing controls and consent](../README.md#screen-sharing)

`pnpm test:desktop:picker` checks the isolated picker, and `pnpm test:desktop:capture` checks the display-request boundary with test-owned synthetic WebContents video. Both use disposable profiles without database or media services. The signed-in OBS smoke and scoped audio fixtures exercise the publishing pipeline. [Windows OBS tests](screen-sharing-handoff.md#local-tests)

`pnpm test:desktop:authority` additionally uses the actual Electron session cookie/network stack against a disposable API, then captures owned synthetic WebContents video through the existing picker. It verifies distinct publication handoff, survival beyond the old preview deadline and fresh publication revocation. It requires local PostgreSQL/LiveKit test services and owns `127.0.0.1:3006`, generated accounts/database/rooms and a disposable profile. Its process-control IPC is test-only and absent from the renderer; the package excludes this smoke entry. Physical source/audio and performance qualification do not follow from it.

The identity is `com.rajcord.desktop`, product/executable/shortcut name `Rajcord`, and installer name `Rajcord-Setup-${version}-${arch}.exe`. NSIS installs per user, without elevation, with a selectable directory and Desktop/Start Menu shortcuts. Application data is stored in `%APPDATA%\Rajcord`, separately from the development `.local` profile. Uninstall preserves application data; revoke remembered devices from Settings when retiring a machine. Development profiles are not migrated automatically.

The original geometric R icon is tracked as SVG, PNG and multi-resolution ICO. Regenerate it with `node scripts/desktop-icons.mjs`; no image service or extra build dependency is needed.

Never copy `.env`, `.local`, profiles, server code, API keys or signing material into the app. The desktop archive includes compiled desktop runtime code, its icon and production npm dependencies. Compiled `*.test.js` and `*smoke.js` files are excluded from both desktop code and bundled dependencies. `pnpm desktop:audit` checks identity, excluded private/test files and update configuration; failures list the rejected archive paths. The installer uses the system's normal HTTPS trust; there is no TLS-error bypass.

## Runtime behavior

- Packaged clients always load `https://rajcord.com`; inherited `TRICORD_DEV_URL`, `TRICORD_SERVER_URL`, test profiles and smoke flags cannot redirect them. The development commands retain their existing local behavior.
- RNNoise uses the same versioned WASM and AudioWorklet served by the hosted web build. Those files are delivered with the web application, so this microphone processing feature can reach compatible installed clients through a web release.
- Closing a packaged window hides it to the tray and keeps voice connected. Double-click the tray or choose **Show Rajcord** to restore it. **Quit Rajcord** or Ctrl+Q exits and disconnects voice. If tray creation fails, closing the window quits. Development and smoke windows still quit on close. Restarting an already running app restores its window.
- The Windows executable, window, tray, and web favicon use the same citron waveform. Regenerate the assets with `node scripts/desktop-icons.mjs` after changing its geometry. The Windows title bar matches the midnight-violet Original sidebar or racing-green Retro sidebar and keeps Windows high-contrast colors when enabled. Press Alt to reveal the menu bar for clipboard and zoom commands, update checks and installation. Validated HTTP(S) message links open in the default browser through the main-process handler. Renderer-created windows/navigation, invalid link destinations, cross-origin redirects and webviews remain blocked.
- Notifications retain per-account opt-in, generic previews and click-to-open behavior. They require the app to be running, including in the tray. The installer registers the same AppUserModelID used by notifications. No login autostart is enabled.
- Context isolation, sandboxing, disabled renderer Node integration, main-frame/origin checks and narrowly scoped notification IPC remain enabled. Updates are controlled by native menus/dialogs, without privileged updater IPC exposed to hosted content.
- Voice uses the authenticated `/media/rtc` gateway with server-side LiveKit tokens and microphone-only consent. Screen sharing requires separate preparation, source and sound consent, then preview confirmation. Hiding to tray retains voice and outgoing sharing and closes incoming screen delivery. **Stop screen sharing** in the native menu or tray revokes the helper’s publication in Electron main. Updates require confirmation because restart disconnects calls.

## Signing and automatic updates

Windows may identify a Windows-unsigned installer as an unknown publisher. Windows security controls still apply when Rajcord opens it. Installations without an update trust configuration can be replaced manually with a release that includes one.

For Authenticode updates, obtain a Windows-trusted Authenticode signing certificate/service and protect its private key. The included workflow supports a PFX certificate accepted by electron-builder. HSM/cloud signing requires a reviewed signing integration. Use an isolated signing account and retain protected recovery material.

Configure these only in the protected GitHub `desktop-release` environment:

| Name                   | Kind     | Purpose                                                                            |
| ---------------------- | -------- | ---------------------------------------------------------------------------------- |
| `WIN_CSC_LINK`         | Secret   | Base64 PFX certificate, or a supported private certificate location                |
| `WIN_CSC_KEY_PASSWORD` | Secret   | Certificate password                                                               |
| `RAJCORD_PUBLISHER_DN` | Variable | Exact full `SignerCertificate.Subject` returned by Windows, including its ordering |

The OBS distribution hold currently rejects `RAJCORD_SIGNED_RELEASE=1`. After the hold is lifted in a reviewed change, supply signing values through private secret tooling, use a clean output directory when switching build modes, and verify both app and installer with Windows `Get-AuthenticodeSignature` before distribution.

Signed builds embed a fixed public GitHub repository (`Treca-Raja/rajcord-public`) and the publisher identity in `app-update.yml`. Checks run 30 seconds after startup, every six hours and from the native menu. Only stable releases are selected, with downgrades disabled. Download and restart each require user consent; quitting normally never installs an update. Drafts are invisible to the public update feed.

If session preparation fails, Rajcord reports the failure and keeps the verified download available for retry. Installer launch failures reported before shutdown also show feedback, cancel that attempt's queued quit and allow a fresh update check that revalidates the cached download. Normal user Quit remains unchanged. This uses the pinned updater's public installation API; preserve its installation flags and native update event when upgrading. Errors reported only after the process has exited still require the signed Windows acceptance checks below.

The installed stable updater checks artifact hashes against GitHub's HTTPS update metadata. Rajcord additionally uses its supported custom Windows signature verifier: Windows must report a valid **embedded** Authenticode signature for the exact file and exact trusted certificate subject. Missing publisher configuration disables the updater; unavailable PowerShell, timeout, malformed output, catalog signatures, unsigned files and different publishers block installation. Cached downloads are verified after retrieval and again immediately before installation. No GitHub token or privileged server credential ships with the client.

Version-specific sources: [v26 Windows verification API](https://www.electron.build/v26/docs/win/), [v26 auto-update guide](https://www.electron.build/v26/docs/features/auto-update/), and installed `electron-updater/out/NsisUpdater.js` / `windowsExecutableCodeSignatureVerifier.js`. The custom verifier closes the installed v6 verifier's PowerShell-unavailable fallback. The v27/v7 signed-manifest and verification behavior described on the unversioned website is **not** implemented by these stable versions. Metadata is protected by GitHub HTTPS and repository permissions; Authenticode authenticates the installer. Reassess those APIs/security requirements before upgrading either dependency. Certificate rotation requires a reviewed bridge release trusting the new exact subject while clients still trust the old signer; never disable verification to rotate.

### Rajcord-signed update metadata

This mode lets Rajcord authenticate updates without an Authenticode certificate. The Windows installer can still display an unknown-publisher or SmartScreen prompt. Rajcord checks the public GitHub release on startup and periodically. Choosing **Download and install** downloads the installer and verifies its digest before and after preparing to close Rajcord. Rajcord opens the verified installer through Windows with an Internet zone marker. If opening fails, Rajcord stays open and allows another check. The installer offers to launch Rajcord after setup completes.

Create an Ed25519 key pair using a trusted tool and keep a protected recovery copy outside the repository. Add the base64 DER SPKI **public key** as `RAJCORD_UPDATE_PUBLIC_KEY` and the base64 DER PKCS#8 **private key** as the `RAJCORD_UPDATE_PRIVATE_KEY` secret in the protected GitHub `desktop-release` environment. Only the signing step receives the private key. The initial public installer embeds the public key. GitHub attaches `rajcord-windows-update.json`, which binds the version and SHA-512 of the final installer to the Rajcord signing key. Rajcord derives the executable URL from its fixed repository and the verified version. The updater selects only newer stable versions and rejects altered metadata and installers.

Use the same key for later releases. If the key is lost or compromised, distribute a reviewed replacement installer manually to establish a new trusted key. When moving to Authenticode, continue publishing Rajcord-signed metadata alongside `latest.yml` so existing manifest-trusting clients can move to the Windows-signed build. Authenticode installations continue to require Windows signature verification for their own updates.

## Authorized release process

Include the matching Windows update in every release that changes the installed app, its bundled assets or hosted behavior that depends on new desktop capabilities. Before promoting `develop`, compare the candidate with the latest public Windows release and record which changes will reach existing installs from the hosted rollout and which need a new installer. Include the target desktop version, signing mode and update-feed verification in the same release plan. Check the old public client against the new hosted app during the rollout and verify the new client against the deployed app. Report hosted deployment and Windows publication separately, including any pending approval or acceptance check.

For a private rollout, build a higher-version installer from the matching hosted source and verify it using the [local build and audit](#build-locally). Record the exact installer SHA-256 and hand it off through the chosen private channel. Existing clients on the public GitHub feed need a manual install of the private build. Quit Rajcord from the tray before running the installer and select the existing install directory so that Windows continues to use the existing profile.

`.github/workflows/desktop.yml` builds and audits the unsigned OBS package on PRs, pushes to `develop`/`main`, and manual runs. The v0.1.2 exception allows the protected workflow to create a Windows-unsigned draft with Rajcord-signed update metadata. Before publishing the draft, attach the corresponding-source archive and notices for the exact packaged OBS, FFmpeg and transport components. Verify the source mapping and publish its checksum with the release. Linux Verify continues to own the database and server checks.

Before the first release, an authorized repository administrator must create `desktop-release` with a required maintainer reviewer, administrator bypass disabled, and a selected-branch policy allowing exactly `main`. The workflow checks those settings before entering the environment and again after approval. This change does not create or modify remote environments or secrets.

The current source repository is `Treca-Raja/rajcord-public`; desktop update/release configuration uses that canonical repository. Server Delivery and image validators use `ghcr.io/treca-raja/rajcord-public`, while existing runtime/data identifiers remain compatible. Package permissions, host pull access and saved rollback digests still need verification before an authorized server release. Desktop releases require a successful **Delivery** (`delivery.yml`) run triggered by a push of the exact current main commit. Standalone Verify and manual Delivery runs do not satisfy that provenance check. Main pushes run verification even when `HOSTING_ENABLED=false`. Do not bypass either policy or approve a production deployment merely to satisfy this prerequisite; follow the [server delivery runbook](deployment.md).

1. Review the complete outgoing changes, update the desktop version and merge the feature PR into `develop` only with authorization. Promote the reviewed integration through a separately authorized `develop` → `main` PR. Wait for the exact current main commit's push-triggered **Delivery** run to pass.
2. Obtain explicit authorization for the concrete commit, version, signing mode and draft asset upload. Manually dispatch **Windows desktop** on `main` with `publish_draft=true` and `release_tag=v<desktop version>`. Use `manifest_updates=true` to sign Rajcord update metadata and `signed=true` to enable Authenticode. Environment approval protects signing credentials and release-writing access. Branch/tag pushes alone never publish release assets.
3. The workflow builds, audits and creates a **new draft only**, including the NSIS `.exe` and `.exe.blockmap`. It includes `rajcord-windows-update.json` for manifest updates and `latest.yml` for Authenticode updates. It targets the exact approved commit and fails instead of replacing an existing release. Review the resulting files, signatures and checksums.
4. Complete the acceptance checklist below. Obtain separate explicit authorization to make the reviewed draft public. Only then publish it from GitHub's release UI (or an explicitly authorized `gh release edit v<version> --draft=false`). Publishing the draft activates it for eligible installed clients. This workflow never makes that final transition automatically.
5. Keep all previous installers/blockmaps needed by older clients. Do not enable prereleases or overwrite `latest.yml` by hand. Roll back by fixing forward with a higher version; old clients reject automatic downgrades.

No release, push, merge, environment configuration, signing purchase or infrastructure change is authorized by this runbook itself.

## Acceptance and Windows checks

Run the repository quality/runtime commands in [verification](verification.md). For install testing on a Windows account with **no existing Rajcord installation, shortcuts or personal profile**, build first, then run:

```powershell
pnpm desktop:test:install
```

The fixture refuses to replace an existing installation or personal profile. It silently installs into `.local/desktop-install`, checks executable metadata and shortcut targets, launches the installed app with loopback DevTools automation, verifies anonymous production sign-in, preload version, isolation and secure WebRTC/media APIs, then probes the installed OBS bridge with a system-only PATH and deliberately invalid SDK settings. The private software encoder must initialize. The fixture reports other usable encoders, terminates its test process and uninstalls. It checks shortcut/registration removal and profile preservation. It runs without account or microphone access. The resulting `%APPDATA%\Rajcord` test profile is retained with a fixture-ownership marker for reruns. Keep personal accounts out of the fixture profile. The test command uses a process-scoped PowerShell RemoteSigned policy and a debugging flag. Ordinary shortcuts omit debugging. Native tray/Quit and signed-in screen sharing remain part of the [manual acceptance procedure](screen-sharing-handoff.md#windows-obs-publisher).

Manual release gates (record versions, OS, signing mode and actual results in `docs/verification.md`):

- Run the interactive installer/uninstaller on Windows 11 as a standard user; check directory selection, icons, Apps & Features identity/version, shortcut AppUserModelID and absence of unnecessary UAC. Confirm uninstall preserves user data. Observe SmartScreen behavior for the chosen signing mode.
- Test tray close/restore, minimize, second launch, Ctrl+Q, OS shutdown and offline startup. Confirm voice stays connected while hidden and disconnects on Quit. Test session revocation/remembered sessions across installed restarts.
- With two authorized accounts, test sending/editing/deleting text, DMs/groups, unread state and generic opt-in toasts, including click restoration from tray. No participant names or message content may appear in OS previews.
- In the installed build, test physical microphone consent and exact microphone/speaker selection, mute/deafen, unplug/reconnect, suspension/resume and two-person listening over separate networks. Check TURN fallback. Repeat the community capacity gate when required; synthetic local media alone is insufficient.
- With explicit authorization for **two signed test releases** from an isolated test repository and a reviewed test build pinned to that repository, install version A, publish the higher version B with the same trusted publisher and valid metadata, check detection, decline/download/restart, then verify B's installed version, preserved session, messaging and voice. Never upload experimental `latest.yml` to the production feed. The production build's repository is pinned; testing another feed requires a reviewed fixture configuration/build, not a runtime override.
- For Authenticode updates, verify that a corrupted file, unsigned installer, wrong publisher, unavailable or blocked PowerShell, offline check/download and cached-file tampering block installation. Quit while a verified update is pending must not install it. Declining restart must leave the call connected. Verify recovery by retrying a valid release.
- For Rajcord-signed metadata, test two sequential versions with a disposable key and feed. Cover missing or changed metadata, a different key, older versions, changed installer bytes, declining the prompt, Windows blocking launch and preservation of the installed profile. Check that the installer receives the normal Windows Internet zone handling.

Two published test releases, real certificate signing and physical/WAN acceptance require the corresponding credentials, devices and task-scoped approvals. Unit tests and an unsigned installer build do not establish those results.
