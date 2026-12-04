import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

import { assembleSystemPrompt, renderToolPreference } from '../../../src/agent/system-prompt.ts'
import { READ_FILE, WRITE_FILE, 规范工具名 } from '../../../src/agent/tools/names.ts'

/**
 * 结构门：**工具名不许硬编码**（spec/tool-registry.md 演进节；`names.ts` 开头就写着
 * 「消费方不再手写字面量——谁硬编码 'read' 谁就在 toolName 变更时悄悄失效」）。
 *
 * 两条判据：
 * ① **工具名位置**（任何工具名）不得出现字面量：`toolName ===/!==`、`available(...)`、
 *    `tools.get(...)`、`.name ===/!==`。
 * ② **无歧义工具名**不得作为字符串字面量出现（跳过 import/export 说明符与注释）。
 *
 * ③ **未求值插值**：单/双引号字符串里残留 `${大写常量}` = 常量插值没生效（模型会看到字面 `${BASH}`）。
 *   **已知边界**：本扫描器不建模模板串里的 `${}` 嵌套（`` `...${xs.map((s) => `"${s}"`)}` ``），
 *   故判据 ③ **收窄**到「残留的是大写常量名」——正常的嵌套表达式用 `${s}`/`${c}` 这类小写变量，不会误报。
 *
 * **为什么 ② 只覆盖「无歧义」子集**：`bash`（也是 shell 路径 / TaskKind）、`edit`（也是 fileAccess op /
 * team action）、`grep`/`glob`（也是命令行与 rg flag）、`goal`/`subagent`/`workflow`/`skill`（也是 capability
 * 值与事件类型前缀）、`lsp`（也是协议名）——字面量闸对这些一律误报。它们的**位置**仍由 ① 覆盖。
 */

const ROOT = process.cwd()
const NAMES_FILE_SUFFIX = ['agent/tools/names.ts', 'agent/team/names.ts']

/** 无歧义子集：不会与其它命名空间的值撞车。 */
/**
 * 无歧义子集：不会与其它命名空间的值撞车。
 *
 * **`read`/`write` 不在这里**（`T-04` 改名后移出）：它们同时是 fileAccess op、WAL 读/写、流 read 的
 * 普通英文词，当字面量抓会成批误报；这两个名字由上面判据①（位置）覆盖。
 */
const UNAMBIGUOUS = [
  'multiedit', 'verify_work', 'declare_unverifiable',
  'session_search', 'web_fetch', 'ask_user_question', 'task_list', 'task_stop',
  'remember', 'recall', 'enter_plan_mode', 'exit_plan_mode',
  'subagent_stop', 'subagent_send', 'todo_write', 'escalate',
] as const

/** names.ts 里的全部工具名（用于判据 ①）。 */
async function allToolNames(): Promise<string[]> {
  const src = await readFile(join(ROOT, 'packages/core/src/agent/tools/names.ts'), 'utf8')
  return [...src.matchAll(/export const \w+ = '([^']+)'/g)].map((m) => m[1]!)
}

async function walk(dir: string, out: string[] = []): Promise<string[]> {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    // 跳过目录**按目录名**判：`!p.includes('/test/')` 在 Windows 上永远匹配不上（路径用反斜杠）
    // → 测试文件被一并扫描 → 闸门在 Windows 上恒红（CI windows 阻塞项就是这么红的）。
    // `release` 与 `dist` 同口径：桌面打包产物（`.gitignore` 的 `release/`，`scripts/build-desktop.ts`
    // 写出的 `.app`）里是**压缩后的另一个时间点的包**，既不是源码也不会进 git —— 扫它只让
    // 「本地打过包」的机器恒红（2026-12-04 实测：`大罗.app/.../ui-web/assets/index-*.js` 里一条
    // minify 后的 `report_findings` 让 `npm run check` 失败，而源码里该名早已走 `names.ts` 常量；
    // 该产物 486MB，顺带省掉每次全量扫描的 IO）。
    if (e.name === 'node_modules' || e.name === 'dist' || e.name === 'release' || e.name === 'test') continue
    const p = join(dir, e.name)
    if (e.isDirectory()) await walk(p, out)
    // `.js` 也要收（2026-09-21）：页面 JS 从 TS 模板字面量改成**真资源文件** `ui/page.js` 之后，
    // 只收 `.ts` 会让它**静默掉出这道门的覆盖**——而它恰恰是会被这道门咬到的那种文件
    // （页面里写过工具名字面量，当时门当场红过）。@type 之类仍按扩展名走，这里只放两种。
    else if (e.name.endsWith('.ts') || e.name.endsWith('.js')) out.push(p)
  }
  return out
}

