// 变异验证（在本片上一次性用）：逐条把实现打坏，看**判据**是否真的抓住（真红 = 退出码≠0 且输出含 AssertionError）。
// 带 0 号基线自检：先证明未变异时判据是绿的 —— 否则每栏的「红」分不清是判据抓住人还是基线本就坏。
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'

const 仓 = '/Users/zhangzhi/Documents/myproject/daluo'
process.chdir(仓)

const 目标 = 'scripts/check-architecture.ts'
const 测试 = 'packages/core/test/scripts/architecture.test.ts'
const 备份 = `${目标}.mutation-backup`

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
    desc: 'P1 层序越界整个拿掉（`起 <= 止` 永假）',
    from: '    if (起 !== undefined && 止 !== undefined && 起 <= 止) {',
    to: '    if (false) {',
  },
  {
    id: 'M2',
    desc: 'P0 未声明层不判（两处 `=== undefined` 都拿掉）',
    from: '    if (起 === undefined) {\n      v.push({ kind: \'undeclared-package\', detail: `来源包 ${e.from} 不在 layerOrder 里（${e.file} 的 ${e.spec}）` })\n    }\n    if (止 === undefined) {',
    to: '    if (false) {\n      v.push({ kind: \'undeclared-package\', detail: `来源包 ${e.from} 不在 layerOrder 里（${e.file} 的 ${e.spec}）` })\n    }\n    if (false) {',
  },
  {
    id: 'M3',
    desc: 'P2 环检测永远返空',
    from: "  for (const n of [...节点].sort()) if (色.get(n) === undefined) 走(n)\n  return v",
    to: "  for (const n of [...节点].sort()) if (色.get(n) === undefined) 走(n)\n  return []",
  },
  {
    id: 'M4',
    desc: 'P3 深导入不判',
    from: '    if (键 !== undefined && !键.includes(e.subpath)) {',
    to: '    if (false) {',
  },
  {
    id: 'M5',
    desc: 'P4 禁用依赖不判（forbiddenDeps 扫空）',
    from: '    for (const 禁 of policy.forbiddenDeps) {',
    to: '    for (const 禁 of [] as string[]) {',
  },
  {
    id: 'M6',
    desc: 'P5 棘轮形同虚设（`有痕` 恒真 ⇒ 松动永远放行）',
    from: '  const 有痕 = (kind: PolicyNoteKind, target: string): boolean =>\n    policy.notes.some((n) => n.kind === kind && n.target === target)',
    to: '  const 有痕 = (_kind: PolicyNoteKind, _target: string): boolean => true',
  },
  {
    id: 'M7',
    desc: '内建自检不检查违规样本（`length === 0` 恒假）',
    from: '  if (违规样本.length === 0) {',
    to: '  if (false) {',
  },
  {
    id: 'M8',
    desc: '抽说明符改回**不剥注释**的裸正则（注释里的 `@daluo/*` 会被当成依赖）',
    from: '  return extractFile(路径, 内容).imports.map((i) => i.spec)',
    to: '  return [...内容.matchAll(/@daluo\\/[a-z0-9-]+(?:\\/[a-z0-9-]+)?/g)].map((m) => m[0])',
  },
  {
    id: 'M9',
    desc: '三条扫描面下限全归零（塌陷不再判闸门失效）',
    from: 'const MIN_PACKAGES = 6\nconst MIN_PACKAGE_EDGES = 5\nconst MIN_SOURCE_FILES = 200',
    to: 'const MIN_PACKAGES = 0\nconst MIN_PACKAGE_EDGES = 0\nconst MIN_SOURCE_FILES = 0',
  },
  {
    id: 'M10',
    desc: '合取判定丢掉环（`判定全部` 只留逐边判定）',
    from: '  return [...判定边(edges, policy, 表), ...判定环(edges, policy)]',
    to: '  return 判定边(edges, policy, 表)',
  },
  {
    id: 'M11',
    desc: '层号恒返回 0（所有包同层 ⇒ 层序永远不越界）',
    from: '  const i = policy.layerOrder.indexOf(包名)\n  return i === -1 ? undefined : i',
    to: '  return policy.layerOrder.indexOf(包名) >= 0 ? 0 : undefined',
  },
  {
    id: 'M12',
    desc: '闸发现违规也不改退出码（真子进程那几条判据必须抓住）',
    from: '    process.exit(1)',
    to: '    process.exit(0)',
  },
]

// 0 号：基线自检
const 基线 = 跑测试()
if (基线.code !== 0) {
  console.log('✗ 基线不绿 —— 每栏的「红」都分不清是判据抓住人还是基线本就坏，先修基线。')
  console.log(基线.out.slice(-3000))
  process.exit(2)
}
console.log(`✓ 基线绿：${(基线.out.match(/Tests\s+\d+ passed[^\n]*/) ?? [''])[0]}`)

let 全红 = true
for (const m of muts) {
  const 命中 = 原始.split(m.from).length - 1
  if (命中 !== 1) {
    console.log(`\n✗ ${m.id} 锚点命中 ${命中} 次（必须恰好 1）—— **脚本自身失败**，与「判据不灵」不同。`)
    全红 = false
    continue
  }
  writeFileSync(目标, 原始.replace(m.from, m.to))
  const r = 跑测试()
  const 断言 = /AssertionError/.test(r.out)
  const 真红 = r.code !== 0 && 断言
  const 红 = 红的判据(r.out)
  console.log(`\n${m.id}  ${m.desc}\n  → ${真红 ? '真红 ✓' : '假红 ✗'}（exit=${r.code}，AssertionError=${断言}）`)
  console.log(`  变红的判据 ${红.length} 条：`)
  for (const t of 红.slice(0, 8)) console.log(`    · ${t}`)
  if (!真红) 全红 = false
  writeFileSync(目标, 原始)
}

// 复原核验 + 残留检查
const 复跑 = 跑测试()
const 盘上 = readFileSync(目标, 'utf8') === 原始
console.log(`\n复原后复跑：exit=${复跑.code}（应 0），盘上与变异前逐字一致=${盘上}`)
if (复跑.code !== 0 || !盘上) 全红 = false
if (existsSync(备份)) {
  console.log('!! 残留 .mutation-backup')
  全红 = false
}
console.log(全红 ? '\n✓ 全部变异真红（无存活）' : '\n✗ 有变异未真红 / 脚本自身失败')
process.exit(全红 ? 0 : 1)
