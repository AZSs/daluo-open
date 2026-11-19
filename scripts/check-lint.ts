/**
 * **lint / format 闸**（`P1-n`，spec/lint-gate.md）：把「风格会漂」的五类退化变成可机检的红。
 *
 * 缺口（研究结论）：本仓有 typecheck + 十几道结构闸，但**没有 lint/format**——`var`、`any`、
 * 未使用的局部变量、行尾空白、tab 缩进这些「单看每处都不致命、积累起来让代码变锈」的东西只能靠自觉。
 * 若存把 lint/format 放进工程闸；本仓**不引 ESLint/Prettier 依赖**（那是另一套工具链与几百条配置，
 * 而且格式化整个仓库会造出一次不可评审的巨型 diff），改为**用 TypeScript 自己的 AST** 做五条
 * 确定的判据 + **基线棘轮**（存量入 baseline、只拦新增）。
 *
 * 五条判据（全部可机械复核）：
 * - `no-var`：`var` 声明（块级作用域优先）；
 * - `no-explicit-any`：显式 `any` 类型节点；
 * - `no-unused-local`：**局部**声明（const/let/function/class/interface/type/import 绑定）在文件内
 *   一次都没被引用（保守口径：注释里的同名出现也算「用过」——宁可漏报，不误伤）；
 * - `no-trailing-whitespace`：行尾空白；
 * - `no-tab-indent`：行首 tab 缩进；`needs-final-newline`：文件末尾缺换行。
 *
 * **基线**（`scripts/lint-baseline.json`）：存量违规逐条入账（`文件:规则` → 允许条数），
 * 只对**超过基线的新增**报红；`--write-baseline` 重写基线。这样闸一落地就是绿的，同时把
 * 「新增一处 `any`」变得可见、可拒绝。
 *
 * 退出码：0 通过 / 1 有新增违规 / 2 闸自身失效（受检文件数低于下限、基线读不出来、AST 解析失败）。
 */
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

/**
 * **根 = 当前工作目录**（不是脚本位置）：闸门夹具（`gate-registry.ts`）会把 cwd 指到临时仓根，
 * 于是基线/受检面都按夹具算——这样「塞违规样本 ⇒ 变红」测的是同一份逻辑，而不是真仓的豁免。
 * npm 跑时 cwd = 仓根，行为不变。
 */
const 仓根 = process.cwd()
const 基线路径 = join(仓根, 'scripts', 'lint-baseline.json')

/** 受检面（各包 `src` + 仓级 `scripts`；不含测试夹具、vendored fork 与 web）。 */
const 排除路径 = [/[/\\]node_modules[/\\]/, /[/\\]packages[/\\](cordis|cosmokit|web)[/\\]/, /\.generated\.ts$/, /\.d\.ts$/]
/** 受检文件数下限：低于它按「闸坏了」处理（空集上的真命题不是检查通过）。 */
export const MIN_文件 = 400

export type 规则 = 'no-var' | 'no-explicit-any' | 'no-unused-local' | 'no-trailing-whitespace' | 'no-tab-indent' | 'needs-final-newline'

export interface 违规 {
  file: string
  line: number
  rule: 规则
  detail: string
}

/** 收集受检文件（相对仓根路径，posix 分隔）：各包 `src/**` + `scripts/**`（不含子包 vendored）。 */
export function 受检文件(root: string): string[] {
  const 出: string[] = []
  const 走 = (dir: string): void => {
    for (const 名 of readdirSync(dir)) {
      const p = join(dir, 名)
      const st = statSync(p)
      if (st.isDirectory()) {
        if (排除路径.some((re) => re.test(p + '/'))) continue
        走(p)
        continue
      }
      if (!名.endsWith('.ts')) continue
      if (排除路径.some((re) => re.test(p))) continue
      出.push(relative(root, p).split(/[\\/]/).join('/'))
    }
  }
  const 包根 = join(root, 'packages')
  for (const pkg of readdirSync(包根)) {
    const src = join(包根, pkg, 'src')
    try {
      if (!statSync(src).isDirectory()) continue
    } catch {
      continue
    }
    if (排除路径.some((re) => re.test(src + '/'))) continue
    走(src)
  }
  const scripts = join(root, 'scripts')
  try {
    if (statSync(scripts).isDirectory()) 走(scripts)
  } catch {
    /* 夹具里可能没有 scripts/：受检面只算存在的那部分（文件数下限会兜底） */
  }
  return 出.sort()
}

