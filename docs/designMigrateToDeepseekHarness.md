# Design review: migrating video_explainer to the DeepSeek Harness fork

Status: design review, 2026-12-06. No harness code was installed, built or run, and no model call was made. Both repos were read as text; items marked "inferred" or "not verified" were not confirmed by running anything. The only code changed is the guard hook and its tests (see "Guard hook"); the guard tests were run.

Question: should the video_explainer feature set move into the custom fork of DeepSeek Harness (`dsh`) at `D:\Github\deepseek-harness` (origin `rahulsaipandit/deepseek-harness`, upstream `deepseek-ai/deepseek-harness`)? This document assesses feasibility, pros and cons, and sets out one plan.

## Decision summary (read first)

Owner goal (2026-12-06): all video_explainer functionality is reachable as plugin hooks in the custom harness; the logic stays loosely coupled and separate from the harness so a different harness can replace it later; the video_explainer UI keeps working.

Owner decisions on the LLM and guard questions (2026-12-06): text and JSON LLM steps may use any model; Claude stays for the agent (file-access) steps for now and is re-evaluated at a harness change; visual inspection gets a neutral route if a good one exists; the guard is preserved, with false positives fixed.

**The plan, in one paragraph.** The Python pipeline stays the single owner of the logic. It exposes every capability through a harness-neutral, versioned contract (a generated manifest, the existing CLI as argv plus JSON, and an MCP server). A thin `dsh` plugin is generated from that manifest and is the only harness-specific code. The LLM layer is three ports (text, agent, vision). Text goes to any model through a direct OpenAI-compatible HTTP backend that does not depend on any harness. The agent port stays on Claude Code. Visual inspection is split into capture, judge and fix so the judge is swappable. The guard stays as it is, plus the false-positive fixes.

What follows from the goal:

- **A rewrite is ruled out.** About 44,600 lines of Python in `src/`, 10,700 in `scripts/`, 104 test files, 167 Remotion TS/TSX files and 30 style-bundle skills would be duplicated in TypeScript and tied to `dsh`, the opposite of the goal.
- **The UI is not a blocker.** `ui/server` (FastAPI) runs each step as a subprocess (`ui/server/steps.py` holds the step table, `jobs.py` uses `subprocess.Popen`) and depends on neither Claude Code nor `dsh`. Keep the CLI contract and it keeps working.
- **What is migrated now and what is deferred.** Now: the LLM ports, the direct HTTP text backend, the inspection split, the guard fixes. These need no `dsh` code. Deferred until the owner wants a `dsh` agent to drive the pipeline: the manifest, the `dsh` adapter and the MCP face. That is how the original goal ("everything as plugin hooks") is met: the adapter is the plugin, and it is deliberately last because the LLM work does not depend on it.
- **The coupling to a Claude-specific runtime is wider than two call sites.** It is the two classes in `src/` (the provider and the inspector), two script-level `claude` calls, the guard hook, the 30 skills and the prose rules in `CLAUDE.md`. Each is covered below.
- **Blockers are policy and quality, not engineering:** the `PAID_API_CALLS: disabled` rule, loss of the free Claude Team login path for moved stages, data leaving the machine, and unvalidated model quality.

## What was reviewed

| Area | Read |
|---|---|
| video_explainer | `CLAUDE.md`, `README.md`, `.claude/settings.json`, `.claude/hooks/guard.py`, `src/understanding/llm_provider.py` (the Claude Code provider), `src/refine/visual/inspector.py`, `src/refine/command.py`, `ui/server/steps.py` and `jobs.py` (skimmed), `scripts/asciistory_describe.py`, tree layout, skill folder list |
| deepseek-harness | `README.md`, `AGENTS.md`, `SAFETY.md`, `LICENSE`, `docs/architecture.md`, `docs/fork-history.md`, `docs/adr/rp_dshPlugins.md`, `dsh-plugins/README.md`, `dsh-plugins/mcp-server/README.md`, `docs/subsystems/{skills,subprocess,claude-code-mods,llm-streaming}.md`, `docs/tool-execution-pipeline.md`, package READMEs for `llm`, `jobs`, `guard`, `browser-use`, `bundle/headless`, `llm-deepseek` |
| Not read | The harness source code, the Python SDK beyond its folder name, the `claude-code-mods` bridge internals, `experimental/` browser providers, any test or CI result |

## What each side is

**video_explainer** is a documents-to-video pipeline: ingest, script, TTS, storyboard, Remotion render, with about 30 style bundles (each a style guide, a Remotion kit, templates, scripts and a skill), lip sync, sound, publish (YouTube and Instagram OAuth), review and continuity QC. Python 3.14 in `.venv`, Node 22, ffmpeg, optional Rhubarb. It is driven by the CLI `python -m src.cli`, a FastAPI + React local UI (`ui/`), and Claude Code skills.

**deepseek-harness** is an agent harness built on the Cordis plugin framework: every part (model adapter, tool registry, session log, agent loop) is a plugin. A running `dsh` is a plugin tree composed from profiles and bundles (`web`, `headless`, `sdk`, `acp`). MIT licensed, developer preview with stated breaking changes, and its own `SAFETY.md` says it is not security audited. Node `^24.22.3 || >=26.13.1`, pnpm monorepo, a Windows CI lane and an ACL-based sandbox package. The fork adds first-party plugins under `dsh-plugins/` (imchat, vision-bridge, skillhub, browser-bridge, knowledge-hub, mcp-server, persona-scheduler and others) that are independent of the monorepo build, plus a small set of in-place edits to upstream files (listed in `docs/fork-history.md`).

## Video_Explainer Current Call Site Use

This section records how video_explainer uses Claude Code today, before any migration. Two classes in `src/` start Claude Code, and one hook supervises agent sessions. Everything else (ffmpeg, Remotion, TTS, Rhubarb, ComfyUI drivers, publish, UI) is independent of an agent runtime.

| Piece | Runs when | Started by | Needs a Claude Code session open? |
|---|---|---|---|
| Call site 1: `ClaudeCodeLLMProvider` | A pipeline step that needs an LLM runs | The Python pipeline (`python -m src.cli ...`, a UI job, or a script) | No. It starts its own short-lived `claude` process per call |
| Call site 2: `ClaudeCodeVisualInspector` | The `refine` visual phase, or applying feedback | The Python pipeline | No. It starts its own `claude --chrome` process |
| Guard hook `guard.py` | Before each tool call of a Claude Code agent working in this repo | Claude Code, from `.claude/settings.json` | Yes. It exists only inside an agent session |

