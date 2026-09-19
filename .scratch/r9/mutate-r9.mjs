// 变异验证：R9（具名角色子代理）的每道门都要能被违反样本打红。
import { readFileSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'

const SUB = 'packages/core/src/agent/tools/subagent.ts'
const RUN = 'packages/core/src/agent/runner.ts'
const 文件 = [SUB, RUN]
const 原 = Object.fromEntries(文件.map((f) => [f, readFileSync(f, 'utf8')]))

const 换 = (找, 换为) => (s) => {
  if (!s.includes(找)) throw new Error(`锚点没找到：${找.slice(0, 80)}`)
  return s.replace(找, 换为)
}

// 锚点一律**单行**（本仓 CRLF：多行锚点里的 \n 对不上 \r\n——本会话已栽过多次）
const DI = 'packages/core/test/agent/subagent-roles.test.ts'
const WIRE = 'packages/core/test/agent/subagent-roles-wiring.test.ts'
const 全测 = `${DI} ${WIRE}`

const 变异 = [
  { 名: 'R9①角色工具面不用白名单（回落到目录全集）', 文件: SUB, 测: WIRE, 改: 换('        tools = 角色.tools', '        tools = deps.subagentTools') },
  { 名: 'R9②收窄不走 restrict（工具面直接取注册表全量）', 文件: SUB, 测: 全测, 改: 换('    层.restrict((t) => 目录集.has(t) && 白名单.has(t.name))', '') },
  { 名: 'R9③同时给 role 与 tools 时不报错（静默忽略模型输入）', 文件: SUB, 测: DI, 改: 换('        if (input.tools !== undefined) {', '        if (false) {') },
  { 名: 'R9④模型自造角色名 ⇒ 悄悄回退到第一个角色', 文件: SUB, 测: DI, 改: 换('        const 角色 = 角色表.get(名)', '        const 角色 = 角色表.get(名) ?? roles[0]') },
  { 名: 'R9⑤角色的 model 不传下去（异构失效）', 文件: SUB, 测: 全测, 改: 换('        ...(model !== undefined ? { roleModel: model } : {}),', '') },
  { 名: 'R9⑥角色的 persona 不传下去', 文件: SUB, 测: 全测, 改: 换('        ...(persona !== undefined ? { extraSystem: persona } : {}),', '') },
  { 名: 'R9⑦装配期不校验白名单存在性（静默少给工具）', 文件: SUB, 测: 全测, 改: 换('    if (缺.length > 0) {', '    if (false) {') },
  { 名: 'R9⑧装配期不校验重名', 文件: SUB, 测: 全测, 改: 换('    if (见过.has(r.name)) throw new Error(`subagentRoles：角色名重复（${r.name}）——模型按名选，重名就等于没有角色`)', '') },
  { 名: 'R9⑨runner 不把 roleModel 换成别的模型', 文件: RUN, 测: WIRE, 改: 换('        llm: roleModel !== undefined ? input.llm.withModel(roleModel) : input.llm,', '        llm: input.llm,') },
  { 名: 'R9⑩runner 不解析角色（工具面不受约束）', 文件: RUN, 测: WIRE, 改: 换('      const roles = input.subagentRoles !== undefined ? resolveSubagentRoles({ roles: input.subagentRoles, registry, catalog: input.tools ?? [] }) : undefined', '      const roles = undefined') },
  { 名: 'R9⑪角色路径下 schema 仍暴露 tools 旋钮', 文件: SUB, 测: DI, 改: 换("          ? { role: { type: 'string', enum: roles.map((r) => r.name), description: '按名选角色（工具白名单与模型由该角色固定，不可改）' } }", "          ? { role: { type: 'string' }, tools: { type: 'array', items: { type: 'string' } } }") },
]

const 跑 = (测) => {
  try {
    const out = execSync(`npx vitest run ${测} --reporter=basic`, { encoding: 'utf8', stdio: 'pipe' })
    return { 码: 0, out }
  } catch (e) {
    return { 码: e.status ?? 1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` }
  }
}
const 概要 = (out) => ((out.match(/Tests\s+.*/) ?? [''])[0] ?? '').replace(/\s+/g, ' ').trim()

let 全红 = true
try {
  for (const m of 变异) {
    writeFileSync(m.文件, m.改(原[m.文件]))
    const { 码, out } = 跑(m.测)
    const 红 = 码 !== 0
    const 假红 = /no tests|Transform failed|SyntaxError/u.test(out) // 收集期崩不算真红
    if (!红 || 假红) 全红 = false
    console.log(`${红 ? (假红 ? '✗✗ 红得不对（收集期崩）' : '✓ 红') : '✗✗ 没红'}  ${m.名}  → 退出码 ${码}  ${概要(out)}`)
    writeFileSync(m.文件, 原[m.文件])
  }
} finally {
  for (const f of 文件) writeFileSync(f, 原[f])
  const 尾 = 跑(全测)
  console.log(`\n已还原：逐字节一致 = ${文件.every((f) => readFileSync(f, 'utf8') === 原[f])}；还原后基线 = ${尾.码}（期望 0）  ${概要(尾.out)}`)
  console.log(全红 ? '结论：每条变异都真红 ✓' : '结论：有变异没红 / 红得不对 ✗（上面标了）')
}
