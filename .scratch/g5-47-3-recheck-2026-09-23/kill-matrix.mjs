/**
 * kill matrix 核验（一次性，跑完可删）：对每条变异打印**实际变红的那几条判据**，
 * 用来核对 harness 头注释里写的 kill matrix 是不是真的（不靠猜）。
 */
import { copyFileSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'

const repo = process.cwd()
const 目标清单 = ["packages/core/test/agent/workflow-recheck-gate.test.ts"]
const 目标 = 目标清单[0]
const 源码 = readFileSync(`${repo}/.scratch/g5-47-3-recheck-2026-09-23/mutation-harness.mjs`, 'utf8')
const mutsBlock = 源码.slice(源码.indexOf('const muts = ['), 源码.indexOf('const sha = (f)'))

const 跑 = (tests) => {
  try {
    return { 退出码: 0, 输出: execSync(`npx vitest run ${tests}`, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }
  } catch (e) {
    return { 退出码: e.status ?? 1, 输出: String(e.stdout ?? '') + String(e.stderr ?? '') }
  }
}

// 从 harness 源码里抠出 muts 数组（用同一份定义，避免两处漂移）
const muts = new Function("目标", `${mutsBlock}; return muts`)(目标清单)

for (const m of muts) {
  const path = `${repo}/${m.file}`
  const backup = `${path}.killmx-backup`
  copyFileSync(path, backup)
  const 文本 = readFileSync(path, 'utf8')
  if (文本.split(m.from).length - 1 !== 1) {
    console.log(`✗ ${m.name}: 锚点不唯一`)
    copyFileSync(backup, path)
    unlinkSync(backup)
    continue
  }
  writeFileSync(path, 文本.replace(m.from, m.to))
  const { 输出 } = 跑(目标)
  copyFileSync(backup, path)
  unlinkSync(backup)
  const 死掉的 = [...输出.matchAll(/^\s+×\s+(.+?)\s+\d+ms$/gm)].map((x) => x[1].replace(/^workflow node 交付复现门（真 AgentRunner \+ 真 bash 工具） > /, ''))
  const 唯一 = [...new Set(死掉的)]
  console.log(`\n${m.name.split('⇒')[0].trim()}\n  → 打死：${唯一.length === 0 ? '(没抓到测试名)' : 唯一.join(' ｜ ')}`)
}
