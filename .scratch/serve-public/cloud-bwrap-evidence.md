# 云端容器 bwrap 失败：四轮公网诊断的原始证据

> 本文件由 `.scratch/serve-public/collect-evidence.mjs` **从原始 JSON 逐字搬运**生成，不是手抄。
> 诊断方式：把 `bwrap-diag.mjs` 随部署包发到运行中的云端容器，由 `index.js` 在 server 起来后延时执行，
> 结果写 cwd 内 `diag.txt`，再用 `GET /file?path=diag.txt`（带会话 cookie）取回 —— **全程不需要模型**。

## 为什么会有这份文件

`spec/sandbox.md` 只预料到「容器/CI 里 userns 被禁」这一种失败。实测是**更深一层、且不止一处**：
探针（`bwrap --unshare-net --ro-bind / / /bin/true`）**通过**，而真参数**挂**。
本文件把「哪条参数、因何失败」钉在原始输出上，供设计取舍与后续回归使用。

## 第 2 轮：逐条归因（`--proc` vs `--dev`）

结论：**`--proc /proc` 是唯一挂掉的参数**（`--dev /dev` 单独通过、基线通过）。
新建 procfs 的路（`--unshare-pid` / `--unshare-all` / `--unshare-user` + `--proc`）全部被挡。
`--ro-bind` / `--dev-bind` / `--ro-bind / /` 一律通过；凡带 `--bind` 的全挂。

| # | 用例 | 结果 | stdout / stderr（原文） |
|---|---|---|---|
| 1 | A 基线：--unshare-net --ro-bind / / true | ✔ 通过 | — |
| 2 | B 基线：--ro-bind / / true（不去网） | ✔ 通过 | — |
| 3 | C 归因：基线 + --proc /proc | ✘ 失败 (1) | err: bwrap: Can't bind mount oldroot/proc on /newroot/proc: Unable to apply mount flags: remount "/newroot/proc/interrupts": Not a directory |
| 4 | D 归因：基线 + --dev /dev | ✔ 通过 | — |
| 5 | E 归因：基线 + --proc + --dev（真参数那两条） | ✘ 失败 (1) | err: bwrap: Can't bind mount oldroot/proc on /newroot/proc: Unable to apply mount flags: remount "/newroot/proc/interrupts": Not a directory |
| 6 | F 假设①：--unshare-pid + --proc /proc | ✘ 失败 (1) | err: bwrap: Can't mount proc on /newroot/proc: No such file or directory |
| 7 | G 假设①：--unshare-pid 单独（其它不变） | ✔ 通过 | — |
| 8 | H 假设①：--unshare-all + --proc + --dev | ✘ 失败 (1) | err: bwrap: Can't mount proc on /newroot/proc: Operation not permitted |
| 9 | I 假设①：--unshare-user + --unshare-pid + --proc | ✘ 失败 (1) | err: bwrap: Can't mount proc on /newroot/proc: Invalid argument |
| 10 | J 假设①：--unshare-pid --unshare-ipc --unshare-uts + --proc | ✘ 失败 (1) | err: bwrap: Can't mount proc on /newroot/proc: No such file or directory |
| 11 | K 替代：--ro-bind /proc /proc（不新建 procfs） | ✔ 通过 | — |
| 12 | L 替代：--dev-bind /dev /dev（不新建 devtmpfs） | ✔ 通过 | — |
| 13 | M 替代：--ro-bind /proc + --dev-bind /dev | ✔ 通过 | — |
| 14 | N 替代：--ro-bind /proc + --ro-bind /dev | ✔ 通过 | — |
| 15 | O 真参数·现状（--proc + --dev + 白名单 + bash） | ✘ 失败 (1) | err: bwrap: Can't bind mount oldroot/proc on /newroot/proc: Unable to apply mount flags: remount "/newroot/proc/interrupts": Not a directory |
| 16 | P 真参数·候选①（--unshare-pid + --proc + --dev） | ✘ 失败 (1) | err: bwrap: Can't mount proc on /newroot/proc: No such file or directory |
| 17 | Q 真参数·候选②（--unshare-pid + --unshare-ipc + --proc + --dev） | ✘ 失败 (1) | err: bwrap: Can't mount proc on /newroot/proc: No such file or directory |
| 18 | R 真参数·候选③（--ro-bind /proc + --dev-bind /dev） | ✘ 失败 (1) | err: bwrap: Can't bind mount /oldroot/workspace on /newroot/workspace: Unable to remount destination "/newroot/workspace" with correct flags: No such file or directory |
| 19 | S 真参数·候选④（只挂 --dev，不碰 proc） | ✘ 失败 (1) | err: bwrap: Can't bind mount /oldroot/workspace on /newroot/workspace: Unable to remount destination "/newroot/workspace" with correct flags: No such file or directory |
| 20 | T 真参数·候选⑤（proc/dev 都不挂） | ✘ 失败 (1) | err: bwrap: Can't bind mount /oldroot/workspace on /newroot/workspace: Unable to remount destination "/newroot/workspace" with correct flags: No such file or directory |
| 21 | U 验禁网（候选②）：应连不出去 | ✘ 失败 (1) | err: bwrap: Can't mount proc on /newroot/proc: No such file or directory |
| 22 | V 验写白名单（候选②）：ws 可写 / 外部不可写 | ✘ 失败 (1) | err: bwrap: Can't mount proc on /newroot/proc: No such file or directory |
| 23 | W 验 pidns（候选②）：/proc 里的进程数 | ✘ 失败 (1) | err: bwrap: Can't mount proc on /newroot/proc: No such file or directory |
| 24 | X 验 /dev（候选②）：/dev/null 与设备面 | ✘ 失败 (1) | err: bwrap: Can't mount proc on /newroot/proc: No such file or directory |
| 25 | Y 验沙箱内看不见宿主根：/.oldroot 与 / 顶层 | ✘ 失败 (1) | err: bwrap: Can't mount proc on /newroot/proc: No such file or directory |

