/**
 * 变异验证脚手架（G8-25，spec/repair-observability.md）。
 *
 * 每条变异 = 对源码做一处**锚点唯一**的精确替换；跑目标判据，要求：
 *   退出码非 0 **且** 输出里出现目标测试文件路径 **且** 有 `AssertionError` ⇒ 真红。
 * 任何一条「不过真红」都要人工看（崩溃出来的红不算判据抓住人）。
 *
 * 零文件删除：原文一次性读进内存，还原用 writeFileSync（避开 app 会话的 safe-delete shim）。
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

const F_JSONL = 'packages/core/src/session/storage/jsonl.ts'
const F_ELOG = 'packages/core/src/session/event-log.ts'
const F_CLI = 'packages/cli/src/log.ts'
const F_SRV = 'packages/server/src/server.ts'

const T_LEDGER = 'packages/core/test/session/storage/repair-ledger.test.ts'
const T_ELOG = 'packages/core/test/session/storage/event-log-repair.test.ts'
const T_CLI = 'packages/cli/test/log-repairs.test.ts'
const T_SRV = 'packages/server/test/session-status.test.ts'

/** 被测文件（还原用）。 */
const 全部文件 = [F_JSONL, F_ELOG, F_CLI, F_SRV]
const 原文 = new Map(全部文件.map((f) => [f, readFileSync(f, 'utf8')]))

