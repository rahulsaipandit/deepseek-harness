# Plan: `dsh-plugin-video-explainer` (Phase 3 adapter)

Status: plan, 2026-12-07, updated after a code review. The plugin is built, unit-tested and boots in a keyless `dsh` (three tools and 30 skill aliases register); the review's fixes are in; the guard rules, including the `pwsh`, `apply_patch` and `present` translations, pass against a copy of the real `guard.py` (91 of 91 tests); a live denial in a running `dsh` is not yet seen. Facts below come from reading the harness source and docs, from `--dump-config` and a keyless boot of a throwaway profile, and from a stdio probe of the video_explainer MCP server. Items marked "verify" were not run.

Source of truth for the plan and the capability contract: `D:\GAXON\video_explainer\docs\designMigrateToDeepseekHarness.md` and `D:\GAXON\video_explainer\docs\handoffPhase3DshAdapter.md` (read only). The adapter holds no pipeline logic: it reads `capabilities.json` and calls the runner.

## What was established

| Question | Result |
|---|---|
| Does `dsh` run on this Windows machine? | Yes, from source, Node 26.13.1: `--dump-config`, `--help`, and a keyless `sdk` boot all exit 0. `pnpm` is not on PATH (Node 26 has no corepack); use `node --import tsx/esm apps/cli/src/bin.ts`. |
| Can `mcp-client` launch the stdio server? | Yes. A logging proxy saw `initialize`, `tools/list` and 138 tools, the right cwd, `PYTHONUTF8=1`, and no key-like variables. |
| Do the tools register on `ctx.tools` as `mcp__ve__*`? | Not seen. The SDK protocol has no tool-listing method. Verify with a plugin test. |
| Can `customSkillDirs` read `.claude/skills`? | It scans any directory for `<name>/SKILL.md`, **but 29 of 30 video_explainer skills would be ignored**. The registry accepts only kebab-case names (`^[a-z0-9]+(?:-[a-z0-9]+)*$`); the skills are named `asciistory_make_video`, `video_make_core` and so on. The provider logs `ignored: invalid skill name` and skips them. Only `remotion-best-practices` passes. |
| Does the Claude Code mods bridge run `settings.json` hooks? | Not checked (inferred no). The guard is a plugin either way. |

## Decision 1: the adapter calls the runner itself, not the MCP tools

`mcp_server.py` offers an `approved` argument only when the server process was started with `VIDEO_EXPLAINER_MCP_ALLOW_APPROVED=1`, and then honours whatever the caller passes. `mcp-client` fixes the environment per server and `tools/pre-execute` cannot rewrite arguments. So through `mcp-client` there are only two outcomes:

- Variable unset: the 24 capabilities that need approval can never run.
- Variable set: the model sees `approved` and can approve its own paid or outward call.

Neither is acceptable. The adapter therefore spawns the runner directly, which is the contract's "argv plus JSON" half:

`<python> -m src.capabilities run <id> '<json params>' [--approved]` from the repo root, with `PYTHONUTF8=1`.

The adapter appends `--approved` only after `ctx.approval` returned `allowed-once` for that exact call. Its tool schemas never contain an `approved` field. The MCP face stays for other harnesses and is not used here.

## Decision 2: three meta-tools by default, per-capability tools optional

All 138 summaries and parameter schemas total about 102,000 characters (measured). Registering each as a tool puts that in every model request (roughly 25k tokens by a 4-characters-per-token rule of thumb; an estimate). Default:

| Tool | Does |
|---|---|
| `ve_list` | Lists capabilities from the manifest, filterable by kind or flag. Read only. |
| `ve_describe` | Returns one capability's parameters and flags. Read only. |
| `ve_run` | Runs one capability by id with a params object. Approval, jobs and the guard apply here. |

The runner validates parameters, so `ve_run` loses nothing on safety. A name in `include` or `exclude` that matches no capability fails at load. Config `registration: 'per-capability'` registers one tool per capability instead (with `include` and `exclude` lists), for per-tool UI cards. Names follow `mcp-client`'s rule: pure function of the capability id, within the function-name contract.

## Decision 3: approval inside the tool body

`ve_run` calls `ctx.approval.request({ agent, toolName, callId, reason, signal })` itself for every capability with `needs_approval`, and for every `outward_facing` one regardless of other flags. This does not depend on waterfall order, so another listener cannot skip it. Properties from the source:

- Only `allowed-once` proceeds. `rejected`, `cancelled` and `unavailable` all refuse, with no run.
- Grants do not persist, so outward steps ask every time.
- Policy `never` is enforced inside the service. An unattended headless run therefore refuses every approval-needed capability.
- The request needs an open turn and a mounted answerer; with none, it is `unavailable`. The reason text names the capability id, its summary, the parameters, and its flags (paid, off-machine, outward). For a long-running capability the adapter first checks that a job registry and an owning session exist, so a human is never asked to approve a call that cannot start. `ve_run` sets no tool-level `timeoutMs`: that deadline would also count the time a human takes to answer. The runner enforces its own timeout.

