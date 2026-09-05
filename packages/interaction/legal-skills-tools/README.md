# `@deepseek-ai/dsh-legal-skills-tools`

Model-facing tools for the adopted legal skills (`patent-audit`, `patent-examine`,
`patent-workaround`, shipped under `.agents/skills/`; pipeline design in
[`docs/legal-skills-design.md`](../../../docs/legal-skills-design.md)):

- `legal_intake_form` — presents one skill's intake template as a structured form over the
  `ctx.legalIntake` seam (`LegalIntakeService`), instead of asking dozens of intake questions in
  prose. Field sections are derived from the skill's own `assets/*intake.yaml` by `buildIntakeSections`
  (`src/fields.ts`), never hand-maintained.
- `legal_run_stage` — runs a skill's `prepass.py`/`synthesize.py` reporting stage as a subprocess
  scoped to the session workspace and returns its JSON output as the tool's typed result.
- `legal_gate_status` — reads `patent-examine`'s or `patent-workaround`'s `cycle_state.py status` /
  `coverage_state.py status` gate ledger, normalized into one `{gates, cleared}` shape.

`ctx.legalIntake` follows the same Service Definition + scoped-waterfall shape as
`@deepseek-ai/dsh-user-questions`, kept in this one package rather than split into a separate seam
package: unlike the generic `ctx.userQuestions` seam, `ctx.legalIntake` is inherently specific to
these three skills' intake templates, so a UI package registers an answerer against it the same way
`@deepseek-ai/dsh-client-ui-user-questions` answers `ctx.userQuestions`.

Composed into the `standard`, `cordis`, and `ptc` agent presets
(`packages/preset/agent-presets/presets/*/agent.cordis.yml`) alongside `tool-ask-user`.