Call sites 1 and 2 are the pipeline asking an agent for work; the hook is an agent being supervised. In this document "call site" means one of those two classes; individual callers are called "callers".

Does the hook see what call sites 1 and 2 do? **Probably yes, for the child session's own tool calls (inferred, not tested).** Both classes start `claude` with the repo root or the process working directory as cwd (`llm_provider.py` defaults `working_dir` to `Path.cwd()`; the inspector passes `repo_root`, "so Claude Code can find .claude/skills"). A session started there very likely also loads `.claude/settings.json`, so the guard's Bash, Write and Edit rules apply inside write-mode scene generation. What the hook never sees is the pipeline's own Python code (an HTTP call from `src/` is invisible to it) or anything typed in a terminal. `scripts/asciistory_describe.py` runs `claude` from an empty work folder, which would not load project settings; that fits it carrying its own copy of the rule 4 check. This should be confirmed with a harmless test before anyone relies on either reading.

### Call site 1: `ClaudeCodeLLMProvider` (the text and code LLM steps)

Where: `src/understanding/llm_provider.py`. The abstract `LLMProvider` has a mock backend and the Claude Code backend; the Anthropic and OpenAI backends are `TODO` stubs. `config.yaml` selects it with `llm.provider: "claude-code"` and `llm.model: "claude-sonnet-5-5"`. A call spawns `claude` as a subprocess, waits (default timeout 300 s, shorter in some callers) and reads stdout.

| Method | Command shape | Tools given to the model | Result |
|---|---|---|---|
| `generate(prompt, system_prompt)` | `claude --print -p <prompt> [--model M] [--system-prompt S]` | none | stdout text |
| `generate_json(...)` | same, with "Respond with valid JSON only" appended | none | JSON pulled out of stdout by a regex (strips code fences, finds the first object or array) |
| `generate_with_file_access(..., allow_writes)` | same plus `--allowedTools Read,Glob,Grep` (read-only) or `Read,Write,Edit,Bash,Glob,Grep` (writes), and `--dangerously-skip-permissions` | file and shell tools in `working_dir` | stdout text, plus a list of modified files parsed from the output; optional live streaming |

Callers found by searching `src/` (counts come from that search and may not be exhaustive):

| Pipeline stage | Module | Method used |
|---|---|---|
| Document analysis | `src/understanding/analyzer.py` | `generate_json` |
| Script generation | `src/script/generator.py` | `generate_json` (two calls) |
| Narration generation | `src/narration/generator.py` | `generate_json` via `get_llm_provider` |
| Video plan | `src/planning/generator.py` | `generate_json` (two calls) via `get_llm_provider` |
| Storyboard | `src/storyboard/generator.py` | `generate_json` |
| Voiceover delivery tags | `src/voiceover/delivery_tags.py` | `generate` |
| Sync analysis and scene migration | `src/sync/analyzer.py`, `scene_migrator.py` | `generate` (four calls) |
| Shorts (hook, condensed narration, summary, visual extraction) | `src/short/generator.py` | `generate_json` (six calls) |
| Refinement: script analysis, narration rewrite, visual cues | `src/refine/script/analyzer.py`, `narration_refiner.py`, `src/refine/visual_cue/refiner.py` | `generate_json` |
| Refinement: beat parsing | `src/refine/visual/beat_parser.py` | `generate_json` |
| Feedback processing (parse, generate, apply) | `src/refine/feedback/parser.py`, `generator.py`, `applicator.py` | `generate_json`; the applicator also triggers call site 2 |
| **Scene component generation** | `src/scenes/generator.py` (two calls) | `generate_with_file_access`, **write mode** |
| **Custom short scenes** | `src/short/custom_scene_generator.py` | `generate_with_file_access`, **write mode** |
| Fact check | `src/factcheck/checker.py` | `generate_with_file_access`, read-only |
| Legacy visual inspection (`--legacy`: Playwright screenshots) | `src/refine/visual/inspector.py`, class `VisualInspector` | `generate_with_file_access` three times: read-only analysis, write-mode fixes, read-only verification (inferred from the `allow_writes` flags and the class docstring) |

That is about 27 plain text or JSON callers in 15 modules, and 7 agent (file-access) callers in 4 modules.

What this means for migration:

- **The provider interface exists but is partly bypassed.** `narration` and `planning` use `get_llm_provider(config)`. The fact checker, the refine and feedback modules, the beat parser and the inspector construct `ClaudeCodeLLMProvider` directly, so `llm.provider` in `config.yaml` does not control them. A backend swap must first route all of them through one factory.
- **Most calls are plain completions.** `generate` and `generate_json` give the model no tools, so any model route can serve them. The contract is "prompt in, text or JSON out", a timeout, and a `ClaudeCodeResult` (response, modified files, success, error).
- **The code-writing steps need an agent.** Scene generation and custom short scenes ask Claude to write `.tsx` files into the project with `allow_writes=True`. These are the most quality-sensitive calls in the pipeline.
- **The fact checker's tool list is unclear.** Its comment says it needs web search, but it passes only `Read`, `Glob` and `Grep`, so whether web search happens is unknown (inferred, not run).
- **"Modified files" is parsed from text.** After a write-mode call the provider extracts the changed-file list from Claude's output, which is fragile and Claude-specific. A neutral version should compare the working tree before and after.
- **Each call is stateless.** The pipeline uses no Claude Code sessions or memory.
- **Auth** is whatever `claude` is logged in with. The repo rule relies on the Team login (`claude.ai`, first-party), which draws on a plan that is already paid for.

### Call site 2: visual inspection and repair (`--chrome`)

Where: `src/refine/visual/inspector.py`, class `ClaudeCodeVisualInspector`, method `_run_claude_code_inspection`, with `_run_standard` and `_run_with_streaming`. Started by the `refine` command in `src/refine/command.py`: Claude Code is the default, and `--legacy` selects the Playwright-based `VisualInspector`. `--live` streams output. The feedback applicator (`src/refine/feedback/applicator.py`) also starts it to implement scene changes from natural-language feedback.

For each scene it:

