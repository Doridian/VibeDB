# VibeDB

A desktop database builder in the spirit of the classic late-90s desktop database tools: tables, relationships,
queries, forms, reports and VBA-style code, all in one `.vdb` file, with a Windows 98 look.

<!-- Screenshot placeholder: add docs/screenshot.png (the Database Window with the Vibe Traders sample) and uncomment
![VibeDB showing the Vibe Traders sample database](docs/screenshot.png)
-->

VibeDB uses [VibeBasic](https://github.com/Stigern/VibeBasic) (MIT) as its language engine and UI toolkit. It is
included as a git submodule in `vendor/vibebasic`.

Status: early; see [docs/PLAN.md](docs/PLAN.md) for what exists and what is planned.

## Install

Download the installer for your system from the [Releases](https://github.com/Doridian/VibeDB/releases) page:

| System | File |
|---|---|
| Linux | `.deb` (Debian, Ubuntu) or `.AppImage` (`chmod +x`, then run) |
| Windows | `-setup.exe` or `.msi` |
| macOS | `.dmg` (universal: Apple Silicon and Intel) |

The builds are not code-signed yet, so Windows SmartScreen and macOS Gatekeeper may ask you to confirm the first start.
Installing registers the `.vdb` file type: double-click a database to open it, or run `vibedb path/to/file.vdb`.

## Try it

Start VibeDB, choose **Help > Sample Database...** and pick a file name: it builds **Vibe Traders**, a fictional importer
with 8 related tables, ~2,400 order lines, saved queries and a code module, and opens it.

## Build from source

Clone with the submodule:

```bash
git clone --recurse-submodules git@github.com:Doridian/VibeDB.git
cd VibeDB
# or, in an existing clone:  git submodule update --init
```

**With Nix** (a flake provides Node, Rust and the WebKitGTK libraries):

```bash
nix develop
npm ci
npm run tauri dev                      # run with hot reload
npx tauri build --bundles deb          # or appimage; installers land in src-tauri/target/release/bundle/
```

**Without Nix**: install Node 24+, Rust 1.94+ and the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/)
for your OS (on Debian/Ubuntu: `libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libsoup-3.0-dev libssl-dev patchelf`), then
the same `npm ci` and `npm run tauri dev` / `npx tauri build`.

More in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md); how releases are made is in [RELEASING.md](RELEASING.md).

## License

MIT, see [LICENSE](LICENSE). VibeBasic in `vendor/vibebasic` keeps its own MIT license.
