# The office apps: Writer, Sheets and Slides

WOrS comes with a word processor, a spreadsheet and a presentation app. They
keep your work as ordinary files in the WOrS filesystem, in the formats other
office suites use, and they work offline. Double-click a `.docx`, `.xlsx` or
`.pptx` in Files and it opens in the right one. **Print / PDF** in each uses the
browser's print dialog, so "Save as PDF" is there too. All three work in phone
mode: the toolbars scroll sideways, and the file dialog fills the screen.

| App | Opens | Saves | Libraries it loads |
| --- | --- | --- | --- |
| 📘 **Writer** | `.docx`, `.odt`, `.html`, `.md`, `.txt` | `.docx` (the default), `.html`, `.md`, `.txt` | mammoth (open .docx), docx (save .docx), JSZip (open .odt) |
| 📗 **Sheets** | `.xlsx`, `.xlsm`, `.xls`, `.ods`, `.csv`, `.tsv` | `.xlsx` (the default), `.ods`, `.csv`, `.tsv` | SheetJS (everything but CSV) |
| 📙 **Slides** | `.wslides`, `.pptx` (imported) | `.wslides`, and **Export .pptx** | PptxGenJS and JSZip (.pptx only) |

## Writer

Headings, bold, italic, underline, strikethrough, text colour, fonts and sizes,
bulleted and numbered lists (Tab and Shift+Tab nest them), alignment, links
(Ctrl+K; Ctrl+click follows one), pictures (stored inside the document),
tables, quotes, code blocks and horizontal rules, with a word count. Pasted
HTML is cleaned of scripts, event handlers and other pages' styles first.

## Sheets

Formulas are computed by Sheets' own engine ([`apps/sheets/formula.js`](../apps/sheets/formula.js)):
the usual operators (`+ - * / ^ & = <> < > <= >=`, `%`), references across
sheets (`'Q1 2026'!B4`), whole columns (`A:A`), absolute references (`$A$1`),
and 64 functions: `SUM`, `AVERAGE`, `MIN`, `MAX`, `COUNT(A/BLANK/IF)`,
`SUMIF`, `AVERAGEIF`, `IF`, `IFERROR`, `AND`, `OR`, `VLOOKUP`, `HLOOKUP`,
`INDEX`, `MATCH`, `ROUND`, `TEXT`, `DATE`, `TODAY`, `LEFT`, `MID`,
`SUBSTITUTE`, `TEXTJOIN` and friends. Errors are the ones you know (`#DIV/0!`,
`#REF!`, `#NAME?`, `#VALUE!`), plus `#CIRC!` for a circular reference. Dates
are Excel serial numbers, so they survive a round trip through Excel.