1. Makes sure a Remotion dev server is running (and reports a manual command if it cannot start one).
2. Builds a `SingleScenePlayer` URL carrying the scene type and duration.
3. Computes the frame of each narration beat, relative to the scene start.
4. Fills a long prompt: scene and narration, beats with frame numbers, the required visual elements from `script.json` ("all must be present, any missing is a fail"), and the design principles.
5. Runs `claude --chrome --dangerously-skip-permissions -p <prompt> --print [--verbose --output-format stream-json]` from the repo root.
6. Claude Code opens the player in Chrome through its browser extension, steps to the beat frames, looks at them and, as the command says, "inspect & fix": it edits the scene files to correct what it finds. `_parse_claude_code_output` turns the reply into a result dict.

What this means for migration:

- It needs a **browser-capable, vision-capable agent that can edit code**, not just a model.
- It depends on Claude Code only: the `--chrome` and `--output-format stream-json` flags, `.claude/skills` discovery, and the Chrome extension.
- A browser-free fallback exists already: the Playwright `--legacy` path. Its quality against the Claude Code path is not assessed here.

### Other direct `claude` calls outside the provider

- `scripts/asciistory_describe.py` (run by `scripts/pictures_draft_narration.py` with `--yes`): one vision call per picture, `claude -p ... --allowedTools Read --json-schema ...` from an empty work folder, with its own copy of the rule 4 login check and a cost log.
- `scripts/popupbook3d_write_with_inkling.py`: asks Claude to review each module written by a local model, about one `claude -p` call per module.

### The guard hook

Where: `.claude/hooks/guard.py`, wired in `.claude/settings.json` as a `PreToolUse` command hook, run with the project's `.venv` Python, matcher `Bash|PowerShell|Write|Edit|MultiEdit|NotebookEdit|SendUserFile`.

How it runs: before each matching tool call, Claude Code starts the script, sends the call as JSON on stdin and reads an optional deny decision from stdout. No output means allow. **Unparseable input also allows (fail open)**; the login check in rule 4 fails closed. It reads `CLAUDE.md` on every call to see whether the owner has enabled paid calls.

Its four rules:

1. **No paid API call from one-off code.** A shell command or written script that reaches ElevenLabs, kie.ai, apimart or the OpenAI image and video endpoints from outside `src/`, `scripts/` or `.claude/` is denied. Inline forms (`python -c`, `node -e`, heredocs, `curl`, `wget`, `Invoke-WebRequest`) and written files are both checked.
2. **No unreviewed deliverable.** `SendUserFile` of a video or audio file is denied unless `projects/<p>/qc/qc.json` exists, passed, is marked reviewed, and its SHA-1 matches the file. Names containing DRAFT or PREVIEW may be sent to ask a question.
3. **No mixed style bundles.** Writing a project scene under `projects/<p>/scenes/` or `short/` (and the papercut and isofigure root files) that imports another bundle's kit is denied, using `style_bundle` from `config.json`. Comments that mention another kit are ignored; shared contracts such as `rig` and `three-core` are not listed.
4. **No key-based model calls.** While `CLAUDE.md` does not carry `PAID_API_CALLS: enabled` on its own line, it denies commands that name the Anthropic API host in a request, set the Anthropic key or token variables or the Bedrock, Vertex or Foundry variables, or use `--bare`. It denies `claude -p` unless `claude auth status` reports `claude.ai`, first-party and logged in. It also denies any command or edit that writes the `enabled` line to `CLAUDE.md`.

Tests: `tests/test_guard_paid_calls.py`, `tests/test_guard_kit_imports.py`, and `tests/test_claude_code_provider.py` for the provider.

What this means for migration:

- The **rules** are harness-neutral (paths, hashes, `config.json`, regexes). The **plumbing** is Claude Code-specific: tool names, the stdin and stdout JSON shape, the `claude auth status` check and the `claude` command patterns.
- `dsh` has an equivalent attachment point (the `tools/pre-execute` waterfall, monotonic guards and `ctx.approval`). The `claude-code-mods` bridge appears to run Claude Code mods, not `settings.json` command hooks (inferred), so the script does not carry over unchanged. Without a port, a `dsh` agent runs with none of the four protections.
- **Outward channels differ per harness.** Rule 2 guards `SendUserFile` only. The fork's `imchat` and `browser-bridge` plugins could send a file or message with no QC receipt check, so a port must list every outward channel the harness has, not translate the one tool name.
- **Prose rules are not in the hook.** The `CLAUDE.md` rules on deletes (Recycle Bin only), read-only external repos, browser safety and creative calls are instructions, not enforced code. Another harness will not load `CLAUDE.md` or the auto-memory folder. They need an `AGENTS.md` equivalent, and the ones that matter should become checks.
- **The owner switch lives in a file named for one harness.** A harness-neutral checker should read the switch from a neutral location, or keep `CLAUDE.md` as an explicit, documented exception.

### The UI

`ui/server` does not call `claude` for its jobs; it runs the same CLI steps and scripts as subprocesses, so the call sites above are reached through those steps. The UI only checks whether a `claude` executable exists and shows a status chip (`ui/server/app.py`). The UI was skimmed, not tested.

## Migration options

| Option | What moves | Effort (unsupported guess) | Verdict |
|---|---|---|---|
| **A. Full port** | Pipeline, bundles, UI, publish rewritten as TypeScript `dsh` plugins | Months | Rejected: ties logic to `dsh` |
| **B. Pluggable LLM backends only** | Three LLM ports with new backends; no harness code | Days to prototype, weeks to validate | Do first; part of E |
| **C. Expose to `dsh` ad hoc** | A `dsh` plugin that shells out with hand-written tool wrappers | Days | Works, but wrappers drift and encode `dsh` assumptions; superseded by E |
| **D. Stay as is** | Nothing | None | Valid fallback; see "What the migration buys" |
| **E. Capability contract plus thin adapter (recommended)** | Logic stays in Python behind a harness-neutral manifest; a generated `dsh` plugin is the adapter | Likely more than weeks: a manifest over every command and script, MCP, adapter, guard port and a 30-skill audit | Fits the goal; B is its first phase |

## Target architecture (option E)