const muts = [
  // ── 存储层 ──
  {
    id: 'M1',
    file: F_JSONL,
    edits: [{ 锚: '  return `${file}.repairs`', 换: '  return `${file}.repairs.jsonl`' }],
    tests: [T_LEDGER],
    说明: '账本后缀落成 .jsonl（会被 6 处会话枚举当成会话）',
  },
  {
    id: 'M2',
    file: F_JSONL,
    edits: [
      {
        锚: 'export async function recordRepair(sessionFile: string, note: RepairNote): Promise<void> {\n  const ledger = repairLedgerPathOf(sessionFile)',
        换: 'export async function recordRepair(sessionFile: string, note: RepairNote): Promise<void> {\n  if (sessionFile && note) return\n  const ledger = repairLedgerPathOf(sessionFile)',
      },
    ],
    tests: [T_LEDGER, T_ELOG],
    说明: 'recordRepair 什么都不写（账本永不出现）',
  },
  {
    id: 'M3',
    file: F_JSONL,
    edits: [{ 锚: '  return notes\n}', 换: '  return []\n}' }],
    tests: [T_LEDGER],
    说明: 'readRepairs 恒返回 []（读了等于没读）',
  },
  {
    id: 'M4',
    file: F_JSONL,
    edits: [
      {
        锚: `    } catch (error) {
      throw new Error(
        \`corrupt repair ledger at \${ledger}:\${i + 1}: \${error instanceof Error ? error.message : String(error)}\`,
      )
    }`,
        换: `    } catch {
      continue
    }`,
      },
    ],
    tests: [T_LEDGER],
    说明: 'readRepairs 静默吞掉坏行（审计材料不许这么干）',
  },
  {
    id: 'M5',
    file: F_JSONL,
    edits: [{ 锚: '  if (droppedBytes <= 0) return // 没有残行可截 ⇒ 不写账', 换: '  if (false) return' }],
    tests: [T_LEDGER, T_ELOG],
    说明: '没有残行也写账（干净文件零痕迹破了）',
  },
  {
    id: 'M6',
    file: F_JSONL,
    edits: [
      {
        锚: '  const before = await fileIdentity(file)\n  await repairTornTail(file)\n  const after = await fileIdentity(file)',
        换: '  const before = await fileIdentity(file)\n  const after = await fileIdentity(file)',
      },
    ],
    tests: [T_LEDGER, T_ELOG],
    说明: '不真修（不调 repairTornTail）⇒ 残行还在、文件没被截',
  },
  {
    id: 'M7',
    file: F_JSONL,
    edits: [
      {
        锚: '  const droppedBytes = before.size - after.size',
        换: '  const droppedBytes = before.size',
      },
    ],
    tests: [T_LEDGER],
    说明: 'droppedBytes 报错（报了文件总大小）',
  },
  {
    id: 'M8',
    file: F_JSONL,
    edits: [{ 锚: '    line: info.line,\n    droppedBytes,', 换: '    line: 1,\n    droppedBytes,' }],
    tests: [T_LEDGER],
    说明: 'line 报成常量 1（不忠实）',
  },
  {
    id: 'M9',
    file: F_JSONL,
    edits: [{ 锚: "    kind: 'torn-tail-repaired',\n    line: info.line,", 换: "    kind: 'torn-tail-repaired-x' as 'torn-tail-repaired',\n    line: info.line," }],
    tests: [T_LEDGER],
    说明: 'kind 报成别的值',
  },
  {
    id: 'M10',
    file: F_JSONL,
    edits: [{ 锚: '  } catch (error) {\n    if ((error as NodeJS.ErrnoException).code === \'ENOENT\') return []\n    throw error\n  }', 换: '  } catch (error) {\n    throw error\n  }' }],
    tests: [T_LEDGER],
    说明: '账本不存在也抛（没修过=错误）',
  },
  {
    id: 'M11',
    file: F_JSONL,
    edits: [{ 锚: '    await handle.truncate(lastNewline + 1)', 换: '    await handle.truncate(size)' }],
    tests: [T_LEDGER],
    说明: 'repairTornTail 不真截（本体行为被改）',
  },
  {
    id: 'M12',
    file: F_JSONL,
    edits: [
      {
        锚: "        break // 截断至此（其后不可能有完整事件）",
        换: "        await recordRepair(file, { at: new Date().toISOString(), kind: 'torn-tail-repaired', line: i + 1, droppedBytes: 0, reason: '读侧写账' })\n        break // 截断至此（其后不可能有完整事件）",
      },
    ],
    tests: [T_ELOG],
    说明: '读侧（loadEvents）也写账 —— 违反「读不改文件」',
  },
  {
    id: 'M13',
    file: F_ELOG,
    edits: [
      {
        锚: '    return new EventLog(file, events.map(deepFreeze), foldSession(events), lastSeenSeq, await fileIdentity(file), opts.onAppend)',
        换: "    await recordRepair(file, { at: new Date().toISOString(), kind: 'torn-tail-repaired', line: 1, droppedBytes: 0, reason: '无条件写账' })\n    return new EventLog(file, events.map(deepFreeze), foldSession(events), lastSeenSeq, await fileIdentity(file), opts.onAppend)",
      },
      { 锚: 'loadEventsDetailed, repairTornTailRecorded,', 换: 'loadEventsDetailed, recordRepair, repairTornTailRecorded,' },
    ],
    tests: [T_ELOG],
    说明: 'restore 无条件写账（干净会话也冒账本）',
  },
  // ── CLI ──
  {
    id: 'M14',
    file: F_CLI,
    edits: [{ 锚: '  if (看修复账) {', 换: '  if (false && 看修复账) {' }],
    tests: [T_CLI],
    说明: 'CLI 不认 --repairs（退回事件尾部）',
  },
  {
    id: 'M15',
    file: F_CLI,
    edits: [{ 锚: '      return EXIT.corrupt', 换: '      return EXIT.ok' }],
    tests: [T_CLI],
    说明: '账本损坏也返回 0（静默）',
  },
  {
    id: 'M16',
    file: F_CLI,
    edits: [{ 锚: "      io.out(`${basename(file)}  ·  无修复记录`)\n      return EXIT.ok", 换: '      return EXIT.ok' }],
    tests: [T_CLI],
    说明: '空账不打「无修复记录」（给一段空白）',
  },
  {
    id: 'M17',
    file: F_CLI,
    edits: [{ 锚: '  if (看修复账 && parsed.options.has(\'lines\')) {', 换: '  if (false) {' }],
    tests: [T_CLI],
    说明: '--repairs 与 --lines 不再互斥（静默取其一）',
  },
  // ── server ──
  {
    id: 'M18',
    file: F_SRV,
    edits: [{ 锚: '        ...(修复过 ? { repaired: true as const } : {}),', 换: '' }],
    tests: [T_SRV],
    说明: '列表不带 repaired（修过也不说）',
  },
  {
    id: 'M19',
    file: F_SRV,
    edits: [
      {
        锚: '      const 修复过 = await readRepairs(file).then((notes) => notes.length > 0, () => false)',
        换: '      const 修复过 = true',
      },
    ],
    tests: [T_SRV],
    说明: 'repaired 恒真（没修过也说修过）',
  },
  {
    id: 'M20',
    file: F_SRV,
    edits: [
      {
        锚: '      const 修复过 = await readRepairs(file).then((notes) => notes.length > 0, () => false)',
        换: '      const 修复过 = await readRepairs(file).then((notes) => notes.length > 0)',
      },
    ],
    tests: [T_SRV],
    说明: '去掉降级 try/catch（账本损坏就打掉整张列表）',
  },
]

