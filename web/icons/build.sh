#!/bin/sh
# Rasterizes icon.svg with macOS QuickLook (avoids an npm image dependency) and packs favicon.ico from PNG entries.
set -e
cd "$(dirname "$0")"
tmp=$(mktemp -d)
qlmanage -t -s 512 -o "$tmp" icon.svg >/dev/null 2>&1
src="$tmp/icon.svg.png"
cp "$src" ../public/icon-512.png
for s in 192 180 48 32 16; do sips -z $s $s "$src" --out "$tmp/$s.png" >/dev/null; done
cp "$tmp/192.png" ../public/icon-192.png
cp "$tmp/180.png" ../public/apple-touch-icon.png
ICO_TMP="$tmp" node --input-type=module -e '
import { readFileSync, writeFileSync } from "node:fs";
const sizes = [16, 32, 48];
const pngs = sizes.map((s) => readFileSync(`${process.env.ICO_TMP}/${s}.png`));
const header = Buffer.alloc(6); header.writeUInt16LE(1, 2); header.writeUInt16LE(sizes.length, 4);
let offset = 6 + 16 * sizes.length;
const entries = sizes.map((s, i) => {
  const e = Buffer.alloc(16);
  e[0] = s; e[1] = s; e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6);
  e.writeUInt32LE(pngs[i].length, 8); e.writeUInt32LE(offset, 12); offset += pngs[i].length; return e;
});
writeFileSync("../public/favicon.ico", Buffer.concat([header, ...entries, ...pngs]));'
rm -rf "$tmp"
