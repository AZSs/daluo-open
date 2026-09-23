/** 单独复现 M3（子代理写进父会话日志），把完整输出打出来定性：崩了 / 超时 / 断言。 */
import { copyFileSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'

const repo = process.cwd()
const file = `${repo}/packages/core/src/agent/runner.ts`
const backup = `${file}.mutation-backup`
const from = '        logFile,\n        // 子代理预算（spec/budget.md）：缺省 maxTurns 200（对齐 claudecode forkSubagent.ts:65）'
const to = '        logFile: input.logFile,\n        // 子代理预算（spec/budget.md）：缺省 maxTurns 200（对齐 claudecode forkSubagent.ts:65）'

copyFileSync(file, backup)
try {
  const 文本 = readFileSync(file, 'utf8')
  writeFileSync(file, 文本.replace(from, to))
  try {
    const out = execSync('npx vitest run packages/core/test/agent/subagent-worker-session.test.ts', { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    console.log('退出码 0（没红）\n', out.slice(-3000))
  } catch (e) {
    console.log('退出码', e.status)
    console.log('===== 完整输出 =====')
    console.log(String(e.stdout ?? '') + String(e.stderr ?? ''))
  }
} finally {
  copyFileSync(backup, file)
  unlinkSync(backup)
  console.log('\n已还原')
}
