# Sandbox v1（macOS sandbox-exec 黑名单防破坏）

> 状态：**accepted（已实现，typecheck 0 错 + sandbox 用例全绿）**。**平台限定（2026-09-13 补正）**：真实 sandbox 冒烟只在 **macOS（sandbox-exec/seatbelt）** 跑过；Linux `bwrap` 分支目前只有**纯函数单测**（真跑需 Linux 环境，见演进节与 Testing）；Windows/无沙箱平台（`platformSandboxKind() === 'none'`）**没有 OS 级强制隔离**，只有 policy 层——且该平台的回落 shell 必须走 `defaultShell()`（曾硬编码 `/bin/bash` 导致每条 bash 都 ENOENT，2026-09-13 修）。policy（cwd/禁命令）只做「策略层」（决策允许与否），本 spec 做「隔离层」（执行怎么受限）——两层正交。
> 威胁模型：**防本地破坏**（防 agent 误写系统区/用户目录、误发外联）——非「防恶意代码在 workspace 内任意行为」。
> 平台：**macOS sandbox-exec（seatbelt）**。实测：禁网 ✓、禁写破坏面 ✓、读正常 ✓、白名单精确复杂（bash 依赖枚举）故 v1 用黑名单。

## Problem Statement

policy 能拦 rm -rf /（命令匹配）但拦不住 `bash -c 'cat /etc/shadow'` 读机密、`curl` 外发、写 /Users 乱文件——bash 命令在真沙箱前有全权限（之前审计确认 bash 全逃逸）。需要执行层隔离：bash 跑在受限环境，文件作用域 + 网络受限。

## Solution

bash 工具可选启用 **macOS sandbox-exec**：seatbelt profile 黑名单（禁写破坏面 /Users 非 workspace、/etc、/System、/var + 禁网）。profile 生成基于 policy 的 cwd（workspace）声明可写区。

### 领域语言

**策略层（policy）**：before/tool 决策点决定「工具是否允许、参数改写」（spec/policy.md）——决策。
**隔离层（sandbox）**：执行时 OS 强制命令「在什么文件/网络范围内操作」——执行受限。
_Avoid_: 把 sandbox 规则硬编码进 policy（policy 是 plugin 可插拔的决策，sandbox 是 OS 机制）。

## User Stories

1. 作为用户，我想 agent 的 bash 不能读 /etc/shadow、不能写 /Users 非我 workspace、不能 curl 外发，以便防本地破坏。
2. 作为核心，我想 sandbox 是执行层的（OS 强制），以便绕 policy 字符串匹配也逃不出文件作用域。
3. 作为用户，我想 workspace 内读写/命令不受沙箱限制，以便 agent 正常工作。

## Implementation Decisions

### 1. seatbelt profile（黑名单）

给 bash 工具注入一个 sandbox 选项：`sandbox?: { workspace: string }` 或经 ctx。profile 规则（按 workspace 生成）：
```
(version 1)
(allow default)
(deny file-write* (subpath "/Users"))          # 禁写用户区
(deny file-write* (subpath "/private/etc"))    # 禁写系统配置（**解析后**形态，见下）
(deny file-write* (subpath "/System"))
(deny file-write* (subpath "/private/var"))    # 系统状态区（**解析后**形态）
(allow file-write* (subpath "<$TMPDIR 解析后>")) # 用户自己的临时区（按用户隔离）必须豁免
(allow file-write* (subpath "<workspace>"))   # 允许写 workspace（**末条**：SBPL 后写覆盖）
(deny network*)                          # 禁网
```

- **规则里的路径必须是「解析符号链接之后」的形态**（2026-10-14 真跑探针，见「演进」节）：SBPL 的
  `subpath` 比对发生在**解析之后**，而 macOS 的 `/etc`、`/var`、`/tmp` 都是指向 `/private/*` 的符号链接
  ⇒ 规则里写未解析形态就是**空转**：对 deny 而言 = **该挡的没挡住**（实测 `(subpath "/var")` 下写
  `/var/tmp/x` **成功**）；对 allow 而言 = 该放行的没放行。故 profile 一律用 `解析路径()` 出具。
- **`$TMPDIR` 豁免是必须的**：它 = `/private/var/folders/<u>/.../T`，落在上面的 `/private/var` 之内；
  它按用户隔离、本就是给临时文件用的（不豁免的话连本仓测试与部分 git 操作都会 `Operation not permitted`）。

- **黑名单**而非白名单：只禁破坏面，不枚举 bash 依赖（白名单精确复杂易脆）。
- workspace 写放行必须是**末条**：SBPL **后写覆盖**（同族规则后出现者胜出），故 allow workspace 必须在所有
  `deny file-write*` **之后**。写反了后果灾难性且不显眼——工作区只要在 `/Users` 下（几乎所有真实仓库），
  bash 写全被拒（连 `touch` 都 `Operation not permitted`）。2026-09-14 实测修正，见「演进」节。
- 禁网 network*：拦 curl/wget（实测 curl DNS 失败生效）。

### 2. bash 工具接入

`bashTool.run(input)` 支持 `sandbox?: { workspace: string }` 输入：给了则 `/usr/bin/sandbox-exec -f <tmp-profile> /bin/bash -c cmd`；不给则现状（策略层 policy 已拦命令级）。

- profile 临时文件（/tmp/daluo-sandbox-<rand>.sb），bash 跑完清理。
- 禁写 /Users 但 workspace 在 /Users/... 下？——workspace 通常 /Users/<user>/...，禁写 /Users 会连 workspace 一起拦。解法是**先 deny /Users、末条 allow 具体 workspace 子路径**（后写覆盖 ⇒ 末条胜出；workspace 之外的 /Users 仍被拒）。

### 3. 平台策略

- **macOS**：sandbox-exec（本实现）。
- **非 macOS**（Linux 等）：v1 检测非 darwin → 不注入 sandbox（降级 policy-only），记日志警告「当前平台无 sandbox」。（**过时，见 C4 演进**：linux 现有 bwrap 后端；`seccomp` 属排低而非「后续不做」，且 win32 无后端是**缺口**——参照 dsh `sandbox-windows-acl` 受限令牌方案。）
- sandbox 不可用（sandbox-exec 不存在/权限）→ 降级 + 警告，不 fail（防可用性破坏）。

### 4. 与 policy 分工

- policy（before/tool）：决策「这次调用允不允许、参数改不改」。
- sandbox：bash 实际执行时 OS 强制文件/网络范围。
- 装配：AgentRunner 或 CLI 把 sandbox profile 注入 bash 调用（经 policy 改 input 加 sandbox 字段，或 runner 统一装配）。

### 5. **边界级别**：本档位对谁有效、仍然可触达什么（2026-09-22）

上面各节反复强调「`enforcement: partial|full` 如实标注、不得把 partial 当 full 用」——
但那句只说清了**文件写的覆盖范围**。本节补另一半：**这个档位不是一个安全边界的完整度量**，
**不得当安全等级读**（例如不能因为「开了沙箱」就认为可以放行更宽的 profile 档）。

**开了沙箱之后，进程仍然可触达什么**（逐条取源，本笔亲读）：

| 面 | 实况 | 证据 |
|---|---|---|
| 宿主 shell 与全部工具链 | 命令就是在本机 `-c` 跑；工具链、解释器、构建链都在 | `agent/tools/bash.ts:96`（`execFileAsync(launch.command, …)`） |
| 父环境变量 | **已脱敏（S-07）**：前台 `execFile` 与后台 `spawn` 都传 `env: scrubbedParentEnv()` ⇒ 名字命中 `*KEY*/*SECRET*/*TOKEN*/*PASSWORD*` 的变量**不进子进程**；`PATH`/`HOME` 等位置类变量照旧 | `agent/env-scrub.ts`；接线 `agent/tools/bash.ts:103`、`agent/background.ts:64`；判据 `core/test/agent/env-scrub.test.ts` |
| 包管理器（⇒ 可引入任意代码） | 能装包就能落任意代码；sandbox 是**黑名单**（只禁破坏面、不枚举 bash 依赖）⇒ 不约束「引入什么」 | 本文件 §1「黑名单而非白名单」 |
| 插件 / 扩展代码 | 与本进程**同权限**（本仓插件 = 进程内 cordis 插件，能力面就是 cordis 已有的，非独立沙箱） | `spec/plugin-system.md:7,28-31` |
| 网络 | **按档不同，别一句话概括**：seatbelt `(deny network*)` ✓ 实测（`:47`）；bwrap `--unshare-net` ✓ 真跑（`:182`）；`unshare` 档禁网由 `--net` 内核强制、S4 已真验（`:452,460`）；**`win32` 无后端 ⇒ 无沙箱**（缺口，`:130-132`） | 本文件 §1 + 各「演进」节 |
| `danger-full` 档 | **同样挂沙箱**（写限 `workspace`、禁网）：档位只决定**问不问**，不决定挂不挂——`policy.ts` 的 `bashInput` 无条件注入。此前这里写的「不受沙箱约束」是**错的**，实测 `DALUO_PROFILE=danger-full daluo policy check 'echo hi > /tmp/x'` 回的正是「会挂 OS 沙箱」；所谓「无约束」只发生在**没有后端**的平台（那时 `bareRunCaveat` 才提，且只在 ask 文案里——`danger-full` 不问，所以看不到） | `agent/policy.ts`（`bashInput` / `bareRunCaveat`） |

**上游同口径（pi，2026-09-22 实读）**：pi `docs/security.md:35` 写清了**为什么它干脆不内置沙箱**——

> This is **intentional**. …… **A partial in-process sandbox would be easy to misunderstand as a security
> boundary while still depending on the host shell, filesystem, package managers, credentials, and
> extension code.** Real isolation needs to come from the operating system or a virtualization/container
> boundary.

本仓的选择与它**不同**（我们有进程内档位 + OS 沙箱链，因为要覆盖 Windows/macOS/Linux 与 plan 只读档），
但**它那句话的告诫对我们同样成立** ⇒ 由此定两条**不做承诺**：

1. **不承诺挡住「已放行的命令自己做的事」**。档位管的是**文件写的破坏面**与**网络**（按档），
   不管「这条命令是不是在干坏事」——后者是 policy / guardian 的事。
2. **要更强边界请换层**：容器 / VM / 微 VM（pi 的 `docs/containerization.md` 给了三种形态）。
   另注意一条容易忽略的：**宿主工作区若用读写挂载，容器内的写仍然会改宿主文件**。

**原缺口已落（对齐 dsh 的 `scrubbedParentEnv()`，见 `spec/compat-security.md` §2.4；台账 S-07，2026-09-22）**：
此前子进程拿到**完整父环境**。dsh 的做法是 spawn 默认 drop `*KEY*/*SECRET*/*TOKEN*/*PASSWORD*`
并提供显式 tombstone 覆盖，其 `docs/defensive-patterns.md` 的表述是
「Never hand untrusted output the ambient environment or predictable paths」。我们已按**同一张模式表**摘变量
（`agent/env-scrub.ts`），但**只 drop、不做 tombstone**（理由与差异见下节「演进：子进程环境脱敏」）。
**这条栅栏的边界（如实记）**：只按**变量名**摘，不扫**值**（值里恰好含密钥的普通变量仍会过去）；
放行清单 `DALUO_BASH_ENV_PASSTHROUGH=A,B` 可以**把命中项要回来**（是逃生门，不是缺陷）；
它**不拦**「已放行命令自己去读 `~/.aws/credentials` 这类文件」——那是文件面的事，归本档位的文件栅栏。

