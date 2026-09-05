/** `legal-skills` namespace dictionaries. */

/** Simplified Chinese dictionary (the key-set source of truth). */
export const zh = {
  'disclaimer': '不构成法律意见。费用金额、表格名称与提交流程须对照最新的 USPTO 规定核实。',
  'intake.waiting': '等待提交材料',
  'intake.submit': '提交',
  'intake.submitting': '提交中…',
  'intake.section.untitled': '待补充信息',
  'intake.field.unknown': '未知',
  'stage.title': '阶段报告',
  'stage.exitCode': '退出码',
  'stage.verdict.fail': '不通过',
  'stage.verdict.cannot_assess': '无法判定',
  'stage.verdict.pass': '通过',
  'stage.verdict.not_applicable': '不适用',
  'stage.verdict.not_reached': '未覆盖',
  'gate.title': '门禁状态',
  'gate.cleared': '已清除',
  'gate.open': '待处理',
  'gate.blocked': '已阻断',
} satisfies Record<string, string>

/** The legal-skills namespace key union. */
export type LegalSkillsKey = keyof typeof zh

/** English dictionary, checked complete against the zh key set. */
export const en = {
  'disclaimer': 'Not legal advice. Fee amounts, form names, and filing mechanics must be re-verified against current USPTO practice.',
  'intake.waiting': 'Waiting for intake submission',
  'intake.submit': 'Submit',
  'intake.submitting': 'Submitting…',
  'intake.section.untitled': 'Intake',
  'intake.field.unknown': 'Unknown',
  'stage.title': 'Stage report',
  'stage.exitCode': 'Exit code',
  'stage.verdict.fail': 'Fail',
  'stage.verdict.cannot_assess': 'Cannot assess',
  'stage.verdict.pass': 'Pass',
  'stage.verdict.not_applicable': 'Not applicable',
  'stage.verdict.not_reached': 'Not reached',
  'gate.title': 'Gate status',
  'gate.cleared': 'Cleared',
  'gate.open': 'Open',
  'gate.blocked': 'Blocked',
} satisfies Record<LegalSkillsKey, string>
