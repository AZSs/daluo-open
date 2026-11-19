/**
 * 完整度门（G10-08）：防止“声称完成却留口”的机械闸。
 *
 * 与 sirius-base `check-completeness.mjs` 的关键差别：**不扫字符串/标识符，只扫注释**。
 * 本仓源码里有大量合法的 `TODO_WRITE`（工具名）、`TODO.md`（证据文件）和 `stub`
 * （结果预算/去重的技术名词）；朴素子串扫描会把它们全报红，然后逼人加白名单，
 * 最后闸就没人信了。用 TypeScript scanner 拿真正的注释区间，能一次把这些误报消掉：
 * - `TODO_WRITE` 是标识符（`_` 属 word char），`\bTODO\b` 不命中；
 * - `TODO.md` 是文件引用（负向断言排除）；
 * - `TODO-archive/` **同理**（归档目录的文件引用；`-` 属非 word char，`\bTODO\b` 会命中 ⇒
 *   2026-11 归档落地时这里是假红。**排除的是引用形态，不是放宽标记本身**：
 *   `TODO: 补完` 那样的真留口照样红）；
 * - 字符串里的 `TODO`（页面 UI 文案）不进注释区间；
 * - `stub` 只有在带“未完成语义”时才算违规，单纯的技术名词不报。
 *
 * 受检面：`packages/core/src`、`packages/cli/src`、`packages/server/src`、`scripts/`。
 * 排除 `packages/cordis` / `packages/cosmokit`（vendor fork，上游 TODO 不由本仓消化）。
 *
 * 退出码：0 通过；1 发现违规；2 闸门自身失效（自检没红 / 扫描面低于下限）。
 */
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import ts from 'typescript'

const ROOTS = ['packages/core/src', 'packages/cli/src', 'packages/server/src', 'scripts']
const MIN_SCANNED_FILES = 150

interface Violation {
  file: string
  line: number
  marker: string
  text: string
}

const DIRECT_MARKERS: readonly { marker: string; test: RegExp }[] = [
  { marker: 'TODO', test: /\bTODO\b(?!\.md)(?!-archive\b)/ },
  { marker: 'FIXME', test: /\bFIXME\b/ },
  { marker: 'XXX', test: /\bXXX\b/ },
  { marker: 'HACK', test: /\bHACK\b/ },
  { marker: '待实现', test: /待实现/ },
  { marker: '后续接', test: /后续接/ },
  { marker: '精简版', test: /精简版/ },
  { marker: '留口', test: /留口/ },
]

/**
 * `stub` 是个**语义双关**词：
 * - 本仓的“结果预算 stub / 去重 stub”是已实现的技术名词，不该报；
 * - “只是先 stub 一下 / stub for now”才是未完成信号。
 * 只有同时出现未完成语义才判违规。
 */
const STUB_MARKER = /\bstub(?:bed)?\b/i
const STUB_INCOMPLETE_CONTEXT = /not implemented|未实现|待实现|后续|以后|暂时|for now|placeholder|先\s*(?:stub|占位)/i

function lineAt(source: string, offset: number): number {
  return source.slice(0, offset).split('\n').length
}

/**
 * 扫一段源码的注释区间；导出给自检用（不是产品 API）。
 *
 * **模板字面量必须 `reScanTemplateToken`**（2026-11-19 修，若存对比吸收 P0-9 顺带暴露）：
 * TS scanner 是**无上下文**的——扫到 `${…}` 的 `}` 之后，它不知道要回到模板模式；下一次
 * `scan()` 会把**闭合反引号**当成「新模板开始」，于是后面整段源码被吞成模板正文（注释不再是
 * 注释、字符串不再被排除）。症状：真实留口扫不到 / 反引号后面的普通代码被误当注释。
 * 修法：按层记模板嵌套与 `${}` 内花括号，`}` 回到模板层时调 `reScanTemplateToken()`。
 */
export function scanSource(file: string, source: string): Violation[] {
  const violations: Violation[] = []
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, source)
  /** 每层模板模板内 `${}` 的花括号深度（栈顶 = 当前替换表达式）。 */
  const 模板栈: number[] = []
  let token = scanner.scan()
  while (token !== ts.SyntaxKind.EndOfFileToken) {
    if (token === ts.SyntaxKind.TemplateHead) {
      模板栈.push(0)
    } else if (token === ts.SyntaxKind.OpenBraceToken) {
      const 顶 = 模板栈.length - 1
      if (顶 >= 0) 模板栈[顶] = 模板栈[顶]! + 1
    } else if (token === ts.SyntaxKind.CloseBraceToken && 模板栈.length > 0) {
      const 顶 = 模板栈.length - 1
      if (模板栈[顶]! > 0) {
        模板栈[顶] = 模板栈[顶]! - 1
      } else {
        // 回到模板层：让 scanner 重新按模板扫（TemplateMiddle 继续表达式 / TemplateTail 收尾）。
        token = scanner.reScanTemplateToken()
        if (token === ts.SyntaxKind.TemplateTail) 模板栈.pop()
      }
    }
    if (token === ts.SyntaxKind.SingleLineCommentTrivia || token === ts.SyntaxKind.MultiLineCommentTrivia) {
      const text = scanner.getTokenText()
      for (const { marker, test } of DIRECT_MARKERS) {
        if (test.test(text)) violations.push({ file, line: lineAt(source, scanner.getTokenFullStart()), marker, text: text.trim().slice(0, 160) })
      }
      if (STUB_MARKER.test(text) && STUB_INCOMPLETE_CONTEXT.test(text)) {
        violations.push({ file, line: lineAt(source, scanner.getTokenFullStart()), marker: 'stub', text: text.trim().slice(0, 160) })
      }
    }
    token = scanner.scan()
  }
  return violations
}