/**
 * 单遍词法扫描：返回每行「字符串字面量内的文本」+ 该行是否 import/export 说明符。
 *
 * **必须跳过注释**：本仓注释大量使用反引号（如 `` `enter_plan_mode` ``），若不跳过会被当成模板串起始，
 * 把后续行整段误判成「字面量」（首版闸就这么错了，误报 113 处里绝大多数是注释）。
 */
function scanLiterals(src: string): { code: string; text: string; dollars: string[]; isSpecifier: boolean }[] {
  const lines = src.split('\n')
  const out = lines.map(() => ({ code: '', text: '', dollars: [] as string[], isSpecifier: false }))
  let quote: "'" | '"' | '`' | undefined
  let cur = ''
  let block = false
  let regex = false
  let regexClass = false
  let prev = '' // 上一个「有效字符」（用于判 `/` 是正则还是除号）
  lines.forEach((raw, idx) => {
    out[idx]!.isSpecifier = /^\s*(import|export)\b/.test(raw) && /\bfrom\b/.test(raw)
    let i = 0
    while (i < raw.length) {
      const c = raw[i]!
      if (block) {
        const e = raw.indexOf('*/', i)
        if (e < 0) return
        block = false
        i = e + 2
        continue
      }
      if (regex) {
        if (c === '\\') { i += 2; continue }
        if (c === '[') { regexClass = true; i++; continue }
        if (c === ']') { regexClass = false; i++; continue }
        if (c === '/' && !regexClass) { regex = false; i++; continue }
        i++
        continue
      }
      if (quote) {
        if (c === '\\') { out[idx]!.text += raw[i + 1] ?? ''; cur += raw[i + 1] ?? ''; i += 2; continue }
        if (c === quote) {
          out[idx]!.code += c
          // 按**字面量**判定（首版按行记引号类型：一行多个字面量时闭合即清成 undefined，判据永不命中）
          // 收窄到**真实失败模式**：残留的是 `${大写常量}`（= 常量插值没生效）。
          // 不收窄会把「嵌套模板表达式」误报——如 `...${xs.map((s) => `"${s}"`).join('、')}`
          // 里的 `${s}`（扫描器不建模 `${}` 嵌套，见文件头「已知边界」）。
          if ((quote === "'" || quote === '"') && /\$\{[A-Z_][A-Z0-9_]*\}/.test(cur)) out[idx]!.dollars.push(cur)
          cur = ''
          quote = undefined
          i++
          continue
        }
        out[idx]!.code += c
        out[idx]!.text += c
        cur += c
        i++
        continue
      }
      if (c === '/' && raw[i + 1] === '/') return
      if (c === '/' && raw[i + 1] === '*') { block = true; i += 2; continue }
      out[idx]!.code += c
      // 正则字面量：`/` 前是运算符/开括号/行首 ⇒ 正则（否则是除号）。必须处理——
      // 本仓 `const DYNAMIC = /[$`]/` 里的反引号会把后续整段误判成模板串（首版闸的第二次误报）。
      if (c === '/' && (prev === '' || '=(,:[!&|?{};+-*%<>~^'.includes(prev))) {
        regex = true
        i++
        continue
      }
      if (c === "'" || c === '"' || c === '`') { quote = c; cur = ''; i++; continue }
      if (!/\s/.test(c)) prev = c
      i++
    }
  })
  return out
}

/**
 * 判据② 的单段匹配：**按「完整片段」判**，不按 `\b`。
 *
 * `\b` 会把 kebab-case 的 CLI flag 名切出词边界 —— `'--no-auto-recall'` 里的 `recall` 前一个字符是
 * `-`（非词字符）⇒ `\brecall\b` 命中，于是「给自动召回加个开关」被判成「硬编码工具名」。
 * 真实的违规形态是工具名**自成一段**（`'recall'` / `"recall"` / `recall)`），故两侧都不许是
 * 字母数字或 `-`。收紧只针对「片段边界」，不放宽名字集合。
 */
function 字面量判定(n: string): RegExp {
  return new RegExp(`(?<![\\w-])${n}(?![\\w-])`)
}

