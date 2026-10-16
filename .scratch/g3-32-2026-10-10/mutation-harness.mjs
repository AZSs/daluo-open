/**
 * G3-32 / G8-24 变异验证（`spec/side-channel-fail-safe.md`）。
 *
 * 每条变异的「真红」标准（缺一不算）：退出码非 0 **且** 目标测试确实跑过 **且** 输出含 `AssertionError`。
 * 锚点必须唯一（先数命中数，≠1 即判脚本自身失败）；还原用备份覆盖 + sha256 逐字节比对。
 */
import { copyFileSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'

const repo = process.cwd()

const SIDE = 'packages/core/src/session/storage/side-channel.ts'
const JSONL = 'packages/core/src/session/storage/jsonl.ts'
const BUDGET = 'packages/core/src/agent/tool-result-budget.ts'

const T_SIDE = 'packages/core/test/session/storage/side-channel.test.ts'
const T_DEGRADE = 'packages/core/test/session/storage/side-channel-degrade.test.ts'
const T_OFFLOAD = 'packages/core/test/agent/tool-result-offload-degrade.test.ts'

const muts = [
  {
    name: 'M1 失败也返回 true（seam 不说实话 ⇒ 调用方以为落盘成功）',
    file: SIDE,
    from: '    sideChannelWarn(what, error, warn)\n    return false',
    to: '    sideChannelWarn(what, error, warn)\n    return true',
    tests: [T_SIDE, T_OFFLOAD],
  },
  {
    name: 'M2 失败重新抛出（seam 不兜 ⇒ 旁路害主流程）',
    file: SIDE,
    from: '  } catch (error) {\n    sideChannelWarn(what, error, warn)\n    return false\n  }',
    to: '  } catch (error) {\n    throw error\n  }',
    tests: [T_DEGRADE],
  },
  {
    name: 'M3 warn 前缀被换掉（同一喊法失守）',
    file: SIDE,
    from: "export const SIDE_CHANNEL_WARN_MARK = '[side-channel]'",
    to: "export const SIDE_CHANNEL_WARN_MARK = '[sidechannel]'",
    tests: [T_SIDE, T_DEGRADE],
  },
  {
    name: 'M4 失败静默（不出声 —— Problem ② 的原始形态）',
    file: SIDE,
    from: '    sideChannelWarn(what, error, warn)\n    return false',
    to: '    return false',
    tests: [T_DEGRADE, T_OFFLOAD],
  },
  {
    name: 'M5 注册表漏登一个文件（双向穷尽失守）',
    file: SIDE,
    from: "  {\n    file: 'packages/core/src/session/storage/jsonl.ts',\n    role: 'side-channel',\n    sites: 2,\n    why: '这两处都在 `recordRepair` 里，写的是修复账本 `<file>.repairs` —— 本仓原话「旁路元数据，不是会话真相」；丢了顶多少一条备注，绝不该打崩 `EventLog.restore`。',\n  },\n",
    to: '',
    tests: [T_SIDE],
  },
  {
    name: 'M6 role 写错（旁路被标成非旁路 ⇒ 守卫该拦住）',
    file: SIDE,
    from: "    file: 'packages/core/src/session/storage/jsonl.ts',\n    role: 'side-channel',",
    to: "    file: 'packages/core/src/session/storage/jsonl.ts',\n    role: 'tool-artifact',",
    tests: [T_SIDE],
  },
  {
    name: 'M7 旁路写退回不经 seam（recordRepair 的原始写法）',
    file: JSONL,
    from:
      "  await safeSideChannel('repair-ledger', async () => {\n"
      + "    try {\n"
      + "      await appendFile(ledger, line, 'utf8')\n"
      + '    } catch (error) {\n'
      + "      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error\n"
      + '      await mkdir(dirname(ledger), { recursive: true })\n'
      + "      await appendFile(ledger, line, 'utf8')\n"
      + '    }\n'
      + '  })',
    to:
      '  try {\n'
      + "    await appendFile(ledger, line, 'utf8')\n"
      + '  } catch (error) {\n'
      + "    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error\n"
      + '    await mkdir(dirname(ledger), { recursive: true })\n'
      + "    await appendFile(ledger, line, 'utf8')\n"
      + '  }',
    tests: [T_SIDE, T_DEGRADE],
  },
  {
    name: 'M8 批级 mkdir 的 what 标签写错（出声认不出是谁）',
    file: BUDGET,
    from: "safeSideChannel('tool-results-root', () => mkdir(target, { recursive: true }))",
    to: "safeSideChannel('tool-results-dir', () => mkdir(target, { recursive: true }))",
    tests: [T_OFFLOAD],
  },
  {
    name: 'M9 A 级降级后不留全量原文这条性质被拆掉（无条件 return）',
    file: BUDGET,
    from: '    if (ok) return',
    to: '    return',
    tests: [T_OFFLOAD],
  },
  {
    name: 'M10 真相写也被塞进 seam（反向边界；本片明令禁止的形态）',
    file: JSONL,
    from:
      '  // 非空批保证有返回身份（appendLines 的返回即此）\n'
      + '  return (await appendLines(file, [serializeEvent(event)], expected))!',
    to:
      '  // 变异：把真相写也交给旁路 seam\n'
      + '  try {\n'
      + '    return (await appendLines(file, [serializeEvent(event)], expected))!\n'
      + '  } catch {\n'
      + "    await safeSideChannel('truth', async () => undefined)\n"
      + '    return { dev: 0, ino: 0, size: 0 }\n'
      + '  }',
    tests: [T_DEGRADE],
  },
]

const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex')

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

const 目标 = [...new Set(muts.flatMap((m) => m.tests))]
const 基线 = 跑(目标)
const 基线跑过 = 目标.every((t) => 基线.输出.includes(t))
if (基线.退出码 !== 0 || !基线跑过) {
  console.log('✗ 基线未通过 —— 先修基线，再谈变异')
  console.log(`  退出码 ${基线.退出码}，目标测试跑过 ${基线跑过 ? '✓' : '✗'}`)
  console.log(基线.输出.split('\n').slice(-40).join('\n'))
  process.exit(2)
}
console.log(`✓ 基线绿（${目标.length} 个文件）——开始跑 ${muts.length} 条变异\n`)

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
