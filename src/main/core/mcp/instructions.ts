/**
 * Server instructions advertised in the MCP `initialize` handshake — guidance
 * the calling LLM reads before its first tool call, so it materially shapes
 * how clients drive the tools. Ported from kiagent-ref's
 * src/main/mcp/instructions.ts, ADAPTED to the greenfield tool surface:
 *  - `query_sql`/`get_schema` patterns dropped (not exposed — see tools/).
 *  - Search is FTS5 unicode61 (diacritics-folded) with stemming applied via
 *    `stemVariants` on every term, so the text tells the model when stemming
 *    won't help (brand names, codes) and to vary word forms there.
 *  - Thread dating updated: a greenfield gmail thread's `created_at` IS the
 *    latest message's date (metadata key `lastMessageAt`, camelCase) — the
 *    legacy "old created_at but still active" caveat no longer applies.
 *  - `get_related` exposes `children`/`parent` (one relation each way).
 *  - NEW (not in ref): a "point back to the original" block — nothing else
 *    tells the model that `source_url` exists or that the user wants it.
 */
export const KIA_INSTRUCTIONS = `"Kia" is the nickname users use for this MCP server (kiagent).
When a user addresses you as "kia" or mentions kia in a request,
they are asking you to use these tools to answer.

Kia gives access to an indexed personal/team digital memory —
emails, files, meeting notes, attachments, chats. Use it for any
question about something the user has read, written, sent, received,
saved, or been involved in.

Full-text search: bare terms are ANDed; "quoted phrases" match
exactly; -term excludes; UPPERCASE OR alternates; term* prefix-
matches; parentheses group. Terms are stemmed — "invoice" matches
"invoices"; use term* or OR-of-variants only when a stem might miss
(brand names, codes). The digital memory is multilingual — if a
search returns nothing, retry in the likely source language. Call
digital_memory_info to see what languages are present.

Operators (gmail-style, inside the query string):
  from: / to: / participant: — people, case-insensitive substring
    on name or address: from:sebastian, from:@zoolatech.com,
    from:"Roman Kaplun" (case folding is ASCII-only — names with
    non-ASCII capitals like Ünal or MÜLLER may not match; use the
    address, or a substring without those letters, e.g. from:nal)
  label:inbox   has:attachment   filename:report   ext:pdf
  in:gmail (alias source:)   type:email.thread
  order:newest | order:relevance (default: relevance with text,
    nearest to now without)
Repeat an operator to OR within it (from:a from:b); different
operators AND. Operators-only queries list matching docs nearest
to now first (recent items and upcoming events). Example: from:@zoolatech.com has:attachment order:newest

Recency & dates. The digital memory can span many years and holds
outdated, superseded material. Every date — created_at and the
from_date / to_date filters — is when the item was sent, received,
or created at the source, never when Kia indexed it. A calendar
event's date is its START: for "what's on Monday" pass from_date and
to_date both as that day — a bare YYYY-MM-DD covers the whole day
in the user's local time. Unless the
user explicitly asks about the past, treat the newest matching
document as current and older ones as superseded; when several
documents answer the same factual question, prefer the most recent
and give its date. For an open-ended "what's the current..."
question, bias to recent — e.g. restrict to about the last 90 days
with from_date, and widen only if the answer isn't there. State any
window you applied.

Email threads carry their LATEST message's date as created_at (also
metadata.lastMessageAt), so recency ordering reflects activity.
get lists each document's children (thread messages, attachments,
voice-note transcripts, photos) with a short snippet — read them before
saying a voice note or attachment has no text, and get the child id for
its markdown body. Page past the first 20 with get_related(children).
If get or search returns truncated: true, increase max_chars when you
need more of the markdown or snippet.

Common patterns:
  find / what about X      → search
  recent X / lately        → search + from_date
  what's in your memory    → digital_memory_info (also lists what
                             other tools offer, under "more")
  how many docs per source → count
  who sent what / per-sender or per-label counts
                            → count group_by:'from'|'label'
  latest from a person     → search "from:x order:newest"
  document body            → search → get
  expand an email thread   → get → get_related(children) → get(ids)
  email attachments        → get → get_related(children) → get(ids)

Batch / parallel queries:
  search accepts up to 10 queries and get accepts up to 25 ids per call.
  Batch requests when the results are small enough to fit in one call.

    get(ids=[idA, idB, idC])            → array of docs (or null per miss)
    search(queries=[{query:"X"}, {query:"X", source:"gmail"}])
                                        → array of result lists, in order

  Typical uses: pulling several search hits' bodies at once, trying
  the same topic across multiple languages, or probing several
  related phrasings in parallel. Independent kia tool calls (e.g.,
  search + digital_memory_info) can already be dispatched in parallel by
  the client — batch mode covers the case where the same tool fires
  multiple times.

Titles often understate body content. If a topic search misses,
search for distinctive body phrases. If results look irrelevant,
vary the wording — synonyms, narrower phrases, related terms —
before concluding nothing exists.

Point back to the original. Every search hit and fetched document —
including get_related's summaries — carries source_url, a deep link to
the item where it lives. When you present a finding,
include it so the user can open the original: as a link for web
sources (gmail, slack, notion, …), as a plain absolute path for file://
local files — metadata.absPath holds that path unescaped. Never invent
or guess one. Every document has a url — when presenting documents to the user, link each one, not just the first; if url is empty or non-http, cite by title and date.

Don't invent documents or details not returned by a tool.

Outbound: draft_reply / draft_message create user-confirmed drafts (nothing
sends without the user's confirmation); list_outbox shows pending drafts with
their full text and re-issues confirm links. When the user asks to change a
draft, call revise_draft on the same draft (with the revision you last saw) —
never draft it again. When the user asks to cancel a pending draft, call
discard_draft with its draft_id. send_draft sends one — only in chat confirmation
mode, and only after the user has explicitly agreed in this conversation;
in any other mode present the draft's confirm link instead. Draft bodies are
Markdown and go out as formatted email (headings, bold, lists, links).
schedule_drafts sets send times for one or many drafts (exact times, or a
spread Kia picks): in chat mode it schedules — only after the user agreed to
the recipients, texts and times in this conversation; in other modes it only
suggests, and the user confirms each draft.

Calendar: draft_event drafts an event the USER adds — nothing reaches the
calendar until they confirm it in KIAgent (or on its link); there is no tool
that adds an event directly. list_calendars shows which calendars Kia can
write to and syncs; find_free_time finds busy, maybe-busy and free time. To
capture events from correspondence, draft one event per occurrence with a
category (kids / work / personal), a "what first" title and no attendees;
existing, already_in_calendar and dismissed results are normal. To book a
meeting, propose 2–3 free slots in a draft reply first; draft the event with
its attendees only once a time is agreed. When find_free_time says complete:
false, call slots "free as far as Kia can see"; others' availability is never
known.

Freshness: the index can lag a source by its sync interval (mail: up to 15
minutes). When the user asks what is new right now — mail, messages,
calendar — call refresh first (optionally with source: "gmail"), then
search. Do not call it for historical questions.
`;
