// 变异验证（在本片上一次性用）：逐条把实现打坏，看**判据**是否真的抓住（真红 = 退出码≠0 且输出含 AssertionError）。
// 带 0 号基线自检：先证明未变异时判据是绿的 —— 否则每栏的「红」分不清是判据抓住人还是基线本就坏。
//
// 本片特殊性：被测实现是**闸的闸**，它跑起来会再起 12 个真子进程 ⇒ 单次跑测试约 1~2 分钟。
// 所以变异**只能一个一个串行**跑（并发跑会把机器压成假红），总时长预期 20~35 分钟。放后台跑。
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'

const 仓 = '/Users/zhangzhi/Documents/myproject/daluo'
process.chdir(仓)

const 目标 = 'scripts/check-gates.ts'
const 测试 = 'packages/core/test/scripts/gate-red-proof.test.ts'
const 备份 = `${目标}.mutation-backup`
// 进度实时落盘（node 往管道写是块缓冲的，`| tee` 看不到中途进度）。
const 日志 = '.scratch/g10-13-2026-10-12/kill-matrix.txt'
writeFileSync(日志, '')
function 记(s = '') {
  console.log(s)
  appendFileSync(日志, `${s}\n`)
}

const 原始 = readFileSync(目标, 'utf8')

function 跑测试() {
  try {
    const stdout = execFileSync('npx', ['vitest', 'run', 测试], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 })
    return { code: 0, out: stdout }
  } catch (e) {
    return { code: e.status ?? -1, out: `${e.stdout ?? ''}\n${e.stderr ?? ''}` }
  }
}

function 红的判据(out) {
  return [...out.matchAll(/^\s*×\s*(.+?)(?:\s+\d+ms)?$/gm)].map((m) => m[1].trim())
}

const muts = [
  {
    id: 'M1',
    desc: 'G1 文件向：多出来的 check-*.ts 不判「未登记」（`现状.文件集` 扫空）',
    期望: '★ G1 三向穷尽：多了一个没登记的闸',
    from: '  for (const 文件 of 现状.文件集) {',
    to: '  for (const 文件 of [] as string[]) {',
  },
  {
    id: 'M2',
    desc: 'G1 登记向：登记了却没文件的，不判',
    期望: '★ G1 三向穷尽：链里挂着一条不存在的闸',
    from: '  for (const 记 of 注册表) {\n    if (!文件集.has(记.脚本)) {',
    to: '  for (const 记 of [] as 闸记载[]) {\n    if (!文件集.has(记.脚本)) {',
  },
  {
    id: 'M3',
    desc: 'G1 命令向：登记了但 check 链里没有它 ⇒ 静默 continue（不报）',
    期望: '★ G1 三向穷尽：登记了却不在 check 链里',
    from: "    if (命令 === undefined) {\n      违规.push({\n        kind: 'gate-not-in-chain',\n        detail: `${记.脚本} 不在 check 链里（package.json 里没有 ${记.npm脚本}）—— 这个闸根本没在跑，它的 ✓ 是幻觉`,\n      })\n      continue\n    }",
    to: '    if (命令 === undefined) {\n      continue\n    }',
  },
  {
    id: 'M4',
    desc: 'G1 指向向：链里那条命令指向别的闸，不判',
    期望: '★ G1 三向穷尽：链里的命令指向别的闸',
    from: '    if (m === null || m[1] !== 记.脚本) {',
    to: '    if (false) {',
  },
  {
    id: 'M5',
    desc: 'G1 链上野闸：链里挂着指向未登记闸的命令，不判',
    期望: '★ G1 三向穷尽：链里挂着一条指向未登记闸的命令',
    from: '    if (目标 !== 元闸 && !登记集.has(目标)) {',
    to: '    if (false) {',
  },
  {
    id: 'M6',
    desc: 'G3 违规码为 0 不判',
    期望: '★ G3 退出码分档：违规码为 0',
    from: '    if (记.违规退出码 === 0) {',
    to: '    if (false) {',
  },
  {
    id: 'M7',
    desc: 'G3 失效码为 0 不判',
    期望: '★ G3 退出码分档：失效码为 0',
    from: '    if (记.失效退出码 === 0) {',
    to: '    if (false) {',
  },
  {
    id: 'M8',
    desc: 'G3 违规码 == 失效码 不判（「抓住人」与「闸自己坏了」分不开也放行）',
    期望: '★ G3 退出码分档：违规码与失效码相同',
    from: '    if (记.违规退出码 === 记.失效退出码) {',
    to: '    if (false) {',
  },
  {
    id: 'M9',
    desc: 'G4 注册表下限归零（塌陷不再算闸门失效）',
    期望: '★ G4 注册表塌陷',
    from: 'const MIN_注册表 = 6',
    to: 'const MIN_注册表 = 0',
  },
  {
    id: 'M10',
    desc: 'G2 真跑：退出码比较恒过（跑完不问结果）',
    期望: '★ G2 真跑：声明的违规码与实际不符 + ★ G2 主证',
    from: '    if (结果.码 !== 期望) {',
    to: '    if (false) {',
  },
  {
    id: 'M11',
    desc: 'G2 正控：合法侧期望码写错（合法夹具被期望成 1）',
    期望: '★ G2 正控：同一份填充不注入违规',
    from: '    const 期望 = 注入违规 ? 记.违规退出码 : 0',
    to: '    const 期望 = 注入违规 ? 记.违规退出码 : 1',
  },
  {
    id: 'M12',
    desc: '内建自检：注入「永远放行」的**结构**缝，不判',
    期望: '★ 内建自检：注入一个「永远放行」的判定',
    from: "  if (判.结构({ ...干净, 文件集: [...干净.文件集, 'scripts/check-野闸.ts'] }).length === 0) {",
    to: '  if (false) {',
  },
  {
    id: 'M13',
    desc: '元闸不再排除自己（`check-gates.ts` 也进被核文件集 ⇒ 真树下必红）',
    期望: '真树下绿 + 自报读数',
    from: '      if (相对 !== 元闸) 文件集.push(相对)',
    to: '      if (true) 文件集.push(相对)',
  },
  {
    id: 'M14',
    desc: '结构违规仍 exit 1 ⇒ 改成 exit 0（「有闸没红过」与「通过」分不开）',
    期望: '★ 端到端：合成仓里多一个未登记的闸 ⇒ exit 1',
    from: "    console.error('\\n加新闸要走三步：scripts/ 加文件 · check 链加一条 check:<x> · 注册表登记一条（含能真红的夹具）。')\n    process.exit(1)",
    to: "    console.error('\\n加新闸要走三步：scripts/ 加文件 · check 链加一条 check:<x> · 注册表登记一条（含能真红的夹具）。')\n    process.exit(0)",
  },
  {
    id: 'M15',
    desc: '去重失效（同一处问题从两个方向各报一次）',
    期望: '★ G1 去重：同一处问题被注册表重复登记',
    from: '  return 去重(违规)',
    to: '  return 违规',
  },
]

