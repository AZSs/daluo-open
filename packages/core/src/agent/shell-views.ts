/**
 * **shell 查看命令的识别**（`G2-10`，spec/tools.md 演进节）。
 *
 * 只回答一个问题：这条 bash 命令是不是「**整份查看一个文件**」——是的话，read-first 门就认它算
 * 「读过」（模型确实看到了内容，不必逼它再 `read_file` 一遍：同一份内容进上下文两次是白烧 token）。
 *
 * 两条边界都取**保守**一侧：
 * - 只认最朴素那一种（单段、无管道/重定向/连接符/变量/命令替换、程序 `cat`、恰好一个非选项参数）。
 *   `head`/`tail`/`sed -n`/`grep` 都是**局部视图**：把它们算成「读过整份」等于给 read-first 门开后门
 *   （凭 20 行预览就整份覆盖）；
 * - 结果必须**完整到达模型**（`输出完整()`）：被结果预算换成 stub / 中段省略的查看**不算**读过整份。
 */

/**
 * 这条 bash 命令是不是「整份查看一个文件」：是 ⇒ 要查看的那个参数；不是 ⇒ `undefined`。
 * 判不了就**不算**（保守方向）——「多读一次」比「盲覆盖」便宜得多。
 */
export function 整份查看的文件(command: string): string | undefined {
  if (/[|&;<>`$\n]/.test(command)) return undefined
  const 段 = command.trim().split(/\s+/)
  if (段[0] !== 'cat' || 段.length !== 2) return undefined
  const 参数 = 段[1]!
  if (参数.startsWith('-') || 参数 === '') return undefined
  return 参数
}

/** 输出**完整到达模型**了吗（没被结果预算换 stub / 内联省略）——只有完整到过才算「读过」。 */
export function 输出完整(output: unknown): boolean {
  if (typeof output !== 'string') return false
  if (output.startsWith('<persisted-output>')) return false // 落盘 stub：全文在文件里，模型没看到
  if (output.includes('[输出过大：')) return false // 内联省略：中段被砍了
  return output.trim() !== ''
}
