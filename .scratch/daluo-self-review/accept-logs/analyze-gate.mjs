#!/usr/bin/env node
/**
 * 用**真实闸代码**复核一份会话日志：完成契约各判据 + 关键 seq 关系。
 * 用法：node analyze-gate.mjs <会话日志.jsonl>
 * 为什么要它：真跑收尾的「完成未被确认」是**结论**，得能回到事件序里看它为什么成立——
 * 否则只能靠肉眼读控制台猜（我猜错过一次，见 spec/a2-plan-goal.md 的「撤回」节）。
 */
import { readFileSync } from 'node:fs'
const CG = '/Users/zhangzhi/Documents/myproject/daluo/packages/core/src/session/scheduler/steps/completion-guard.ts'
const { inspectVerification, independentVerificationPassed, inspectCompletion, isVerificationCommand } = await import(CG)
const events = readFileSync(process.argv[2], 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
const tools = { mutationTools: ['write_file', 'edit', 'multiedit'], bashTool: 'bash', verifyTool: 'verify_work', requireIndependent: true }
const calls = new Map()
for (const e of events) if (e.type === 'message/assistant') for (const p of e.content) if (p.type === 'tool-call') calls.set(p.toolCallId, p)
let lastMutation = -1
const cmds = []
for (const e of events) {
  if (e.type !== 'tool/result') continue
  const c = calls.get(e.toolCallId)
  if (!c) continue
  const failed = typeof e.output === 'object' && e.output !== null && 'error' in e.output
  if (failed) continue
  if (tools.mutationTools.includes(c.toolName) && typeof c.input?.path === 'string' && !/\.(md|mdx|txt|rst|adoc)$/i.test(c.input.path)) lastMutation = e.seq
  if (c.toolName === 'bash' && typeof c.input?.command === 'string') cmds.push({ seq: e.seq, command: c.input.command, match: isVerificationCommand(c.input.command) })
}
const v = inspectVerification(events, tools)
const c = inspectCompletion({ events, goal: undefined, planMode: false, verification: tools, actionTools: ['edit', 'bash', 'verify_work'] })
console.log('日志:', process.argv[2].split('/').pop(), '| 事件', events.length)
console.log('  最后一次非文档改动 seq:', lastMutation)
console.log('  最后一次匹配模式表的命令:', (() => { const m = cmds.filter((x) => x.match).pop(); return m ? `seq ${m.seq} ← ${m.command.slice(0, 50)}` : '无' })())
console.log('  verify/verdict seq:', events.filter((e) => e.type === 'verify/verdict').map((e) => `${e.seq}(${e.verdict}${e.reused ? ',reused' : ''})`).join(' ') || '无')
console.log('  → verifiedBy:', v.verifiedBy ? String(v.verifiedBy).slice(0, 60) : 'undefined')
console.log('  → 独立验证通过:', independentVerificationPassed(events, tools))
console.log('  → 判据:', JSON.stringify({ verificationMissing: c.verificationMissing, independentMissing: c.independentMissing, goalActive: c.goalActive, declarationMissing: c.declarationMissing }))
