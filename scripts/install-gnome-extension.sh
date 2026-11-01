#!/usr/bin/env bash
set -euo pipefail

project_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
extension_uuid="cybernet-dashboard@chinmay.local"
extension_root="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions"
extension_target="$extension_root/$extension_uuid"

install -d "$extension_target"
cp -a "$project_dir/gnome-extension/$extension_uuid/." "$extension_target/"
gnome-extensions enable "$extension_uuid"
printf 'Cybernet is enabled in GNOME Quick Settings. If it does not appear yet, sign out and back in.\n'