/** 一行文本的规则（format 类）。 */
export function 文本违规(root: string, file: string, 原文: string, 行们: string[]): 违规[] {
  const 出: 违规[] = []
  for (let i = 0; i < 行们.length; i += 1) {
    const 行 = 行们[i]!
    if (/[ \t]+$/.test(行)) 出.push({ file, line: i + 1, rule: 'no-trailing-whitespace', detail: '行尾有空白' })
    if (/^\t/.test(行)) 出.push({ file, line: i + 1, rule: 'no-tab-indent', detail: '行首用 tab 缩进' })
  }
  if (!原文.endsWith('\n')) 出.push({ file, line: 行们.length, rule: 'needs-final-newline', detail: '文件末尾缺换行' })
  return 出
}

/** 标识符出现次数（子串口径：注释/字符串/别的标识符里的同名也算——**宁可漏报，不误伤**）。 */
function 出现次数(源: string, 名: string): number {
  return 源.split(名).length - 1
}

/** AST 规则（对单个文件）。 */
export function 语法违规(file: string, 源: string): 违规[] {
  const 出: 违规[] = []
  const sf = ts.createSourceFile(file, 源, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TS)
  const 局部声明: { name: string; line: number; exported: boolean }[] = []

  const 收声明 = (节点: ts.Node, 名: ts.Node | undefined, exported: boolean): void => {
    if (名 === undefined || !ts.isIdentifier(名)) return
    局部声明.push({ name: 名.text, line: sf.getLineAndCharacterOfPosition(名.getStart(sf)).line + 1, exported })
    void 节点
  }

  const 走 = (节点: ts.Node, 父: ts.Node | undefined): void => {
    // no-var
    if (ts.isVariableDeclarationList(节点) && (节点.flags & ts.NodeFlags.BlockScoped) === 0) {
      出.push({ file, line: sf.getLineAndCharacterOfPosition(节点.getStart(sf)).line + 1, rule: 'no-var', detail: '用 const/let 代替 var' })
    }
    // no-explicit-any
    if (节点.kind === ts.SyntaxKind.AnyKeyword) {
      出.push({ file, line: sf.getLineAndCharacterOfPosition(节点.getStart(sf)).line + 1, rule: 'no-explicit-any', detail: '避免显式 any（写清形状或用 unknown）' })
    }
    // 声明收集（局部：变量 / 函数 / 类 / 接口 / 类型别名 / import）
    if (ts.isVariableStatement(节点)) {
      const exported = 节点.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false
      for (const d of 节点.declarationList.declarations) 收声明(节点, d.name, exported)
    } else if (ts.isFunctionDeclaration(节点)) {
      收声明(节点, 节点.name, 节点.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false)
    } else if (ts.isClassDeclaration(节点) || ts.isInterfaceDeclaration(节点) || ts.isTypeAliasDeclaration(节点) || ts.isEnumDeclaration(节点)) {
      收声明(节点, 节点.name, 节点.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false)
    } else if (ts.isImportDeclaration(节点) && 节点.importClause !== undefined) {
      const c = 节点.importClause
      if (c.name !== undefined) 收声明(节点, c.name, false)
      if (c.namedBindings !== undefined) {
        if (ts.isNamespaceImport(c.namedBindings)) 收声明(节点, c.namedBindings.name, false)
        else for (const el of c.namedBindings.elements) 收声明(节点, el.name, false)
      }
    }
    ts.forEachChild(节点, (子) => 走(子, 节点))
  }
  走(sf, undefined)

  for (const d of 局部声明) {
    if (d.exported || d.name.startsWith('_')) continue
    if (出现次数(源, d.name) <= 1) 出.push({ file, line: d.line, rule: 'no-unused-local', detail: `局部声明「${d.name}」没有被引用` })
  }
  return 出
}

