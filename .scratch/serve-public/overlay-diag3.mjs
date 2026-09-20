/**
 * 定向诊断（第 8 轮）：**生产候选形态**端到端验干净。
 *
 * 第 7 轮的判决：
 *   单 lower 无 upper 挂不上（W1 ✘ / W2 ✘），多 lower 无 upper 能挂（W3 ✔）——overlay 的怪脾性，别去猜。
 *   **`mount -o ro` 在初始挂载时就给只读 overlay（W5a ✔ / W7 ✔）**——**不是 MS_REMOUNT**，绕开容器限制。
 *   W6（COW 变体）外部核验：真根树 /usr 探针**不存在**、真工作区探针**存在**、禁网 ✔。
 *   ⇒ B 的正路：`-o ro` overlay 新根（只读由**初始标志**保证）+ bind 工作区。
 *
 * W7 的「工作区可写」被污染：脚本里 `touch .x >/dev/null` 的重定向撞上只读的 /dev/null，
 * 挂的是**重定向**不是 touch。—— 本轮重测，且不靠 `>/dev/null`。
 *
 * 候选形态（X1）逐条验：
 *   ro-overlay 新根 + bind 工作区 + bind /dev + tmpfs /tmp + 新 proc + pivot_root + 卸旧根
 *   验：写工作区 ✔并且**真落盘**（外部核）/ 写 /usr 拒（EROFS）/ /dev/null 可写 / /tmp 可写 /
 *       /proc 读得到 / 连不出去 / 写 /usr 不落真根树（外部核）
 * X4 = COW 变体（不加 ro）：根可写但写进 tmpfs，外部核「真根树不被改」。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'

const sh = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { timeout: 30000, encoding: 'utf8', ...opts })
  return { status: r.status, signal: r.signal, err: r.error ? String(r.error.message) : undefined, out: String(r.stdout ?? '').trim(), errout: String(r.stderr ?? '').trim() }
}

const WS = '/workspace'
const PREFIX = ['--mount', '--net', '--propagation', 'private']
const bashc = (s) => ['--', '/bin/bash', '-c', s]

/** 造只读新根（overlay 要求 upperdir+workdir 才肯挂；`-o ro` 让合并视图只读——初始标志，非 remount）。 */
const mkRoRoot = (root, ro) => [
  'mkdir -p /tmp/.sb-up',
  'mount -t tmpfs tmpfs /tmp/.sb-up 2>/dev/null || true',
  'mkdir -p /tmp/.sb-up/u /tmp/.sb-up/w',
  `mkdir -p ${root}`,
  `mount ${ro ? '-o ro ' : ''}-t overlay overlay -o lowerdir=/,upperdir=/tmp/.sb-up/u,workdir=/tmp/.sb-up/w ${root} 2>&1 || { echo ROOT-MOUNT-FAIL; exit 0; }`,
  'echo ROOT-MOUNT-OK',
]

/** 进新根前挂上「必须可写」的几件（bind 真工作区 / bind /dev / tmpfs /tmp / 新 proc），再 pivot。 */
const enter = (root) => [
  `mount --bind ${WS} ${root}/workspace 2>&1 && echo BIND-WS-OK || echo BIND-WS-FAIL`,
  `mount --bind /dev ${root}/dev 2>&1 && echo BIND-DEV-OK || echo BIND-DEV-FAIL`,
  `mount -t tmpfs tmpfs ${root}/tmp 2>&1 && echo TMPFS-TMP-OK || echo TMPFS-TMP-FAIL`,
  `mount -t proc proc ${root}/proc 2>&1 && echo NEWPROC-OK || echo NEWPROC-FAIL`,
  `cd ${root} && pivot_root . mnt 2>&1 && echo PIVOT-OK || { echo PIVOT-FAIL; exit 0; }`,
  'cd / 2>/dev/null || true',
  'umount -l /mnt 2>/dev/null && echo OLDROOT-DETACHED || echo OLDROOT-DETACH-SKIP',
]

const verify = [
  'echo V-pwd=$(pwd) V-uid=$(id -u)',
  '(touch /workspace/.daluo-sb8-ws && echo V-WS-WRITE-OK) || echo V-WS-WRITE-FAIL',
  '(touch /usr/.daluo-sb8-root 2>/dev/null && echo V-USR-WRITABLE-BAD) || echo V-USR-RO-OK',
  '(echo x > /dev/null 2>/dev/null && echo V-DEVNULL-OK) || echo V-DEVNULL-FAIL',
  '(echo x > /tmp/.daluo-sb8-tmp && echo V-TMP-WRITE-OK && rm -f /tmp/.daluo-sb8-tmp) || echo V-TMP-WRITE-FAIL',
  '(test -d /proc/self && echo V-PROC-OK) || echo V-PROC-FAIL',
  'timeout 3 bash -c "exec 3<>/dev/tcp/1.1.1.1/80" 2>/dev/null && echo V-NET-OK-BAD || echo V-NET-BLOCKED-OK',
  'command -v node >/dev/null && node -e "console.log(\'V-NODE-OK\')" 2>/dev/null || echo V-NODE-SKIP',
]

