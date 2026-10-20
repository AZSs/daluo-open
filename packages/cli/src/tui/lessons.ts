/**
 * `/lessons` 面板（spec/tui.md 刀75；刀77 起可采纳）：把 `mineLessons()` 的候选**摆成两行一句话**的面板项。
 *
 * 刀75 时刻意只读；刀77 补上采纳动作（回车 → 写进工作区规范文件的生成块，见 `lessons-accept.ts`）。
 * 之所以先只读、后采纳：那些文件会自动进模型视野（`cli/trust.ts` 头注就是为这件事写的），
 * 自动改写等于自动改自己的行为规范——先得让人看懂挖掘质量，才谈落盘。
 *
 * **`value` 放候选签名**（不是序号、也不是整条候选）：采纳时按它**重挖一遍**找回当下那条，
 * 计数与证据才是最新的（序号会因日志新增而错位；快照里的证据会过期）。
 * 每条候选在面板上是这样摆的（`label` 一列 + `describe` 折行）：
 * ```
 * 序 要 edit 一个没读过的文件  先 `read_file` 它再 edit… · 2 次 / 2 会话 · 证据：s-1.jsonl#3 s-2.jsonl#3
 * ```
 * **证据必须落在 `describe` 里**（`value` 留给采纳用的签名，见上）：面板的渲染（`dialog.ts` 的 `dialogRows`）
 * 只画 `label` 与 `describe`——`value` 是给 `select` 面板采纳时用的，`info` 面板一个字都不画。
 * 所以「出现 4 次」还不够，要说清**哪几个会话的哪条事件**：候选被质疑时，人要能一条条翻回去看
 * （真相在 JSONL 里，这里只是指路）。
 */
import { mineLessons, type LessonCandidate, type MineReport } from '@daluo/core/internal'
import type { DialogItem } from './dialog.ts'

/** 归类 → 一个字的记号（面板一列宽度很贵；文字由 cue 承担）。 */
const 记号: Record<LessonCandidate['kind'], string> = {
  order: '序',
  env: '装',
  permission: '权',
  size: '量',
  other: '?',
}

/** 候选 → 面板项（纯函数：形状只看入参，测试不必起 TUI 也不必读盘）。 */
export function lessonsItems(report: MineReport): DialogItem[] {
  if (report.candidates.length === 0) {
    // **没挖到也要说话**：静悄悄一片空白会让人以为命令坏了——而且「本仓没坑」与「没扫到会话」
    // 是两句完全不同的话（同 `scanDocs` 的 `filesScanned` / `totalFound` 之分）
    const 扫 = report.scanned
    return [{
      label: '没挖到反复踩的坑',
      describe: 扫.files === 0
        ? '这个工作区还没有会话日志（.daluo/sessions 是空的）'
        : `扫了 ${扫.files} 份会话里的 ${扫.failures} 次硬失败，没有同一处出现过 2 次的`,
      value: '',
    }]
  }
  return report.candidates.map((c) => ({
    label: `${记号[c.kind]} ${c.cue}`,
    describe: `${c.lesson} · ${c.count} 次 / ${c.sessions} 会话 · 证据：${c.evidence.map((e) => `${e.file}#${e.seq}`).join(' ')}`,
    // 采纳时按签名找回这一条（见头注：序号会错位、快照会过期）
    value: c.signature,
  }))
}

/** 面板抬头/注释（「扫了多少」这句要在场：漏扫的情况下「没挖到」不等于「没有」）。 */
export function lessonsNote(report: MineReport): string {
  const 扫 = report.scanned
  const 尾巴 = 扫.sessionsSkipped > 0 ? ` · ${扫.sessionsSkipped} 份读不动（已跳过）` : ''
  // 刀77 起不再是「只读」：回车会写进规范文件。这句话必须跟着改——留着旧口径就是一个假承诺
  return `扫 ${扫.files} 份会话 / ${扫.failures} 次硬失败${尾巴} · 回车采纳一条，写进规范文件的生成块（git diff 可回滚）`
}

/** 装配方那一步：读盘 + 归类，失败如实报（不静默退回空面板）。 */
export async function loadLessons(dir: string | undefined): Promise<{ items: DialogItem[]; note: string }> {
  if (dir === undefined || dir === '') {
    return { items: [{ label: '找不到会话目录', describe: '当前会话没有日志路径（--no-log？）⇒ 没地方挖', value: '' }], note: '没有会话目录，没得采纳' }
  }
  try {
    const report = await mineLessons(dir)
    return { items: lessonsItems(report), note: lessonsNote(report) }
  } catch (error) {
    return {
      items: [{ label: '扫会话失败', describe: error instanceof Error ? error.message : String(error), value: '' }],
      note: '扫不动就没得采纳',
    }
  }
}