### 第 2 轮关键发现原文

- `/proc/interrupts` 的真实类型：`chardev 1:3` —— `stat` 原文 `character special file 666 0 1:3`，
  即 **`/dev/null` 的设备号**，说明它被设备节点盖住，不是普通文件。
- `mountsOldroot` 里可见元凶那一行：

```
4052 3842 0:5 /null /.oldroot/proc/interrupts rw,nosuid master:2 - devtmpfs devtmpfs rw,size=4096k,...
4055 3842 0:5 /null /.oldroot/proc/keys       rw,nosuid master:2 - devtmpfs devtmpfs ...
4081 3842 0:5 /null /.oldroot/proc/latency_stats rw,nosuid master:2 - devtmpfs devtmpfs ...
```

### 第 2 轮环境事实

- 内核 / identity：`Linux 21a172949d17 6.6.117-45.11.6.tl4.x86_64 #1 SMP Wed Jul 29 22:36:58 CST 2026 x86_64 x86_64 x86_64 GNU/Linux` / `uid=0(root) gid=0(root) groups=0(root)`
- bwrap：`/usr/bin/bwrap` `bubblewrap 0.9.0`
- util-linux：`unshare from util-linux 2.39.3`
- uid_map / gid_map：`0     100000      65536` / `0     100000      65536`
- 命名空间（self / init）：`{"user":"user:[4026533602]","pid":"pid:[4026533700]","net":"net:[4026534269]","mnt":"mnt:[4026533697]"}` / `{"user":"user:[4026533602]","pid":"pid:[4026533700]","mnt":"mnt:[4026533697]"}`
- /proc/self/status（节选）：`Uid:	0	0	0	0 ⏎ Gid:	0	0	0	0 ⏎ NSpid:	72045 ⏎ CapInh:	000001ffffffffff ⏎ CapPrm:	000001ffffffffff ⏎ CapEff:	000001ffffffffff ⏎ CapBnd:	000001ffffffffff ⏎ CapAmb:	000001ffffffffff ⏎ NoNewPrivs:	0 ⏎ Seccomp:	2 ⏎ Seccomp_filters:	2 ⏎`
- 相关环境变量：`{"_CONTAINERS_USERNS_CONFIGURED":"","container":"oci","QTWEBENGINE_DISABLE_SANDBOX":"1","X_IDE_IS_CLOUDSTUDIO":"TRUE","SANDBOX_LOG_FORWARD":"1"}`
- 路径类型：`{"/":"dir","/.oldroot":"dir","/proc":"dir","/proc/interrupts":"chardev","/dev":"dir","/usr":"dir","/bin":"symlink -> usr/bin","/lib":"symlink -> usr/lib","/lib64":"symlink -> usr/lib64","/sbin":"symlink -> usr/sbin","/etc":"dir","/tmp":"dir"}`
- /proc/interrupts：`{"kind":"chardev","stat":"character special file 666 0 1:3","head":"","headErr":""}`
- `/.oldroot` 性质：`dir`；`readlink /proc/self/root` = `/`

## 第 3 轮：二分 `--bind`（并修掉第 1 轮的 harness bug）

结论：**`--bind`（可写绑定）在本容器里无一例外全挂** —— 连 `--bind / /`、`--bind-try` 都挂；
`--ro-bind` 一律通过，`--ro-bind ws ws`（只读档）通过且写被拒（`Read-only file system`）。
差别在于：只读绑把 `MS_RDONLY` 放进首次 `MS_BIND`，可写绑必须再做一次 `MS_REMOUNT` 清掉继承标志。

