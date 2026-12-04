# Scan text and descriptions: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Scanned PDF pages always get text recognition, watermark text is dropped, every image and every non-prose scan page gets a grounded description from a separate worker, and a file without text says so.

**Architecture:** The parser marks scan pages (pdfium page objects) and drops watermark items. The convert worker re-checks old PDFs once. The vision worker becomes recognition-only and leaves a `describe` marker. A new `describe` worker reads that marker, asks the vision model with the stored page text, and writes one-line descriptions into page sections. One status function serves MCP `get`, `search` and two settings counts.

**Tech stack:** TypeScript, jest (node env), pdf-parse (pdf.js 1.10), @hyzyla/pdfium, better-sqlite3 store, React renderer.

**Spec:** `docs/superpowers/specs/2026-12-04-scan-text-and-descriptions-design.md` (binding; section numbers below refer to it).

## Global constraints

- Worktree `~/work/kcore-scan-vision`, branch `feat/scan-ocr-vision`. Never commit on `dev`. No push, no release.
- Commits: crisp message, no co-author trailer. Never amend, rebase, reset or stash.
- Tests: behaviour through the module's entry point; expected values are literals from the spec; no style tests; a fix comes with a test seen failing; edited expectations are listed in the ledger with the reason.
- No PDF binaries in the repo. Fixtures come from `src/main/core/engine/__tests__/pdf-fixture.ts`.
- The customer's two sample PDFs stay outside the repo; no name, e-mail or project from them in code, tests or commits.
- Constants from the spec, verbatim: scan share `0.5`; watermark angle `5%`; watermark repeat `>= half the pages and >= 2`; scan look-up cap `200` pages; visual page `< 200` chars or `>= 30%` of chars in lines `< 25` chars; `describe.pages` cap `20`; describe run `4` pages; prompt text cut `6000` chars; layer kept when `>= half` the recognised chars; extra words `>= 3` letters; pending given time `24 h`; has text `>= 16` chars; `QUALITY_VERSION = 2`; convert worker `version: 5`; vision worker `version: 2`; describe worker `version: 1`.
- Gates per task: the task's jest files, then `npx tsc --noEmit -p tsconfig.json`, then `npx eslint` on touched files. Whole suite before the final review. Builds and test runs sequential.
- Reviews by Fable and Codex astra (architecture coherence and simplification only) after tasks 1, 2 and 4, and on the whole branch at the end.

## Review focus

1. A PDF with embedded fonts must parse (the pdf.js operator list crashed on it; pdfium is used instead). Test in task 1.
2. A re-checked watermark-only scan must end empty and `text-poor`, never `ok` with watermark text. Test in task 2.
3. A scan whose recognised text is all empty and whose descriptions half-fail must still read as having text. Test in tasks 5 and 6.
4. A device with no vision model must fetch nothing for descriptions and close nothing. Test in task 5.
5. Files finished before this change (an `extraction` without `chars`) must stay `ready`. Test in task 6.

---

### Task 1: Parser — watermark, scan pages, quality 2

**Files:**
- Modify: `src/main/core/converter/parsers.ts`, `src/main/core/engine/text-quality.ts`, `src/main/core/converter/converter.ts` (ParseResult), `src/main/core/engine/convert.ts` (commit path passes the new marker field)
- Modify: `src/main/core/engine/__tests__/pdf-fixture.ts`
- Test: `src/main/core/converter/__tests__/parsers.test.ts`, `src/main/core/engine/__tests__/convert-pdf.test.ts`

