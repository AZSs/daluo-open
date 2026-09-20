/**
 * 定向诊断（第 7 轮）：把 B（lowerdir-only overlay 当新根）的判决做扎实。
 *
 * 第 6 轮结果：
 *   V1 `mount -t overlay -o lowerdir=/ /tmp/ov1`            → ✘ wrong fs type / bad option（exit 32）
 *   V7 `mount -t overlay -o lowerdir=/,upperdir=tmpfs,... /tmp/ov7` → ✔ 挂上且可写
 * 差别只在 **upperdir 在不在**。两种可能，必须分清：
 *   (a) 这个内核/配置**要求 overlay 必须有 upperdir** ⇒ 「无 upperdir 天然只读」这条路死；
 *   (b) 只是 **`/` 当 lowerdir** 有毛病（比如它是 overlayfs 的根、或与挂载点递归）⇒ 换个 lower 就能救。
 *
 * 本轮的判别项：
 *   W1  lowerdir=/usr（非根）无 upperdir           → 若过 ⇒ 是 (b)，B 可救
 *   W2  bind / 到别处再当 lowerdir（无 upperdir）   → 若过 ⇒ 是 (b) 且给了解法
 *   W3  lowerdir=/usr:/etc（多 lower，无 upperdir）  → 排除单 lower 的偶然
 *   W4  无 upperdir + 显式 `ro` 标志                → 看看 ro 能不能把无-upper 那条路点亮
 *   W5  upperdir + 显式 `ro`（**初始挂载即只读**，不是 MS_REMOUNT！）→ 若能 ⇒ 只读新根 + 可写工作区
 *   W6  B′ 端到端：tmpfs-upper 的 COW 根 + bind 工作区 + pivot + 禁网
 *       **外部核验**（在 unshare 之外做，才判得准）：
 *         写 /usr/daluo-cow-probe 在**真根树**上不存在（COW 生效）、写工作区**真的落盘**
 *   W7  若 W5 过：ro-overlay 根 + bind ws ⇒ 写 /usr 应 EROFS、写 ws 应 OK
 */
import { spawnSync } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'

const sh = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { timeout: 25000, encoding: 'utf8', ...opts })
  return {
    status: r.status,
    signal: r.signal,
    err: r.error ? String(r.error.message) : undefined,
    out: String(r.stdout ?? '').trim(),
    errout: String(r.stderr ?? '').trim(),
  }
}

const WS = '/workspace'
const PREFIX = ['--mount', '--net', '--propagation', 'private']
const bashc = (s) => ['--', '/bin/bash', '-c', s]

/** 造一个 tmpfs 上的 upperdir/workdir 组合（overlay 要求两者同 fs）。 */
const MKUPPER = ['mkdir -p /tmp/up /tmp/wk', 'mount -t tmpfs tmpfs /tmp/up 2>/dev/null', 'mkdir -p /tmp/up/u /tmp/up/w']

