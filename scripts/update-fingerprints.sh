#!/usr/bin/env bash
# Refreshes fingerprints/ from enthec/webappanalyzer at a given commit (default: latest main).
# Usage: scripts/update-fingerprints.sh [commit]
set -euo pipefail
cd "$(dirname "$0")/.."
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
git clone --quiet --filter=blob:none https://github.com/enthec/webappanalyzer "$tmp/wa"
git -C "$tmp/wa" checkout --quiet "${1:-main}"
commit="$(git -C "$tmp/wa" rev-parse HEAD)"
date="$(git -C "$tmp/wa" log -1 --format=%cI)"
cp "$tmp/wa/src/categories.json" fingerprints/categories.json
node -e '
const fs = require("fs"), path = require("path");
const dir = process.argv[1], out = {};
for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort())
  for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")))) { delete v.icon; out[k] = v; }
fs.writeFileSync("fingerprints/technologies.json", JSON.stringify(out));
fs.writeFileSync("fingerprints/SOURCE.json", JSON.stringify({ source: "https://github.com/enthec/webappanalyzer", commit: process.argv[2], committedAt: process.argv[3], license: "GPL-3.0", technologies: Object.keys(out).length, note: "Icons removed. Data merged from src/technologies/*.json." }, null, 2));
console.log(Object.keys(out).length + " technologies at " + process.argv[2]);
' "$tmp/wa/src/technologies" "$commit" "$date"
echo "Now run: npm test"
