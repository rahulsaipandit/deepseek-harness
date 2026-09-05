# Design of `docs/legal-skills/` — the legal-skills patent toolkit

## 1. Overview

`docs/legal-skills/` is a self-contained set of three Claude-Code-style "agent
skills" — `patent-audit`, `patent-examine`, `patent-workaround` — that together
automate the core workflow of U.S. utility-patent prosecution work: pre-filing
review, simulated USPTO examination, and adversarial claim-scope hardening.
Each skill is a directory containing a `SKILL.md` contract that an orchestrating
LLM agent is instructed to follow verbatim, plus reference material (statutory
checklists and protocol documents), YAML/Markdown intake and handoff templates,
and small deterministic Python scripts that do the things models are bad at
(date arithmetic, exhaustive cross-referencing, cryptographic version-locking).
The project's stated goal (per the top-level `README.md`) is to replace
routine patent-boutique billing with a reproducible, inspectable, forkable
protocol: "the files are the product." Every skill repeatedly disclaims that
it is not legal advice, does not file anything, and reserves certain acts
(signing declarations, IDS materiality calls, paying the PTO) to a human with
the right credentials.

## 2. Common conventions across the three skills

- **Directory layout.** Each skill folder has the same shape:
  `SKILL.md` (the orchestrator's contract), `agents/openai.yaml` (alternate
  agent-runtime metadata), `assets/` (intake templates and dispatch/handoff
  documents the run actually produces or consumes), `reference/` or
  `references/` (static legal/protocol material the agent reads but does not
  edit), and `scripts/` (deterministic Python helpers, standard library only
  except for the audit skill's optional PDF/DOCX parsing).
- **`SKILL.md` structure.** Each begins with YAML frontmatter (`name`,
  `description`) used for skill discovery, then a body organized as numbered
  Phases (0 intake → N final deliverables), each phase describing exactly what
  the orchestrating agent must read, produce, and hand to which subagent, plus
  explicit prohibitions ("do not," "never") and exact required decision tokens.
  All three explicitly disclaim being legal advice or a substitute for a
  registered practitioner, and all three end with a "final deliverables" list
  plus a line refusing to file/sign/contact the USPTO without separate
  explicit user authorization.
- **`agents/openai.yaml`.** A tiny, non-technical alternate-agent-runtime
  descriptor (not an OpenAI API config) with three keys under `interface`:
  `display_name`, `short_description`, `default_prompt`. It exists so a
  skill-hosting agent (the README says Grok, Claude Code, Codex/Cursor) can
  surface the skill in a picker and pre-fill an invocation prompt. It carries
  no model parameters, temperature, or tool bindings — just UI metadata.
- **The intake pattern.** Every skill ships a YAML "intake" template
  (`assets/intake.yaml`, `assets/examination-intake.yaml`,
  `assets/workaround-intake.yaml`) whose fields are all `null` by default with
  inline comments explaining what each fact is for and why it can't be
  inferred from the draft. The shared rule: leave unknowns `null`; a `null`
  produces an honest `cannot_assess`/`missing` outcome rather than a guess.
  Facts like disclosure dates, inventorship, and duty-of-candor knowledge are
  treated as irreducibly human-sourced — no amount of document parsing
  substitutes for asking the inventor.
- **Version-locked state.** `patent-examine` and `patent-workaround` both
  build on the same idea: a "ground truth" application, a "candidate"
  (proposed but not-yet-applied changes), and a hash-verified state machine
  (`cycle_state.py` / `coverage_state.py`) that only lets a promotion happen
  once independent reviewers ("examiners"/"adversaries") have cleared the
  *exact same bytes*. `patent-audit` has no such state machine because it is a
  single-pass, non-iterative check.
- **Sibling-skill composition.** Both `patent-examine` and `patent-workaround`
  explicitly check for and reuse `patent-audit`'s deterministic parser and
  mechanical checks if that sibling skill is installed, and `patent-workaround`
  further reuses `patent-examine`'s current-law/prior-art discipline. None of
  the three skills is *required* by another — each SKILL.md says a prior audit
  or examination "is not a substitute for" the next stage.

## 3. `patent-audit` — pre-filing audit

**Purpose.** A one-pass, non-iterative pre-filing audit of a draft U.S.
utility application against a 316-item checklist grounded in 35 U.S.C.,
37 CFR, the MPEP and current USPTO practice. It never edits the draft — it
only classifies each of the 316 items as `pass | fail | cannot_assess |
not_applicable | not_reached` and hands back a ranked defect report.

**Checklist structure.** `reference/checklist_index.json` is a flat array of
316 item records (`id, part, section, title, check, severity, applies_to,
inputs, automation, owner, blocking[, note]`), organized into nine lettered
parts A–I (threshold/eligibility, search adequacy, inventorship, priority &
deadlines, disclosure, spec sections, claims, drawings, filing packet). The
full prose for each item — the actual agent payload, including a "Primary
source" citation to a statute/rule/MPEP section — lives in
`reference/parts/{A..I}_*.md`, one Markdown file per part
(`patent-audit/reference/parts/A_threshold.md` etc.), keyed by the same `id`.
105 of the 316 items are `blocking` (a fail halts the run); 28 are
`mechanical` (computed by script); 169 `assisted`; 119 pure `judgment`; 26 are
answerable only from intake facts, never from the draft.

**Intake.** `assets/intake.yaml` — disclosure/bar dates, inventorship and
employment facts, ownership/assignment, earlier applications, foreign filing
plans, prior-art search metadata, and duty-of-candor knowledge — all `null` by
default. Without it, Parts A/C/D items collapse to `cannot_assess`.

**Pipeline (Phases 0–5).**
1. *Phase 0 — Intake*: `prepass.py` run with no `--intake` copies the template
   and exits 1.
2. *Phase 1 — Deterministic pre-pass*: `parse_application.py` → `parsed.json`
   (sections, claim graph, antecedent-basis candidates, numeral tables, figure
   inventory), then `mechanical_checks.py` → `findings_mechanical.json`, then
   `deadlines.py` → `deadlines.json`. `prepass.py` exits 2 (refuses to
   continue) if no claims parsed, fewer than four sections recognized, or no
   reference numerals found — signs the section-header regexes didn't match.
3. *Phase 2 — Gates (fail-fast)*: three sequential agents
   (`gate_threshold`/Part A, `gate_inventorship`/Part C, `gate_priority`/Part D)
   each get the whole draft plus only their own part file; a `blocking` fail
   stops the run before spending tokens on prose review of a barred
   application.
4. *Phase 3 — Document fan-out*: eight parallel specialist agents
   (`doc_enablement`, `doc_narrowing`, `doc_spec_sections`, `doc_claims_law`,
   `doc_claims_arch`, `doc_drawings`, `doc_filing`, `doc_search`), each reading
   the whole draft plus `parsed.json` plus only the checklist items it `owns`
   (ownership crosses file boundaries — e.g. narrowing-language items live in
   Parts E/F but are owned by `doc_narrowing`). Three additional "red team"
   agents run in the same batch and return free-form prose rather than
   findings: `redteam_examiner` (write the Office Action you'd actually
   issue), `redteam_design_around` (three non-infringing competing products —
   an early, cheap workaround smell-test that foreshadows the standalone
   `patent-workaround` skill), and `redteam_invalidity` (attack the issued
   patent as an infringer would).
5. *Phase 4 — Adversarial verification*: every `blocking`-item `fail` is
   re-tried by three fresh verifier agents who see the draft and the finding's
   claim but **not** its reasoning; a finding survives only with 2-of-3 votes,
   else it's downgraded to `cannot_assess`. This directly targets false-positive
   rot ("a 93-item fatal list with a 20% false-positive rate is worse than a
   clean 60-item list").
6. *Phase 5 — Synthesis*: `synthesize.py` merges every `findings/*.json` file,
   keeps the worst verdict per item (a mechanical `pass` never overrides a
   later agent `fail`), and reports coverage — critically, any item nobody
   touched is `not_reached`, never silently treated as passing.

**Scripts (what they actually do).**
- `prepass.py` — orchestration wrapper: shells out to the other three scripts
  in order, validates parse quality, and exits with a documented code (1 =
  missing intake, 2 = bad parse).
- `parse_application.py` — regex-driven structural parser. Splits the draft
  into canonical PTO sections by heading pattern; splits and decomposes each
  numbered claim (dependency parent(s), transition phrase, elements split on
  semicolons, means-plus-function detection, relative-term detection);
  resolves claim ancestry chains and flags dangling/forward references;
  computes antecedent-basis candidates by diffing "a/an X" (indefinite,
  introducing) against "the/said X" (definite, requiring a prior
  introduction) noun phrases, deliberately over-inclusive so a model
  adjudicates; extracts reference numerals and their labels from the detailed
  description, flags numerals used once and numerals with inconsistent noun
  labels; and inventories drawing sheets/figures (from a PDF or an image
  directory) via PyMuPDF when available. Accepts `.txt/.md/.pdf/.docx`,
  fails loudly on missing optional deps rather than silently degrading.
- `mechanical_checks.py` — a small internal plugin registry (`@check`
  decorator) of ~13 deterministic checks over `parsed.json` (claim dependency
  graph validity, one-sentence-per-claim, closing period, transition phrase
  presence, antecedent-basis candidate surfacing, claim-term-appears-in-spec
  presence, means-plus-function flagging, numeral↔drawing cross-reference,
  figure list reconciliation, numeral-consistency, required-section
  presence/order, abstract ≤150 words, PDF page size/margins, and 37 CFR
  1.16-style claim-count fee arithmetic keyed to declared entity status). Each
  check's verdict is credited to one or more checklist item IDs via a
  `covers` list, so mechanical coverage counts toward the 316-item tally
  without suppressing a later human/agent `fail` on the same item.
- `deadlines.py` — a pure date-arithmetic engine (add-months, weekend/federal-
  holiday rollover per 37 CFR 1.7, its own `nth_weekday`/`last_weekday`
  holiday calculator) that turns intake dates into a deadlines table: AIA
  one-year grace period (post- vs pre-FITF branching, and inventor-derived vs
  third-party-disclosure branching, since only inventor-derived disclosures
  get the grace period), PPA-to-nonprovisional 12-month window, Paris
  Convention year, PCT national-phase 30 months, §122(b) 18-month
  publication, IDS 3-month window, foreign-filing-license 6-month wait, and
  parent-copendency reminders — plus cross-field conflict warnings (e.g.
  nonpublication request + foreign filing intent is a stated PTO conflict).
  It computes; agents are told only to interpret.
- `synthesize.py` — merge/rank/report. Loads every `findings/*.json`, keeps
  the worst verdict per checklist item across all sources, sorts by
  verdict-then-severity, and renders both a Markdown report (with a top-line
  "DO NOT FILE" banner if any Fatal item failed) and an optional JSON export;
  exits non-zero when any fatal item failed.
- `test_primary_source_hygiene.py` — a repository-integrity test, not a
  functional-behavior test. It (1) scans the shipped tree (and several
  hypothetical sibling install locations under `~/.grok/skills`,
  `~/.codex/skills`, etc.) for a hand-obfuscated blocklist of strings built at
  runtime (via string concatenation, so the test file itself doesn't trip
  its own scan) that correspond to a well-known commercial patent-drafting
  guide's title, author, and page-citation patterns — evidence the checklist
  was rewritten to cite primary legal sources rather than retain traces of a
  copyrighted secondary source; (2) verifies every checklist item's part-file
  text has a `**Primary source:**` line naming a statute/rule/MPEP/official
  page; and (3) runs `parse_application.py → mechanical_checks.py →
  deadlines.py → synthesize.py` end-to-end against `assets/sample_draft.md`
  and asserts the generated report also carries no forbidden attribution.

**Reference material.** `reference/checklist_index.json` is the routing table;
`reference/parts/{A-I}_*.md` are the actual per-item prose payloads dispatched
to agents (check text, "what to look for," "why it matters," primary-source
cite).

**Outputs.** `findings/<agent>.json` per agent (finding schema: `item_id,
verdict, severity, location, evidence (verbatim quote), explanation,
suggested_fix, confidence`), `parsed.json`, `deadlines.json`,
`findings_mechanical.json`, and the final `audit_report.md`/`.json` from
`synthesize.py`, with red-team prose appended as appendices.

## 4. `patent-examine` — recurrent simulated examination

**Purpose.** An iterative, adversarial applicant/examiner dialogue loop that
role-plays USPTO prosecution: fresh subagent "examiners" issue simulated
Office Actions, the drafter (main agent) proposes amendments, and the cycle
repeats until **two independent, fresh examiners** each clear the identical
promoted application. It explicitly is not a one-pass checklist (that's
`patent-audit`) and never claims to be an actual allowance.

**Intake.** `assets/examination-intake.yaml` — application identity/paths,
AIA/pre-AIA and priority/continuity facts, inventorship/disclosure/duty-of-
candor facts, full prosecution history if pending, search evidence, technical
context (POSITA level, claim terms needing construction), and business
objectives (indispensable scope vs. acceptable narrowing) — again all `null`
defaults, "do not infer."

**State model.** Three artifacts kept strictly separate: (1) *ground truth*
— frozen during a dialogue; (2) *proposed candidate* — a full clean
application with the amendments on offer (arguments alone can leave it
byte-identical); (3) *prosecution record* — Office Actions, responses, issue
ledger, versions, hashes. An examiner can only clear a *complete* candidate,
never a promise to draft later; after clearance the candidate is applied
verbatim to ground truth and the content hash re-verified.

**Pipeline (Phases 0–4).**
0. *Packet* — intake, completeness gate (readable claims/spec, drawings
   needed to understand disclosure, enough filing-date facts — else send a
   bounded packet and require `INCOMPLETE`), refresh of official legal
   sources, and a documented prior-art search.
1. *Fresh examiner* — spawn one subagent with a unique context ID and zero
   visibility into prior examiners' reasoning; its first merits response must
   be `SIMULATED_NONFINAL_OFFICE_ACTION`, `ALLOWABLE`, or `INCOMPLETE`.
2. *Dialogue* — repeated Office-Action/response rounds with the *same*
   examiner subagent (never replaced merely for maintaining a rejection)
   until `CONDITIONAL_ALLOWABLE`, `ALLOWABLE`, or `TERMINAL_IMPASSE`. Every
   round runs the **prior-art-substance gate**: the outer (orchestrating)
   agent independently reconstructs both the claimed arrangement and the
   cited reference's arrangement in technical terms, labels each mapping
   `express | inherent | proposed 103 modification | POSITA
   knowledge/evidence`, and — if the mapping looks wrong — issues a
   `PRIOR_ART_ACCURACY_CHALLENGE` *before* letting the applicant narrow
   claims. The examiner must answer with exactly one of
   `CONCUR_AND_WITHDRAW`, `CORRECT_OR_MODIFY`, or `MAINTAIN_WITH_SUPPORT`;
   ignoring the challenge or silently changing theories ends the cycle as a
   zero-credit protocol failure. This is the load-bearing anti-hallucination
   mechanism of the skill: it stops the applicant from donating claim scope to
   overcome a rejection that was never actually supported by the reference.
3. *Promote* — apply the cleared candidate, re-render/re-check the whole
   application, and `cycle_state.py promote` must hash-match or the clearance
   voids.
4. *Repeat* — a different fresh examiner reviews the current promoted
   version with zero knowledge of prior clearances; any substantive change
   resets the clearance count to zero. Success = two distinct examiners
   clearing the identical promoted hash.

**Script — `cycle_state.py`.** Standard-library-only CLI with five
subcommands operating on a JSON `state.json` in a run directory:
`init` (hash and snapshot the starting candidate files, promoted by
definition), `snapshot` (hash a new proposed candidate; if its packet hash
differs from the current version it becomes a new unpromoted version, else
it's a no-op), `record` (attach an examiner's decision document — copied and
sha256'd — to the current version, tagged with an examiner ID and one of
`office-action | continued-rejection | conditional-allowable | allowable |
incomplete | withdrawn | blocked`), `promote` (verify the supplied files'
packet hash matches the version being promoted, else refuse; mark it
promoted, store `ground_truth_files`), and `status` (report qualifying
examiner IDs, current clearance count against `target_clearances`, default 2).
Candidate identity is enforced by a SHA-256 "packet hash" over every labeled
file's own SHA-256 (`label=path` pairs, e.g.
`--candidate application=application.docx --candidate drawings=drawings.pdf`),
so a promotion is cryptographically tied to the exact bytes an examiner
reviewed.

**Reference material.** `references/examiner-protocol.md` — the controlling
prompt contract for every examiner subagent: independence rules, evidentiary
discipline (no inventing references/passages, no inferring disclosure from a
title/abstract/snippet), the issue-ledger ID scheme, the exact decision
tokens for first-action and reconsideration turns, and the "Clearance
contract" block of required fields a `CONDITIONAL_ALLOWABLE`/`ALLOWABLE`
notice must contain. `references/office-action-format.md` — structural rules
for a simulated Office Action (numbered-paragraph order) and the minimum
evidentiary support required per ground (§101/102/103/112 subsections each
get their own required-analysis checklist) plus the mirrored applicant-
response structure. `references/official-sources.md` — the source hierarchy
(statute → CFR → binding precedent → MPEP/memoranda) with direct links to
uscode.house.gov, eCFR, and specific MPEP sections, plus prior-art databases
(USPTO Patent Public Search, Patent Center, PATENTSCOPE, Espacenet) and a
required per-source citation-record schema.

**Outputs/assets.** `assets/examiner-handoff.md` (what a fresh examiner is
given — explicitly nothing from other examiners), `assets/prior-art-
validation.md` (the outer agent's per-ground BRI/limitation-audit/challenge
template — the working document for the prior-art-substance gate),
`assets/applicant-response.md` (claim-status table, marked-up amendments,
as-filed-support table, issue-ledger update). Final deliverables: the final
ground-truth application, a version history with hashes and the two
qualifying examiner IDs, every Office Action/response/validation
record/amendment redline/search log, a change/support/scope-impact table,
and a residual-risk list — with a mandatory "this was an AI simulation, not
an actual USPTO examination" statement.

## 5. `patent-workaround` — adversarial design-around testing

**Purpose.** Pressure-tests a draft or pending application against
technically credible competitor design-arounds, then — only for the subset of
gaps that genuinely belong inside the inventor's own contribution and are
actually supported by the disclosure — proposes narrow, gated claim/
disclosure strengthening. Explicitly not an infringement, FTO, or
patentability opinion; a "qualifying" run means two adversaries were
exhausted, not that no competitor exists.

**Intake.** `assets/workaround-intake.yaml` — application/priority/
prosecution facts, an `invention_thesis` block (value proposition, motivating
problem, design objectives, asserted mechanisms, required vs. optional
features, indispensable commercial scope, acceptable deliberate gaps), a
`deployed_or_prototyped_solution` block, search/market context, and IDS-
triage-relevant fields (`potentially_material_information_routed_to_counsel`,
`unresolved_ids_or_disclosure_triage`) that the other two skills don't need.

**The five distinctions (conceptual backbone).** The skill's central design
choice is refusing to collapse five different questions into one verdict:
*claim coverage* (legal-scope hypothesis), *workaround credibility* (does it
retain real value), *umbrella alignment* (does it belong in the intended
invention family — a strategic, not legal, question), *disclosure support*
(what the filed text actually teaches), and *patentability* (would a capture
claim survive 101/102/103/112 today). A candidate can be strategically
"inside the umbrella" yet still `umbrella-gap-unsupported` if the disclosure
never taught it — and that specific classification is a hard block on
promotion even if the user is willing to accept the risk.

**Pipeline (Phases 0–5), the adversarial pattern.**
0. *Intake & completeness gate* — same missing-fact discipline as the other
   skills; explicit warning to get authorization before sending confidential
   details to public search tools.
1. *Invention-thesis map* — an evidence-cited table (problem / objectives /
   mechanism / deployed implementation / required vs optional / supported
   generalizations / non-negotiable scope) with each row tagged `confirmed |
   inferred | disputed | missing`. Also builds a hashed, deterministic
   "evidence bundle" (`assets/evidence-manifest.json`) of every raw
   prior-art/product/prosecution file used as a packet component.
2. *Dispatch a fresh adversary* — a "competitor/product architect" subagent
   (`competitor-01`, etc.) that never sees the full intake, the invention-
   thesis map, the coverage ledger, accepted gaps, or the applicant's capture
   strategy — it receives only a redacted `assets/adversary-brief.md` (value
   contract + technical facts, with "excluded strategy" explicitly
   enumerated) built fresh from `assets/adversary-handoff.md`. This
   is the adversarial-isolation pattern: the attacker must reconstruct
   avoidance strategies from the same evidence a real competitor would have,
   not from the defender's playbook. Per `references/workaround-protocol.md`,
   the adversary works a 12-lens attack matrix (omit an element; substitute
   structure/material/algorithm/signal; change topology/control locus/
   boundary; split steps across actors/services/jurisdictions; change
   order/timing/persistence; move work to pre/post-processing or the user;
   swap automation↔human; move between centralized/distributed/edge/embedded;
   deliver via a different statutory class; exploit a claimed threshold/
   range/sequence; combine known public tech; test whether another
   independent claim still captures it) and must fully develop **at least
   five** materially distinct candidates (unless fewer are technically
   credible), each with a design writeup, a claim-by-claim avoidance chart,
   an "umbrella hypothesis" (without deciding it), and a "capture pressure
   point" diagnostic (the smallest conceptual gap enabling the design — a
   hint, not a proposed cure). It returns exactly one of `DECISION:
   GAPS_FOUND | NO_MATERIAL_GAP | INCOMPLETE` plus mandatory metadata headers
   (`ADVERSARY_CONTEXT_ID`, `APPLICATION_VERSION_ID`,
   `APPLICATION_PACKET_SHA256`) that the state tool validates verbatim
   against the packet it actually challenged.
