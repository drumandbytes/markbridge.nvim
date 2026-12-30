# Third-party code

Vendored under `vendor/`, fetched at pinned versions by `scripts/vendor.sh` and verified
against `vendor/SHA256SUMS` in CI. To update one: change its version in the script, run
it after deleting `vendor/SHA256SUMS`, review the diff. For the npm tarballs (Mermaid, elkjs
and the icon sets) change the sha512 integrity in the script too (`npm view <name>@<version> dist.integrity`).
Keep `ELKJS` at the version named in `THIRD_PARTY_NOTICES`.

Licence texts and notices for everything inside the Mermaid bundle are in
`vendor/mermaid/THIRD_PARTY_NOTICES`; the EPL-2.0 text for elkjs is in
`vendor/mermaid/LICENSE-EPL-2.0`. Font Awesome icons are by Fonticons, Inc.
(https://fontawesome.com/license/free), repackaged as JSON by Iconify.

| Library | Version | License |
| --- | --- | --- |
| markdown-it | 14.1.0 | MIT |
| markdown-it-emoji | 3.0.0 | MIT |
| markdown-it-footnote | 4.0.0 | MIT |
| markdown-it-deflist | 4.0.0 | MIT |
| KaTeX (incl. fonts) | 0.16.22 | MIT |
| highlight.js (+ GitHub themes) | 11.11.1 | BSD-3-Clause |
| Mermaid with all plugins and layouts (`@mermaid-js/mermaid-max`) | 13.0.0 | MIT |
| MathJax and its TeX font (math) | 4.1.3 | Apache-2.0 |
| elkjs (ELK layout) | 0.12.0 | EPL-2.0 OR GPL-3.0-or-later |
| DOMPurify (HTML labels, which the page keeps off) | 3.5.0 | Apache-2.0 (dual MPL-2.0) |
| roughjs (hand-drawn) | 4.6.6 | MIT |
| @iconify/utils, ported parts (icons) | 3.1.7 | MIT |
| non-layered-tidy-tree-layout, adapted (tidy tree) | 2.0.2 | MIT |
| @braintree/sanitize-url and mermaid-ascii, ported | see notices | MIT |
| d3-sankey, d3-array, d3-shape | 0.12.3, 2.12.1, 1.3.7 | BSD-3-Clause |
| d3-hierarchy, d3-format | 3.1.2 | ISC |
| venn.js, fmin | 2.0.0, 0.0.4 | MIT, BSD-3-Clause |
| Font Awesome Free solid icons (`@iconify-json/fa6-solid`) | 1.2.4 | CC BY 4.0 |
| Font Awesome Free regular icons (`@iconify-json/fa6-regular`) | 1.2.4 | CC BY 4.0 |
| Font Awesome Free 5 solid icons (`@iconify-json/fa-solid`) | 1.2.2 | CC BY 4.0 |
| Font Awesome Free brand icons (`@iconify-json/fa6-brands`) | 1.2.6 | CC BY 4.0 |
| Font Awesome Free table of older icon names (`@fortawesome/fontawesome-free`) | 6.7.2 | MIT |
| github-markdown-css | 5.8.1 | MIT |

The test suite uses jsdom (BSD-2-Clause) as a dev dependency; it is not shipped.
The browser tests and `scripts/screenshots.mjs` use puppeteer-core (Apache-2.0), installed on demand with `npm i --no-save`; it is not a dependency and not shipped.
