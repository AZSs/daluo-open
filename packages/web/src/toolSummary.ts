/**
 * **工具行的合并摘要**（`D-23`，参照 Claude Desktop 的会话视图行为）。
 *
 * ## 为什么需要
 *
 * 一轮里打十几个工具调用时，逐行铺开会把回答挤到屏幕外；而用户此刻要的是
 * 「它到底动了什么」：**读了几份、改了几份、跑了几条命令**。所以在这组工具行**上方**
 * 加一行摘要（`读了 2 个文件，改了 1 个，跑了 1 条命令`），**行本身照旧列出**（不折叠掉信息）。
 *
 * ## 只统计我们真知道的事
 *
 * - **只数工具调用**，不猜"读了几行""改了几行" —— 那要额外的 diff 数据源，
 *   而我们没有可靠来源时**不许编**（本仓纪律：给不出证据的就不写成事实）。
 * - **失败/运行中的也算"尝试"**，但**单独标注**：把失败混进成功计数等于骗人。
 * - 不认识的工具**不丢**：归到「其它 N 次」，否则新工具上线那天摘要会静默漏数。
 */

/** 一次工具调用的最小形状（与 `ThreadToolCallData` 兼容）。 */
export interface 调用形状 {
  readonly toolName: string
  readonly state: 'running' | 'done' | 'error'
}

/** 类别（按**对用户的意义**分，不按工具实现分）。 */
export type 工具类别 = '读' | '改' | '命令' | '搜' | '其它'

/** 工具名 → 类别。**新工具忘了登记 ⇒ 落到「其它」，不会静默消失**（判据钉着）。 */
const 类别表: Readonly<Record<string, 工具类别>> = {
  read: '读',
  // 旧名（T-04：`read_file`→`read`）——历史会话的投影里仍是旧名，别让它掉进「其它」。
  read_file: '读',
  open_file: '读',
  send_file: '读',
  // 改动类：写/编辑（multiedit 一次改多处也只算一次调用，按"次数"不按"文件数"）
  write: '改',
  write_file: '改',
  edit: '改',
  multiedit: '改',
  bash: '命令',
  powershell: '命令',
  grep: '搜',
  glob: '搜',
  repo_graph: '搜',
  web_fetch: '搜',
  web_search: '搜',
}

export function 归类别(工具名: string): 工具类别 {
  return 类别表[工具名] ?? '其它'
}

export interface 摘要 {
  /** 每个类别出现过的次数（只含有出现的类别）。 */
  readonly 次数: Readonly<Partial<Record<工具类别, number>>>
  /** 失败的次数（跨类别）。 */
  readonly 失败: number
  /** 还在跑的次数（跨类别）。 */
  readonly 进行中: number
  /** 投影说 running、但**这一条早就不在了**（进程退出留下的悬挂调用，跨类别）。 */
  readonly 中断: number
  /** 一行文案；**没有任何调用时返回空串**（调用方据此不画那一行）。 */
  readonly 文案: string
}

const 中文量词 = (类别: 工具类别, n: number): string => {
  switch (类别) {
    case '读': return `读了 ${String(n)} 处`
    case '改': return `改了 ${String(n)} 处`
    case '命令': return `跑了 ${String(n)} 条命令`
    case '搜': return `搜了 ${String(n)} 次`
    case '其它': return `其它工具 ${String(n)} 次`
  }
}

/**
 * 汇总一轮的工具调用。
 *
 * **文案顺序固定**（读 → 改 → 命令 → 搜 → 其它）：同一批调用在任何时候都得到同一句话，
 * 否则「摘要」会随渲染顺序变化而抖动（用户会以为出了新事）。
 */
export function 汇总工具调用<T extends 调用形状>(调用们: readonly T[], 在跑?: (调: T) => boolean): 摘要 {
  const 次数: Partial<Record<工具类别, number>> = {}
  let 失败 = 0
  let 进行中 = 0
  let 中断 = 0
  for (const 调 of 调用们) {
    const 类别 = 归类别(调.toolName)
    次数[类别] = (次数[类别] ?? 0) + 1
    if (调.state === 'error') 失败 += 1
    else if (调.state === 'running') {
      // **逐条**判（`D-29` 修正）：给了判据才分得出「这一条在跑」与「旧轮悬挂」；
      // 没给（老调用方）就照旧一律算进行中——但页面那条路**必须**给，否则旧调用会污染摘要。
      if (在跑 === undefined || 在跑(调)) 进行中 += 1
      else 中断 += 1
    }
  }
  if (调用们.length === 0) return { 次数: {}, 失败: 0, 进行中: 0, 中断: 0, 文案: '' }

  const 顺序: readonly 工具类别[] = ['读', '改', '命令', '搜', '其它']
  const 部分 = 顺序.filter((c) => (次数[c] ?? 0) > 0).map((c) => 中文量词(c, 次数[c] ?? 0))
  const 尾巴: string[] = []
  if (失败 > 0) 尾巴.push(`${String(失败)} 次失败`)
  if (进行中 > 0) 尾巴.push(`${String(进行中)} 个进行中`)
  if (中断 > 0) 尾巴.push(`${String(中断)} 个中断`)
  return {
    次数,
    失败,
    进行中,
    中断,
    文案: 尾巴.length === 0 ? 部分.join('，') : `${部分.join('，')}（${尾巴.join('、')}）`,
  }
}
