/**
 * 云端容器 bwrap 失败诊断（**一次性排查工具，不进产品**）。第四轮。
 *
 * ── 前三轮已确证（全部有原始输出为依据）──────────────────────────
 * 环境：Ubuntu 24.04 / 内核 6.6.117 / 容器内 uid=0（userns 0→100000，CapEff 全开）/ 平台是 **Sysbox**
 *       / bwrap **0.9.0** / `/bin` `/lib` `/lib64` `/sbin` 均 symlink → `usr/*` / `cwd=/workspace`
 *
 * ① **`--proc /proc` 挂**，元凶是被 Docker 用 devtmpfs 的 `/null` **设备节点盖住**的 `/proc/interrupts`
 *    （mountinfo `4052 3842 0:5 /null /.oldroot/proc/interrupts … devtmpfs`）⇒ bwrap 递归重挂子挂载时
 *    ENOTDIR：`remount "/newroot/proc/interrupts": Not a directory`。
 * ② 新建 procfs 的路（`--unshare-pid`/`--unshare-all`/`--unshare-user` + `--proc`）**全部被挡**（ENOENT/EPERM/EINVAL）。
 * ③ **`--bind <rw>` 在本容器里无一例外全挂**，连 `--bind / /` 也一样；`--bind-try` 同样挂：
 *    `Unable to remount destination "/newroot/<x>" with correct flags: No such file or directory`。
 *    而 **`--ro-bind` 一律通过**（含 `--ro-bind / /`、`--ro-bind /proc /proc`、`--ro-bind ws ws`）。
 *    差别：可写绑定需要一次 `MS_REMOUNT` 去清掉继承的只读标志，只读绑定把 `MS_RDONLY` 直接放进首次
 *    `MS_BIND` ⇒ **挂的不是 bind 本身，是那次 remount**。
 * ④ `--dev /dev`、`--dev-bind /dev /dev` 单独都通过。
 *
 * ── 本轮要回答（决定"云端还能不能有可写工作区"这个设计前提）──────────
 *  · `--tmpfs` 可用吗？（它也是"造一个可写挂载"，但不走 `--bind`）
 *  · `--bind` 的失败能否靠 `--unshare-user` / `--unshare-all` / `--new-session` 等换掉？
 *  · **换掉 bwrap 这条路线**：容器自带 util-linux 2.39.3，`unshare -m` + `mount --bind` 行不行？
 *  · 「全只读沙箱 + 可写 /tmp」这套是否可用、隔离是否真成立（对照组：容器本身的写/网能力）。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, readFileSync, readlinkSync } from 'node:fs'
import { cwd } from 'node:process'

const clip = (s, n) => (typeof s === 'string' ? s.slice(0, n) : '')

const sh = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 12_000, maxBuffer: 8 * 1024 * 1024, ...opts })
  return {
    status: r.status ?? null,
    signal: r.signal ?? null,
    err: r.error ? String(r.error.message) : null,
    out: clip(r.stdout ?? '', 4000),
    errout: clip(r.stderr ?? '', 4000),
  }
}

const pathKind = (p) => {
  if (!existsSync(p)) return 'MISSING'
  try {
    const st = lstatSync(p)
    if (st.isSymbolicLink()) return `symlink -> ${readlinkSync(p)}`
    if (st.isDirectory()) return 'dir'
    if (st.isFile()) return 'file'
    if (st.isFIFO()) return 'fifo'
    if (st.isCharacterDevice()) return `chardev ${st.rdev}`
    if (st.isBlockDevice()) return 'blockdev'
    if (st.isSocket()) return 'socket'
    return 'other'
  } catch (e) {
    return `stat 失败：${String(e)}`
  }
}

const mountInfo = () => {
  try {
    return readFileSync('/proc/self/mountinfo', 'utf8').split('\n').filter((l) => l.trim() !== '')
  } catch (e) {
    return [`(读不到 /proc/self/mountinfo：${String(e)})`]
  }
}

function buildCases(ws) {
  const net = ['--unshare-net']
  const base = [...net, '--ro-bind', '/', '/']
  const bash = (script) => ['--chdir', ws, '/bin/bash', '-c', script]
  const NETCHK = 'if exec 3<>/dev/tcp/1.1.1.1/80 2>/dev/null; then echo 可连出去; else echo 连不出去; fi'

  return [
    ['A0 基线：--ro-bind / / true（已知 PASS，作对照）', [...base, '/bin/true']],

    ['R1 tmpfs 可用吗：--ro-bind / / --tmpfs /tmp true', [...base, '--tmpfs', '/tmp', '/bin/true']],
    ['R2 tmpfs 当 ws：--tmpfs /workspace + 写文件', [...base, '--tmpfs', ws, ...bash('echo hi > f && cat f && echo R2-tmpfs-可写')]],
    ['R3 --bind ws 但不 --unshare-net', ['--bind', ws, ws, '/bin/true']],
    ['R4 --bind /tmp /tmp（普通目录）', [...net, '--bind', '/tmp', '/tmp', '/bin/true']],

    ['R5 --unshare-user + --bind ws', [...net, '--unshare-user', '--bind', ws, ws, '/bin/true']],
    ['R6 --unshare-user --unshare-pid + --bind ws', [...net, '--unshare-user', '--unshare-pid', '--bind', ws, ws, '/bin/true']],
    ['R7 --unshare-user + --ro-bind / / + --bind ws', [...net, '--unshare-user', '--ro-bind', '/', '/', '--bind', ws, ws, '/bin/true']],
    ['R8 --new-session + --ro-bind / / + --bind ws', [...net, '--new-session', '--ro-bind', '/', '/', '--bind', ws, ws, '/bin/true']],
    ['R9 --unshare-all --share-net + --ro-bind / / + --bind ws', ['--unshare-all', '--share-net', '--ro-bind', '/', '/', '--bind', ws, ws, '/bin/true']],
    ['R10 --unshare-cgroup-try + --ro-bind / / + --bind ws', [...net, '--unshare-cgroup-try', '--ro-bind', '/', '/', '--bind', ws, ws, '/bin/true']],
    ['R11 --ro-bind / / + --bind ws + --tmpfs /tmp + --dev /dev（全候选）', [...base, '--tmpfs', '/tmp', '--dev', '/dev', '--bind', ws, ws, ...bash('echo R11-ok')]],

    ['S1 换路线：unshare -m + mount --bind ws ws', ['/usr/bin/unshare', '-m', '/bin/bash', '-c', `mount --bind ${ws} ${ws} && echo S1-util-linux-bind-ok`]],
    ['S2 换路线：unshare -m + mount -t tmpfs /tmp', ['/usr/bin/unshare', '-m', '/bin/bash', '-c', 'mount -t tmpfs none /tmp && echo x > /tmp/f && echo S2-util-linux-tmpfs-ok']],
    ['S3 换路线：unshare -m + mount -t proc /proc', ['/usr/bin/unshare', '-m', '/bin/bash', '-c', 'mount -t proc proc /proc 2>&1 | head -1; echo S3-done']],
    ['S4 换路线：unshare -mn + 禁网查验', ['/usr/bin/unshare', '-mn', '/bin/bash', '-c', NETCHK + '; echo S4-done']],
    ['S5 换路线：unshare -mn + mount --bind + chroot？', ['/usr/bin/unshare', '-mn', '/bin/bash', '-c', `mount --bind ${ws} ${ws} && echo S5-bind-ok; ${NETCHK}`]],

    ['V1 只读档可用性：--ro-bind / / + --tmpfs /tmp + --dev /dev + 读 ws', [...base, '--tmpfs', '/tmp', '--dev', '/dev', ...bash('wc -c index.js > /dev/null && echo V1-读ws-ok; echo x > /dev/null && echo V1-写devnull-ok; touch /tmp/f && echo V1-写tmp-ok')]],
    ['V2 只读档：ws 也 --ro-bind ⇒ 写 ws 应被拒', [...base, '--ro-bind', ws, ws, '--tmpfs', '/tmp', '--dev', '/dev', ...bash('touch .diag-ro 2>&1|head -1; echo V2-已尝试')]],
    ['V3 只读档：写 /usr /etc 应被拒', [...base, '--ro-bind', ws, ws, '--tmpfs', '/tmp', '--dev', '/dev', ...bash('touch /usr/.x 2>&1|head -1; touch /etc/.x 2>&1|head -1; echo V3-已尝试')]],
    ['V4 只读档：禁网查验', [...base, '--ro-bind', ws, ws, '--tmpfs', '/tmp', '--dev', '/dev', ...bash(NETCHK)]],

    ['C1 对照·容器本身（不经 bwrap）的写能力', ['/bin/bash', '-c', 'echo x > /root/.diag-c 2>&1 && echo C1-可写/root || echo C1-不可写/root; rm -f /root/.diag-c']],
    ['C2 对照·容器本身的网络能力', ['/bin/bash', '-c', NETCHK]],
  ]
}

export function runDiagnostics() {
  const ws = cwd()
  const report = {
    when: new Date().toISOString(),
    round: 4,
    nodeVersion: process.version,
    cwd: ws,
    kernel: { uname: sh('uname', ['-a']).out.trim() },
    bwrapVersion: (sh('bwrap', ['--version']).errout || sh('bwrap', ['--version']).out).trim(),
    unshareVersion: (sh('unshare', ['--version']).errout || sh('unshare', ['--version']).out).trim(),
    pathKinds: Object.fromEntries(['/', '/workspace', '/proc', '/dev', '/tmp', '/.oldroot'].map((p) => [p, pathKind(p)])),
    /** 根挂载的传播属性：`shared:` / `master:` 是 Sysbox 的痕迹，也与 remount 行为相关。 */
    rootMount: mountInfo().filter((l) => l.split(' ')[4] === '/').map((l) => clip(l, 340)),
    propagation: (sh('findmnt', ['-o', 'TARGET,PROPAGATION,OPTIONS', '/']).out || sh('findmnt', ['-o', 'TARGET,PROPAGATION,OPTIONS', '/']).errout).trim(),
    cases: buildCases(ws).map(([name, args]) => {
      /**
       * 用例有两种写法：bwrap 的参数（首项以 `-` 开头，命令名补 `bwrap`）与**完整 argv**
       * （首项是可执行文件，如 `/usr/bin/unshare`、`/bin/bash`）。
       * 上一轮的 bug 就是把两种混在一起、又把首项当命令 ⇒ 曾 spawn 出 `--unshare-net`。
       */
      const isBwrapArgs = args[0].startsWith('-')
      const command = isBwrapArgs ? 'bwrap' : args[0]
      const argv = isBwrapArgs ? args : args.slice(1)
      const r = sh(command, argv)
      return { name, argv: `${command} ${argv.join(' ')}`, status: r.status, signal: r.signal, err: r.err, out: r.out.trim(), errout: r.errout.trim() }
    }),
  }
  return report
}
