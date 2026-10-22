/**
 * **工具定义不许掺运行环境量**的闸（`P1-36`，`spec/tool-registry.md` 演进节）。
 *
 * **要解决什么**：工具定义（`description` + `parameters`）是**每一次请求的最前缀**。前缀缓存按内容比对，
 * 定义里只要掺进一个随环境变化的量（`process.cwd()`、`Date.now()`、`os.homedir()`…），**每个新会话的
 * 第一次请求**就会带着与前一个会话不同的前缀 ⇒ 从第一个 token 起就没有缓存命中。
 * 现在的归因工具（`llm/cache-break.ts` 的 `perToolHashes`）只能**事后**告诉你「哪个工具哪一半变了」，
 * 这条闸要的是**事前**保证。
 *
 * **为什么必须是静态闸**：`daluoTools` 是**模块级单例**（`agent/tools/index.ts`），描述在模块加载时算一次
 * ⇒ 「装配两次比对定义」的判据**结构上永远绿**（我写过一版，把 `read_file` 的描述改成
 * `process.cwd() + '…'` 照样通过——同一进程里 cwd 不变，而且是同一个对象）。动态量只可能来自
 * **加载期读环境**，而那正是静态扫描能看出来的东西。
 *
 * **判定（两条 + 一道下限）**：
 *   · P1 每个 `description` 的初始化表达式里，**不许**出现环境量标识符（`禁用名`）：
 *         `process` / `Date` / `performance` / `Math` / `crypto` / `os` / `globalThis` / `import`，以及
 *         `homedir` / `tmpdir` / `cwd` 这类**裸调用**（有人 `import { cwd } from 'node:process'`）；
 *   · P2 **扫描面下限**：见到的 `description` 节点少于 `MIN_描述节点` ⇒ 闸门自身失效（`exit 2`）。
 *         目录改名 / 工具换了写法都会让它空扫上「零违规」——那是真命题，不是检查通过。
 *
 * **边界（如实记）**：只扫 `packages/core/src/agent/tools/` 下的**内置工具**（插件工具在
 * `assembleDecisionContext` 之后并进来，另有一层，本闸不覆盖）；只看 `description`，不看参数**默认值**
 * （今天没有动态默认值；出现时再加一条，并先定义「哪些算动态」）。
 *
 * 用法：`node scripts/check-tool-definitions.ts [--root=<仓根>] [--verbose]`
 * 退出码：`0` 通过 / `1` 有违规 / `2` 闸门自身失效（自检没红 / 扫描面低于下限）。
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import ts from 'typescript'

/** 内置工具目录（单一来源；改名 ⇒ 找不到任何 description ⇒ 下限直接红）。 */
export const 扫描目录 = 'packages/core/src/agent/tools'

/**
 * 环境量标识符 —— 出现在 `description` 的初始化表达式里就算违规。
 *
 * `Math` 也在列：描述里要算数只有「格式化常量」一种正当用法（`BASH_DEFAULT_TIMEOUT_MS / 1000`
 * 是二元运算，不经过 `Math`），而 `Math.random()` 是最典型的「每次加载都不一样」。
 */
export const 禁用名: readonly string[] = [
  'process', 'Date', 'performance', 'Math', 'crypto', 'os', 'globalThis', 'import',
  'homedir', 'tmpdir', 'cwd', 'randomUUID',
]

/** 扫描面下限（真实值见 `--verbose`；塌陷即闸门失效）。 */
export const MIN_描述节点 = 40

export interface 违规 {
  file: string
  /** 1 起。 */
  line: number
  /** 命中的环境量名。 */
  名: string
}

/** 源文件里的 `description` 属性个数（供下限判定与 `--verbose`）。 */
export function 数描述(源: string, 文件 = 'x.ts'): number {
  return 遍历描述(源, 文件).length
}

/**
 * 取全部 `description` 属性的初始化表达式（工具级与参数级都算 —— 两者都是发给模型的定义）。
 * `'description'`（引号键）与 `description`（标识符键）都认。
 */
function 遍历描述(源: string, 文件: string): ts.Expression[] {
  const sf = ts.createSourceFile(文件, 源, ts.ScriptTarget.Latest, true)
  const out: ts.Expression[] = []
  const 走 = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node)) {
      const 名 = node.name
      const 是描述 =
        (ts.isIdentifier(名) && 名.text === 'description') ||
        (ts.isStringLiteralLike(名) && 名.text === 'description')
      if (是描述) out.push(node.initializer)
    }
    ts.forEachChild(node, 走)
  }
  走(sf)
  return out
}

/**
 * 查一个源文件里 `description` 掺进来的环境量。
 *
 * **认语法、不认字面量**（同 `check-entry-commands.ts` 那次假绿的教训）：只在**字符串/注释**里出现
 * `process` 不算（描述里写「用 `process.cwd()` 判」是讲知识，不是掺量）；只有真的**标识符引用**才算。
 */