**Interfaces — produces:**
- `QUALITY_VERSION = 2`
- `parsePdfPages(bytes): Promise<string[]>` — unchanged shape, watermark items removed.
- `parsePdfText(bytes): Promise<{ pages: string[]; watermark: boolean }>` — internal to parsers.ts, used by both.
- `scanPages(bytes): Promise<Set<number>>` — 1-based pages whose image share is `>= 0.5`, first 200 pages; empty set when pdfium cannot open the file.
- `parseDetailed(...) → { markdown: string | null; ocrPages?: number[]; readable?: true; watermark?: true }`; `ParseResult` gains `readable?`, `watermark?`.
- `needsOcrMarker(pages: number[], readable?: boolean)` → `{ status:'needs-ocr', pages, quality: 2, readable?: true }`.
- Fixture builder: `multiPagePdf(pages, opts)` accepts per page `{ lines, image?: { strips?: number }, angled?: string[] }`.

- [ ] Step 1: extend `pdf-fixture.ts` with an image XObject page (one image or N strips covering the page) and angled text (`Tm` with a 55-degree matrix). Existing fixture tests stay green.
- [ ] Step 2: failing tests in `parsers.test.ts`:
  - a PDF using an embedded-font-style resource parses and returns its text (guards the crash);
  - three scan pages, each with the same angled 40-char string: `parseDetailed` → `markdown: null`, `watermark: true`;
  - the same angled string on a one-page file is kept in the text;
  - a scan page with 300 chars of horizontal text: `ocrPages: [1]`, `readable: true`, markdown kept;
  - a text page without image: no `ocrPages`;
  - a page of four strips: listed;
  - mixed: page 1 text, page 2 scan with no text → `ocrPages: [2]`, no `readable`.
- [ ] Step 3: run, see them fail for the missing behaviour.
- [ ] Step 4: implement. Watermark: collect items with `|t[1]| > 0.05*s && |t[2]| > 0.05*s` where `s = hypot(t[0], t[1])`; a string is watermark when it is angled on `>= max(2, ceil(pages/2))` pages. Scan pages: `PDFiumLibrary` page `objects()`, type `image`, `_FPDFPageObj_GetBounds` clipped to the page, summed.
- [ ] Step 5: tests pass; `text-quality.test.ts`, `convert-pdf.test.ts`, `convert-pipeline.test.ts` updated only where they pin `quality: 1` (list each in the ledger).
- [ ] Step 6: commit `parser: scan pages are listed for recognition, watermark text is dropped`.

### Task 2: Convert worker re-check

**Files:** Modify `src/main/workers/convert/convert-worker.ts`, `outcome.ts` (marker type: `quality: number`, `readable?`). Test `src/main/workers/convert/__tests__/convert-worker.test.ts`.

**Interfaces — consumes:** task 1's `ParseResult`. **Produces:** `version: 5`; `isConvertCandidate` admits a PDF with text, no `extraction`, and `conversion` absent, or `ok`/`needs-ocr` (no `ocrProgress`) with `quality !== 2`.

- [ ] Step 1: failing tests: deferred on first sight (`bump('recheck')` returns 1 → `'defer'`, no fetch); second sight fetches; watermark-only → enrich `{markdown:'', conversion.status:'text-poor'}`; empty parse without watermark → text untouched, `ok` quality 2; scanned annex → `needs-ocr` pages, text untouched; watermark over real text → text replaced; clean → `ok` quality 2, no markdown in the enrich; fetch null / parse timeout → `ok` quality 2, text untouched; `needs-ocr` quality 1 without `ocrProgress` is a candidate, with `ocrProgress` is not; a quality-2 PDF is not a candidate.
- [ ] Step 2: see them fail. Step 3: implement (the no-fetch clean-text shortcut is removed). Step 4: pass. Step 5: commit `convert: every old text PDF is re-checked once for scan pages`.

### Task 3: Page sections, visual pages, layer words (pure helpers)

**Files:** Modify `src/main/workers/vision/merge.ts`. Test `src/main/workers/vision/__tests__/merge.test.ts`.

