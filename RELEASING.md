# Releasing VibeDB

The version lives in `package.json`. `src-tauri/tauri.conf.json` reads it (`"version": "../package.json"`); `src-tauri/Cargo.toml`
(and the `vibedb` entry of `Cargo.lock`) must carry the same number, which `tests/version.test.ts` checks.

## Cutting a release

1. Bump the version in `package.json`, `package-lock.json` (`npm install --package-lock-only`) and `src-tauri/Cargo.toml`
   (then `cargo update -p vibedb --offline` or just build once, to refresh `Cargo.lock`). Run the tests.
2. Merge that through a pull request, then tag the merge commit and push the tag:

   ```bash
   git tag v0.2.0
   git push origin v0.2.0
   ```

3. The **Release** workflow (`.github/workflows/release.yml`) builds on three runners and attaches the installers to a
   **draft** GitHub Release named "VibeDB v0.2.0":

   | OS | Runner | Files |
   |---|---|---|
   | Linux | ubuntu-22.04 (WebKitGTK 4.1) | `.deb`, `.AppImage` |
   | Windows | windows-latest | NSIS `-setup.exe`, `.msi` |
   | macOS | macos-latest, universal (arm64 + x86_64) | `.dmg` |

4. Check the draft, write the release notes, and publish it by hand.

A manual run of the workflow (Actions > Release > Run workflow) builds the same bundles but makes no release: they are
uploaded as workflow artifacts, which is how to test packaging changes from a branch.

## Not done yet

- **Code signing.** The builds are unsigned (Windows SmartScreen and macOS Gatekeeper will warn). `release.yml` has the
  commented-out secret placeholders to fill in.
- Auto-update (no updater plugin).
- A runtime-only build (see phase 12 in [docs/PLAN.md](docs/PLAN.md)).

## File association

The bundles register `.vdb` as "VibeDB Database" (`bundle.fileAssociations`). Double-clicking a file starts `vibedb <path>`
(Windows, Linux) or sends the open event (macOS); `src/main.ts` opens it (`src/startPath.ts` also accepts `file://` URIs).
