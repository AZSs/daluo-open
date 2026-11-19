/**
 * **测试盲区**登记表（`G10-19` 平台与网络 / `G10-20` 冒烟 key-gated）。
 *
 * **要解决什么**：一套测试里有两种「**跑不到的用例**」——条件跳过（`skipIf(...)`）与运行时跳过
 * （`ctx.skip()`）。它们各自都有正当理由（本机不是 Windows、没配 key、容器不给 userns……），
 * 但**没有一处记账**——于是「这仓到底有哪些面从来没被真跑过」只能靠人肉回忆。上游把这类
 * 腐烂路径记成「测试盲区」，本仓的答案是**把账做实**：每个盲区写清「挡住什么 / 为什么此刻挡 /
 * 等到什么才该回来补（触发条件）」，并且**机械保证它不腐烂**（`scripts/check-blind-spots.ts`）。
 *
 * **与 `optin-registry.ts` 的分工**：那边登记**默认关闭的功能面**（没人开就没人跑）；本表登记
 * **跑不到的测试面**（平台 / 凭证 / 外部工具 / 环境能力）。同一条纪律：**不许靠印象**
 * （`G10-25`），要靠可查、可对账的字段。
 *
 * **双向穷尽**：测试里出现的每一种**条件形态**都必须有本表的一条认领；本表认领的每一种形态
 * 也必须在测试里真的出现（否则是「盲区已消失、账没销」）——`scripts/check-blind-spots.ts` 判这条。
 *
 * **如实边界**：本仓**已发布 0.2.x**（`release/` 有 tarball、README 给安装命令；`G10-16` 那句
 * 「尚未发布」已过期），但**没有公开用户群/CI 遥测** ⇒ 这里仍以「只有一次真跑的证据」或
 * 「一次都没跑过」为主，所以 `触发条件` 不是装饰——它就是「什么时候该回来把这一格补上」。
 */

/** 盲区的**类**（闭集；不许留空 —— 留空就是没表态）。 */
export type 盲区类 =
  /** 需要真凭证（`DALUO_LLM_API_KEY`）才跑得起来。 */
  | '凭证'
  /** 需要特定操作系统 / 内核后端（`seatbelt` / `bwrap` / `unshare` / win32）。 */
  | '平台'
  /** 需要外部命令（`git` 等）。 */
  | '外部工具'
  /** 需要特定的运行时能力（符号链接权限、PTY 原生模块……）。 */
  | '环境'

export interface 盲区记载 {
  /** 这个盲区是什么面（人读标题）。 */
  面: string
  /** 闭集分类。 */
  类: 盲区类
  /** **挡住了什么能力**——被跳过的那批用例在证明什么。 */
  挡住的: string
  /** **为什么此刻挡**——本机 / CI 缺的是哪一样。 */
  为什么此刻挡: string
  /** **触发条件**：等到什么才该回来把这一格补上（不许为空）。 */
  触发条件: string
  /** 契约落点（仓根相对路径；判据会校验它存在）。 */
  落点: string
  /** 本表**认领**的条件形态（与测试里的写法一致，比较时归一化空白）。 */
  条件形态: readonly string[]
}

/**
 * 登记条目。**顺序 = 从「最常见」到「最罕见」**，便于对读。
 *
 * 每条 `条件形态` 都要与测试里的实际写法对得上（`scripts/check-blind-spots.ts` 的 P1/P2 双向穷尽）。
 */
