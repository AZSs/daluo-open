/**
 * 变异验证脚手架（daluo 仓库纪律：规则必红过）——本片 = `G7-03` 请求体生成参数。
 *
 * 用法：`node .scratch/g7-03-2026-09-28/mutation-harness.mjs`
 *
 * 纪律（模板同 `~/.workbuddy/skills/daluo-landing-slice/scripts/mutation-harness.mjs`）：
 * ①锚点必须**唯一**（≠1 报「脚本自身失败」，与「判据不灵」区分开）；
 * ②还原用备份文件覆盖；③还原后比 sha256；
 * ④必须同时收 stderr（vitest 断言错走 stderr）；
 * ⑤「真红」三条同时成立：退出码非 0 **且**目标测试跑过 **且** 有 `AssertionError`；
 * ⑥变异要打到语义上（为造红把代码搞崩不算）；⑦跑完清 `*.mutation-backup`。
 * 0 号基线自检：未变异必须绿，否则 exit 2。
 */
import { copyFileSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'

const repo = process.cwd()

const GEN = 'packages/core/src/llm/client.ts'
const ENV = 'packages/core/src/llm/env.ts'
const REQ = 'packages/core/src/agent/request-step.ts'
const GUA = 'packages/core/src/agent/guardian.ts'
const T = ['packages/core/test/llm/generation.test.ts']

/** 每条：{ name, file（相对 repo）, from（唯一锚点）, to, tests: [相对路径] }。 */
const muts = [
  {
    name: 'M1 真值判断吞掉 temperature: 0（0 被当成「没设」）',
    file: GEN,
    from: '    ...(params.temperature !== undefined ? { temperature: params.temperature } : {}),',
    to: '    ...(params.temperature ? { temperature: params.temperature } : {}),',
    tests: T,
  },
  {
    name: 'M2 没设参数时也往体里塞键（写 null 占位）',
    file: GEN,
    from: '  if (params === undefined) return {}',
    to: '  if (params === undefined) return { temperature: null }',
    tests: T,
  },
  {
    name: 'M3 逐键合并 → 整对象替换（调用级一给，配置级的键就没了）',
    file: GEN,
    from: '  if (call === undefined && fromConfig === undefined) return undefined',
    to: '  if (call !== undefined) return call',
    tests: T,
  },
  {
    name: 'M4 覆盖顺序反：配置级压过调用级',
    file: GEN,
    from: '  const temperature = call?.temperature ?? fromConfig?.temperature',
    to: '  const temperature = fromConfig?.temperature ?? call?.temperature',
    tests: T,
  },
  {
    name: 'M5 配置级 generation 完全不生效',
    file: GEN,
    from: '          ...generationBodyKeys(mergeGeneration(options, this.config.generation)),',
    to: '          ...generationBodyKeys(mergeGeneration(options, undefined)),',
    tests: T,
  },
  {
    name: 'M6 withConfig 派生时把 generation 丢掉',
    file: GEN,
    from: '    return new LlmClient({ ...this.config, ...patch }, this.doFetch, this.timeoutMs, {',
    to: '    return new LlmClient({ ...this.config, ...patch, generation: undefined }, this.doFetch, this.timeoutMs, {',
    tests: T,
  },
  {
    name: 'M7 压缩摘要不带 toolChoice（退回「只靠指令约束」）',
    file: REQ,
    from: "                toolChoice: 'none',\n",
    to: '',
    tests: T,
  },
  {
    name: 'M8 guardian 审查不带 temperature: 0（安全门回到不可复现）',
    file: GUA,
    from: "reviewPrompt(toolName, input) }], { temperature: 0 })",
    to: 'reviewPrompt(toolName, input) }])',
    tests: T,
  },
  {
    name: 'M9 env 的 DALUO_LLM_MAX_TOKENS 不解析',
    file: ENV,
    from: '  if (env.DALUO_LLM_MAX_TOKENS !== undefined) generation.maxTokens = env.DALUO_LLM_MAX_TOKENS',
    to: '  // （变异：不解析 maxTokens）',
    tests: T,
  },
  {
    name: 'M10 env 无条件写 generation（缺省也写出空对象）',
    file: ENV,
    from: '  if (Object.keys(generation).length > 0) out.generation = generation',
    to: '  out.generation = generation',
    tests: T,
  },
  {
    name: 'M11 env 非法温度放行（去掉 [0,2] 边界）',
    file: ENV,
    from: "  DALUO_LLM_TEMPERATURE: z.coerce.number().min(0).max(2).optional(),",
    to: '  DALUO_LLM_TEMPERATURE: z.coerce.number().optional(),',
    tests: T,
  },
  {
    name: 'M12 线上键名写错（tool_choice → tools_choice）',
    file: GEN,
    from: '    ...(params.toolChoice !== undefined ? { tool_choice: params.toolChoice } : {}),',
    to: '    ...(params.toolChoice !== undefined ? { tools_choice: params.toolChoice } : {}),',
    tests: T,
  },
  {
    name: 'M13 流式路径不带生成参数（只有非流式生效）',
    file: GEN,
    from: '          ...generationBodyKeys(mergeGeneration(options, this.config.generation)),',
    to: '          ...(options.stream ? {} : generationBodyKeys(mergeGeneration(options, this.config.generation))),',
    tests: T,
  },
  {
    name: 'M14 顺手给压缩摘要硬编码 maxTokens（关键路径被截断风险）',
    file: REQ,
    from: "                toolChoice: 'none',\n",
    to: "                toolChoice: 'none',\n                maxTokens: 4096,\n",
    tests: T,
  },
  {
    name: 'M15 两侧都没给时也发一份「默认口味」（主循环被带偏）',
    file: GEN,
    // ⚠️ 第一版把锚点放在 `if (call === undefined && fromConfig === undefined) return undefined` 上 ⇒ **0 红**。
    // 那不是判据不灵，是**变异无效**：`fetchOnce` 传进来的 `options` 永远是个对象（哪怕 `{}`），
    // 所以那条分支在唯一调用点上**不可达**。改打到**可达**的那句（合并结果为空时的返回值）。
    from: '  return Object.keys(out).length > 0 ? out : undefined',
    to: '  return Object.keys(out).length > 0 ? out : { temperature: 0.7 }',
    tests: T,
  },
]

const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex')

function 跑(tests) {
  const args = process.argv.slice(2)
  const cmd = args.length > 0 ? `npx vitest run ${args.join(' ')}` : `npx vitest run ${tests.join(' ')}`
  try {
    const out = execSync(cmd, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return { 退出码: 0, 输出: out }
  } catch (e) {
    return { 退出码: e.status ?? 1, 输出: String(e.stdout ?? '') + String(e.stderr ?? '') }
  }
}

// ── 0 号：基线自检 ────────────────────────────────────────────────────────────────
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
console.log(
  全红
    ? '\n全部变异真红（每条都让目标判据**以断言失败**变红）'
    : '\n有变异没到「真红」的标准——判据不灵、或变异没打到语义上（崩出来的红不算），不许过',
)
process.exit(全红 ? 0 : 1)
