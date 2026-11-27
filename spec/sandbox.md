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

> 这一节已迁出（2026-11）：正文见 `sandbox-history.md`（同名小节）。

## 演进：**seatbelt 规则顺序写反了**——macOS 上 /Users 下的工作区写全被拒（2026-09-14 真跑发现）

> 这一节已迁出（2026-11）：正文见 `sandbox-history.md`（同名小节）。

## 演进：**profile 注入**修复——workspace 路径未转义可注入任意规则（2026-09-14 复查发现）

> 这一节已迁出（2026-11）：正文见 `sandbox-history.md`（同名小节）。

## 演进：**只读档**（plan 模式用，2026-09-14）

> 这一节已迁出（2026-11）：正文见 `sandbox-history.md`（同名小节）。

## 演进：云端容器的 bwrap——探针跑**真构造器产物** + 分类窄降级 + REQUIRE 门（2026-09-20）

> 这一节已迁出（2026-11）：正文见 `sandbox-history.md`（同名小节）。


## 演进：**分派层统一**——单点分派 + 探针 Record 穷尽 + 只读回落走链序（2026-09-20 第二批）

> 这一节已迁出（2026-11）：正文见 `sandbox-history.md`（同名小节）。


## 演进：**util-linux `unshare` 后端**——链的第二档，给受限容器补「可写工作区」（2026-09-20 第二批落地）

> 这一节已迁出（2026-11）：正文见 `sandbox-history.md`（同名小节）。


## 演进：**四个直 spawn 缺口收口**——grep/glob 接围栏（还翻出一个更深的洞），三处豁免记档（2026-09-20 第三批）

> 这一节已迁出（2026-11）：正文见 `sandbox-history.md`（同名小节）。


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

> 这一节已迁出（2026-11）：正文见 `sandbox-history.md`（同名小节）。


## 演进：flaky 归因翻出的 **seatbelt 探针分叉** + 交付断点闸（2026-09-20 第五批）

> 这一节已迁出（2026-11）：正文见 `sandbox-history.md`（同名小节）。

## 演进：**子进程环境脱敏**（S-07，2026-09-22）

> 这一节已迁出（2026-11）：正文见 `sandbox-history.md`（同名小节）。

## 演进：写黑名单的**符号链接陷阱**（2026-10-14，真跑探针抓到）

> 这一节已迁出（2026-11）：正文见 `sandbox-history.md`（同名小节）。

## 演进：沙箱拒绝的**归因 + 自愈指路**（2026-10-14，`G2-48`）

> 这一节已迁出（2026-11）：正文见 `sandbox-history.md`（同名小节）。

## 演进：沙箱核心四条（`G6-02`/`03`/`04`/`05`，2026-10-14 第 117 批）

> 这一节已迁出（2026-11）：正文见 `sandbox-history.md`（同名小节）。

## 演进：沙箱/runner 失败分类与多后端四条（`G6-06`/`07`/`39`/`41`，2026-10-14 第 121 批）

> 这一节已迁出（2026-11）：正文见 `sandbox-history.md`（同名小节）。

## 演进：沙箱失败规则的表达力（`P1-68`，2026-10-21，只读裁定）

> 这一节已迁出（2026-11）：正文见 `sandbox-history.md`（同名小节）。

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

## 演进：win32 缺口的**运行时可见性**（`P1-h`，2026-11-19）

**背景**：`SANDBOX_CHAINS` 的 win32 是空链（`sandbox.ts`）——Windows 上 `sandboxAvailability()`
返回 `backend:'none'`，执行只有 policy 层的字符串匹配，**没有 OS 级强制隔离**。此前这个缺口只写在
本文档里；用户/模型在运行时看到的只是一句「profile 非自动放行」，**读不出「这条命令没有操作系统层隔离」**。
若存把 Windows 沙箱做成「固定版本外部 CLI + SHA256 校验 + 缺失即失败」的显式依赖——**学判据不学依赖**
（把第三方 CLI 当沙箱底座违反「参考不是依赖」；且其受限令牌方案在未提权下不可复现，见上文实测更正）。