3. *Outer-agent adjudication* — independently re-verifies every candidate
   through eight ordered gates in `references/integration-gates.md`:
   (1) technical/commercial credibility, (2) claim coverage (all-elements
   chart, doctrine-of-equivalents screening), (3) invention-umbrella
   classification (`not-a-workaround | outside-umbrella |
   umbrella-gap-supported | umbrella-gap-unsupported | cannot-assess`, tested
   across seven named dimensions — motivating problem, design objectives,
   inventive mechanism, deployed solution, commercial substitution,
   disclosure nexus, business intent), (4) disclosure/procedural-posture
   support gate (different rules for pending vs. pre-filing vs. issued
   posture — never fabricate an embodiment), (5) capture design, (6)
   patentability & prosecution-risk gate (targeted 101/102/103/112 search per
   proposed change; unresolved potentially-material information found during
   search is routed to counsel, never auto-decided, and blocks promotion),
   (7) narrative gate (every added sentence must be labeled `claim-support |
   construction-clarity | embodiment-support | background-context |
   risk-only`), (8) promotion gate (full checklist before promoting: charts,
   support map, search record, mechanical checks, hash match, no unresolved
   IDS triage).
4. *Integrate only safe changes* — a strict preference order stopping at the
   first defensible remedy: fix a real defect → add a supported independent
   claim → add supported dependent fallbacks → improve narrative → flag a
   continuation/CIP/reissue as a counsel question → record a deliberate,
   documented gap. New technical content only from authentic inventor facts,
   never fabricated.