describe('结构门：工具名单一来源（names.ts）', () => {
  it('★ 判据①：工具名位置不得出现字面量；判据②：无歧义工具名不得作字面量', async () => {
    const names = await allToolNames()
    expect(names.length).toBeGreaterThan(20) // 自检：真读到了常量表
    const files = await walk(join(ROOT, 'packages'))
    const violations: string[] = []

    for (const file of files.sort()) {
      // 归一分隔符：`relative()` 在 Windows 给反斜杠，而下面按 '/' 比对（定义文件跳过、路径展示）
      const rel = relative(ROOT, file).replaceAll('\\', '/')
      if (NAMES_FILE_SUFFIX.some((s) => rel.endsWith(s))) continue
      const lines = scanLiterals(await readFile(file, 'utf8'))
      lines.forEach((line, idx) => {
        // ① 位置类：任何工具名（含歧义名）
        for (const n of names) {
          const pos = new RegExp(`(toolName|\\.name)\\s*[!=]==?\\s*['"\`]${n}['"\`]|available\\(\\s*['"\`]${n}['"\`]|tools\\.get\\(\\s*['"\`]${n}['"\`]`)
          if (pos.test(line.code)) violations.push(`${rel}:${idx + 1} [位置] ${n}`)
        }
        // ③ 未求值插值：单/双引号字符串的内容里出现 `${` = 常量没插值成功的静默 bug
        //   （反引号模板串含 `${}` 是正常的，故必须按引号类型区分）
        for (const d of line.dollars) {
          if (!line.isSpecifier) violations.push(`${rel}:${idx + 1} [未求值插值] ${d.slice(0, 60)}`)
        }
        // ② 字面量类：无歧义名（模板串正文里出现即算；跳过 import/export 说明符）
        if (!line.isSpecifier) {
          for (const n of UNAMBIGUOUS) {
            if (字面量判定(n).test(line.text)) violations.push(`${rel}:${idx + 1} [字面量] ${n}`)
          }
        }
      })
    }
    expect(violations, `硬编码工具名 ${violations.length} 处：\n${violations.join('\n')}`).toEqual([])
  }, 30_000)

  it('★ 自检：判据② 收紧后仍抓真字面量（只放过 kebab-case flag 名，不放宽名字集合）', () => {
    // 真违规：工具名自成一段
    expect(字面量判定('recall').test("toolName === 'recall'")).toBe(true)
    expect(字面量判定('recall').test('= "recall"')).toBe(true)
    expect(字面量判定('recall').test("'recall:'")).toBe(true)
    // 不违规：kebab-case flag / 更长的标识符里出现同名词
    expect(字面量判定('recall').test("parsed.flags.has('no-auto-recall')")).toBe(false)
    expect(字面量判定('recall').test("'auto-recall-knob'")).toBe(false)
    expect(字面量判定('recall').test("'auto_recall'")).toBe(false)
  })

  it('★ 渲染后不得残留未求值插值（守住「改了常量但插值没生效 → 模型看到 ${BASH}」这一失败模式）', () => {
    const rendered = [
      assembleSystemPrompt({}),
      renderToolPreference(() => true),
      renderToolPreference(() => false),
    ].join('\n')
    const unevaluated = [...rendered.matchAll(/\$\{[^}]*\}/g)].map((m) => m[0])
    expect(unevaluated, `渲染后残留插值：${[...new Set(unevaluated)].join(', ')}`).toEqual([])
    // 反向自检：渲染文本里应真出现工具名（否则「没有插值」可能只是因为整段没渲染）。
    // **用词边界而不是子串**：`'read_file'` 也包含 `'read'`，子串断言会让「改回旧名」照样绿。
    expect(rendered).toMatch(/(?<![\w-])read(?![\w-])/)
    expect(rendered, '渲染文本里不该再出现旧名').not.toMatch(/read_file/)
  }, 30_000)
})

/**
 * `T-04`（2026-12-03）：`read_file`→`read`、`write_file`→`write`。
 *
 * 旧名**不再注册**，只在读旧数据时归一——所以这里钉两条：①旧名认得出；②**不做通用大小写折叠**
 * （`Read` 不该被当成 `read`：MCP/插件工具真的可能只差大小写，折叠会静默执行错工具）。
 */
describe('旧名归一（T-04）', () => {
  it('规范名是单字（不再是 read_file / write_file）', () => {
    expect(READ_FILE).toBe('read')
    expect(WRITE_FILE).toBe('write')
  })

  it('旧名映射回规范名；不相干的名字原样返回', () => {
    expect(规范工具名('read_file')).toBe(READ_FILE)
    expect(规范工具名('write_file')).toBe(WRITE_FILE)
    expect(规范工具名('bash')).toBe('bash')
    expect(规范工具名('nope')).toBe('nope')
  })

  it('不折叠大小写：`Read` 仍是 `Read`（不是规范名 `read`）', () => {
    expect(规范工具名('Read')).toBe('Read')
    expect(规范工具名('READ')).toBe('READ')
  })
})
