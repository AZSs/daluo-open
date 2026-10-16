/**
 * 变异验证脚手架（`G3-38` 本片；基底 = skill `daluo-landing-slice/scripts/mutation-harness.mjs`）。
 *
 * 用法：`node .scratch/g3-38-2026-10-10/mutation-harness.mjs`
 *
 * 纪律（本仓既有教训，脚本已做成机械动作）：
 * ①锚点必须**唯一**——先数命中数，≠1 就当场报「脚本自身失败」（`replace` 只换第一处，
 *   锚点不唯一会静默改到别处，让人误判「判据不灵」）；
 * ②还原用**备份文件覆盖**，不做第二次文本替换；
 * ③还原后比 sha256，逐字节一致才算过；
 * ④**必须同时捕获 stderr**（vitest 的断言错走 stderr）。显式 `stdio: ['ignore','pipe','pipe']`；
 * ⑤**「真红」的标准**（三条同时成立）：退出码非 0 **且** 目标测试确实跑过（输出里出现目标文件路径）
 *   **且** 输出里有 `AssertionError`。专治两种假红：崩出来的红、没跑到；
 * ⑥每条变异必须**打到语义上**（把被测代码搞崩不算判据有效）；
 * ⑦跑完清理 `*.mutation-backup` 残留。
 *
 * **0 号基线自检**：变异前先跑一遍未变异的目标测试，不绿就 `exit 2`。
 * 本片比基底脚本多一步：**逐条打印「实际变红的那几条判据」**（kill matrix 实测，不凭印象）。
 */
import { copyFileSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'

const repo = process.cwd()

const 守卫 = 'packages/core/test/session/corruption-policy.test.ts'
const ls测 = 'packages/cli/test/ls.test.ts'
const usage测 = 'packages/cli/test/usage.test.ts'

/** 每条：{ name, file（相对 repo）, from（唯一锚点）, to, tests: [相对路径] }。 */
const muts = [
  // ── 行为面：本片修的那处静默洞（ls）/（usage）────────────────────────────────
  {
    name: 'M1 ls.ts 丢掉 truncated 出口（残行对使用者不可见）',
    file: 'packages/cli/src/ls.ts',
    from: `        ...(state.forkedFrom !== undefined ? { forkedFrom: state.forkedFrom } : {}), ...(truncated !== undefined ? { truncated: true } : {}),`,
    to: `        ...(state.forkedFrom !== undefined ? { forkedFrom: state.forkedFrom } : {}),`,
    tests: [ls测],
  },
  {
    name: 'M2 ls.ts 打印壳不再印 [torn-tail]',
    file: 'packages/cli/src/ls.ts',
    from: `    const torn = m.truncated ? '  [torn-tail]' : ''`,
    to: `    const torn = ''`,
    tests: [ls测],
  },
  {
    name: 'M3 ls.ts 打印壳不再印 [corrupt]（既有出口被顶掉）',
    file: 'packages/cli/src/ls.ts',
    from: `    const corrupt = m.corrupt ? '  [corrupt]' : ''`,
    to: `    const corrupt = ''`,
    tests: [ls测],
  },
  {
    name: 'M4 usage.ts 丢掉 truncated 出口',
    file: 'packages/cli/src/usage.ts',
    from: `, ...(truncated !== undefined ? { truncated: true } : {}) }`,
    to: ` }`,
    tests: [usage测],
  },
  {
    name: 'M5 usage.ts 渲染丢掉 [torn-tail] 出口',
    file: 'packages/cli/src/usage.ts',
    from: "    const note = r.corrupt ? '  [corrupt]' : `${缺账}${r.truncated ? '  [torn-tail]' : ''}`",
    to: "    const note = r.corrupt ? '  [corrupt]' : `${缺账}`",
    tests: [usage测],
  },
  {
    name: 'M6 usage.ts 渲染丢掉 [corrupt] 分支（既有语义不回退）',
    file: 'packages/cli/src/usage.ts',
    from: "    const note = r.corrupt ? '  [corrupt]' : `${缺账}${r.truncated ? '  [torn-tail]' : ''}`",
    to: "    const note = `${缺账}${r.truncated ? '  [torn-tail]' : ''}`",
    tests: [usage测],
  },
  // ── 守卫面：检测器（可注入纯函数）──────────────────────────────────────────
  {
    name: 'M7 检测器·去注释失效（注释里的入口名会被报出来）',
    file: 守卫,
    from: `      if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) return ''`,
    to: `      if (t.startsWith('@@NOPE@@')) return ''`,
    tests: [守卫],
  },
  {
    name: 'M8 检测器·定义处也计入（前界 (?<!function ) 失效）',
    file: 守卫,
    from: `      const 前界 = 名.includes('.') ? '' : '(?<!function )'`,
    to: `      const 前界 = ''`,
    tests: [守卫],
  },
  {
    name: 'M9 检测器·永不登记（塌陷成空集）',
    file: 守卫,
    from: `      if (正则.test(源)) 命中.add(名)`,
    to: `      if (正则.test(源)) { /* 变异：永不登记 */ }`,
    tests: [守卫],
  },
  {
    name: 'M10 检测器·无读点的文件也登记（负例失效）',
    file: 守卫,
    from: `    if (命中.size > 0) 出.set(f, READ_ENTRIES.filter((n) => 命中.has(n)))`,
    to: `    出.set(f, READ_ENTRIES.filter((n) => 命中.has(n)))`,
    tests: [守卫],
  },
  // ── 守卫面：注册表（声明处）────────────────────────────────────────────────
  {
    name: 'M11 注册表·policy 取值非法',
    file: 'packages/core/src/session/corruption-policy.ts',
    from: "    policy: 'windowed',",
    to: "    policy: 'windowed-typo',",
    tests: [守卫],
  },
  {
    name: 'M12 注册表·notice 取值非法',
    file: 'packages/core/src/session/corruption-policy.ts',
    from: "    notice: 'throw',",
    to: "    notice: 'throw-typo',",
    tests: [守卫],
  },
  {
    name: 'M13 注册表·why 太短（声明不成文）',
    file: 'packages/core/src/session/corruption-policy.ts',
    from: "    why: '**原语本体**：中间行损坏 / 末行 schema 非法 / 超版本头一律抛；只容忍末行物理残行（并经信号说出）。',",
    to: "    why: '太短',",
    tests: [守卫],
  },
  {
    name: 'M14 注册表·file 指到不存在的路径',
    file: 'packages/core/src/session/corruption-policy.ts',
    from: `    file: 'packages/cli/src/queue.ts',`,
    to: `    file: 'packages/cli/src/queue-typo.ts',`,
    tests: [守卫],
  },
  {
    name: 'M15 注册表·整条删掉（实测有、声明无）',
    file: 'packages/core/src/session/corruption-policy.ts',
    from: `  {
    file: 'packages/core/src/session/search-index.ts',
    entry: 'loadEvents',
    policy: 'skip-and-say',
    notice: 'skipped-list',
    why: '索引重建：读不到的会话进 \`skipped\`，不炸整次重建（指纹偏弱只会让索引落后，符合 C3）。',
  },
`,
    to: ``,
    tests: [守卫],
  },
  {
    name: 'M16 注册表·塞一条幽灵（声明有、实测无）',
    file: 'packages/core/src/session/corruption-policy.ts',
    from: `    why: '服务端 17 处读点全写成 \`onTruncated: () => undefined\`（**不回告调用方**），但修复动作**确实落账** ⇒ notice 记 \`repairs-ledger\` 而非「无」。单响应面不带标记，已如实登记在 spec 边界。',
  },
]`,
    to: `    why: '服务端 17 处读点全写成 \`onTruncated: () => undefined\`（**不回告调用方**），但修复动作**确实落账** ⇒ notice 记 \`repairs-ledger\` 而非「无」。单响应面不带标记，已如实登记在 spec 边界。',
  },
  {
    file: 'packages/core/src/session/commands.ts',
    entry: 'loadEvents',
    policy: 'skip-and-say',
    notice: 'skipped-list',
    why: '变异注入的幽灵条目：该文件实测无读入口，反向穷尽应当抓住它。',
  },
]`,
    tests: [守卫],
  },
  {
    name: 'M17 注册表·entry 改错（该文件的入口种类被写歪）',
    file: 'packages/core/src/session/corruption-policy.ts',
    from: `    file: 'packages/cli/src/ls.ts',
    entry: 'replayFile',`,
    to: `    file: 'packages/cli/src/ls.ts',
    entry: 'loadEvents',`,
    tests: [守卫],
  },
]

const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex')

// 只做锚点唯一性自检（不改盘）：`node .../mutation-harness.mjs --anchor-only`
if (process.argv.includes('--anchor-only')) {
  let ok = true
  for (const m of muts) {
    const 命中 = readFileSync(`${repo}/${m.file}`, 'utf8').split(m.from).length - 1
    if (命中 !== 1) ok = false
    console.log(`${命中 === 1 ? '✓' : '✗'} ${m.name}：命中 ${命中} 次`)
  }
  process.exit(ok ? 0 : 1)
}

/** 跑 vitest，**同时收 stdout 与 stderr**（见文件头 ④）；返回退出码、合并输出、变红的判据名。 */
function 跑(tests) {
  const args = process.argv.slice(2)
  const cmd = args.length > 0 ? `npx vitest run ${args.join(' ')}` : `npx vitest run ${tests.join(' ')}`
  let 退出码 = 0
  let 输出 = ''
  try {
    输出 = execSync(cmd, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (e) {
    退出码 = e.status ?? 1
    输出 = String(e.stdout ?? '') + String(e.stderr ?? '')
  }
  const 变红判据 = 输出
    .split('\n')
    .filter((l) => l.trimStart().startsWith('FAIL '))
    .map((l) => l.trimStart().replace(/^FAIL\s+/, '').trim())
  return { 退出码, 输出, 变红判据 }
}

// ── 0 号：基线自检 ────────────────────────────────────────────────────────────
const 目标 = [...new Set(muts.flatMap((m) => m.tests))]
const 基线 = 跑(目标)
const 基线跑过 = 目标.every((t) => 基线.输出.includes(t))
if (基线.退出码 !== 0 || !基线跑过) {
  console.log('✗ 基线未通过 —— 先修基线，再谈变异')
  console.log(`  退出码 ${基线.退出码}，目标测试跑过 ${基线跑过 ? '✓' : '✗'}`)
  console.log(基线.输出.split('\n').slice(-40).join('\n'))
  process.exit(2)
}
const 基线尾 = 基线.输出.split('\n').filter((l) => /Tests\s+\d/.test(l)).join(' | ')
console.log(`✓ 基线绿（${目标.join(' ')}）—— ${基线尾}`)
console.log(`  开始跑 ${muts.length} 条变异\n`)

let 全红 = true
const 备份 = []
const matrix = []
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
    const { 退出码, 输出, 变红判据 } = 跑(m.tests)
    copyFileSync(backup, path)
    writeFileSync(`${repo}/.scratch/g3-38-2026-10-10/mut-raw/${String(muts.indexOf(m) + 1).padStart(2, '0')}-${m.file.replaceAll('/', '_')}.raw.txt`, 输出)
    const 断言红 = 输出.includes('AssertionError')
    const 目标跑过 = m.tests.every((t) => 输出.includes(t))
    const 变红 = 退出码 !== 0
    const 还原一致 = 原始sha === sha(path)
    const 真红 = 变红 && 目标跑过 && 断言红
    if (!真红) 全红 = false
    const 计数 = (输出.split('\n').find((l) => /Tests\s+\d/.test(l)) ?? '').trim()
    console.log(
      `${真红 ? '✓' : '✗'} ${m.name}：退出码 ${退出码}，目标跑过 ${目标跑过 ? '✓' : '✗'}，`
      + `断言失败 ${断言红 ? '有' : '无'}，还原一致 ${还原一致 ? '✓' : '✗'}（${原始sha.slice(0, 8)}）  ${计数}`,
    )
    for (const c of 变红判据) console.log(`      ↳ 变红：${c}`)
    if (变红判据.length === 0 && 变红) console.log('      ↳ 变红：**取不到 FAIL 行**（看原始输出定性）')
    matrix.push({ name: m.name, 真红, 变红判据 })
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

console.log('\n════════ kill matrix（实测变红的判据）════════')
for (const row of matrix) {
  console.log(`${row.真红 ? '✓' : '✗'} ${row.name}`)
  for (const c of row.变红判据) console.log(`     ${c}`)
}
console.log(
  全红
    ? '\n全部变异真红（每条都让目标判据**以断言失败**变红）'
    : '\n有变异没到「真红」的标准——判据不灵、或变异没打到语义上，不许过',
)
process.exit(全红 ? 0 : 1)