5. *Repeat on the exact candidate* — a different fresh adversary attacks the
   same challenge candidate; qualifying requires **two distinct adversaries**
   on the **same packet hash** to each produce a qualifying raw→adjudication
   pair (`NO_MATERIAL_GAP→no-material-gap` or
   `GAPS_FOUND→only-accepted-gaps`); any `umbrella-gap-unsupported` candidate
   is unconditionally blocking regardless of user risk tolerance; any
   material input change resets the qualifying count to zero.

**Script — `coverage_state.py`.** The most elaborate of the three state
lockers (schema v2, ~700 lines). Differences from `patent-examine`'s
`cycle_state.py`: (a) packets are multi-component with **required labels**
`application, intake, thesis, search, evidence` (`drawings` optional but
fixed once set) rather than free-form candidate sets; (b) an explicit
`--authoritative` label set designates which packet components are real
editable files on disk that `promote` must write back to and later re-verify
(`validate_state` re-hashes every authoritative destination file against the
promoted packet on every load, catching drift outside the tool's own
control); (c) `record` takes a `--stage` of `raw` or `adjudication`, each with
its own allowed decision vocabulary, and `parse_decision_document` actually
opens and validates the submitted Markdown/text decision file's header block
(`DECISION:`/`OUTER_DISPOSITION:` plus context/version/hash fields, and for
adjudications, `RAW_REPORT_SHA256`, `COVERAGE_LEDGER_SHA256`, and six
`GATE_*: YES` confirmations) against the CLI arguments — the tool refuses to
credit a decision whose in-file metadata doesn't match what was passed on the
command line; (d) `QUALIFYING_PAIRS` hard-codes which raw→adjudication
decision transitions count, so a Markdown template alone can't manufacture a
qualifying cycle; (e) one raw report cannot be credited to two different
adversary IDs (`raw_hash_owner` check), preventing double-counting a single
adversary run as two independent cycles.