export const 盲区们: readonly 盲区记载[] = [
  {
    面: '沙箱拒绝的**真跑归因**（`G2-48`）',
    类: '平台',
    挡住的: '在**真沙箱**里写工作区外的路径 ⇒ 归因行（谁挡的 / 白名单 / 怎么走出去）真的出现',
    为什么此刻挡: '两条任一成立就跳过：win32（没有 seatbelt/bwrap 后端）；`sandboxAvailability().backend === \'none\'`（容器不给 userns / 系统策略拒绝）—— 没有后端就没有「沙箱拒绝」这件事可测',
    触发条件: '跑在**有可用后端**的 CI（macOS runner 的 seatbelt / 给了 userns 的 Linux 容器）—— 本机与主流 CI 都在跑；跳过的只是无后端与 win32 这两档',
    落点: 'packages/core/test/agent/sandbox-denial-attribution.test.ts',
    条件形态: ["process.platform === 'win32' || !有沙箱()"],
  },

  {
    面: '「删不掉」的强判据：**只读父目录**下的删除（`G2-43` 的 rc 接线那条）',
    类: '平台',
    挡住的: '终端 rc 目录收尾在**删不掉**时要出声（`spec/session-gc.md` 演进节）：判据用只读父目录造出真实的 EACCES',
    为什么此刻挡: '两条都不成立才跑得动：win32 上有 `chmod` 语义差异（权限位基本不起作用），root 用户**无视权限位**（`0o500` 也照删）—— 所以这两档跳过',
    触发条件: '跑非 root 的 Linux/macOS CI（现在本机与 CI 都是非 root ⇒ 正常情况下**在跑**；跳过的只是 Windows 与 root 这两档）',
    落点: 'packages/core/test/workspace/delete.test.ts',
    条件形态: ["process.platform === 'win32' || process.getuid?.() === 0"],
  },

  {
    面: '真 LLM 凭证门（`*.smoke.test.ts` 一族）',
    类: '凭证',
    挡住的: '需要真模型才能证明的端到端行为：工具往返 / workflow / team / subagent / 前缀缓存 / 上下文分层 / 记忆跨会话 / 溢出探针',
    为什么此刻挡: 'CI 与多数本地环境不配 `DALUO_LLM_API_KEY`；有 key 才真跑。且这一族**被承认不稳定**（team 冒烟曾 3 挂 2）——所以它只能是「真跑过一次」的证据，**不是每次提交的闸**',
    触发条件: '配上受控 key 的夜间 / 专用 runner 之后（并把它与「每次提交必过的闸」分开跑）',
    落点: 'spec/test-blind-spots.md',
    条件形态: ['!hasKey'],
  },
  {
    面: '沙箱内核后端（`seatbelt` / `bwrap` / `unshare`）',
    类: '平台',
    挡住的: '**内核级约束的真跑**：沙箱内可执行、workspace 外不可写、网络不可用 —— 单个平台只跑得到它那一套后端',
    为什么此刻挡: '`SandboxKind` 有四种（含 `none`），但任何一台机器只有一套；本机是 darwin，`bwrap` 只能靠 CI ubuntu / 容器，而容器里 userns 常被禁（探针不过 ⇒ skip 而非红）',
    触发条件: 'CI 上有允许 userns 的 linux runner 之后（届时把 `unshare` 也纳入真跑，**并核 Linux 侧 `--bind` 是否也有同形符号链接陷阱** —— macOS 侧那两条已经栽过，见 `postmortem/0002-seatbelt-subpath-symlink.md`）',
    落点: 'spec/test-blind-spots.md',
    条件形态: ['!isDarwin()', "process.platform !== 'darwin'", "process.platform !== 'linux'", '!hasActiveSandbox()'],
  },
  {
    面: 'Windows 平台（win32）',
    类: '平台',
    挡住的: 'win32 侧的路径与 shell 语义：bash 内联 / 引号 / 跨盘符判外 / MSYS 路径翻译；以及 POSIX 侧（FIFO 等）在 Windows 上不可跑的用例',
    为什么此刻挡: '2026-11-01 起本机是 Windows、全量真跑过一轮（夜间这把「两侧互不可见」的账翻出来一半）；但 Windows 上缺 POSIX 能力时仍会 skip：无 Git Bash/MSYS（bash 只剩 WSL，认不得 `C:\\…` 路径）、无 `sh`/`make`、无 OS 沙箱后端（win32 空链）、无建软链的特权。这些门在 darwin / linux 上恒不触发，所以**POSIX 侧照跑**',
    触发条件: '在 Windows 上装齐 Git Bash + make + 管理员软链权限，或 CI 上加一个 windows runner 之后（逐条把 skipIf 摘掉、改回真跑）',
    落点: 'spec/test-blind-spots.md',
    条件形态: [
      "process.platform === 'win32'",
      "process.platform !== 'win32'",
      // 2026-11-01：Windows 本机做全量时新增的条件跳过门（都是「这台机器缺哪种能力」）。
      '!有sh',
      '!(有sh&&有壳)',
      '!有OS沙箱后端',
      '!有可用POSIX壳()',
      '!有壳',
      '!有能跑node的bash()',
      '!能跑真verify命令()',
      '跳过真verify',
      '!有POSIX权限位',
      '!有软链权限()',
    ],
  },
  {
    面: 'POSIX 终端会话 / 真 PTY',
    类: '平台',
    挡住的: '真进程 + 管道直连 shell 的终端会话；真 PTY 的终端工具（`loadPty()` 可加载才跑）；TUI 交互真闭环（真 pty 敲键 → 末帧断言，`pty` 拿得到才跑）',
    为什么此刻挡: '`POSIX` 常量在 win32 上不成立；PTY 依赖原生模块，装不上（或平台不支持）时整组跳过；Windows 的 ConPTY 还要求附着控制台——无 TTY 的后台作业里 spawn 会让 console-list 助手 `AttachConsole failed` 崩掉并拖死 worker（2026-11-01 实测），故按 `有控制台` 再挡一道',
    触发条件: 'CI 上加 windows runner、并把 PTY 原生依赖纳入安装矩阵之后；无控制台场景（后台作业）可用 `winpty`/伪终端转发解决后再摘这一门',
    落点: 'spec/test-blind-spots.md',
    条件形态: ['!POSIX', 'pty === null', '!PTY可用'],
  },
  {
    面: '外部工具 `git`',
    类: '外部工具',
    挡住的: 'git 端点（server）与 git 事实（真仓库：`gitStatus` 接缝 + 系统提示词）',
    为什么此刻挡: '环境里没有可执行的 `git` 时整组跳过（`hasGit()` 门）',
    触发条件: '把 `git` 列为 CI 镜像与本地开发的必备项之后（本机与常见 runner 通常已带）',
    落点: 'spec/test-blind-spots.md',
    条件形态: ['!hasGit()'],
  },
  {
    面: '运行时环境能力（符号链接 / 权限）',
    类: '环境',
    挡住的: '依赖真符号链接的用例（符号链接逃逸门、workspace 真链）—— 它们要证明「穿不出去」',
    为什么此刻挡: 'Windows 无管理员权限时 `symlink`/`junction` 抛 `EPERM`，以 root 跑时权限又不生效 —— 造不出期望的形态就 `ctx.skip()`（折算成通过或失败都是假信号）',
    触发条件: 'CI 上加一个非 root 用户、且允许创建符号链接的 job 之后',
    落点: 'spec/test-blind-spots.md',
    条件形态: ['ctx.skip()', '!有软链权限'],
  },
]

/** 归一化：**去掉全部空白** —— 形态比较的唯一口径（写成 `a !== b` 还是 `a!==b` 都算同一条）。 */
export function 归一形态(文本: string): string {
  return 文本.replace(/\s+/g, '')
}

/** 本表**认领**的全部形态（归一化、去重、保持首次出现顺序）。 */
export function 认领形态(表: readonly 盲区记载[] = 盲区们): string[] {
  const 出: string[] = []
  const 见 = new Set<string>()
  for (const e of 表) {
    for (const f of e.条件形态) {
      const n = 归一形态(f)
      if (见.has(n)) continue
      见.add(n)
      出.push(n)
    }
  }
  return 出
}

/** 本表认领的**类**（闭集，供判据核对）。 */
export const 盲区类闭集: readonly 盲区类[] = ['凭证', '平台', '外部工具', '环境']
