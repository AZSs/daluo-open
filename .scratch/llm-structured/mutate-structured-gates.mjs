// 变异验证：R12（结构化输出）的每道门都要能被违反样本打红（本仓硬要求「闸必红过」）。
import { readFileSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'

const STRUCT = 'packages/core/src/llm/structured.ts'
const GUARD = 'packages/core/src/agent/guardian.ts'
const MEM = 'packages/core/src/agent/auto-memory.ts'
const 文件 = [STRUCT, GUARD, MEM]
const 原 = Object.fromEntries(文件.map((f) => [f, readFileSync(f, 'utf8')]))

const 换 = (找, 换为) => (s) => {
  if (!s.includes(找)) throw new Error(`锚点没找到：${找.slice(0, 70)}`)
  return s.replace(找, 换为)
}

const 结构测 = 'packages/core/test/llm/structured.test.ts'
const 守卫测 = 'packages/core/test/agent/guardian.test.ts'
const 记忆测 = 'packages/core/test/agent/auto-memory.test.ts'

const 变异 = [
  { 名: 'R12①`json` 变体的围栏不再剥（留着字面 json ⇒ 解析必败）', 文件: STRUCT, 测: 结构测, 改: 换("replace(/```json/gi, '')", "replace(/```jsonX/gi, '')") },
  { 名: 'R12②裸 ``` 围栏不再剥', 文件: STRUCT, 测: 结构测, 改: 换("    .replace(/```/g, '')", "    .replace(/```X/g, '')") },
  { 名: 'R12③**根本不校验**（safeParse 换成无条件成功）', 文件: STRUCT, 测: 结构测, 改: 换('  const 验 = schema.safeParse(raw)', '  const 验 = { success: true as const, data: raw as T }') },
  { 名: 'R12④校验失败**抛错**（跑在请求路径上的东西把"模型没说人话"变成 500）', 文件: STRUCT, 测: 结构测, 改: 换('  if (!验.success) return { ok: false, 原因: `schema 不符（${describeIssues(验.error.issues)}）`, 原文: snippet(text) }', "  if (!验.success) throw new Error('schema 不符')") },
  { 名: 'R12⑤原因里的原文不截断（几千字模型输出整段进日志）', 文件: STRUCT, 测: 结构测, 改: 换('  return one.length <= SNIPPET_MAX ? one : `${one.slice(0, SNIPPET_MAX)}…`', '  return one') },
  { 名: 'R12⑥**不重试**（总次数恒 1）', 文件: STRUCT, 测: 结构测, 改: 换('  const 总次数 = 1 + Math.max(0, opts.retries ?? 1)', '  const 总次数 = 1') },
  { 名: 'R12⑦重试时**不带纠正消息**（只重发同一请求 = 赌随机性）', 文件: STRUCT, 测: 结构测, 改: 换("            { role: 'assistant', content: 上次全文 },", '') },
  { 名: 'R12⑧失败**回 undefined** 而不是抛 typed error', 文件: STRUCT, 测: 结构测, 改: 换('  throw new LlmStructuredError(上次原因, 上次原文, 总次数)', '  return undefined as never') },
  { 名: 'R12⑨guardian 的枚举降级成任意字符串（**fail-open 复活**）★', 文件: GUARD, 测: 守卫测, 改: 换("  outcome: z.enum(['approve', 'deny', 'review']),", '  outcome: z.string(),') },
  { 名: 'R12⑩guardian 解析失败回 **approve**（安全闸放行）★', 文件: GUARD, 测: 守卫测, 改: 换("  if (!解.ok) return { outcome: 'review', reasoning: `审查结论不可用（${解.原因}），请人工确认` }", "  if (!解.ok) return { outcome: 'approve', reasoning: 'x' }") },
  { 名: 'R12⑪记忆提取改成数组一票否决（**逐项容忍没了**）', 文件: MEM, 测: 记忆测, 改: 换('  const 数组 = parseStructured(text, z.array(z.unknown()))', '  const 数组 = parseStructured(text, z.array(MEMORY_ITEM))') },
]

const 跑 = (测) => {
  try {
    const out = execSync(`npx vitest run ${测} --reporter=basic`, { encoding: 'utf8', stdio: 'pipe' })
    return { 码: 0, out }
  } catch (e) {
    return { 码: e.status ?? 1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` }
  }
}
const 概要 = (out) => ((out.match(/Tests\s+.*/) ?? [''])[0] ?? '').replace(/\x1b\[[0-9;]*m/g, '').replace(/\s+/g, ' ').trim()

let 全红 = true
try {
  for (const m of 变异) {
    writeFileSync(m.文件, m.改(原[m.文件]))
    const { 码, out } = 跑(m.测)
    const 红 = 码 !== 0
    if (!红) 全红 = false
    console.log(`${红 ? '✓ 红' : '✗✗ 没红'}  ${m.名}  → ${码}  ${概要(out)}`)
    writeFileSync(m.文件, 原[m.文件])
  }
} finally {
  for (const f of 文件) writeFileSync(f, 原[f])
  const 一致 = 文件.every((f) => readFileSync(f, 'utf8') === 原[f])
  const 尾 = 跑(`${结构测} ${守卫测} ${记忆测}`)
  console.log(`\n已还原：逐字节一致 = ${一致}；还原后基线 = ${尾.码}（期望 0）  ${概要(尾.out)}`)
  console.log(全红 ? '结论：每条变异都真红 ✓' : '结论：有变异没红 ✗（上面标了）')
}