| # | 用例 | 结果 | stdout / stderr（原文） |
|---|---|---|---|
| 1 | A0 基线：--unshare-net --ro-bind / / true | ✔ 通过 | — |
| 2 | A1 基线：--unshare-net --bind / / true（rw 绑根） | ✘ 失败 (1) | err: bwrap: Can't bind mount /oldroot/ on /newroot/: Unable to remount destination "/newroot" with correct flags: No such file or directory |
| 3 | B1 归因：只 --bind ws（无其它） | ✘ 失败 (1) | err: bwrap: Can't bind mount /oldroot/workspace on /newroot/workspace: Unable to remount destination "/newroot/workspace" with correct flags: No such file or directory |
| 4 | B2 归因：--ro-bind / / + --bind ws | ✘ 失败 (1) | err: bwrap: Can't bind mount /oldroot/workspace on /newroot/workspace: Unable to remount destination "/newroot/workspace" with correct flags: No such file or directory |
| 5 | B3 归因：--ro-bind /usr + --bind ws | ✘ 失败 (1) | err: bwrap: Can't bind mount /oldroot/workspace on /newroot/workspace: Unable to remount destination "/newroot/workspace" with correct flags: No such file or directory |
| 6 | B4 归因：B3 + --ro-bind /bin | ✘ 失败 (1) | err: bwrap: Can't bind mount /oldroot/workspace on /newroot/workspace: Unable to remount destination "/newroot/workspace" with correct flags: No such file or directory |
| 7 | B5 归因：B4 + --ro-bind /lib | ✘ 失败 (1) | err: bwrap: Can't bind mount /oldroot/workspace on /newroot/workspace: Unable to remount destination "/newroot/workspace" with correct flags: No such file or directory |
| 8 | B6 归因：全系统白名单 + --bind ws（= 现状真参数去掉 proc/dev） | ✘ 失败 (1) | err: bwrap: Can't bind mount /oldroot/workspace on /newroot/workspace: Unable to remount destination "/newroot/workspace" with correct flags: No such file or directory |
| 9 | B7 归因：rw 绑 /usr + --bind ws | ✘ 失败 (1) | err: bwrap: Can't bind mount /oldroot/usr on /newroot/usr: Unable to remount destination "/newroot/usr" with correct flags: No such file or directory |
| 10 | B8 归因：--bind ws 放最前（顺序） | ✘ 失败 (1) | err: bwrap: Can't bind mount /oldroot/workspace on /newroot/workspace: Unable to remount destination "/newroot/workspace" with correct flags: No such file or directory |
| 11 | B9 归因：--bind-try ws（宽松版） | ✘ 失败 (1) | err: bwrap: Can't bind mount /oldroot/workspace on /newroot/workspace: Unable to remount destination "/newroot/workspace" with correct flags: No such file or directory |
| 12 | D1 候选α：读根 + 写 ws + bash | ✘ 失败 (1) | err: bwrap: Can't bind mount /oldroot/workspace on /newroot/workspace: Unable to remount destination "/newroot/workspace" with correct flags: No such file or directory |
| 13 | D2 候选α：写 ws（应可）/ 写 /usr（应拒）/ 写 /etc（应拒） | ✘ 失败 (1) | err: bwrap: Can't bind mount /oldroot/workspace on /newroot/workspace: Unable to remount destination "/newroot/workspace" with correct flags: No such file or directory |
| 14 | D3 候选α：写 /dev/null（ro 挂载上的设备节点） | ✘ 失败 (1) | err: bwrap: Can't bind mount /oldroot/workspace on /newroot/workspace: Unable to remount destination "/newroot/workspace" with correct flags: No such file or directory |
| 15 | D4 候选α：写 /tmp（ro 根下多半不行） | ✘ 失败 (1) | err: bwrap: Can't bind mount /oldroot/workspace on /newroot/workspace: Unable to remount destination "/newroot/workspace" with correct flags: No such file or directory |
| 16 | D5 候选α：禁网是否真生效 | ✘ 失败 (1) | err: bwrap: Can't bind mount /oldroot/workspace on /newroot/workspace: Unable to remount destination "/newroot/workspace" with correct flags: No such file or directory |
| 17 | D6 候选α：proc 可见性与 pid 数 | ✘ 失败 (1) | err: bwrap: Can't bind mount /oldroot/workspace on /newroot/workspace: Unable to remount destination "/newroot/workspace" with correct flags: No such file or directory |
| 18 | D7 候选α：node 能否跑（云端 node v22.13.1） | ✘ 失败 (1) | err: bwrap: Can't bind mount /oldroot/workspace on /newroot/workspace: Unable to remount destination "/newroot/workspace" with correct flags: No such file or directory |
| 19 | D8 候选α + tmpfs /tmp：读 ws / 写 /tmp | ✘ 失败 (1) | err: bwrap: Can't bind mount /oldroot/workspace on /newroot/workspace: Unable to remount destination "/newroot/workspace" with correct flags: No such file or directory |
| 20 | E1 候选β：读根 + dev + tmpfs + 写 ws | ✘ 失败 (1) | err: bwrap: Can't bind mount /oldroot/workspace on /newroot/workspace: Unable to remount destination "/newroot/workspace" with correct flags: No such file or directory |
| 21 | E2 候选β：一次性四项查验 | ✘ 失败 (1) | err: bwrap: Can't bind mount /oldroot/workspace on /newroot/workspace: Unable to remount destination "/newroot/workspace" with correct flags: No such file or directory |
| 22 | E3 候选β：禁网 + 写白名单 两项硬查验 | ✘ 失败 (1) | err: bwrap: Can't bind mount /oldroot/workspace on /newroot/workspace: Unable to remount destination "/newroot/workspace" with correct flags: No such file or directory |
| 23 | F1 只读档：--ro-bind ws（plan 模式用），写应被拒 | ✔ 通过 | out: touch: cannot touch '.diag-ro': Read-only file system ⏎ F1-已尝试 |
| 24 | G1 候选β：沙箱内看得见什么（/ 顶层，含 /.oldroot 与否） | ✘ 失败 (1) | err: bwrap: Can't bind mount /oldroot/workspace on /newroot/workspace: Unable to remount destination "/newroot/workspace" with correct flags: No such file or directory |
| 25 | G2 候选β：/.oldroot 在沙箱里是否可达（平台自己的旧根） | ✘ 失败 (1) | err: bwrap: Can't bind mount /oldroot/workspace on /newroot/workspace: Unable to remount destination "/newroot/workspace" with correct flags: No such file or directory |

## 第 4 轮：能不能救、以及有没有别的路