**Interfaces — produces:**
- `DESCRIPTION_LABEL = '**Description (by a vision model, figures may be wrong):**'`
- `GROUNDED_PROMPT` (spec 6.3 verbatim, ends with `Recognised text:\n`), `groundedPrompt(text: string): string` (cuts at 6000).
- `contentChars(markdown: string): number` — non-space chars without page markers, the OCR label and the description label.
- `pageText(markdown: string, page: number): string` — section text without its description line; no marker at all → the whole text for page 1.
- `withDescription(markdown: string, page: number, text: string, opts: { pdf: boolean }): string | null` — one line, first in the section, section created in page order, marker always written for a PDF; `null` when over `MAX_MARKDOWN_CHARS`.
- `isVisualPage(text: string): boolean`.
- `mergeLayer(layer: string, ocr: string): string` — spec 5.2's three rules, given a layer already rated good or not by the caller? No: takes `quality: PageQuality` too: `mergeLayer(layer, quality, ocr)`.

- [ ] Steps: failing tests for each function with the spec's numbers (a 30%-short-lines page is visual, a 20% one is not; 199 chars visual; glued word example adds "ölphase"; a 100-char stamp over 2,000 recognised chars → recognised text whole; description for page 3 of a markdown holding pages 1,2,4 lands between 2 and 4; a multi-line answer becomes one line) → fail → implement → pass → commit `vision: page sections, visual pages and layer words`.

### Task 4: Vision worker — recognition only

**Files:** Modify `src/main/workers/vision/vision-worker.ts`, `identity.ts` (version 2), `classify.ts`. Test `vision-worker.test.ts`, `classify.test.ts`, `vision-processing.test.ts`.

**Interfaces — produces on the document:**
- `extraction: { engine:'local-ocr', at, v:2, chars, truncated?, pagesSkipped?, pagesFailed?, describeSkipped? }`
- `describe: { pages: number[], at: string, ungrounded?: true }` (absent when no page qualifies).
- The worker no longer has `tasks`, no `downscale` dep, no `vlmPass`.
- `classifyDocument`: unchanged rule, plus: a doc with `describe.ungrounded` and no `extraction` stays a candidate while it has no text.

- [ ] Step 1: rewrite the affected tests first (each edited expectation listed in the ledger: every test that expected a `see` call from this worker moves to task 5 or is deleted with its reason). New failing tests: image with 1,000 chars → `describe {pages:[1]}`, `chars: 1000`, no model call; image with empty recognition → `chars: 0`, `describe {pages:[1]}`; listed-pages PDF: good long layer keeps layer + extra words; stamp layer → recognised whole; sparse → replaced; visual pages picked, 21st counted in `describeSkipped`; a page the rasterizer omits → `pagesFailed: 1`; no read provider: image → `describe {pages:[1], ungrounded:true}` and no `extraction`, second visit defers without `fetchBytes`; listed-pages PDF defers; text-poor PDF with 150 total chars now completes after recognition.
- [ ] Step 2: fail. Step 3: implement. Step 4: pass. Step 5: commit `vision worker: recognition only, text saved first, describe marker left for the model`.

### Task 5: Describe worker, converter for HEIC, wiring

**Files:**
- Create: `src/main/workers/describe/describe-worker.ts`, `src/main/workers/describe/classify.ts`, `src/main/workers/describe/identity.ts`, `src/main/workers/describe/sips.ts`
- Modify: `src/main/workers/index.ts`, `src/main/core/processing-status.ts`, the place `downscale` is wired (main.ts / runtime.ts)
- Test: `src/main/workers/describe/__tests__/describe-worker.test.ts`, `classify.test.ts`, `src/main/workers/__tests__/attach-bundled-workers.test.ts`, `redrive.test.ts`

**Interfaces — produces:**
- `DESCRIBE_WORKER = { name:'describe', version:1 }`
- `isDescribeCandidate(doc): boolean` (spec 6.1, both rules).
- `createDescribeWorker(deps: { rasterizer; laneOpen(): boolean; foregroundIdle?; downscale?: ImageDownscaler; convertImage?: (bytes, mime) => Promise<{bytes, mime} | null>; now?: () => Date }): Worker` with `tasks:['vision.describe']`, `lendable:true`, `schedule:{every:'5m'}`.
- `sipsConverter(): convertImage` (darwin only; temp files; `sips -s format jpeg -Z 896`).
- `registerRedrive(platform, worker, installers, opts?: { kinds: readonly ('see'|'read')[]; skip?: () => boolean })`.

