// R9 活体验收：**真模型** + 真 runner，验"具名角色这条路端到端跑得通"。
// 环境同仓库口径：DALUO_LLM_BASE_URL=http://127.0.0.1:15721 DALUO_LLM_API_KEY=local DALUO_LLM_MODEL=deepseek-flash
//
// 判据取**落盘的东西**（事件日志 = 唯一真相）：start/report 成对、子代理真读到文件、无工具报错、
// 主回复带回内容。
//
// **本脚本查不到、也不假装查过的两件事**：
// ① persona 进没进子代理的**请求**——由装配层判据（`subagent-roles-wiring.test.ts`）从**请求体**钉住；
//    活体看不见它，因为 `extraSystem` 是**动态 context 注入**（per-request，本来就不落日志，与 REFERENCE_PROMPT 同款）。
// ② 角色的 model 换没换——同理只在请求体里可见（`subagent/start` 没有 model 字段，见 spec 的 Out of Scope）。
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../packages/core/src/agent/runner.ts'
import { readFileTool } from '../../packages/core/src/agent/tools/index.ts'
import { SUBAGENTS_DIR } from '../../packages/core/src/agent/async-agent.ts'
import { LlmClient } from '../../packages/core/src/llm/client.ts'
import { EventLog } from '../../packages/core/src/session/event-log.ts'

const dir = await mkdtemp(join(tmpdir(), 'daluo-r9-live-'))
const 目标 = join(dir, 'evidence.log')
await writeFile(目标, 'FIRST-LINE-MARKER\n第二行\n第三行\n', 'utf8')

const llm = new LlmClient({
  baseUrl: process.env.DALUO_LLM_BASE_URL ?? 'http://127.0.0.1:15721',
  apiKey: process.env.DALUO_LLM_API_KEY ?? 'local',
  model: process.env.DALUO_LLM_MODEL ?? 'deepseek-flash',
})

const 汇总 = []
const 记 = (ok, 名, 附 = '') => { console.log(`${ok ? '✓' : '✗'} ${名}${附 ? '  ' + 附 : ''}`); 汇总.push(ok) }

const logFile = join(dir, 'main.jsonl')
const runner = new AgentRunner()
const result = await runner.run({
  prompt: `用 subagent 工具派一个子代理（role=reader）去读文件 ${目标}，让它回报第一行；你只要把它回报的第一行原样转述给我，不要自己读文件。`,
  sessionId: 'r9-live',
  logFile,
  llm,
  decision: new Context(),
  // 装配目录：只有 read_file（角色白名单必须落在这个目录里）
  tools: [readFileTool],
  enableSubagent: true,
  subagentRoles: [
    { name: 'reader', persona: '你是只读取证者：只读文件、给结论，绝不修改任何东西。', tools: ['read_file'], model: 'deepseek-flash' },
  ],
  requireGoalCompletion: false,
  requireIndependentVerification: false,
})
console.log(`主回复：${JSON.stringify(result.reply?.slice(0, 160))}`)

const 事件 = (await EventLog.restore(logFile)).snapshot()
const start = 事件.find((e) => e.type === 'subagent/start')
const report = 事件.find((e) => e.type === 'subagent/report')
记(start !== undefined && report !== undefined, '主日志里 subagent/start + report 成对（真的派了子代理）')

if (start?.type === 'subagent/start') {
  const 子log = await EventLog.restore(join(SUBAGENTS_DIR, `${start.subagentId}.jsonl`))
  const 子文本 = 子log.snapshot().map((e) => JSON.stringify(e)).join('\n')
  记(子文本.includes('FIRST-LINE-MARKER'), '子代理**真的读到了**文件（角色白名单里的 read_file 跑通）')
  记(!子文本.includes('"kind":"error"'), '子会话里没有工具报错（那套白名单工具够它干活）')
  记(!子文本.includes('未注册工具'), '子会话里没有「未注册工具」（它没去够白名单外的东西）')
}
记(typeof result.reply === 'string' && result.reply.includes('FIRST-LINE-MARKER'), '主回复把子代理读到的内容带回来了')

console.log('\n（如实说明：persona 与 model 换没换**只在请求体里可见**——由装配层判据钉住，本活体脚本不覆盖）')
await rm(dir, { recursive: true, force: true })
console.log(`\n${汇总.every(Boolean) ? '全部通过' : '有失败'}：${汇总.filter(Boolean).length}/${汇总.length}`)
process.exit(汇总.every(Boolean) ? 0 : 1)
