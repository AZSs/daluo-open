#!/usr/bin/env node
/**
 * 变异验证（S-03 riskLevel 四档上 wire，2026-09-24）——一次性脚本，用完留档（本片目录 .scratch/s-03-2026-09-24/）。
 *
 * 用法：`node .scratch/s-03-2026-09-24/mutation-harness.mjs`
 *
 * 工作机制：对每条变异 —— ①**锚点必须唯一**（先数命中数，≠1 当场抛「脚本自身失败」）；
 * ②替换并写回；③跑该变异**自己的**目标测试文件（本片落点横跨 core 与 server UI，
 * 每条变异带 `目标` 字段）；④**无论成败都还原**（逐字节比对）；⑤「真红」= 退出码非 0
 * **且** 目标测试确实跑过 **且** 输出里有 `AssertionError`（三条同时成立——专治
 * 「崩出来的红」与「没跑到」两种假红；vitest 的断言错走 stderr，必须捕获）。
 *
 * **中途被打断怎么办**：备份文件（`*.mutation-backup`）会留下。**先比对**再重跑——
 * `diff -q <备份> <原文件>`：全 SAME ⇒ 盘上干净，删掉备份重跑；有 DIFF ⇒ 先
 * `cp <备份> <原文件>` 还原再重跑。**不要不检查就直接重跑**（会把变异当原始态备份，越跑越脏）。
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const 仓 = join(dirname(fileURLToPath(import.meta.url)), '../..')
const core判据 = ['packages/core/test/agent/permission-risk-level.test.ts', 'packages/core/test/agent/permission-options.test.ts']
const ui判据 = ['packages/server/test/ui.test.ts']

/**
 * 本片的变异 —— kill matrix（**实测核对**，由同目录 kill-matrix.mjs 跑出，非声明）：
 * - M1（砍档失效）→ 打死 2 条：投影 ★critical 砍会话档 ｜ wire ★critical e2e
 * - M2（落盘丢档）→ 打死 3 条：wire 全部三条（事件没档 ⇒ pending 也从事件 fold 不出档）
 * - M3（不升档）→ 打死 3 条：升档 ★规则 ask ｜ 升档 ★逃逸歧义 critical ｜ wire ★critical e2e
 * - M4（逃逸歧义档填错）→ 打死 4 条：声明表 ★逃逸歧义 ｜ 升档 ★critical ｜ wire ★critical e2e ｜ wire 对照
 * - M5（UI 不分层）→ 打死 1 条：ui.test 判据 40 的 ⑥（分层渲染）
 * - M6（fold 丢档）→ 打死 3 条：wire 全部三条（与 M2 同——pending 断言在每排头部、先挂；
 *   M2 与 M6 语义落点不同（事件本身 vs fold 重放），判据粒度上打中同三条，如实记）
 */
const muts = [
  {
    name: 'M1 投影不砍 critical 的会话档（critical 也能被记住）',
    file: 'packages/core/src/agent/permission-options.ts',
    find: "  if (input.可会话记忆 && input.风险档 !== 'critical') {",
    replace: '  if (input.可会话记忆) {',
    目标: core判据,
  },
  {
    name: 'M2 事件落盘丢档（ask/requested 不带 riskLevel）',
    file: 'packages/core/src/session/ask-channel.ts',
    find: "      // 风险档（S-03）：呈现方分层、审计检索用——请求方没声明就不带（不替它发明）\n      ...(extra.riskLevel !== undefined ? { riskLevel: extra.riskLevel } : {}),\n",
    replace: '',
    目标: core判据,
  },
  {
    name: 'M3 裸跑不升档（无后端也按原档问）',
    file: 'packages/core/src/agent/policy.ts',
    find: "      const 档 =\n        opts.受沙箱保护 === true && config.enableBashSandbox === true && sandboxAvailability().backend === 'none'\n          ? 升一档(opts.风险档)\n          : opts.风险档",
    replace: '      const 档 = opts.风险档',
    目标: core判据,
  },
  {
    name: 'M4 逃逸歧义的档填错（high → low）',
    file: 'packages/core/src/agent/policy.ts',
    find: "{ 可会话记忆: true, 风险档: 'high', 受沙箱保护: true })",
    replace: "{ 可会话记忆: true, 风险档: 'low', 受沙箱保护: true })",
    目标: core判据,
  },
  {
    name: 'M5 UI 不分层（showAsk 不设 data-risk）',
    file: 'packages/server/src/ui/page.js',
    find: "$('ask').setAttribute('data-risk', riskLevel)",
    replace: "$('ask').setAttribute('data-risk', '')",
    目标: ui判据,
  },
  {
    name: 'M6 fold 丢档（pending 重放不带 riskLevel）',
    file: 'packages/core/src/session/fold.ts',
    find: "          ...(event.riskLevel !== undefined ? { riskLevel: event.riskLevel } : {}),\n",
    replace: '',
    目标: core判据,
  },
]

