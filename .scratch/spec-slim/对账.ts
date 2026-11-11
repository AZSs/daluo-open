import { readFileSync } from 'node:fs'

/**
 * spec 瘦身的判据（「搬位置不是删内容」）。每一组两条独立判据：
 *
 * ① **条目逐条保留** —— 被搬走的那一节里有 N 条（TUI 的刀 / Web UI 的决策），`<文件>` 里
 *    必须**逐条**还能找到。只做逐行对账是不够的：被改写成表格行的那些标题行要豁免，
 *    而豁免一开，表里少写一条就发现不了。
 * ② **逐行多重集对账** —— 原文每一行要么原样留在主文件、要么原样出现在 history。
 *
 * **不同源**：① 的读数从**原文**抽（`^8\. ✅` / `^### 决策 68：…`），与生成表格的那段代码
 * 不是同一个函数 —— 否则「生成错了判据也跟着错」。
 */
const 读 = (p: string) => readFileSync(p, 'utf8').split('\n')

interface 组 { 名: string; 原: string; 新: string; 史: string; 判条目: (前: readonly string[], 新: readonly string[]) => void }
const 违规: string[] = []

/** ② 逐行多重集（`豁免` 是被改写成表格行的那批标题，由各组的 `抽标题` 给出） */
function 逐行(名: string, 前: readonly string[], 新: readonly string[], 史: readonly string[], 豁免: ReadonlySet<string>): void {
  const 计 = (a: readonly string[]): Map<string, number> => {
    const m = new Map<string, number>()
    for (const l of a) m.set(l, (m.get(l) ?? 0) + 1)
    return m
  }
  const 前计 = 计(前), 后计 = 计([...新, ...史])
  let 丢 = 0
  for (const [行, n] of 前计) {
    if (行.trim() === '' || 豁免.has(行)) continue
    const 有 = 后计.get(行) ?? 0
    if (有 < n) { 违规.push(`${名}：少了 ${n - 有} 份：${行.slice(0, 80)}`); 丢 += n - 有 }
  }
  if (丢 === 0) console.log(`★ ${名} 逐行全等：原 ${前.length} 行（非空 ${[...前计].filter(([l]) => l.trim()).length} 种）一行没丢`)
}

/** 取 `## <前缀>` 到下一个 `## ` 之间的行 */
function 节(前: readonly string[], 前缀: string): readonly string[] {
  const s = 前.findIndex((l) => l.startsWith(前缀))
  if (s === -1) { 违规.push(`找不到小节 ${前缀}`); return [] }
  const e = 前.findIndex((l, i) => i > s && l.startsWith('## '))
  return 前.slice(s, e === -1 ? 前.length : e)
}

// ── 组 1：TUI 逐刀 ───────────────────────────────────────────────
{
  const 前 = 读('/tmp/tui-before.md'), 新 = 读('spec/tui.md'), 史 = 读('spec/tui-history.md')
  const 刀 = /^(\d+)\. (✅|🚧|⬜)\s*.*$/u
  // 受检面 = **被搬走的那一节**（`## 分刀（每刀独立可验、可提交）` 里的刀1–刀7 是另一节、原封没动）
  const 原刀 = 节(前, '## 分刀（续').flatMap((l) => { const m = 刀.exec(l); return m === null ? [] : [m] })
  const 表 = new Set(新.filter((l) => l.startsWith('| ')).map((l) => l.split('|').slice(1, 3).map((x) => x.trim()).join(' ')))
  let 缺 = 0
  for (const m of 原刀) if (!表.has(`${m[1]} ${m[2]}`)) { 违规.push(`tui：表里少了刀${m[1]}（状态 ${m[2]}）`); 缺 += 1 }
  if (缺 === 0) console.log(`★ tui 刀号与状态逐条保留：${原刀.length}/${原刀.length}（表 ${表.size} 行）`)
  // **零豁免**：连被改写成表格行的那些编号行，原文也一字不差地留在 history 里
  逐行('tui', 前, 新, 史, new Set())
  if (!新.some((l) => l.includes('tui-history.md'))) 违规.push('tui：没留指针（刀号从此无处可查）')
  console.log(`  字节 ${Buffer.byteLength(前.join('\n'))} → tui.md ${Buffer.byteLength(新.join('\n'))} + history ${Buffer.byteLength(史.join('\n'))}`)
}

// ── 组 2：Web UI 的 49 条决策 + 4 个演进节 ────────────────────────
{
  const 前 = 读('/tmp/webui-before.md'), 新 = 读('spec/web-ui.md'), 史 = 读('spec/web-ui-history.md')
  const 条 = 节(前, '## Testing Decisions').filter((l) => l.startsWith('### '))
  /**
   * 条目指纹 = **只留内容字符**（汉字 / 字母 / 数字）的头 10 个字，**先剥掉括号**。
   *
   * 去记号是必须的：原文标题里有 `**可拖宽**` 这种加粗，索引表里没有 —— 直接拿原文比会 18 条假红。
   * 剥括号也是必须的：`### 未对齐清单（2026-09-17 全量登记，按三态）` 若不剥，指纹会吃进日期，
   * 变成「未对齐清单20260」，与表里「日期一列、一句话一列」的顺序对不上（第二版就错在这）。
   */
  const 指纹 = (h: string): string =>
    h.replace(/^### /u, '').replace(/（[^）]*）/gu, '').replace(/[^\p{Script=Han}\p{L}\p{N}]/gu, '').slice(0, 10)
  const 表内容 = 新.filter((l) => l.startsWith('| ')).map((l) => l.replace(/[^\p{Script=Han}\p{L}\p{N}]/gu, ''))
  let 缺 = 0
  for (const h of 条) {
    const f = 指纹(h)
    if (!表内容.some((l) => l.includes(f))) { 违规.push(`web-ui：索引表里找不到「${f}」（原条目：${h.slice(0, 40)}）`); 缺 += 1 }
  }
  if (缺 === 0) console.log(`★ web-ui 决策条目逐条保留：${条.length}/${条.length}（索引表 ${新.filter((l) => /^\| (2026-\d{2}-\d{2}|—) \|/u.test(l)).length} 行）`)
  // **零豁免**：49 个 `### 决策 N` 标题行在 history 里原样保留，索引表只是多出来的入口
  逐行('web-ui', 前, 新, 史, new Set())
  if (!新.some((l) => l.includes('web-ui-history.md'))) 违规.push('web-ui：没留指针（49 条决策的来由无处可查）')
  console.log(`  字节 ${Buffer.byteLength(前.join('\n'))} → web-ui.md ${Buffer.byteLength(新.join('\n'))} + history ${Buffer.byteLength(史.join('\n'))}`)
}

if (违规.length > 0) { for (const v of 违规) console.log(`✗ ${v}`); console.log(`✗ 共 ${违规.length} 处`); process.exit(1) }
console.log('★ 全部通过')
