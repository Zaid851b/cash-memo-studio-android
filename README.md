# Cash Memo Studio — Android TWA Project

Isolated Android Trusted Web Activity (TWA) project built with **Bubblewrap CLI `1.28.1`** for **phone-only GitHub Actions cloud builds**.

> **Status:** Phase 3B (Staging Scaffolding Only) — **No signing keys, no `assetlinks.json`, no signed APK yet.**

## Identity Separation
- **Staging Package ID:** `io.github.zaid851b.cashmemostudio.staging` (`Cash Memo Studio (Staging)`)
  - Target URL: `https://zaid851b.github.io/cash-memo-studio-staging/`
- **Future Production Package ID:** `io.github.zaid851b.cashmemostudio` (`Cash Memo Studio`)
  - Target URL: `https://zaid851b.github.io/cash-memo-studio/` *(not configured yet)*

## Pinned Build Stack
- Node.js: `20 LTS`
- `@bubblewrap/cli`: `1.28.1`
- Java / JDK: Eclipse Temurin `17`
- Gradle Wrapper: `8.11.1` (from Bubblewrap `1.28.1` template)
- Android Gradle Plugin: `8.9.1`
- `androidbrowserhelper`: `2.8.0`
- `minSdk`: `24` | `compileSdk`: `36` | `targetSdk`: `36`

## Structure
- `config/twa-manifest.staging.json` — Bubblewrap staging configuration (placeholder signing path only; no keystore).
- `android/` — Generated Bubblewrap TWA project (generated cleanly by GitHub Actions Ubuntu runner).
- `scripts/verify-apk.sh` — APK signature, package ID, `targetSdkVersion`, and SHA-256 verification script.
- `.github/workflows/scaffold-twa-staging.yml` — Non-signing scaffolding workflow (manual `workflow_dispatch`).

## Phone-Only Workflow (No Laptop Needed)
1. Open this repo in GitHub mobile app / browser → **Actions**.
2. Select **Scaffold Staging TWA (No Signing)** → **Run workflow**.
3. Wait for the Ubuntu runner to generate `android/` and verify Gradle/JDK/SDK/Manifest.
4. Future Phase 3C–3E will add a dedicated staging keystore (via GitHub Environment secrets), `assetlinks.json` on `zaid851b.github.io`, and a signed APK build workflow.

## Security Rules
- **NEVER** commit `.jks`, `.keystore`, `.p12`, `.apk`, `.aab`, passwords, tokens, or business data.
- Keep staging and production signing keys strictly separate.