Multiple sheets (add, rename, delete), column widths (drag a header's edge),
number formats (number, currency, percent, dates, times, text, and more or
fewer decimals), insert and delete rows and columns (formulas that point past
them move with them), sort, AutoSum (Σ), fill down/right (Ctrl+D/Ctrl+R),
undo and redo, and copy and paste as tab-separated text, so pasting into or
from another spreadsheet works. Copying a formula inside Sheets shifts its
relative references. The status bar shows the sum, average and count of a
selection.

Only the rows you can see are drawn, so a sheet with tens of thousands of
rows scrolls fine.

## Slides

Title, title-and-content and blank layouts; text boxes (double-click to edit,
with bold, italic, underline, colour, size, alignment and bullets), pictures,
rectangles and ellipses, which you drag to move and resize from the corner;
seven themes and per-slide backgrounds; speaker notes; reorder, duplicate and
delete slides; undo and redo.

**▶ Present** (or F5) shows the slides full screen: → ↓ Space Enter and
PageDown go forward, ← ↑ and PageUp back, Home and End jump, Escape ends it.
On a touch screen, tap the right of the screen to go on and the left third to
go back.

Decks are saved as `.wslides`, a small JSON file (pictures inside, as data
URLs). **Export .pptx** writes a PowerPoint file that PowerPoint, Keynote,
LibreOffice and Google Slides open. Opening a `.pptx` imports its text boxes
(with bold, italic, underline, colour, size, alignment and bullets), pictures,
filled rectangles and ellipses, slide backgrounds and speaker notes; save it
as a `.wslides`, or export it as a `.pptx` again.

## How it's built

The apps are WOrS apps like the others: their code runs in QuickJS, bundled by
`scripts/build.mjs`. The file-format libraries are not bundled into them. They
live in [`apps/office/vendor/`](../apps/office/vendor), and
[`apps/office/libs.js`](../apps/office/libs.js) fetches and evaluates each one
the first time it's needed, so Writer starts without 0.7 MB of .docx code and
only pays for it when you open or save a .docx. The libraries run in the same
VM as the app, with a pure-JS `TextEncoder`/`TextDecoder`, and files cross to
the browser as one base64 string each, not byte by byte. Saving a short
document as .docx takes about a quarter of a second; opening it again about
half a second, most of it the first load of mammoth.

| Library | Version | License | File | Used for |
| --- | --- | --- | --- | --- |
| [SheetJS Community Edition](https://sheetjs.com) | 0.20.3 | Apache-2.0 | `xlsx.core.min.js`, from cdn.sheetjs.com, unmodified | reading and writing .xlsx, .xls, .ods |
| [mammoth](https://github.com/mwilliamson/mammoth.js) | 1.13.1 | BSD-2-Clause | `mammoth.browser.min.js`, unmodified | reading .docx |
| [docx](https://github.com/dolanmiu/docx) | 9.16.2 | MIT | `docx.min.js`: the package's `dist/index.iife.js`, minified with esbuild | writing .docx |
| [PptxGenJS](https://github.com/gitbrent/PptxGenJS) | 4.0.1 | MIT | `pptxgen.min.js`, unmodified | writing .pptx |
| [JSZip](https://github.com/Stuk/jszip) | 3.10.2 | MIT (dual-licensed MIT or GPLv3; used under MIT; includes pako, MIT) | `jszip.min.js`, unmodified | reading .pptx and .odt; PptxGenJS needs it |

Each library's license is next to it as `LICENSE.<name>`. No GPL or AGPL code
is part of the built-in apps.

## Known limits

- **Writer** keeps text, structure, links, pictures and tables through a .docx
  round trip, but mammoth doesn't read paragraph alignment, fonts, colours or
  sizes back from a .docx, so those are lost when a .docx is opened (they are
  written when one is saved). Page size, margins, headers and footers, comments
  and tracked changes aren't supported. .odt is read-only.
- **Sheets** doesn't keep cell styles (bold, fills, borders): SheetJS Community
  Edition doesn't write them. No charts, merged cells, conditional formatting,
  or array formulas. Date formats that spell out the month (`d mmmm yyyy`)
  come back from .ods without their spaces, and .ods column widths aren't read
  back (both SheetJS limitations). `.xls` and `.xlsm` open but save as `.xlsx`.
  A `.csv` holds only the sheet you're on, and its formulas are saved as their
  values.
- **Slides** imports what's described above; charts, tables, SmartArt, groups'
  transforms, gradients, theme-only colours and animations are not imported,
  and imported text boxes don't know which one was the title.
- Pictures are stored inside the files as data URLs, so a deck with many large
  photos makes a large `.wslides`.

## Why not a full third-party office suite?

We looked for a complete, client-side office suite that the App Store could
install on your device, and tried the most promising one in a real WOrS
session: [ranuts/document](https://github.com/ranuts/document), which runs the
ONLYOFFICE editors in the browser with a WebAssembly converter. Its only
prebuilt copy (the `gh-pages` branch) installs, but opens to a blank window:
that build loads its editors from root-relative URLs (`/document/web-apps/...`,
`/document/assets/...`), which point outside `/apps/document/` and 404, and
there is no newer published build. It's also 207 MB (57 MB of WebAssembly and
84 MB of fonts) and AGPL-3.0. Univer is Apache-2.0, but its .xlsx import and
export need its paid server. x-data-spreadsheet (MIT) has no file open or save,
and Luckysheet, which the App Store already installs, does more. So the office
apps are built in, on small permissively licensed libraries.