**做法：让缺口在**四个运行面**上说得出口**——
1. `sandboxAvailability()` 的 win32 说明含**「无 OS 隔离」**原话（`selectSandboxBackend('win32', …)`）：
   `Windows 无 OS 隔离（无 OS 沙箱后端；当前平台仅靠 policy 字符串匹配…）`。
2. **ask 文案**（`bareRunCaveat`，`policy.ts`）：请求了沙箱而 `backend==='none'` 时，问题里原样带
   「**无 OS 隔离**（仅 policy 层约束）」+ 平台 detail + 「批准后将以**无约束**方式执行」。注入点可传
   `availability`（判据直接喂 win32 形状，不必真在 Windows 上跑）。
3. **bash 结果说明**：`[未在 OS 沙箱内执行——<detail>]`（成功/否定退出码/失败三支共用）。
4. **`daluo doctor`** 的 sandbox 项：`none ⇒ warn`，detail 直接引用上面那句。
5. **fail-closed 门**（既有，`DALUO_REQUIRE_SANDBOX=1`，`sandboxRefusal`）：无沙箱时 bash / terminal
   **拒绝执行**并给出口（已拒绝执行 + 哪道门 + 可改只读命令/修环境）；缺省关（否则 Windows 与无后端
   环境全断）。

**边界（如实记）**：本笔只做**可见性与判据**，**不实现 Windows 后端**——那是平台约束（受限令牌需
提权、AppContainer 跑不了用户工具链，见 §「排低」），不是欠账；win32 的真机行为本机无法执行，
判据用**注入 availability 形状**钉住（静态证据，不冒充真跑）。

**测试**：`sandbox-availability.test.ts`（win32 → none 且 detail 含「无 OS 隔离」）；
`policy.test.ts`（`bareRunCaveat` 喂 win32 availability ⇒ ask 文案含「无 OS 隔离/Windows/无约束」；
没请求沙箱 ⇒ 不打扰）；`sandbox-cloud.test.ts` 的 `DALUO_REQUIRE_SANDBOX` 六例（bash/terminal 拒绝、
缺省不拦、裸跑说明三支可见）；`doctor.test.ts`（sandbox none ⇒ warn）。

## 演进：`readOnlyRoots` 接进沙箱输入（issue #56，2026-11-19）

**问题**：`readOnlyRoots`（技能目录）参与了 policy 的**可及根判定**，却从没进过**沙箱输入**——
`tools/bash.ts` 会读 `input.sandbox.readOnlyRoots`，但全仓没有生产代码写这个字段。而 bwrap 是白名单式
（只绑 workspace），技能目录在命名空间里**根本不存在** ⇒ 策略说「可读」、grep/glob 报「没有这个文件」。
这是「策略允许、执行读不到」的第二种形态（第一种是 readOnlyRoots 之前的 read_file/read_roots 不对称）。

**做法**：
- 新增 `agent/sandbox-input.ts` 的 `沙箱规格(workspace, readOnlyRoots, { readOnly })` 作**单一构造点**：
  `readOnly` 只在显式 true 时出现；`readOnlyRoots` **只在有根时**出现（不配置时形状与改动前逐字相同）。
- `policy.ts` 的 6 处内联 sandbox 字面量（`bashInput` / `readOnlySandboxInput` / plan 三处 /
  交互式 shell）全部改走它 ⇒ 以后加字段只改一份，不会再出现「策略认了、执行层拿不到」。
- 执行层消费方不变：bwrap `--ro-bind`、seatbelt 的 deny 行由 `tools/bash.ts` 传参（既有实现与测试）。

**边界（如实记）**：seatbelt 的只读档本来就「读不限、写全拒」，`readOnlyRoots` 只是多一条冗余 deny；
真正的缺口在 bwrap（白名单式）。本机 darwin 无法真跑 bwrap，判据用**纯函数参数**（`buildBwrapProfileArgs`）
+ **policy 输入形状**两层钉住，静态证据不冒充真跑。