/** 闸门自检：已知违规必须红，已知合法引用必须绿。 */
function selfTest(): void {
  const bad = scanSource('self-test.ts', '// TODO: finish this\nconst x = 1\n')
  if (bad.length === 0) {
    console.error('✗ 完整度门自检失败：已知 TODO 注释没有被发现——本闸已失效，任何“通过”都没有意义。')
    process.exit(2)
  }
  const badStub = scanSource('self-test.ts', '// stub for now\nconst x = 1\n')
  if (badStub.length === 0) {
    console.error('✗ 完整度门自检失败：已知“stub for now”注释没有被发现——本闸已失效。')
    process.exit(2)
  }
  const good = scanSource(
    'self-test.ts',
    '// See TODO.md for evidence. The TODO_WRITE tool is legitimate.\n'
      + '// 归档条目的落点在 TODO-archive/items-until-2026-10.md（文件引用形态）。\n'
      + '// persisted-output stub is an implemented mechanism, not a leftover.\n'
      + 'const text = "TODO in a string is not a source comment"\n',
  )
  if (good.length !== 0) {
    console.error(`✗ 完整度门自检失败：合法样例被误报 ${good.length} 处——先修闸再跑。`)
    process.exit(2)
  }
  // 排除只管「引用形态」：`TODO` 单独出现仍是留口（否则新加的负向断言会把闸放宽成恒绿）
  if (scanSource('self-test.ts', '// TODO: 补完这块\n').length !== 1) {
    console.error('✗ 完整度门自检失败：加了 `TODO-archive` 排除之后，裸 `TODO` 留口没被抓到——闸被放宽了。')
    process.exit(2)
  }
  // 模板字面量回归（2026-11-19）：`${…}` 之后 scanner 若不 reScanTemplateToken，闭合反引号被当成
  // 新模板开始、后面整段源码被吞 —— 真留口扫不到（下面第一条）。模板**字面量里**的 TODO 是字符串，不许报（第二条）。
  if (scanSource('self-test.ts', 'const s = `a${x}b`\n// TODO: 模板后的真注释\n').length !== 1) {
    console.error('✗ 完整度门自检失败：模板字面量之后的真 TODO 注释没被抓到——scanner 在模板模式失步了。')
    process.exit(2)
  }
  if (scanSource('self-test.ts', 'const s = `// TODO 只是模板字符串里的文本`\nconst ok = 1\n').length !== 0) {
    console.error('✗ 完整度门自检失败：模板字符串里的 TODO 文本被当成注释了。')
    process.exit(2)
  }
}

async function collect(dir: string): Promise<string[]> {
  const out: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'test') continue
      out.push(...(await collect(path)))
    } else if ((entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) || entry.name.endsWith('.js')) {
      // 本闸自身的注释要解释这些词，不能拿它们当违规（不是绕过：自检已钉住识别能力）。
      if (path === join('scripts', 'check-completeness.ts')) continue
      out.push(path)
    }
  }
  return out
}

selfTest()

const files: string[] = []
for (const root of ROOTS) files.push(...(await collect(root)))

if (files.length < MIN_SCANNED_FILES) {
  console.error(
    `✗ 闸门失效：只扫到 ${files.length} 个源文件（下限 ${MIN_SCANNED_FILES}）——检查 ROOTS 与排除规则；`
      + '空集上的“无残留”是真命题，不是检查通过。',
  )
  process.exit(2)
}

const violations: Violation[] = []
for (const file of files) violations.push(...scanSource(file, await readFile(file, 'utf8')))

if (violations.length > 0) {
  console.error(`✗ 完整度门失败：${violations.length} 处“声称完成却留口”的注释\n`)
  for (const v of violations) console.error(`  ${v.file}:${v.line}  [${v.marker}]  ${v.text}`)
  console.error('\n处理：补完整实现，或把该能力从“已完成”里撤下；不要改闸绕过。')
  process.exit(1)
}
console.log(`✓ 完整度门通过：已扫 ${files.length} 个源文件，注释无未完成标记（TODO.md 引用与技术性 stub 不误报）`)
