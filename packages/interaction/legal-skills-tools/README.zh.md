# `@deepseek-ai/dsh-legal-skills-tools`

[English](README.md) | 中文

面向已采纳法律技能（`patent-audit`、`patent-examine`、`patent-workaround`，位于
`.agents/skills/` 下；管线设计见 `docs/legal-skills-design.md`）的模型可用工具：

- `legal_intake_form` — 将某个技能的摄取模板呈现为结构化表单，基于 `ctx.legalIntake` 接缝
  （`LegalIntakeService`），而不是用大段散文提出几十个摄取问题。表单分区由技能自身的
  `assets/*intake.yaml` 经 `buildIntakeSections`（`src/fields.ts`）派生，从不手工维护。
- `legal_run_stage` — 将某个技能的 `prepass.py`/`synthesize.py` 报告阶段作为子进程运行，
  作用域限定在会话工作区内，并将其 JSON 输出作为该工具的类型化结果返回。
- `legal_gate_status` — 读取 `patent-examine` 或 `patent-workaround` 的 `cycle_state.py status` /
  `coverage_state.py status` 门禁台账，归一化为统一的 `{gates, cleared}` 形状。

`ctx.legalIntake` 采用与 `@deepseek-ai/dsh-user-questions` 相同的服务定义 + 作用域瀑布形状，
放在这一个包内而非拆分为独立的接缝包：与通用的 `ctx.userQuestions` 接缝不同，`ctx.legalIntake`
本质上专属于这三个技能的摄取模板，因此某个 UI 包会像 `@deepseek-ai/dsh-client-ui-user-questions`
应答 `ctx.userQuestions` 一样，向它注册一个应答者。

已组合进 `standard`、`cordis` 与 `ptc` 三个代理预设
（`packages/preset/agent-presets/presets/*/agent.cordis.yml`），与 `tool-ask-user` 并列。
