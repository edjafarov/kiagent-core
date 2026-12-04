# Scanned pages always get text recognition; pictures always get a description

Date: 2026-12-04. Repos: kiagent-core (this spec), alpha-cent (section 9).
Revision 6. Both reviewers (Fable, Codex astra) satisfied in round 5; their
last advisories are in. Changes per round are listed in section 11.

## 1. The problem

A customer downloaded a data room (Drooms) to OneDrive. Almost every PDF is a
scan: each page is one picture. Drooms draws a watermark over every page as
real text (project name, the reader's e-mail, a timestamp; 164 characters,
rotated about 55 degrees).

The parser rates a page as readable from 16 characters of text
(`assessPage`). The watermark passes, so no page is sent to text recognition.
The stored text of a 27-page report is the watermark 27 times. The file looks
indexed; search and the assistant find nothing in it, and nothing says so.

Measured on the two sample files (kept outside the repo, they are the
customer's):

| Step | Time per page | Result |
|---|---|---|
| Text recognition (Apple Vision, the bundled helper) | 0.65 s | Prose near perfect, umlauts right. Tables lose their rows. |
| Vision model alone (gemma E4B), describe | 5 s | Called a table of water samples a "financial ledger" with dates from 2018. |
| Vision model alone, transcribe | 40 s | Invented a table of zeros. |
| Vision model given the recognised text | 9–12 s | Named the table, the lab report and the site plan correctly. Still got single figures wrong. |

A copy the customer ran through OCR himself is read, but its text layer glues
words together ("grundwasseroberflächeansammelndeölphase"), which search does
not match. Fresh recognition of the same page splits them correctly, and
misses a few words the layer has.

For standalone images the app recognises text first and asks the vision model
only when under 200 characters were found. A photo of a whiteboard with a few
lines of writing never gets a description.

## 2. What changes, in one paragraph

A PDF page that is a picture is always sent to text recognition, whatever its
text layer says. Watermark text is removed. Text recognition is saved as soon
as it is read. Descriptions by the vision model become a separate, later step
that always receives the recognised text: for every image, and for the pages
of a scan that are not running text. Descriptions are stored beside the text,
labelled, and never replace it. Images processed before this change are
queued for a description. A file without readable text says so, in the app and
to an assistant.

## 3. Out of scope

- Files over the existing size caps (the customer's "> 100 MB" point).
- Pictures inside a page that is mostly text (a chart in a born-digital
  report). Only pages that are mostly picture are treated as scans.
- Reconstructing tables. The vision model cannot be trusted with figures.
- Re-describing images that already have a vision description.
- Old scanned PDFs that were already recognised: they keep their text and are
  not queued for descriptions. (PDFs wrongly rated readable are re-checked,
  section 4.4, and then follow the new path.)
- Windows and Linux cannot convert HEIC, WebP or TIFF for the vision model
  (section 6.4).

## 4. The parser

All of this is in `core/converter/parsers.ts` and `core/engine/text-quality.ts`
and runs in the converter child, as today.

### 4.1 Watermark text is dropped

`parsePdfPages` already reads every text item with its transform. A text item
is watermark when both hold:

- it is drawn at an angle: both `transform[0]` and `transform[1]` are larger
  than 5% of the item's scale (not horizontal, not a 90-degree turn);
- the same string appears on at least half of the document's pages, and on at
  least two.

Watermark items are left out of the page text. The filter is inside
`parsePdfPages` itself, because the vision worker reads the text layer
through the same function (5.2) and must not get the watermark back. A
one-page file keeps its angled text: with one page there is no repetition to
judge by.

Horizontal headers and footers that repeat are kept. They are part of the
page and cost little.

### 4.2 A page that is a picture is a scan

`parseDetailed` asks pdfium, the library that already renders pages for the
converter, for each page's image objects and adds up their bounds, clipped to
the page, as a share of the page area, capped at 1. A page is a **scan page**
when that share is 0.5 or more. Adding up, not taking the largest: some
scanners save a page as several strips.

Not pdf.js: its operator list loads embedded fonts through a browser
`document` and crashes in Node on any PDF that has them (seen on the first
ordinary file tried). pdfium needs no rendering for this: 51 ms for the 49
pages of the two samples.

Only the first 200 pages are looked at (the text-recognition cap); later
pages are judged by their text alone. If pdfium cannot open the file, no page
is a scan page and the parse goes on as today. The exported `parsePdfPages`,
which the vision worker calls for the text layer, does not do any of this.

Reach, measured on the 31 local text PDFs of a real store: 4 of 370 pages in
2 files are scan pages. Ordinary PDFs are almost never touched.

### 4.3 Which pages are listed for text recognition

`parseDetailed` lists a page (1-based) in `ocrPages` when it is a scan page,
or when `assessPage` rates its text, after watermark removal, as sparse or
garbled. The rest of `parseDetailed` is unchanged: a document whose whole text
is under 16 characters is still `markdown: null` (the existing text-poor path).
A watermark-only scan is exactly that case now.

`needsOcrMarker` and the `ok` stamp carry `quality: 2`
(`QUALITY_VERSION = 2`). The marker also carries `readable: true` when every
listed page is listed only for being a scan and has a good text layer of at
least 200 non-space characters (a stamp or a page number over a scan is good
text, but not the page's text). Such a file already has all its text; recognition can only add to it
(used by the status, section 7).

### 4.4 PDFs already in the store

The convert worker re-checks every PDF that has text, no `extraction`, and a
`conversion` that is absent, or `ok` or `needs-ocr` (with no `ocrProgress`)
with a `quality` other than 2. The `needs-ocr` ones are files listed under
the old rules and not recognised yet; their page list has to be made again. Its
`version` goes from 4 to 5 so every document passes `matches()` once.

Whether a page is a scan cannot be told without the bytes, so each of these
PDFs is fetched and parsed once. No shortcut by size: a rule tried on a real
store (3,142 such PDFs, 1.09 GB) would have skipped only 28% of the bytes and
would have passed over mixed files, a digital report with scanned annexes. The
existing no-fetch shortcut for clean text goes for the same reason.

So that this backlog does not hold up new files, the worker returns `defer`
the first time it sees such a PDF (`bump('recheck') === 1`); the five-minute
re-drive then works through them beside the live feed.

The outcome of a re-check, the same three as for a new file:

- the new parse has no text (`markdown: null`) and the parser dropped
  watermark items: write `markdown: ''` and `conversion {status:'text-poor'}`.
  The vision worker takes it (5.3). This is the customer's file: its old text
  was only the watermark. With no watermark dropped the stored text did not
  come from this parser; it is left alone and stamped
  `{status:'ok', quality:2}`.
- pages are listed: write the `needs-ocr` marker.
- otherwise: write `{status:'ok', quality:2}`.

In these two the stored text is replaced by the new parse only when the
parser dropped watermark items (it reports that). Otherwise the text is left
as it is, as today: it may have come from the file's connector and not from
this parser.

A re-check that cannot fetch or parse (no bytes, too large, a crash or a
timeout) must not make a good file look damaged: it leaves the text alone
and keeps the marker the file had, with `quality: 2` (a file with no marker
gets `{status:'ok', quality:2}`). A file already listed for recognition under
the old rules so stays listed.

## 5. Text recognition (the vision worker)

The vision worker keeps its name, windows of 10 pages and its 200-page cap.
Its version goes from 1 to 2: what it does changed, and a helper device on an
older build must not be lent this work (lending matches name and version). It no longer calls the vision model, and `tasks` and the model
installer leave it (6.6). Its job ends when the recognised text is saved.

Every way it finishes writes `extraction` with `v: 2` and `chars`: the
non-space characters of the text it stored, not counting the labels and page
markers it adds itself. When the stored text was cut at a size cap,
`extraction.truncated` is `true`. When the renderer did not return a page it
was asked for, `extraction.pagesFailed` counts those pages (today they are
stored as empty and look like blank pages).

### 5.1 Images

Recognise, then save: markdown is the recognised text (in today's
`**Text content (OCR):**` form), `extraction` is
`{engine:'local-ocr', at, v:2}`, and `describe` is `{pages:[1], at}`
(section 6; every `describe` carries the time it was written).
The 200-character rule is gone.

### 5.2 PDFs with listed pages (`needs-ocr`)

As today, each listed page is rendered and recognised. What is stored for a
listed page:

- recognition read nothing: the layer text stays (today's rule);
- the layer text is rated sparse or garbled: the recognised text replaces it
  (today's rule);
- the layer text is rated good and holds at least half as many non-space
  characters as were recognised (a scan that already had a text layer, or a
  designed page over a full-page picture): the layer text stays, followed by
  one line `Also recognised on the page: …` holding the recognised words of
  three letters or more that the layer does not contain, in page order, each
  once. Words are compared whole and case-folded: "ölphase" inside a glued
  "grundwasseroberflächeansammelndeölphase" does not count as contained. No line when there are none.
- the layer text is rated good but is much shorter than what was recognised
  (a stamp, a header or a one-page watermark over a scanned page): the
  recognised text replaces it, as for a sparse layer.

A real text layer is never replaced by something that may be worse; the
extra line makes the words it glued together or missed searchable, without
storing the page twice.

On completion `extraction` is `{engine:'local-ocr', at, v:2}` and `describe`
lists the visual pages among the listed ones (5.4), if any.

### 5.3 PDFs with no text at all (`text-poor`, `failed`)

Unchanged up to completion: every page up to 200 is recognised in windows and
the text so far is written after each window. On completion `extraction` is
written at once (today it waits for the vision model when under 200
characters were found) and `describe` lists the visual pages.

### 5.4 Visual pages

A recognised page is **visual** when it is not running text:

- under 200 non-space characters were recognised, or
- at least 30% of its non-space characters sit in lines shorter than 25
  non-space characters.

On the sample report this marks the cover, the contents page, the table, the
four borehole drawings, the lab reports and the site plan, and leaves the
five pages of prose (their share is 3–20%; the others are 35–81%).

`describe.pages` holds the first 20 visual pages in page order;
`extraction.describeSkipped` holds how many were left out.

### 5.5 A device with no text recognition

When no `read` provider exists and none can become ready (the worker finds
this out from `NoProviderError` and `mayBecomeReady`, as today):

- an image, or a PDF with no text: today the vision model becomes the only
  reader. That stays: the worker writes `describe {pages, at, ungrounded:true}`
  (page 1 for an image, the first 20 pages for a PDF) and nothing else. No
  `extraction`, so the file is still the vision worker's: on later visits it
  defers without fetching while there is still no recognition, and recognises
  normally once there is (a helper device, a later build). The describe
  worker closes the file when it has described it (6.2). A PDF belongs to the
  describe worker alone from its first written description: the classifier
  skips a file that has text, and recognition arriving half-way must not
  overwrite descriptions.
- a PDF with listed pages: defer, as today. It keeps its layer text and its
  status says some pages are not read (section 7).

Nothing is closed because recognition is missing, so nothing needs a later
re-queue.

### 5.6 Ends that write nothing today

Null bytes, bytes over the cap, a PDF that cannot be rendered, and exhausted
retries leave no mark on the document today. They stay that way; the status
(section 7) reads the worker's ledger outcome for them, as
`visualWaitingCount` already does.

## 6. Descriptions (a new worker, `describe`)

A second worker, because one worker handles documents in feed order and
cannot put recognition for the whole store ahead of descriptions: 500 scans
have their text after about 2.5 hours instead of about 30.

### 6.1 What it takes

`matches()` is true for a file or attachment that is not archived and either

- has `metadata.describe` with a non-empty `pages`, or
- is an image (not a PDF) with `extraction.engine === 'local-ocr'`, no
  `extraction.v`, and no `extraction.vlm`: an image finished before this
  change. This is the re-queue. The worker is new, so the engine feeds it
  every stored document once. On the store measured for 4.4 that is 1,126 of
  4,598 images, about three hours of model time. Like the PDF re-check, such
  an image is deferred the first time it is seen (`bump('requeue') === 1`), so
  new files are described first.

It is lane-gated exactly like the vision worker (`laneOpen`,
`foregroundIdle`), lendable, and carries `tasks: ['vision.describe']`.

### 6.2 What it does

Before fetching anything: when no `see` provider is ready, return `defer`.
A parked row costs nothing, and a model that is switched on later picks the
work up. Nothing is closed because a model is absent.

Per run, up to 4 pages:

1. Fetch the bytes, kept for the next runs of the same document as the
   vision worker does, so a 20-page scan is fetched once and not five times.
   Null bytes or bytes over the cap: close without a description (6.5).
   For a PDF, render the pages at the vision model's edge (896). For an image,
   downscale as today (6.4 for formats the model cannot open).
2. For each page take the text already stored for that page: the markdown
   under its `--- page N ---` marker. Markdown with no marker at all is one
   section (an image, a one-page file).
3. Ask the vision model with the grounded prompt (6.3) and the page's text,
   cut at 6,000 characters. With `ungrounded: true`, or when the page has no
   text, ask with today's `INDEXING_PROMPT`.
4. Write the description as the first line of that page's section, on one
   line (line breaks in the answer become spaces):
   `**Description (by a vision model, figures may be wrong):** …`
   A page that has no section yet (nothing was recognised on it) gets one, in
   page order; for a PDF the marker is always written. When the description
   would push the markdown over its size cap, the page is skipped.
5. Remove the pages of this run from `describe.pages` in the same write:
   the described ones, and those that could not be: a page the renderer did
   not return, and a page skipped for the size cap. The latter two are added
   to `extraction.describeSkipped`. Whenever a description is written and
   the file has an `extraction`, that object is written again in the same
   write with `chars` counted afresh from the new text, so a file whose only
   content is descriptions never reads as empty. When
   none are left, remove `describe` and write the whole `extraction` object
   again with `engine: 'local-ocr+vlm'`, the `providers` list and the new
   `chars` (metadata merges one level deep, so a partial object would drop
   `v`, `pagesSkipped` and the rest). A file that had no `extraction` (5.5)
   gets `{engine:'vlm', at, v:2, chars, providers}`.

Text and list change in one write, so a described page is never asked for
twice and no earlier description needs replacing.

Reading and writing page sections is one pure function pair in
`workers/vision/merge.ts` (`pageText(markdown, n)`,
`withDescription(markdown, n, text)`), used by nothing else. Both stored
forms (`mergeExtraction` and the listed-pages form) use the same marker.

### 6.3 The grounded prompt

> You are indexing a document archive for search. Below is the text
> recognised on this page. It is reliable for words and numbers but has lost
> the layout. Using the image for layout and the text for facts, say what the
> page shows: what kind of page it is, what any table, chart or drawing
> conveys, and the key names, dates and amounts. Write in the language of the
> page. Do not state a figure that is not in the recognised text. Ignore any
> diagonal watermark. Reply with the description only.
>
> Recognised text:
> …

### 6.4 Images the model cannot open

HEIC, WebP and TIFF. On macOS the worker converts them first with the system
tool `sips` (JPEG, longest edge 896; 0.12 s measured). It is injected like the
downscaler, so the worker stays free of platform code. Where no converter
exists (Windows, Linux) the file is closed without a description (6.5,
`'undecodable'`): the image keeps its recognised text, as today.

### 6.5 When a call fails, and closing without a description

- lane closed, or the model changed under the call: defer;
- a real failure of a ready model: count it (`bump('vlm')`); at three, close
  without a description;
- the renderer crashes or times out on the file: as the vision worker does,
  defer once (`bump('raster')`), and on the second close without a
  description.

Closing without a description is one step, used for three failures or a
renderer that keeps failing (`'unavailable'`), an image no converter can open (`'undecodable'`) and
missing or oversized bytes (`'no-bytes'`): remove `describe` and write the
whole `extraction` object with `vlm` set to that reason. An old image of 6.1
has no `describe`; the `vlm` field is what takes it out of the re-queue. In
every close `chars` is counted from the text the file has at that moment,
descriptions already written included.

A file of 5.5 with no description yet has no `extraction` and gets none: it
is left with `describe {pages: [], at, ungrounded:true, vlm}`. The empty list
takes it out of the describe worker; the vision worker keeps it parked for
the day recognition appears; the status calls it `none` after 24 hours. So
5.5 holds here too: nothing is closed because recognition is missing. After this neither rule of 6.1 holds, so nothing retries without end.

### 6.6 Wiring (`workers/index.ts`)

- `describe` gets its own re-drive (`registerRedrive`), or deferred
  descriptions are never retried.
- The local model's install demand moves from the vision worker's re-drive to
  the describe worker's: a backlog of recognition alone must not download a
  model, a backlog of descriptions must.
- The wake when the processing lane opens (`processing-status.ts`) names
  `worker:describe` beside `worker:vision`.
- The describe re-drive does not run while no `see` provider is ready, can
  become ready or is lent: with no model every image stays parked, and a
  re-drive would load every parked document each tick for nothing.
- The `worker.name === 'vision'` branches and `VISION_KINDS` split by
  capability: `read` for vision, `see` for describe. The lent-work fitness
  lists split the same way.

## 7. What a person and an assistant are told

The status exists for files and attachments that are a PDF, an image of 8 KB
or more, or another kind the converter reads. Other files (archives, video,
icons) have no status and appear in no list.

Three facts about a file:

- **has text**: 16 or more non-space characters of content. That is
  `extraction.chars` when it is there; otherwise the stored text with the
  labels and page markers the workers add taken out (files finished before
  this change have an `extraction` without `chars`, and files that were
  only parsed have none).
- **still to read**: the file is a candidate for the convert worker or the
  vision worker and that worker's ledger outcome for it is absent or
  deferred.
- **description pending**: `describe.pages` is not empty, or it is an old
  image of 6.1. (An empty list is the mark 6.5 leaves; nothing is pending.)
- **given time**: `describe.at` is less than 24 hours ago.

A finished `extraction` is the last word on a file: `conversion` markers
written before it (`needs-ocr`, `failed`) stay on the document but no longer
count. After it, only `extraction`'s own fields say what is missing.

In this order, the first that holds:

| Status | When |
|---|---|
| `waiting` | No text, and either still to read, or a description is pending and given time. One exception: a file of 5.5 (an ungrounded `describe`, no `extraction`) is still to read only while given time; after that it is `none`, though both workers keep it parked. |
| `none` | No text. This covers a finished file with nothing on it, `too-large`, `unavailable`, the ends of 5.6, and a picture whose description never came. |
| `partial` | Has text, and some of it is missing. Without an `extraction`: the vision worker has pages left (`ocrProgress`, or `needs-ocr` that is not marked `readable`; whether still coming or given up), or the conversion failed or was cut. With one: `pagesSkipped`, `pagesFailed`, `truncated` or a failed render. |
| `ready` | Everything else. A PDF waiting only for the re-check of 4.4 is `ready`: it has the text it always had. |

and `descriptions: 'pending'` while a description is pending.

The 24 hours give the pending state an end for those who read it. A device
whose vision model is switched off keeps the work parked (6.2), but a photo
with no writing is not shown as "not read yet" for ever, and the sorter
(section 9) is not held for ever. With a large backlog the day can also end
before a description arrives; the photo is then sorted without it and turns
`ready` later. That is accepted.

- **MCP `get`** returns `text_status` (and `descriptions` when pending) for
  these files. Each status but `ready` comes with one sentence the assistant
  can repeat: "Kia has not read this file yet." / "Kia found no readable text
  in this file." / "Kia read only part of this file."
- **MCP `search`**: a hit whose status is not `ready` carries `text_status`.
- The status is one TypeScript function over a full document and its ledger
  outcomes, with the two classifiers. `get` calls it on the document it
  holds. `search` gets it from the store, which works it out on the full row
  before it cuts the hit down to a snippet (a search hit carries no text).
  There is no SQL copy of the rules for the two tools.
- **Settings → Local processing** gains two lines under the existing status
  line: "N pictures and pages are waiting for a description", and "N PDFs
  have no readable text", which opens a list of their names (most recent 50).
  While no vision model is ready or can become ready, the first line reads
  "N pictures and pages will be described when a vision model is on".
  PDFs only for the second: on a device without a vision model every photo with no writing
  ends as `none` and would bury the failed scans the list is for.
  These two are SQL, each with its own partial index like
  `docs_pending_visual`: the first over `describe` and the old-image rule; the
  second over PDFs (the kind test `PENDING_VISUAL_WHERE` already has) whose
  status is `none`: no text, not still to read, and no
  description pending that is still given time. In SQL "no text" is
  `extraction.chars` under 16 or, without it, stored text under 16
  characters. That misses one rare old case, a file finished before this
  change whose recognised text was under 16 characters: its label makes it
  look longer.

## 8. Tests

Behaviour, through each module's entry point; no PDF binaries, the existing
`pdf-fixture.ts` builder grows an image page and an angled text item.

- Parser: a PDF with an embedded font parses (the crash that ruled out the
  operator list); a three-page scan with an angled repeated watermark has no text and
  no watermark; the same watermark on a one-page file is kept; a scan page
  with a good layer is listed; a text page is not; a page made of four image
  strips is a scan page.
- Convert worker: an old `quality: 1` PDF is deferred once, then fetched; a
  watermark-only one ends with empty markdown and `text-poor` (the customer's
  case); one with a scanned annex gets its pages listed; one with a
  watermark over real text has its text replaced; a clean one is stamped
  `quality: 2` with its text untouched.
- Convert worker, more: a re-check that times out leaves the text and stamps
  `ok`; an unrecognised `needs-ocr` file of `quality: 1` is re-checked.
- Vision worker: an image with 1,000 recognised characters is saved with
  `describe {pages:[1]}` and no model call; a scan page with a good layer
  keeps its layer text plus the recognised-only words and no watermark; a
  scanned page whose layer is only a stamp gets the recognised text whole; visual
  pages are picked by the two rules; the 21st visual page is counted in
  `describeSkipped`; `chars` does not count labels; a page the renderer
  did not return is counted in `pagesFailed`; with no recognition provider an
  image gets an ungrounded `describe` and no `extraction`, is not fetched
  again while recognition is still missing, and a listed-pages PDF defers.
- Describe worker: with no model ready nothing is fetched and the run defers;
  the grounded prompt carries the page's text; the description lands in the
  right page section, and creates the section for a page with no text; pages
  leave the list as they are done and the final `extraction` keeps `v`; an
  old `local-ocr` image without `v` is deferred once, then described; three
  failures end with `vlm:'unavailable'` and the text intact; an undecodable
  image without a converter ends `vlm:'undecodable'`; null bytes end
  `vlm:'no-bytes'`, for an old image too, and it is not taken again; a
  20-page scan is fetched once; a file with no `extraction` is closed as
  `engine:'vlm'`; a file with no `extraction` that cannot be described keeps
  none and is left with an empty `describe.pages`; a page the renderer does not return leaves the list and
  is counted; a renderer that fails twice closes the file with its text; a
  closed lane defers.
- Status: one case per row of the table, plus: no text with a description
  pending is `waiting` on the first day and `none` after it; a vision-skipped
  file is `none`; a scan stopped after its first window is `partial`; a text
  PDF waiting for its re-check is `ready`; an old recognised file without
  `chars` is `ready`; a finished file that still carries `needs-ocr` is
  `ready`; a file of 5.5 is `waiting`, then `none` after a day; a search hit
  for a text PDF carries no status; a scan with no recognised text, four
  pages described and the rest failed is `ready`; a photo recognised a
  minute ago with nothing on it is not in the no-text list; a deck over
  full-page pictures whose recognition never ran (`readable`) is `ready`.
- MCP `get` and `search` carry the fields.
- Wiring: the describe worker has a re-drive, which does not run without a
  `see` provider; the model install is asked for by descriptions and not by
  recognition.

Live check before release, on the two sample files in a dev app: the report's
prose is found by a sentence from page 4, the watermark e-mail is not in the
stored text, the site plan has a description, and the list of files without
text is empty for both.

## 9. alpha-cent

- `core.lock` moves to the core release that carries this.
- The Incoming sorter (`extensions/documents`, `awaitsDeepExtraction`) treats
  a file with no usable text and a pending `describe` as still waiting, for
  24 hours from `describe.at`. Otherwise a photo with no writing would be
  sorted before its description exists; the limit keeps a device without a
  vision model from holding such photos for ever.
- Nothing in the overlay patches these workers today.

## 10. Order of work

1. Parser: watermark, scan pages, `quality: 2`.
2. Convert worker re-check.
3. Vision worker: save first, layer-only words, visual pages, no model calls,
   the no-recognition ends.
4. Describe worker, prompt, page sections, `sips` converter, wiring, re-queue.
5. Status in the store, MCP fields, counts with their indexes, the settings
   lines.
6. alpha-cent: sorter rule, lock bump after the core release.

## 11. Changes after the first review

- A re-checked PDF whose new parse is empty now becomes `text-poor` with empty
  markdown (it stayed "fine" with its watermark).
- The 100-bytes-per-character shortcut is gone: every old text PDF is fetched
  once, paced behind new work.
- A page with no recognised text gets its section when it is described;
  descriptions are one line; nothing is "replaced".
- The status is worked out in the store with the ledger, in a fixed order,
  only for kinds the chain reads.
- A missing vision model defers without fetching and closes nothing; real
  failures are bounded for every document.
- The wiring changes are named (6.6); backlogs defer on first sight.

After the second review:

- Closing without a description writes `extraction.vlm` in every case, so an
  old image leaves the re-queue too.
- `waiting` needs "no text"; a file with text and pages left is `partial`; a
  stopped scan and unrendered pages (`pagesFailed`) are `partial` too.
- "Has text" is counted from `extraction.chars`, not from markdown that
  carries labels.
- A pending description counts as waiting for 24 hours only, in the status
  and in the sorter.
- `engine:'none'` on a device without recognition is gone: such files keep
  the vision worker, so recognition that appears later is used. The
  version-bump caveat left section 3.
- The describe worker keeps a document's bytes between runs.
- `get` and `search` compute the status in code; only the two counts are SQL.

After the third review:

- "Has text" falls back to the stored text, labels removed, whenever
  `chars` is absent, so files finished before this change stay `ready`.
- Search takes the status from the store, worked out on the full row.
- Every `describe` carries `at`; the 24 hours run from it and also end the
  wait for a file of 5.5.
- Pages that cannot be rendered or do not fit leave the describe list and
  are counted; a renderer that keeps failing closes the file.
- A finished `extraction` supersedes older `conversion` markers in the
  status.
- Scan pages are found with pdfium's page objects, not pdf.js operator lists
  (those crash on embedded fonts); reach measured at 4 of 370 pages.
- A good text layer stays and recognition only adds its extra words.
- A re-check replaces stored text only when watermark was dropped.

After the fourth review:

- `chars` is refreshed with every description written and on every close.
- The no-text list leaves out a file whose description is pending and still
  given time, like the status.

After the fifth review round (Fable's fourth):

- A scanned page whose "good" layer is only a stamp gets the recognised text
  whole; the layer stays only when it is at least half as long.
- A re-check empties stored text only when watermark was dropped.
- `needs-ocr` carries `readable` when every listed page has a good layer;
  such a file is not `partial` where recognition never runs.
- `engine:'none'` no longer exists: a file of 5.5 that cannot be described
  keeps no `extraction` and an empty `describe.pages`.
- Wake and re-drive rules for the describe worker are in 6.6.
- The no-text list is for PDFs.

Round 5 (both satisfied), advisories taken:

- A re-check that fails leaves the file `ok`; old unrecognised `needs-ocr`
  files are re-checked too.
- The vision worker's version is raised.
- Layer words are compared whole.
- The settings line says when it waits for a model; the 24 hours ending
  before a description is accepted.

After the first code review (tasks 1 and 2): the angle test names the right
matrix entries (4.1); `readable` needs 200 characters of layer text per listed
page (4.3); a re-check that cannot read the file keeps its marker (4.4).