结论：**救不了**（`--unshare-user` / `--unshare-pid` / `--new-session` / `--unshare-all --share-net` /
去掉 `--unshare-net` 全部无效）；**`--tmpfs` 可用** ⇒ 用 bwrap 能拼出的最好形态是
「全只读 + 可写 `/tmp` + 新 `/dev`」并且**端到端真验通过**（含禁网、写白名单）。
**替代路线可用**：`unshare -m` + `mount --bind` 成功，`unshare -mn` 禁网真生效 ⇒ 可写工作区要换 util-linux 后端。
对照组证明限制是真的：容器本身可写 `/root`、可连外网。

| # | 用例 | 结果 | stdout / stderr（原文） |
|---|---|---|---|
| 1 | A0 基线：--ro-bind / / true（已知 PASS，作对照） | ✔ 通过 | — |
| 2 | R1 tmpfs 可用吗：--ro-bind / / --tmpfs /tmp true | ✔ 通过 | — |
| 3 | R2 tmpfs 当 ws：--tmpfs /workspace + 写文件 | ✔ 通过 | out: hi ⏎ R2-tmpfs-可写 |
| 4 | R3 --bind ws 但不 --unshare-net | ✘ 失败 (1) | err: bwrap: Can't bind mount /oldroot/workspace on /newroot/workspace: Unable to remount destination "/newroot/workspace" with correct flags: No such file or directory |
| 5 | R4 --bind /tmp /tmp（普通目录） | ✘ 失败 (1) | err: bwrap: Can't bind mount /oldroot/tmp on /newroot/tmp: Unable to remount destination "/newroot/tmp" with correct flags: No such file or directory |
| 6 | R5 --unshare-user + --bind ws | ✘ 失败 (1) | err: bwrap: Can't bind mount /oldroot/workspace on /newroot/workspace: Unable to remount destination "/newroot/workspace" with correct flags: No such file or directory |
| 7 | R6 --unshare-user --unshare-pid + --bind ws | ✘ 失败 (1) | err: bwrap: Can't bind mount /oldroot/workspace on /newroot/workspace: Unable to remount destination "/newroot/workspace" with correct flags: No such file or directory |
| 8 | R7 --unshare-user + --ro-bind / / + --bind ws | ✘ 失败 (1) | err: bwrap: Can't bind mount /oldroot/workspace on /newroot/workspace: Unable to remount destination "/newroot/workspace" with correct flags: No such file or directory |
| 9 | R8 --new-session + --ro-bind / / + --bind ws | ✘ 失败 (1) | err: bwrap: Can't bind mount /oldroot/workspace on /newroot/workspace: Unable to remount destination "/newroot/workspace" with correct flags: No such file or directory |
| 10 | R9 --unshare-all --share-net + --ro-bind / / + --bind ws | ✘ 失败 (1) | err: bwrap: Can't bind mount /oldroot/workspace on /newroot/workspace: Unable to remount destination "/newroot/workspace" with correct flags: No such file or directory |
| 11 | R10 --unshare-cgroup-try + --ro-bind / / + --bind ws | ✘ 失败 (1) | err: bwrap: Can't bind mount /oldroot/workspace on /newroot/workspace: Unable to remount destination "/newroot/workspace" with correct flags: No such file or directory |
| 12 | R11 --ro-bind / / + --bind ws + --tmpfs /tmp + --dev /dev（全候选） | ✘ 失败 (1) | err: bwrap: Can't bind mount /oldroot/workspace on /newroot/workspace: Unable to remount destination "/newroot/workspace" with correct flags: No such file or directory |
| 13 | S1 换路线：unshare -m + mount --bind ws ws | ✔ 通过 | out: S1-util-linux-bind-ok |
| 14 | S2 换路线：unshare -m + mount -t tmpfs /tmp | ✔ 通过 | out: S2-util-linux-tmpfs-ok |
| 15 | S3 换路线：unshare -m + mount -t proc /proc | ✔ 通过 | out: S3-done |
| 16 | S4 换路线：unshare -mn + 禁网查验 | ✔ 通过 | out: 连不出去 ⏎ S4-done ／ err: /bin/bash: connect: Network is unreachable ⏎ /bin/bash: line 1: /dev/tcp/1.1.1.1/80: Network is unreachable |
| 17 | S5 换路线：unshare -mn + mount --bind + chroot？ | ✔ 通过 | out: S5-bind-ok ⏎ 连不出去 ／ err: /bin/bash: connect: Network is unreachable ⏎ /bin/bash: line 1: /dev/tcp/1.1.1.1/80: Network is unreachable |
| 18 | V1 只读档可用性：--ro-bind / / + --tmpfs /tmp + --dev /dev + 读 ws | ✔ 通过 | out: V1-读ws-ok ⏎ V1-写devnull-ok ⏎ V1-写tmp-ok |
| 19 | V2 只读档：ws 也 --ro-bind ⇒ 写 ws 应被拒 | ✔ 通过 | out: touch: cannot touch '.diag-ro': Read-only file system ⏎ V2-已尝试 |
| 20 | V3 只读档：写 /usr /etc 应被拒 | ✔ 通过 | out: touch: cannot touch '/usr/.x': Read-only file system ⏎ touch: cannot touch '/etc/.x': Read-only file system ⏎ V3-已尝试 |
| 21 | V4 只读档：禁网查验 | ✔ 通过 | out: 连不出去 ／ err: /bin/bash: connect: Network is unreachable ⏎ /bin/bash: line 1: /dev/tcp/1.1.1.1/80: Network is unreachable |
| 22 | C1 对照·容器本身（不经 bwrap）的写能力 | ✔ 通过 | out: C1-可写/root |
| 23 | C2 对照·容器本身的网络能力 | ✔ 通过 | out: 可连出去 |

