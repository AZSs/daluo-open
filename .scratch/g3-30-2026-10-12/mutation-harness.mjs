/**
 * 变异验证脚手架（本片：G3-30 余两件 + G3-09，spec/jsonl-io-discipline.md）。
 * 用法：node .scratch/g3-30-2026-10-12/mutation-harness.mjs
 */
import { copyFileSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'

const repo = process.cwd()

const 会话判据 = ['packages/core/test/session/storage/jsonl-io-discipline.test.ts']
const 注册判据 = ['packages/core/test/session/storage/jsonl-logs.test.ts']

const muts = [
  // ── jsonl.ts（会话日志）────────────────────────────────────────────────
  {
    name: 'M1 会话侧把「头 + 事件」拆成两次 write（破坏 singleWritePerAppend）',
    file: 'packages/core/src/session/storage/jsonl.ts',
    from: "await handle.write(payload + lines.join(''))",
    to: "await handle.write(payload)\n    await handle.write(lines.join(''))",
    tests: 会话判据,
  },
  {
    name: 'M2 会话侧去掉写失败回滚（破坏 rollbackOnFailure）',
    file: 'packages/core/src/session/storage/jsonl.ts',
    from: 'if (!success && 写前 >= 0) {',
    to: 'if (false && !success && 写前 >= 0) {',
    tests: 会话判据,
  },
  {
    name: 'M3 会话侧只在成功时 close（破坏 closeOnAnyFailure）',
    file: 'packages/core/src/session/storage/jsonl.ts',
    from: '    }\n    await handle.close()\n  }\n}',
    to: '    }\n    if (success) await handle.close()\n  }\n}',
    tests: 会话判据,
  },
  {
    name: 'M4 版本头生成漂移（+1）——破坏内容单一来源',
    file: 'packages/core/src/session/storage/jsonl.ts',
    from: "return JSON.stringify({ $daluoFormat: DALUO_FORMAT_VERSION }) + '\\n'",
    to: "return JSON.stringify({ $daluoFormat: DALUO_FORMAT_VERSION + 1 }) + '\\n'",
    tests: 会话判据,
  },
  // ── log-io.ts（记忆 / 工作区日志）───────────────────────────────────────
  {
    name: 'M5 记忆侧把「头/分隔 + 行」拆成两次 write（破坏 singleWritePerAppend）',
    file: 'packages/core/src/session/storage/log-io.ts',
    from: 'await handle.write(payload + line)',
    to: 'await handle.write(payload)\n    await handle.write(line)',
    tests: 会话判据,
  },
  {
    name: 'M6 记忆侧去掉写失败回滚（破坏 rollbackOnFailure）',
    file: 'packages/core/src/session/storage/log-io.ts',
    from: 'if (!success && 写前 >= 0) {',
    to: 'if (false && !success && 写前 >= 0) {',
    tests: 会话判据,
  },
  {
    name: 'M7 记忆侧只在成功时 close（破坏 closeOnAnyFailure）',
    file: 'packages/core/src/session/storage/log-io.ts',
    from: '    }\n    await handle.close()\n  }\n}',
    to: '    }\n    if (success) await handle.close()\n  }\n}',
    tests: 会话判据,
  },
  // ── 注册表（双向穷尽 / 逐条表态 / 防塌陷）─────────────────────────────
  {
    name: 'M8 注册表漏认领 appendEvents（破坏双向穷尽）',
    file: 'packages/core/src/session/storage/log-io.ts',
    from: "writeEntries: ['appendEvent', 'appendEvents'],",
    to: "writeEntries: ['appendEvent'],",
    tests: 注册判据,
  },
  {
    name: 'M9 纪律点理由忘了「无：」前缀（破坏逐条表态）',
    file: 'packages/core/src/session/storage/log-io.ts',
    from: "identityCheck: '无：记忆日志的写者是一次性命令进程，没有长驻内存态可与磁盘比对（对比 EventLog 的 FileIdentity 契约）',",
    to: "identityCheck: '记忆日志没有长驻内存态可与磁盘比对，故不做身份校验',",
    tests: 注册判据,
  },
  {
    name: 'M10 删掉 workspace 条目（破坏防塌陷自证的「条目 = 3 / kind 闭集」）',
    file: 'packages/core/src/session/storage/log-io.ts',
    from: `  {
    kind: 'workspace',
    file: 'packages/core/src/session/storage/log-io.ts',
    pathSources: ['globalWorkspaceRegistryFile'],
    writeEntries: ['appendEventLine'],
    readEntries: ['loadEventLines'],
    disciplines: {
      headerInSameWrite: true,
      singleWritePerAppend: true,
      tailSeparatorInSameWrite: true,
      rollbackOnFailure: true,
      closeOnAnyFailure: true,
      identityCheck: '无：工作区注册表的写者同记忆日志（一次性命令进程，无长驻内存态可比对）',
      sizeLimit: '无：注册表事件由 WorkspaceEvent 的 zod schema 天然有界',
    },
  },
`,
    to: '',
    tests: 注册判据,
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

// 0 号：基线自检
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
    : '\n有变异没到「真红」的标准——判据不灵、或变异没打到语义上，不许过',
)
process.exit(全红 ? 0 : 1)
