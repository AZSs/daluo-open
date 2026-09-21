/**
 * 嵌入模板字面量检查（spec/web-ui.md 决策 63/64 的现场产物）。
 *
 * **要抓的错**：页面那三段（`ui/html.ts` 的 `uiHtml` 返回值、`ui/css.ts` 的 `UI_CSS`、
 * `ui/js.ts` 的 `UI_JS`）把 HTML / CSS / JS **当成模板字面量的内容**装着。
 * 在这种文件里写一个**没转义**的反引号（最常见：注释里写
 * 「`isConnected` 那个判断」这种引用），模板会**当场提前闭合**：余下的 CSS/JS 变成普通 TS 代码。
 * 轻则 tsc 报一个**几百行之外**的语法错（我在这一个文件上一天被坑 9 次，每次都要往回翻找真正那行）；
 * 重则**同行两个**游离反引号（第一个闭合、第二个又开一个新模板把余下全文吞掉）⇒ 语法上**仍然合法**，
 * 页面静默少半截脚本。
 * （2026-09-21 之前这三段挤在一个 9177 行的 `ui.ts` 里；拆开后受检目标从一个文件变成三个，
 * 判据一条没放松。）
 *
 * **判据是「提前闭合」本身，不是「找游离反引号」**：真去找游离反引号需要一套文本状态机，
 * 而它在本仓**误报**（中文注释里的单引号会把它带跑偏）；「多行模板收尾必须在行首」也不行
 * （本仓有 19 处正当写法把收尾写在行中）。改用**解析器给的真区间**：模板从锚点起、到哪里闭合由
 * TypeScript 说了算——**闭合得太早就是那个 bug**，且报告里能直接指出「它在第几行闭合的」，
 * 那一行就是漏转义的那一行。
 *
 * 退出码：**1 = 发现提前闭合**；**2 = 闸门自身失效**（自检没红 / 锚没找到 / 区间短于下限）。
 * **如实记的边界**：新出现一个「嵌入代码的模板」而没登记进 `TARGETS`，本闸不管它
 * （那时 `npm run typecheck` 仍是兜底——抓得到，只是报的位置远）。
 */
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

/**
 * 受检目标：文件 + 那段模板的**起始锚** + 区间行数下限。
 * 下限的用法是**判「提前闭合」**：正常长度减去余量。改模板时若区间真的变短了，
 * 报出来的是「闸门失效」而不是「有违规」——那时按新长度改下限（**这是有意的摩擦**：
 * 悄悄变短正是这个 bug 的形状，不该被静默放过）。
 */
const TARGETS = [
  { file: 'packages/server/src/ui/html.ts', name: 'uiHtml 的返回值', anchor: 'return `<!doctype html>', minLines: 200 },
  { file: 'packages/server/src/ui/css.ts', name: 'UI_CSS', anchor: 'export const UI_CSS = `', minLines: 1700 },
  { file: 'packages/server/src/ui/js.ts', name: 'UI_JS', anchor: 'export const UI_JS = `(function () {', minLines: 5000 },
]

/**
 * 覆盖映射（判据用）：`node scripts/check-embedded-templates.ts <原路径>=<替换路径> [更多…]`。
 *
 * **为什么要有这个口**：判据要「真塞一个游离反引号、看闸红不红」，而它**不能改真源码**——
 * vitest 并行跑，同刻读同一份文件的判据会读到被改坏的内容（第一版就这么干的，当场在别的判据上
 * 造成一次假红）。改成在**临时副本**上做，两边都不脏。
 *
 * 入参形状从「一个文件名」改成「原路径=替换路径」：2026-09-21 拆文件后目标分布在三个文件里
 * （都叫 `ui.ts` 的那个世界结束了），一个入参不够指。**覆盖一个不在 TARGETS 里的路径要报错**——
 * 那会让闸去扫真源码、而判据以为自己改过了：一个静默恒绿的假判据。
 */
const 覆盖 = new Map<string, string>()
for (const arg of process.argv.slice(2)) {
  const at = arg.indexOf('=')
  if (at <= 0) {
    console.error(`✗ 覆盖参数要写成 <原路径>=<替换路径>：收到「${arg}」`)
    process.exit(2)
  }
  const 原路径 = arg.slice(0, at)
  if (!TARGETS.some((t) => t.file === 原路径)) {
    console.error(`✗ 覆盖的是没受检的路径「${原路径}」——受检的是：${TARGETS.map((t) => t.file).join(' / ')}`)
    process.exit(2)
  }
  覆盖.set(原路径, arg.slice(at + 1))
}
const 目标们 = TARGETS.map((t) => (覆盖.has(t.file) ? { ...t, file: 覆盖.get(t.file)! } : t))