// 0 号：基线自检
记('【0 号】基线自检跑测试（约 2 分钟）…')
const 基线 = 跑测试()
if (基线.code !== 0) {
  记('✗ 基线不绿 —— 每栏的「红」都分不清是判据抓住人还是基线本就坏，先修基线。')
  记(基线.out.slice(-3000))
  process.exit(2)
}
记(`✓ 基线绿：${(基线.out.match(/Tests\s+\d+ passed[^\n]*/) ?? [''])[0]}`)

let 全红 = true
let 存活 = 0
for (const m of muts) {
  const 命中 = 原始.split(m.from).length - 1
  if (命中 !== 1) {
    记(`\n✗ ${m.id} 锚点命中 ${命中} 次（必须恰好 1）—— **脚本自身失败**，与「判据不灵」不同。`)
    全红 = false
    continue
  }
  记(`\n▶ ${m.id} 开跑：${m.desc}`)
  writeFileSync(目标, 原始.replace(m.from, m.to))
  const r = 跑测试()
  const 断言 = /AssertionError/.test(r.out)
  const 真红 = r.code !== 0 && 断言
  const 红 = 红的判据(r.out)
  记(`${m.id}  ${m.desc}\n  期望抓住：${m.期望}\n  → ${真红 ? '真红 ✓' : '假红/存活 ✗'}（exit=${r.code}，AssertionError=${断言}）`)
  记(`  变红的判据 ${红.length} 条：`)
  for (const t of 红.slice(0, 10)) 记(`    · ${t}`)
  if (!真红) {
    全红 = false
    存活 += 1
  }
  writeFileSync(目标, 原始)
}

// 复原核验 + 残留检查
记('\n【收口】复原后复跑（约 2 分钟）…')
const 复跑 = 跑测试()
const 盘上 = readFileSync(目标, 'utf8') === 原始
记(`复原后复跑：exit=${复跑.code}（应 0），盘上与变异前逐字一致=${盘上}`)
if (复跑.code !== 0 || !盘上) 全红 = false
if (existsSync(备份)) {
  记('!! 残留 .mutation-backup')
  全红 = false
}
记(全红 ? `\n✓ 全部 ${muts.length} 个变异真红（无存活）` : `\n✗ 有 ${存活} 个变异未真红 / 脚本自身失败`)
process.exit(全红 ? 0 : 1)