export function 查环境量(源: string, 文件: string): 违规[] {
  const out: 违规[] = []
  for (const 初值 of 遍历描述(源, 文件)) {
    const 报 = (node: ts.Node, 名: string): void => {
      const { line } = node.getSourceFile().getLineAndCharacterOfPosition(node.getStart())
      out.push({ file: 文件, line: line + 1, 名 })
    }
    const 走 = (node: ts.Node): void => {
      /**
       * `process.cwd()` 的 AST 是 PropertyAccess（children 里 `process` 与 `cwd` **是两个兄弟节点**），
       * 所以必须在**父节点**上认一次就停 —— 否则同一次调用会报两条，而根因只有一个。
       */
      if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && 禁用名.includes(node.expression.text)) {
        报(node, `${node.expression.text}.${node.name.text}`)
        return
      }
      if (ts.isIdentifier(node) && 禁用名.includes(node.text)) {
        报(node, node.text)
        return
      }
      ts.forEachChild(node, 走)
    }
    走(初值)
  }
  return out
}

/** 扫目录（只取 `.ts`，跳过判据文件与 `index.ts` 的再导出）。 */
export function 扫目录(根: string): { 违规们: 违规[]; 描述数: number } {
  const 目录 = join(根, 扫描目录)
  let 名s: string[]
  try {
    名s = readdirSync(目录).filter((n) => n.endsWith('.ts'))
  } catch {
    return { 违规们: [], 描述数: 0 } // 目录不存在 ⇒ 下限会红（不在这里抛）
  }
  const 违规们: 违规[] = []
  let 描述数 = 0
  for (const n of 名s) {
    const 源 = readFileSync(join(目录, n), 'utf8')
    描述数 += 数描述(源, n)
    违规们.push(...查环境量(源, `${扫描目录}/${n}`))
  }
  return { 违规们, 描述数 }
}

/** 闸自检：已知违规必须红，已知合法必须绿。任一不过 ⇒ 闸门失效（`exit 2`）。 */
function 自检(): void {
  const 坏 = 'const t = { description: `当前目录 ${process.cwd()}`, parameters: {} }\n'
  const 坏结果 = 查环境量(坏, 'x.ts')
  if (坏结果.length !== 1 || 坏结果[0]?.名 !== 'process.cwd') {
    console.error(`✗ 自检失败：\`process.cwd()\` 拼进描述应报 1 条（process.cwd），实际 ${坏结果.length} 条`)
    process.exit(2)
  }
  /** 合法样本：只插**模块常量**（真实写法：`${BASH_DEFAULT_TIMEOUT_MS / 1000}`）。 */
  const 好 = "const t = { description: `超时（默认 ${BASH_DEFAULT_TIMEOUT_MS / 1000}s）`, parameters: {} }\n"
  if (查环境量(好, 'x.ts').length !== 0) {
    console.error('✗ 自检失败：插模块常量的描述被判违规（会把全部工具判红）')
    process.exit(2)
  }
  /** 假绿防线：环境量只出现在**字符串与注释**里 ⇒ 不许红（那是讲知识，不是掺量）。 */
  const 讲知识 = "// 别写 process.cwd()\nconst t = { description: '用 `process.cwd()` 判当前目录' }\n"
  if (查环境量(讲知识, 'x.ts').length !== 0) {
    console.error('✗ 自检失败：只在字符串/注释里提到环境量被判红（会把说明文字判死）')
    process.exit(2)
  }
  /** 参数级的 description 也要算（模型读到的定义里它一样在最前缀）。 */
  const 参数级 = "const t = { name: 'x', parameters: { properties: { p: { description: `${Date.now()}` } } } }\n"
  if (查环境量(参数级, 'x.ts').length !== 1) {
    console.error('✗ 自检失败：参数级 description 里的环境量必须判红 1 条')
    process.exit(2)
  }
}

function main(): void {
  const 根 = (process.argv.find((a) => a.startsWith('--root=')) ?? '--root=.').slice('--root='.length)
  const verbose = process.argv.includes('--verbose')
  自检()

  const { 违规们, 描述数 } = 扫目录(根)
  if (verbose || 违规们.length > 0) {
    console.log(`扫 ${扫描目录}：description 节点 ${描述数} 个（下限 ${MIN_描述节点}），命中环境量 ${违规们.length} 处。`)
  }
  if (描述数 < MIN_描述节点) {
    console.error(
      `✗ 扫描面低于下限：只见到 ${描述数} 个 description（下限 ${MIN_描述节点}）`
        + ' —— 闸门自身失效，不是「没有问题」。',
    )
    process.exit(2)
  }
  if (违规们.length > 0) {
    console.error('✗ 工具定义里掺了运行环境量（跨进程前缀缓存会全废）：')
    for (const v of 违规们) console.error(`  ${v.file}:${v.line}  ${v.名}`)
    process.exit(1)
  }
  console.log(`✓ 工具定义闸通过：${描述数} 个 description 全是静态内容（无 process/Date/os 之类环境量）`)
}

if (process.argv[1] !== undefined && process.argv[1].endsWith('check-tool-definitions.ts')) main()