export interface Probe {
  /** 从锚点起、解析器认定的那段模板闭合在第几行。 */
  endLine: number
  /** 该模板的起始行。 */
  startLine: number
  /** 区间行数。 */
  lines: number
  /** 闭合那一行的原文（**漏转义的那一行**就是它）。 */
  endText: string
  /** 锚点之后有没有找到一段模板字面量。 */
  found: boolean
}

/**
 * 从锚点起找解析器认定的模板字面量，返回它的区间与闭合行。
 * 纯函数（判据拿它对**真源码**与**已知坏的样本**跑同一份逻辑）。
 */
export function probeEmbedded(source: string, anchor: string): Probe {
  const at = source.indexOf(anchor)
  if (at < 0) return { endLine: -1, startLine: -1, lines: 0, endText: '', found: false }
  const 模板起 = at + anchor.indexOf('`')
  const sf = ts.createSourceFile('probe.ts', source, ts.ScriptTarget.Latest, true)
  let hit: { end: number } | null = null
  const visit = (node: ts.Node): void => {
    if (hit === null && (ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node))
      && node.getStart(sf) >= 模板起 - 1 && node.getStart(sf) <= 模板起 + 1) {
      hit = { end: node.getEnd() }
      return
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  if (hit === null) return { endLine: -1, startLine: -1, lines: 0, endText: '', found: false }
  const end = (hit as { end: number }).end
  const 前 = source.slice(0, end - 1)
  const endLine = 前.split('\n').length
  const startLine = source.slice(0, at).split('\n').length
  // 报**整行**（不是"反引号之前那半行"——那一半正是被截断的部分，看了也不知道原句是什么）
  const 行起 = 前.lastIndexOf('\n') + 1
  const 行止 = source.indexOf('\n', end - 1)
  const endText = source.slice(行起, 行止 < 0 ? source.length : 行止).trim()
  return { endLine, startLine, lines: endLine - startLine, endText, found: true }
}

// ── 闸门自检：**在报任何「✓」之前，先证明自己拦得住**（拿与现场同形的样本跑同一份逻辑）──
const 已知坏的样本 = [
  'function f() {',
  '  return `(function () {',
  '    var a = 1',
  '    // 说明：`isConnected` 那个判断是承重的',
  '    var b = 2',
  '  `',
  '}',
].join('\n')
{
  const 自检 = probeEmbedded(已知坏的样本, 'return `(function () {')
  const 应当闭合在 = 4 // 第 4 行那个没转义的反引号
  if (!自检.found || 自检.endLine !== 应当闭合在) {
    console.error(
      '✗ 闸门自检失败：已知含游离反引号的样本没有被判成「提前闭合」'
      + `（found=${自检.found} endLine=${自检.endLine}，应当 ${应当闭合在}）。\n`
      + '  本闸已失效，此时的「✓」没有意义——先修 check-embedded-templates 再看扫描结果。',
    )
    process.exit(2)
  }
}

let failures = 0
for (const t of 目标们) {
  const source = await readFile(t.file, 'utf8')
  const p = probeEmbedded(source, t.anchor)
  if (!p.found) {
    console.error(`✗ 闸门失效：在 ${t.file} 里找不到「${t.name}」那段模板（锚：${t.anchor}）。`)
    console.error('  锚点漂了 ⇒ 这段模板**没有受检**，此时的「干净」是空集上的真命题。')
    process.exit(2)
  }
  if (p.lines < t.minLines) {
    failures += 1
    console.error(
      `✗ ${t.file} 的「${t.name}」在第 ${p.endLine} 行就闭合了（只 ${p.lines} 行，下限 ${t.minLines}）——`
      + '**提前闭合 = 那一行有没转义的反引号**：\n',
    )
    console.error(`  ${t.file}:${p.endLine}  ${p.endText}`)
    console.error('\n  改法：写成 \\`（本仓模板体里引用代码名的既有写法）。若确实是模板自己变短了（删了几百行），按新长度改 TARGETS 的下限。')
  }
}

if (failures > 0) process.exit(1)
console.log(`✓ 已扫 ${目标们.length} 段嵌入模板（${目标们.map((t) => t.name).join(' / ')}），都是正常闭合`)
