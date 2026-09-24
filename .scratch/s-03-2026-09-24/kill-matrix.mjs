#!/usr/bin/env node
/**
 * kill matrix **实测核对**（S-03，2026-09-24）——一次性脚本，留档。
 * 对 harness 里每条变异：打上 → 跑它自己的目标测试 → 从输出抠出**实际变红的判据名** → 逐字节还原。
 * 「声明的 kill matrix」与「实测的」不符时，以实测为准并改写 harness 注释（09-23 复现门片的教训：
 * 「一律判死」型变异会连带打死所有「应当通过」的判据——那是变异的性质，不是判据不灵）。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const 仓 = join(dirname(fileURLToPath(import.meta.url)), '../..')
const harnessSrc = readFileSync(join(仓, '.scratch/s-03-2026-09-24/mutation-harness.mjs'), 'utf8')

// 从 harness 源码里抠 muts 数组（用同一份定义，避免两处漂移）；core判据/ui判据 由本文件提供绑定
const core判据 = ['packages/core/test/agent/permission-risk-level.test.ts', 'packages/core/test/agent/permission-options.test.ts']
const ui判据 = ['packages/server/test/ui.test.ts']
const mutsBlock = harnessSrc.slice(harnessSrc.indexOf('const muts = ['), harnessSrc.indexOf('/** 跑一批测试文件'))
const muts = new Function('core判据', 'ui判据', `${mutsBlock}; return muts`)(core判据, ui判据)

function run(文件们) {
  try {
    const out = execFileSync('npx', ['vitest', 'run', ...文件们], { cwd: 仓, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return { code: 0, out }
  } catch (e) {
    return { code: e.status ?? 1, out: `${e.stdout ?? ''}\n${e.stderr ?? ''}` }
  }
}

for (const m of muts) {
  const path = join(仓, m.file)
  const src = readFileSync(path, 'utf8')
  const 备份 = `${path}.killmx-backup`
  writeFileSync(备份, src)
  writeFileSync(path, src.replace(m.find, m.replace))
  try {
    const { out } = run(m.目标)
    // vitest 的失败行形如「✓/× 文件 > describe > it」或「FAIL 」；抠 × 开头的用例行
    const 红了 = [...new Set(out.split('\n')
      .filter((l) => /^\s*×/.test(l))
      .map((l) => l.replace(/^\s*×\s*/, '').replace(/\s+\d+ms$/, '').trim()))]
    console.log(`\n${m.name}\n  → 打死 ${红了.length} 条：${红了.join(' ｜ ')}`)
  } finally {
    writeFileSync(path, readFileSync(备份, 'utf8'))
    execFileSync('rm', [备份])
  }
}
