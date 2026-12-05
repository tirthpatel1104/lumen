# Releasing Lumen

## 1. Build

Bump `"version"` in `package.json`, then:

```bash
npm install
npm run dist:mac      # dist/Lumen-<version>-mac-arm64.dmg (Apple Silicon) and -mac-x64.dmg (Intel)
npm run dist:win      # dist/Lumen-<version>-windows-x64-setup.exe
```

`npm run icon` redraws `build/icon.png` from `build/make-icon.py`.

## 2. Publish on GitHub

Upload the three installers to a new release **with these exact names**, so the download links in the README always point at the newest one:

| Build output | Upload as |
|---|---|
| `Lumen-<version>-mac-arm64.dmg` | `Lumen-Mac-Apple-Silicon.dmg` |
| `Lumen-<version>-mac-x64.dmg` | `Lumen-Mac-Intel.dmg` |
| `Lumen-<version>-windows-x64-setup.exe` | `Lumen-Windows-Setup.exe` |

```bash
gh release create v<version> --title "Lumen <version>" --notes-file notes.md \
  "dist/Lumen-<version>-mac-arm64.dmg#Lumen-Mac-Apple-Silicon.dmg" ...
```

(Copy or rename the files first if your `gh` doesn't support `#` labels as names.)

## 3. Tell everyone

Lumen checks the Lumen website for `update.json` and shows **“Update available”** with what's new. Update the version, date, notes and download links there:

```json
{
  "version": "1.3.0",
  "date": "5 December 2026",
  "notes": ["What's new, in plain words", "…"],
  "downloads": {
    "mac-arm64": "https://github.com/tirthpatel1104/lumen/releases/latest/download/Lumen-Mac-Apple-Silicon.dmg",
    "mac-x64":   "https://github.com/tirthpatel1104/lumen/releases/latest/download/Lumen-Mac-Intel.dmg",
    "win-x64":   "https://github.com/tirthpatel1104/lumen/releases/latest/download/Lumen-Windows-Setup.exe"
  }
}
```

## Unsigned builds

These builds aren't signed by a registered developer, so the first time:

- **Mac:** right-click Lumen › **Open** › **Open** (or System Settings › Privacy & Security › **Open Anyway**).
- **Windows:** SmartScreen shows “Windows protected your PC” › **More info** › **Run anyway**.

To remove the warnings: an Apple Developer Program membership ($99/year) with a Developer ID certificate and `npm run release:mac` (set `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`), and a Windows code-signing certificate (`CSC_LINK`, `CSC_KEY_PASSWORD`, then `npm run release:win`).
