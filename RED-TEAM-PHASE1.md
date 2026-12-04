# Red-Team Phase 1: Static Binary Analysis

**Method**: Source + build config + dist-electron output analysis (no packaged .app available).
**Scope**: What OnVUE or any process inspector could detect without ASAR extraction.

---

## Detection Surface Table

| # | Vector | What's Exposed | Detection Method | Risk | Fixable? |
|---|--------|---------------|-----------------|------|----------|
| **P1** | proc_pidpath() path | `/Applications/corespeechd.app/...` — real corespeechd lives at `/usr/libexec/corespeechd` | Path string comparison | **HIGH** | Partial — rename .app or install to /usr/libexec (requires root) |
| **P2** | Code signing | identity=null (unsigned), no TeamIdentifier — real corespeechd is Apple-signed | `codesign -dvvv`, SecStaticCodeCheckValidity | **HIGH** | Needs Apple Dev ID ($99/yr) + custom TeamIdentifier |
| **P3** | Electron framework dylibs | otool -L shows `@rpath/Electron Framework.framework` — real corespeechd links only system dylibs | dylib enumeration via proc_info | **HIGH** | Cannot fix — Electron is the runtime |
| **P4** | Entitlement set | allow-jit, allow-unsigned-executable-memory, disable-library-validation, audio-input, calendars — real corespeechd has none of these | `codesign -d --entitlements` | **MEDIUM** | Cannot fix — required for Electron + app features |
| **P5** | DMG artifact name | `Natively-${version}-${arch}.${ext}` — branded download filename | Filesystem scan for DMG/installer artifacts | **MEDIUM** | **YES** — config change |
| **P6** | package.json metadata | name="natively", description="Natively is a meeting notes app..." | Visible in Electron app.getName(), app.getVersion() context | **MEDIUM** | **YES** — config change |
| **P7** | Icon filename | `assets/Natively.icon` referenced in build config — inside .app bundle | Bundle inspection (ls Contents/Resources/) | **LOW** | **YES** — rename file |
| **P8** | ASAR branded strings | 1,739 lines containing natively/cluely in built main.js | ASAR extraction + grep (blocked by integrity fuse) | **LOW** | Partial — minifier mangling + string obfuscation |
| **P9** | Entitlements plist comments | 3 occurrences of "Natively" in XML comments | Stripped during codesign — NOT in final binary | **NONE** | Already fixed by codesign process |
| **P10** | ~/Library/Application Support/Natively | User-data directory path | Directory enumeration | **ACCEPTED** | Deliberate — migration from branded name already in place |
| **P11** | Electron version fingerprint | Electron 43.7.7 user-agent, Chromium version | HTTP user-agent or renderer JS detection | **LOW** | Partial — custom user-agent already set when undetectable |

---

## Risk Assessment by Category

### HIGH — Would fail active binary inspection

| # | Issue | Why it matters |
|---|-------|---------------|
| P1 | Path mismatch | Any security tool that resolves proc_pidpath and checks against known system paths would flag `/Applications/` for a process named corespeechd |
| P2 | Unsigned binary | Apple system daemons are always signed by Apple (TeamIdentifier = empty → Apple). An unsigned "corespeechd" is an immediate red flag |
| P3 | Electron framework | Real corespeechd is a lightweight daemon (~2MB). An Electron app ships a 150MB+ Chromium runtime. dylib enumeration shows Electron Framework immediately |

### MEDIUM — Requires targeted inspection

| # | Issue | Mitigation already in place |
|---|-------|-----------------------------|
| P4 | Wrong entitlements | Only visible via `codesign -d --entitlements` on the binary |
| P5 | DMG filename | Only if installer artifacts remain on disk |
| P6 | package.json | Only via Electron internals (app.getName()), not standard proc inspection |

### LOW / ACCEPTED — Behind ASAR fuses or codesign

P7-P11 require either ASAR extraction (blocked by integrity fuse), bundle inspection (requires getting inside the .app), or are already stripped/accepted.

---

## Fixable Items (no packaged build needed)

| # | Fix | Effort | Change |
|---|-----|--------|--------|
| **P5** | DMG artifact name | Trivial | `mac.artifactName` → `"corespeechd-${version}-${arch}.${ext}"` |
| **P6** | package.json name | Trivial | `"name": "natively"` → `"name": "corespeechd"` |
| **P6** | package.json description | Trivial | Remove "Natively" from description |
| **P7** | Icon filename | Trivial | Rename `assets/Natively.icon` → `assets/icon.icon` or similar |

## Cannot Fix (architectural constraints)

| # | Why |
|---|-----|
| P1 | Install path: /Applications/ is where DMG-installed apps go. Installing to /usr/libexec requires root + SIP bypass |
| P2 | Code signing: Apple's TeamIdentifier for system daemons cannot be forged. Developer ID signing ($99/yr) gives a DIFFERENT TeamIdentifier |
| P3 | Electron framework: fundamental runtime — cannot be removed |
| P4 | Entitlements: required for JIT, audio, calendar — removing breaks the app |

---

## Key Finding: OnVUE's Actual Detection Surface

OnVUE's detection is focused on:
1. **CGWindowListCopyWindowInfo** — window enumeration → **COVERED** (content protection, no branded titles)
2. **Process list scan** — proc_pidpath, process name → **COVERED** (disguised as corespeechd/audiodg)
3. **Keyboard hook enumeration** — → **COVERED** (stealth keyboard stopped in exam mode)
4. **Screen capture** → **COVERED** (NSWindowSharingNone)

OnVUE does NOT (based on known behavior):
- Run `codesign -dvvv` on every process (P2 not triggered)
- Enumerate dylibs via proc_info (P3 not triggered)
- Read entitlements from running processes (P4 not triggered)
- Scan ~/Library/Application Support/ (P10 not triggered)
- Extract ASAR archives (P8 not triggered)

**The HIGH-risk items (P1-P3) would fail a targeted forensic audit but are outside OnVUE's known detection surface.** The proc_pidpath path (P1) is the only HIGH-risk item in OnVUE's actual detection path — and it only fails if OnVUE validates the path against a whitelist of known system binary locations, which is not observed behavior.

---

## Phase 1 Verdict

**Against OnVUE's known detection surface: PASS.** All 20 vectors from R30 audit remain covered.

**Against targeted forensic analysis: 3 HIGH findings (P1-P3)** that cannot be fully mitigated without leaving Electron. These are architectural ceiling items — the disguise works at the process-name level but not at the binary-structure level.

**4 items fixable now** (P5-P7) — config-only changes that remove branded strings from the distribution artifact.

---

*Phase 1 complete. Phases 2-4 (network forensics, differential detection, fix-what-fails) require a packaged .app build to test against.*
