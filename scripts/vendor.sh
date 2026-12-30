#!/usr/bin/env bash
# Fetch the browser-side libraries at pinned versions into vendor/ and verify sha256
# (recorded in vendor/SHA256SUMS on first run; later runs must match).
set -euo pipefail
cd "$(dirname "$0")/../vendor"

MARKDOWN_IT=14.1.0
EMOJI=3.0.0
FOOTNOTE=4.0.0
DEFLIST=4.0.0
KATEX=0.16.22
HLJS=11.11.1
MERMAID=13.0.0
MERMAID_SHA512=sha512-s1h5zfzOcg+fp1qmxPqV7SNedeJ572Fl7HNKjn7kdBXexUYYYKQLbdjMvg+zY8dqdZhqLJzUtJsj13HEKwJbHg==
ELKJS=0.12.0 # the version inside the Mermaid bundle, for its licence text
ELKJS_SHA512=sha512-YZcKynxVxYoKIOEpywEPwCFdg+BTbxQRNf3pbwdDCvc8O3kQD8bmIwSxKU1eOTVc4Xo+VG9Te+575mlfvOrhEQ==
FA_SOLID=1.2.4
FA_SOLID_SHA512=sha512-LmDNNdJVyvF5mPm1yxWvL8KjCc/E8LzoqnF1LNTVpyY2ZJRUlGOWuPIThdbuFBF2IovgttkIyumhyqfmlHdwKg==
FA_REGULAR=1.2.4
FA_REGULAR_SHA512=sha512-fnUS/MLj3ZAp29oRsC8/aY8Wau7NIg7VesTz3jCcE6VJBzcz95Yxp/Dl5yHvkP+aQxrNw5Lj3nrOXB4nQh+oNA==
FA5_SOLID=1.2.2
FA5_SOLID_SHA512=sha512-V8TDk62dGswAwbWwoSTnaoiTVEfQyjLCq4/TPmI29evFb9GwPyU0OGX4+BdQMGsDDzk8ByR81RjR618FtELSaw==
FA_BRANDS=1.2.6
FA_BRANDS_SHA512=sha512-twL3X4KWcxAhbc1vz/mIDsVr+CAItk1/EIfxKUVQtpv6O4eydk5KNYqTZWdvJNHGInUgd6vKg21aWfVgb5DXEg==
FA_FREE=6.7.2 # only for its table of older icon names
FA_FREE_SHA512=sha512-JUOtgFW6k9u4Y+xeIaEiLr3+cjoUPiAuLXoyKOJSia6Duzb7pq+A76P9ZdPDoAoxHdHzq6gE9/jKBGXlZT8FbA==
CDN=https://cdn.jsdelivr.net/npm

get() { curl -fsSL "$1" -o "$2"; }

mkdir -p katex/fonts highlight
get "$CDN/markdown-it@$MARKDOWN_IT/dist/markdown-it.min.js" markdown-it.min.js
get "$CDN/markdown-it-emoji@$EMOJI/dist/markdown-it-emoji.min.js" markdown-it-emoji.min.js
get "$CDN/markdown-it-footnote@$FOOTNOTE/dist/markdown-it-footnote.min.js" markdown-it-footnote.min.js
get "$CDN/markdown-it-deflist@$DEFLIST/dist/markdown-it-deflist.min.js" markdown-it-deflist.min.js
get "$CDN/katex@$KATEX/dist/katex.min.js" katex/katex.min.js
get "$CDN/katex@$KATEX/dist/katex.min.css" katex/katex.min.css
for f in $(grep -o 'fonts/[A-Za-z_0-9-]*\.woff2' katex/katex.min.css | sort -u); do
  get "$CDN/katex@$KATEX/dist/$f" "katex/$f"
