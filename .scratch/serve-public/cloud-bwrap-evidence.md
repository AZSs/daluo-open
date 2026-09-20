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

