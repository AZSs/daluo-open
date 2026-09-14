/**
 * auto 档：进计划模式的**确定性判据**（spec/plan-mode.md 演进节）。
 *
 * **为什么不靠模型自觉**：实测自主进入率是抽奖（四轮 3/3、1/3、4/4、1/3）。
 * **为什么不照抄 Tianshu 的 advisory**：六家实读里只有 Tianshu 有 harness 侧自动判据，但它只是
 * 「建议模型自己去调 plan 工具」（其注释明说*绝不直接改 plan mode*）；而本仓实测**劝导类干预五次零效果、
 * 机制类立刻生效**（kick 收走工具 → 提交 3/3）。故这里**直接定档**，判据来自 harness。
 * **为什么必须循环前定**（实测，探针 11）：大仓库 + 改动型任务、不给 `--plan`，两次真跑 24 轮/44 次调用、
 * 31 轮/61 次调用，**两次都从未发生任何改动**——「等首次写操作再拦」的信号根本不会出现。
 */
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * 「工作区非琐碎」的文件数阈值（缺省 200）。
 * **本仓的选择**（待真跑校准）：Tianshu 的 `full` 判据依赖它的 task-contract/分支/深度层信号，我们没有那套输入，
 * 故用「文件数」这个可确定计算的规模代理；200 足以把「几个文件的小项目」排除在外（本仓真跑里的小任务项目是 2~3 个文件）。
 */
export const AUTO_PLAN_MIN_FILES = 200

/** 扫描上限（有界：数够这个数就停，不做全量统计——判定只需「够不够阈值」）。 */
export const AUTO_PLAN_SCAN_LIMIT = 4000

/** 扫描时跳过的目录（不是「要改的工作区内容」）。 */
const SKIP_DIRS = new Set(['node_modules', '.git', '.daluo', 'dist', 'target', '.venv', '__pycache__'])

/** 改动意图的动词（中英）。**本仓的选择**：只看「用户要动东西」这一件事，不猜任务类型。 */
const MUTATION_INTENT = /(改|加|新增|实现|重构|迁移|修复|删|替换|接入|接入|调整|优化|add|implement|refactor|migrate|fix|change|update|wire|remove|rename)/i

/**
 * 是否该自动进计划模式：**改动意图 + 工作区非琐碎** 两条同时满足。
 * 问题型 prompt（「在哪 / 为什么」）或小工作区 → 不进（防把琐碎任务强加计划）。
 */
export function shouldAutoPlan(input: { prompt: string; repoFiles: number }): boolean {
  return MUTATION_INTENT.test(input.prompt) && input.repoFiles >= AUTO_PLAN_MIN_FILES
}

/**
 * 数工作区文件（**有界**：到 `limit` 即停；跳过 `SKIP_DIRS`）。目录不存在 → 0（不抛）。
 * 判定只需「够不够阈值」，故不求全量精确。
 */
export async function countRepoFiles(cwd: string, limit: number = AUTO_PLAN_SCAN_LIMIT): Promise<number> {
  let count = 0
  const walk = async (dir: string): Promise<void> => {
    if (count >= limit) return
    let entries: import('node:fs').Dirent[]
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return // 不存在/无权限 → 跳过（不抛）
    }
    for (const e of entries) {
      if (count >= limit) return
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) continue
        await walk(join(dir, e.name))
      } else if (e.isFile()) {
        count += 1
      }
    }
  }
  await walk(cwd)
  return count
}


/** 计划模式档（spec/plan-mode.md 演进节）。 */
export type PlanModeChoice = 'off' | 'auto' | 'always'

/** 覆盖档位的 env 键。 */
export const PLAN_MODE_ENV = 'DALUO_PLAN_MODE'

/**
 * 从 env 解析计划模式档（缺省 **auto**）。非法值 **fail loud**——静默兜底会让
 * 「我明明设了 off」变成查不出的悬案（同 budget 的 env 处置）。
 */
export function parsePlanModeEnv(env: Record<string, string | undefined>): PlanModeChoice {
  const raw = env[PLAN_MODE_ENV]
  if (raw === undefined || raw === '') return 'auto'
  if (raw === 'off' || raw === 'auto' || raw === 'always') return raw
  throw new Error(`${PLAN_MODE_ENV} 非法：'${raw}' —— 只接受 off | auto | always`)
}
