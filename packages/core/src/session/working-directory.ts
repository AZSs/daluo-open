/**
 * 会话工作目录（`G3-43`，spec/session-working-directory.md）。
 *
 * **要解决什么**：切目录以前只能重启会话 —— cwd 在 run 启动时由 `env.cwd` 钉死，
 * 工具面也没有切目录的口子。本模块给「当前工作目录」一个**事件日志里的位置**（`working-directory/change`
 * 的 fold 投影），并定下**谁跟、谁不跟**的判据。
 *
 * **一条铁律：切目录不扩权限面**。边界根（本次 run 的 `env.cwd`）是权限/沙箱/逃逸判定的唯一依据，
 * 切目录只换**执行基点**（相对路径解析、bash 在哪跑），且候选必须在边界内 —— 越界一律拒。
 * 所以本模块导出的 `执行基点()` 不是「取当前目录」而是「**取一个合法的执行基点**」：
 * 候选越界 ⇒ **fail-closed 落回边界根**。
 *
 * 纯函数（`执行基点` / `在界内` / `当前工作目录`）与带 IO 的校验（`校验待切目录`）分开：
 * 判据直测纯函数，IO 那条在工具/装配层跑真文件系统。
 */
import { realpath, stat } from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import { isAbsolute, resolve, sep } from 'node:path'

/** 事件类型字面量（单一来源；写入侧与读侧都用它）。 */
export const WORKING_DIRECTORY_EVENT = 'working-directory/change'

/** 包含判定（纯函数，字符串口径；与 policy 的路径门同款）。两侧都先 `resolve` 归一。 */
export function 在界内(根: string, 绝对: string): boolean {
  const 界 = resolve(根)
  const p = resolve(绝对)
  return p === 界 || p.startsWith(界 + sep)
}

/**
 * **真身包含**：两侧各取一次 `realpath` 再比字符串。取不到（路径不存在/权限）⇒ false。
 *
 * 为什么需要它：同一个目录常常有**两个写法**——macOS 的 `/var` → `/private/var`、`/tmp` → `/private/tmp`，
 * 或项目放在软链接后面。边界根可能是一个写法、会话目录是另一个；只比字符串会把它当成「界外」，
 * 于是**合法的**切目录被 fail-closed 掉（边界照守，人却被误伤）。这条只在字符串判定失败时才走，
 * 所以正常的同命名空间路径**一次 IO 都不做**。
 */
export function 真身在界内(根: string, 绝对: string): boolean {
  try {
    return 在界内(realpathSync(根), realpathSync(绝对))
  } catch {
    return false
  }
}

/**
 * **执行基点**（policy 用它决定「相对路径按谁解析、bash 在哪跑」）：候选在边界内 ⇒ 归一后的绝对路径；
 * 缺省/空/越界 ⇒ **边界根**（fail-closed）。字符串判定不过时按**真身**再判一次（见 `真身在界内`）。
 */
export function 执行基点(候选: string | undefined, 边界根: string): string {
  const 界 = resolve(边界根)
  if (候选 === undefined || 候选 === '') return 界
  const 绝对 = isAbsolute(候选) ? resolve(候选) : resolve(界, 候选)
  if (在界内(界, 绝对)) return 绝对
  return 真身在界内(界, 绝对) ? 绝对 : 界
}

/** 当前工作目录（纯函数）：日志投影优先，缺省 = 起点根（无起点则 undefined）。 */
export function 当前工作目录(
  state: { workingDirectory?: string },
  起点根: string | undefined,
): string | undefined {
  const 记下的 = state.workingDirectory
  if (记下的 !== undefined && 记下的 !== '') return 记下的
  return 起点根
}

/** 目录是否还在（`ensure` 用：切过的目录可能被外部删掉——那时此后每条 bash 都会 ENOENT）。取不到 ⇒ false。 */
export async function 目录还在(路径: string): Promise<boolean> {
  try {
    return (await stat(路径)).isDirectory()
  } catch {
    return false
  }
}

/** 切换校验的结果（文案由本模块渲染，调用方只负责回给模型）。 */
export type 切换裁定 = { kind: 'ok'; cwd: string } | { kind: 'error'; message: string }

/**
 * 校验一个待切目录：**存在**、**是目录**、且 `realpath` 后仍在边界内。
 *
 * 为什么多一道 `realpath`：字符串包含判定拦不住符号链接指向边界外（既有路径门的同一残余）。
 * 切目录这一步值得多一道真身判定 —— 它的后果是**此后所有相对路径的解析基点**（一次绕过会被后续每一步放大）。
 * 相对目标按**当前执行基点**解析（不是按边界根），否则 `set sub` 在已切到 `<根>/a` 之后会跳到 `<根>/sub`。
 */
export async function 校验待切目录(目标: string, 边界根: string, 基准: string): Promise<切换裁定> {
  const 源 = typeof 目标 === 'string' ? 目标.trim() : ''
  if (源 === '') return { kind: 'error', message: 'working_directory: set 需要 path（要切到的目录）' }
  const 候选 = isAbsolute(源) ? resolve(源) : resolve(基准, 源)
  if (在界内(边界根, 候选) === false && 真身在界内(边界根, 候选) === false) {
    return {
      kind: 'error',
      message: `working_directory: 目标在会话边界根之外（${候选} 不在 ${resolve(边界根)} 内）——切目录不扩权限面，先把该目录放进工作区`,
    }
  }
  let 真身: string
  try {
    const st = await stat(候选)
    if (st.isDirectory() === false) {
      return { kind: 'error', message: `working_directory: 不是目录（${候选}）——切目录的目标必须是目录` }
    }
    真身 = await realpath(候选)
  } catch (error) {
    const 因为 = error instanceof Error ? error.message : String(error)
    return { kind: 'error', message: `working_directory: 目录不可用（${候选}）：${因为}` }
  }
  // 边界根**也要取真身**再比：macOS 的 `/var` → `/private/var`、`/tmp` → `/private/tmp` 这类
  // 系统级软链接会让「真身 vs 字符串根」永远判成界外（照字符串比会把**合法**子目录一起拒掉）。
  // 取不到真身（根不存在/权限）就退回字符串口径——那时下面这条按 `resolve` 比。
  let 真边界根 = resolve(边界根)
  try {
    真边界根 = await realpath(边界根)
  } catch {
    /* 取不到真身：按字符串口径继续（上一条已按字符串判过一次） */
  }
  if (在界内(真边界根, 真身) === false) {
    return { kind: 'error', message: `working_directory: 该路径指向边界根之外（${真身}）——软链接不改变可及范围` }
  }
  // **回的是归一后的输入路径，不是真身**：目录的两种写法（`/var` vs `/private/var`）必须与
  // 调用方的命名空间一致 —— 回真身会让边界比对（按调用方给的根做字符串判定）把它判成界外，
  // 于是「工具说切成功、执行却还在原地」这种最难查的不一致。真身只用来**验**（上面那道软链接门）。
  return { kind: 'ok', cwd: 候选 }
}