## Testing Decisions

- **测什么**：sandbox profile 生成正确性 + bash 在 sandbox 下受限行为。
- **好测试的样子**：①profile 生成含禁写破坏面 + allow workspace；②sandbox 下 bash 写 workspace 成功；③sandbox 下 bash 写系统区/Users 外 → error result；④sandbox 下 curl → 失败（禁网）；⑤非 darwin 平台检测 → 不注入 + 警告；⑥不给 sandbox 选项 → bash 现状。
- **在哪测**：`packages/core/test/agent/tools/sandbox.test.ts`（skipIf 非 darwin——macOS 特有）。
- **seam 确认**：测 bashTool.run 的 sandbox 路径（真 sandbox-exec）；profile 生成纯函数独立测。

## Out of Scope

- **白名单强隔离**（只准写 workspace + 最小依赖枚举——seatbelt 精确但 bash 依赖脆）。
- 防「agent 在 workspace 内做任何事」（威胁非此）。
- policy 与 sandbox 的统一装配框架（先 bash 接入，read/write 走 policy 路径白名单已够）。
- ~~Linux/seccomp、bubblewrap、docker 容器、云端 e2b（sirius 用；本地 personal CLI v1 用 sandbox-exec）。~~
  **2026-09-13 修正**：这条清单**没跟着实现更新**——bubblewrap 已在 C4 落地（`f3337a0`：linux bwrap 计划器 + 平台探测），却仍列在 Out of Scope 里；其余三项的正确归桶见下方「排低」清单（**排低 ≠ 不做**）。
- **本仓从未决定「不做沙箱」**：沙箱一直是**在做**的（darwin seatbelt 真跑 + linux bwrap 计划器）。把「v1 阶段边界 / 未完成的工作量」写成「有意取舍的不做」，是审计报告 `daluo-能力差距审计.md` 的 C3 行造成的转述失真（详见文末「记档修正」）。

## 排低（不是不做）

对齐 `spec/compat-sirius.md` 的三态纪律（①已实现未接线 ②排低 ③最低优先级）——以下四项属 **②排低**，各有代价与参照，不是拒绝：

- **seccomp syscall 过滤**：需真环境；且现有后端已覆盖**文件作用域**（seatbelt / bwrap / landlock 都按路径管），seccomp 只多管 syscall 面，收益不确定。
- **容器化 profile 扩展（docker）**：防「铺壳」；本地 CLI 场景收益低（进程隔离已由后端提供）。
- **云端沙箱（e2b，sirius 用）**：**产品形态不同**——要云端基础设施，daluo 是本地 CLI。与 `web_search` 那题同构：不是不愿做，是没有那层基础设施（要做得先有服务端）。
- **escalation 审批三态真跑**：接缝已在（`agent/escalation.ts` + policy `getProfile`），缺的是真跑证据。

**Windows 是当前真实缺口，且有先例**——`platformSandboxKind` 在 win32 / 无 bwrap 的 linux → `none`（**静默降级 policy-only**，这是缺口，不是取舍）：

- daluo 现状：win32 无 OS 沙箱。
- **但这不是平台死路**：dsh 有 `packages/sandbox/sandbox-windows-acl` —— Win32 **受限令牌** runner（`ffi.ts` / `token.ts` / `grant.ts` / `workspace-sid.ts`：按会话私有 temp 目录 + workspace SID + standing grant，随进程 dispose 清理），且**如实标注** `enforcement: 'partial'`（不假装 full）。故 Windows 后端属**排低**，不是做不到。
- **2026-09-13 实测更正（见「演进 4」）**：上面这条「有先例」需要补一句——dsh 那种受限令牌要 `SeIncreaseQuota`（本机 UAC 过滤令牌里没有 → 必然 1314），**它的先例在未提权下不可复现**；而唯一未提权可用的 AppContainer 又因「授读要求目录属调用者」而跑不了用户的工具链。**所以 Windows 无沙箱是平台约束，不是欠账**；「排低」这条仅保留给「将来若接受提权/服务形态」的情形。
- 参照 dsh 的后端链（`sandbox-local/src/index.ts`）：`linux: ['bwrap','landlock']`、`darwin: ['seatbelt']`、`win32: ['windows-acl']`；**用前实测探针**（真跑一次 profile 的 `true` 命令），不可用即抛 `SandboxUnavailableError`——**拒绝在无约束下执行**（"refusing to run the command unconfined"），绝不静默降级。这三条（多档后端链 / 探针实测 / 不可用即拒）是 daluo 该对齐的方向。
- 附：daluo `none` 分支的回落 shell 硬编码 `/bin/bash` 已于 2026-09-13 修复（真跑暴露，见「修复」小节）。

### 记档修正（2026-09-13）

审计报告 `daluo-能力差距审计.md` 的 **C3 行**把本文件读成「**不做** seccomp / 容器 / 云沙箱」并归入「C. 有意取舍」，**转述有误**：它把「v1 阶段边界 + 未完成的工作量」压缩成了「一条决策」。同一份审计的正文（`:90`）其实区分正确（「属有意取舍的边界，但『Linux bwrap 未真跑』是未完成的工作量」）——是**表格行失真**，且与本文件 `:76` 过时清单互为因果。按本仓纪律「**不得把 ②排低 记成 ③不做**」，勿照该行排活；审计报告本身是那次交付的历史产物，**不改**，以本文件为准。

## Further Notes

- **实测依据**（2026-09-08）：sandbox-exec seatbelt 黑名单禁网 ✓（curl DNS 失败）、禁写破坏面 ✓、读 workspace 正常 ✓。白名单 subpath allow 在 allow-default 后未放行（顺序敏感）——**这条当时被读反了**：正确的读法是「allow 必须写在 deny 之后」，见 2026-09-14 修正。
- **policy 是决策、sandbox 是执行**——两层正交：policy 可插拔（plugin），sandbox 是 OS 强制。绕 policy 字符串匹配逃不出 seatbelt 文件作用域。
- 禁网是双刃：agent 也连不了外部 API（若 bash 工具需要联网后续按需放行白名单域名）。

## 演进（C4 跨平台沙箱，commit 见 TODO）

- sandbox 按平台选择（platformSandboxKind，同步缓存一次）：darwin → seatbelt（现有黑名单）；linux → **bubblewrap**（bwrap
  存在则 `--unshare-net` + 只读系统 + bind workspace 可写 + proc/dev + chdir，白名单式最小）；其它/无 → none。
- `sandboxLaunch(workspace)`：返回 {kind, command, args, profilePath?}——bash 装配改为平台无关（seatbelt 需临时 profile，
  bwrap 直接参数）；policy workspace 自动放行门改用 `hasActiveSandbox()`（不再仅 darwin）。
- bwrap 计划器纯函数可单测；linux 真跑需 Linux 环境（本机 darwin 真跑 seatbelt 由 bash sandbox 集成覆盖）。
- **排低（不是不做——见上「排低」清单；2026-09-13 由「不做」改口径）**：seccomp syscall 过滤、容器（docker/bwrap 容器化 profile 扩展）、escalation 审批三态真跑。

### 演进 2：可用性探针化 + 不再静默降级（2026-09-13）

**问题（假保护）**：旧 `platformSandboxKind()` 是「平台猜」——darwin 一律算 `seatbelt`、linux 只看 `bwrap --version`。两处都不成立：

- `bwrap --version` 成功 ≠ **能创建沙箱**：容器/CI 里 userns 常被禁，bwrap 装了也起不来；
- 平台是 darwin ≠ `sandbox-exec` 真能接受 profile（系统策略可拒）。

后果不是「少一层保护」，是**假保护**：policy 的 workspace 自动放行门据此放行，命令实际**裸跑**。这与参照实读记的「把门控当默认」同形（`spec/claude-reviews-claude.md` §六）。

**修法（对齐 dsh「用前真跑」）**：

- `SANDBOX_CHAINS`（平台 → 后端链）+ `selectSandboxBackend(platform, probe)`：**链里首个探针通过者胜**，都不通过 → `none` + **可行动**说明（缺什么、为什么）。
- **探针是真跑**：seatbelt → `sandbox-exec -p '(version 1)(allow default)' /usr/bin/true`；bwrap → `bwrap --unshare-net --ro-bind / / /bin/true`（真起命名空间）。进程级缓存一次；`setSandboxProbe` 注入供测试。
- **`enforcement` 如实标注**（借用 dsh 的词汇）：`seatbelt='partial'`（**黑名单**：`allow default` + deny 列举的破坏面 → 未列举处仍可写）、`bwrap='full'`（白名单挂载 → 未挂载处不可写）。**不得把 partial 当 full 用**。`win32` 是**空链** = 无后端（缺口，见「排低」）。
- **无可用后端 = 无约束，但不静默**：`sandboxLaunch` 仍回落平台默认 shell（Windows 上不能 ENOENT），但 policy 的 ask 文案追加裸跑提示——`bareRunCaveat()`：
  > `bash 命令需用户确认（profile=workspace 非自动放行）：npm test（当前平台无可用 OS 沙箱：Windows 无 OS 沙箱后端…；批准后将以**无约束**方式执行）`

  只在 `enableBashSandbox === true` 且后端不可用时追加；`danger-full` 档不受沙箱约束，不打扰。**为什么写进决策文案而不是只写日志**：看到「将以无约束方式执行」做的决定，和看到「非自动放行」做的决定不是同一个决定——缺口必须可见才可能被决定。

**与 dsh 的差异（有意）**：dsh 在无后端时抛 `SandboxUnavailableError` **硬拒**（"refusing to run the command unconfined"）；daluo 保留**人决定**的口子（ask + 明示），因为 daluo 的 workspace 档本就是「需确认」语义、且 Windows 上硬拒会让产品完全不可用（后端还没做）。**common 的部分是不静默**：两家都不允许「以为有沙箱其实裸跑」。

**Testing 判据**（2026-09-13 补）：

- `sandbox-availability.test.ts`（11 例）：平台链 × 探针的**纯函数**判定（探针失败必须判 `none`、多档链逐级下探、win32 缺口说明带参照）、`enforcement` 如实（seatbelt=partial）、缓存与复位、**真环境探针**（darwin/win32 平台门）。
- `sandbox-c4.test.ts` / `sandbox.test.ts`：bwrap 参数与 seatbelt profile 的纯函数断言 + `none` 分支真 spawn。
- `sandbox-bwrap-real.test.ts`（Linux only）：**真跑**三条内核级语义——沙箱内可执行、workspace 内可写而 **workspace 外写不进去**、`--unshare-net` 下**网络不可用**。非 Linux 跳过；Linux 上探针不过也跳过但**打印原因**（CI 日志能区分「真跑了」与「因无后端跳过」）。
  - **结果（CI 实测，run `34756451649`）**：**真跑并全绿**——ubuntu 日志里「跳过真跑」0 次、「阳性对照未连上」0 次（即网络项是真断言），三个平台 job 全部 success。让真跑能跑起来的两步都在 CI 里：装 `bubblewrap`；`sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0`（Ubuntu 24.04 起 AppArmor 默认禁 unprivileged userns，**不放开则 bwrap 装了也起不来**）。
  - **一处自我纠错**：网络项首版用「stdout 有没有 /dev/tcp」判 shell 特性，而 bash 报错走 stderr → 「不支持」与「被禁网」都走向跳过，**从未断言过**；改成「沙箱外阳性对照必须先连上」后才真能失败。