const cases = [
  [
    'W1 lowerdir=/usr（非根）无 upperdir —— 判别 (a)/(b)',
    [...PREFIX, ...bashc(['mkdir -p /tmp/w1', 'mount -t overlay overlay -o lowerdir=/usr /tmp/w1 2>&1 && echo W1-MOUNT-OK || echo W1-MOUNT-FAIL', 'mount | grep -c " /tmp/w1 "'].join('\n'))],
  ],
  [
    'W2 bind / 到别处再当 lowerdir（无 upperdir）—— 若 W1 过，看这解能否覆盖整根',
    [...PREFIX, ...bashc([
      'mkdir -p /tmp/lower /tmp/w2',
      'mount --bind / /tmp/lower 2>&1 && echo W2-BIND-OK || echo W2-BIND-FAIL',
      'mount -t overlay overlay -o lowerdir=/tmp/lower /tmp/w2 2>&1 && echo W2-MOUNT-OK || echo W2-MOUNT-FAIL',
      '(touch /tmp/w2/usr/.daluo-w2 2>/dev/null && echo W2-ROOT-WRITABLE-BAD) || echo W2-ROOT-RO-OK',
    ].join('\n'))],
  ],
  [
    'W3 lowerdir=/usr:/etc（多 lower，无 upperdir）',
    [...PREFIX, ...bashc(['mkdir -p /tmp/w3', 'mount -t overlay overlay -o lowerdir=/usr:/etc /tmp/w3 2>&1 && echo W3-MOUNT-OK || echo W3-MOUNT-FAIL'].join('\n'))],
  ],
  [
    'W4 无 upperdir + 显式 ro 标志（两种写法）',
    [...PREFIX, ...bashc([
      'mkdir -p /tmp/w4a /tmp/w4b',
      'mount -o ro -t overlay overlay -o lowerdir=/ /tmp/w4a 2>&1 && echo W4a-RO-FLAG-OK || echo W4a-RO-FLAG-FAIL',
      'mount -t overlay overlay -o lowerdir=/,ro /tmp/w4b 2>&1 && echo W4b-RO-OPT-OK || echo W4b-RO-OPT-FAIL',
    ].join('\n'))],
  ],
  [
    'W5 upperdir + 初始挂载即 ro（不是 MS_REMOUNT）——能不能造出只读新根',
    [...PREFIX, ...bashc([
      ...MKUPPER,
      'mkdir -p /tmp/w5a /tmp/w5b',
      'mount -o ro -t overlay overlay -o lowerdir=/,upperdir=/tmp/up/u,workdir=/tmp/up/w /tmp/w5a 2>&1 && echo W5a-OK || echo W5a-FAIL',
      'mount -t overlay overlay -o lowerdir=/,upperdir=/tmp/up/u,workdir=/tmp/up/w,ro /tmp/w5b 2>&1 && echo W5b-OK || echo W5b-FAIL',
      '(touch /tmp/w5a/usr/.daluo-w5 2>/dev/null && echo W5-ROOT-WRITABLE-BAD) || echo W5-ROOT-RO-OK',
    ].join('\n'))],
  ],
  [
    'W6 B′ 端到端：tmpfs-upper 的 COW 根 + bind 工作区 + pivot + 禁网 + 写探针',
    [...PREFIX, ...bashc([
      ...MKUPPER,
      'mkdir -p /tmp/w6',
      'mount -t overlay overlay -o lowerdir=/,upperdir=/tmp/up/u,workdir=/tmp/up/w /tmp/w6 2>&1 || { echo W6-OVERLAY-FAIL; exit 0; }',
      'echo W6-OVERLAY-OK',
      'mkdir -p /tmp/w6/mnt/.daluo-putold 2>/dev/null',
      'mount --bind ' + WS + ' /tmp/w6/workspace 2>&1 && echo W6-BIND-OK || echo W6-BIND-FAIL',
      'cd /tmp/w6 && pivot_root . mnt/.daluo-putold 2>&1 && echo W6-PIVOT-OK || { echo W6-PIVOT-FAIL; exit 0; }',
      'cd /workspace 2>/dev/null || cd /',
      '(touch /usr/daluo-cow-probe 2>/dev/null && echo W6-USR-WRITE-ACCEPTED) || echo W6-USR-WRITE-REJECTED',
      '(touch .daluo-cow-ws >/dev/null 2>&1 && echo W6-WS-WRITE-OK) || echo W6-WS-WRITE-FAIL',
      'timeout 3 bash -c "exec 3<>/dev/tcp/1.1.1.1/80" 2>/dev/null && echo W6-NET-OK-BAD || echo W6-NET-BLOCKED-OK',
      'echo W6-pwd=$(pwd) uid=$(id -u)',
    ].join('\n'))],
  ],
  [
    'W7 ro-overlay 根 + bind 工作区：写 /usr 应 EROFS、写 ws 应 OK',
    [...PREFIX, ...bashc([
      ...MKUPPER,
      'mkdir -p /tmp/w7',
      'mount -o ro -t overlay overlay -o lowerdir=/,upperdir=/tmp/up/u,workdir=/tmp/up/w /tmp/w7 2>&1 || { echo W7-OVERLAY-RO-FAIL; exit 0; }',
      'echo W7-OVERLAY-RO-OK',
      '(touch /tmp/w7/usr/.daluo-w7 2>/dev/null && echo W7-ROOT-WRITABLE-BAD) || echo W7-ROOT-RO-OK',
      'mkdir -p /tmp/w7/mnt/.daluo-putold 2>/dev/null',
      'mount --bind ' + WS + ' /tmp/w7/workspace 2>&1 && echo W7-BIND-OK || echo W7-BIND-FAIL',
      'cd /tmp/w7 && pivot_root . mnt/.daluo-putold 2>&1 && echo W7-PIVOT-OK || { echo W7-PIVOT-FAIL; exit 0; }',
      'cd /workspace 2>/dev/null || cd /',
      '(touch /usr/.daluo-w7 2>/dev/null && echo W7-USR-WRITABLE-BAD) || echo W7-USR-RO-OK',
      '(touch .daluo-w7-ws >/dev/null 2>&1 && echo W7-WS-WRITE-OK && rm -f .daluo-w7-ws) || echo W7-WS-WRITE-FAIL',
    ].join('\n'))],
  ],
]

export function runDiagnostics() {
  // 跑前清掉外部核验要看的探针（免得上一轮残留误判）
  for (const p of ['/usr/daluo-cow-probe', '/workspace/.daluo-cow-ws']) { try { rmSync(p, { force: true }) } catch { /* ignore */ } }

  const results = cases.map(([name, args]) => {
    const r = sh('unshare', args)
    return { name, argv: ['unshare', ...args].join(' ').slice(0, 420), status: r.status, signal: r.signal, err: r.err, out: r.out, errout: r.errout }
  })

  // **外部核验**（在 unshare 之外做才判得准）：COW 根上的写有没有落到真根树？
  const after = {
    realUsrProbeExists: existsSync('/usr/daluo-cow-probe'),
    realWsProbeExists: existsSync('/workspace/.daluo-cow-ws'),
  }
  // 清场（若真落盘了就删掉，别留痕）
  for (const p of ['/usr/daluo-cow-probe', '/workspace/.daluo-cow-ws']) { try { rmSync(p, { force: true }) } catch { /* ignore */ } }

  return {
    when: new Date().toISOString(),
    round: 7,
    nodeVersion: process.version,
    cwd: process.cwd(),
    env: {
      unshareVersion: sh('unshare', ['--version']),
      kernel: sh('sh', ['-c', 'uname -r']),
      overlayParams: sh('sh', ['-c', 'ls /sys/module/overlay/parameters 2>&1 | head -20']),
      dmesgTail: sh('sh', ['-c', 'dmesg 2>&1 | tail -6']),
      usrWritableBaseline: sh('sh', ['-c', '(touch /usr/.daluo-base 2>/dev/null && echo USR-WRITABLE && rm -f /usr/.daluo-base) || echo USR-RO']),
    },
    cases: results,
    after,
  }
}
