#!/usr/bin/env bash
# Builds research/paper/main.pdf. Regenerates the architecture appendix (and its web
# version) from research/diagram first, so the two never drift apart.
# Needs: node, pdflatex and bibtex (TeX Live with tikz, listings, natbib, rotating).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
node "$here/diagram/gen.cjs"
node "$here/diagram/gen-tikz.cjs"
cd "$here/paper"
pdflatex -interaction=nonstopmode -halt-on-error main.tex >/dev/null
bibtex main >/dev/null
pdflatex -interaction=nonstopmode -halt-on-error main.tex >/dev/null
pdflatex -interaction=nonstopmode -halt-on-error main.tex >/dev/null
# Fail on anything a reader would see: broken references, citations or overfull lines.
if grep -E "undefined|Overfull \\\\hbox|Float too large" main.log; then exit 1; fi
echo "built $here/paper/main.pdf ($(pdfinfo main.pdf | awk '/^Pages/ {print $2}') pages)"
