/**
 * `G9-10` HTTP API 主集成面（**收口片**）—— 变异验证。
 * 模板见 skill `daluo-landing-slice/scripts/mutation-harness.mjs`；跑法（**必须在仓库根**）：
 * `node .scratch/g9-10-2026-10-08/mutation-harness.mjs`，结果落 `<仓外>/2026-10-08-g9-10-mutation.log`。
 *
 * ⚠️ **本片是收口片**：被钉的性质在立项时**已经成立**（实测 `/sessions` 用 Bearer 就 200），
 * 所以新判据**没有「先红」可言**——判据一写就绿。按 skill「规则必红过」，**红由本脚本证**：
 * 每条变异都要让目标判据**以 `AssertionError`** 变红，才算判据真打到那条性质上。
 *
 * 变异打在**真路径**上（认证通道 / 授权判定 / 错误码补全 / 端点档位 / SSE 头），
 * 每条带**自己的目标测试文件**（skill 3.10）：结构类（`public` 档）落在 `routes.test.ts`，
 * 行为类（Bearer 走通、错误语义）落在 `integration-surface.test.ts`。
 *
 * 0 号基线自检在脚本里（skill 3.9）：未变异先跑一遍，不绿直接 `exit 2`。
 */
import { copyFileSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'

const repo = process.cwd()

const A = 'packages/server/src/auth.ts'
const E = 'packages/server/src/error-codes.ts'
const S = 'packages/server/src/server.ts'
const T_INT = 'packages/server/test/integration-surface.test.ts'
const T_ROUTES = 'packages/server/test/routes.test.ts'

/** 每条：{ name, file, from（唯一锚点）, to, tests, note }。 */
const muts = [
  {
    name: 'M1 拆掉 bearer 通道（`defaultVerifier` 不再认 `Authorization: Bearer`）',
    file: A,
    from: "    if (auth.startsWith('Bearer ') && sameToken(auth.slice('Bearer '.length), opts.launchToken)) {",
    to: "    if (false && auth.startsWith('Bearer ') && sameToken(auth.slice('Bearer '.length), opts.launchToken)) {",
    tests: [T_INT],
    note: '★ 判据①（Bearer 走通 /sessions）/②（驱动 /chat）/⑦/⑧ 全塌 —— 最核心的一条',
  },
  {
    name: 'M2 `any` 档也要求通道（`decideAuth` 把 any 当 cookie 收）',
    file: A,
    from: "  const 要通道 = input.auth === 'any' ? undefined : input.auth",
    to: "  const 要通道 = input.auth === 'any' ? 'cookie' : input.auth",
    tests: [T_INT],
    note: '判据①：`any` 档不再「两条通道都收」',
  },
  {
    name: 'M3 缺省错误码不再补（`withErrorCode` 原样返回体）',
    file: E,
    from: '  return { ...体, code: 缺省 }',
    to: '  return 体',
    tests: [T_INT],
    note: '判据⑦（`/events` 的 400 无 `code`）。⚠️ **401 不受影响**——它的 code 是显式的（server.ts 派发处），这本身是读数',
  },
  {
    name: 'M4 401 文案去掉 Bearer 指引（契约不再自解释）',
    file: A,
    from: "    return { ok: false, status: 401, reason: '未授权：先 POST /auth { token }（token 见启动行）换 cookie，或用 Authorization: Bearer <token>' }",
    to: "    return { ok: false, status: 401, reason: '未授权：先 POST /auth { token }（token 见启动行）换 cookie' }",
    tests: [T_INT],
    note: '判据④（401 体必须提到 Bearer）',
  },
  {
    name: 'M5 `/health` 从 `public` 改成 `any`（免认证面缩了）',
    file: S,
    from: "      auth: 'public', // 存活探针：免认证，但仍过信任围栏（围栏在派发之前）",
    to: "      auth: 'any', // 存活探针：免认证，但仍过信任围栏（围栏在派发之前）",
    tests: [T_ROUTES],
    note: '★ 结构闸：`public` 恰好两条 ⇒ 2 → 1',
  },
  {
    name: 'M6 `/events` 缺 session 时把 400 改成 500（参数错误不再类型化）',
    file: S,
    from: "          return json(400, { error: error instanceof Error ? error.message : String(error) })\n        }\n        // 游标：query `since` 优先",
    to: "          return json(500, { error: error instanceof Error ? error.message : String(error) })\n        }\n        // 游标：query `since` 优先",
    tests: [T_INT],
    note: '判据⑦（期望 400，实得 500）',
  },
  {
    name: 'M7 SSE 响应头改成 `application/json`（事件流端点组对集成方失真）',
    file: S,
    from: "            'content-type': 'text/event-stream; charset=utf-8',\n            'cache-control': 'no-cache',\n            // 任何中间层都别缓冲事件流（spec §5；若将来引入压缩，必须把 text/event-stream 排除）",
    to: "            'content-type': 'application/json',\n            'cache-control': 'no-cache',\n            // 任何中间层都别缓冲事件流（spec §5；若将来引入压缩，必须把 text/event-stream 排除）",
    tests: [T_INT],
    note: '判据⑧（content-type 必须是 `text/event-stream`）',
  },
  {
    name: 'M8 给 `/models` 也挂上 `public`（多一条免认证端点 = 裸奔）',
    file: S,
    from: "      path: '/models',\n      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；\n      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：\n      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。\n      auth: 'any',",
    to: "      path: '/models',\n      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；\n      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：\n      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。\n      auth: 'public',",
    tests: [T_ROUTES],
    note: '★ 结构闸：`public` 恰好两条 ⇒ 2 → 3（这条闸是本片新补的：原来只证「那两条是 public」）',
  },
]

const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex')

/** 跑 vitest，**同时收 stdout 与 stderr**（断言错走 stderr；只收 stdout 会让「断言失败」永远空）。 */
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
{
  const m = /Tests\s+.*/.exec(基线.输出)
  console.log(`✓ 基线绿：${目标.length} 个文件 / ${m ? m[0].trim() : '(无汇总行)'} —— 开始跑 ${muts.length} 条变异\n`)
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
      console.log(`✗ ${m.name}: 锚点命中 ${命中} 次（必须恰好 1 次）—— **脚本自身失败**，须与「判据不灵」区分开`)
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
      `${真红 ? '✓' : '✗'} ${m.name}\n    预期落点：${m.note}\n    退出码 ${退出码}，目标测试跑过 ${目标跑过 ? '✓' : '✗'}，`
      + `断言失败 ${断言红 ? '有' : '无'}，还原逐字节一致 ${还原一致 ? '✓' : '✗'}`,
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