/** 读基线（不存在 = 空基线；坏 JSON = 闸失效）。 */
export function 读基线(path: string): Map<string, number> {
  let 原: unknown
  try {
    原 = JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Map()
    throw new Error(`lint 基线读不出来（${path}）：${error instanceof Error ? error.message : String(error)}`)
  }
  if (typeof 原 !== 'object' || 原 === null || Array.isArray(原)) throw new Error('lint 基线不是对象')
  const m = new Map<string, number>()
  for (const [k, v] of Object.entries(原 as Record<string, unknown>)) {
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw new Error(`lint 基线条目非法：${k} = ${JSON.stringify(v)}`)
    m.set(k, v)
  }
  return m
}

/** 统计 → 与基线比：只报**超出基线**的新增；同时给出「基线里已消失的条目」（可 --write 收敛）。 */
export function 判违规(全部: readonly 违规[], 基线: ReadonlyMap<string, number>): { 新增: 违规[]; 过期: string[] } {
  const 计数 = new Map<string, number>()
  for (const v of 全部) 计数.set(`${v.rule} ${v.file}`, (计数.get(`${v.rule} ${v.file}`) ?? 0) + 1)
  const 新增: 违规[] = []
  const 配额 = new Map(基线)
  for (const v of 全部) {
    const k = `${v.rule} ${v.file}`
    const 剩 = 配额.get(k) ?? 0
    if (剩 > 0) {
      配额.set(k, 剩 - 1)
      continue
    }
    新增.push(v)
  }
  const 过期 = [...基线.keys()].filter((k) => !计数.has(k)).sort()
  return { 新增, 过期 }
}

/** 扫描整仓并应用基线（供脚本与判据共用）。 */
export function 扫描(root: string): { 文件数: number; 全部: 违规[] } {
  const files = 受检文件(root)
  const 全部: 违规[] = []
  for (const file of files) {
    const 源 = readFileSync(join(root, file), 'utf8')
    全部.push(...文本违规(root, file, 源, 源.split('\n')))
    全部.push(...语法违规(file, 源))
  }
  return { 文件数: files.length, 全部 }
}

function main(): void {
  const 写基线 = process.argv.includes('--write-baseline')
  let 结果
  try {
    结果 = 扫描(仓根)
  } catch (error) {
    console.error(`✗ check:lint 失效：${error instanceof Error ? error.message : String(error)}`)
    process.exit(2)
  }
  if (结果.文件数 < MIN_文件) {
    console.error(`✗ check:lint 失效：受检文件 ${结果.文件数} 个，低于下限 ${MIN_文件}——空集上的通过不是检查通过`)
    process.exit(2)
  }
  if (写基线) {
    const 计数 = new Map<string, number>()
    for (const v of 结果.全部) 计数.set(`${v.rule} ${v.file}`, (计数.get(`${v.rule} ${v.file}`) ?? 0) + 1)
    const 序列化 = Object.fromEntries([...计数.entries()].sort(([a], [b]) => a.localeCompare(b)))
    mkdirSync(dirname(基线路径), { recursive: true })
    writeFileSync(基线路径, `${JSON.stringify(序列化, null, 2)}\n`, 'utf8')
    console.log(`✓ check:lint 基线已写入（${计数.size} 条）：${relative(仓根, 基线路径)}`)
    return
  }
  let 基线
  try {
    基线 = 读基线(基线路径)
  } catch (error) {
    console.error(`✗ check:lint 失效：${error instanceof Error ? error.message : String(error)}`)
    process.exit(2)
  }
  const { 新增, 过期 } = 判违规(结果.全部, 基线)
  if (过期.length > 0) console.error(`（基线里有 ${过期.length} 条已不再违规——可跑 --write-baseline 收敛）`)
  if (新增.length > 0) {
    console.error(`✗ lint 发现 ${新增.length} 处新增违规（受检 ${结果.文件数} 个文件；存量已在 lint-baseline.json 入账）：`)
    for (const v of 新增.slice(0, 50)) console.error(`  ${v.file}:${v.line} [${v.rule}] ${v.detail}`)
    if (新增.length > 50) console.error(`  …还有 ${新增.length - 50} 处`)
    process.exit(1)
  }
  console.log(`✓ lint 闸通过：受检 ${结果.文件数} 个文件，无新增违规（基线 ${基线.size} 条）`)
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) main()