const cases = [
  ['X1 候选形态：ro 新根 + bind ws/dev + tmpfs /tmp + 新 proc + pivot + 卸旧根', [...PREFIX, ...bashc(['set -e', ...mkRoRoot('/tmp/.sb-root', true), ...enter('/tmp/.sb-root'), ...verify].join('\n'))]],
  ['X2 X1 去掉「新 proc」（看容器 /proc 够不够用，少一步）', [...PREFIX, ...bashc(['set -e', ...mkRoRoot('/tmp/.sb-root2', true),
    `mount --bind ${WS} /tmp/.sb-root2/workspace 2>&1 && echo BIND-WS-OK || echo BIND-WS-FAIL`,
    `mount --bind /dev /tmp/.sb-root2/dev 2>&1 && echo BIND-DEV-OK || echo BIND-DEV-FAIL`,
    `mount -t tmpfs tmpfs /tmp/.sb-root2/tmp 2>&1 && echo TMPFS-TMP-OK || echo TMPFS-TMP-FAIL`,
    'cd /tmp/.sb-root2 && pivot_root . mnt 2>&1 && echo PIVOT-OK || { echo PIVOT-FAIL; exit 0; }',
    'cd / 2>/dev/null || true', 'umount -l /mnt 2>/dev/null && echo OLDROOT-DETACHED || echo OLDROOT-DETACH-SKIP',
    '(touch /workspace/.daluo-sb8-ws2 && echo V-WS-WRITE-OK) || echo V-WS-WRITE-FAIL',
    '(touch /usr/.daluo-sb8-root2 2>/dev/null && echo V-USR-WRITABLE-BAD) || echo V-USR-RO-OK',
    '(test -d /proc/self && echo V-PROC-OK) || echo V-PROC-FAIL',
  ].join('\n'))]],
  ['X3 为什么必须绑 /dev：ro 新根里 /dev/null 原样是什么', [...PREFIX, ...bashc(['set -e', ...mkRoRoot('/tmp/.sb-root3', true),
    `mount --bind ${WS} /tmp/.sb-root3/workspace 2>/dev/null`,
    'cd /tmp/.sb-root3 && pivot_root . mnt 2>/dev/null || { echo PIVOT-FAIL; exit 0; }', 'cd / 2>/dev/null || true',
    '(echo x > /dev/null 2>/dev/null && echo DEVNULL-OK) || echo DEVNULL-RO（所以要 bind /dev）',
    '(test -d /proc/self && echo PROC-OK) || echo PROC-FAIL',
  ].join('\n'))]],
  ['X4 COW 变体（不加 ro）：根可写但落 tmpfs —— 外部核「真根树不被改」', [...PREFIX, ...bashc(['set -e', ...mkRoRoot('/tmp/.sb-root4', false), ...enter('/tmp/.sb-root4'), ...verify].join('\n'))]],
]

export function runDiagnostics() {
  for (const p of ['/usr/.daluo-sb8-root', '/usr/.daluo-sb8-root2', '/workspace/.daluo-sb8-ws', '/workspace/.daluo-sb8-ws2']) {
    try { rmSync(p, { force: true }) } catch { /* ignore */ }
  }
  const results = cases.map(([name, args]) => {
    const r = sh('unshare', args)
    return { name, argv: ['unshare', ...args].join(' ').slice(0, 420), status: r.status, signal: r.signal, err: r.err, out: r.out, errout: r.errout }
  })
  const after = {
    realUsrProbeExists: existsSync('/usr/.daluo-sb8-root'),
    realUsrProbe2Exists: existsSync('/usr/.daluo-sb8-root2'),
    realWsProbeExists: existsSync('/workspace/.daluo-sb8-ws'),
    realWsProbe2Exists: existsSync('/workspace/.daluo-sb8-ws2'),
  }
  for (const p of ['/usr/.daluo-sb8-root', '/usr/.daluo-sb8-root2', '/workspace/.daluo-sb8-ws', '/workspace/.daluo-sb8-ws2']) {
    try { rmSync(p, { force: true }) } catch { /* ignore */ }
  }
  return {
    when: new Date().toISOString(), round: 8, nodeVersion: process.version, cwd: process.cwd(),
    env: { unshareVersion: sh('unshare', ['--version']), kernel: sh('sh', ['-c', 'uname -r']), usrBaseline: sh('sh', ['-c', '(touch /usr/.b 2>/dev/null && echo USR-WRITABLE && rm -f /usr/.b) || echo USR-RO']) },
    cases: results,
    after,
  }
}
