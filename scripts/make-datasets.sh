#!/bin/sh
# Rebuilds datasets/text from public or local sources. Run from the repository root after `npm install`.
set -eu
out=datasets/text
mkdir -p "$out"
tmp=$(mktemp -d)
# Natsume Soseki, "Kokoro" (public domain, Aozora Bunko), converted from CP932 to UTF-8.
curl -fsSL -o "$tmp/kokoro.zip" https://www.aozora.gr.jp/cards/000148/files/773_ruby_5968.zip
unzip -o -q "$tmp/kokoro.zip" -d "$tmp"
iconv -f CP932 -t UTF-8 "$tmp/kokoro.txt" > "$out/kokoro-ja.txt"
python3 -I -c "import sys; t=open(sys.argv[1],encoding='utf-8').read()[:1400]; open(sys.argv[2],'w',encoding='utf-8').write(t[:t.rfind(chr(10))+1])" "$out/kokoro-ja.txt" "$out/kokoro-ja-small.txt"
MANWIDTH=80 man bash | col -b > "$out/bash-manual.txt"
cp LICENSE "$out/license.txt"
cp README.md "$out/readme.md"
cp package-lock.json "$out/package-lock.json"
cp node_modules/esbuild/lib/main.js "$out/esbuild-main.js"
cp /usr/share/dict/web2 "$out/words.txt"
rm -r "$tmp"
# Many small files: package.json, LICENSE and README files under 16 KB from node_modules (sorted).
rm -rf datasets/many && mkdir -p datasets/many
find node_modules \( -name package.json -o -iname 'license*' -o -iname 'readme*' \) -type f -size -16k -not -path "*/test/*" | sort | while read -r f; do
  rel=${f#node_modules/}; mkdir -p "datasets/many/$(dirname "$rel")"; cp "$f" "datasets/many/$rel"
done
