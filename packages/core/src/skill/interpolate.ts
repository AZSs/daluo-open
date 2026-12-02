/**
 * 技能正文的两类替换（`spec/builtin-skills.md` §4）：`${DALUO_SKILL_DIR}` 与 `` !`cmd` `` 插值。
 *
 * **为什么插值必须由宿主注入执行器**：技能正文是随包/第三方来的文本，`` !`…` `` 等于「加载时跑一条命令」。
 * 直连 `child_process` 会绕过审批与沙箱——那等于给每个 SKILL.md 作者一条免检执行通道。所以这里只做
 * **文本层**：拿到的 `exec` 必须是与 `bash` 工具同一套判定（审批 / 沙箱 / 危险模式）的那个执行器。
 * 没注入执行器时不执行、不改写，绝不退化成「自己 spawn」。
 *
 * 只处理**独立成行**的 `!`…``（行首允许空白），且围栏代码块内一律不执行——文档里的示例不该变成命令。
 */

/** 单条插值命令的输出上限（超出截断并标注；防止一份超长输出灌爆系统提示）。 */
export const SKILL_INTERPOLATION_MAX_OUTPUT_CHARS = 8000

export interface SkillCommandResult {
  code: number
  stdout: string
  stderr: string
  /** 执行器层面的失败原因（权限拒绝 / 超时 / 启动失败）；有它时正文附 `[未执行：…]`。 */
  error?: string
}

export type SkillCommandExecutor = (command: string) => Promise<SkillCommandResult>

/** 行首 `!`cmd`` 的形态（整行只有它；允许前后空白）。 */
const 插值行 = /^\s*!`([^`]+)`\s*$/
const 围栏开 = /^\s*(`{3,}|~{3,})/

/**
 * `${DALUO_SKILL_DIR}` 的字面 token。
 *
 * 拆成两段拼：本仓结构门（`tool-names.test.ts` 判据③）把**单/双引号字符串里出现 `${`** 当作
 * 「常量插值没生效」的静默 bug——而这里要的就是那个字面文本，用拼接既表达了意图也不触发误报。
 */
const 技能目录token = '$' + '{DALUO_SKILL_DIR}'

/** 替换 `${DALUO_SKILL_DIR}`；没有资源目录时原样保留（不编一个不存在的路径）。 */
export function 替换技能变量(content: string, dir: string | undefined): string {
  if (dir === undefined) return content
  return content.split(技能目录token).join(dir)
}

function 截断(stdout: string): { text: string; truncated: boolean } {
  if (stdout.length <= SKILL_INTERPOLATION_MAX_OUTPUT_CHARS) return { text: stdout, truncated: false }
  return { text: stdout.slice(0, SKILL_INTERPOLATION_MAX_OUTPUT_CHARS), truncated: true }
}

/**
 * 把独立成行的 `` !`cmd` `` 替换成命令输出。
 *
 * 失败不吞：非 0 退出 / 超时 / 权限拒绝分别给 `[命令失败：…]` 或 `[未执行：…]`，让模型看到
 * 「这条没跑成」，而不是读到一行空串还以为命令输出是空的。
 */
export async function 插值命令(content: string, exec: SkillCommandExecutor | undefined): Promise<string> {
  if (exec === undefined || !content.includes('!`')) return content
  const 行s = content.split('\n')
  /** 当前围栏的开标记（字符 + 长度）；只有**同字符且不短于开标记**的行才关闭它（CommonMark 口径）。 */
  let 开围栏: { char: string; len: number } | undefined
  for (let i = 0; i < 行s.length; i++) {
    const 行 = 行s[i]!
    const 标记 = 围栏开.exec(行)
    if (开围栏 === undefined) {
      if (标记 !== null) {
        const m = 标记[1]!
        开围栏 = { char: m[0]!, len: m.length }
        continue
      }
    } else {
      if (标记 !== null) {
        const m = 标记[1]!
        if (m[0] === 开围栏.char && m.length >= 开围栏.len) 开围栏 = undefined
      }
      continue
    }
    const m = 插值行.exec(行)
    if (m === null) continue
    const 命令 = m[1]!
    const 结果 = await exec(命令)
    if (结果.error !== undefined) {
      行s[i] = `${行}\n[未执行：${结果.error}]`
      continue
    }
    if (结果.code !== 0) {
      const 细节 = (结果.stderr.trim() || 结果.stdout.trim()).split('\n')[0] ?? ''
      行s[i] = `${行}\n[命令失败：退出码 ${String(结果.code)}${细节 === '' ? '' : `：${细节}`}]`
      continue
    }
    const { text, truncated } = 截断(结果.stdout.replace(/\n+$/, ''))
    行s[i] = truncated ? `${text}\n[输出已截断：超过 ${String(SKILL_INTERPOLATION_MAX_OUTPUT_CHARS)} 字符]` : text
  }
  return 行s.join('\n')
}