function 应用(file, edits) {
  let s = 原文.get(file)
  for (const { 锚, 换 } of edits) {
    const 数 = s.split(锚).length - 1
    if (数 !== 1) throw new Error(`[锚点不唯一] 命中 ${数} 次（必须恰 1）：${JSON.stringify(锚.slice(0, 70))}`)
    s = s.replace(锚, 换)
  }
  return s
}

function 跑(tests) {
  try {
    const out = execFileSync('npx', ['vitest', 'run', '--reporter=basic', ...tests], {
      encoding: 'utf8',
      stdio: 'pipe',
      env: { ...process.env, CI: '1' },
    })
    return { code: 0, out }
  } catch (error) {
    return { code: error.status ?? -1, out: `${error.stdout ?? ''}${error.stderr ?? ''}` }
  }
}

let 坏 = 0
try {
  // M0 基线自检：不变异时目标判据必须全绿
  console.log('=== M0 基线（不变异）===')
  const 基线 = 跑([T_LEDGER, T_ELOG, T_CLI, T_SRV])
  if (基线.code !== 0) {
    console.log(`✗ 基线红（退出码 ${基线.code}）—— 先修基线再谈变异`)
    console.log(基线.out.slice(-2000))
    process.exit(1)
  }
  console.log('✓ 基线绿\n')

  for (const m of muts) {
    const 备份 = 原文.get(m.file)
    try {
      let 变异后
      try {
        变异后 = 应用(m.file, m.edits)
      } catch (error) {
        坏 += 1
        console.log(`✗ ${m.id} **锚点问题**（脚本 bug，非实现问题）：${error.message}`)
        continue
      }
      writeFileSync(m.file, 变异后)
      const r = 跑(m.tests)
      const 目标在输出 = m.tests.some((t) => r.out.includes(t))
      const 有断言错 = r.out.includes('AssertionError')
      const 真红 = r.code !== 0 && 目标在输出 && 有断言错
      if (真红) {
        console.log(`✓ ${m.id} 真红（退出码 ${r.code}）—— ${m.说明}`)
      } else {
        坏 += 1
        console.log(`✗ ${m.id} **不过真红**（退出码 ${r.code}｜目标在输出=${目标在输出}｜AssertionError=${有断言错}）—— ${m.说明}`)
        console.log(r.out.slice(-1200))
      }
    } finally {
      writeFileSync(m.file, 备份)
    }
  }
} finally {
  for (const f of 全部文件) writeFileSync(f, 原文.get(f))
  console.log('\n（已从内存还原全部被测文件）')
}

console.log(坏 === 0 ? `\n全部 ${muts.length} 条变异真红 ✅` : `\n有 ${坏} 条不过真红 ❌`)
process.exit(坏 === 0 ? 0 : 1)
