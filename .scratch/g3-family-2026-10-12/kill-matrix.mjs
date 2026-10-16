/**
 * 变异矩阵（G3 家族收口片 | `G3-13` 第四条「并发不丢」）。
 *
 * 对四个实现文件打**锚点唯一**的结构性变异，看判据是否**真红**
 * （真红 = `exit≠0` **且** 输出里出现 `AssertionError` —— 超时、语法错、import 失败都不算）。
 *
 * 跑法：`node .scratch/g3-family-2026-10-12/kill-matrix.mjs`
 * 产出：`.scratch/g3-family-2026-10-12/kill-matrix.txt`
 */
import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'

const 仓 = '/Users/zhangzhi/Documents/myproject/daluo'
process.chdir(仓)

const 日志 = '.scratch/g3-family-2026-10-12/kill-matrix.txt'
writeFileSync(日志, '')
function 记(s = '') {
  console.log(s)
  appendFileSync(日志, `${s}\n`)
}

const KL = 'packages/core/test/workspace/keyed-serial.test.ts'
const SN = 'packages/core/test/workspace/snapshot.test.ts'
const MC = 'packages/core/test/workspace/mutation-checkpoint.test.ts'
const IPT = 'packages/core/test/session/in-process-state.test.ts'

const KS = 'packages/core/src/workspace/keyed-serial.ts'
const SS = 'packages/core/src/workspace/snapshot.ts'
const MS = 'packages/core/src/workspace/mutation-checkpoint.ts'
const IPS = 'packages/core/src/session/in-process-state.ts'

function 跑测试(文件s) {
  try {
    const out = execFileSync('npx', ['vitest', 'run', ...文件s], { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 })
    return { code: 0, out }
  } catch (e) {
    return { code: typeof e.status === 'number' ? e.status : 1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` }
  }
}

const muts = [
  {
    id: 'M1', 文件: KS, 判据: [KL], desc: '去掉排队（任务直通）', 期望: '同 key 最大并发度不为 1',
    from: 'const 本次 = 前一个.then(任务, 任务)', to: 'const 本次 = 任务()',
  },
  {
    id: 'M2', 文件: KS, 判据: [KL], desc: '所有 key 归一到同一条链', 期望: '不同 key 互不阻塞（乙被甲挡住）',
    from: 'export function byKey<T>(key: string, 任务: () => Promise<T>): Promise<T> {',
    to: "export function byKey<T>(原键: string, 任务: () => Promise<T>): Promise<T> {\n  const key = '一律'",
  },
  {
    id: 'M3', 文件: KS, 判据: [KL], desc: '去掉队列回收', 期望: '跑空即回收（pendingKeys 不归 0）',
    from: '  void 本次.then(回收, 回收)', to: '  void 本次.then(() => undefined, () => undefined)',
  },
  {
    id: 'M4', 文件: SS, 判据: [SN], desc: 'createCheckpoint 不进锁', 期望: '8 并发打点全成功',
    from: '  return byKey(shadowGitDirOf(input.cwd), () => createCheckpointLocked(input))',
    to: '  return createCheckpointLocked(input)',
  },
  {
    id: 'M5', 文件: SS, 判据: [SN], desc: 'restoreCheckpoint 不进锁', 期望: '占着键时回退不许动手（确定性判据）',
    from: '  return byKey(shadowGitDirOf(input.cwd), () => restoreCheckpointLocked(input))',
    to: '  return restoreCheckpointLocked(input)',
  },
  {
    id: 'M6', 文件: MS, 判据: [MC], desc: '去掉失败出声', 期望: '失败 ⇒ 恰一条出声',
    from: "    if (!结果.ok) sideChannelWarn('自动打点（文件态快照）', 结果.reason ?? '未知原因', input.warn)\n",
    to: '',
  },
  {
    id: 'M7', 文件: MS, 判据: [MC], desc: '成功也出声（无条件）', 期望: '成功 ⇒ 不吵（正控）',
    from: '    if (!结果.ok) sideChannelWarn(', to: '    if (true) sideChannelWarn(',
  },
  {
    id: 'M8', 文件: IPS, 判据: [IPT], desc: '从注册表里撤掉「链」（守卫登记不是摆设）',
    期望: '正向穷尽 ⇒ 未登记集非空（keyed-serial.ts : 链）',
    from: "  {\n    file: 'packages/core/src/workspace/keyed-serial.ts',\n    symbol: '链',\n    kind: 'registry',\n    why: '按键串行的排队链（每个 key 上「最后一个任务的尾巴」，跑空即回收）：纯进程内调度状态，进程死即灭、重启后自然重建、不承载任何会话真相——它只决定「谁先谁后」，快照本身落在影子仓库。',\n  },\n",
    to: '',
  },
]

记('【0 号】基线自检（四个判据文件，约 1 分钟）…')
const 基线 = 跑测试([KL, SN, MC, IPT])
if (基线.code !== 0) {
  记('✗ 基线不绿 —— 每栏的「红」都分不清是判据抓住人还是基线本就坏，先修基线。')
  记(基线.out.slice(-3000))
  process.exit(2)
}
记(`✓ 基线绿：${(基线.out.match(/Tests\s+\d+ passed[^\n]*/) ?? [''])[0]}`)

const 原文 = new Map()
for (const f of [KS, SS, MS, IPS]) 原文.set(f, readFileSync(f, 'utf8'))

let 全红 = true
let 存活 = 0
for (const m of muts) {
  const 原始 = 原文.get(m.文件)
  const 命中 = 原始.split(m.from).length - 1
  if (命中 !== 1) {
    记(`\n✗ ${m.id} 锚点命中 ${命中} 次（必须恰好 1）—— **脚本自身失败**，与「判据不灵」不同。`)
    全红 = false
    continue
  }
  记(`\n▶ ${m.id} 开跑：${m.desc}`)
  writeFileSync(m.文件, 原始.replace(m.from, m.to))
  const r = 跑测试(m.判据)
  const 断言 = /AssertionError/.test(r.out)
  const 真红 = r.code !== 0 && 断言
  const 红 = [...r.out.matchAll(/^\s*×\s*(.+?)(?:\s+\d+ms)?$/gm)].map((x) => x[1].trim())
  记(`${m.id}  ${m.desc}\n  期望抓住：${m.期望}\n  → ${真红 ? '真红 ✓' : '假红/存活 ✗'}（exit=${r.code}，AssertionError=${断言}）`)
  记(`  变红的判据 ${红.length} 条：`)
  for (const t of 红.slice(0, 10)) 记(`    · ${t}`)
  if (!真红) {
    全红 = false
    存活 += 1
  }
  writeFileSync(m.文件, 原始)
}

记('\n【收口】复原后复跑（约 1 分钟）…')
const 复跑 = 跑测试([KL, SN, MC, IPT])
const 盘上 = [KS, SS, MS, IPS].every((f) => readFileSync(f, 'utf8') === 原文.get(f))
记(`复原后复跑：exit=${复跑.code}（应 0），四个文件与变异前逐字一致=${盘上}`)
if (复跑.code !== 0 || !盘上) 全红 = false

记(全红 ? `\n✓ 全部 ${muts.length} 个变异真红（无存活）` : `\n✗ 有 ${存活} 个变异未真红 / 脚本自身失败`)
process.exit(全红 ? 0 : 1)