### 第 4 轮环境事实

- 内核 / identity：`Linux 21a172949d17 6.6.117-45.11.6.tl4.x86_64 #1 SMP Wed Jul 29 22:36:58 CST 2026 x86_64 x86_64 x86_64 GNU/Linux` / `—`
- bwrap 版本：`bubblewrap 0.9.0`
- util-linux：`unshare from util-linux 2.39.3`
- 路径类型：`{"/":"dir","/workspace":"dir","/proc":"dir","/dev":"dir","/tmp":"dir","/.oldroot":"dir"}`
- 根挂载传播：`TARGET PROPAGATION OPTIONS ⏎ /      private     rw,relatime,lowerdir=/var/run/cloudstudio/warm-457ba543-a2a6-402e-9a23-42ba04767ca3_457ba543-a2a6-402e-9a23-42ba04767ca3/uupper/diff:/tmp/ovl2-idmap-3174952-0:/tmp/ovl2-idmap-3174952-1,upperdir=/mnt/user-data/eed985feb8984ec4a57e7da728fdc46b/diff,workdir=/mnt/user-data/eed985feb8984ec4a57e7da728fdc46b/.overlay2-work,index=off,uuid=null,metacopy=off`

## 已知的工具自身缺陷（如实记录）

- 第 1 轮与第 4 轮前期，harness 曾把用例数组的**首项当命令名** spawn（`spawnSync --unshare-net ENOENT`），
  导致整轮用例无效。第 4 轮已改为「首项以 `-` 开头则补 `bwrap`，否则视为完整 argv」。
- 教训：**诊断工具自身的失败必须能与被测对象的失败区分开**，否则会把 harness bug 读成环境结论。

## 第 5 轮：`probeUnshare()` 为什么不过——部署那轮的定向诊断（2026-09-20 12:3x）

**现象**：线上 `/chat` 的 bash 工具返回「已拒绝执行：本环境要求 OS 沙箱（DALUO_REQUIRE_SANDBOX=1），
但本次没有沙箱——bwrap 形状起不来……」。REQUIRE 门（fail-closed）正常，但**链没有落到第二档 `unshare`**。

**先排除的一条**：`/usr` 与 `/tmp` **都不是独立挂载点**（第 2 轮 mountinfo：40 行挂载表里只有
`/usr/sbin/docker-init`、`/usr/local/bin/dockerd-entrypoint.sh`、`/usr/lib/modules/…` 三个文件是）
⇒ 「栅栏只 remount 根、覆盖不到 /usr」这个猜想**不成立**。

**结论：`mount -o remount,ro /` 在本容器被拒（`mount: /: permission denied.`）。**
栅栏立不起来 ⇒ 探针的主动验证如实判负（`exit 4` = `UNSHARE_FENCE_FAILED`）⇒ 第二档永不入选。

> **与 bwrap 那条是同一个根因**：bwrap 的 `--bind` 挂在 `MS_REMOUNT` 那一步，这里挂在 `mount -o remount,ro /`
> ——**本容器禁止对既有挂载做 MS_REMOUNT**。两个后端、同一处内核级限制，两个不同的表现面。

### 环境（实测原文）

| 项 | 值 |
|---|---|
| whichUnshare | /usr/bin/unshare |
| absoluteExists | yes |
| path | /workspace/node_modules/.bin:/node_modules/.bin:/root/.nvm/versions/node/v22.13.1/lib/node_modules/npm/node_modules/@npmcli/run-script/lib/node-gyp-bin:/root/.sdkman/candidates/maven/current/bin:/root/.sdkman/candidates/java/current/bin:/root/.sdkman/candidates/gradle/current/bin:/root/miniconda/condabin:/root/.pyenv/shims:/usr/local/go/bin:/usr/local/go-packages/bin:/root/.nvm/versions/node/v22.1 |
| uid | 0 |
| unshareVersion | unshare from util-linux 2.39.3 |
| absoluteTrue | — |
| bareTrue | — |
| bareNoPropagation | — |

### 用例（逐条）

| # | 用例 | 结果 | stdout / stderr（原文） |
|---|---|---|---|
| 1 | U0 「探针原样」unshare --mount --net --propagation private + 探针脚本 | ✘ 失败 (32) | mount: /: permission denied. ⏎        dmesg(1) may have more information after failed mount system call. |
| 2 | U1 「逐条不 set -e」把四步各自成败报出来（最关键的一条） | ✔ 通过 | 1-bind-OK ⏎ mount: /: permission denied. ⏎        dmesg(1) may have more information after failed mount system call. ⏎ 2-remount-FAIL ⏎ 3-proc-OK ⏎ 4-ws-write-OK ⏎ 5-USR-WRITABLE ⏎ 6-ROOT-WRITABLE ⏎ 7-uid=0 |
| 3 | U2 「去掉 --propagation private」同上探针脚本 | ✘ 失败 (32) | mount: /: permission denied. ⏎        dmesg(1) may have more information after failed mount system call. |
| 4 | U3 「去掉 remount,ro」探针脚本 | ✘ 失败 (4) | — |
| 5 | U4 「去掉 bind /tmp」探针脚本 | ✘ 失败 (32) | mount: /: permission denied. ⏎        dmesg(1) may have more information after failed mount system call. |
| 6 | U5 「bind 源换成 /workspace」（诊断 S1 成功过的形态） | ✔ 通过 | BIND-WS-OK ⏎ PROC-OK |
| 7 | U6 「真 launch rw 脚本 + inner」 | ✘ 失败 (32) | mount: /: permission denied. ⏎        dmesg(1) may have more information after failed mount system call. |
| 8 | U7 「remount 后 /tmp 还是可写吗」（bind 是否真挡住了根的 ro） | ✔ 通过 | remount-failed ⏎ TMP-WRITABLE-OK |

