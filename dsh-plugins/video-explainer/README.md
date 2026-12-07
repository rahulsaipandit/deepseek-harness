# dsh-plugin-video-explainer

Thin adapter between DeepSeek Harness and the video_explainer capability manifest. Plan and decisions: [PLAN.md](PLAN.md). Status: boots in a keyless `dsh` profile (three tools and 30 skill aliases register; guard plugin loads); not yet exercised by a model call; the four guard rules passed against a copy of the real `guard.py`. The adapter sets `VE_GUARD_STRICT_APPROVAL=1` when it spawns `guard.py`, which turns on strict approval mode (rule 5, video_explainer `a630cd1`): a shell command cannot run an approval-gated capability or pass `--approved`. Two real-guard cases cover it (`voiceover` denied, `list` allowed) and passed on 2026-12-07 with `VE_RUN_GUARD=1`.

It holds no pipeline logic. It reads `capabilities.json`, offers capabilities as tools, asks a human before any that spend money, leave the machine or publish, runs long ones as background jobs, offers `.claude/skills` under hyphenated aliases, and (optionally) runs video_explainer's `guard.py` for `bash`, `write`, `edit` and configured outward tools. A different harness replaces it by reading the same manifest.

## Rows

```yaml
- id: video-explainer
  name: dsh-plugin-video-explainer
  config:
    repoRoot: D:/GAXON/video_explainer   # required; everything else derives from it
- id: video-explainer-guard
  name: dsh-plugin-video-explainer/guard
  config:
    repoRoot: D:/GAXON/video_explainer
    outwardTools: []                      # dsh tools that can send files or messages off the machine
```

`inject` is `tools`, `approval`, `jobs`, `skills`; `dsh-base` provides all four. `package.json` declares `engines.dsh` (`>=0.2.3-alpha.4 <0.3.0-0`, the version tested); without it dsh disables the rows because the `@deepseek-ai/dsh-tools` peer range is older than the runtime. Link it into a profile with a `node_modules` junction or `dsh plugin add`. Config fields are in `src/config.ts`.

## Safety properties

- No tool schema has an `approved` field, and a call that passes one is refused. `--approved` is added only after `ctx.approval` returns `allowed-once` for that exact call, every time.
- Capabilities that are paid, off-machine, outward-facing or unclassified in the manifest need approval. Approval that is rejected, cancelled, unavailable, missing, or asked outside an open turn means no run.
- The guard denies on a missing interpreter, a timeout, a nonzero exit, unparseable output or an unknown decision.

## Tests

```sh
npm install
npm test                                   # unit tests, fake ctx, no Python, no model
VE_REPO_ROOT=D:/GAXON/video_explainer npm test                     # also reads the real manifest
VE_REPO_ROOT=D:/GAXON/video_explainer VE_RUN_GUARD=1 npm test      # also runs a copy of guard.py in a temp tree
```

Note: `npm test` runs `node node_modules/vitest/vitest.mjs run`. With the `.bin` shim (`npx vitest`), all suites fail to load on this machine (`No test suite found`) while the local binary run passes; cause not isolated (suspected duplicate module instances from a drive-letter case mismatch).

## Not verified

See PLAN.md "Not verified". Notably: `exec.agent.session.id`, the job kind `videoexplainer` against the session record codec, raw JSON Schema acceptance of manifest parameter schemas in per-capability mode, and a live guard denial.