```
              +--------------------------+      +--------------------------+
              |  video_explainer UI      |      |  Any harness (dsh today,  |
              |  (FastAPI + React)       |      |  another later)           |
              +------------+-------------+      +------------+-------------+
                           |                                 |
                           |                    thin adapter (replaceable)
                           |                    dsh-plugins/video-explainer
                           |                    tools, jobs, guard, skills
                           |                                 |
              +------------v---------------------------------v-------------+
              |  Capability contract (harness-neutral, versioned)          |
              |  capabilities.json  +  CLI (argv + JSON result)  +  MCP    |
              +------------------------------+-----------------------------+
                                             |
              +------------------------------v-----------------------------+
              |  video_explainer core (Python, no harness imports)         |
              |  pipeline, style bundles, review/QC, publish, sound, TTS   |
              |  LLM ports: TextLLM | AgentLLM | VisionLLM                 |
              |  Policy port: guard rules as data + one checker            |
              +------------------------------------------------------------+
```

Rules that keep it loosely coupled:

1. **One manifest, many consumers.** A generated `capabilities.json` (from the CLI definition and `ui/server/steps.py`) lists every capability: id, argv template, inputs with JSON Schema, outputs, whether it is long-running, outward-facing, paid, or sends data off the machine. The UI, the `dsh` adapter and any future harness read it.
2. **Contract is argv plus JSON, not an SDK.** Every capability is a subprocess returning an exit code and JSON (stdout or a result file path). Add `--json` output to commands that only print text.
3. **MCP as the second face.** An MCP server over the manifest gives a tool surface most harnesses can consume. The fork has `dsh-plugin-mcp-server` and `mcp-client`, so `dsh` can consume it. The MCP server lives in this repo, not in the fork.
4. **The adapter holds no pipeline logic.** It maps capability to `ctx.tools`, long-running to `ctx.jobs`, outward-facing to approval policy, the skills directory to `customSkillDirs`, guard rules to a `tools/pre-execute` guard.
5. **LLM ports** (detail below). The core never imports `dsh`. A harness can be one optional backend, reached by shelling out.
6. **Policy as data.** The `guard.py` rules become a rule list plus one checker the core owns. Each harness's hook calls it. This is deferred (see "Guard hook").
7. **Skills stay in `.claude/skills/`**, referenced from `dsh` by `customSkillDirs` or a link, with an audit so they describe the capability contract rather than Claude Code tool names.
8. **No harness state in project data.** `projects/` stays the only video state.
9. **Contract tests** run each capability through the manifest and check the JSON result, so a replacement adapter can be validated against the same tests.

"All functionality" means every CLI command or script entry: ingest, script, narration, voiceover, sound, storyboard, render, shorts, refine and fact-check, every style-bundle scaffold, finalize and build step, lip sync, review and radio cut, continuity QC, endcards, publish (dry run by default), comic, isofigure and papercut builds, and the ComfyUI drivers. The inventory comes from the generator, so coverage can be checked by count.

UI: unchanged by default (subprocess steps); optionally driven by the manifest so the UI and adapter cannot disagree; an agent panel only through an adapter module. The test for loose coupling is that the UI, CLI and renders keep working with `dsh` stopped.

## LLM ports (owner decisions evaluated)

The owner proposal: any model may replace `generate` and `generate_json`; Claude stays for `generate_with_file_access`; visual inspection gets a neutral route if one proves good; the guard is preserved. Judged **sound and low risk, with three refinements and one caution**.

**What stays and what moves:**

| Group | Callers | After the change |
|---|---|---|
| Plain text or JSON (`generate`, `generate_json`) | about 27 in 15 modules | Any backend, chosen per stage |
| Agent, read-only (fact check, legacy analysis and verification) | 3 | Claude Code for now |
| Agent, write mode (scene generation x2, custom short scenes, legacy fixes) | 4 | Claude Code for now |

**What "any model" means under the current rules:**

| Route | Allowed now? | Notes |
|---|---|---|
| Claude through the Team login | Yes | Today's path |
| Local model on loopback behind an OpenAI-compatible server (Ollama, LM Studio, llama.cpp) | Yes | No cost, nothing leaves the machine; quality unknown. "Local" means a loopback address only: a LAN host or tunnel does not count |
| Hosted key-based model (DeepSeek, OpenAI and others) | No, until the owner sets `PAID_API_CALLS: enabled` | Also sends text off the machine |

**Refinement 1: three capability ports.**

| Port | Contract | Backends |
|---|---|---|
| `TextLLM` | `generate(prompt, system)`, `generate_json(prompt, system, schema)` | Claude Code (today), OpenAI-compatible HTTP, optionally a harness |
| `AgentLLM` | task prompt, working directory, allowed tools, write allowed or not; returns text plus files changed | Claude Code (kept) |
| `VisionLLM` | images plus prompt; returns structured JSON | Claude Code reading image files, OpenAI-compatible vision models |

Define `AgentLLM` now even with one backend: a later backend (a harness running headless, for example) then only implements that contract. Compute "files changed" by comparing the working tree before and after.

