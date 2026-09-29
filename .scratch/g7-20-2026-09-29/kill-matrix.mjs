import { readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

/**
 * `G7-20`（token 计量与计价服务，合并 `G1-50` / `P1-28`）：变异验证（kill matrix）。
 *
 * 纪律（本仓）：每条变异必须 ①锚点**唯一**（先数命中数）②**真的红**（退出码 ≠ 0）
 * ③目标测试**真跑过**（有汇总行、failed ≥ 1）④失败是 **AssertionError**（不是编译错/加载错——
 * 那种红说明变异写坏了，不说明判据灵）。
 *
 * 跑法：node .scratch/g7-20-2026-09-29/kill-matrix.mjs
 */

const ROOT = '/Users/zhangzhi/Documents/myproject/daluo'
const P = {
  meter: `${ROOT}/packages/core/src/session/token-meter.ts`,
  env: `${ROOT}/packages/core/src/llm/env.ts`,
  userConfig: `${ROOT}/packages/core/src/session/user-config.ts`,
  server: `${ROOT}/packages/server/src/server.ts`,
  page: `${ROOT}/packages/server/src/ui/page.js`,
  usage: `${ROOT}/packages/cli/src/usage.ts`,
}
const T = {
  meter: 'packages/core/test/session/token-meter.test.ts',
  env: 'packages/core/test/llm/env.test.ts',
  provModels: 'packages/cli/test/provider-models.test.ts',
  server: 'packages/server/test/token-meter.test.ts',
  ui: 'packages/server/test/ui.test.ts',
  cli: 'packages/cli/test/usage.test.ts',
}

const MUTS = [
  {
    id: 'M1 有符号 delta 被夹到非负（Math.max 型）',
    file: 'meter', anchor: '    surfaceDeltaTokens: surfaceTokens - 锚点面价,',
    to: '    surfaceDeltaTokens: Math.max(0, surfaceTokens - 锚点面价),',
    target: 'meter', expect: /缩减必须带负号|负格|surfaceDeltaTokens/,
  },
  {
    id: 'M2 baseline.kind 写死 estimated（有实测也不认）',
    file: 'meter', anchor: "    baseline: { kind: 'usage', tokens: 锚点面价 },",
    to: "    baseline: { kind: 'estimated', tokens: 锚点面价 },",
    target: 'meter', expect: /有实测锚点|kind/,
  },
  {
    id: 'M3 totalTokens 丢掉实测精度（全量重估）',
    file: 'meter', anchor: '    totalTokens: account.tokens + overheadTokens,',
    to: '    totalTokens: surfaceTokens + overheadTokens,',
    target: 'meter', expect: /实测锚点 \+ 增量|totalTokens/,
  },
  {
    id: 'M4 surfaceTokens 取全量（丢掉 slice(1) 口径）',
    file: 'meter',
    anchor: '  const surfaceTokens = input.estimateChars(\n    input.messages.slice(1).reduce((sum, m) => sum + chatMessageChars(m), 0),\n  )',
    to: '  const surfaceTokens = input.estimateChars(\n    input.messages.reduce((sum, m) => sum + chatMessageChars(m), 0),\n  )',
    target: 'meter', expect: /差恰是静态开销|surfaceTokens/,
  },
  {
    id: 'M5 无锚点时 delta 不为 0',
    file: 'meter', anchor: '      surfaceDeltaTokens: 0,', to: '      surfaceDeltaTokens: -1,',
    target: 'meter', expect: /delta|估算/,
  },
  {
    id: 'M6 logRevision 不数消费的事件（estimated 分支写死 0）',
    file: 'meter', anchor: '      logRevision: input.events.length,', to: '      logRevision: 0,',
    target: 'meter', expect: /logRevision/,
  },
  {
    id: 'M7 读侧不守「首条恒 system」（老日志误排首条历史）',
    file: 'meter',
    anchor: "  const messages: ChatMessage[] = [{ role: 'system', content: system ?? '' }, ...history]",
    to: "  const messages: ChatMessage[] = system === undefined ? [...history] : [{ role: 'system', content: system }, ...history]",
    target: 'meter', expect: /老日志|slice\(1\)|表层/,
  },
  {
    id: 'M8 charsPerTokenOf 丢掉模型级优先',
    file: 'env', anchor: '  const perModel = config.charsPerTokenByModel?.[config.model]',
    to: '  const perModel = undefined as number | undefined',
    target: 'env', expect: /模型表命中/,
  },
  {
    id: 'M9 charsPerTokenOf 缺省改成 1（不是 4）',
    file: 'env', anchor: '  return perModel ?? config.charsPerToken ?? DEFAULT_CHARS_PER_TOKEN',
    to: '  return perModel ?? config.charsPerToken ?? 1',
    target: 'env', expect: /都没声明|缺省/,
  },
  {
    id: 'M10 normalizeCharsPerToken 不再设上限（65 也收）',
    file: 'userConfig', anchor: '  if (!Number.isFinite(n) || n <= 0 || n > 64) return undefined',
    to: '  if (!Number.isFinite(n) || n <= 0) return undefined',
    target: 'provModels', expect: /超上限|65|坏值/,
  },
  {
    id: 'M11 charsPerTokenForModel 不再排除关掉的模型',
    file: 'userConfig',
    anchor: "export function charsPerTokenForModel(provider: ProviderEntry | undefined, model: string | undefined): string | undefined {\n  if (provider === undefined) return undefined\n  const name = (model ?? '').trim()\n  if (name !== '') {\n    const hit = (provider.models ?? []).find((m) => m.name === name && m.enabled !== false)",
    to: "export function charsPerTokenForModel(provider: ProviderEntry | undefined, model: string | undefined): string | undefined {\n  if (provider === undefined) return undefined\n  const name = (model ?? '').trim()\n  if (name !== '') {\n    const hit = (provider.models ?? []).find((m) => m.name === name)",
    target: 'provModels', expect: /关掉的模型|不算数/,
  },
  {
    id: 'M12 /tokens 丢掉「会话不存在 ⇒ 404」',
    file: 'server',
    anchor: '        // 创建的会话」（那是流，UI 会在会话创建前订阅；快照读拿一个空账只会掩盖拼错的会话名）。\n        if (!existsSync(file)) return json(404, { error: `会话文件不存在：${name}` })',
    to: '        // 创建的会话」（那是流，UI 会在会话创建前订阅；快照读拿一个空账只会掩盖拼错的会话名）。\n        if (!existsSync(file)) return json(200, {})',
    target: 'server', expect: /404/,
  },
  {
    id: 'M13 UI chip 不再兜底快照（退回「没实测就不画」）',
    file: 'page', anchor: '    var used = ctxUsed !== null ? ctxUsed : snap', to: '    var used = ctxUsed',
    target: 'ui', expect: /分子优先实测、其次快照/,
  },
  {
    id: 'M14 UI 估算态不加 `~` 前缀',
    file: 'page', anchor: "    chip.textContent = '上下文 ' + (实测 ? '' : '~') + pct + '%'",
    to: "    chip.textContent = '上下文 ' + pct + '%'",
    target: 'ui', expect: /~.*只在估算时出现|实测文案/,
  },
  {
    id: 'M15 UI 换会话不清快照（上一个会话的估算带过来）',
    file: 'page', anchor: '    ctxSnap = null\n    ctxUsed = null; renderCtx()',
    to: '    ctxUsed = null; renderCtx()',
    target: 'ui', expect: /换会话清快照/,
  },
  {
    id: 'M16 daluo usage 不印「当前压力」一行',
    file: 'usage', anchor: '    if (r.tokens !== undefined) out.push(`  ${formatTokenMeasurement(r.tokens)}\\n`)',
    to: '    // 变异：不印当前压力',
    target: 'cli', expect: /当前压力/,
  },
]

const originals = {}
for (const k of Object.keys(P)) originals[k] = readFileSync(P[k], 'utf8')

function restoreAll() {
  for (const k of Object.keys(P)) writeFileSync(P[k], originals[k])
}

// 0 号：基线自检 —— 未变异先跑一遍目标测试。不绿 ⇒ 基线本就坏，后面每栏的「红」
// 分不清是判据抓住人还是基线坏（skill 硬纪律 3.9）。
{
  const t0 = spawnSync('npx', ['vitest', 'run', ...Object.values(T)], { cwd: ROOT, encoding: 'utf8' })
  const out0 = `${t0.stdout ?? ''}\n${t0.stderr ?? ''}`
  const line = out0.split('\n').filter((l) => /Test Files|Tests\s/.test(l)).join(' | ')
  console.log(`✓ 基线绿：exit=${t0.status} · ${line}\n`)
  if (t0.status !== 0) {
    console.log('✗ 基线不绿 —— 变异结果不可信，先修基线')
    process.exit(2)
  }
}

const rows = []
let failed = 0
for (const m of MUTS) {
  const path = P[m.file]
  const src = originals[m.file]
  const hits = src.split(m.anchor).length - 1
  if (hits !== 1) {
    rows.push({ id: m.id, verdict: `✗ 锚点不唯一（命中 ${hits} 次）` })
    failed++
    continue
  }
  writeFileSync(path, src.replace(m.anchor, m.to))
  const r = spawnSync('npx', ['vitest', 'run', T[m.target]], { cwd: ROOT, encoding: 'utf8' })
  restoreAll()
  const out = `${r.stdout ?? ''}\n${r.stderr ?? ''}`
  const summary = /Tests\s+(\d+) failed/.exec(out)
  const ran = out.includes('Test Files')
  const assertErr = out.includes('AssertionError')
  const marker = m.expect.test(out)
  const ok = r.status !== 0 && ran && summary !== null && Number(summary[1]) >= 1 && assertErr && marker
  if (!ok) failed++
  rows.push({
    id: m.id,
    verdict: ok ? '✓ 真红' : '✗ 不算真红',
    exit: r.status,
    summary: summary === null ? '（无 Tests 汇总行）' : `${summary[1]} failed`,
    assertErr,
    marker,
  })
  console.log(`${ok ? '✓' : '✗'} ${m.id} → exit=${r.status} · ${rows.at(-1).summary} · AssertionError=${assertErr} · 目标串=${marker}`)
}

console.log('\n=== kill matrix ===')
for (const r of rows) console.log(`${r.verdict}\t${r.id}\t(${r.summary ?? ''})`)
console.log(`\n合计 ${MUTS.length} 条，真红 ${MUTS.length - failed} 条，未真红 ${failed} 条`)

// 复原后再确认一次全绿（证明变异过程没把工作树改坏）
const back = spawnSync('npx', ['vitest', 'run', ...Object.values(T)], { cwd: ROOT, encoding: 'utf8' })
const backOut = `${back.stdout ?? ''}\n${back.stderr ?? ''}`
console.log(`\n=== 复原后复跑（六个目标文件）===\nexit=${back.status}`)
console.log(backOut.split('\n').filter((l) => /Test Files|Tests\s/.test(l)).join('\n'))

// 工作树必须与变异前逐字一致
let same = true
for (const k of Object.keys(P)) if (readFileSync(P[k], 'utf8') !== originals[k]) same = false
console.log(`\n工作树与变异前逐字一致: ${same}`)
process.exit(failed === 0 && back.status === 0 && same ? 0 : 1)