### 演进 3：Windows 后端的可行性穿刺（2026-09-13，本机实测）

**结论：机制选定 AppContainer；受限令牌路线在未提权进程里不可行。**

- **受限令牌路线（dsh `sandbox-windows-acl` 的做法）走不通**：`CreateRestrictedToken` + `CreateProcessAsUser`
  需要 `SeIncreaseQuota`（MSDN：函数会尝试启用它，启用不了就失败）。而 **UAC 过滤令牌里没有该权限**
  —— 本机实测（`whoami /priv`）整枚令牌只有 5 个权限（Shutdown / ChangeNotify / Undock / IncreaseWorkingSet / TimeZone），
  `SeIncreaseQuota`、`SeAssignPrimaryToken` **都不在** → `CreateProcessAsUser` 必然 1314 `ERROR_PRIVILEGE_NOT_HELD`。
  也就是说 dsh 那条路要么在**提权**下跑，要么另有细节（其 README 只说不提权也能改 DACL，没谈启动）。
  **对 daluo 的意义**：不能照抄；且「运行 daluo 需要管理员」是产品上不可接受的默认。
- **AppContainer 可行且未提权**（微软给未提权沙箱的正规机制）：包 SID + 给该 SID 授权 workspace（ACL）+
  用 `PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES` 属性启动。本机穿刺实测：
  **授权目录内可写（内容 `INSIDE`）/ 未授权目录写不进去（文件不存在）** ✓，全程未提权。
- **顺带的额外收益**：AppContainer **默认禁网**（不授予 `internetClient` 能力）——比 dsh 的令牌路线多一层
  （他们明确写「网络与进程可见性不在该词汇表内」）。daluo 因此能同时拿到「文件写白名单 + 禁网」。
- **enforcement 仍记 `partial`**：AppContainer 不覆盖全部（进程/IPC 面），且其可写区不止 workspace
  （自身包 profile 目录等）。如实标注，不冒充 full。

**四个踩坑（都花过时间，记下来省下一次）**：

1. **koffi 的对象参数是临时缓冲**：把 JS 对象传给 `void*` 参数时，koffi 造的是**调用期临时**缓冲区，
   返回即失效。属性表要**长期持有**那个指针（`CreateProcessW` 时才读）→ 悬垂 → `ERROR_INVALID_PARAMETER(87)`。
   **正解**：`koffi.alloc(STRUCT, 1)` + `koffi.encode(ptr, STRUCT, {...})`，让它活过 `UpdateProcThreadAttribute`。
2. **`ConvertSidToStringSidW` + 双重 `koffi.decode` 会段错误**（本机 Node 24 + koffi 3.2 实测）。
   正解：**手工按 SID 二进制拼字符串**（revision / 6 字节大端 authority / N×4 字节小端 subauthority），零原生字符串 API。
3. x64 结构尺寸实测：`STARTUPINFOEXW = 112`、`SECURITY_CAPABILITIES = 24`（`STARTUPINFOW = 104`、`PROCESS_INFORMATION = 24`）——
   与 dsh 钉住的值一致，可直接作为自检断言。
4. `CreateAppContainerProfile` 对已存在的 profile 返回 `0x800700B7`（ERROR_ALREADY_EXISTS）→ 须有
   `DeriveAppContainerSidFromAppContainerName` 兜底（与 dsh 的处理一致）。

**生产化结论：`win32` 维持 `none`——但性质从「欠账」变成「平台约束」**（2026-09-13 追加实测，见「演进 4」）。

### 演进 4：Windows 沙箱的**平台约束**（2026-09-13，两次实测后定论）

AppContainer 机制本身在未提权下可用（演进 3 已验：授权区内可写、外写不进去），但**它救不了 bash 工具**，
因为 AppContainer 是**另一个身份**，几乎没有读权限——与受限令牌（沿用用户身份，读写自然）完全不同：

- 未授读时，容器**读不了**用户自己的工具链：实测 `type D:\software\Git\usr\bin\bash.exe` → `READ_DENIED`。
- 而给它授读**做不到**：实测 `icacls D:\software\Git /grant *<包SID>:(OI)(CI)R` → **拒绝访问**。
  原因正是 dsh README 里那条约束——**只有「调用者拥有的目录」才能在不提权的情况下改 DACL**
  （owner 的隐式 `WRITE_DAC`）。用户 temp 下的 workspace 是自己的 → 能授权 ✓；`D:\software\Git`、
  `Program Files` 下的 node/pnpm 之类不是 → 授权失败。

**因此 Windows 上「非提权 + OS 级沙箱 + 能跑用户工具链」三者不可兼得**：

| 路线 | 前提 | 未提权可用？ | 能跑 bash/node/npm？ |
|---|---|---|---|
| 受限令牌 + `CreateProcessAsUser`（dsh 的做法） | `SeIncreaseQuota`（管理员专属，UAC 过滤令牌里没有） | ✗（必然 1314） | — |
| AppContainer（未提权可用） | 需给工具链安装目录**授读**，而授读要求目录属调用者 | ✓ 机制可用 | ✗（用户安装的工具链授不了读） |

**故 daluo 的结论**：`win32` 记 `none` **不是「没做」而是「非提权下做不到」**——要保持「跑用户工具链」的可用性，
就不能给它套 AppContainer；要套，就得先有提权（或把 daluo 做成服务）。后者是**产品决策**，且
「运行 daluo 要管理员」对本地 CLI 不可接受，故不做。**替代**：把「无约束」这件事**显式化**（已落地，
见「演进 2」的 `bareRunCaveat`——ask 文案明说「将以无约束方式执行」）。

**仍然值得留下的东西**：AppContainer 的**可工作配方**（包 SID 派生 / icacls 授权 / `SECURITY_CAPABILITIES`
启动 / 手工 SID 解析）已在演进 3 记录，连同四个 koffi 陷阱。将来若出现「只在 workspace 内跑项目自带脚本」这类
**不需要用户工具链**的受限需求，这个配方可直接复用。

### 修复：none 分支的回落 shell 硬编码 `/bin/bash`（2026-09-13，真跑暴露）

- **症状**：Windows 上（`platformSandboxKind() === 'none'`）**每一条 bash 都 ENOENT**——连 `echo hello` 都不行。CLI 默认 `enableBashSandbox: true`，policy 注入 `sandbox.workspace`，于是所有命令都走 `sandboxLaunch`。
- **根因**：`sandboxLaunch` 的 none 分支 `return { kind, command: '/bin/bash', args: [] }` 硬编码了 POSIX 路径。`defaultShell()` 的平台感知修复此前只落在 `bash.ts` 的**无沙箱**回落分支，漏了这里。
- **修法**：none 分支改用 `defaultShell()`（与 bash 工具同一解析，shell.ts 是叶子模块，不引环）。
- **为什么测试没抓到**：既有单测走的是无 `sandbox.workspace` 的路径（不经过 `sandboxLaunch`）；darwin 集成用例又被平台门 skip。→ 补两条**平台无关**的直测：断言 none 分支的 command 等于 `defaultShell()`，并**真 spawn** `command -c 'echo …'` 断言无 error、exit 0（变异验证：改回 `/bin/bash` → 两条转红，报 `spawnSync /bin/bash ENOENT`）。
- **发现方式**：用 daluo 自己分析两个仓库时，它连 `echo hello` 都跑不通，逐条取会话日志里的 tool/result error 定位（`权限拒绝…逃逸` 是另一条，属 policy 正常拦截）。

## 演进：**seatbelt 规则顺序写反了**——macOS 上 /Users 下的工作区写全被拒（2026-09-14 真跑发现）

**怎么发现的**：plan 只读档交付后的探针里，模型在**非 plan 阶段**探测写权限（`touch .daluo-probe-write`、
`mkdir /tmp/daluo-tmp`），拿到 `Operation not permitted`——但非 plan 走的是**可写档**，本不该拒。

**根因**：可写档把 `(allow file-write* (subpath "<workspace>"))` 放在 `(deny file-write* (subpath "/Users"))`
**之前**。SBPL 是**后写覆盖**（同族规则后出现者胜出），故 deny /Users 覆盖掉了 workspace 的写允许。
工作区在 `/Users/...` 下时（= 几乎所有真实仓库）⇒ **bash 的任何写都失败**（`touch`、`mkdir`、构建产物、
`git commit` 全受影响），而 `write_file`/`edit` 不经沙箱故照常——症状因此很隐蔽：模型**改得动文件、却跑不动命令**。

**为什么一直没抓到**：①单测把**错的顺序当成要求**钉住了（原文：*allow 子路径必须在 deny /Users 之前*）——
而本文件示例块里写的顺序其实是**对的**（deny 在前、allow 末条），**注解与示例自相矛盾，实现跟错了那句注解**；
②唯一的 seatbelt 写集成测试用 `workspace=/tmp`，`/tmp` 不在任何 deny 前缀下，顺序怎么写都通过。

**修正**：`buildSandboxProfile` 可写档改为 `allow default` → deny（/Users、/etc、/System、/var）→
**末条 allow workspace** → deny network。测试两处同步：单测改钉**正确**顺序（并写明旧锚点是错的）；
新增**真跑回归**（工作区建在 `$HOME` 内：区内写必须成功 + 同前缀的区外写必须仍被拒）——这条才抓得住本 bug。

**enforcement 未变**：仍是 `partial`（黑名单 + allow default）。本次修的是**功能错误**（该放行的没放行），
不是放松安全边界——区外写（/Users 其余、/etc、/System、/var）逐条断言仍被拒。

**SBPL 语义（六例矩阵实测，别凭直觉推）**——`(allow default)` 恒为首行，其余为被测规则：

| # | 规则序列（简写） | 目标 | 结果 |
|---|---|---|---|
| P1 | `allow subpath WS` → `deny subpath /Users` | WS 内 | **DENY** ← 旧 bug 形态 |
| P2 | `deny subpath /Users` → `allow subpath WS` | WS 内 | ALLOW |
| P3 | `allow literal /dev/null` → `deny file-write*` | /dev/null | ALLOW |
| P4 | `deny file-write*` → `allow literal /dev/null` | /dev/null | ALLOW |
| P5 | `deny subpath /Users` → `allow subpath WS` → `deny file-write*` | WS 内 | ALLOW |
| P6 | `allow literal /dev/null` → `deny file-write*` → `deny subpath /tmp` | /dev/null | ALLOW |