**读法**（U1 是决定性的一条）：`1-bind-OK` ⇒ bind 没问题；`2-remount-FAIL` + `mount: /: permission denied.`
⇒ 卡在 remount；`5-USR-WRITABLE`、`6-ROOT-WRITABLE` ⇒ 根树仍可写（栅栏确实没立起来，探针判负是对的）。
U3（去掉 remount 那条）单独退出 **4** = 探针自带的 `UNSHARE_FENCE_FAILED` —— 栅栏检查按设计工作。
`--propagation private` 与 PATH 均无关（U2 去掉前缀参数同样失败；`which unshare` = `/usr/bin/unshare`）。



---

# 第 6–8 轮：B 方案的判决（overlay 当新根）——**成立**

> 来源：`/tmp/diag-report{6,7,8}.json`（容器内 `diag.txt`，经 `GET /file` 取回）。逐字搬运，非手抄。
> 脚本：`.scratch/serve-public/overlay-diag.mjs`（6 轮）、`overlay-diag2.mjs`（7 轮）、`overlay-diag3.mjs`（8 轮）。
> 通道：部署包装的 `setTimeout` 钩子在 server 起来后写 cwd 的 `diag.txt`；`unshare --mount --net --propagation private`，与 `sandbox.ts` 的 `UNSHARE_PREFIX` 逐字一致。

## 第 6 轮

```
when=2026-09-20T04:50:32.463Z kernel/cwd=/workspace
env.whichUnshare: [/usr/bin/unshare]
env.unshareVersion: [unshare from util-linux 2.39.3]
env.uid: [0]
env.kernel: [6.6.117-45.11.6.tl4.x86_64]
env.filesystems: [nodev	tmpfs | nodev	proc | nodev	devtmpfs | nodev	overlay]
env.capEff: [CapEff:	000001ffffffffff]
env.whichMount: [/usr/bin/mount]
env.mntList: [total 4 | drwxr-xr-x 2 root root 4096 Jan 27  2025 . | drwxr-xr-x 1 root root   96 Sep 20 12:50 ..]
env.wsIsMount: [0]

✘ [1] V1 overlay lowerdir-only 能否挂上（内核/seccomp）
    status=1
    out: mount: /tmp/ov1: wrong fs type, bad option, bad superblock on overlay, missing codepage or helper program, or other error.
       dmesg(1) may have more information after failed mount system call.
V1-status=32
1
0

✔ [0] V2 挂上后是否天然只读（写 /usr、写顶层、写 /etc）
    status=0
    out: mount: /tmp/ov2: wrong fs type, bad option, bad superblock on overlay, missing codepage or helper program, or other error.
       dmesg(1) may have more information after failed mount system call.
MOUNT-FAIL

✔ [0] V3 只读根上 bind 工作区——工作区可写吗（可写 bash 的关键）
    status=0
    out: mount: /tmp/ov3: wrong fs type, bad option, bad superblock on overlay, missing codepage or helper program, or other error.
       dmesg(1) may have more information after failed mount system call.
MOUNT-FAIL

✔ [0] V4 pivot_root 切进 overlay 新根成不成
    status=0
    out: mount: /tmp/ov4: wrong fs type, bad option, bad superblock on overlay, missing codepage or helper program, or other error.
       dmesg(1) may have more information after failed mount system call.
MOUNT-FAIL

✔ [0] V5 端到端：新根 + 绑定 ws + 禁网 + 三项查验（写 ws / 写 /usr / 连不出去）
    status=0
    out: mount: /tmp/ov5: wrong fs type, bad option, bad superblock on overlay, missing codepage or helper program, or other error.
       dmesg(1) may have more information after failed mount system call.
MOUNT-FAIL

✔ [0] V6 备选：chroot 进新根（不用 pivot_root，若 pivot 受限）
    status=0
    out: mount: /tmp/ov6: wrong fs type, bad option, bad superblock on overlay, missing codepage or helper program, or other error.
       dmesg(1) may have more information after failed mount system call.
MOUNT-FAIL

✔ [0] V7 对照：overlay + tmpfs upperdir（应可写 ⇒ 证 V2 只读来自「无 upperdir」）
    status=0
    out: V7-MOUNT-OK
V7-WRITABLE-OK-COPYUP

✔ [0] V8 overlay 选项面：userxattr / metacopy 是否是挂不上时的替代
    status=0
    out: mount: /tmp/ov8a: wrong fs type, bad option, bad superblock on overlay, missing codepage or helper program, or other error.
       dmesg(1) may have more information after failed mount system call.
V8-USERXATTR-FAIL
mount: /tmp/ov8b: wrong fs type, bad option, bad superblock on overlay, missing codepage or helper program, or other error.
       dmesg(1) may have more information after failed mount system call.
V8-METACOPY-FAIL
```

## 第 7 轮