**Refinement 2: a direct HTTP text backend that enforces the money policy itself.** A plain completion does not need an agent loop, and routing it through a harness adds start-up time and coupling. Because this backend runs inside pipeline code, the hook never sees it (the repo's own rule says wrapper scripts in `src/` are covered only by the written rule). So it must refuse any non-loopback endpoint unless the owner switch is on (one shared `paid_enabled()` check), and say what text is sent and where. `scripts/asciistory_describe.py` is the pattern to copy. Whether `dsh` exposes an OpenAI-compatible endpoint was not verified.

**Refinement 3: capture, judge and fix for inspection** (next section).

**Caution:** the agent port covers scene code generation, the most quality-sensitive step. Keeping it on Claude is right, but it means the pipeline's riskiest model dependency does not move.

**Work, in order:**

1. One factory, `get_llm(config, purpose, stage)`, replacing the direct `ClaudeCodeLLMProvider(...)` constructions in the fact checker, refine, feedback, beat parser and inspector modules.
2. Per-purpose routing in `config.yaml` (`llm.text`, `llm.agent`, `llm.vision`, optional `llm.stages.<stage>`), defaulting everything to `claude-code` so nothing changes until a stage is switched.
3. The OpenAI-compatible HTTP backend with the policy check.
4. A JSON reliability layer: per-stage schema validation, one repair retry, the backend's JSON mode where it exists. Keep the `generate_json` signature. The current regex extraction will break on other models (preambles, trailing commas, truncation).
5. Context limits: check each whole-document stage against the backend's window; fail clearly or chunk.
6. Contract tests against a fake HTTP server, plus a small golden-prompt comparison per stage.

**Stages to try first**, by cost of a quality drop:

| Tier | Stages | Why |
|---|---|---|
| 1 (low stakes, structured) | beat parser, voiceover delivery tags, sync analysis, feedback parser, document analysis | Short outputs, easy to validate against a schema |
| 2 (creative text) | narration, script, short narration, plan, storyboard | Judged by a person; run both backends and compare |
| Stays on Claude | scene generation, custom short scenes, fact check, legacy fixes | Needs an agent |

Main risk: a silent quality drop (valid JSON, worse script). Switch one stage at a time and keep the Claude route one config line away. Side effect: each stage moved off Claude lowers Team plan use.

**The two script calls.** `asciistory_describe.py` is a vision call and fits `VisionLLM`; the review call in `popupbook3d_write_with_inkling.py` is text and fits `TextLLM` or can stay. Decide per script.

## Visual inspection: a neutral route

**Yes in principle, by splitting the single `--chrome` session into three steps.** Only the judging needs a model that can see.

| Step | Needs | Neutral version |
|---|---|---|
| Capture | Frames at fixed moments | Deterministic code, no LLM: render stills at each beat's mid and end frame (the house rule in `CLAUDE.md`) through Remotion or Playwright, and collect console errors and layout facts |
| Judge | A model that reads images and a checklist | `VisionLLM`: images, beat text, required elements and principles in; a structured verdict out |
| Fix | An agent that edits code | `AgentLLM` write mode (Claude for now), then re-capture and re-judge, with a bounded number of rounds |

The repo already points this way: the legacy `VisualInspector` parses beats, captures Playwright screenshots, analyses, fixes and verifies, and `asciistory_describe.py` has Claude Code judging an image headlessly. What is missing is the port that makes the judge replaceable.

**The port:** `inspect(request) -> verdict`, with two backends returning the same type: `agent-session` (today's `--chrome` flow, kept as the baseline and fallback) and `stills-vision` (capture, then any vision model).

```
request:  project, scene id, beats [{index, text, frame_mid, frame_end}], checklist, principles
verdict:  passed, per-beat element results, issues [{beat, severity, element, description, suggested_fix}],
          evidence image paths, backend name, cost
```

Fixing takes a verdict, so one fixer serves both backends.

| Stills route gains | Stills route loses |
|---|---|
| Same frames every run, so results are comparable and testable offline | Scrubbing, zooming, replaying |
| Any vision model, including local | Motion problems (jitter, easing, overlap in transit) |
| Cheaper, parallel, no Chrome extension | Live page inspection |
| Works under any harness | |

Mitigations: more frames per beat or a short filmstrip, and LLM-free checks that run first (blank frame, text overflow, element overlap, console errors, required elements missing from the DOM).

**Whether a good alternative exists is not known.** It needs a test:

1. Take scenes known to be good and inject defects: a missing required element, an overlap, cut-off text, a wrong colour, an empty frame. The injected defects are the ground truth.
2. Run the same scenes through the `agent-session` baseline, `stills-vision` with Claude reading the stills, and `stills-vision` with a local vision model.
3. Record detection rate against the injected defects, false alarms, time and cost. Fix the acceptance margin before running. The `--chrome` baseline is itself unvalidated, so agreement with it is not evidence of correctness; judge every backend, the baseline included, against the injected truth.

Budget: three backends across several scenes and defect types is far more than the repo's guidance of about 10 Claude calls per task. Agree a batch size with the owner (a larger batch needs an explicit yes), say what images are sent, and prefer the local-model runs first since they send nothing off the machine.

## Guard hook

**Decision: preserved.** The four rules and the wiring are unchanged. Porting the rules to data plus one checker is deferred until a second harness needs them. For now the guard covers Claude Code sessions, including (probably) the child sessions the pipeline starts. The new HTTP text backend carries its own check.

**False positives fixed in `.claude/hooks/guard.py`:** shell commands that only contained text were being denied.

| # | Cause | Fix |
|---|---|---|
| 1 | `claude ... -p` or `--bare` matched anywhere in a command | A call is recognised only at a command position (line start, after a separator or subshell, inside `-c` or `-Command`, after env assignments, `env`, `call`, `start`, `&` or a path prefix). The Python list form (`['claude', '-p']`) in inline scripts is still caught |
| 2 | The API host and the key variable names matched anywhere | The host counts only with a request or code-running form (`curl`, `wget`, `Invoke-*`, `python -c`, `node -e`, a piped interpreter). Key and provider variables count only as assignments |
| 3 | The body of a here-document written to a file was scanned as a command | A body is ignored only when it is written to a document file (`.md`, `.txt`, `.json`, `.yaml`, `.csv`, `.log`, `.html`) and no interpreter reads it |
| 4 | Any command quoting the owner-switch line was denied | Denied only when the command also names `CLAUDE.md` |
| 5 | A missing `claude` on the hook's PATH gave a generic denial | Still a denial (fail closed), now with a clear reason |

**Second pass: the relaxation opened a bypass, now closed.** The first version of fix 3 ignored every here-document body that no interpreter read. A command could write a script with `cat > run.sh <<'EOF' ... EOF` and run it with `bash run.sh`; the body was never examined. The fix is the document-file restriction in row 3, plus a check of the text of any script file a command runs from outside `src/`, `scripts/` and `.claude/` against the key-based rule (the paid-API rule already did this). Regression tests cover both. The guard tests (`tests/test_guard_paid_calls.py`, `tests/test_guard_kit_imports.py`) pass: 41 tests.

**Residual limits.** The rules are still pattern matching on command text. A command built from variables, a call made inside a wrapper script in `src/` or `scripts/`, or a script written some other way and run later is not seen; the written rule in `CLAUDE.md` covers those. Other relaxations (the narrowed host and key-variable matches) have only the listed tests behind them; an adversarial pass over each narrowed pattern is still open. If the hook's PATH lacks `claude`, a legitimate Team-login call from an agent session is denied; this stays fail-closed on purpose. Unparseable hook input still allows the call.

## What the migration buys

Stated plainly, so option D is weighed fairly. Today the pipeline works, the UI works, and the LLM steps cost nothing extra on the Team plan. The migration gives:

- **Model choice per stage**, which lowers Team plan use and allows local or cheaper models. This is delivered by the LLM ports alone (option B), not by a harness.
- **A conversational control surface and background jobs** through `dsh`, which the pipeline lacks today. This needs the adapter (option E) and is the only thing that truly requires a harness.
- **Portability** across harnesses, if the contract and MCP face are built.

If the owner mainly wants model choice, build the LLM ports and stop; the rest is optional. No measurement of benefit has been made.

## Feasibility by capability

"Feasible (docs only)" means the harness documentation supports it; nothing was run.

| Capability | video_explainer today | `dsh` equivalent | Feasibility | Notes |
|---|---|---|---|---|
| One-shot LLM call with JSON result | `claude --print` subprocess, regex JSON extraction | `dsh --profile headless "<task>"` prints the final answer; `--json` event stream; exit code 0 or 1; or the Python SDK | Feasible (docs only) | One task per invocation; per-call boot time and the SDK on Python 3.14 are not verified |
| System prompt and model choice | `--system-prompt`, `--model` | Profile and `llm-pi-ai` provider settings | Feasible (docs only) | Per-call override from Python is not confirmed |
| Model routes | Claude via Team login | `llm-deepseek`, `llm-pi-ai` (OpenAI-compatible, OpenAI Responses, Anthropic Messages, local servers) | Feasible (docs only) | Cost and policy issues below |
| Image input for frame review | Claude reads screenshots via `--chrome` | `ImageBlock` exists; `deepseek-flash` is image-capable, `deepseek-v4-pro` is text-only; `llm-pi-ai` sends images when the model declares image input | Feasible (docs only) | Vision is route-dependent |
| Browser-driven inspection | Claude in Chrome against the Remotion player | `browser-use` providers are experimental; the fork has `browser-bridge` | Weaker | Stills plus a vision model removes the browser dependency |
| Skills (30 in `.claude/skills/`) | Claude Code `SKILL.md` | `SkillRegistry` scans `.dsh/skills`, `.agents/skills`, configured dirs; same `<name>/SKILL.md` shape | Feasible (docs only) | `.claude/skills` is not in the documented scan list (inferred), so use `customSkillDirs` or a link; bodies need an audit |
| Guard hook | `PreToolUse` command hook | `tools/pre-execute` waterfall, monotonic guards, `ctx.approval` | Rewrite needed | The `claude-code-mods` bridge does not appear to run `settings.json` hooks (inferred). Until ported, `dsh` runs are unguarded |
| Long renders | Python subprocess, UI job runner | `ctx.jobs` background jobs | Feasible (docs only) | A render becomes a job the agent can wait on |
| Subprocess and Windows | Python, PowerShell or Git Bash | `ctx.subprocess` with scrubbed env, `sandbox-windows-acl` | Feasible (docs only) | The harness docs say Windows needs native validation |
| Runtime versions | Node 22, Python 3.14 | Node 24.22.3+ or 26.13.1+ | Compatible if kept separate | Remotion on Node 24 is not verified; keep Remotion on 22 and `dsh` on 24 across the subprocess boundary |

## Pros and cons of the harness route

### Pros

- A conversational front end, background jobs, sessions, subagents and scheduling that the pipeline lacks.
- Model choice through `llm-pi-ai`, including local servers that keep text and images on the machine at no token cost.
- Additive: the adapter lives under `dsh-plugins/`, isolated from the monorepo build, so it adds no upstream merge conflict.
- `ctx.jobs` and the approval pipeline map to long renders and to the "creative calls are offered" and "never post unasked" rules.
- The owner controls the fork, so a missing hook can be added.

### Cons

- **Policy conflict on paid calls.** `CLAUDE.md` sets `PAID_API_CALLS: disabled`. DeepSeek is not named, but its API is key-based pay-per-token and the intent covers it; the guard would not catch a `dsh` run on that route today.
- **Loss of the free path** for any stage moved off the Team login. Whether `dsh` could reuse a Claude login is not established and should not be assumed.
- **Privacy.** Hosted model calls send prompts and possibly frames to a third party with its own retention terms (not reviewed here). Local models avoid this.
- **Quality risk.** Scene generation writes Remotion React against a large house style and is tuned to `claude-sonnet-5-5`. No evidence yet that another model matches it. This is why the agent port stays on Claude.
- **Maturity.** `dsh` is a developer preview, unaudited, with breaking changes expected.
- **Language and runtime split.** A TypeScript host driving a Python 3.14 pipeline adds a process boundary, a second Node version and two dependency stacks.
- **Guard, skill and prose-rule rewrites** (see "The guard hook").
- **Repo rules.** `CLAUDE.md` forbids running code from external repos without asking. Installing, building or testing `dsh` needs the owner's yes per action.
- **Per-call overhead is not measured.**
- **No gain for deterministic stages** (TTS, ffmpeg, Remotion, lip sync, QC, publish).

## Risks and how to contain them

| Risk | Containment |
|---|---|
| Unintended paid calls | Keep `PAID_API_CALLS: disabled`, configure no key; the HTTP backend refuses non-loopback endpoints unless the owner switch is on; extend the checker to `dsh` before any `dsh` run on a hosted route |
| Data leaving the machine | Local first; say what is sent for any hosted route; ask before sending frames or private material |
| Unguarded agent runs | Port the guard to a `tools/pre-execute` plugin before unattended `dsh` use; list every outward channel (imchat, browser-bridge) and put the QC receipt check in front of each |
| Quality regression | Switch one stage at a time; fixed-prompt comparison before changing any default; Claude route one config line away |
| Guard relaxations missed something | Adversarial pass over each narrowed pattern; keep the written rule in `CLAUDE.md` |
| Upstream drift | Adapter under `dsh-plugins/`, logic in this repo, no edits to shared `packages/` files |
| Adapter leaks logic | Generate it from the manifest; contract tests and a second throwaway adapter prove portability |
| Manifest and CLI drift | Generate the manifest; fail tests when a command or script has no entry |
| Skill drift between two homes | `.claude/skills/` stays the single source |
| Prose rules lost under another harness | `AGENTS.md` equivalent; turn the important rules into checks |

## Recommended path

Each step that installs, builds or runs harness code needs the owner's yes first (`CLAUDE.md`, external repos). Phase 1 touches only this repo and is plain Python.

**Phase 1: LLM ports (no harness code). Run in: video_explainer.**
1. Add `TextLLM`, `AgentLLM`, `VisionLLM` and the `get_llm` factory; route every caller through it; default everything to Claude Code.
2. Add the loopback-only OpenAI-compatible text backend with its own policy check and the JSON reliability layer.
3. Trial stages one at a time in the tier order, against a local model first.
4. Split inspection into capture, judge and fix; build the injected-defect test set; run it within an agreed call budget.
5. Confirm by a harmless test whether the guard applies to child `claude` sessions started by the pipeline.

**Phase 2: the contract (this repo only). Run in: video_explainer.** Started: `capabilities.json` and its generator exist; see the change record. Generate `capabilities.json` from the CLI and `ui/server/steps.py`, add `--json` results, the coverage check and contract tests. Switch the UI step table to the manifest only after the tests pass. Add the MCP face.

**Phase 3: the `dsh` adapter. SWITCH to a new session opened on the Harness folder.** The hand-off for that session is `docs/handoffPhase3DshAdapter.md`. It goes under `dsh-plugins/video-explainer` in the fork: tools from the manifest, long steps as jobs, outward-facing steps behind approval, `customSkillDirs` pointing at `.claude/skills/`, and the guard ported to data plus a checker called by a `tools/pre-execute` plugin. Test in a throwaway profile with no keys.

**Phase 4: portability and cleanup. Run in: video_explainer** (the skill audit and the throwaway second adapter are both here). Audit the 30 skills and `video_make_core` for Claude Code wording; write a second throwaway adapter (for example a minimal MCP client script) that drives one capability end to end.

**Stop conditions:** if a moved stage fails the agreed quality margin, it stays on Claude; if the stills route misses the detection margin, `agent-session` stays the default. The ports and the contract remain useful either way.

## Where to run each step (which project to open)

The rules, the guard hook, the skills and the auto-memory attach to the folder a Claude Code session is opened in. video_explainer carries all of them; the Harness folder has its own `AGENTS.md` and `SAFETY.md` and none of the repo's rules. So the default is to work in video_explainer and open a second session on the Harness folder only when the step is `dsh` code.

| Step | Open this folder | Why |
|---|---|---|
| Phase 1: LLM ports, HTTP text backend, inspection split, guard checks | video_explainer | All pipeline code; the guard and `CLAUDE.md` rules apply |
| Phase 2: manifest, `--json` results, contract tests, MCP server | video_explainer | The manifest and MCP server live in this repo, not in the fork |
| **Phase 3: `dsh` adapter plugin** | **Harness folder (`D:\Github\deepseek-harness`), new session** | Code goes under `dsh-plugins/video-explainer`; needs Node 24 and pnpm, kept apart from Remotion's Node 22 |
| Phase 4: skill audit, second throwaway adapter | video_explainer | Skills and the adapter test client are here |

Rules for the switch:

- **Hand-off to the Harness session:** the path to `capabilities.json` and to this document, both read only. The adapter is generated from the manifest and never imports or edits pipeline code. This is the only shared file.
- **Do not copy this document into the Harness folder.** A copy drifts; point to the original path.
- **Any `dsh` install, build or test needs the owner's explicit yes per action**, in whichever session runs it (`CLAUDE.md`, external repos).
- **Cross-folder edits are avoided.** A session should edit only inside its own opened folder; editing the other folder needs extra directory access and extra permission prompts.
- **Unverified:** the guard hook is assumed not to apply to a session opened on another folder that edits video_explainer files (inferred from per-project hook loading).

## Deferred tasks

Not started. Pick up when the stage trials in Phase 1 begin.

- **Record the model per run, not only on the terminal.** Today `get_llm` prints `[llm] <purpose> calls use <model> (from <source>)` once per process on stderr (`src/llm/select.py`, `announce_model`). That line is lost when the terminal closes and is not stored beside a project's outputs. Write the same facts (purpose, model, source, timestamp, stage when known) to a per-project log, for example `projects/<p>/llm_runs.jsonl`, so a parity or stage comparison can show which model produced which output. Needs: a project path passed to the factory (or a run context), an append-only log, a test, and a decision on whether the UI job log should show it. Until then, parity runs must be checked by hand against the stderr line.

## Open questions for the owner

- Is model choice the main goal (then Phase 1 may be enough), or is a `dsh` agent driving the pipeline wanted (then all phases)?
- Which harness features must the plugin cover first: running pipeline steps, review and QC, publish, or the style-bundle skills?
- Is a DeepSeek hosted route acceptable at all, given the paid-call rule and the privacy point? If yes, who edits `CLAUDE.md` and what spend limit applies?
- Which local text and vision models and what GPU budget are available? (Other local-model work in this repo competes for the same GPU.)
- What call budget is acceptable for the inspection comparison?
- May an approved throwaway environment (separate checkout, no keys, `dsh --dump-config` first) be used to test the adapter on Windows?
- Is the MCP face wanted for other tools too (for example Claude Code itself)?

## What this review did not establish

- Whether `dsh` runs correctly on this Windows machine with the fork's current state.
- The Python SDK's compatibility with Python 3.14 and its per-call latency.
- Whether per-call model and system-prompt overrides exist in the SDK or headless profile.
- Quality of DeepSeek or any local model on scene generation, text stages or inspection.
- Retention and data-use terms of any hosted model route.
- Whether Remotion renders under Node 24.
- The exact behaviour of the skill scanner for `.claude/skills` (inferred from the documented list; source not read).
- Whether the guard hook applies inside `claude` sessions the pipeline starts (inferred from the working directory; not tested).
- Whether the guard's narrowed patterns have other gaps; only the listed cases are tested.
- Effort figures, which are guesses.

## Change record

- 2026-12-06: first version, then revised for the owner's goal and the LLM, inspection and guard decisions.
- 2026-12-06: `.claude/hooks/guard.py` and `tests/test_guard_paid_calls.py` changed (false-positive fixes, then the heredoc and script-file hardening). The diff is not yet reviewed by the owner and nothing is committed.
- 2026-12-06: Phase 2 started ahead of Phase 1 at the owner's request. `capabilities.json` is generated by `python -m src.capabilities` (`--check` fails when stale) from the CLI parser (`build_parser()` split out of `main()` in `src/cli/main.py`, no behaviour change), the scripts' argparse calls (read with `ast`, never run) and the UI step table. 138 capabilities (40 CLI, 97 scripts, 1 module), 10 UI steps; 101 are not yet classified for LLM use, long-running, outward-facing or paid (`src/capabilities/meta.py`), and no capability returns JSON yet. Tests: `tests/test_capabilities_manifest.py`.
- 2026-12-06: Phase 1 step 1 done. `src/llm/` holds the ports (`TextLLM`, `AgentLLM`, `VisionLLM`) and the factory `get_llm(purpose, config, working_dir, timeout, stage)`. The 13 direct `ClaudeCodeLLMProvider(...)` constructions (fact check, refine, feedback, beat parser, inspector, scene generation x2, custom short scenes, delivery tags) now go through it; defaults are unchanged (Claude Code, same timeouts and working directories). `purpose="vision"` raises until a backend exists; `stage` is accepted but has no effect until config routing (Phase 1 step 2). Three test files patched `...ClaudeCodeLLMProvider` in the calling module; they now patch `...get_llm`. `tests/test_llm_factory.py` fails if any other module builds the Claude backend directly. Related tests pass (499 + 183). Nothing is committed.
- 2026-12-07: No model id is hard-coded in `src/` any more (the fact checker's `claude-opus-4-5-20251101`, the ten `claude-sonnet-5-5` sites and the `LLMConfig` default are gone). A model comes from, in order: an explicit argument, the environment (`VIDEO_EXPLAINER_LLM_TEXT_MODEL` or `_AGENT_MODEL`, then `VIDEO_EXPLAINER_LLM_MODEL`), `config.yaml` (`llm.text_model` or `agent_model`, then `llm.model`). If none is set the factory asks the user to choose from `llm.model_choices` and offers to save the choice to `config.yaml`; with no terminal it fails and names where to set it. The fact checker lost its Opus preference: set `llm.agent_model` for that. Code in `src/llm/select.py`; tests in `tests/test_llm_select.py` (688 related tests pass).
- 2026-12-07: Parity guards for the migration. `tests/test_llm_baseline.py` fails if `config.yaml` drifts from the baseline (`claude-code`, `claude-sonnet-5-5`, no per-purpose overrides) or if a `VIDEO_EXPLAINER_LLM_*` variable is set in the shell; change `BASELINE` in the same commit as any deliberate model change. Every `get_llm` call with the Claude backend now prints once per process, on stderr, `[llm] <purpose> calls use <model> (from <source>)`, where the source is an explicit argument, an environment variable, or a `config.yaml` key. `scripts/asciistory_describe.py` prints its model already. `.env.example` records the previous values; no `.env` is read.
- 2026-12-07: Phase 1 steps 2 to 4 built. (a) Routing: `get_llm` picks the backend from a stage override (`llm.stages.<stage>`), else `llm.text_provider` or `llm.agent_provider`, else `llm.provider`; routing in `config.yaml` applies even to callers that build their own `LLMConfig`. All 19 call sites now pass a stage name. (b) `src/llm/openai_compat.py`: text-only backend for any OpenAI-compatible endpoint, standard library HTTP, no SDK or harness. (c) `src/llm/policy.py`: it refuses any non-loopback endpoint unless the owner enabled paid calls, before anything is sent, and prints where hosted prompts go. (d) `src/llm/jsonreply.py` and one repair retry: tolerant JSON extraction (fences, preambles, trailing commas), refuses to guess on truncated or invalid replies. The general `llm.model` is not used for a non-Claude backend: it needs `llm.text_model`, its environment variable, or a stage model. Nothing is switched on: the shipped `config.yaml` routes nothing, so every call still uses Claude Code on `claude-sonnet-5-5`. Tested against a fake local server only; no real local model was run. Still open in Phase 1: golden-prompt comparison per stage (step 3 trials), the context-limit check, the vision backend and the inspection split (step 4).
- 2026-12-07: Phase 1 build complete except the trials. Added: vision backends (`src/llm/vision.py`: Claude Code reading image files on the Team login, and any OpenAI-compatible endpoint that accepts images, both policy-checked and both saying what is sent); `llm.vision_provider`, `llm.context_tokens` (a prompt that cannot fit the window is refused, not truncated); `claude_login_reason()` in `src/llm/policy.py` (same check as the guard); `StillsVisionInspector` (`src/refine/visual/stills_inspector.py`): Playwright frames, a `VisionLLM` judges, the agent fixes, no mock-frame fallback, a failed judge is "no verdict"; `refine --inspector {agent-session,stills-vision}` (default unchanged). Not done, each needs the owner's yes because it calls a model or runs a browser: golden-prompt comparison per stage, the injected-defect inspection test set, a real local-model trial, and the check that the guard hook applies inside `claude` sessions the pipeline starts. Frames are captured at mid-beat only; end-of-beat capture is still to add. Phase tests (about 570 related) pass.
- 2026-12-07: Phase 2 built. (a) All 138 capabilities are classified (`src/capabilities/meta.py`): model use, long-running, outward-facing, paid or off-machine, network, or local only. Evidence, not opinion: each script's source is scanned for model, paid-API and network-client signals (`signals` in the manifest), and a test fails if anything marked local-only shows one. Two earlier guesses were wrong and corrected: music (MusicGen) and sound effects run locally, so they are not paid or off-machine; only voiceover (TTS) is. (b) `src/capabilities/runner.py` runs any capability and returns one JSON result (`ok`, `exit_code`, `duration_s`, output tails, `changed_files` from a before and after listing of the project folder). Instead of adding `--json` to 138 commands, the runner wraps them; the manifest says `result.json: "via runner"`. It refuses unknown, unclassified, invalid and unapproved calls without running anything; capabilities that are outward-facing or paid or off-machine run only when the request carries `approved=true`, which only a human-approved step may set. (c) `src/capabilities/mcp_server.py` is a dependency-free MCP server over stdio exposing the 138 capabilities as tools, started with `python -m src.capabilities mcp`; it has no harness imports and calls the same runner, so approval rules are identical for every client. `python -m src.capabilities run <id> '<json>'` runs one from a shell. Not done: switching the UI step table to the manifest (optional, and the riskier change), a `--json` flag inside individual commands, and an MCP client check with a real harness. Tests: `tests/test_capabilities_manifest.py` (18 pass, including a stdio round trip in a separate process).