## Decision 4: long-running capabilities as jobs

23 capabilities are `long_running`. `ve_run` starts them with `ctx.jobs.start({ kind, label, owner: <session id>, toolCall, run })`. `run` spawns the runner and returns `{ cancel, done }`. Chunks go to the job ring. `cancel` kills the process tree. The call returns the job id; `dsh-tool-jobs` (mounted in `dsh-base`) provides `job_output`, `job_list`, `job_kill` and the completion notice. Approval happens before `start`, never inside the job.

- `JobKindMap` only has `bash`. The plugin adds `video_explainer` by declaration merging.
- Jobs die with the harness process (in-process registry). A render started under `dsh` is lost if `dsh` exits; the UI's job runner does not have this limit.

## Decision 5: guard as a plugin that runs `guard.py`

`guard.py` reads `{ tool_name, tool_input }` on stdin and prints a `permissionDecision: deny` object. The adapter translates the dsh call into that shape and denies on a deny result.

- **Registration.** `ctx.tools.guard()` is synchronous and cannot be reordered (the docs say owner policy that must not be reordered belongs there). `tools/pre-execute` is async but can be skipped by an earlier listener that does not call `next()`. Recommended: a monotonic guard that runs the script with `spawnSync` for matching tools only. Cost: one blocked Python start per matched call. Fallback if that is too slow: `tools/pre-execute` plus a long-lived guard process.
- **Name mapping (argument names read from a booted dsh).** `pwsh` (the shell tool on Windows; `bash` elsewhere) to `PowerShell` / `Bash`; `write` and `edit` to `Write` and `Edit`; `apply_patch` (argument `input`) to one `Write` per file with the lines it adds (a deleted file becomes an empty `Write` to its path, and indented headers are recognised, as dsh's patch parser trims them); `present` (argument `files: [{ path, description? }]`; bare strings are also accepted) to `SendUserFile` by default. `str_replace_editor` is best effort.
- **Fail-open stays a problem.** The script allows on unparseable input. The adapter must treat a missing interpreter, a timeout, or non-JSON output as a deny.
- **Outward channels.** The script guards `SendUserFile` only, which dsh does not have. Real channels in this fork: `imchat` (relays agent replies to Telegram or Slack; no file sending found in its source, verify), `browser-bridge` (`browser_navigate`, `browser_type`, which can post or upload), `team-channel` tools, and `bash` itself. Plan: the adapter ships an `outwardTools` config list; any call to a listed tool whose arguments name a video or audio file runs the QC-receipt check (rule 2). Safest default: do not mount `imchat` or `browser-bridge` in the video profile (`imchat` already cannot run next to the web UI).
- **Shell bypass.** `bash` can run `python -m src.cli publish` directly and skip the adapter's approval. The Claude Code guard has the same gap today. video_explainer commit `a630cd1` added that rule as opt-in strict approval mode (rule 5 in `guard.py`); the adapter turns it on by setting `VE_GUARD_STRICT_APPROVAL=1` in the environment of the spawned `guard.py` (`runGuard` in `src/guard.ts`). Without the flag the rule never fires. Limit: it matches common command shapes and cannot see through wrapper scripts or dynamically built `-c` strings.

## Decision 6: skills through a provider, not `customSkillDirs`

`customSkillDirs` alone loads one of 30 skills. Renaming them in video_explainer would break Claude Code skill names and the references in `CLAUDE.md`, so it is not proposed. Instead the plugin registers a `SkillProvider` through `ctx.skills.registerProvider`:

- Scans `<skillsDir>/*/SKILL.md`, never copies, so `.claude/skills` stays the single source.
- Exposes each skill under a kebab alias (`video_make_core` becomes `video-make-core`) and rewrites other skills' names inside bodies to the aliases (but not a name that sits inside a path, with either slash), so "use the `video_make_core` skill first" still resolves.
- Bodies still mention Claude Code tool names; that audit is video_explainer's Phase 4.

## Package shape

Standalone npm package like the other `dsh-plugins/*` (own `package.json`, own tests, no workspace protocol, peer dependencies as in `skillhub`). Two plugin entries so each can be enabled alone: `dsh-plugin-video-explainer` (tools and skills) and `dsh-plugin-video-explainer/guard`.

- `inject` lists every `ctx.<service>` the code touches (`tools`, `approval`, `jobs`, `skills`). The live-boot notes in `dsh-plugins/README.md` show unit tests hide a missing entry.
- Config (no hardcoded paths): `repoRoot`, `manifestPath`, `pythonPath`, `registration`, `include`, `exclude`, `skillsDir`, `runnerTimeoutS`, `outwardTools`, `guardScriptPath`. A bad path fails at load, loudly.
- The manifest is read at load. A manifest with an unclassified capability (`classified: false`) is refused or treated as needing approval; decide which (see questions).

## Tests (no model call)

1. Fake `ctx`, as the sibling plugins do, with an injected spawn function. `cli_voiceover` with approval `rejected`, `unavailable` or `cancelled` never spawns; with `allowed-once` it spawns with `--approved`. A model-supplied `approved` argument is rejected.
2. A `long_running` capability starts a job, streams output, and settles; `cancel` kills it.
3. Guard: one fixture per rule (paid call from one-off code, unreviewed deliverable, mixed style bundle, key-based model call) plus the fail-closed cases (no interpreter, timeout, garbage output). Needs the real `guard.py` run, so approval first.
4. Skill provider against a copy of two skill folders: aliasing and body rewriting.
5. Boot check in the throwaway profile with the logging-proxy approach, then a real `ve_list` call once a model route is agreed.
6. With `dsh` stopped, the video_explainer CLI and UI still work (adds no dependency).

## Boot findings (2026-12-07)

- dsh disabled both rows until `package.json` declared `engines.dsh`; peer ranges on `@deepseek-ai/dsh-tools` (`^0.1.0-rc.6`) did not match runtime `0.2.3-alpha.4`.
- The shell tool here is `pwsh`; the guard now maps it. `apply_patch` and `present` were unguarded channels and are now mapped.
- With the plugin loaded, a probe saw 43 registered tools including `ve_list`, `ve_describe`, `ve_run`, and 30 `video-explainer-skills` aliases. A bad `repoRoot` fails loudly, naming both plugins.

## Code review (2026-12-07)

A review of the staged plugin found 8 issues; all are fixed, plus 4 it reported without fixing. Each has a test. Typecheck is clean and the real-guard run passes (91 of 91).

| Severity | Finding | Fix |
|---|---|---|
| Important | `present` takes `{ path }` objects; the guard read only strings and skipped every real call | Accept both shapes; real-guard tests use the real shape |
| Important | `apply_patch` deletes were dropped and indented headers missed | Delete becomes an empty `Write`; headers may be indented |
| Important | Human asked to approve before checking a job could start | Job-registry and owner check run first |
| Nit | include/exclude typos silently ignored | Fail at load |
| Nit | `ve_describe` ignored include/exclude | Same selection as `ve_list` and `ve_run` |
| Nit | Multi-byte characters split across output chunks | One `StringDecoder` per stream |
| Nit | Symlinked skill folders dropped silently | Scanned |
| Nit | Null manifest entry raised a raw `TypeError` | Clear error naming the entry number |
| Reported | A bare `pythonPath` such as `python` was rejected | Kept as written; not checked for existence (needs a PATH search), a wrong name fails at the first run |
| Reported | A tool deadline counted the human's approval time | `timeoutMs` removed; the runner keeps its own timeout |
| Reported | `jobTimeoutS` above about 2.1 million seconds overflows `setTimeout` | Values above 2,147,483 s refused at load |
| Reported | Skill names inside paths were rewritten | Names next to `/` or a backslash are left alone |

## Not verified

- Raw JSON Schema acceptance for the manifest's parameter schemas (arrays, defaults) in `ToolDefinition.parameters`.
- `ctx.jobs.start` end to end, `JobOutcome` shape, and process-tree kill on Windows.
- Whether `ctx.subprocess` env scrubbing (drops names matching `KEY|PASSWORD|SECRET|TOKEN`) would strip keys that approved paid capabilities need. If the pipeline reads them from its own `.env`, no effect.
- Which Node the pipeline's renders use. The machine default here is Node 26.13.1; the design doc says Remotion stays on 22 and is not verified on 24 or 26.
- Whether `dsh` reads `AGENTS.md` from the video_explainer cwd (video_explainer has only `CLAUDE.md`).

## Requests for video_explainer (not done here)

1. (Done in video_explainer `a630cd1`, enabled here by `VE_GUARD_STRICT_APPROVAL=1`.) `guard.py` rule: deny shell invocation of any `needs_approval` capability's argv outside the runner, derived from `capabilities.json`, so `bash` cannot bypass approval.
2. An `AGENTS.md` pointer in video_explainer so the prose rules reach a `dsh` session.
3. State which Node the Remotion steps expect and how the runner finds it (`contract.node` is just `node`).
4. Optionally, `stdout` JSON mode and a per-capability timeout in the manifest, so the adapter need not guess.
