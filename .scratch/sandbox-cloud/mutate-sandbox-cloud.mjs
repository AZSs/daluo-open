// 变异验证（spec/sandbox.md 演进节「云端容器的 bwrap」）：六道修法每条都要能被违反样本打红。
// 规矩（CLAUDE.md）：闸不能红等于没闸；锚点必须真命中且唯一、红必须是**它该红的那条**、还原后逐字节一致。
// 违反样本全部是「云端四轮诊断确证过的旧世界形态」或其直接删改（.scratch/serve-public/cloud-bwrap-evidence.md）。
import { readFileSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'

const 沙箱 = 'packages/core/src/agent/tools/sandbox.ts'
const bash = 'packages/core/src/agent/tools/bash.ts'
const 测 = 'packages/core/test/agent/tools/sandbox-cloud.test.ts'
const 文件 = [沙箱, bash]
const 原 = Object.fromEntries(文件.map((f) => [f, readFileSync(f, 'utf8')]))

const 变异 = [
  {
    名: '① 形状探针退回旧 3 参字面量（探针与真参数分叉——云端事故的结构性根源）',
    文件: 沙箱,
    找: "  const fresh = buildBwrapProfileArgs(workspace, { ...opts, proc: 'fresh' })",
    换为: "  const fresh = ['--unshare-net', '--ro-bind', '/', '/']",
    该红: /探针 argv 必须逐字等于/,
  },
  {
    名: '② 构造器无视存在性、全量挂系统根（/lib64 不存在即挂的旧形态）',
    文件: 沙箱,
    找: '  const { roots } = planBwrapSystemRoots()',
    换为: '  const { roots } = planBwrapSystemRoots(() => true)',
    该红: /lib64/,
  },
  {
    名: '③ proc 分类命中后不再重试降级（codex 形状被删）',
    文件: 沙箱,
    找: '  if (isProcMountFailure(r1.stderr)) {',
    换为: '  if (false) {',
    该红: /降级/,
  },
  {
    名: '④ REQUIRE 门恒不拦（回到「无沙箱静默裸跑」的旧世界）',
    文件: 沙箱,
    找: "  if (env.DALUO_REQUIRE_SANDBOX !== '1' || launch.kind !== 'none') return undefined",
    换为: '  if (true) return undefined',
    该红: /拒绝/,
  },
  {
    名: '⑤ bash 的「未在 OS 沙箱内执行」说明行被删（缺口不可见）',
    文件: bash,
    找: "      const unfenced = useSandbox && launch.kind === 'none' ? `\\n[未在 OS 沙箱内执行——${launch.detail ?? '无可用后端'}]` : ''",
    换为: "      const unfenced = ''",
    该红: /未在 OS 沙箱内执行/,
  },
  {
    名: '⑦ 能力门闸死形状回落（回到「链判 none 就不探形状」的旧世界）',
    文件: 沙箱,
    找: "    if (backend === 'bwrap') {\n      const plan = probeBwrapShape(workspace, opts)",
    换为: "    if (backend === 'bwrap' && availability.backend === 'bwrap') {\n      const plan = probeBwrapShape(workspace, opts)",
    该红: /链序|仍带围栏/,
  },
  {
    名: '⑧ effectiveKind 拆回自己的阶梯（分派分叉复发）',
    文件: 沙箱,
    找: '  return resolveChainForShape(process.platform, workspace, opts)',
    换为: '  return { kind: platformSandboxKind() }',
    该红: /两份阶梯|同一个 kind/,
  },
  {
    名: '⑨ 只读档回落的可用性层说明被删（真有的那档被「不可用」埋掉）',
    文件: 沙箱,
    找: "  lastBwrapRoNote = ro.ok ? '；但 bwrap 只读形状可用——只读/plan 档 bash 仍带围栏（可写形状不可用）' : undefined",
    换为: '  lastBwrapRoNote = undefined',
    该红: /只读形状可用/,
  },
  {
    名: '⑩ seatbelt 探针退回 (allow default) 最小 profile（假可用——flaky 30s 挂死的根因）',
    文件: 沙箱,
    找: "    writeFileSync(profilePath, buildSandboxProfile('/tmp'), 'utf8')",
    换为: "    writeFileSync(profilePath, '(version 1)(allow default)', 'utf8')",
    该红: /生产 profile/,
  },
  {
    名: '⑥ 能力探针恒过（hasActiveSandbox 骗 policy 自动放行门的旧世界）',
    文件: 沙箱,
    找: '  if (plan.ok) return true',
    换为: '  return true',
    该红: /自动放行门/,
  },
]

const 跑 = () => {
  try {
    return { 码: 0, out: execSync(`npx vitest run ${测} --reporter=basic`, { encoding: 'utf8', stdio: 'pipe' }) }
  } catch (e) {
    return { 码: e.status ?? 1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` }
  }
}
const 概要 = (out) => ((out.match(/Tests\s+.*/) ?? [''])[0] ?? '').replace(/\x1b\[[0-9;]*m/g, '').replace(/\s+/g, ' ').trim()

const 基线 = 跑()
console.log(`基线（未变异）：${基线.码 === 0 ? '✓ 绿' : '✗✗ 基线就红了'}  ${概要(基线.out)}`)
let 全对 = 基线.码 === 0
try {
  for (const m of 变异) {
    const 次数 = 原[m.文件].split(m.找).length - 1
    // 锚点随重构**静默失配**是本仓记过的坑：失配要「记败并停」，不许让 finally 印出「全红」再崩
    if (次数 !== 1) {
      全对 = false
      console.log(`✗✗ 锚点失配（命中 ${次数} 次，期望 1）——该变异没跑：${m.名}`)
      break
    }
    writeFileSync(m.文件, 原[m.文件].replace(m.找, m.换为))
    const { 码, out } = 跑()
    const 红 = 码 !== 0
    const 红对 = m.该红.test(out)
    if (!红 || !红对) 全对 = false
    console.log(`${红 && 红对 ? '✓ 红对' : 红 ? '✗✗ 红了但不是该红的那条' : '✗✗ 没红'}  ${m.名}  → ${码}  ${概要(out)}`)
    writeFileSync(m.文件, 原[m.文件])
  }
} finally {
  for (const f of 文件) writeFileSync(f, 原[f])
  const 一致 = 文件.every((f) => readFileSync(f, 'utf8') === 原[f])
  console.log(`\n已还原：逐字节一致 = ${一致}`)
  console.log(全对 ? `结论：${变异.length} 条变异全红、且每条红的正是它该红的判据 ✓` : '结论：有问题，见上面 ✗✗')
}