/** 跑一批测试文件，返回 { code, out }（stdout+stderr 都收——断言错走 stderr）。 */
function run(文件们) {
  try {
    const out = execFileSync('npx', ['vitest', 'run', ...文件们], { cwd: 仓, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return { code: 0, out }
  } catch (e) {
    return { code: e.status ?? 1, out: `${e.stdout ?? ''}\n${e.stderr ?? ''}` }
  }
}

// —— 0 号「变异」：基线自检。未变异先跑一遍，不绿直接退出——否则每栏的「红」分不清是
// 判据抓住人还是基线本就坏。（09-23 三片连用的同一道闸；基线绿 ≠ 本片完成，只是变异可读的前提。）
{
  const 基线 = run([...core判据, ...ui判据])
  if (基线.code !== 0) {
    console.log(`✗ 基线自检：未变异的核心判据就不绿（exit ${基线.code}）——先把基线修绿再谈变异\n${基线.out.split('\n').slice(-12).join('\n')}`)
    process.exit(2)
  }
  console.log('✓ 基线绿（未变异时目标测试全绿；这只是前提，不是成果）\n')
}

let 全红 = true
for (const m of muts) {
  const path = join(仓, m.file)
  const 备份 = `${path}.mutation-backup`
  if (existsSync(备份)) {
    console.log(`✗ 脚本自身失败：${备份} 已存在——上次可能被打断。先按文件头说明比对/还原，再重跑`)
    process.exit(2)
  }
  const src = readFileSync(path, 'utf8')
  const 命中 = src.split(m.find).length - 1
  if (命中 !== 1) {
    console.log(`✗ 脚本自身失败：锚点在 ${m.file} 命中 ${命中} 次（要求恰好 1）——锚点不唯一不许动手`)
    process.exit(2)
  }
  writeFileSync(备份, src)
  writeFileSync(path, src.replace(m.find, m.replace))
  try {
    const { code, out } = run(m.目标)
    const 跑到了 = !out.includes('No test files found')
    const 有断言错 = out.includes('AssertionError')
    const 真红 = code !== 0 && 跑到了 && 有断言错
    console.log(`${真红 ? '✓ 真红' : '✗ 假红'}｜${m.name}\n  exit=${code} 跑到=${跑到了} AssertionError=${有断言错}`)
    if (!真红) {
      全红 = false
      console.log(out.split('\n').slice(-18).join('\n'))
    }
  } finally {
    writeFileSync(path, readFileSync(备份, 'utf8'))
    const 还原后 = readFileSync(path, 'utf8')
    const 备份文 = readFileSync(备份, 'utf8')
    if (还原后 !== 备份文) {
      console.log(`✗ 还原失败：${m.file} 与备份不一致——立即停止，人工核对`)
      process.exit(2)
    }
    execFileSync('rm', [备份])
  }
}
console.log(全红 ? '\n全部变异真红——判据有效' : '\n有变异没红——判据漏了，先补判据再落地')
process.exit(全红 ? 0 : 1)
