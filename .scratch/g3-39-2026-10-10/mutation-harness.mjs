/**
 * G3-39 变异验证（daluo 仓库纪律：规则必红过）。复制自 skill 模板后按本片填 `muts`。
 *
 * 本片钉的性质（spec/session-replay.md Testing Decisions）：
 * 1. ★ 端到端等价：真 run 的盘上重放态 ≡ 运行时对象折出的态；
 * 2. ★ 只读：replayFile 不许改被重放的文件（torn tail 只报不修）；
 * 3. ★ 如实报：torn tail 必须从返回值带出（不许静默吞）；
 * 4. ★ 规范转写：renderSession 逐条转写（不许漏事件）；
 * 5. ★ CLI 只读：daluo ls / daluo usage 不再改会话文件。
 */
import { copyFileSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'

const repo = process.cwd()

/** 每条：{ name, file（相对 repo）, from（唯一锚点）, to, tests: [相对路径] }。 */
const muts = [
  {
    name: 'M1 端到端等价：fold 漏折末条（盘上态 ≠ 运行时态）',
    file: 'packages/core/src/session/replay.ts',
    from: 'state: foldSession(events),',
    to: 'state: foldSession(events.slice(0, -1)),',
    tests: ['packages/core/test/session/replay.test.ts'],
  },
  {
    name: 'M2 只读：replayFile 注入 repairTornTail（读入口偷偷写文件）',
    file: 'packages/core/src/session/replay.ts',
    from: 'const { events } = await loadEventsDetailed(file, {',
    to: "await (await import('./storage/jsonl.ts')).repairTornTail(file)\n  const { events } = await loadEventsDetailed(file, {",
    tests: ['packages/core/test/session/replay.test.ts'],
  },
  {
    name: 'M3 如实报：torn tail 信息被吞（返回值不带 truncated）',
    file: 'packages/core/src/session/replay.ts',
    from: '...(truncated !== undefined ? { truncated } : {}),',
    to: '...({}),',
    tests: ['packages/core/test/session/replay.test.ts'],
  },
  {
    name: 'M4 规范转写：renderSession 漏首条（规范形态丢事件）',
    file: 'packages/core/src/session/replay.ts',
    from: 'for (const event of events) out += serializeEvent(event)',
    to: 'for (const event of events.slice(1)) out += serializeEvent(event)',
    tests: ['packages/core/test/session/replay.test.ts'],
  },
  {
    name: 'M5 CLI 只读：daluo ls 回退到会写的 EventLog.restore',
    file: 'packages/cli/src/ls.ts',
    from: 'const { events, state } = await replayFile(path)',
    to: "const _l = await (await import('@daluo/core')).EventLog.restore(path, { onTruncated: () => undefined }); const { events, state } = { events: _l.snapshot(), state: _l.state }",
    tests: ['packages/cli/test/ls.test.ts'],
  },
  {
    name: 'M6 CLI 只读：daluo usage 回退到会写的 EventLog.restore',
    file: 'packages/cli/src/usage.ts',
    from: 'const { events, state } = await replayFile(logFile)',
    to: "const _l = await (await import('@daluo/core')).EventLog.restore(logFile, { onTruncated: () => undefined }); const { events, state } = { events: _l.snapshot(), state: _l.state }",
    tests: ['packages/cli/test/usage.test.ts'],
  },
]

const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex')

/** 跑 vitest，**同时收 stdout 与 stderr**（断言错走 stderr）。 */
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

// ── 0 号：基线自检（未变异必须绿）─────────────────────────────────────────────
const 目标 = [...new Set(muts.flatMap((m) => m.tests))]
const 基线 = 跑(目标)
const 基线跑过 = 目标.every((t) => 基线.输出.includes(t))
if (基线.退出码 !== 0 || !基线跑过) {
  console.log('✗ 基线未通过 —— 先修基线，再谈变异')
  console.log(`  退出码 ${基线.退出码}，目标测试跑过 ${基线跑过 ? '✓' : '✗'}`)
  console.log(基线.输出.split('\n').slice(-40).join('\n'))
  process.exit(2)
}
console.log(`✓ 基线绿（${目标.join(' ')}）——开始跑 ${muts.length} 条变异\n`)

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
      console.log(`✗ ${m.name}: 锚点命中 ${命中} 次（必须恰好 1 次）——**脚本自身失败**`)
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
      `${真红 ? '✓' : '✗'} ${m.name}：退出码 ${退出码}，目标测试跑过 ${目标跑过 ? '✓' : '✗'}，`
      + `断言失败 ${断言红 ? '有' : '无'}，还原逐字节一致 ${还原一致 ? '✓' : '✗'}（${原始sha.slice(0, 8)}）`,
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
}
console.log(
  全红
    ? '\n全部变异真红（每条都让目标判据**以断言失败**变红）'
    : '\n有变异没到「真红」的标准——判据不灵、或变异没打到语义上（崩出来的红不算），不许过',
)
process.exit(全红 ? 0 : 1)
