#!/bin/sh
# Screenshots of the real desktop app, headless: runs the debug build in a virtual X server (never on your own display),
# optionally types/clicks with xdotool, and saves a PNG.
#
#   nix develop -c npx tauri build --debug --no-bundle
#   scripts/xshot.sh out.png path/to/db.vdb "mousemove 98 372 click 1" "mousemove 190 148 click --repeat 2 --delay 80 1"
#
# Each extra argument is one xdotool command. Known quirk: under Xvfb, WebKitGTK reports altKey on function keys, so F5 etc.
# do not reach their menu shortcuts here; click the toolbar or menu instead.
set -e
cd "$(dirname "$0")/.."
OUT=$(realpath -m "$1"); VDB=$2; shift 2
inner=$(mktemp)
cat > "$inner" <<'INNER'
#!/bin/sh
OUT=$1; VDB=$2; shift 2
env -u WAYLAND_DISPLAY GDK_BACKEND=x11 LIBGL_ALWAYS_SOFTWARE=1 WEBKIT_DISABLE_COMPOSITING_MODE=1 \
  ./src-tauri/target/debug/vibedb $VDB > "$OUT.log" 2>&1 &
PID=$!
sleep 8
for k in "$@"; do env -u LD_LIBRARY_PATH xdotool $k; sleep 1.5; done
env -u LD_LIBRARY_PATH import -window root "$OUT"
kill $PID
INNER
chmod +x "$inner"
env -u WAYLAND_DISPLAY nix develop -c nix shell nixpkgs#xvfb-run nixpkgs#imagemagick nixpkgs#xdotool -c \
  xvfb-run -a -s "-screen 0 1100x800x24" "$inner" "$OUT" "$VDB" "$@"
rm -f "$inner"