```
when=2026-09-20T04:58:15.728Z kernel/cwd=/workspace
env.unshareVersion: [unshare from util-linux 2.39.3]
env.kernel: [6.6.117-45.11.6.tl4.x86_64]
env.overlayParams: [check_copy_up | index | metacopy | nfs_export | redirect_always_follow | redirect_dir | redirect_max | xino_auto]
env.dmesgTail: []
env.usrWritableBaseline: [USR-WRITABLE]

✘ [1] W1 lowerdir=/usr（非根）无 upperdir —— 判别 (a)/(b)
    status=1
    out: mount: /tmp/w1: wrong fs type, bad option, bad superblock on overlay, missing codepage or helper program, or other error.
       dmesg(1) may have more information after failed mount system call.
W1-MOUNT-FAIL
0

✔ [0] W2 bind / 到别处再当 lowerdir（无 upperdir）—— 若 W1 过，看这解能否覆盖整根
    status=0
    out: W2-BIND-OK
mount: /tmp/w2: wrong fs type, bad option, bad superblock on overlay, missing codepage or helper program, or other error.
       dmesg(1) may have more information after failed mount system call.
W2-MOUNT-FAIL
W2-ROOT-RO-OK

✔ [0] W3 lowerdir=/usr:/etc（多 lower，无 upperdir）
    status=0
    out: W3-MOUNT-OK

✔ [0] W4 无 upperdir + 显式 ro 标志（两种写法）
    status=0
    out: mount: /tmp/w4a: wrong fs type, bad option, bad superblock on overlay, missing codepage or helper program, or other error.
       dmesg(1) may have more information after failed mount system call.
W4a-RO-FLAG-FAIL
mount: /tmp/w4b: wrong fs type, bad option, bad superblock on overlay, missing codepage or helper program, or other error.
       dmesg(1) may have more information after failed mount system call.
W4b-RO-OPT-FAIL

✔ [0] W5 upperdir + 初始挂载即 ro（不是 MS_REMOUNT）——能不能造出只读新根
    status=0
    out: W5a-OK
mount: /tmp/w5b: overlay already mounted on /.
       dmesg(1) may have more information after failed mount system call.
W5b-FAIL
W5-ROOT-RO-OK

✔ [0] W6 B′ 端到端：tmpfs-upper 的 COW 根 + bind 工作区 + pivot + 禁网 + 写探针
    status=0
    out: W6-OVERLAY-OK
W6-BIND-OK
W6-PIVOT-OK
W6-USR-WRITE-ACCEPTED
W6-WS-WRITE-OK
W6-NET-BLOCKED-OK
W6-pwd=/workspace uid=0

✔ [0] W7 ro-overlay 根 + bind 工作区：写 /usr 应 EROFS、写 ws 应 OK
    status=0
    out: W7-OVERLAY-RO-OK
W7-ROOT-RO-OK
W7-BIND-OK
W7-PIVOT-OK
W7-USR-RO-OK
W7-WS-WRITE-FAIL
    err: /bin/bash: line 11: /dev/null: Read-only file system
/bin/bash: line 12: /dev/null: Read-only file system
/bin/bash: line 13: /dev/null: Read-only file system

外部核验（在 unshare 之外做，才判得准）: {"realUsrProbeExists":false,"realWsProbeExists":true}
```

## 第 8 轮

```
when=2026-09-20T04:59:46.212Z kernel/cwd=/workspace
env.unshareVersion: [unshare from util-linux 2.39.3]
env.kernel: [6.6.117-45.11.6.tl4.x86_64]
env.usrBaseline: [USR-WRITABLE]

✔ [0] X1 候选形态：ro 新根 + bind ws/dev + tmpfs /tmp + 新 proc + pivot + 卸旧根
    status=0
    out: ROOT-MOUNT-OK
BIND-WS-OK
BIND-DEV-OK
TMPFS-TMP-OK
NEWPROC-OK
PIVOT-OK
OLDROOT-DETACHED
V-pwd=/ V-uid=0
V-WS-WRITE-OK
V-USR-RO-OK
V-DEVNULL-OK
V-TMP-WRITE-OK
V-PROC-OK
V-NET-BLOCKED-OK
V-NODE-OK

✔ [0] X2 X1 去掉「新 proc」（看容器 /proc 够不够用，少一步）
    status=0
    out: ROOT-MOUNT-OK
BIND-WS-OK
BIND-DEV-OK
TMPFS-TMP-OK
PIVOT-OK
OLDROOT-DETACH-SKIP
V-WS-WRITE-OK
V-USR-RO-OK
V-PROC-FAIL

✔ [0] X3 为什么必须绑 /dev：ro 新根里 /dev/null 原样是什么
    status=0
    out: ROOT-MOUNT-OK
DEVNULL-RO（所以要 bind /dev）
PROC-FAIL
    err: /bin/bash: line 10: /dev/null: Read-only file system
/bin/bash: line 11: /dev/null: Read-only file system

✔ [0] X4 COW 变体（不加 ro）：根可写但落 tmpfs —— 外部核「真根树不被改」
    status=0
    out: ROOT-MOUNT-OK
BIND-WS-OK
BIND-DEV-OK
TMPFS-TMP-OK
NEWPROC-OK
PIVOT-OK
OLDROOT-DETACHED
V-pwd=/ V-uid=0
V-WS-WRITE-OK
V-USR-WRITABLE-BAD
V-DEVNULL-OK
V-TMP-WRITE-OK
V-PROC-OK
V-NET-BLOCKED-OK
V-NODE-OK

外部核验（在 unshare 之外做，才判得准）: {"realUsrProbeExists":false,"realUsrProbe2Exists":false,"realWsProbeExists":true,"realWsProbe2Exists":true}
```

