# Releasing the desktop app

Installed copies of OurTube check
`https://github.com/Marvelousshivam/OurTube/releases/latest/download/latest.json`
a few times a day and offer new versions. They only install an update signed
with the project's updater key. The `release` workflow
(`.github/workflows/release.yml`) builds the installer, signs it and publishes
the GitHub Release.

## One-time setup: the updater signing key

1. Generate the key pair (PowerShell, from the repo root) and set a password
   when asked:

   ```powershell
   npx tauri signer generate -w "$HOME\.tauri\ourtube.key"
   ```

   This writes `ourtube.key` (private, keep it secret) and `ourtube.key.pub`
   (public).

2. Put the public key in `src-tauri/tauri.conf.json`: replace
   `REPLACE_WITH_OURTUBE_UPDATER_PUBLIC_KEY` in `plugins.updater.pubkey` with
   the full contents of `ourtube.key.pub`. The public key is not a secret, so
   it is committed.

3. In GitHub, open the repo's Settings > Secrets and variables > Actions and
   add two repository secrets:

   | Name | Value |
   | --- | --- |
   | `TAURI_SIGNING_PRIVATE_KEY` | the full contents of `ourtube.key` |
   | `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | the password from step 1 |

4. Back up `ourtube.key` and its password somewhere safe. If they are lost,
   installed copies can no longer be updated and everyone has to reinstall by
   hand.

The workflow stops with a clear error if step 2 or 3 is missing.

## Each release

```sh
npm run release:version 1.1.0      # sets tauri.conf.json and Cargo.toml
git commit -am "release: v1.1.0"
git tag v1.1.0
git push origin desktop v1.1.0
```

The tag must match the version, or the workflow refuses to run. When it
finishes, the release page has `OurTube_1.1.0_x64-setup.exe`, its `.sig`
signature and `latest.json`, and installed copies pick it up within a few
hours (or straight away from Settings > Desktop App > Check for updates).

Builds made before the updater existed (1.0.0 and earlier) can't update
themselves: install the first updater-enabled release by hand once.

## Notes

- Local `npm run desktop:build` does not need the private key. The signed
  updater artifacts are only produced with `--config
  src-tauri/tauri.release.conf.json`, which only the release workflow passes.
- `requireSignedVersion` is on: an update is rejected unless its signature
  names the same version as `latest.json`, which blocks downgrade tricks.
- The updater signature is not Windows code signing. Without an
  Authenticode certificate, SmartScreen still warns on the first install.
