#!/usr/bin/env node
/**
 * 变异记录（CLAUDE.md「规则必红过」）：本片（对外模式，spec/web-transport.md §8）
 * 新增的每一条闸/判据都必须**能真的失败**——没红过不算加过。
 *
 * 用法：`node .scratch/serve-public/mutate-serve-public.mjs`
 * 形状沿用本仓先例（`.scratch/r4/mutate-r4.mjs` / `.scratch/isolation-guards/…`）：
 * ① 每处变异**命中必须恰好 1 次**（0 次 = 锚点失效，2 次 = 改的不是一处）；
 * ② 还原后核 **md5 逐字节一致**；③ 前后各跑一次**基线**（基线红说明是测试本身坏了，不是变异生效）。
 *
 * 末行打印 `收尾基线`：它不是装饰——本仓曾出现「变异没生效 → 全绿 → 假记录」。
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const TESTS = [
  'packages/server/test/trust.test.ts',
  'packages/server/test/trust-public.test.ts',
  'packages/cli/test/serve.test.ts',
]

function runTests() {
  const r = spawnSync('npx', ['vitest', 'run', ...TESTS], { cwd: root, encoding: 'utf8' })
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`
  const failed = /Tests\s+(\d+) failed/.exec(out)
  const passed = /Tests\s+(\d+) passed/.exec(out)
  return { status: r.status ?? -1, failed: failed ? Number(failed[1]) : 0, passed: passed ? Number(passed[1]) : 0 }
}

const md5 = (text) => createHash('md5').update(text).digest('hex')

const MUTATIONS = [
  {
    name: '围栏不再放行声明的公开主机（＝把对外模式做成旁路失败）',
    file: 'packages/server/src/trust.ts',
    from: 'const 是公开主机 = policy !== undefined && hostInPublicAllowlist(hostPort(host).name, policy)',
    to: 'const 是公开主机 = false',
  },
  {
    name: '后缀白名单退化成「只看精确主机名」（反代不保留 Host 的部署全 403）',
    file: 'packages/server/src/trust.ts',
    from: '  return name === suffix.slice(1) || name.endsWith(suffix)',
    to: '  return name === suffix.slice(1)',
  },
  {
    name: '对外模式的 Origin 判据被跳过（退回 loopback 同源比较）',
    file: 'packages/server/src/trust.ts',
    from: '    if (policy !== undefined) {\n      // 「严格等于」',
    to: '    if (policy !== undefined && false) {\n      // 「严格等于」',
  },
  {
    name: 'Origin 的「严格等于」只比 host（丢掉路径/查询校验）',
    file: 'packages/server/src/trust.ts',
    from: '      if (!干净 || got !== policy.origin) {',
    to: '      if (got !== policy.origin) {',
  },
  {
    name: 'resolvePublicTrust 不校验路径/查询/片段（哑闸：拿它比 Origin 必然全拒却无人知）',
    file: 'packages/server/src/trust.ts',
    from: "  if ((url.pathname !== '' && url.pathname !== '/') || url.search !== '' || url.hash !== '') {",
    to: '  if (false) {',
  },
  {
    name: '主机后缀不校验形态（`..`、结尾 `.` 会变成"匹配一切"）',
    file: 'packages/server/src/trust.ts',
    from: '    if (!HOST_SUFFIX_RE.test(rawSuffix)) {',
    to: '    if (false) {',
  },
  {
    name: '只声明后缀不声明源也被放行（半个对外模式静默成立）',
    file: 'packages/server/src/trust.ts',
    from: "  if (rawOrigin === '') {\n    if (rawSuffix !== '') {",
    to: "  if (rawOrigin === '') {\n    if (false) {",
  },
  {
    name: 'resolveServeHost 无策略也放行非 loopback（闸没了）',
    file: 'packages/server/src/trust.ts',
    from: '  if (policy === undefined) {\n    throw new Error(\n      `DALUO_SERVE_HOST 非法',
    to: '  if (false) {\n    throw new Error(\n      `DALUO_SERVE_HOST 非法',
  },
  {
    name: 'trust 策略没接进 server 的围栏调用（装配漏传）',
    file: 'packages/server/src/server.ts',
    from: '      }, opts.trust)',
    to: '      })',
  },
  {
    name: 'parseServePort 不认 PORT（云平台起不来）',
    file: 'packages/cli/src/serve.ts',
    from: '  const raw = input.argPort ?? input.env.DALUO_PORT ?? input.env.PORT',
    to: '  const raw = input.argPort ?? input.env.DALUO_PORT',
  },
  {
    name: 'DALUO_SERVE_TOKEN 长度下限被删（弱口令＝没有闸）',
    file: 'packages/cli/src/serve.ts',
    from: '  if (value.length < MIN_SERVE_TOKEN_LENGTH) {',
    to: '  if (false) {',
  },
  {
    name: '固定 launchToken 没接进去（启动行给的链接换不到 cookie）',
    file: 'packages/cli/src/serve.ts',
    from: '    ...(input.launchToken ? { launchToken: input.launchToken } : {}),\n',
    to: '',
  },
]

const baseline0 = runTests()
console.log(`基线（变异前）：exit=${baseline0.status} passed=${baseline0.passed} failed=${baseline0.failed}`)
if (baseline0.status !== 0) {
  console.error('基线就是红的 —— 先修测试，否则「变异红」无意义')
  process.exit(2)
}

const records = []
for (const m of MUTATIONS) {
  const path = resolve(root, m.file)
  const before = readFileSync(path, 'utf8')
  const hits = before.split(m.from).length - 1
  if (hits !== 1) {
    console.error(`✗ 锚点失效（命中 ${hits} 次，要求恰好 1 次）：${m.name}`)
    process.exit(2)
  }
  const hashBefore = md5(before)
  writeFileSync(path, before.replace(m.from, m.to))
  const red = runTests()
  writeFileSync(path, before)
  const hashAfter = md5(readFileSync(path, 'utf8'))
  const restored = hashAfter === hashBefore
  const ok = red.status !== 0 && red.failed > 0 && restored
  records.push({ ...m, red, ok, restored })
  console.log(
    `${ok ? '✓' : '✗'} ${m.name}\n    → exit=${red.status} failed=${red.failed}（还原逐字节一致：${restored ? '是' : '否'}）`,
  )
  if (!ok) process.exit(1)
}

const baseline1 = runTests()
console.log(`收尾基线：exit=${baseline1.status} passed=${baseline1.passed} failed=${baseline1.failed}`)
if (baseline1.status !== 0) {
  console.error('还原后基线仍红 —— 还原没做干净')
  process.exit(2)
}
console.log(`\n变异 ${records.length}/${MUTATIONS.length} 处全部真红，基线前后 exit=0。`)
