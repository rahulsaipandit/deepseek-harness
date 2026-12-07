# Requests for a video_explainer session

Written for: whoever works in `D:\GAXON\video_explainer` (a Claude Code session or the owner). Nothing here was done: the dsh adapter work never edits that repo. Source: `dsh-plugins/video-explainer/PLAN.md`.

## 1. Close the shell bypass in `guard.py`

`ve_run` asks for approval before running any `needs_approval` capability, but a model can call the same argv through the shell tool (`pwsh`/`bash`), for example `python -m src.cli publish ...`, and skip it. `guard.py` has the same gap for Claude Code today.

- Add a rule that denies a shell command matching the argv of any capability with `needs_approval: true` in `capabilities.json`, unless it is the runner (`python -m src.capabilities run ...`).
- Derive the list from the manifest at run time so it cannot drift.
- Acceptance: the existing four rules still pass; a new fixture per approval-needing `kind` (cli, script, module) is denied.

### Status (2026-12-07): rule done in video_explainer; one adapter change is needed here

video_explainer commit `a630cd1` adds rule 5 to `guard.py` as an **opt-in strict approval mode**. It is off by default so Claude Code sessions in that repo are unaffected. The adapter must turn it on, or the rule never fires inside `dsh`.

**Request for the adapter (`dsh-plugins/video-explainer/src/guard.ts` or wherever `guard.py` is spawned):** when running `guard.py`, do one or both of:

- add `"harness": "dsh"` to the JSON call it writes to stdin (the same object as `tool_name` and `tool_input`); or
- set `VE_GUARD_STRICT_APPROVAL=1` in the spawned process environment.

Without either, `python -m src.cli voiceover ...` from `pwsh` is still allowed in `dsh`.

What strict mode denies, for `Bash` and `PowerShell` calls (the adapter already maps `pwsh` to `PowerShell`):

- any `python -m src.cli <subcommand>` or `python scripts/<name>.py` whose manifest entry has `needs_approval: true` (or is unclassified), matched by longest subcommand prefix so `plan create` is judged on its own entry;
- `python -m src.capabilities ... --approved`, because only the adapter may send it;
- `VIDEO_EXPLAINER_MCP_ALLOW_APPROVED` appearing in a shell command;
- everything, if `capabilities.json` cannot be read (fail closed).

It allows `--help`, read-only commands that only mention a script (`cat scripts/publish.py`), and the runner without `--approved`. The adapter's own `ve_run` spawns the runner directly, not through the guard, so it is not affected.

Acceptance for the adapter: add a case to `tests/integration.test.ts` that sends `python -m src.cli voiceover p1` through the real `guard.py` and expects a denial, plus `python -m src.cli list` expecting an allow. Limit: it matches common command shapes and cannot see through wrapper scripts or dynamically built `-c` strings.

## 2. Point `AGENTS.md` at the rules

`dsh` reads `AGENTS.md`; video_explainer has only `CLAUDE.md`. Add an `AGENTS.md` that points to `CLAUDE.md` (or repeats the four rules) so the prose rules reach a `dsh` session. Not verified: whether dsh reads `AGENTS.md` from this cwd.

## 3. State which Node Remotion expects

The design doc says Remotion stays on Node 22. The machine default is 26.13.1, `contract.node` in the manifest is just `node`, and the UI found Node under `D:\Program Files\nodejs`. Say which version the render steps need and how the runner chooses the binary (PATH, a setting, or a manifest field).

## 4. Optional manifest additions

- A per-capability timeout, so the adapter does not guess (it now uses `runnerTimeoutS` and `jobTimeoutS` from its own config).
- A JSON-on-stdout flag, so the adapter knows which capabilities print parseable JSON.
- A non-empty `summary` for the 12 capabilities that have none, and `params: []` instead of `null` for 12 others (the adapter tolerates both).

## 5. Environment note

The UI health check reported `ffmpeg` and `claude` as "not found" from a trimmed shell PATH. Worth checking from the owner's normal terminal.
