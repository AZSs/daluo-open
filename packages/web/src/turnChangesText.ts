/**
 * 回合文件改动卡的**文案**（`spec/web-turn-changes.md`）。抽成纯函数是为了可判据：
 * 卡上的数字与措辞都由服务端真 diff 喂进来，页面只负责排版——不在这里重算任何 +/−。
 */
import type { TurnChangeFileData } from './api.ts'

/**
 * 点一个改动文件要交给右栏的东西（`spec/web-turn-changes.md` 决策 96）。
 *
 * **二进制也照给**：右栏预览自己对二进制有真分支——图片走 `/file/raw` 真渲染、其它如实写
 * 「二进制（type）不内嵌、也不当文本读」并给「用系统应用打开 / 复制路径」。在这里替用户判断
 * 「这个没什么可看的」只会让截图里的 .png 点不开。空路径（服务端脏数据）不给点。
 * `line` 恒为 1：改动行不等于文件里的行号，猜一个只会滚到错的地方。
 */
export function 点文件要打开什么(file: Pick<TurnChangeFileData, 'path'>): { path: string; line: number } | null {
  return file.path === '' ? null : { path: file.path, line: 1 }
}

/** 标题：「已编辑 N 个文件」（N = 真 diff 里净变化文件数，不是工具调用次数）。 */
export function 改动标题(文件数: number): string {
  return `已编辑 ${String(文件数)} 个文件`
}

/** 增删合计：`+116 −4`（减号用 U+2212，与 Codex / 原型一致）；全 0 时给空串（不编数字）。 */
export function 增删文本(added: number, removed: number): string {
  const 部分: string[] = []
  if (added > 0) 部分.push(`+${String(added)}`)
  if (removed > 0) 部分.push(`−${String(removed)}`)
  return 部分.join(' ')
}

/** 增删分段（文件行要分别上色）：只有 >0 的那一段有字，0 不显示假数字。 */
export function 增删分段(added: number, removed: number): { add: string; del: string } {
  return { add: added > 0 ? `+${String(added)}` : '', del: removed > 0 ? `−${String(removed)}` : '' }
}

/** 单文件状态字样（A/M/D；二进制只标状态不标行数）。 */
export function 状态字样(status: TurnChangeFileData['status']): string {
  return status === 'A' ? '新增' : status === 'D' ? '删除' : '修改'
}

/** 单文件的增删：二进制给「二进制」（行数不可数，不假装 0），普通文件用 `+a −r`。 */
export function 文件增删文本(file: Pick<TurnChangeFileData, 'added' | 'removed' | 'binary'>): string {
  if (file.binary === true) return '二进制'
  return 增删文本(file.added, file.removed)
}

/** 撤销确认条正文：**说清三件事**——撤哪些文件、回到哪个时刻、跨回合会怎样（原型 03 的定稿措辞）。 */
export function 撤销确认文案(文件数: number): string {
  return `撤销本轮对 ${String(文件数)} 个文件的改动，回到本轮开始前的快照。之后若这些文件又被改过，也会退回那个快照的内容；对话记录不受影响。`
}

/** 被拒绝的写入：单独如实注一句（不并进 +/−；也没有可撤销的改动）。 */
export function 被拒文案(次数: number): string {
  return `另有 ${String(次数)} 个写入被拒绝（权限 / Guardian），未计入上面的增删`
}

/** 已撤销后的标题（卡片保留：这一步确实改过又撤了，是审计事实）。 */
export function 已撤销标题(文件数: number): string {
  return `已撤销本轮 ${String(文件数)} 个文件的改动`
}
