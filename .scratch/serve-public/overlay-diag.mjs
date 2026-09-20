/**
 * 定向诊断（第 6 轮）：**B 方案能否成立**——lowerdir-only 的 overlay 当新根，绕开 MS_REMOUNT。
 *
 * 背景（第 5 轮已确证）：这个容器里 `mount -o remount,ro /` 是 `permission denied`
 *   ⇒ unshare 验证探针如实判负 ⇒ 第二档永不入选 ⇒ 云端 bash 拒绝执行。
 *   与 bwrap `--bind` 同一处内核级限制：**禁止对既有挂载做 MS_REMOUNT**。
 *
 * B 的设想：不 remount 任何既有挂载，而是**造一个新根**——
 *   `mount -t overlay overlay -o lowerdir=/ /mnt/ov`（无 upperdir ⇒ 天然只读，写没有落点），
 *   再把工作区 `mount --bind` 覆盖上去（诊断 S1 真验过：mount ns 内 bind 成功），
 *   最后 `pivot_root` 切进去。这样「根树只读」由**构造**保证，不靠 remount。
 *
 * 本脚本一次问清：
 *   V1  overlay lowerdir-only 能不能挂（内核/seccomp 允不允许）
 *   V2  挂上了是否**天然只读**（对照 V7：加了 tmpfs upperdir 就应可写 ⇒ 证明只读不是假象）
 *   V3  只读根上再 `mount --bind` 工作区，工作区可写吗（可写 bash 的关键）
 *   V4  `pivot_root` 切新根成不成
 *   V5  端到端：新根 + 绑定工作区 + 禁网 + 写 ws / 写 /usr / 连不出去
 *   V6  备选：`chroot`（不用 pivot_root）——若 pivot 受限
 *   V7  对照：overlay + tmpfs upperdir（应可写 ⇒ 证明 V2 的只读语义来自「无 upperdir」）
 *   V8  overlay 选项面：userxattr / metacopy 是否是它挂不上时的替代
 */
import { spawnSync } from 'node:child_process'

const sh = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { timeout: 20000, encoding: 'utf8', ...opts })
  return {
    status: r.status,
    signal: r.signal,
    err: r.error ? String(r.error.message) : undefined,
    out: String(r.stdout ?? '').trim(),
    errout: String(r.stderr ?? '').trim(),
  }
}

const WS = '/workspace'
/** 与 sandbox.ts 的 UNSHARE_PREFIX 逐字一致。 */
const PREFIX = ['--mount', '--net', '--propagation', 'private']
const bashc = (s) => ['--', '/bin/bash', '-c', s]

/** 公共前段：造一个 lowerdir-only 的只读 overlay 新根（V1 之外都先试它，失败就报 SKIP 不崩）。 */
const mkOverlay = (dir) =>
  `mkdir -p ${dir} 2>/dev/null; mount -t overlay overlay -o lowerdir=/ ${dir} 2>&1 && echo MOUNT-OK || { echo MOUNT-FAIL; exit 0; }`