**Reference material.** `references/workaround-protocol.md` (adversary
identity/independence rules, the 12-lens attack matrix, per-candidate
analysis requirements, decision-token contract). `references/integration-
gates.md` (the eight outer-agent gates described above — the umbrella-
classification table is the conceptual core of the whole skill).
`references/current-sources.md` (law + claim-scope + prior-art source
hierarchy, explicitly including infringement doctrines "the MPEP will not
decide for you," e.g. doctrine of equivalents, prosecution history estoppel).

**Outputs/assets.** `assets/invention-thesis.md` (evidence-cited map
template), `assets/adversary-brief.md` (the redacted dispatch document),
`assets/adversary-handoff.md` (dispatch contract wrapper), `assets/coverage-
ledger.md` (the living per-candidate ledger: thesis evidence map, workaround
dispositions table, claim charts, umbrella adjudication table, amendment/
support map, search record, pending-application disclosure triage table,
accepted-gaps table, qualifying-cycle record), `assets/outer-adjudication.md`
(the disposition document with mandatory hash/gate headers the state tool
parses and validates), `assets/search-record.md`, `assets/evidence-
manifest.json` (hashed raw-evidence inventory). Final deliverables mirror
`patent-examine`'s: final application + redline, invention-thesis map,
adversary reports for the two qualifying context IDs, the full coverage
ledger, a claim amendment package, search logs, and a mandatory "AI-assisted
pressure test, not an opinion" disclaimer.

## 6. Cross-skill relationships

The README frames a **suggested linear pipeline**: `patent-audit` (is this
even fileable — stop on statutory bars) → `patent-examine` (mock prosecution,
producing a version-locked "allowable" candidate) → `patent-workaround` (can
a competitor keep the value and miss the claims), with an explicit note that
`patent-examine` and `patent-workaround` should be iterated against each
other ("iterate examine ↔ workaround until two examiners and two adversaries
clear the same packet"). Concretely:

- Each downstream skill's `SKILL.md` contains a "Read before acting" or
  early-Phase instruction to check whether `../patent-audit` (and, for
  `patent-workaround`, also `../patent-examine`) is installed as a sibling
  directory, and if so to reuse its parser/mechanical-checks/deadlines output
  and current-law/prior-art discipline rather than re-deriving them.
- No skill *requires* another to run standalone — `patent-audit` works with
  only its own assets, and both `patent-examine` and `patent-workaround` ship
  their own complete intake schemas so they can run cold.
- All three explicitly state that an earlier stage's clean result is *not* a
  substitute for the next stage's work (a passed audit is not an examination;
  a cleared examination is not proof against workarounds).
- The two iterative skills (`examine`, `workaround`) share the same
  architecture — ground truth / candidate / evidence packet, fresh
  no-context-carryover subagents, a hash-locked Python state script requiring
  **two independent qualifying reviewers on the identical promoted bytes**
  before success — but `patent-workaround`'s state tool is materially
  stricter (label schema enforcement, authoritative-destination re-
  verification, in-document header/gate validation) because it also has to
  gate a strategic classification (umbrella alignment) that `patent-examine`
  doesn't need.

## 7. Notable design patterns

- **Deterministic-vs-judgment task splitting.** Every skill is built around
  the same principle stated explicitly in the audit `SKILL.md`: "never let a
  model do arithmetic or exhaustive cross-referencing." Date math
  (`deadlines.py`), claim-graph/antecedent-basis/numeral bookkeeping
  (`parse_application.py`), and fee arithmetic (`mechanical_checks.py`) are
  all computed once in Python and handed to agents to *interpret*, not
  recompute — because "models find 19 of 20 numerals and report 'all
  consistent.'"
- **`cannot_assess`/`missing` as first-class, not a failure to answer.** All
  three skills treat silence as never equivalent to a pass, and treat a
  missing input as its own honest terminal state rather than something an
  agent should infer or guess around — most sharply in the audit's 26
  intake-only items and in `patent-workaround`'s hard block on
  `umbrella-gap-unsupported` candidates.
- **Adversarial verification / red-teaming as a structural mechanism, not a
  flourish.** `patent-audit` Phase 4 re-tries every blocking fail with three
  reasoning-blind verifiers (2-of-3 survival); `patent-examine`'s outer agent
  independently reconstructs every prior-art mapping before accepting a
  rejection, with a formal challenge/response protocol
  (`PRIOR_ART_ACCURACY_CHALLENGE` → `CONCUR_AND_WITHDRAW` /
  `CORRECT_OR_MODIFY` / `MAINTAIN_WITH_SUPPORT`); `patent-workaround`
  dispatches genuinely adversarial, context-isolated "competitor" subagents
  who are denied the defender's strategy documents so they can't just
  reverse-engineer the intended answer.
- **Fresh, context-isolated subagents as an anti-collusion device.** Both
  iterative skills insist each new examiner/adversary receive a unique
  context ID and be denied any visibility into prior reasoning, prior
  decisions, or the qualifying-clearance count — specifically to prevent the
  model from converging on "the answer the orchestrator wants" rather than
  an independent judgment. Two independent clearances of *the same hash* is
  the termination condition in both skills.
- **Cryptographic state-locking (`cycle_state.py`, `coverage_state.py`).**
  Both scripts use SHA-256 packet hashes over every labeled component file so
  that a "clearance" or "qualifying cycle" is bound to exact bytes, not a
  description of them; `promote` refuses on any hash mismatch, and
  `coverage_state.py` goes further by validating that submitted decision
  documents carry matching header metadata and by re-verifying authoritative
  destination files against the promoted packet on every subsequent load —
  turning informal Markdown "decision documents" into something the tooling
  can mechanically audit rather than merely trust.
- **Primary-source hygiene as an automated test, not just a style rule.**
  `patent-audit/scripts/test_primary_source_hygiene.py` is a repo-integrity
  test guarding against the checklist having been derived from (and still
  bearing textual traces of) a specific commercial patent-drafting guide —
  obfuscating its own blocklist strings via runtime concatenation so the test
  file isn't a hit against itself — plus asserting every one of the 316 items
  cites a primary legal source. This is a provenance/IP-hygiene check baked
  into CI-style regression testing, unusual for a document-generation
  toolkit.
- **Reserved-to-human acts as explicit refusals.** All three skills carry the
  same hard line: they will not sign declarations, submit an IDS, contact the
  USPTO, decide IDS materiality, or file anything, "without the user's
  separate explicit authorization" — a design constraint enforced at the
  prompt-contract level (in `SKILL.md` prose) rather than by any code, since
  these are LLM-orchestration protocols and have no technical filing
  capability to begin with.

## Adoption & UI

The three skills above are adopted into `dsh`'s own skill/tool/UI architecture
(`docs/subsystems/skills.md`), rather than left as standalone documentation.

### Skill discovery

`docs/legal-skills/{patent-audit,patent-examine,patent-workaround}/` (this
document's own source of record) are copied into `.agents/skills/` at the
repository root — the `project-agents` local-discovery root
(`docs/subsystems/skills.md`, rank 200). Each `SKILL.md`'s frontmatter
(`name`, `description` only) already matched the harness's kebab-case,
default-both-invocable contract, so no frontmatter changes were needed; the
skills become usable via `/patent-audit`, `/patent-examine`,
`/patent-workaround` and the model-facing `skill()` tool with no other code
change. `docs/legal-skills/` stays as the source of record; `.agents/skills/`
is a plain copy, not a symlink, so the two can drift only if someone edits
one and forgets the other.

### Host tools: `@deepseek-ai/dsh-legal-skills-tools`

New package `packages/interaction/legal-skills-tools` (joining the
`interaction/` package group — "Human-collaboration plane: approval/interaction
seams, permission preset, commands, ask-user tool" — rather than a new
top-level group, since that is exactly this package's scope). It registers
three model-facing tools instead of leaving the skills' Python scripts to run
through the raw `bash` tool with their JSON output re-typed in prose:

- **`legal_intake_form`** wraps a new capability seam, `ctx.legalIntake`
  (`src/legal-intake.ts`), built the same way
  `@deepseek-ai/dsh-user-questions` splits a Service Definition from its
  Consumer tool (`@deepseek-ai/dsh-tool-ask-user`): a scoped Cordis waterfall
  event (`legal-intake/request`) that blocks the calling tool's `execute`
  until a UI-side answerer resolves it. It is a distinct seam from
  `ctx.userQuestions` because an intake template has dozens of typed fields,
  not a short Q&A batch — one `ask_user_question` round trip per field would
  be unusable. `src/fields.ts`'s `buildIntakeSections` derives the form's
  grouped, typed fields directly from a skill's own `assets/*intake.yaml`
  template (parsed with `js-yaml` plus a single-pass comment scan for section
  headers and field help/enum text) so the form can never drift from the
  shipped skill by hand-maintenance.
- **`legal_run_stage`** (`src/run-stage.ts`) runs a skill's `prepass.py` or
  `synthesize.py` reporting stage as a subprocess via `ctx.subprocess`, with
  `cwd` pinned to the caller-supplied session workspace (not a global temp
  directory), and returns the script's JSON stdout as the tool's typed
  result. Deterministic non-reporting steps (`parse_application.py`,
  `mechanical_checks.py`) are left on the plain `bash` tool — there is no UI
  value in a custom view for them.
- **`legal_gate_status`** (`src/gate-status.ts`) runs `cycle_state.py status`
  (`patent-examine`) or `coverage_state.py status`
  (`patent-workaround`) and normalizes their differently-shaped output into
  one `{gates: [{name, status, evidence}], cleared}` shape.
  `patent-audit` has no separate gate ledger — its blocking/fatal accounting
  is part of `legal_run_stage`'s own `synthesize` output.

The package is composed into the `standard`, `cordis`, and `ptc` agent
presets (`packages/preset/agent-presets/presets/*/agent.cordis.yml`)
alongside `tool-ask-user`, rather than into `packages/bundle/base`: unlike
`ctx.userQuestions` (shared host-wide, one instance for every preset),
`ctx.legalIntake` is mounted by this one package per preset composition,
which is simpler here because both the seam and its Consumer tools live in a
single package rather than being split like `user-questions`/`tool-ask-user`.

Getting a new Cordis event onto the wire also required one central-registry
change: `packages/api/remotes/src/remote-events.ts` is "the one home of this
application's forwarded-Host-event allowlist" — `legal-intake/request` was
added there (`mode: 'waterfall'`, matching `approval/request` and
`user-questions/request`) so `ctx.remote.$on('legal-intake/request', ...)`
is a legal call on the browser side at all.

### Client UI: `@deepseek-ai/dsh-client-ui-legal-skills`

New package `packages/client/ui-legal-skills`, composed into
`packages/bundle/web-app` next to `ui-skill`/`ui-approval`. It contributes
three views, all carrying a persistent "Not legal advice" banner (the
disclaimer every `SKILL.md` already states once in prose, e.g.
`docs/legal-skills/patent-audit/SKILL.md`) so it survives being pulled out of
a long chat response into a structured panel:

- **`IntakeFormView.tsx`** is a `conversation.composer` takeover — the same
  slot mechanism `@deepseek-ai/dsh-client-ui-approval`'s `ApprovalPanel` uses
  for its own pending-request pause. `contract/slots.ts`'s `PendingLegalIntake`
  mirrors `ApprovalPanel`'s `PendingApproval` class field-for-field (a
  `result` promise settled by `answer()`/`delegate()`/`abort()`), and
  `index.ts`'s `answerLegalIntake` mirrors `ui-approval`'s `answerApproval`:
  register a `ctx.remote.$on('legal-intake/request', ...)` listener that
  publishes a `PendingLegalIntake` through `ctx.uiSession.registerPendingInteraction`
  and awaits its `result`. The form itself renders each section's fields with
  a type-appropriate input (text/date/boolean-select/enum-select) and submits
  by resolving that pending promise.
- **`StageReportView.tsx`** and **`GateApprovalPanel.tsx`** are keyed
  `tool.call.toolview` rows (the same mechanism `ui-skill`'s `SkillRow`
  registers under), keyed by tool name `legal_run_stage` and
  `legal_gate_status` respectively. They parse the settled tool call's own
  `JSON.stringify` result text back into `LegalStageResult`/`LegalGateStatus`
  and render a coverage bar plus ranked-defect table, or a gate-by-gate
  status list, instead of a raw JSON blob.

**Deliberate v1 scope boundary:** no new Typert RPC namespace or backend
storage was added. Intake and report data travel entirely as tool-call
content within the existing session transcript, the same way
`ask_user_question`/approval answers already do — there is no
session-independent "browse past audit reports" dashboard. That would need a
new Typert namespace and persistence and is a distinct, larger feature.

**Known follow-up, not done here:** the client package's CSS custom-property
names (`--dsw-alias-*`) were written by pattern-matching
`ui-approval`/existing panels, not verified against a running build — a
follow-up should confirm them against the actual design-token set. The client
package also has no component-level tests yet (the host package's
`buildIntakeSections` parser does, in
`packages/interaction/legal-skills-tools/tests/fields.spec.ts`); an
`apps/web` Playwright e2e lane walking intake → stage report → gate status
end to end, as scoped in the original adoption plan, has not been written.