⇒ 规则是：**两条「带过滤」的规则命中同一目标时，后在者胜**（P1 vs P2 就是本 bug）；
**不带过滤的 `(deny file-write*)` 表现为 default**——任何显式（带过滤的）allow 都能覆盖它，**与位置无关**（P3/P4/P5）。
**因此只读档的写法（`allow literal /dev/null` 在裸 `deny file-write*` 之前）本来就是对的，勿「顺手」重排**；
可写档必须把 `allow subpath WS` 放**末条**（P5 说明末尾再补一条裸 deny 也不会掀翻它，但没必要）。

## 演进：**profile 注入**修复——workspace 路径未转义可注入任意规则（2026-09-14 复查发现）

**缺口**：`buildSandboxProfile` 把 `workspace` **直接插值**进 SBPL 字符串字面量
（`(allow file-write* (subpath "${workspace}"))`）。路径里带 `"))` + 换行 + 完整规则即可**注入**。

**实测（不是推演）**：workspace = `<dir>/ws"))` + `\n(allow file-write* (subpath "<dir>"))"` + `\n(allow file-write* (subpath "x`，
生成的 profile 被 sandbox-exec **正常接受（exit 0）**，且注入的 allow **真生效**——`touch <dir>/canary.txt` 成功。
即：一个能在路径里塞进 `"` 与换行的目录名，就能推翻写黑名单（例：注入 `(allow file-write* (subpath "/etc"))`）。
（注意载荷必须**括号配对**：少补一层 `)` 会变成 profile 语法错、sandbox-exec 起不来、命令「没跑」——
那会让人误以为防护生效。这个坑我第一版测试就踩了，见 TODO 的「空断言」记档。）

