import { readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

/**
 * `G7-10` 接入前探测：变异验证（kill matrix）。
 *
 * 纪律（本仓）：每条变异必须 ①锚点**唯一**（先数命中数）②**真的红**（退出码 ≠ 0）
 * ③目标测试**真跑过**（有汇总行、failed ≥ 1）④失败是 **AssertionError**（不是编译错/加载错——
 * 那种红说明变异写坏了，不说明判据灵）。
 *
 * 跑法：node .scratch/g7-10-2026-09-28/kill-matrix.mjs
 */

const ROOT = '/Users/zhangzhi/Documents/myproject/daluo'
const P = {
  probe: `${ROOT}/packages/core/src/llm/probe.ts`,
  server: `${ROOT}/packages/server/src/server.ts`,
  page: `${ROOT}/packages/server/src/ui/page.js`,
}
const T = {
  core: 'packages/core/test/llm/probe.test.ts',
  ui: 'packages/server/test/ui.test.ts',
  metrics: 'packages/server/test/ui-dsh-metrics.test.ts',
}

const MUTS = [
  {
    id: 'M1 最小补全的 max_tokens 改大',
    file: 'probe', anchor: 'const PROBE_MAX_TOKENS = 8', to: 'const PROBE_MAX_TOKENS = 4096',
    target: 'core', expect: /max_tokens/,
  },
  {
    id: 'M2 视觉档不真带图（只带文字）',
    file: 'probe',
    anchor: "    { type: 'image_url', image_url: { url: VISION_PROBE_IMAGE_DATA_URI } },",
    to: "    { type: 'text', text: '变异：图没了' },",
    target: 'core', expect: /内置图|base64|image_url/,
  },
  {
    id: 'M3 型号优先级反转（清单第一个盖过点名）',
    file: 'probe', anchor: 'const 型号 = options.model ?? models[0]', to: 'const 型号 = models[0] ?? options.model',
    target: 'core', expect: /指定型号|点名/,
  },
  {
    id: 'M4 404 的人话拿掉 /v1 路径指引',
    file: 'probe', anchor: '路径可能不对：baseUrl 是不是少了 /v1?（也可能这个型号名不存在）', to: '路径可能不对',
    target: 'core', expect: /404|\/v1/,
  },
  {
    id: 'M5 视觉真测失败时不再如实说「测过」',
    file: 'probe',
    anchor: `    if (视觉) {
      report.visionTested = true
      report.visionGroundTruth = VISION_PROBE_GROUND_TRUTH
    }
    errors.push(`,
    to: `    if (视觉) {
      report.visionGroundTruth = VISION_PROBE_GROUND_TRUTH
    }
    errors.push(`,
    target: 'core', expect: /visionTested|失败不带/,
  },
  {
    id: 'M6 清单失败升级为致命（不再降级）',
    file: 'probe',
    anchor: `    errors.push(\`列模型失败：\${人话(err, 清单截止.到点了(), options.timeoutMs)}\`)
  } finally {`,
    to: `    errors.push(\`列模型失败：\${人话(err, 清单截止.到点了(), options.timeoutMs)}\`)
    return report
  } finally {`,
    target: 'core', expect: /降级|completionOk/,
  },
  {
    id: 'M7 视觉档的 max_tokens 不放宽（仍 8）',
    file: 'probe', anchor: 'const VISION_PROBE_MAX_TOKENS = 100', to: 'const VISION_PROBE_MAX_TOKENS = 8',
    target: 'core', expect: /100/,
  },
  {
    id: 'M8 路由把 ok 退回「只列得出模型就算通」',
    file: 'server', anchor: 'ok: report.modelsOk && report.completionOk', to: 'ok: report.modelsOk',
    target: 'ui', expect: /才算通|只列得出模型/,
  },
  {
    id: 'M9 路由丢掉「提供方声明的型号 / 首个启用」这两档',
    file: 'server',
    anchor: "            ?? (byId?.model !== undefined && byId.model !== '' ? byId.model : (byId?.models ?? []).find((m) => m.enabled !== false)?.name)",
    to: '            ?? undefined',
    target: 'ui', expect: /声明的型号|首个启用/,
  },
  {
    id: 'M10 设置页把「补全哪个型号」从分解显示里拿掉',
    file: 'page', anchor: "'补全通 ' + j.probedModel", to: "'补全 '",
    target: 'metrics', expect: /补全要说是哪个型号|probedModel/,
  },
]

const originals = {}
for (const k of Object.keys(P)) originals[k] = readFileSync(P[k], 'utf8')

function restoreAll() {
  for (const k of Object.keys(P)) writeFileSync(P[k], originals[k])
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
  const ok = r.status !== 0 && ran && summary !== null && Number(summary[1]) >= 1 && assertErr
  if (!ok) failed++
  rows.push({
    id: m.id,
    verdict: ok ? '✓ 真红' : '✗ 不算真红',
    exit: r.status,
    summary: summary === null ? '（无 Tests 汇总行）' : `${summary[1]} failed`,
    assertErr,
  })
  console.log(`${ok ? '✓' : '✗'} ${m.id} → exit=${r.status} · ${rows.at(-1).summary} · AssertionError=${assertErr}`)
}

console.log('\n=== kill matrix ===')
for (const r of rows) console.log(`${r.verdict}\t${r.id}\t(${r.summary ?? ''})`)
console.log(`\n合计 ${MUTS.length} 条，真红 ${MUTS.length - failed} 条，未真红 ${failed} 条`)

// 复原后再确认一次全绿（证明变异过程没把工作树改坏）
const back = spawnSync('npx', ['vitest', 'run', T.core, T.metrics], { cwd: ROOT, encoding: 'utf8' })
const backOut = `${back.stdout ?? ''}\n${back.stderr ?? ''}`
console.log(`\n=== 复原后复跑（core probe + ui-dsh-metrics）===\nexit=${back.status}`)
console.log(backOut.split('\n').filter((l) => /Test Files|Tests\s/.test(l)).join('\n'))

// 工作树必须与变异前逐字一致
let same = true
for (const k of Object.keys(P)) if (readFileSync(P[k], 'utf8') !== originals[k]) same = false
console.log(`\n工作树与变异前逐字一致: ${same}`)
process.exit(failed === 0 && back.status === 0 && same ? 0 : 1)
