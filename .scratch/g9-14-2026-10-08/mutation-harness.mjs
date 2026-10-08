/**
 * `G9-14` 可嵌入的最小面（工厂 + 内存 session + 订阅）—— 变异验证。
 * 模板见 skill `daluo-landing-slice/scripts/mutation-harness.mjs`；跑法（**必须在仓库根**）：
 *   node .scratch/g9-14-2026-10-08/mutation-harness.mjs
 * 读数落 `<仓外>/2026-10-08-g9-14-mutation.log`。
 *
 * 变异打在**真路径**上（前缀判定 / 内存分流 / 落盘守卫 / 登记表 / 写者锁 / 工厂缺省 / 扇出隔离 / 退订），
 * 每条带**自己的目标测试文件**：`log-ref.test.ts`（判据形状）与 `memory-log.test.ts`（存储语义）
 * 落 core/session，`agent-session.test.ts` 落 core/agent（组合行为）。
 *
 * ⚠️ 三条变异（M3/M6/M7）会真的在**仓根**留下 `memory:*` 垃圾（那正是它们要证明的缺陷形态）——
 * 脚本跑完会删掉**本次新增**的那些（跑前快照比对，绝不误删既有文件），并打印删了什么。
 */
import { copyFileSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'

const repo = process.cwd()

const L = 'packages/core/src/session/log-ref.ts'
const E = 'packages/core/src/session/event-log.ts'
const W = 'packages/core/src/session/writer-lock.ts'
const S = 'packages/core/src/session/agent-session.ts'
const T_REF = 'packages/core/test/session/log-ref.test.ts'
const T_MEM = 'packages/core/test/session/memory-log.test.ts'
const T_SES = 'packages/core/test/agent/agent-session.test.ts'

/** 每条：{ name, file, from（唯一锚点）, to, tests, note }。 */
const muts = [
  {
    name: 'M1 `log-ref` 丢掉「前缀之后还得有 id」（`memory:` 被当成合法标签）',
    file: L,
    from: '  return file.startsWith(MEMORY_LOG_PREFIX) && file.length > MEMORY_LOG_PREFIX.length',
    to: '  return file.startsWith(MEMORY_LOG_PREFIX)',
    tests: [T_REF],
    note: '★ 反向判据：空 id 的 `memory:` 被认成会话',
  },
  {
    name: 'M2 `log-ref` 用 `includes` 代替「整串前缀」（中缀也算标签）',
    file: L,
    from: '  return file.startsWith(MEMORY_LOG_PREFIX) && file.length > MEMORY_LOG_PREFIX.length',
    to: '  return file.includes(MEMORY_LOG_PREFIX)',
    tests: [T_REF],
    note: '★ 反向判据：`/tmp/memory:s1.jsonl` 这种普通路径被认成标签（真会话会静默不落盘）',
  },
  {
    name: 'M3 `restore` 不再认标签（登记表失效：拿不到同一份会话）',
    file: E,
    from: '    if (isMemoryLogRef(file)) return EventLog.inMemoryLogs.get(file) ?? EventLog.createInMemory(file, opts)',
    to: '    if (false && isMemoryLogRef(file)) return EventLog.inMemoryLogs.get(file) ?? EventLog.createInMemory(file, opts)',
    tests: [T_MEM],
    note: '★ 标签登记：`restore(标签)` 不再返回认领过的那一份（同一份会话 = 同一条 seq 流）',
  },
  {
    name: 'M4 `createInMemory` 顺手登记（把「新造一份」与「同一标签同一份」混成一个）',
    file: E,
    from: '    return new EventLog(label, [], emptySession(), 0, undefined, opts.onAppend)',
    to: '    const log = new EventLog(label, [], emptySession(), 0, undefined, opts.onAppend)\n'
      + '    EventLog.inMemoryLogs.set(label, log)\n'
      + '    return log',
    tests: [T_MEM],
    note: '★ 标签登记：`createInMemory` 不再「各造各的」（跨测试/跨调用串流）',
  },
  {
    name: 'M5 `adoptInMemoryLog` 变成 no-op（认领不生效）',
    file: E,
    from: '  static adoptInMemoryLog(label: string, log: EventLog): void {\n    EventLog.inMemoryLogs.set(label, log)\n  }',
    to: '  static adoptInMemoryLog(_label: string, _log: EventLog): void {\n    /* 变异：认领不生效 */\n  }',
    tests: [T_MEM, T_SES],
    note: '★ 标签登记 + 会话级：认领之后 `restore` 仍拿不到同一实例（跨 run 断流）',
  },
  {
    name: 'M6 `append` 丢掉内存守卫（内存档也真的落盘）',
    file: E,
    from: '    if (!isMemoryLogRef(this.file)) this.identity = await appendEvent(this.file, event, this.identity)',
    to: '    this.identity = await appendEvent(this.file, event, this.identity)',
    tests: [T_MEM],
    note: '★ 不落盘：仓根真的出现名为 `memory:s1` 的文件（假内存现形）',
  },
  {
    name: 'M7 写者锁对内存标签不再 no-op（在仓根落 `memory:s1.writer`）',
    file: W,
    from: '  if (isMemoryLogRef(logFile)) return () => undefined',
    to: '  if (false && isMemoryLogRef(logFile)) return () => undefined',
    tests: [T_MEM],
    note: '★ 写者锁：内存会话落锁（盘上多一个没人持的锁文件）',
  },
  {
    name: 'M8 工厂缺省 logFile 用**路径**而不是内存标签（假内存：真的写盘）',
    file: S,
    from: '  const logFile = opts.logFile ?? memoryLogRef(sessionId)',
    to: '  const logFile = opts.logFile ?? `${sessionId}.jsonl`',
    tests: [T_SES],
    note: '★ 省略 logFile ⇒ 内存会话（`logFile` 是路径、盘上真有文件）',
  },
  {
    name: 'M9 工厂不再认领日志（每次 run 各自造一份：seq 重号）',
    file: S,
    from: '    EventLog.adoptInMemoryLog(logFile, memoryLog)',
    to: '    void memoryLog',
    tests: [T_SES],
    note: '★ 订一次跨多次 run（第二次 run 从 seq 1 重来）',
  },
  {
    name: 'M10 扇出遇到抛错的订阅者就停（把「隔离」误实现成「熔断」）',
    file: S,
    from: '      try {\n        listener(event)\n      } catch {\n        /* 订阅者自己的错，不外溢到 run */\n      }',
    to: '      try {\n        listener(event)\n      } catch {\n        break\n      }',
    tests: [T_SES],
    note: '★ 订阅者抛错不影响 run：后面那个正常订阅者一条都收不到',
  },
  {
    name: 'M11 `subscribe` 返回的退订函数是空的（退订不生效）',
    file: S,
    from: '      listeners.add(listener)\n      return () => {\n        listeners.delete(listener)\n      }',
    to: '      listeners.add(listener)\n      return () => undefined',
    tests: [T_SES],
    note: '★ 退订后不再收到（退订了照收）',
  },
]

const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex')

/** 仓根「可疑垃圾」快照（变异真跑时会造出来；只删本次新增的）。 */
const 可疑 = /^(memory:|s1\.jsonl)/
const 跑前垃圾 = new Set(readdirSync(repo).filter((n) => 可疑.test(n)))

/** 跑 vitest，**同时收 stdout 与 stderr**（断言错走 stderr；只收 stdout 会让「断言失败」永远空）。 */
function 跑(tests) {
  const args = process.argv.slice(2)
  const cmd = args.length > 0 ? `npx vitest run ${args.join(' ')}` : `npx vitest run ${tests.join(' ')}`
  try {
    const out = execSync(cmd, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return { 退出码: 0, 输出: out }
  } catch (e) {
    return { 退出码: e.status ?? 1, 输出: String(e.stdout ?? '') + String(e.stderr ?? '') }
  }
}

// ── 0 号：基线自检 ────────────────────────────────────────────────────────────────
const 目标 = [...new Set(muts.flatMap((m) => m.tests))]
const 基线 = 跑(目标)
const 基线跑过 = 目标.every((t) => 基线.输出.includes(t))
if (基线.退出码 !== 0 || !基线跑过) {
  console.log('✗ 基线未通过 —— 先修基线，再谈变异')
  console.log(`  退出码 ${基线.退出码}，目标测试跑过 ${基线跑过 ? '✓' : '✗'}`)
  console.log(基线.输出.split('\n').slice(-40).join('\n'))
  process.exit(2)
}
{
  const m = /Tests\s+.*/.exec(基线.输出)
  console.log(`✓ 基线绿：${目标.length} 个文件 / ${m ? m[0].trim() : '(无汇总行)'} —— 开始跑 ${muts.length} 条变异\n`)
}

let 全红 = true
const 备份 = []
try {
  for (const m of muts) {
    const path = `${repo}/${m.file}`
    const backup = `${path}.mutation-backup`
    const 原始sha = sha(path)
    copyFileSync(path, backup)
    备份.push(backup)
    const 文本 = readFileSync(path, 'utf8')
    const 命中 = 文本.split(m.from).length - 1
    if (命中 !== 1) {
      console.log(`✗ ${m.name}: 锚点命中 ${命中} 次（必须恰好 1 次）—— **脚本自身失败**，须与「判据不灵」区分开`)
      全红 = false
      copyFileSync(backup, path)
      continue
    }
    writeFileSync(path, 文本.replace(m.from, m.to))
    const { 退出码, 输出 } = 跑(m.tests)
    copyFileSync(backup, path)
    const 断言红 = 输出.includes('AssertionError')
    const 目标跑过 = m.tests.every((t) => 输出.includes(t))
    const 变红 = 退出码 !== 0
    const 还原一致 = 原始sha === sha(path)
    const 真红 = 变红 && 目标跑过 && 断言红
    if (!真红) 全红 = false
    console.log(
      `${真红 ? '✓' : '✗'} ${m.name}\n    预期落点：${m.note}\n    退出码 ${退出码}，目标测试跑过 ${目标跑过 ? '✓' : '✗'}，`
      + `断言失败 ${断言红 ? '有' : '无'}，还原逐字节一致 ${还原一致 ? '✓' : '✗'}`,
    )
  }
} finally {
  for (const b of 备份) {
    try {
      unlinkSync(b)
    } catch {
      /* 已还原 */
    }
  }
  // 变异真跑会在仓根造出 `memory:*` / `s1.jsonl*` 垃圾（那正是被证伪的缺陷形态）——只删本次新增的。
  const 新增 = readdirSync(repo).filter((n) => 可疑.test(n) && !跑前垃圾.has(n))
  if (新增.length > 0) {
    for (const n of 新增) rmSync(`${repo}/${n}`, { force: true })
    console.log(`\n（清理变异过程中在仓根新增的垃圾：${新增.sort().join(', ')}）`)
  }
}
console.log(
  全红
    ? '\n全部变异真红（每条都让目标判据**以断言失败**变红）'
    : '\n有变异没到「真红」的标准——判据不灵、或变异没打到语义上（崩出来的红不算），不许过',
)
process.exit(全红 ? 0 : 1)
