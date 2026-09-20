/**
 * 定向诊断：为什么 `probeUnshare()` 在云端容器里不过？（沙箱线部署那轮的活体验证负结果）
 *
 * 现象（线上 `/chat` 的 bash 工具返回原文）：
 *   「已拒绝执行：本环境要求 OS 沙箱（DALUO_REQUIRE_SANDBOX=1），但本次没有沙箱——
 *     bwrap 形状起不来——探针失败（含 no-proc 降级重试）：bwrap: Can't bind mount /oldroot/workspace …」
 * ⇒ REQUIRE 门（fail-closed）正常；**链没有落到第二档 `unshare`** ⇒ `probeUnshare()` 返回 false。
 *
 * 本地已排除一条：`/usr` 与 `/tmp` **都不是独立挂载点**（第二轮 mountinfo 实测，
 * 只有 /usr/sbin/docker-init 等三个文件是）⇒ 「栅栏只 remount 根、覆盖不到 /usr」这个猜想不成立。
 *
 * 剩下四个候选因，本脚本一次问清：
 *   ① `mount -o remount,ro /` 本身失败（overlay 根不允许 ro remount）；
 *   ② `--propagation private` 失败（**四轮 S1–S5 都没用过这个 flag**，只用过 -m / -mn）；
 *   ③ `mount --bind /tmp /tmp` 失败（bwrap 的 --bind 在此容器全挂，unshare 里只验过 /workspace）；
 *   ④ fence 检查误判（remount-ro 之后 /usr 仍可写 ⇒ exit 4 FENCE_FAILED）。
 *
 * 以及一条环境面：`spawnSync('unshare', …)` 走的是**裸命令名**（靠 PATH），而 S1–S5 用的是
 * `/usr/bin/unshare` 绝对路径——PATH 缺失也会让探针永远不过。
 */
import { spawnSync } from 'node:child_process'

const sh = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { timeout: 15000, encoding: 'utf8', ...opts })
  return {
    status: r.status,
    signal: r.signal,
    err: r.error ? String(r.error.message) : undefined,
    out: String(r.stdout ?? '').trim(),
    errout: String(r.stderr ?? '').trim(),
  }
}

const WS = '/tmp'
/** 与 sandbox.ts 的 UNSHARE_PREFIX 逐字一致。 */
const PREFIX = ['--mount', '--net', '--propagation', 'private']

/** probeUnshare 的脚本，逐字。 */
const PROBE_SCRIPT = [
  'set -e',
  `mount --bind ${WS} ${WS}`,
  'mount -o remount,ro /',
  'mount -t proc proc /proc',
  `touch ${WS}/.daluo-sb-probe && rm -f ${WS}/.daluo-sb-probe`,
  `if touch /usr/.daluo-sb-deny 2>/dev/null; then rm -f /usr/.daluo-sb-deny; exit 4; fi`,
  'exec /bin/true',
].join('\n')

const line = (s) => PROBE_SCRIPT.split('\n').filter((l) => l !== s).join('\n')

/** bash 真跑时会用的 rw 形状脚本（buildUnshareScript，逐字）。 */
const LAUNCH_SCRIPT = [
  'set -e',
  `mount --bind ${WS} ${WS}`,
  'mount -o remount,ro /',
  'mount -t proc proc /proc',
  `cd ${WS}`,
  'exec "$@"',
].join('\n')

const bashc = (s) => ['--', '/bin/bash', '-c', s]

const cases = [
  ['U0 「探针原样」unshare --mount --net --propagation private + 探针脚本', [...PREFIX, ...bashc(PROBE_SCRIPT)]],
  ['U1 「逐条不 set -e」把四步各自成败报出来（最关键的一条）', [...PREFIX, ...bashc([
    `mount --bind ${WS} ${WS} 2>&1 && echo 1-bind-OK || echo 1-bind-FAIL`,
    'mount -o remount,ro / 2>&1 && echo 2-remount-OK || echo 2-remount-FAIL',
    'mount -t proc proc /proc 2>&1 && echo 3-proc-OK || echo 3-proc-FAIL',
    `(touch ${WS}/.x 2>/dev/null && echo 4-ws-write-OK && rm -f ${WS}/.x) || echo 4-ws-write-FAIL`,
    '(touch /usr/.daluo-deny 2>/dev/null && echo 5-USR-WRITABLE && rm -f /usr/.daluo-deny) || echo 5-USR-DENIED',
    '(touch /daluo-deny 2>/dev/null && echo 6-ROOT-WRITABLE && rm -f /daluo-deny) || echo 6-ROOT-DENIED',
    'echo 7-uid=$(id -u)',
  ].join('\n'))]],
  ['U2 「去掉 --propagation private」同上探针脚本', ['--mount', '--net', ...bashc(PROBE_SCRIPT)]],
  ['U3 「去掉 remount,ro」探针脚本', [...PREFIX, ...bashc(line('mount -o remount,ro /'))]],
  ['U4 「去掉 bind /tmp」探针脚本', [...PREFIX, ...bashc(line(`mount --bind ${WS} ${WS}`))]],
  ['U5 「bind 源换成 /workspace」（诊断 S1 成功过的形态）', [...PREFIX, ...bashc([
    'set -e', 'mount --bind /workspace /workspace', 'echo BIND-WS-OK', 'mount -t proc proc /proc', 'echo PROC-OK', 'exec /bin/true',
  ].join('\n'))]],
  ['U6 「真 launch rw 脚本 + inner」', [...PREFIX, '--', '/bin/bash', '-c', LAUNCH_SCRIPT, 'daluo-sb', '/bin/bash', '-c', 'echo LAUNCH-OK && pwd']],
  ['U7 「remount 后 /tmp 还是可写吗」（bind 是否真挡住了根的 ro）', [...PREFIX, ...bashc([
    `mount --bind ${WS} ${WS}`,
    'mount -o remount,ro / 2>/dev/null || echo remount-failed',
    `(touch ${WS}/.y 2>/dev/null && echo TMP-WRITABLE-OK && rm -f ${WS}/.y) || echo TMP-NOW-RO-BIND-未挡住`,
  ].join('\n'))]],
]

export function runDiagnostics() {
  return {
    when: new Date().toISOString(),
    round: 5,
    nodeVersion: process.version,
    cwd: process.cwd(),
    env: {
      whichUnshare: sh('sh', ['-c', 'command -v unshare']),
      absoluteExists: sh('sh', ['-c', 'test -x /usr/bin/unshare && echo yes || echo no']),
      path: sh('sh', ['-c', 'echo $PATH']),
      uid: sh('sh', ['-c', 'id -u']),
      unshareVersion: sh('unshare', ['--version']),
      absoluteTrue: sh('/usr/bin/unshare', [...PREFIX, '--', '/bin/true']),
      bareTrue: sh('unshare', [...PREFIX, '--', '/bin/true']),
      bareNoPropagation: sh('unshare', ['--mount', '--net', '--', '/bin/true']),
    },
    cases: cases.map(([name, args]) => {
      const r = sh('unshare', args)
      return { name, argv: ['unshare', ...args].join(' ').slice(0, 400), status: r.status, signal: r.signal, err: r.err, out: r.out, errout: r.errout }
    }),
  }
}
