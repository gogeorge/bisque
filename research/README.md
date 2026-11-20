# Research

The working paper on Bisque and everything that builds it.

| Path                              | What it is                                                                              |
| --------------------------------- | --------------------------------------------------------------------------------------- |
| `paper/main.tex`                  | The paper: two-column `article`, with natbib numeric citations                          |
| `paper/refs.bib`                  | Its bibliography                                                                        |
| `paper/appendix-architecture.tex` | Appendix A, the architecture map. **Generated**: edit `diagram/`, not this file         |
| `diagram/gen.cjs`                 | The architecture map's layout: every box, arrow and step, in one place                  |
| `diagram/gen-tikz.cjs`            | Writes the layout as TikZ into `paper/appendix-architecture.tex`                        |
| `diagram/page.html`               | The page around the web version; `gen.cjs` writes `diagram/bisque-architecture.html`    |
| `build.sh`                        | Regenerates the appendix, then builds `paper/main.pdf` and fails on any visible problem |

## Build

```bash
research/build.sh
```

It needs Node and a TeX Live with `tikz`, `listings`, `natbib` and `rotating`. On Debian or Ubuntu:

```bash
sudo apt-get install --no-install-recommends texlive-latex-base texlive-latex-recommended \
  texlive-latex-extra texlive-pictures texlive-fonts-recommended lmodern
```

The script stops with an error if the log reports an undefined reference or citation, an overfull line, or a float too large for its page, so a clean run means nothing a reader would notice is broken.

## Conventions in the paper

- Every listing's caption ends with **Written by:** and **The model:**, saying who writes what the listing shows and whether the model ever reads it. Use the `\who{…}{…}` macro for new listings.
- Customer and product names are invented. Don't name real customers or pilot apps.
- Wide tables use `table*`; tables and figures too wide for a page use `sidewaystable*` and `sidewaysfigure*` from `rotating`.
- Market claims cite public sources and say so; the comparison tables are dated (November 2026).