const cases = [
  // ---- 原语层：overlay 能不能挂、挂了是不是只读 ----
  [
    'V1 overlay lowerdir-only 能否挂上（内核/seccomp）',
    [...PREFIX, ...bashc(['mkdir -p /tmp/ov1', 'mount -t overlay overlay -o lowerdir=/ /tmp/ov1 2>&1', 'echo V1-status=$?', 'grep -c overlay /proc/filesystems', 'mount | grep -c " /tmp/ov1 "'].join('\n'))],
  ],
  [
    'V2 挂上后是否天然只读（写 /usr、写顶层、写 /etc）',
    [...PREFIX, ...bashc([
      mkOverlay('/tmp/ov2'),
      '(touch /tmp/ov2/usr/.daluo-v2 2>/dev/null && echo V2-USR-WRITABLE-BAD) || echo V2-USR-RO-OK',
      '(touch /tmp/ov2/.daluo-v2 2>/dev/null && echo V2-TOP-WRITABLE-BAD) || echo V2-TOP-RO-OK',
      '(touch /tmp/ov2/etc/.daluo-v2 2>/dev/null && echo V2-ETC-WRITABLE-BAD) || echo V2-ETC-RO-OK',
    ].join('\n'))],
  ],
  [
    'V3 只读根上 bind 工作区——工作区可写吗（可写 bash 的关键）',
    [...PREFIX, ...bashc([
      mkOverlay('/tmp/ov3'),
      `(mount --bind ${WS} /tmp/ov3/workspace 2>&1 && echo V3-BIND-OK) || echo V3-BIND-FAIL`,
      `(touch /tmp/ov3/workspace/.daluo-v3 2>/dev/null && echo V3-WS-WRITABLE-OK && rm -f /tmp/ov3/workspace/.daluo-v3) || echo V3-WS-NOT-WRITABLE`,
      'echo V3-real-ws=$(test -e ' + WS + '/.daluo-v3 && echo leaked || echo clean)',
    ].join('\n'))],
  ],
  [
    'V4 pivot_root 切进 overlay 新根成不成',
    [...PREFIX, ...bashc([
      'mkdir -p /mnt/.daluo-putold 2>/dev/null',
      mkOverlay('/tmp/ov4'),
      'mount --bind ' + WS + ' /tmp/ov4/workspace 2>/dev/null && echo V4-BIND-OK || echo V4-BIND-FAIL',
      'cd /tmp/ov4 && pivot_root . mnt/.daluo-putold 2>&1 && echo V4-PIVOT-OK || echo V4-PIVOT-FAIL',
      'echo V4-after-pivot-pwd=$(pwd)',
    ].join('\n'))],
  ],
  [
    'V5 端到端：新根 + 绑定 ws + 禁网 + 三项查验（写 ws / 写 /usr / 连不出去）',
    [...PREFIX, ...bashc([
      'mkdir -p /mnt/.daluo-putold 2>/dev/null',
      mkOverlay('/tmp/ov5'),
      'mount --bind ' + WS + ' /tmp/ov5/workspace 2>/dev/null',
      'cd /tmp/ov5 && pivot_root . mnt/.daluo-putold 2>/dev/null || { echo V5-PIVOT-FAIL; exit 0; }',
      'cd /workspace 2>/dev/null || cd /',
      '(touch .daluo-v5 >/dev/null 2>&1 && echo V5-WS-WRITABLE-OK && rm -f .daluo-v5) || echo V5-WS-NOT-WRITABLE',
      '(touch /usr/.daluo-v5 2>/dev/null && echo V5-USR-WRITABLE-BAD) || echo V5-USR-RO-OK',
      '(touch /daluo-v5 2>/dev/null && echo V5-ROOT-WRITABLE-BAD) || echo V5-ROOT-RO-OK',
      'echo V5-uid=$(id -u) V5-pwd=$(pwd)',
      'timeout 3 bash -c "exec 3<>/dev/tcp/1.1.1.1/80" 2>/dev/null && echo V5-NET-OK-BAD || echo V5-NET-BLOCKED-OK',
    ].join('\n'))],
  ],
  [
    'V6 备选：chroot 进新根（不用 pivot_root，若 pivot 受限）',
    [...PREFIX, ...bashc([
      mkOverlay('/tmp/ov6'),
      'mount --bind ' + WS + ' /tmp/ov6/workspace 2>/dev/null',
      'chroot /tmp/ov6 /bin/bash -c "cd /workspace && echo V6-CHROOT-OK && (touch .daluo-v6 && echo V6-WS-WRITABLE-OK && rm -f .daluo-v6) || echo V6-WS-NOT-WRITABLE; (touch /usr/.daluo-v6 2>/dev/null && echo V6-USR-WRITABLE-BAD) || echo V6-USR-RO-OK" 2>&1',
    ].join('\n'))],
  ],
  [
    'V7 对照：overlay + tmpfs upperdir（应可写 ⇒ 证 V2 只读来自「无 upperdir」）',
    [...PREFIX, ...bashc([
      'mkdir -p /tmp/up /tmp/wk /tmp/ov7',
      'mount -t tmpfs tmpfs /tmp/up 2>/dev/null',
      'mkdir -p /tmp/up/u /tmp/up/w',
      'mount -t overlay overlay -o lowerdir=/,upperdir=/tmp/up/u,workdir=/tmp/up/w /tmp/ov7 2>&1 && echo V7-MOUNT-OK || echo V7-MOUNT-FAIL',
      '(touch /tmp/ov7/usr/.daluo-v7 2>/dev/null && echo V7-WRITABLE-OK-COPYUP && rm -f /tmp/ov7/usr/.daluo-v7) || echo V7-WRITABLE-FAIL',
    ].join('\n'))],
  ],
  [
    'V8 overlay 选项面：userxattr / metacopy 是否是挂不上时的替代',
    [...PREFIX, ...bashc([
      'mkdir -p /tmp/ov8a /tmp/ov8b',
      'mount -t overlay overlay -o lowerdir=/,userxattr /tmp/ov8a 2>&1 && echo V8-USERXATTR-OK || echo V8-USERXATTR-FAIL',
      'mount -t overlay overlay -o lowerdir=/,metacopy=on /tmp/ov8b 2>&1 && echo V8-METACOPY-OK || echo V8-METACOPY-FAIL',
    ].join('\n'))],
  ],
]

export function runDiagnostics() {
  return {
    when: new Date().toISOString(),
    round: 6,
    nodeVersion: process.version,
    cwd: process.cwd(),
    env: {
      whichUnshare: sh('sh', ['-c', 'command -v unshare']),
      unshareVersion: sh('unshare', ['--version']),
      uid: sh('sh', ['-c', 'id -u']),
      kernel: sh('sh', ['-c', 'uname -r']),
      filesystems: sh('sh', ['-c', 'grep -E "overlay|tmpfs|proc" /proc/filesystems']),
      capEff: sh('sh', ['-c', 'grep CapEff /proc/self/status']),
      whichMount: sh('sh', ['-c', 'command -v mount']),
      mntList: sh('sh', ['-c', 'ls -la /mnt 2>&1 | head -6']),
      wsIsMount: sh('sh', ['-c', 'grep -c " /workspace " /proc/self/mountinfo']),
    },
    cases: cases.map(([name, args]) => {
      const r = sh('unshare', args)
      return { name, argv: ['unshare', ...args].join(' ').slice(0, 420), status: r.status, signal: r.signal, err: r.err, out: r.out, errout: r.errout }
    }),
  }
}
