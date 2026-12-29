#!/usr/bin/env bash
# Runs the installed package on a virtual screen and shows what a person would see.
# Pictures go to the log as text: the storage for artifacts has a small quota.
set -euo pipefail
shot() {
  import -window root /tmp/shot.png
  convert /tmp/shot.png -resize 1000x -colors 64 -quality 40 /tmp/shot.jpg
  echo "PICTURE $1 $(identify -format '%k' /tmp/shot.png) colors"
  base64 -w 0 /tmp/shot.jpg
  echo
  echo "END $1"
  mkdir -p /tmp/shots; cp /tmp/shot.png "/tmp/shots/$1.png"
}
rm -rf ~/.local/share/space.vvvion.desktop
RUST_LOG=info vvvion-space-desktop > /tmp/app.log 2>&1 &
app=$!
trap 'echo "--- app log"; tail -n 60 /tmp/app.log' EXIT
sleep 30
kill -0 "$app"
xdotool search --name "VVVion Space" || true
# The first section is drawn by the program itself; the server of the apps answers a guest too.
shot home
xdotool mousemove 90 382 click 1; sleep 6; shot services
xdotool mousemove 90 604 click 1; sleep 4; shot connect
xdotool mousemove 90 784 click 1; sleep 4; shot settings
# The way in, from the header.
xdotool mousemove 1110 30 click 1; sleep 4; shot login
xdotool mousemove 90 350 click 1; sleep 12; shot site
kill -0 "$app"
# A second start hands over to the first one.
timeout 20 vvvion-space-desktop "vvvion://open/c/apps" || true
sleep 12
kill -0 "$app"
shot apps
# The menu button of the header leaves only icons.
xdotool mousemove 27 22 click 1; sleep 3; shot icons
kill "$app"