**测试**：`policy.test.ts`（bash 放行 / 只读工具放行的 sandbox 都带 `readOnlyRoots`；不配置时形状逐字不变）；
`sandbox-c4.test.ts`（bwrap `--ro-bind`、seatbelt deny 顺序，既有）。

## 演进：env 脱敏的模式扩展（issue #63，2026-11-19）

**问题**：四类名字模式（`*KEY*/*SECRET*/*TOKEN*/*PASSWORD*`）漏掉常见凭据名：`GITHUB_PAT`/`GH_PAT`
（PAT 不匹配任何一类）、`NPM_CONFIG__AUTH`、`CREDENTIALS`，以及**名字完全干净、值里带凭据**的连接串
（`DATABASE_URL=postgres://user:pass@host/db`）。

**做法**（`agent/env-scrub.ts`）：
- 名字模式补三条：`pat`（边界 `(^|_)PAT(_|$)`——裸 `PAT` 子串会误伤 `PATH`）、`credential`、
  `auth`（只认 `_AUTH` / `AUTH_` 边界——`AUTHORIZED_KEYS_PATH` 这类合法配置不许被误摘）。
- 新增**值形状**模式 `SENSITIVE_VALUE_PATTERNS`：值匹配 `scheme://user:pass@` 的连接串也摘（按名字扫不到）。
- `DALUO_BASH_ENV_PASSTHROUGH` 的显式放行语义不变（放行优先于名字/值两条）。

**边界（如实记）**：仍只按「变量名 + 值 URL 形状」两把尺；`*_JSON` 里嵌的密钥、非 URL 形态的连接串
（`host=…;password=…`）不在本刀——与 bash 原有边界同源，不另立第二套。

**测试**：`env-scrub.test.ts`（PAT/CREDENTIAL/AUTH 正例；`PATH`/`AUTHORIZED_KEYS_PATH` 反例；
`user:pass@` URL 正例与无凭据 URL 反例；passthrough 放行）。

## 演进：工具缓存目录白名单 + 沙箱内 npm 离线旋钮（2026-11-27，真机对照实验）

**怎么发现的**：做了一次「同一批任务分别交给 daluo 与 claudecode」的对照实验（9 道题、同一份夹具、
同样的 prompt、同样的 `acceptEdits` 档）。**9 道题两边都答对了**，但编辑类任务的时间差一个数量级：

| 任务 | daluo | claudecode |
|---|---|---|
| T6 改一处 + 验证 | 214.6s → **152.3s**（修后） | 17.7s |
| T7 给两个函数加可选参数 | **300s 超时** → 184.1s（修后） | 8.8s |
| T8 批量改 30 行 | 83.8s → **32.7s**（修后） | 11.7s |

逐工具拆时间后，最大的一块是 `bash` **78.5s 后失败**：

```
npm error Log files were not written due to an error writing to the directory: /Users/zhangzhi/.npm/_logs
```

### 决策 1：缓存目录进白名单（`~/.npm` / `~/.cache` / `~/Library/Caches`）

`deny file-write* (subpath "/Users")` 把 **`~/.npm`** 一起封了 ⇒ **任何 npm / npx 系验证必定失败**，
而那正是真实项目里最主要的验证手段（`npm test` / `npx tsc`）。pip / go / cargo / yarn 同理。

**为什么放行它们不算放松立场**：它们都是**纯缓存**——可丢、不含密钥、**不在 PATH 上**。profile 的
立场本来就是「黑名单禁破坏面」，而缓存不是破坏面。**仍然不放**：`~/.config`（凭证/配置）、
`~/.local`（可执行入口）、`~/Library/Application Support`。

**顺序仍然是要害**：`allow` 必须排在 `deny file-write* (subpath "/Users")` **之后**（SBPL 后写覆盖）；
排前面等于白写。判据里有一条专门钉这个顺序（第一版漏了，变异不红）。

### 决策 2：沙箱内给 npm 加离线旋钮（`npm_config_offline` 等）

