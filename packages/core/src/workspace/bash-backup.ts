/**
 * **bash 破坏性操作执行前的数据库快照**（`P1-k`，spec/tool-backup.md）。
 *
 * 缺口：`mutation-checkpoint.ts` 只在 `write`/`edit`/`multiedit` **之前**拍快照——bash 不在内
 * （研究结论：两边形态互补，大罗缺 bash 面）。而最容易「一条命令删掉一整个库」的恰恰是 bash：
 * `sqlite3 app.db 'delete from users'`、`psql ... -c 'drop table ...'`、`cat new > db.sqlite`。
 * 若存的做法：bash 执行前把命令里出现的 db 文件复制一份 `*.ruocun-backup`，并把备份位置写进工具结果；
 * **备份不自动清理**（无法确认同名文件归属）。本仓按同一判据实现，但**不引外部依赖、不改沙箱语义**。
 *
 * 三条口径（都写进 spec）：
 * 1. **只在「命令里真的出现 db 文件路径」时**备份——不是 `sqlite3` 就备份（`sqlite3 :memory:` 没有文件）；
 * 2. **备份失败必须出声**：不是让命令失败（备份是兜底不是门），而是把「这次没有可恢复备份」写进结果；
 * 3. **不自动清理**：`<file>.daluo-backup` 留着，由人决定何时删——同若存的诚实边界。
 *
 * **边界**：只备份**工作区内**的**已存在普通文件**（工作区外/新建/目录/符号链接目标不备份——前者可能
 * 是只读挂载，后两者没有「被破坏」的语义）；超过 `MAX_DB_BACKUP_BYTES` 跳过并出声（复制巨型库的代价
 * 由人决定，不静默拖垮一次命令）。快照在**沙箱外**由本进程做（沙箱只约束命令本身）。
 */
import { copyFile, stat } from 'node:fs/promises'
import { dirname, resolve, sep } from 'node:path'

/** 备份后缀（固定、可预测——人找得到它；不同于若存的命名，判据只要求「路径写进结果」）。 */
export const DB_BACKUP_SUFFIX = '.daluo-backup'

/** 视为「数据库文件」的扩展名（小写比较）。 */
export const DB_EXTENSIONS: readonly string[] = ['.sqlite', '.sqlite3', '.db', '.duckdb']

/** 超过这个大小不做执行前备份（复制成本可能远超命令本身；如实出声，不静默拖慢）。 */
export const MAX_DB_BACKUP_BYTES = 256 * 1024 * 1024

/** 命令里出现的 db 文件路径（去重、保持出现顺序；**只做词法提取**，不做 shell 求值）。 */
export function 命令里的数据库文件(command: string): string[] {
  const 出: string[] = []
  const 见过 = new Set<string>()
  // token 边界：空白 / 引号 / 常见 shell 元字符；允许路径里带 `/`、`.`、`-`、`_`、`@`。
  const 词 = command.match(/[A-Za-z0-9_@./\-]+/g) ?? []
  for (const w of 词) {
    const 小写 = w.toLowerCase()
    if (!DB_EXTENSIONS.some((ext) => 小写.endsWith(ext))) continue
    if (见过.has(w)) continue
    见过.add(w)
    出.push(w)
  }
  return 出
}

/** 绝对路径是否落在 `root` 里（工作区边界；`root` 自身与子路径都算）。 */
function 在工作区内(root: string, 绝对: string): boolean {
  const 根 = resolve(root)
  return 绝对 === 根 || 绝对.startsWith(根.endsWith(sep) ? 根 : 根 + sep)
}

const 人读大小 = (bytes: number): string => (bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)}MB` : `${Math.ceil(bytes / 1024)}KB`)

/**
 * 执行前备份（`bash.ts` 在 spawn 前调一次）。返回要追加进工具结果的**说明行**（0~N 条）：
 * 成功说清「备份到哪」，失败说清「这次没有备份」——调用方负责把它们拼进结果。
 */
export async function backupBeforeBash(input: { command: string; cwd: string }): Promise<string[]> {
  const 路径们 = 命令里的数据库文件(input.command)
  if (路径们.length === 0) return []
  const 注: string[] = []
  for (const 原始 of 路径们) {
    const 绝对 = resolve(input.cwd, 原始)
    if (!在工作区内(input.cwd, 绝对)) continue // 工作区外不在快照范围（只读挂载/越界写由 policy 管）
    const 备份 = 绝对 + DB_BACKUP_SUFFIX
    const st = await stat(绝对).catch(() => undefined)
    if (st === undefined) continue // 文件还不存在：没有「被破坏」的东西可备份
    if (!st.isFile()) continue
    if (st.size > MAX_DB_BACKUP_BYTES) {
      注.push(`[⚠ 未执行前备份 ${原始}：文件 ${人读大小(st.size)} 超过上限 ${人读大小(MAX_DB_BACKUP_BYTES)}——命令若破坏它，本次没有可恢复备份]`)
      continue
    }
    const 已有 = await stat(备份).then((s) => s.isFile(), () => false)
    if (已有) {
      注.push(`[执行前快照：${原始} 的备份已存在（${备份}）——不覆盖，沿用最早那份]`)
      continue
    }
    try {
      await copyFile(绝对, 备份)
      注.push(`[执行前快照：已备份 ${原始} → ${备份}（不自动清理；确认无用后自行删除）]`)
    } catch (error) {
      注.push(`[⚠ 未能执行前备份 ${原始}：${error instanceof Error ? error.message : String(error)}——这条命令若破坏它，本次没有可恢复备份]`)
    }
  }
  return 注
}
