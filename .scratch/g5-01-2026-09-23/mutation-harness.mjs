/**
 * G5-01 收口片的变异验证（用 skill 自带 `mutation-harness.mjs` 的同一套纪律，配置换成本片）。
 * 目标判据：packages/core/test/agent/subagent-worker-session.test.ts
 *
 * 「真红」= 退出码非 0 **且** 目标测试确实跑过 **且** 输出里有 `AssertionError`。
 */
import { copyFileSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'

const repo = process.cwd()
const 目标 = 'packages/core/test/agent/subagent-worker-session.test.ts'
const sub = 'packages/core/src/agent/tools/subagent.ts'
const run = 'packages/core/src/agent/runner.ts'

const muts = [
  {
    name: 'M1 子代理把**子会话全文**回父（「只回最终结果」被破坏）',
    file: sub,
    from: "        return { kind: 'success', output: result.reply + (await 收尾隔离()) }",
    to: "        return { kind: 'success', output: result.reply + (await 收尾隔离()) + '\\n' + (await import('node:fs')).readFileSync(logFile, 'utf8') }",
    tests: [目标],
  },
  {
    name: 'M2 子 run 继承 enableSubagent（单层防递归破 ⇒ 子工具面出现工厂工具）',
    file: run,
    from: '      this.run({\n        prompt,\n        sessionId: sessionId ?? `sub-${randomUUID()}`,\n        logFile,\n        // 子代理预算',
    to: '      this.run({\n        enableSubagent: input.enableSubagent,\n        prompt,\n        sessionId: sessionId ?? `sub-${randomUUID()}`,\n        logFile,\n        // 子代理预算',
    tests: [目标],
  },
  {
    name: 'M3 模型传的 tools 子集被静默忽略（「子代理工具面可收窄」被破坏）',
    file: sub,
    from: '        tools = named.length > 0 && deps.subagentTools ? deps.subagentTools.filter((t) => named.includes(t.name)) : deps.subagentTools',
    to: '        tools = deps.subagentTools',
    tests: [目标],
  },
  {
    name: 'M4 子代理继承**父的提示词**（「独立上下文窗口」被破坏）',
    file: run,
    from: '        prompt,\n        sessionId: sessionId ?? `sub-${randomUUID()}`,',
    to: '        prompt: `${input.prompt}\\n${prompt}`,\n        sessionId: sessionId ?? `sub-${randomUUID()}`,',
    tests: [目标],
  },
]

const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex')

function 跑(tests) {
  try {
    const out = execSync(`npx vitest run ${tests.join(' ')}`, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return { 退出码: 0, 输出: out }
  } catch (e) {
    return { 退出码: e.status ?? 1, 输出: String(e.stdout ?? '') + String(e.stderr ?? '') }
  }
}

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
console.log(全红 ? '\n全部变异真红' : '\n有变异没到「真红」的标准——不许过')
process.exit(全红 ? 0 : 1)