沙箱 `(deny network*)` 是设计（防抓任意代码）。但既然网真的不通，**就该让工具立刻知道**：
实测同一个 `npx --no-install tsc -v`，套沙箱后要 **70.4s** 才失败（npm 自己对 registry 退避重试）；
加 `npm_config_offline=true` 后 **0.3s** 就给出一句可读的 `ENOTCACHED`。

四个旋钮：`npm_config_offline` / `prefer_offline` / `audit=false` / `fund=false`。
**只在沙箱真的启用时加**（裸跑时网络是通的，设成离线性反而是错的）。

### 仍然没解决的（如实记，别当已经打平）

- **`verify_work` 的独立验证者会话是最大单项**：T6 里它占 **113.8s / 152s**（75%）、T7 占 117.3s。
  这是 `A2b-5` 的设计（独立验证 ≠ 自证），但「改一行」也要付一次完整验证者会话的账，
  体感上就是「比 claudecode 慢一个数量级」。**要不要按改动规模分级，是产品决策，不是工具问题**。
- ~~**禁网仍然拦 `npm install` / `pip install`**~~：2026-11-27 已翻默认放行（见下方演进节）；
  这一条描述的是当时——缓存与离线旋钮只让「已经装好依赖」的仓能验证，首次安装做不了。
- **模型回合效率**：T8 修完之后工具只占 8s，总时长 32.7s（claudecode 11.7s）—— 差额在模型自己的
  回合数上，不是工具的锅。

## 演进：默认放行出网（`DALUO_SANDBOX_NETWORK=0` 关闭，2026-11-27 用户拍板）

**为什么翻默认**：禁网让 `npm install` / `pip install` / `cargo fetch` **全部不可用**，连 MySQL 这类内网
服务也连不出去——而「先装依赖再验证」是真实项目的常态；缓存白名单（上一节）只解决「已经装好」的仓。
用户 2026-11-27 明确要求「执行命令时要能联网（连 MySQL、npm install 等）」，故**默认从禁网改为放行**。

**语义**（`packages/core/src/agent/tools/sandbox-network.ts` 的 `沙箱出网开`，纯函数）：
- 未设置 / `1` / `true` ⇒ **放行**（保留变量名，兼容已有 `=1` 用法；认不出的值也按默认放行——不静默把网关掉）；
- `0` / `false` / `off` ⇒ **禁网**（大小写、空白宽容）。

**三个后端**（`SandboxOptions.allowNetwork` 缺省 `true`，显式 `false` 才禁）：
- seatbelt：默认不写 `(deny network*)`；`allowNetwork:false` 才写；
- bwrap：默认不写 `--unshare-net`；`false` 才写；
- unshare：默认前缀去掉 `--net`；`false` 才加（**探针固定带 `--net`**——它验的是「沙箱起不起得来」，与放不放网无关）。

**配套**：只有禁网档才给 npm 加离线旋钮（`沙箱内npm环境`）；放行时不加——否则「放行」与「骗它离线」互相打架，
`npm install` 会直接失败，与放开的本意相反。

**风险如实记**（用户已知并接受）：
- 模型写的命令（可能来自**不可信仓库**的脚本）**能外发数据、能下任意代码**；
- **文件面的边界一点没松动**：写档仍有 `(deny file-write* (subpath "/Users"))` 等破坏面，只读档仍有
  `deny file-write*`（纯函数判据与真机 profile 都钉着）。

**真机读数**（2026-11-27，本机 macOS seatbelt，用 `sandboxLaunch` 起沙箱，非外层 shell）：
- 默认档：`curl -sS -m 5 -o /dev/null -w '%{http_code}' https://registry.npmjs.org/` ⇒ `200`；
  `nc -z 111.124.197.91 15006` ⇒ 成功（`NC:0`）；
- `DALUO_SANDBOX_NETWORK=0`：同一条 curl ⇒ `000`（`Could not resolve host`），nc ⇒ 连不上（`NC:1`）；
- profile：默认不含 `(deny network*)`，`=0` 时含；两档的 `deny file-write*` 断言都还在。

**边界**：`DALUO_REQUIRE_SANDBOX=1` 的 fail-closed 门**不因此放宽**；本次只动网络默认真值，不动文件边界。
