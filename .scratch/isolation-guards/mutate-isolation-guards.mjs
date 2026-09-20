// 变异验证：**隔离守卫本身**要能被违反样本打红（CLAUDE.md：闸不能红等于没闸）。
//
// 背景：这四处守卫原来都是空转的——`session-order`/`ui`/`server` 三处拿**刚赋给 process.env.HOME 的值**
// 去比 `tmpdir()` 前缀（把刚赋的值再读一遍 ⇒ 恒为真），`config` 那处拿 `mkdtemp(join(tmpdir(), …))`
// 拼出来的字符串比自己（恒为真）。它们护的是「测试不许写用户真实配置」——真事故发生过两次。
// 2026-09-20 全改成「拿产品真正读的 `os.homedir()` 与刚设的目录比（两侧都 realpath）」。
//
// 违反样本的形状：把 HOME 指到**另一个临时目录**（不是真实 HOME）——守卫是"不等即抛"，
// 与「指向真实 HOME」走同一条判定，但万一守卫没红，测试也只会写到临时目录，不会碰用户的真配置。
// 规矩：锚点必须真的命中（数出次数）、红必须是**守卫那句话**（红得不对也要如实记）、还原后逐字节一致。
import { readFileSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'

const 变异 = [
  {
    名: 'session-order 的 HOME 指向别处（isolateHome 的守卫）',
    文件: 'packages/server/test/session-order.test.ts',
    测: 'packages/server/test/session-order.test.ts',
    找: '  process.env.HOME = home\n',
    换为: "  process.env.HOME = join(home, 'sub')\n",
    次: 1,
    该红: /HOME 未隔离/,
  },
  {
    名: 'ui 判据 20 的假 HOME 指向别处',
    文件: 'packages/server/test/ui.test.ts',
    测: 'packages/server/test/ui.test.ts',
    找: '    process.env.HOME = dir\n',
    换为: "    process.env.HOME = join(dir, 'sub')\n",
    次: 1,
    该红: /HOME 未隔离/,
  },
  {
    名: 'server 的两处假 HOME 指向别处（同一句锚点命中 2 次 ⇒ 两条判据都该红）',
    文件: 'packages/server/test/server.test.ts',
    测: 'packages/server/test/server.test.ts',
    找: '    process.env.HOME = fakeHome\n',
    换为: "    process.env.HOME = join(dir, 'other-home')\n",
    次: 2,
    该红: /HOME 未隔离/,
  },
  {
    名: 'config 的假 home 建在 /tmp（不是 $TMPDIR）——两处临时根不是一回事，守卫该认出来',
    文件: 'packages/core/test/plugin/config.test.ts',
    测: 'packages/core/test/plugin/config.test.ts',
    找: "join(tmpdir(), 'daluo-home-')",
    换为: "join('/tmp', 'daluo-home-')",
    次: 1,
    该红: /假 home 不在临时目录里/,
  },

  // ── 产品侧（`gitSpawnEnv`）：daluo 的 git 面不吃上层 git 传来的仓库定位变量 ──
  {
    名: '产品侧：gitSpawnEnv 不再摘任何变量（清单还在，清理被删）',
    文件: 'packages/core/src/git/spawn-env.ts',
    测: 'packages/core/test/git/ambient-git-env.test.ts',
    找: '  for (const name of GIT_LOCATION_ENV) delete env[name]\n',
    换为: '',
    次: 1,
    该红: /必须被摘掉/,
  },
  {
    名: '产品侧：readGitFacts 那个 spawn 点退回继承 process.env',
    文件: 'packages/core/src/git/facts.ts',
    测: 'packages/core/test/git/ambient-git-env.test.ts',
    找: "      env: gitSpawnEnv({ GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' }),\n",
    换为: "      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },\n",
    次: 1,
    该红: /读到的必须是甲仓库的变更/,
  },
  {
    名: '产品侧：git_commit 那个 spawn 点退回继承 process.env',
    文件: 'packages/core/src/agent/tools/git-commit.ts',
    测: 'packages/core/test/git/ambient-git-env.test.ts',
    找: 'maxBuffer: 1024 * 1024, env: gitSpawnEnv() }',
    换为: 'maxBuffer: 1024 * 1024 }',
    次: 1,
    该红: /另一个仓库不许被写|提交要落在项目的 HEAD 上/,
  },
]

const 原 = Object.fromEntries(变异.map((m) => [m.文件, readFileSync(m.文件, 'utf8')]))

const 跑 = (测) => {
  try {
    return { 码: 0, out: execSync(`npx vitest run ${测} --reporter=basic`, { encoding: 'utf8', stdio: 'pipe' }) }
  } catch (e) {
    return { 码: e.status ?? 1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` }
  }
}
const 概要 = (out) =>
  ((out.match(/Tests\s+.*/) ?? [''])[0] ?? '').replace(/\x1b\[[0-9;]*m/g, '').replace(/\s+/g, ' ').trim()

// 基线：没变异时必须全绿（否则后面的"红"没有意义）
console.log('基线（未变异）：')
let 基线绿 = true
for (const 测 of [...new Set(变异.map((m) => m.测))]) {
  const { 码, out } = 跑(测)
  if (码 !== 0) 基线绿 = false
  console.log(`  ${码 === 0 ? '✓ 绿' : '✗✗ 基线就红了'}  ${测}  → ${码}  ${概要(out)}`)
}

let 全对 = 基线绿
try {
  for (const m of 变异) {
    const 次数 = 原[m.文件].split(m.找).length - 1
    if (次数 !== m.次) throw new Error(`锚点命中 ${次数} 次，期望 ${m.次}：${m.找.trim()}`) // 断言替换真的发生
    writeFileSync(m.文件, 原[m.文件].split(m.找).join(m.换为))
    const { 码, out } = 跑(m.测)
    const 红 = 码 !== 0
    const 红对 = m.该红.test(out)
    if (!红 || !红对) 全对 = false
    console.log(`${红 && 红对 ? '✓ 红对' : 红 ? '✗✗ 红了但不是守卫那条' : '✗✗ 没红'}  ${m.名}  → ${码}  ${概要(out)}`)
    writeFileSync(m.文件, 原[m.文件])
  }
} finally {
  for (const f of Object.keys(原)) writeFileSync(f, 原[f])
  const 一致 = Object.keys(原).every((f) => readFileSync(f, 'utf8') === 原[f])
  console.log(`\n已还原：逐字节一致 = ${一致}`)
  console.log(基线绿 && 全对 ? `结论：${变异.length} 条变异全红、且每条红的正是它该红的那条判据 ✓` : '结论：有问题，见上面标 ✗✗ 的行')
}