done
get "https://cdnjs.cloudflare.com/ajax/libs/highlight.js/$HLJS/highlight.min.js" highlight/highlight.min.js
get "https://cdnjs.cloudflare.com/ajax/libs/highlight.js/$HLJS/styles/github.min.css" highlight/github.min.css
get "https://cdnjs.cloudflare.com/ajax/libs/highlight.js/$HLJS/styles/github-dark.min.css" highlight/github-dark.min.css
# Downloads an npm tarball, checks it against the sha512 pinned above, and unpacks it into <dir>.
npm_tarball() { # <name> <version> <integrity> <dir>
  local tgz=$4/pkg.tgz
  get "https://registry.npmjs.org/$1/-/${1##*/}-$2.tgz" "$tgz"
  [ "sha512-$(openssl dgst -sha512 -binary "$tgz" | openssl base64 -A)" = "$3" ] || { echo "$1@$2: integrity mismatch"; exit 1; }
  tar -xzf "$tgz" -C "$4"
}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
# Mermaid with math, hand-drawn, icons and ELK: the min entry and every flat chunk beside it
# (dist/chunks/esm/ belongs to the unminified build).
npm_tarball @mermaid-js/mermaid-max "$MERMAID" "$MERMAID_SHA512" "$tmp"
rm -rf mermaid icons
mkdir -p mermaid/chunks icons
cp "$tmp"/package/dist/mermaid-max.esm.min.mjs "$tmp"/package/LICENSE "$tmp"/package/THIRD_PARTY_NOTICES mermaid/
cp "$tmp"/package/dist/chunks/*.mjs mermaid/chunks/
# health.lua names a chunk, and a Mermaid update can rename it
grep -oE 'chunk-[A-Z0-9]+\.mjs' ../lua/markbridge/health.lua | while read -r c; do
  [ -f "mermaid/chunks/$c" ] || { echo "health.lua names a missing chunk: $c"; exit 1; }
done
mkdir "$tmp/elkjs"
npm_tarball elkjs "$ELKJS" "$ELKJS_SHA512" "$tmp/elkjs"
cp "$tmp/elkjs/package/LICENSE.md" mermaid/LICENSE-EPL-2.0
# Font Awesome Free (CC BY 4.0) for fa:, fas:, far: and fab: in diagram labels
for set in "fa6-solid $FA_SOLID $FA_SOLID_SHA512" "fa6-regular $FA_REGULAR $FA_REGULAR_SHA512" "fa-solid $FA5_SOLID $FA5_SOLID_SHA512" "fa6-brands $FA_BRANDS $FA_BRANDS_SHA512"; do
  read -r name version sha <<<"$set"
  mkdir "$tmp/$name"
  npm_tarball "@iconify-json/$name" "$version" "$sha" "$tmp/$name"
  cp "$tmp/$name/package/icons.json" "icons/$name.json"
done
# Old name -> current name, from Font Awesome Free's alternative names
mkdir "$tmp/fa-free"
npm_tarball @fortawesome/fontawesome-free "$FA_FREE" "$FA_FREE_SHA512" "$tmp/fa-free"
perl -MJSON::PP -0777 -e '
  my $json = JSON::PP->new->utf8->canonical;
  my $icons = $json->decode(<STDIN>);
  my %names;
  for my $now (sort keys %$icons) { $names{$_} //= $now for @{ $icons->{$now}{aliases}{names} // [] } }
  # Font Awesome 4 names; "-o" is dropped because web/mermaid.js looks those up without it
  my $v4 = <>;
  while ($v4 =~ /^\W?([\w-]+)\W?:\n(?:  prefix:.*\n)?  name: (\S+)/mg) { my ($old, $now) = ($1, $2); $old =~ s/-o(?=-|$)//; $names{$old} //= $now unless $icons->{$old} }
  print $json->encode(\%names), "\n"
' "$tmp/fa-free/package/metadata/shims.yml" <"$tmp/fa-free/package/metadata/icon-families.json" >icons/fa-names.json
# The upstream file switches theme with a media query only; the page needs to force a theme,
# so rewrite its two media blocks to :root[data-theme=...] scopes (the page sets the attribute).
get "$CDN/github-markdown-css@5.8.1/github-markdown.css" - | perl -0pe 's/\@media \(prefers-color-scheme: (dark|light)\) \{\s*\.markdown-body, \[data-theme="\1"\] \{([^}]*)\}\s*\}/:root[data-theme="$1"] .markdown-body {$2}/g' >github-markdown.themed.css
grep -q 'prefers-color-scheme' github-markdown.themed.css && { echo "theme rewrite failed"; exit 1; }

if [ -f SHA256SUMS ]; then
  shasum -a 256 -c SHA256SUMS
else
  find . -type f ! -name SHA256SUMS | sort | xargs shasum -a 256 >SHA256SUMS
  echo "wrote vendor/SHA256SUMS"
fi
