/**
 * S-06 变异验证（`spec/permission-provenance.md`）。
 *
 * 复制自 skill 的 `scripts/mutation-harness.mjs`（纪律与「真红」三条标准见那份文件的头注），
 * 本片两处**下片要记得**的具体化：
 * ①变异落点**横跨 core 与 server 两个包** ⇒ 每条变异**自带 tests**（共用一个全局目标会让
 *   server 那条变异在 core 的测试文件里跑，永远红不了也永远绿不了）；
 * ②UI 那两条判据是**词面**的（`ui.test.ts` 无 DOM 测试台，只能断言资源文件里含某段文本）
 *   ⇒ 针对它的变异**也落在源码文本上**——这是该判据的性质，不是变异偷懒。
 *
 * 用法：`node .scratch/s-06-2026-09-24/mutation-harness.mjs`
 */
import { copyFileSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'

const repo = process.cwd()
const 判据 = 'packages/core/test/agent/permission-provenance.test.ts'
const UI判据 = 'packages/server/test/ui.test.ts'

/** 每条：{ name, file（相对 repo）, from（唯一锚点）, to, tests: [相对路径] }。 */
const muts = [
  // ── A 组：来源怎么走上 wire（写侧） ────────────────────────────────────────────────
  {
    name: 'A1 通道落盘时丢掉 origin（事件不带来源）',
    file: 'packages/core/src/session/ask-channel.ts',
    from: `      // 来源（S-06）：同样是「请求方声明」——没声明就不带，别替它发明（父自己的询问就是没有来源）\n      ...(extra.origin !== undefined ? { origin: extra.origin } : {}),`,
    to: `      // 变异：事件不带来源`,
    tests: [判据],
  },
  {
    name: 'A2 askPermission 入口不把 request.origin 转进事件',
    file: 'packages/core/src/session/ask-channel.ts',
    from: `        ...(request_.origin !== undefined ? { origin: request_.origin } : {}),`,
    to: `        // 变异：入口不转 origin`,
    tests: [判据],
  },
  {
    name: 'A3 fold 不把 origin 投影进 pending（读侧丢来源）',
    file: 'packages/core/src/session/fold.ts',
    from: `          ...(event.origin !== undefined ? { origin: event.origin } : {}),`,
    to: `          // 变异：不投影 origin`,
    tests: [判据],
  },
  {
    name: 'A4 闭集放行表外 kind（ghost）',
    file: 'packages/core/src/session/event/schema.ts',
    from: `  kind: z.enum(['subagent', 'workflow-node', 'teammate']),`,
    to: `  kind: z.enum(['subagent', 'workflow-node', 'teammate', 'ghost']),`,
    tests: [判据],
  },

  // ── B 组：dispatch 的两次注入 ───────────────────────────────────────────────────
  {
    name: 'B1 dispatch 不注入 input.toolCallId（toolCallScoped 失效）',
    file: 'packages/core/src/agent/tool-dispatch.ts',
    from: `  const 带调用号 = registered?.toolCallScoped === true\n    ? { ...callInput, toolCallId: call.toolCallId }\n    : callInput`,
    to: `  const 带调用号 = callInput`,
    tests: [判据],
  },
  {
    name: 'B2 dispatch 不把 permissionOrigin 交给 ask 收口',
    file: 'packages/core/src/agent/tool-dispatch.ts',
    from: `      ...(permissionOrigin !== undefined ? { permissionOrigin } : {}),`,
    to: ``,
    tests: [判据],
  },

  // ── C 组：runner 的两条子运行分支 ──────────────────────────────────────────────
  {
    name: 'C1 runSubagent 不继承结构化权限通道（回到静默 fail-safe 拒）',
    file: 'packages/core/src/agent/runner.ts',
    from: `        ...(input.askUser ? { askUser: input.askUser } : {}),\n        ...(input.askPermission ? { askPermission: input.askPermission } : {}),`,
    to: `        ...(input.askUser ? { askUser: input.askUser } : {}),`,
    tests: [判据],
  },
  {
    name: 'C2 runSubagent 不补 childSessionId / parentSessionId（来源整段不外发）',
    file: 'packages/core/src/agent/runner.ts',
    from: `        ...(origin !== undefined\n          ? { permissionOrigin: { ...origin, childSessionId: 子会话, parentSessionId: input.sessionId } }\n          : {}),`,
    to: ``,
    tests: [判据],
  },
  {
    name: 'C3 peer 分支的 kind 写成 subagent（三类挤成一个名字）',
    file: 'packages/core/src/agent/runner.ts',
    from: `                kind: 'teammate',`,
    to: `                kind: 'subagent',`,
    tests: [判据],
  },

  // ── D 组：各派活工具给的来源 ───────────────────────────────────────────────────
  {
    name: 'D1 workflow node 的 kind 写成 subagent',
    file: 'packages/core/src/agent/tools/workflow.ts',
    from: `                kind: 'workflow-node',`,
    to: `                kind: 'subagent',`,
    tests: [判据],
  },
  {
    name: 'D2 subagent 的 agentId 不指向子运行身份',
    file: 'packages/core/src/agent/tools/subagent.ts',
    from: `        agentId: subagentId, // 子运行的身份（与它的 sessionId 同值——runner 那层把两者钉在一处）`,
    to: `        agentId: 'mutated',`,
    tests: [判据],
  },
  {
    name: 'D3 subagent 工具不给子运行 origin',
    file: 'packages/core/src/agent/tools/subagent.ts',
    from: `          ...(隔离路径 !== undefined ? { cwd: 隔离路径 } : {}),\n          ...角色传参,\n          origin,\n        })`,
    to: `          ...(隔离路径 !== undefined ? { cwd: 隔离路径 } : {}),\n          ...角色传参,\n        })`,
    tests: [判据],
  },
  {
    name: 'D4 spawn_teammate 不传 parentToolCallId',
    file: 'packages/core/src/agent/team/tools.ts',
    from: `          { caller, ...本次调用(input) },`,
    to: `          { caller },`,
    tests: [判据],
  },
  {
    name: 'D5 wake_member 不传 parentToolCallId（唤醒与首次 spawn 分不开）',
    file: 'packages/core/src/agent/team/tools.ts',
    from: `          { ...本次调用(input) },`,
    to: `          {}`,
    tests: [判据],
  },

  // ── E 组：team service 的按位透传（既有纪律：不能用条件展开拼位置参数） ───────────
  {
    name: 'E1 runMember 不把 parentToolCallId 按位传给 spawnPeer',
    file: 'packages/core/src/agent/team/service.ts',
    from: `      const reply = await this.spawnPeer(input.name, input.prompt, context, input.model, signal, kind, parentToolCallId)`,
    to: `      const reply = await this.spawnPeer(input.name, input.prompt, context, input.model, signal, kind)`,
    tests: [判据],
  },
  {
    name: 'E2 runMemberWithAbort 不透传 parentToolCallId',
    file: 'packages/core/src/agent/team/service.ts',
    from: `      return await this.runMember(input, description, context, kind, memberId, controller.signal, parentToolCallId)`,
    to: `      return await this.runMember(input, description, context, kind, memberId, controller.signal)`,
    tests: [判据],
  },

  // ── F 组：真消费方（UI）——词面判据，故变异也落在源码文本上 ────────────────────────
  {
    name: 'F1 页面调用处不把 ev.origin 传进 showAsk',
    file: 'packages/server/src/ui/page.js',
    from: `return showAsk(ev.id, ev.question, ev.permissionOptions, ev.input, ev.riskLevel, ev.origin)`,
    to: `return showAsk(ev.id, ev.question, ev.permissionOptions, ev.input, ev.riskLevel)`,
    tests: [UI判据],
  },
]

const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex')

function 跑(tests) {
  const cmd = `npx vitest run ${tests.join(' ')}`
  try {
    const out = execSync(cmd, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return { 退出码: 0, 输出: out }
  } catch (e) {
    return { 退出码: e.status ?? 1, 输出: String(e.stdout ?? '') + String(e.stderr ?? '') }
  }
}

// ── 0 号：基线自检（未变异必须绿）────────────────────────────────────────────────
const 目标 = [...new Set(muts.flatMap((m) => m.tests))]
const 基线 = 跑(目标)
const 基线跑过 = 目标.every((t) => 基线.输出.includes(t))
if (基线.退出码 !== 0 || !基线跑过) {
  console.log('✗ 基线未通过 —— 先修基线，再谈变异')
  console.log(`  退出码 ${基线.退出码}，目标测试跑过 ${基线跑过 ? '✓' : '✗'}`)
  console.log(基线.输出.split('\n').slice(-40).join('\n'))
  process.exit(2)
}
console.log(`✓ 基线绿（${目标.join(' ')}）——开始跑 ${muts.length} 条变异\n`)

let 全红 = true
const 备份 = []
const 实测 = []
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
      console.log(`✗ ${m.name}: 锚点命中 ${命中} 次（必须恰好 1 次）——**脚本自身失败**，须与「判据不灵」区分开`)
      全红 = false
      copyFileSync(backup, path)
      实测.push({ name: m.name, 打死: [], 脚本失败: true })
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
    // 实际打死的判据名（从输出里抠 `× <路径> > <标题>` 行）——kill matrix 要实测，不凭印象
    const 打死 = [...输出.matchAll(/× .*?> (.*?)(?:\s+\d+ms)?$/gm)].map((x) => x[1].trim())
    实测.push({ name: m.name, 打死, 真红 })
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

console.log('\n── kill matrix（实测，从输出里抠出来的判据名）──')
for (const r of 实测) {
  console.log(`  ${r.脚本失败 ? '⚠' : r.真红 ? '✓' : '✗'} ${r.name}\n      打死 ${r.打死.length} 条：${[...new Set(r.打死)].join(' | ') || '（无）'}`)
}
console.log(
  全红
    ? '\n全部变异真红（每条都让目标判据**以断言失败**变红）'
    : '\n有变异没到「真红」的标准——判据不灵、或变异没打到语义上（崩出来的红不算），不许过',
)
process.exit(全红 ? 0 : 1)