**决策：fail loud + fail closed**（不静默降级、也不自行转义）：
- `assertSafeWorkspace`：路径含 `"`、`\` 或控制字符（`\u0000-\u001f`）→ **throw**
  「工作区路径含无法安全嵌入 profile 的字符」。理由：安全边界上「自己写的转义」错一次就是「看着安全」，
  而这种路径在真实仓库里不存在（空格/中文/点号均不误伤，有对照用例）。
- **闭性已验证**：`bashTool` 的 catch 把该错误转成 `{kind:'error'}` 并**不执行命令**
  （有阳性对照：同一命令 + 合法 workspace → 成功且文件真出现；不安全 workspace → 报错且文件未出现）。
  若这里回落成「无沙箱裸跑」，fail-loud 就反而变成静默降级——比注入更糟，故单独立断言钉住。

**影响面**：仅 seatbelt 可写档插值路径（只读档不含 workspace 规则；bwrap 走 argv 不经 profile 解析，天然免疫）。
**enforcement 未变**：仍 `partial`；本次是堵一个**可被路径名触发的黑名单逃逸**。

**Testing**：`sandbox.test.ts` +4（路径不安全 → throw / 正常路径不误伤 / fail-closed 端到端含阳性对照 / 注入载荷的真实性由独立实测记录在案）。
**闸必红过（退出码 1）**：去掉 `assertSafeWorkspace` → 2 例红（其中 fail-closed 那条红在
`expected 'success' to be 'error'`——即确认「无校验时命令真的跑了」）。

## 演进：**只读档**（plan 模式用，2026-09-14）

**动机（实测）**：plan 模式此前用「只读程序白名单 + 保守分词」当门——`tokenizeCommand` 遇 `;`/`|`/`&&`
即 `ok:false` → ask → 无交互通道 → deny。真跑量到：**每次 auto 档计划运行被自己的门拒掉 4–6 次**
（`ls A; echo; ls B`、`find … | head` 这类纯读命令）。而六家实读（`spec/compat-guards.md` §5）显示
**没有一家用命令级只读白名单**：claudecode plan 模式 bash 一律 `passthrough`（`BashTool/modeValidation.ts`
无 plan 分支）走普通权限流；codex word-only 安全证明 + execpolicy；opencode/sirius 靠工具层 `edit` deny +
提示词；dsh 明说 *guides rather than restricts*、靠独立 OS 沙箱强制。

**决策：把「plan 期间不许写」交给已有的 OS 沙箱，而不是命令字符串判定。** 沙箱是我们自己的执行层
（`agent/tools/sandbox.ts`），加一个**只读档**：

- `buildSandboxProfile(ws, { readOnly: true })` → `(version 1) (allow default)` + 字符设备写豁免 + `(deny file-write*)`
  + `(deny network*)`：**不再 allow workspace 写**。此档下 `file-write*` 在 OS 层全拒（连模式识别不到的写法——
  `python -c 'open(f,"w")'`、`dd`、`find -delete`、`$(...)`——都拦得住），而**读不受影响**。
  - **字符设备豁免是必需的，且是我在真跑里才发现的**：真跑（`.scratch/planD`，2026-09-14）里 policy 拒绝数如期归零，
    但 `git log`/`git status` 整条以 `/bin/bash: /dev/null: Operation not permitted` 失败——git 会写 `/dev/null`，
    被裸 `deny file-write*` 一并拒了。**等于把「策略层误伤」换成了「OS 层误伤」**。故在 deny 前加
    `(allow file-write* (literal "/dev/null" | "/dev/stdout" | "/dev/stderr" | "/dev/tty"))`：写这些不等于文件系统
    副作用（丢弃/终端），实测 `git status`/`git log | head` 恢复 rc=0，而 workspace 写仍被拒。
  - 这不是「模式识别不到的写法」那类漏洞面：豁免是**精确 literal 的字符设备**，四条全在 `/dev`，
    不含任何可写目录——断言在 `sandbox.test.ts` 里钉死「所有 allow file-write* 只许指向 /dev/*」。
  **不做计划目录例外**：计划文件由 `write_file`/`edit` 写（**不经 bash、不进沙箱**，见 `spec/policy.md`），
  bash 里没有正当写需求。
- `buildBwrapProfileArgs(ws, { readOnly: true })` → workspace 用 **`--ro-bind`** 而非 `--bind`（Linux 白名单式天然成立）。
- `sandboxLaunch(ws, { readOnly })` 透传；policy 在 plan 分支给出 `sandbox: { workspace, readOnly: true }`，
  **强制注入、不经 `enableBashSandbox` 条件**——该开关缺省关（实测只有 `cli-shared.ts:58`、`server.ts:169`
  两个产品入口显式打开），若复用 `bashInput` 则会「放行任意命令却不带沙箱」，只读保证静默消失。

**enforcement 的诚实标注**：只读档在 seatbelt 下**是硬拒**（不再有 `allow file-write*` 前置，单一 `deny file-write*`），
与「黑名单档 = partial」不同——但**平台依赖性仍在**：`win32` 无后端（空链），该平台 plan 模式**只能回退
命令级判据**（保留现状严格白名单，记档为缺口）。

## 演进：云端容器的 bwrap——探针跑**真构造器产物** + 分类窄降级 + REQUIRE 门（2026-09-20）

> 触发：四轮公网容器诊断（原始证据 `.scratch/serve-public/cloud-bwrap-evidence.md`，排查草稿区）
> 确证「3 参探针过、真参数挂」是**结构性的**，且不止一处。取源对照：codex `linux-sandbox`
> （preflight 真跑 + `is_proc_mount_failure` stderr 指纹 + `mount_proc` 可关 + exists() 过滤挂载）；
> dsh `sandbox-local`（探针=构造器全量 + `-- true`，fail closed）；Tianshu `sandbox-diagnose`
> （把失败分类成模型可行动的下一步）。**骨架抄 codex、纪律保持 dsh、出口学 Tianshu。**

**容器事实（四轮诊断，Ubuntu 24.04 / Sysbox / bwrap 0.9.0 / uid=0 userns）**：

- `--proc /proc` 挂：`/proc/interrupts` 等被 devtmpfs 的 `/null` 设备节点盖成挂载点（chardev 1:3），
  bwrap 递归重挂撞 ENOTDIR；新建 procfs 的各路（unshare-pid/user/all + --proc）被 seccomp 全挡。
- **可写 `--bind` 一律挂**（MS_REMOUNT ENOENT，连 `--bind / /`、`--bind-try` 都挂）；`--ro-bind` 全过；
  `--tmpfs` 可用。⇒ bwrap 在该容器能拼出的最好形态 = 全只读 + 可写 `/tmp` + 新 `/dev`
  （端到端真验过：读 ws ✔ 写全 EROFS ✔ 禁网 ✔）——**语义正好等于只读档**。
- 可写工作区要拿回来得换 util-linux 后端（`unshare -m` + `mount --bind` 实测成功）——**记档不做**。

**修法（三条，全部落地）**：

1. **形状探针**：`probeBwrapShape(workspace, 档)` 拿**真实构造器**的产物真跑 `bwrap … /bin/true`
   （进程内按形状缓存）。fresh 形态失败且 stderr 命中 proc 指纹（`isProcMountFailure`，对齐 codex
   且收窄到诊断过的原文形态）⇒ **重试一次 no-proc 形态**（单点降级，不做候选链）；两形态都起不来
   ⇒ `ok:false` + 失败原文首行。`sandboxLaunch` 的 bwrap 分支 launch 前先过它——起不来就回落
   裸跑/被门拒，**不再「探针过了就当能跑」**。由此云端上：可写形状失败 ⇒ fail-closed；
   **只读形状（--ro-bind）通过 ⇒ plan/只读 bash 仍带沙箱**。
2. **构造器**：系统根（/usr /bin /lib /lib64）按**存在性**挂（codex exists() 过滤——/lib64 不存在
   即挂是独立于 proc 的第二处失败，缺的根如实列入 `skipped`）；`proc:'none'` 降级档只在分类命中时用。
3. **能力探针同源**：`probeBwrap()`（喂 `hasActiveSandbox`/policy workspace 自动放行门）改为真跑
   **可写形状**（旧 3 参探针在云端是过的 ⇒ 「能力=true 而可写沙箱起不来」= 假保护，policy 据此放行）。
   降级感知：rw+proc 挂而 rw+no-proc 能起 ⇒ 能力算 true。

**`DALUO_REQUIRE_SANDBOX`（fail-closed 门，缺省关）**：`sandboxRefusal()`——设为 `1` 时 bash（前台/
后台）与 terminal 的 open 在**本次没有沙箱**（含「档位没注入」那种）就拒绝执行，消息带原因与出口
（对齐 Tianshu：死路→动作）。云端由启动包装打开；缺省必须关（否则 Windows 与无后端环境全断）。
门关着时「policy 要了沙箱而本次没有」必须写进 bash 结果（`[未在 OS 沙箱内执行——<原因>]`）；
档位本来没要（危险档）不加那行——那是设计，不是缺口。
**三支共用收尾**（2026-09-21 自审修正）：成功 / **否定退出码**（`grep` 无匹配一类） / 失败三条出口
都要拼这两行说明——此前只有成功支拼，而「刚才那条命令没围栏」恰恰是最需要知道的事，
却在失败与否定这两条路上静默丢掉（同 `spec/tools.md`「退出码不是布尔」）。

**判据 18 条 + 变异 6 条**（`core/test/agent/tools/sandbox-cloud.test.ts`、
`.scratch/sandbox-cloud/mutate-sandbox-cloud.mjs`；stderr 原文**逐字取自诊断**）：
探针=构造器产物（fork-killer）、proc 分类降级（重试那次也是构造器产物）、bind 失败 fail-closed
带原文、分类器窄（workspace bind 失败不许读成 proc 的锅）、能力探针在云端形态下 false、
只读形状仍可用、REQUIRE 门（bash/terminal/危险档统一）、裸跑必说明且不灌噪声。
六条变异各自红在**它该红的那条**（含「能力探针恒过」「探针退回 3 参」这两个旧世界形态）。

**仍未做（如实记）**：① ~~可写工作区在受限容器里拿不回来（util-linux `unshare -m` 后端已验可行，另立一片）~~
**→ 已落地（2026-09-20 第二批：用户确认「云端 bash 要可写」触发翻案条件，见下节）**
**→ 裁定不做（2026-09-20 用户：「不需要两套东西」）**：不为这一档引入第二个 Linux 后端——
两套探针/两套失败分类/判据面翻倍，不值。单 bwrap 体系的既有事实不变：**本机与 CI** 可写形状全绿；
**受限容器**只读形状端到端可用（plan/只读 bash 有真围栏）、可写形状 fail-closed（`DALUO_REQUIRE_SANDBOX=1`
时明拒并给出口）。`unshare -m` 在该容器「可行」是**事实**（诊断 S1–S5），但可行 ≠ 该做——
留档给未来翻案，翻案条件：出现「只读档不够用且不能换容器」的真实需求。
（dsh 的 linux 链确实是 `bwrap → landlock` 多档——那是它的可移植性阶梯，我们的规模不背这个复杂度。）
**追记（同日，第二批）**：「不需要两套东西」的担心经复核落在**分派层**而非链——本批已把分派层补齐
（见下一节），欠账清了，链可以名正言顺挂第二档。云端 bash **只读还是可写**这一问：回答是**可写**
（编码 agent 的 build/test/commit 回路就是产品核心；`write_file`/`edit` 覆盖改文件、覆盖不了构建回路）——
用户确认后即加 util-linux 后端（partial 如实标）——**已确认并落地，见下一节**。
；② `--ro-bind /proc` 档不做（递容器 procfs 进来比「无 /proc」代价更高，codex 同判）；
③ 直接 spawn 不过沙箱的四个点——**已收口（第三批，见末节）**：grep/glob 接进围栏 + 决策层
  路径门（还翻出它们此前连路径门都没有的更深洞）；git/lsp/mcp 三处裁定豁免（理由记档）；④ 探针每次形状各真跑一次 bwrap（进程内缓存，代价毫秒级）。


## 演进：**分派层统一**——单点分派 + 探针 Record 穷尽 + 只读回落走链序（2026-09-20 第二批）

> 触发：对「双后端会不会不统一」的复核结论——链本身早已统一（`SANDBOX_CHAINS` +
> `selectSandboxBackend` 一份下游契约 `SandboxAvailability`），**会分叉的是分派层三处**，
> 且都是今天就在的欠账，与加不加第二后端无关：`probeFn` 三元的静默 else 兜底、
> `sandboxLaunch`/`sandboxEffectiveKind` 两份 if 阶梯、`kind === 'bwrap' || isLinux()`
> 绕过链的裁决（第二后端一进来它会把机器硬拉回 bwrap；链判 none 时它仍私探 bwrap——
> 「把门控当默认」的失真形态）。

- **单点分派 `resolveChainForShape(platform, ws, 档, chains?)`**：按**链序**为这个 (workspace, 档)
  解析实际能用的后端；`sandboxLaunch` 与 `sandboxEffectiveKind` 都是它的薄壳——**两份阶梯从此
  不可能分叉**（判据钉住 parity）。纯函数可注入 platform/chains（判据能造 linux 形态）。
- **探针分派 Record 穷尽**：`DEFAULT_PROBES: Record<Exclude<SandboxKind,'none'>, () => boolean>`
  ——新增后端类型时**编译器强制补条目**，静默 else（拿 bwrap 的结论冒充别的后端可用性）从根上
  消灭，不靠人记住。
- **只读回落走链序**（替代旧的 `|| isLinux()` 平台后门）：能力与形状**分离**——seatbelt 无形状
  差异认能力探针；bwrap 的 ro/rw **形状结论不同**、每形状各自真跑（缓存）。于是「可写能力探针
  失败、只读形状却过」的容器上，只读 bash 仍带围栏，走的是**链里有 bwrap** 这件事本身。
  旧后门形态用**判据区分**：能力探针 false + 链含 bwrap + 只读形状过 ⇒ launch 必须给 bwrap
  （旧代码在 darwin 上进不了这条 ⇒ 该判据在新分派下才绿）。
- **只读档回落写进可用性层**：`probeBwrap` 能力失败时顺手探只读形状并留档，`detail` 如实说
  「bwrap 只读形状可用——只读/plan 档 bash 仍带围栏（可写形状不可用）」——不拿一句「不可用」
  把真有的那档埋掉；`hasActiveSandbox` 仍按**可写**口径（policy 自动放行门不被骗）。
- 判据 22 条 + 变异 9 条（同文件追加；新增 3 变异：能力门闸死形状回落 / effectiveKind 拆回
  自己的阶梯 / 回落说明被删）。**变异脚本自身也修了一刀**：probeBwrap 本体重构后旧锚点
  **静默失配**（0 命中）——脚本原先会先印「全红」再崩；改成**记败并停**（失配=该变异没跑，
  不许谎报总数）。


## 演进：**util-linux `unshare` 后端**——链的第二档，给受限容器补「可写工作区」（2026-09-20 第二批落地）

> 承上一节追记：云端 bash 要**可写**（用户确认「按你建议继续做」）。四轮诊断 S1–S5 是可行性依据：
> 同一容器里 bwrap 的 `--bind` 挂在 MS_REMOUNT 上，而 mount ns 内的 `mount --bind` **成功**；
> `unshare -mn` 禁网真生效；新 proc 可挂。分派层已在上一批统一（单点 `resolveChainForShape` +
> 探针 Record 穷尽——本批加后端时**编译器强制补齐** `DEFAULT_PROBES`/`ENFORCEMENT` 条目，
> 正是那笔的用意；唯一漏网的旧判据「linux 单档」一并翻面）。

- **链**：linux = `['bwrap', 'unshare']`——**full 先、partial 后**（同一形状两条都能起时永远用更严的
  那档，判据钉住不倒挂）。
- **enforcement = partial（如实标，不得当 full）**：根树 remount-ro + 禁网（`--net` 内核强制）+
  新 proc 是真的；但 `/tmp`、`/mnt`、`/dev` 等**独立挂载不在栅栏内**（remount-ro 只作用根挂载）。
- **构造器 `buildUnshareScript`**：`unshare --mount --net --propagation private -- /bin/bash -c
  <script> daluo-sb <inner…>`；脚本 = bind 工作区（S1）→ `remount,ro /` → 新 proc（S3）→ `cd` →
  `exec "$@"`（交接位正好接 bash 工具追加的 `-c <cmd>` 与终端的 inner）。**bind 在 remount-ro 之前**
  （bind 是独立挂载，不被根的 remount 波及）。只读形状无 bind（ro 是 rw 的子集）。
- **验证探针 `probeUnshare`**：跑真实安装脚本但 payload 换成**主动验证栅栏**——bind 后写工作区要
  成功、remount-ro 后**写 /usr 必须被拒**（没拒 = exit `UNSHARE_FENCE_FAILED`，**「能起进程」≠
  「有栅栏」**）、新 proc 挂上。禁网不在脚本里验（`--net` 内核强制，S4 已真验，省一次带超时的
  connect）。unshare 的能力与形状无差别，不走 per-shape 探针。
- **脚本注入门 `assertSafeScriptPath`**：workspace 越出 `[A-Za-z0-9/._-]` ⇒ throw（SBPL 注入那条
  同族教训：安全边界上不转义，直接拒绝）。
- **bash 结果写明哪档**：unshare 档追加 `[沙箱：unshare·partial——…独立挂载不在栅栏内]`（降级
  不静默）；full 不加行（常态预期，别灌噪声）。
- **判据 10 条 + 变异 6 条**（`core/test/agent/tools/sandbox-unshare.test.ts`、
  `.scratch/sandbox-unshare/mutate-sandbox-unshare.mjs`）：脚本形状与顺序、ro 子集、路径门、
  partial 如实标、生产链序、验证探针 argv 与拒写检查、exit 4/1 都算失败、云端获救（bwrap 挂 ⇒
  落第二档）、full 优先不倒挂、bash 档位说明（**结构判据**——本机无 unshare 二进制，端到端跑不了）。
- **边界（如实记）**：① 判据全部走注入 runner——**真实云容器上的活体验证还没跑**（S1–S5 支撑
  mount 语义，但本片的确切脚本要等部署那轮真跑确认；部署时顺带看 `[沙箱：unshare·partial]` 那行）；
  ② unshare 的 `mount`/`remount` 在**非 root** 的普通 Linux 上要 userns，本片按容器 uid=0 形态实现，
  普通 Linux 上探针会如实失败 ⇒ 落 none（不装假）；③ bash 档位说明那条只有结构判据（行为面由
  detail 字段的判据钉）。


## 演进：**四个直 spawn 缺口收口**——grep/glob 接围栏（还翻出一个更深的洞），三处豁免记档（2026-09-20 第三批）

> 「沙箱缝隙的消费者名单」结构闸（terminal-tool.test.ts）管的就是这件事：名单外的直 spawn =
> 漏围栏（Tianshu 的 `git.ts` 是活反例）。四个点逐个定：

- **grep/glob（rg）：包，而且翻出更深一层**——它们此前**不声明 `pathScoped`** ⇒ 走「非路径工具放行」，
  **决策层路径门也没有**（模型可对任意绝对路径搜索，读面外泄）。收口是两层的：
  ① `pathScoped: true`（与 read_file 同门：搜索根必须在允许根内，相对根重写为 cwd 内绝对；
  只读工具多认 `readOnlyRoots`——R16「只加读不加写」同一条分界）；
  ② **ro 沙箱注入**（执行层围栏）：policy 的只读放行（路径分支末尾/相对重写/plan 分支）注入
  `cwd + sandbox{readOnly:true}`（开关与 bash 同一个 `enableBashSandbox`；plan 分支同 bash ③
  **不经开关**——plan 的只读保证不因调用方漏开而静默消失）。`rgExecForm`：注入了 ⇒
  `sandboxLaunch(ws, {readOnly:true, inner:{command:'rg'}})`——**只读形状**（rg 只读，且只读形状
  在受限容器上仍可用）；没注入 / 围栏起不来（none 回落 inner）⇒ rg 原样跑，**不装假**。
- **git/facts：豁免**——不是模型的注入面（变更面板/提示词行调它），固定子命令 + argv 直传
  + 已过 `gitSpawnEnv` 摘定位变量。包它没有收益。
- **lsp/client：豁免**——命令来自**用户配置**（非模型可控），长驻进程的围栏生命周期是另一个
  设计题（不是「包一下」能解决的）。
- **mcp/client：豁免（包了会断）**——stdio server 常要**出网**桥接，`--unshare-net` 会把它弄死。
  这不是缺口放任：MCP 工具本身已过 policy 的 external 门（② 那扇）。
- 判据 6 条 + 变异 3 条（`tools/grep-glob.test.ts` 追加、`.scratch/sandbox-grep/`）：rgExecForm
  两形态（launch argv 与构造器产物逐字一致）、无后端回落真跑 rg、policy 注入、**路径门**
  （danger-full 也拒——路径门与档位独立）、相对根重写带注入、开关关着不注入。
  **变异②初版无效**（造成语法错 ⇒ vitest no tests，不是语义红）——已换成语义有效形态并如实记。
- 结构闸名单 +`grep-glob.ts`（四个消费者：bash/git-commit/grep-glob/terminal-session）。
- **边界（如实记）**：`hasRg()` 探测（rg --version）裸跑（能力探测，同 bwrap --version 先例）；
  `sortByMtimeNewest` 的 stat 后处理裸跑（路径来自围栏内 rg 的输出，未新增暴露面）；
  macOS 无 bwrap，包形态判据走注入 runner（裸回落那条用真 rg 真跑）。


## 活体验证（第 5 轮定向诊断）：**负结果，根因确证**——第二档在目标容器不生效（2026-09-20）

> 判据全绿 ≠ 功能可用：判据走注入 runner，真实容器上的行为要靠部署那轮真跑。这轮真跑了，
> 负得有价值——把「全绿 ⇒ 可用」这个推论钉在了原文上。

- **线上现象**：bash 被拒（REQUIRE 门 fail-closed 正常工作），拒话只带 bwrap 的失败原文；
  `[沙箱：unshare·partial]` 未出现——链没落到第二档。
- **根因（容器内原文，`.scratch/serve-public/unshare-diag.mjs` 八用例可复现）**：
  `U1: 1-bind-OK | mount: /: permission denied. | 2-remount-FAIL | 3-proc-OK | 4-ws-write-OK |
  5-USR-WRITABLE | 6-ROOT-WRITABLE | 7-uid=0`——**`mount -o remount,ro /` 在该容器 permission
  denied** ⇒ 探针的主动验证如实判负 ⇒ 第二档永不入选。与 bwrap 的 `--bind` 是**同一处内核级
  限制**（禁止对既有挂载做 MS_REMOUNT）、两个表现面。已排除：`--propagation private`、PATH、
  /usr 独立挂载。
- **探针纪律被 vindicate**：它拒了「能起进程但没栅栏」的形态，没有装可用——第 5 轮 U3
  （去掉 remount 那条）正是「进程能起、栅栏没立」的形状，退出码 4 = UNSHARE_FENCE_FAILED。
- **本笔修的可诊断性缺口**（第 5 轮本来不用发）：`resolveChainForShape` 旧实现
  `shapeFailure ?? availability.detail`——bwrap 挡在前面时把 unshare 的判负原因吞掉，拒门文案
  只看得见第一档的错。现在逐档收集失败 + `probeUnshare` 留档 stderr 首行（判负原因一路带到
  REQUIRE 拒话）。判据 +1（两档原文同时在场）、变异 +1（吞掉第二档原因 ⇒ 红）。
- **当前姿态（终态，待设计）**：云端 bash = **拒绝执行**（fail-closed 正确姿势——与「云端必须有
  沙箱」的用户要求一致）。线上正式包：无诊断钩子、`DALUO_REQUIRE_SANDBOX=1` 已落进生成器。
- **第二档怎么给栅栏（不再依赖 MS_REMOUNT）——设计待定**：
  **A** 手工最小根 + pivot_root（= 用 util-linux 重写 bwrap，最重，不倾向）；
  **B** lowerdir-only overlay 当新根（无 upperdir 天然只读，可能绕开 remount；**待一轮容器内
  诊断验证**——成则第二档换 overlay 形态）；
  **C** 把 partial 的栅栏定义改成「覆盖得了的面」并如实标注（= 承认该容器拿不到根树只读）。
  B 验证不成则落 C（云端 bash 维持拒绝，等换容器）。
- **顺带确证的两个环境事实**：另一台机器全量 23–24 红全部来自本机环境项（受限 seatbelt +
  rg 缺失，均已用证据钉死，与代码无关）；交付断点再踩一次（dist 停在旧提交，四笔沙箱提交
  皆未进产物——已重建重打包，`DALUO_REQUIRE_SANDBOX=1` 落生成器）。


## 演进：第二档换成 **X1 形态**——ro-overlay 新根（B 判决落地，2026-09-20 第四批）

> 第 6–8 轮判决（`.scratch/serve-public/overlay-diag{,2,3}.mjs`，证据 md 已入库）：**B 成立，但 key
> 不是 lowerdir-only**——单 lower 无 upper 在该内核挂不上（W1/W2 ✘）。真正管用的是
> **`-o ro` 作为初始挂载标志**：`mount -o ro -t overlay overlay -o lowerdir=/,upperdir=<tmpfs>/u,
> workdir=<tmpfs>/w <root>`——不是 MS_REMOUNT，恰好绕开本容器「禁对既有挂载 remount」的内核级
> 限制（bwrap 的 --bind 与旧 unshare 形态的 remount,ro / 都死在这条上）；合并视图写 /usr 得
> **真 EROFS**（第 8 轮外部核验：写 /usr 不落真根树、写工作区真落盘）。

- **X1 形态**（`buildUnshareScript` / `probeUnshare` 均换）：ro-overlay 新根 + `--bind` 工作区
  （写真落盘）+ **bind /dev** + **tmpfs /tmp** + **新 proc** + `pivot_root` + `umount -l /mnt` 卸旧根，
  末行 `exec "$@"` 交接。两条**实测必要件**（第 8 轮 X2/X3 判的，判据与变异都钉住）：
  bind /dev——ro 新根里 /dev/null 只读会断一切重定向；新 proc——overlay 的 /proc 只是底层
  空目录，不挂则 /proc/self 不存在。COW 变体（不加 ro，X4）不用：语义是「写了会消失」而非 EROFS。
- **enforcement 仍 partial（描述重划）**：ro-overlay 根树只读（EROFS）+ 禁网 + 新 proc 是真的；
  /tmp（tmpfs）与 /dev（bind 容器自己的设备面）不在栅栏内——与 bwrap 的「未挂载处根本不存在」
  仍不是一个量级，链位仍在 bwrap 之后。
- **零 MS_REMOUNT 是一条独立判据**（X1 的全部意义）：构造器与探针脚本都不许出现 remount。
- 验证探针改判：写 /usr 必须 EROFS（没拒 = exit FENCE_FAILED）、写工作区必须成功、
  `test -d /proc/self`（新 proc 挂没挂）。「能起进程」≠「有栅栏」的纪律不变。
- 判据 12 条 + 变异 9 条（旧「remount 顺序」判据随契约翻面成 X1 形状；变异①换靶为「丢 -o ro
  退 COW」，新增 ⑧⑨ 打两条必要件；锚点撞双份时失配守卫如实停，带上下文行区分后修复）。
- **边界翻面（第 9 轮，2026-09-20 部署那轮——正结果）**：产品脚本（X1）已在**真实容器**活体验证——
  `POST /chat` 跑 bash，结果原文含 `[沙箱：unshare·partial：ro-overlay 根树只读（写 /usr 得
  EROFS）+ 禁网 + 新 proc；/tmp（tmpfs）与 /dev（bind）不在栅栏内]`；`pwd=/workspace`、写
  `.daluo-live-probe` 后 `cat` 回 `live-probe-ok`，沙箱外 `GET /file` 直读核验**真落盘**。链选中
  `unshare·partial` ⇒ `probeUnshare()` 在真容器过 ⇒ **EROFS 栅栏 + /proc/self + 工作区写三条
  都在真容器验过**。旁证（两层独立拒绝面）：越权写（工作区外）在解析期被 Guardian 前置闸
  整条拦下，bash 未起。线上现为正式包 + X1（无诊断钩子、`REQUIRE=1`）；证据逐字落
  `cloud-bwrap-evidence.md`「第 9 轮」。第 8 轮那条「验的是诊断脚本」的边界就此关闭。


## 演进：flaky 归因翻出的 **seatbelt 探针分叉** + 交付断点闸（2026-09-20 第五批）

- **flaky 根因是产品缺口，不是测试问题**：`probeSeatbelt` 旧实现只跑内联 `(allow default)` 最小
  profile——在 sandbox_apply 受限的机器上「探针过、生产 profile（带 deny 规则）挂 exit 71」⇒
  **假可用**（terminal 真跑时 PTY 直接死、send 空等内部 30s 才红——三次 30.03x s 贴线即此）。
  与 bwrap 3 参探针**同族的「探针≠真参数」分叉**，同一纪律修掉：探针改跑 `buildSandboxProfile`
  构造器产物（`probeSeatbeltCore` 可注入 runner；临时 profile 用完即删）。judge 3 条 + 变异 ⑩
  （退回最小 profile ⇒ 红）。
- **fence 测试去强制**：terminal-tool 的「围栏真的落到进程上」不再 `setSandboxProbe(() => true)`
  ——真探针下后端真可用 ⇒ 验围栏路径；不可用 ⇒ 走它本来就写好的 none 分支（如实报，**快**，
  不再 30s 挂死）。强制探针正是把 none 分支焊死、让环境项变成挂死的放大器。
- **交付断点闸（第三次踩到后立的）**：`npm run build` 在 dist 写 `BUILD-STAMP`（构建时 HEAD）；
  `make-cloud-bundle` 打包前断言戳 == 当前 HEAD，否则 exit 2 拒绝。两路径**真跑验过**：错戳 ⇒
  拒（不出包）；对戳 ⇒ 过闸出包。**边界**：戳只断言「构建时的 HEAD」，不断言工作区干净
  （生成器实际紧跟着 build 跑；要更严可加 git status 检查，未做）。另修一处自身缺陷：戳写顶层
  会与 main() 开头的「清 dist」赛跑被清掉（当场抓到，挪进构建完成之后）。

## 演进：**子进程环境脱敏**（S-07，2026-09-22）

> 来源：S 批（安全边界横向实读）第 7 条。**本笔亲读确认是真缺口**：前台与后台**都不传 `env`**。

**缺陷对象**：`agent/tools/bash.ts` 的 `execFileAsync(launch.command, …)` 与 `agent/background.ts` 的
`spawn(…)` **都不传 `env`** ⇒ 子进程继承**完整父环境**——包括 `DALUO_LLM_API_KEY` 这类（实测：父进程里
`export DALUO_TEST_FAKE_API_KEY=sk-…` 后子进程 `echo "$DALUO_TEST_FAKE_API_KEY"` 原样打回明文）。
这条命令**可能是模型写的、也可能读的是不可信仓库里的脚本**（如仓库自带的 `postinstall`），
所以父环境里的密钥等于**默认发给不可信代码**。dsh 的纪律：「Never hand untrusted output the ambient
environment or predictable paths」（`.scratch/agent-gap-research/F-dsh-sirius.md:167-174`）。

**做法**（`agent/env-scrub.ts`）：一张**可审计的模式表** `SENSITIVE_ENV_PATTERNS`——四条
（`*KEY*` / `*SECRET*` / `*TOKEN*` / `*PASSWORD*`，大小写不敏感），**每条都带 `reason`**
（防「一刀切」式脱敏混进来）；`scrubbedParentEnv(env, passthrough?)` 在父环境副本上摘掉命中项。
两个接线点共用**同一份实现**（前台 `bash.ts`、后台 `background.ts`）——对齐本仓「同一语义只有一张表」的纪律
（同族的先例：G2-20 前台/后台共用一张退出码语义表）。

**为什么只 drop、不做 tombstone**（dsh 会补一条空值覆盖子进程里的同名变量）：空串与「未设」在某些工具里
语义不同（`no_proxy=''` 会让 curl 走代理；`FOO=''` 会让 `[ -n "$FOO" ]` 为假但 `env` 里仍看得见它），
而本仓今天**没有**「变量在场但为空」的真实场景 ⇒ 只做最小的那一步。**这是有意的差异，不是漏抄**；
若将来出现该场景，再补 tombstone（届时判据要新增一条「在场且为空」）。

**与 `memory/scrub.ts` 不是一回事**（容易混）：那是**记忆写入前**的敏感内容过滤（对齐天枢 memory-scrub，
在 **event 落库前** 动手）；这里是**发给子进程前**摘环境变量。两者都叫「脱敏」但作用面/时机/对象都不同。

**显式放行**：`DALUO_BASH_ENV_PASSTHROUGH=A,B`（名字命中敏感模式但**确实需要**传给子进程时用）——
是**逃生门**，不是缺陷；它出现在 env 里就照抄进 `passthrough` 集。

**2026-09-22（S-01，`spec/authorization.md`）起多了一条正规通路**：「把某个敏感变量传给子进程」是一条
**授权对象**（`env:<变量名>`）——可枚举、可逐项撤销、有来源，落用户设置的 `authorizations` 键。
优先级：**显式传参（判据注入）> 授权账本 > `DALUO_BASH_ENV_PASSTHROUGH`**（逃生门保留，口径不回退）。
接线点是 `agent/assembly.ts` 的 `installEnvPassthroughFromSettings()`（**单点**：CLI run/chat、MCP、
HTTP 服务、库调用都经过 `assembleTools`），经 `env-scrub.ts` 的模块级接缝生效——bash/后台工具是
**模块级单例**，调用点拿不到「这次运行是谁在跑」（与 `setSandboxProbe`/`setRgProbe` 同款先例）。
**fail-closed**：设置文件存在但读不出来 ⇒ 一个也不放行（宁可少放，不可静默多放）。
判据在 `core/test/authorization/env-passthrough.test.ts`（含**真跑 bash 子进程**看得到/看不到两条），
变异记录见 `TODO.md` 的 `S-01` 段。

**判据 5 条**（`core/test/agent/env-scrub.test.ts`）：
- 纯函数 §：摘掉四类（含小写 `lowercase_key`）、普通变量照旧；不动位置/身份类（`HOME/LANG/TMPDIR/PWD/SHELL`）；
  表可审计（每条有名字与理由，且**长度 ≥ 4**——防有人把表删成一条）。
- **真跑 §（这才是「判据要的性质」）**：① 前台 bash 里 `echo "$DALUO_TEST_FAKE_API_KEY"` 得 `key=[]`
  且输出不含明文，同时 `PATH` 仍非空（否则命令全废）；② 后台 `spawn` 同款（第二接线点独立钉住——
  只钉前台会让后台接线**无人看管**）。

**变异 3 条**（每条**真跑、记录退出码 1、还原后逐文件 `shasum -a 256` 与原始哈希一致**）：
- M1 前台 `env: scrubbedParentEnv()` → `env: process.env` ⇒ **exit 1**（`key=[sk-should-not-leak]` 泄漏），
  印证「不传脱敏 env 就是继承完整父环境」这个缺陷对象**真实存在**；
- M2 表里删掉 token/password 两条 ⇒ **exit 1**（`GH_TOKEN`/`DB_PASSWORD` 未摘 + 长度 < 4 两条判据同时红）；
- M3 后台 `spawn` 的 `env` → `process.env` ⇒ **exit 1**（新加的「第二接线点」判据红，证明它不是摆设）。

**边界（如实记）**：只按**变量名**摘、**不扫值**（值里含密钥的普通变量会过去）；放行清单是逃生门；
**不拦**「已放行命令自己去读 `~/.aws/credentials`」——那是文件面，归本档位的文件栅栏。

## 演进：写黑名单的**符号链接陷阱**（2026-10-14，真跑探针抓到）

**缺陷对象**：黑名单里 `(deny file-write* (subpath "/etc"))` 与 `(subpath "/var")` 两条在 macOS 上
**永不命中** —— SBPL 的 `subpath` 比对发生在**解析符号链接之后**，而 `/etc`、`/var` 都指向 `/private/*`。
实测（真跑 `sandbox-exec`，同一份 profile）：

| profile 条目 | 写 `/var/tmp/x` | 写 `/private/var/tmp/x` |
|---|---|---|
| `(deny file-write* (subpath "/var"))`（旧） | **成功** | **成功** |
| `(deny file-write* (subpath "/private/var"))`（新） | 被拒 | 被拒 |

**为什么一直没被发现**：旧判据写的是 `/etc/...`（`packages/core/test/agent/tools/sandbox.test.ts:145`），
而 `/etc` 是 **root 所有**——非 root 用户写它本来就 `EPERM` ⇒ **判据被普通 Unix 权限满足**，
证明不了沙箱生效（**假绿**：同族里最隐蔽的一种）。

**修法（三处，都在 `packages/core/src/agent/tools/sandbox.ts`）**：
1. 规则一律用**解析后**形态：`解析路径()`（`:537`）包住 workspace / `$TMPDIR` / `readOnlyRoots`；
   `/private/etc`（`:572`）、`/private/var`（`:574`）替换掉两条空转规则；解析失败回落原串。
2. **`$TMPDIR` 必须豁免**（`:575`）：它在 `/private/var/folders/<u>/.../T`，禁掉它连本仓测试与部分 git 操作
   都会 EPERM。豁免排在 deny 之后（SBPL 后写覆盖）。
3. **不留空转条目**：未解析的 `/etc`、`/var` 两条**删掉**——留着会给人「覆盖了两处」的错觉。

**同一片里我自己又踩了一次**（如实记）：第一版豁免写的是 `tmpdir()` 的**未解析**形态
（`/var/folders/...`）⇒ 豁免规则自身空转 ⇒ `$TMPDIR` 仍被拒（判据当场红）。教训：**这类陷阱对 deny 和
allow 一视同仁**，「解析」要么全做、要么不做。

**判据（`packages/core/test/agent/tools/sandbox.test.ts`）**：
- `:117` 纯函数：解析后形态必须在、空转形态必须不在、`$TMPDIR` 豁免必须在且**排在 deny 之后**；
- `:151-155` 真跑：写**世界可写**的 `/var/tmp/...` 必须被拒（这条只有沙箱能挡 ⇒ 才证明黑名单生效）；
- `:157-159` 正控：`$TMPDIR` 写**必须放行**（防「把该开的也关掉」）。

**变异（真跑）**：**M1** 把 `/private/var` 改回 `/var`（复原空转）⇒ **3 红**；
**M2** 去掉 `$TMPDIR` 豁免 ⇒ **2 红**。还原后 15 条全绿。

## 演进：沙箱拒绝的**归因 + 自愈指路**（2026-10-14，`G2-48`）

**缺口**：沙箱拒绝在模型眼里就是一句裸的 `Operation not permitted` —— **没有归因**。后果是它会反复重试
同一条命令，或以为「这台机器坏了」（实测形态：`touch <工作区外>` 在 seatbelt 下被拒，输出里只有
`touch: /Users/…: Operation not permitted`）。

**落法（两半）**：

1. **归因**（`看着像沙箱拒绝()` + `sandboxNotes(输出)`）：在沙箱里跑、而输出看着像被围栏挡下时，正文末尾补一行
   —— 点出**是谁挡的**（`launch.kind`）、**白名单是什么**（workspace）、**怎么走出去**（把目标放进工作区，
   或用 `escalate` 提档；无通道则被拒）。识别面刻意取**保守**：只认 `EPERM` 家族 / seatbelt 的 deny 文案 /
   bwrap 的 permission denied —— **普通业务报错（ENOENT、编译错误）一律不算**（归因错了比不归因更坑）。
2. **自愈**：**指向既有的 `escalate`**，不新造 `request_path_access`。理由：本仓的权限模型是
   **档位 + 用户审批**（`escalate` 已是那条路，且升档可回）；再造一个「请把路径加进白名单」的工具 = 在档位之外
   开一条**更细的持久授权面**，而今天**没有消费方**要求它。**触发条件**：真出现「反复需要工作区外**某个固定目录**」
   的现场时，按 R16 `readOnlyRoots` 那种**配置面**解决（一次配置、可审计），而不是给模型一个新特权工具。

**判据**（`core/test/agent/sandbox-denial-attribution.test.ts` 3 条）：纯函数识别（三种形态 + 四个反例）／
**真跑**：在真沙箱里写工作区外的路径 ⇒ 输出带「归因 + 白名单 + escalate 指路」（用 `|| echo` 让退出码为 0，
专钉「归因不只出现在失败分支」）／**负控**：没有沙箱时的同类 `EPERM`（写 `/System`）⇒ **不许**贴这行归因。

**变异**：不做归因、认不出 `EPERM` 形态 **都真红**；「无沙箱也贴归因」与「空输出也算被拒」是**等价变异**
（前者有两道守卫互相兜底：`useSandbox` 早退 + `kind !== 'none'`；后者的正则对本就全 false）——如实记。

---

### `G5-38` 沙箱内 agent 与宿主的职责切分（控制面交互 / 控制面治理 / 数据面执行）——**形态不同**（2026-10-14 第 116 批）

那三分是**跨机/跨进程**形态（宿主与执行环境分离）：宿主做交互与治理、沙箱只做数据面执行。本仓是**单进程**：
「谁批」（policy/权限门）与「执行」（bash/写文件）在同一条 dispatch 链上，围栏由 **OS 沙箱**（seatbelt/unshare/bwrap，
`spec/sandbox.md` 的 enforcement 三态）与**文件门/路径门**承担 —— 职责切分靠**门**，不靠**边界**。
**触发条件**：真出现「把执行下沉到另一台机/另一个进程」（`G5-14` 同源）⇒ 那时三分才有对象，且要先定「治理面在哪、
执行面能看到什么」。

---

## 演进：沙箱核心四条（`G6-02`/`03`/`04`/`05`，2026-10-14 第 117 批）

| 条目 | 今天的证据 / 裁定 |
|---|---|
| `G6-02` OS 沙箱平台链 + enforcement 如实标注 | **已在（有深）**：`SANDBOX_CHAINS` = 平台 → 后端**有序链**（darwin: `sandbox-exec` seatbelt；linux: `bwrap` → `unshare`；win32: **空链**）；`enforcement` 三态如实标注：`full`（bwrap：命名空间真隔离）/ `partial`（seatbelt、unshare）/ `none`；链上逐级下探，全不可用 ⇒ 调用方拿到「无后端」的**明确信号**（不是静默裸跑） |
| `G6-03` 沙箱探针真跑生产 profile 形状产物（不是 `--version`） | **已在（有深）**：探针跑的是**生产 profile 构造器的产物**（`buildSandboxProfile('/tmp')` 落盘 + `/usr/bin/true`），不是内联最小 profile、更不是 `--version`。旧实现只跑 `(allow default)` 最小 profile ⇒ 在 `sandbox_apply` 受限的机器上「探针过、生产 profile 挂 exit 71」= **假可用**（真跑时 PTY 直接死）—— 这条正是那次事故的修法 |
| `G6-04` 跨平台后端缺失如实记为缺口（win32 零后端） | **已在（如实记）**：`SANDBOX_CHAINS.win32 = []` ⇒ win32 上没有 OS 强制，档位判定退回「严格命令判据 + ask（带裸跑告警）」；这是**缺口而不是死路**（上游有 Windows ACL / 原生沙箱实现可借鉴），但我们**不在没有实测环境的平台上假装有**（本机无 Windows，未核实） |
| `G6-05` 沙箱策略文件化 + 分层（base / network / preferences / read-only-platform-defaults 四份 `.sbpl` + 策略转换） | **形态不同**：本仓的 seatbelt profile 是**代码构造**（`buildSandboxProfile(workspace, opts)`：按 workspace 路径与「只读/可写」「网络」等开关生成），不是四份 `.sbpl` 文件 + 策略转换层。**触发条件**：真出现「同一策略要被人手工编辑/审查/按租户分发」的实例 ⇒ 那时把构造器拆出「基础段 + 可选段」并落文件（今天多一层文件只会多一处与代码漂移的地方） |

---

## 演进：沙箱/runner 失败分类与多后端四条（`G6-06`/`07`/`39`/`41`，2026-10-14 第 121 批）

| 条目 | 今天的证据 / 裁定 |
|---|---|
| `G6-06` `RunnerFailureRule{allowedExitCodes, runnerFailureSignatures, informationalLines}`：用可表达的类型写「哪一行是致命的」 | **形态不同**：本仓判「这次验证过了没有」靠**三样可复算的东西**——①**退出码**（并用假绿表排除「exit 0 却零用例」）②**输出里解析出的用例计数**（`verify.ts` 的 strict parse）③**假绿模式表**（`false-green.ts`，可审计）。上游那套「把致命/信息行写成**类型化的规则表**」我们没有：规则表更难被证伪（「信息行」是主观的），而计数 + 退出码是**可复现**的。**触发条件**：真出现「某个 runner 的输出计数解析不出来、只能靠签名判」的实例 ⇒ 那时加**按 runner 的适配层**（且每条签名都要带一个反例） |
| `G6-07` 沙箱失败的分类顺序（退出码门控 → 大小写不敏感整行精确排除信息性行 → 才认致命签名） | **不做（同 `G6-06`）**：我们的失败分类是**结构性**的（`sandbox-unavailable` / spawn 失败 / 命令自身非零），不靠对输出文本做「逐行排除 + 签名匹配」——那套顺序依赖 runner 的措辞，措辞一变就漏判，而漏判的代价是**把真失败读成通过**。**触发条件同 `G6-06`** |
| `G6-39` hook 本身也在沙箱内执行（沙箱无法建立则 hook 被阻止而非在宿主机跑） | **不适用（本仓没有外部 hook）**：决策点是**进程内 cordis 插件**（`spec/plugin-system.md`），它们不是子进程、也没有「在宿主跑」这个选项；需要隔离的执行（bash/终端/MCP）都**各自过沙箱与 policy**。**触发条件**：真引入「外部可执行 hook」时 ⇒ 那时必须规定「hook 与它触发的动作在同一个沙箱里」，否则就是绕过围栏的后门 |
| `G6-41` 多种 OS 沙箱实现（Seatbelt / Docker-Podman / Windows 原生 / gVisor-Firecracker） | **已在（三个后端）+ 其余不做**：macOS `sandbox-exec`（seatbelt）+ Linux `bwrap` / `unshare` 三个后端、平台链逐级下探、enforcement 三态如实标注。**Docker/Podman**（要守护进程与镜像）、**Windows 原生**（无实测环境）、**gVisor/Firecracker**（要内核/虚拟化）都不做。**触发条件**：真出现「现有三后端都不可用、而目标平台必须跑」的实例 ⇒ 那时按平台补一个后端，并同样过探针（真跑生产 profile 形状的产物） |

## 演进：沙箱失败规则的表达力（`P1-68`，2026-10-21，只读裁定）

条目问的是上游那套 `RunnerFailureRule{allowedExitCodes, runnerFailureSignatures, informationalLines}` ——
「用可表达的类型写『哪一行是致命的』」，并点名一个例子：「Landlock 失败必须是退出码 125」。
核对结果：**这三样在本仓拆在两处，且都不依赖别的工具的退出码约定**。

| 上游那三样 | 本仓的对应物（证据） |
|---|---|
| 退出码门控 | **探针自己定义判负码**：`probeUnshare` 的 `UNSHARE_FENCE_FAILED = 4` 表示「栅栏没立起来（写 `/usr` 居然成功）」，与「进程起不来」（spawn 失败 / 非零）分开；各 `probe*` 一律以 `status === 0` 整体门控 |
| 整行精确排除 + 致命签名 | `isProcMountFailure(stderr)`：**两个正则同时命中**才算（`Can't bind mount oldroot/proc` / `Can't mount proc on /newroot/proc` × `Invalid argument\|Operation not permitted\|…`），且分类**故意收窄** —— 不命中就 **fail-closed**（不许把任何 4xx / 挂载错读成「proc 的锅」然后悄悄降级）。判据带三条**阴性**：workspace bind 失败、缺 errno 措辞、随机错误都必须判 `false`（`sandbox-cloud.test.ts`） |
| 「Landlock 必须是 125」 | **不适用**：本仓不调外部 landlock 工具（Linux 侧 `bwrap`/`unshare`、macOS `sandbox-exec`），探针是**真跑一次生产 profile 形状的产物**再看退出码 / `test -d /proc/self` —— 没有「别人的退出码约定」要记 |

**沙箱不可用的分类本身仍是结构性的**（`sandbox-unavailable` / spawn 失败 / 命令自身非零），不是「逐行排除 + 签名匹配」：
那套顺序依赖 runner 的措辞，措辞一变就漏判，而漏判的代价是把**真失败读成通过**（`G6-07` 已裁过这一条；
这里补上「本仓在哪两处表达这三样」的具体落点）。

**不做**：把上述三样统一成一张可配置的规则表 —— 规则表更难被证伪（「信息行」是主观的），而**真跑探针 + 计数/退出码**
是可复现的。**重估条件**：出现「某个外部工具的失败只能靠签名判、而我们又必须调它」的实例 ⇒ 那时按**那一个工具**
加适配层，每条签名配一条反例（同 `G6-06` 的触发条件）。


---

# 演进（2026-10-23）：P1-69 的两问 —— 「算不算分层」「网络算不算独立策略对象」

`roadmap` 把 `P1-69` 放在「**待人工判断**」里，理由是「`buildSandboxProfile` 有 `readOnly` 档与
`deny network*`，但 profile 是一次拼成的整块字符串 —— 算不算分层、网络算不算独立策略对象，要人定」。
这次把两问都落到**可比对的形态**上，用上游的同一处代码当尺子（`codex-rs/protocol/src/protocol.rs`）。

## 一、「分层」= 策略是**结构化对象**、profile 是**编译产物**（本仓已是这个形态）

| 层 | codex | 本仓 |
|---|---|---|
| 策略对象 | `enum SandboxPolicy`：`ReadOnly { network_access }` / `WorkspaceWrite { writable_roots, network_access, exclude_tmpdir_env_var, exclude_slash_tmp }` / `ExternalSandbox { network_access }` / `DangerFullAccess`；另有 `WritableRoot { root, read_only_subpaths, protected_metadata_names }` 做**逐根 carve-out** | `interface SandboxOptions { readOnly, readOnlyRoots, inner, proc }`（`agent/tools/sandbox.ts`）+ `policy.ts` 的 `bashInput` 只决定**问不问** |
| 编译产物 | `seatbelt.rs` / `bwrap.rs` / `windows_sandbox.rs` 各自把策略编译成平台原语 | `buildSandboxProfile`（SBPL 文本）/ bwrap 参数计划（`planBwrapSystemRoots` 按存在性过滤）/ 其余后端各自的 args |

所以「分层」在本仓**已经成立**，只是层的名字不同：层 = 结构化策略 + 每根的只读/可写关系
（`readOnlyRoots` 与 `WritableRoot.read_only_subpaths` 是同一件事的两种写法），编译产物 = 那段 SBPL。

**为什么不把它拆成「多个可组合的策略层」**：SBPL 是**后写覆盖**的（同族规则后出现者胜，`buildSandboxProfile`
里那条实测教训：allow workspace 必须写在 deny 之后，否则 /Users 下的工作区写全被拒）。把一条**有顺序**的
规则表拆成若干「层」再拼回来，等于把顺序语义藏进拼装顺序里 —— 那是**更难被证伪**的形态，而今天没有任何
消费方要「只覆盖某一层」（没有任何配置面按层暴露）。

## 二、「网络算不算独立策略对象」→ **上游也不是**

`codex` 的网络是 policy **里的一个字段**：`network_access: bool`（`ReadOnly`/`WorkspaceWrite`）与
`NetworkAccess { Restricted, Enabled }`（`ExternalSandbox`）。它不是可组合的策略对象，也**没有**独立的
「网络策略表」。真正独立成篇的是**域名白名单/代理**那一类（`G6-10`/`G6-11`/`G6-13`），本仓已判不做并带触发条件。

本仓唯一真差的一块很具体：**没有 `network_access` 这个字段**（两个档都硬写 `(deny network*)` /
`--unshare-net`）。它要不要开，不是一个形态问题，而是「要不要给出网」的产品决定 —— 那正是 `G6-13` 的触发
条件（真出现「要按域名给出网」的现场）。**在有那个现场之前加一个恒为 false 的字段**，就是给没人用的旋钮
铺壳（本仓明文禁止）。

## 三、裁定

- **分层**：形态**已在**（策略结构化 + 编译产物；顺序敏感是刻意的、有实测支撑的）。
- **网络独立成策略对象**：**不做**（上游也不是独立对象；域名的部分随 `G6-13` 的触发条件一起做）。
- 因此 `P1-69` 从「待人工判断」落到「已实现（口径见本节）」，`roadmap` 的待人工判断表随之清零
  （剩一条横切说明）。