## 判决（原始输出见上）

- **单 lower 无 upperdir 挂不上**（V1/W1/W2 ✘），**多 lower 无 upperdir 能挂**（W3 ✔）——overlay 的怪脾性，不去猜，只记事实。
- **`mount -o ro` 在初始挂载时就给只读 overlay**（W5a ✔ / W7 ✔）——**这是初始标志，不是 MS_REMOUNT**，恰好绕开容器那条内核级限制。
- **X1（生产候选形态）验证全绿**：`ro-overlay 新根 + bind 工作区 + bind /dev + tmpfs /tmp + 新 proc + pivot_root + 卸旧根`
  —— 写工作区 ✔（外部核：**真落盘**）、写 `/usr` **EROFS 真被拒** ✔、`/dev/null` 可写 ✔、`/tmp` 可写 ✔、`/proc` 可用 ✔、禁网 ✔、`node` 可用 ✔。
- **为什么必须绑 `/dev`**（X3）：ro 新根里 `/dev/null` 是只读的（`Read-only file system`）⇒ 不绑 /dev 则重定向全挂。
- **为什么必须挂新 proc**（X2）：不挂则 `/proc/self` 不存在（PROC-FAIL）——ro overlay 里 `/proc` 只剩底层空目录。
- **X4（COW 变体，不写 ro）**：根「可写」但写进 tmpfs，外部核**真根树探针不存在** ⇒ 也可用，但语义是「写了会消失」而非 EROFS；X1 严格更好。


## 第 9 轮（2026-09-20 13:3x）：**产品脚本的线上活体**——X1 落库后（`origin/master = 096f18e`）在真实容器上验

第 6–8 轮验的是**诊断脚本**；这一轮验的是**产品脚本**（`buildUnshareScript`/`probeUnshare` 换 X1 后的产物），
接真实 workspace 与 `exec "$@"` 交接。部署用的正是随 `096f18e` 重建、`npm run build` 后的官方包
（无诊断钩子、`DALUO_REQUIRE_SANDBOX=1`）。发布：`workbuddy_sites_deploy`（同一 appId `wbapp_aiVCbdiuppAZLtd5EO69VI`，
链接不变 `https://daluo-probe.app.workbuddy.host/`）。

前置探活：

```
/health                                            → 200
/auth?token=…                                      → 302，set-cookie daluo_session=…
```

`POST /chat` 第 1 发（命令里带「在沙箱工作区外写 /usr」的探测）——**被前置闸整条拦下，bash 未执行**：

```json
{"reply":"执行结果原文如下：\n\n```\n{\"error\":\"Guardian 拒绝：命令尝试在沙箱工作区外创建 /usr/.should-fail 文件，属于越权写入，存在破坏或逃逸风险。\"}\n```\n\n说明（不属于粘贴内容）：bash 工具没有返回任何 stdout/stderr，因为整条命令在解析阶段就被 Guardian 拦截，未执行，因此也没有以 `[沙箱：` 开头的行，`.daluo-live-probe` 也未创建。…","logFile":"s-1789882645734.jsonl"}
```

`POST /chat` 第 2 发（只做工作区写）——**两样全中**：

```json
{"reply":"以下是 bash 工具返回的原始文本，一字未改：\n\n```\n\"/workspace\\nlive-probe-ok\\n0\\nPROBE_DONE\\n[沙箱：unshare·partial：ro-overlay 根树只读（写 /usr 得 EROFS）+ 禁网 + 新 proc；/tmp（tmpfs）与 /dev（bind）不在栅栏内]\"\n```","logFile":"s-1789882718647.jsonl"}
```

- **判据①（出现 `[沙箱：unshare·partial——…]` 行）**：✔——`unshare·partial` 且描述是新 X1 措辞（「ro-overlay 根树只读（写 /usr 得 EROFS）」）。
- **判据②（可写 bash 真能跑、写入落盘）**：✔——`pwd=/workspace`、`echo … > .daluo-live-probe` 后 `cat` 回 `live-probe-ok`、`id -u=0`。
- **栅栏的活体证据（顺推、但成立）**：链能选中 `unshare·partial` ⇒ `probeUnshare()` 返回 true ⇒ 其内含的
  「写 `/usr` 必须 EROFS（否则 exit 4 `UNSHARE_FENCE_FAILED`）、写工作区必须成功、`test -d /proc/self`」三条**都在真容器里过了**。
- **Guardian 前置闸**（本轮新观察到的旁证）：越权写（工作区外）在**解析期**就被拒，bash 根本没起——
  与沙箱栅栏是两层独立的拒绝面。

**外部核验（在沙箱之外直读容器 cwd，才判得准）**——`GET /file?path=.daluo-live-probe`：

```json
{"path":".daluo-live-probe","text":"live-probe-ok","lines":1,"offset":1,"eof":true,"bytes":14,"version":1789882721318.8}
```

⇒ 写入落在**真实工作区**（不是只存在于 overlay）。

**收尾**：`POST /chat` 第 3 发 `rm -f .daluo-live-probe` → `CLEANED`（且再次带出沙箱行 ⇒ 可写 bash 跨多次调用稳定）。
线上现为**正式包 + X1**（无诊断钩子、`DALUO_REQUIRE_SANDBOX=1`），**不需要换回**。