- [ ] Step 1: failing tests (spec section 8, describe bullet, every clause one test): no `see` ready → defer, `fetchBytes` not called; grounded prompt carries the page text; ungrounded uses `INDEXING_PROMPT`; description in the right section; section created for an empty page; 4 pages per run and the list shrinks; final `extraction` keeps `v` and gets `engine:'local-ocr+vlm'`, `providers`, fresh `chars`; `chars` refreshed after each run; old image without `v` deferred once then described; three failures → `vlm:'unavailable'`, text intact; undecodable without converter → `vlm:'undecodable'`; with converter → described; null bytes → `vlm:'no-bytes'`, old image no longer a candidate; 20-page scan → one `fetchBytes`; no-`extraction` file described → `engine:'vlm'`; no-`extraction` file that cannot be described → no `extraction`, `describe.pages: []`, `describe.vlm`; unreturned page leaves the list and is counted; raster crash twice → closed with text; closed lane defers. Wiring tests: describe has a re-drive that does not run without a `see` provider; install demand comes from describe's re-drive and not from vision's.
- [ ] Step 2: fail. Step 3: implement. Step 4: pass. Step 5: commit `describe worker: grounded descriptions for images and visual scan pages`.

### Task 6: Status, MCP, counts, settings

**Files:**
- Create: `src/main/core/text-status.ts`
- Modify: `src/main/core/store/schema.ts`, `store.ts`, `corpus-query.ts` (search hit status, counts, indexes), `src/main/core/mcp/tools/get.ts`, `search.ts`, `src/main/core/processing-status.ts`, `src/shared/contracts.ts` (AppState.processing fields), `src/renderer/screens/Settings/LocalProcessing.tsx`
- Test: `src/main/core/__tests__/text-status.test.ts`, store count tests beside `visual-waiting-count.test.ts`, the MCP tool tests, the LocalProcessing renderer test

**Interfaces — produces:**
- `textStatus(doc: Document, ledger: { convert?: string | null; vision?: string | null }, now: Date): { status: 'waiting'|'none'|'partial'|'ready'; descriptions?: 'pending' } | null` (`null` = kind without a status).
- Store: `textStatusFor(ids: string[]): Promise<Map<string, …>>` (full rows + ledger), `describeWaitingCount(): number`, `pdfsWithoutText(limit: 50): { count: number; recent: { id: string; title: string }[] }`; partial indexes `docs_pending_describe`, `docs_pdf_no_text`.
- MCP: `text_status`, `text_note`, `descriptions` on `get`; `text_status` on non-ready `search` hits.
- `AppState.processing`: `describeWaiting: number`, `noTextPdfs: number`, `seeAvailable: boolean`.

- [ ] Steps: failing tests, one per row and per extra case of spec section 8's status bullet; MCP field tests; count tests (a fresh pending description is not in the no-text count; an image never is) → fail → implement → pass → commit `status: a file without text says so, to the assistant and in settings`.

### Task 7: alpha-cent sorter rule

**Files (repo `~/work/alpha-cent`, in a worktree, branch `feat/scan-ocr-vision`):** `extensions/documents/src/incoming/evidence-binding.ts` and its test.

- [ ] Failing test: no usable text + `describe.pages` non-empty + `describe.at` 1 hour old → awaits; 25 hours old → does not; with usable text → does not. Implement, pass, `npm run check` in `~/work/ac-core139`, commit. `core.lock` is not moved here: that needs a core release, which is the user's call.

### Final

- [ ] Whole core suite, tsc, eslint.
- [ ] Live check on the two sample files with the built parser and workers (spec section 8, last paragraph), as far as it can run without a release.
- [ ] Whole-branch review by Fable and Codex astra; one fix pass; ledger rulings and deferred minors reported.
