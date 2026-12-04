/**
 * 配置旋钮注册表（`G10-07` 收窄后的「配置合法性门」，`spec/config-guard.md`）。
 *
 * **为什么是注册表**：环境变量是本仓**最容易被偷偷加上**的一类配置面——写一行 `env.DALUO_X` 就能生效，
 * 没有编译期阻力、没有评审阻力，事后谁也说不清「到底有哪些旋钮、各自缺省是什么、受哪份契约管」。
 * 同族的 `WRITE_SITES`（`spec/side-channel-fail-safe.md`）、`JSONL_LOGS`（`spec/jsonl-io-discipline.md`）、
 * `in-process-state`（`spec/in-process-state.md`）都用同一招：**登记 + 双向穷尽守卫**。
 *
 * **本表登记的是「用户可设的环境变量旋钮」**，不是所有 `DALUO_` 开头的标识符——
 * 前缀拼名（`DALUO_LLM_`）、导出常量（`DALUO_FORMAT_VERSION`）列在 `非旋钮` 里，
 * **逐条给理由**（那份表同样受守卫：条目不再出现即视为该删；P6 删旧页时 `DALUO_BRAND_MARK_*`
 * 的占位族随模板一起消失，本表同步销账）。
 */

export interface 旋钮记载 {
  /** 环境变量名（`DALUO_*`）。 */
  名: string
  /** 它管什么（一句话）。 */
  用途: string
  /** 没设时的行为。 */
  缺省: string
  /** 契约落点（仓根相对路径；闸会校验它存在）。 */
  落点: string
  /**
   * 这个旋钮开的是不是一个**默认关闭的子系统**（`G10-31`）。
   *
   * 结构化字段，**不靠 `缺省` 那行文案去猜**（那会把「不设 / 空 / 关」三种写法都变成字符串匹配 ——
   * 正是 `G10-25` 那条元教训要避免的）。标了它的旋钮，必须在 `scripts/optin-registry.ts` 里
   * **逐条登记证据档位与消费方**（那边判据双向穷尽）。
   */
  默认关的子系统?: true
}

/** 非旋钮：名字像旋钮但不是用户可设的配置（前缀 / 常量 / 模板占位）。 */
export interface 非旋钮记载 {
  /** 精确名；`前缀: true` 时按前缀匹配。 */
  模式: string
  /** 按前缀匹配（只有真正的前缀族才开；默认精确——否则 `DALUO_LLM_` 这种会把整族旋钮都吞掉）。 */
  前缀?: boolean
  /** 为什么它不是旋钮。 */
  理由: string
}

export const 非旋钮: readonly 非旋钮记载[] = [
  { 模式: 'DALUO_LLM_', 理由: '拼名用的裸前缀（`DALUO_LLM_<KEY>`），本身不是可设的变量——**精确匹配**，别按前缀，否则会吞掉整族 LLM 旋钮' },
  { 模式: 'DALUO_VERIFY_MAX_', 理由: '同上（`DALUO_VERIFY_MAX_TURNS` / `_MINUTES` 各自单独登记）' },
  { 模式: 'DALUO_SKILL_DIR', 理由: '技能正文里的**模板占位**（加载时替换成技能目录绝对路径，`spec/builtin-skills.md` §1），不是环境变量——没人从 env 读它' },
  { 模式: 'DALUO_FORMAT_VERSION', 理由: '导出常量：JSONL 格式版本号（`session/storage/jsonl.ts`），不是配置' },
  { 模式: 'DALUO_THEME', 理由: '**故意没有这个旋钮**（spec/tui.md 刀19 的取舍）：主题偏好走设置项 `ui.theme`（一个偏好一个落点，与网页端同一份）——源码里只出现在 `tui/theme.ts` 那段「为什么不加它」的注释里，没人读它' },
]

/** 58 个真旋钮（按名字排序，便于对读）。 */
export const 旋钮们: readonly 旋钮记载[] = [
  { 名: 'DALUO_AGENT_PROFILE_USER', 用途: 'agent 档要不要读用户级目录（`<configDir>/agents`）；写 0 = 本项目独占（只读项目级）', 缺省: '读（不设 = 读；坏值 fail loud）', 落点: 'spec/agent-profiles.md' },
  { 名: 'DALUO_AUTO_RECALL', 用途: '自动召回开关（`[context:memory]` 正文 top-N + `[context:memory-index]` 常驻索引一起管）；写 0 关', 缺省: '开（不设 = 开；坏值 fail loud）', 落点: 'spec/a4-memory.md' },
  { 名: 'DALUO_BASH_ENV_PASSTHROUGH', 用途: 'bash 工具放行哪些父进程环境变量进子进程', 缺省: '只放行白名单那几项', 落点: 'spec/authorization.md' },
  { 名: 'DALUO_COMPUTER_USE', 用途: '计算机使用（cua）驱动开关', 缺省: '关', 落点: 'spec/mcp-client.md', 默认关的子系统: true },
  { 名: 'DALUO_COMPUTER_USE_ALLOWED_APPS', 用途: 'computer use 允许操作的应用（逗号分隔：名称 / bundle id / 绝对路径 / pid）', 缺省: '空（不授权任何应用）', 落点: 'spec/mcp-client.md' },
  { 名: 'DALUO_CONTEXT_PRESSURE', 用途: '上下文压力档位提示（用量跨压缩阈值 60/80/90% 时各注入一块；块文本只带档位与窗口）；写 0 关', 缺省: '开（不设 = 开；0/false/off/no 关；坏值 fail loud）', 落点: 'spec/system-prompt.md' },
  { 名: 'DALUO_GOAL', 用途: '目标模式（goal）缺省档', 缺省: 'off（`spec/a2-plan-goal.md` 的改判）', 落点: 'spec/goal.md', 默认关的子系统: true },
  { 名: 'DALUO_DANGER', 用途: '危险模式：不挂 Guardian 审查 + 权限档固定 danger-full（policy 硬墙仍在）', 缺省: '关', 落点: 'spec/permission-response.md', 默认关的子系统: true },
  { 名: 'DALUO_ESCALATION_TTL_MS', 用途: '会话内权限提升的 TTL（毫秒；到期自动回落到初始档。缺省不设 = 整会话有效）', 缺省: '不设（行为与改动前逐字相同）', 落点: 'spec/authorization.md' },
  { 名: 'DALUO_CC_COLUMNS', 用途: '桌面 Dock 里 CC 面板的视口列数（窄栏布局；TUI 用自己的终端尺寸）', 缺省: '桌面端 44；其他入口 120', 落点: 'spec/mods-cc.md' },
  { 名: 'DALUO_CC_ROWS', 用途: '桌面 Dock 里 CC 面板的视口行数', 缺省: '桌面端 34；其他入口 30', 落点: 'spec/mods-cc.md' },
  { 名: 'DALUO_RUN_MODS', 用途: '无头 `daluo run` 也装配 mods/CC 桥（插件工作流无头跑用）；写 1 开', 缺省: '关（不设 = 不装 mods）', 落点: 'spec/mods-cc.md', 默认关的子系统: true },
  { 名: 'DALUO_MODS_HOST', 用途: '隔离宿主的 host 脚本绝对路径（桌面构建自动注入；一般不用手配）', 缺省: '源码路径（CLI/测试）', 落点: 'spec/mods-isolation.md' },
  { 名: 'DALUO_MODS_ISOLATE', 用途: 'mods 执行搬到常驻子进程（桌面/server 过渡开关）；写 1 开', 缺省: '关（不设 = 进程内）', 落点: 'spec/mods-isolation.md', 默认关的子系统: true },
  { 名: 'DALUO_REMOTE', 用途: '桌面端远程入口：`user@host:端口:launchToken` ⇒ 首个窗口连远端（本地只是客户端；`ssh -L` 隧道 + `/auth` 换 cookie）', 缺省: '不设（本地 host，行为与改动前逐字相同）', 落点: 'spec/web-desktop-shell.md' },
  { 名: 'DALUO_INVARIANTS', 用途: '每轮请求前后跑「可重建」不变式断言', 缺省: '关（一次检查 = 一次全量 IO）', 落点: 'spec/llm-transport.md', 默认关的子系统: true },
  { 名: 'DALUO_LLM_API_KEY', 用途: 'provider 凭证', 缺省: '无（缺则进引导）', 落点: 'spec/onboarding.md' },
  { 名: 'DALUO_LLM_BASE_URL', 用途: 'provider 端点（OpenAI 兼容）', 缺省: '无（缺则进引导）', 落点: 'spec/onboarding.md' },
  { 名: 'DALUO_LLM_CHARS_PER_TOKEN', 用途: 'token 估算的字符/token 比（全局兜底）', 缺省: '4', 落点: 'spec/token-meter.md' },
  { 名: 'DALUO_LLM_CHARS_PER_TOKEN_MODELS', 用途: '按模型的字符/token 比覆盖表', 缺省: '空（用全局或提供方级）', 落点: 'spec/token-meter.md' },
  { 名: 'DALUO_LLM_CACHE_BREAKPOINTS', 用途: '显式缓存断点（给最后一条有正文的消息挂 `cache_control`）', 缺省: '关（只对 Anthropic 系有收益）', 落点: 'spec/llm-transport.md', 默认关的子系统: true },
  { 名: 'DALUO_LLM_CONTEXT_WINDOW_TOKENS', 用途: '客户声明的上下文窗口（驱动压缩预算）', 缺省: '保守兜底 128k', 落点: 'spec/compaction.md' },
  { 名: 'DALUO_LLM_FALLBACK_MODELS', 用途: '容量类错误（529/429）时的逐模型重发链', 缺省: '空（不 fallback）', 落点: 'spec/llm-errors.md', 默认关的子系统: true },
  { 名: 'DALUO_LLM_EXTRA_HEADERS', 用途: '发给 LLM 的厂商自定义请求头（静态那部分，JSON 对象）', 缺省: '空（只发 Content-Type 与 Authorization）', 落点: 'spec/llm-transport.md', 默认关的子系统: true },
  { 名: 'DALUO_LLM_MAX_RETRIES', 用途: 'LLM 请求重试次数', 缺省: '内置缺省', 落点: 'spec/llm-errors.md' },
  { 名: 'DALUO_LLM_MAX_TOKENS', 用途: '请求体 `max_tokens`', 缺省: '不设（只写设过的键）', 落点: 'spec/llm-transport.md' },
  { 名: 'DALUO_LLM_PROTOCOL', 用途: '线协议：`openai`（缺省，/chat/completions）/ `anthropic`（/messages + x-api-key）', 缺省: 'openai（不设键 ⇒ 请求逐字节不变）', 落点: 'spec/llm-protocols.md' },
  { 名: 'DALUO_LLM_RESPONSE_FORMAT', 用途: '请求体 `response_format`（off / structured / always）', 缺省: 'off（不发这个键）', 落点: 'spec/llm-transport.md', 默认关的子系统: true },
  { 名: 'DALUO_LLM_MODEL', 用途: '缺省模型', 缺省: '无（缺则进引导）', 落点: 'spec/session-model.md' },
  { 名: 'DALUO_LLM_STREAM_USAGE', 用途: '流式请求要不要 `stream_options.include_usage`', 缺省: '开（`G7-04`）', 落点: 'spec/streaming.md' },
  { 名: 'DALUO_LLM_TEMPERATURE', 用途: '请求体 `temperature`', 缺省: '不设', 落点: 'spec/llm-transport.md' },
  { 名: 'DALUO_LLM_TIMEOUT_MS', 用途: '单次 LLM / 流式首字节超时', 缺省: '120s', 落点: 'spec/llm-errors.md' },
  { 名: 'DALUO_LLM_VISION', 用途: '当前模型是否吃图', 缺省: '否', 落点: 'spec/attachments.md' },
  { 名: 'DALUO_LLM_VISION_MODELS', 用途: '声明哪些模型吃图', 缺省: '空', 落点: 'spec/attachments.md' },
  { 名: 'DALUO_LSP_SERVERS', 用途: 'LSP server 声明', 缺省: '空', 落点: 'spec/c3-lsp.md' },
  { 名: 'DALUO_LSP_DETECT', 用途: 'LSP server 自动探测（0 = 只认显式配置）', 缺省: '开', 落点: 'spec/c3-lsp.md' },
  { 名: 'DALUO_MAX_CONCURRENT_SUBAGENTS', 用途: '子代理并发上限', 缺省: '`G5-04` 的内置缺省', 落点: 'spec/a3-subagent.md' },
  { 名: 'DALUO_WORKFLOW_MAX_CONCURRENCY', 用途: 'workflow 编排并发上限（只限同时在跑的 node 子 run，不含 node 内工具并发/后台子代理槽）', 缺省: '8（S5 旋钮；非法值 fail loud）', 落点: 'spec/workflow.md' },
  { 名: 'DALUO_MEMORY', 用途: '记忆面总闸（写 0 = 不建 memory 库、不挂 remember/recall/forget，自动抽取随之消失）', 缺省: '开（不设 = 开；坏值 fail loud）', 落点: 'spec/a4-memory.md' },
  { 名: 'DALUO_MCP_SERVERS', 用途: 'MCP server 声明', 缺省: '空', 落点: 'spec/mcp-client.md' },
  { 名: 'DALUO_MCP_TRUST_ANNOTATIONS', 用途: '是否采信**所有** MCP server 自报的 `annotations.readOnlyHint`（开了 = 信任所有配进来的 server；只放宽到只读，external 门照旧）；写 1 开', 缺省: '关（不设 = 不采信；坏值 fail loud）', 落点: 'spec/mcp-client.md' },

  { 名: 'DALUO_DOC_INDEX', 用途: '文档检索派生索引开关（`docs_search`；`off` 时回落扫描）', 缺省: '开（`off` 关）', 落点: 'spec/doc-retrieval.md' },
  { 名: 'DALUO_DOCS_LOCAL', 用途: '项目规范的本机个人层（`*.local.md`）开关', 缺省: '开（`off` 关）', 落点: 'spec/project-docs.md' },
  { 名: 'DALUO_DOCS_MAX_CHARS', 用途: '项目规范合计字符预算（超限按加载顺序整份省略，Managed 豁免）', 缺省: '120000', 落点: 'spec/project-docs.md' },
  { 名: 'DALUO_DOCS_PROJECT', 用途: '项目规范的 Project 层开关', 缺省: '开（`off` 关）', 落点: 'spec/project-docs.md' },
  { 名: 'DALUO_DOCS_USER', 用途: '项目规范的 User 层开关', 缺省: '开（`off` 关）', 落点: 'spec/project-docs.md' },
  { 名: 'DALUO_MANAGED_DIR', 用途: 'Managed 规范目录覆盖（只服务测试与受管打包，不改变「恒加载、免排除」语义）', 缺省: '按平台约定', 落点: 'spec/project-docs.md' },
  { 名: 'DALUO_PLAN_MODE', 用途: '计划模式缺省档（off/auto/always）', 缺省: 'auto（改动型 + 大工作区才进）', 落点: 'spec/plan-mode.md' },
  { 名: 'DALUO_PLUGIN_LOAD_TIMEOUT_MS', 用途: '插件单条目加载超时 ms（0 = 关闭）', 缺省: '10000（上限 300000）', 落点: 'spec/plugin-system.md' },
  { 名: 'DALUO_PLUGINS', 用途: '插件路径清单', 缺省: '空', 落点: 'spec/plugin-system.md', 默认关的子系统: true },
  { 名: 'DALUO_PLUGINS_FILE', 用途: '插件清单文件路径', 缺省: '空', 落点: 'spec/plugin-system.md', 默认关的子系统: true },
  { 名: 'DALUO_PLUGIN_MCP', 用途: '插件包 `.mcp.json` / manifest `mcpServers` 接进 MCP 装配（默认开；写 0 关）', 缺省: '开（不设 = 读插件 MCP；0/false/off 关）', 落点: 'spec/plugins-agents-mcp.md' },
  { 名: 'DALUO_PLUGIN_SKILLS', 用途: '把 `<configHome>/plugins/<pkg>/skills/**/SKILL.md` 注册进技能面（来源=插件包）；写 1 开', 缺省: '关（不设 = 不扫插件 skills，技能列表与改动前逐字一致）', 落点: 'spec/mods-cc.md', 默认关的子系统: true },
  { 名: 'DALUO_PORT', 用途: '`daluo serve` 监听端口', 缺省: '0（随机）', 落点: 'spec/b3-server.md' },
  { 名: 'DALUO_PROFILE', 用途: '权限档（read-only/workspace/danger-full）', 缺省: 'danger-full', 落点: 'spec/policy.md' },
  { 名: 'DALUO_PROJECT_DOCS', 用途: '项目规范（AGENTS.md/CLAUDE.md）读取开关', 缺省: '开（`off` 关）', 落点: 'spec/system-prompt.md' },
  { 名: 'DALUO_REQUIRE_SANDBOX', 用途: '无沙箱时是否硬拒（而不是降级）', 缺省: '否', 落点: 'spec/sandbox.md' },
  { 名: 'DALUO_SANDBOX_NETWORK', 用途: '沙箱出网（缺省放行；`0`/`false`/`off` 关闭）', 缺省: '放行（`=0` 关）', 落点: 'spec/sandbox.md' },
  { 名: 'DALUO_SEARCH_INDEX', 用途: '派生检索索引开关', 缺省: '开（`off` 关）', 落点: 'spec/derived-index.md' },
  { 名: 'DALUO_SERVE_HOST', 用途: '服务绑定主机', 缺省: 'loopback', 落点: 'spec/b3-server.md' },
  { 名: 'DALUO_SERVE_PUBLIC_ORIGIN', 用途: '对外声明的 origin（反代场景）', 缺省: '按请求推', 落点: 'spec/b3-server.md' },
  { 名: 'DALUO_SERVE_TOKEN', 用途: '服务启动令牌（Bearer / 首登）', 缺省: '随机生成', 落点: 'spec/b3-server.md' },
  { 名: 'DALUO_SERVE_TRUST_HOST_SUFFIX', 用途: '信任哪些 Host 后缀（跨主机访问）', 缺省: '空', 落点: 'spec/b3-server.md' },
  { 名: 'DALUO_SERVE_MAX_CONCURRENT_RUNS', 用途: '一个进程能同时跑几条 `POST /chat`（0 = 不限）；满了回 429 + Retry-After。本机缺省不限，对外模式缺省 4', 缺省: '本机 0（不限）/ 对外 4', 落点: 'spec/web-concurrency.md' },
  { 名: 'DALUO_SERVE_ALLOW_WORKSPACE_SWITCH', 用途: '对外模式下是否允许运行中切换工作区（`POST /workspace`、`/workspace/select`）；写 1 开。活动根是进程级的，默认拒', 缺省: '关（不设 = 对外模式下切根 403）', 落点: 'spec/web-transport-public-deploy.md' },
  { 名: 'DALUO_SERVE_TRUSTED_ORIGINS', 用途: '对外模式下允许跨源直连 API 的浏览器源（逗号分隔的精确源；只认 Bearer、不认 cookie）', 缺省: '空（没有 API 面）', 落点: 'spec/web-transport-api-plane.md' },
  { 名: 'DALUO_SESSION_COMPACT_BUFFER_TOKENS', 用途: '压缩触发点离窗口边留多少 token 余量（阈值 = 窗口 − 输出预留 − 本值）', 缺省: '13000（下限 0；小窗口模型调小它才不会阈值恒为 0）', 落点: 'spec/compaction.md' },
  { 名: 'DALUO_SESSION_KEEP_MESSAGES', 用途: '压缩后保留多少条消息', 缺省: '40', 落点: 'spec/compaction.md' },
  { 名: 'DALUO_SESSION_KEEP_TOKENS', 用途: '压缩后保留窗口的 token 上限（与条数取小）', 缺省: '20000', 落点: 'spec/compaction.md' },
  { 名: 'DALUO_SESSION_RESERVE_OUTPUT_TOKENS', 用途: '压缩阈值里给模型输出/摘要预留的 token（阈值 = 窗口 − 本值 − buffer）', 缺省: '20000（下限 1000）', 落点: 'spec/compaction.md' },
  { 名: 'DALUO_SESSION_LLM_SUMMARY', 用途: '自动压缩的摘要是走 LLM 还是规则截断（**缺省 `1` = LLM 语义摘要**；手动 `/compact` 不受它管，一律 LLM）', 缺省: '开（LLM 摘要；那次调用已进 `compaction/summary.usage` 的旁路账。`0` = 规则截断）', 落点: 'spec/compaction.md' },
  { 名: 'DALUO_SESSION_AUTO_TITLE', 用途: '会话跑完后自动生成标题（用户起的名字永不被覆盖）', 缺省: '关（多一次 LLM 调用）', 落点: 'spec/session-lifecycle.md', 默认关的子系统: true },
  { 名: 'DALUO_SESSION_MAX_COST', 用途: '本次 run 的成本上限（币种同定价表）', 缺省: '不设', 落点: 'spec/budget.md' },
  {
    名: 'DALUO_FSYNC',
    用途: '写文件后是否 `fsync`（`1`/`true`/`on` 开，其余关）。默认关：`fsync` 让每次写都付一次磁盘同步，'
      + '而写文件是高频操作（一次会话几十次）。打开它换来的是「掉电后文件不是半截、目录项也在」——发布产物这类才值得付。'
      + '**只管 `原子写文件`**（用户文件/product 的落盘）：会话日志有自己的 fsync 策略、孤儿账本的追加不受它影响（`U-31` 第二轮对抗审查指出原文案把「账本」也算进来，不成立）。',
    缺省: '不设（关，行为与加旋钮前一致）',
    落点: 'spec/file-write.md',
  },
  { 名: 'DALUO_SESSION_DURATION_BUDGET_MINUTES', 用途: '本次 run 的**时长预算**（分钟）：回合边界判据、不是硬超时——到点在下一个回合边界停，不中途打断工具；外部硬超时请留 20–30% 余量。旧名 DALUO_SESSION_MAX_MINUTES 仍有效（两者都设且不同 ⇒ 启动报错）', 缺省: '不设（不设 = 不限）', 落点: 'spec/budget-duration-observability.md' },
  { 名: 'DALUO_SESSION_MAX_MINUTES', 用途: '【旧名，仍有效】本次 run 的**墙钟**上限（分钟）；新名见 DALUO_SESSION_DURATION_BUDGET_MINUTES。工具密集的任务里「轮数」不 bind（一轮能调上百次工具），不设就只能靠外部 kill——被 kill 时产品来不及收尾、日志里也没有「预算耗尽」', 缺省: '不设（不设 = 不限，行为与加旋钮前一致）', 落点: 'spec/budget.md' },
  { 名: 'DALUO_SESSION_MAX_TURNS', 用途: '本次 run 的轮次上限', 缺省: '200', 落点: 'spec/budget.md' },
  { 名: 'DALUO_BUILTIN_SKILLS', 用途: '内置技能来源开关（随包发布的 SKILL.md 正文注册进技能面）；写 0 关', 缺省: '开（不设 = 开；坏值 fail loud）', 落点: 'spec/builtin-skills.md' },
  { 名: 'DALUO_SKILL_ROOTS', 用途: '技能根目录（路径分隔符分隔）', 缺省: 'cwd + `~/.daluo/skills`', 落点: 'spec/skill.md' },
  { 名: 'DALUO_SKILL_USER', 用途: '技能要不要读用户级发现根（`<configHome>/skills` 与 `<home>/.claude/skills`）；写 0 = 本项目独占', 缺省: '读（不设 = 读；坏值 fail loud）', 落点: 'spec/skill.md' },
  { 名: 'DALUO_SLOW_OP_MS', 用途: '同步热路径「慢操作探针」的阈值（ms；只在 `--debug` 下被读）', 缺省: '100', 落点: 'spec/perf-probe.md', 默认关的子系统: true },
  { 名: 'DALUO_WEB_SEARCH_URL', 用途: '联网搜索端点（POST JSON `{query}`）。**没配就不注册 `web_search` 工具**；非 http(s) 视为配错、装配当场抛', 缺省: '未配置（不注册该工具）', 落点: 'spec/web-fetch.md' },
  { 名: 'DALUO_WEB_SEARCH_KEY', 用途: '搜索端点的可选 Bearer（只在你自己的服务要鉴权时给；没给就不带 Authorization）', 缺省: '未配置（不带鉴权头）', 落点: 'spec/web-fetch.md' },
  { 名: 'DALUO_REPL_TIMEOUT_MS', 用途: 'REPL 单脚本墙钟（毫秒；等人批的时间不计；坏值/未设 ⇒ 缺省 30000）', 缺省: '30000', 落点: 'spec/repl-tool.md' },
  { 名: 'DALUO_POWERSHELL', 用途: '**Windows 命令面**（`T-03`）：指定 PowerShell 可执行文件（绝对路径或 PATH 里的名字）。不设则只在 win32 自动探测 `pwsh.exe` → `powershell.exe`；非 Windows 平台**只能**靠它启用', 缺省: '（未设）', 落点: 'spec/tools.md' },
  { 名: 'DALUO_REPL', 用途: '**REPL / Code Mode**（`R-01`）：`1` 才注册 `repl` 工具（脚本里编排只读工具，只把结论带回上下文）。缺省关——没真机数据前不改默认行为；只在 `danger-full` 档可用（policy 第二道）', 缺省: '关（`1` 开）', 落点: 'spec/repl-tool.md' },
  { 名: 'DALUO_SHELL_SNAPSHOT', 用途: '会话级 shell 快照（把 rc 的 alias/函数/选项 dump 成一次脚本、之后每条 bash 命令 source）；`off` 关掉', 缺省: '开（`off` 关）', 落点: 'spec/tools.md' },
  { 名: 'DALUO_NO_STAMP_CHECK', 用途: '关掉「构建戳与仓 HEAD 不一致」的启动提示（只在跑构建产物时才有；判不了时本就静默）', 缺省: '关（`1` 才关提示）', 落点: 'spec/tech-stack.md' },
  { 名: 'DALUO_SNAPSHOT', 用途: '文件态快照（自动打点）开关', 缺省: '开（`off` 关）', 落点: 'spec/workspace-rewind.md' },
  { 名: 'DALUO_SNAPSHOT_DIR', 用途: '影子仓库（文件态快照）的落点；按 `<名>-<路径 hash>` 分子目录，相对路径按 cwd 解析。**只读进程环境，不读项目 `.env`**（落点是写盘位置，不该由仓库内容决定）', 缺省: '<cwd>/.daluo/snapshots', 落点: 'spec/workspace-rewind.md' },
  { 名: 'DALUO_TOOL_GROUPS', 用途: '工具组声明（JSON object：组名 → 工具名数组）；配置后注册 load_tools，未激活组的工具不出现在请求里、调用会被 dispatch 拒；不设 = 零变化', 缺省: '空（不启用分组）', 落点: 'spec/tool-groups.md' },
  { 名: 'DALUO_TOOL_RESULT_MAX_CHARS', 用途: '单条工具结果的**全局上限**（字符）：内容超过它即落盘转 stub；工具自己声明的更小值仍优先（取 min）。坏值 fail loud。**写小 ≠ 省钱**——低于 8k 时模型会改用 read 补读落盘文件（实测 +51% 时长），一般别低于 8000', 缺省: '50000', 落点: 'spec/result-budget.md' },
  { 名: 'DALUO_VERIFY_DURATION_BUDGET_MINUTES', 用途: '验证者的时长预算（分钟，回合边界判据）；旧名 DALUO_VERIFY_MAX_MINUTES 仍有效', 缺省: '10', 落点: 'spec/budget-duration-observability.md' },
  { 名: 'DALUO_VERIFY_MAX_MINUTES', 用途: '【旧名，仍有效】验证者时长上限（分钟）；新名见 DALUO_VERIFY_DURATION_BUDGET_MINUTES', 缺省: '10', 落点: 'spec/a2-plan-goal.md' },
  { 名: 'DALUO_VERIFY_SMALL_EDIT_LINES', 用途: '小改动豁免独立验证的行数阈值（0 = 关闭分级）', 缺省: '20', 落点: 'spec/a2-plan-goal.md' },
  { 名: 'DALUO_VERIFY_MAX_TURNS', 用途: '验证者轮次上限', 缺省: '60', 落点: 'spec/a2-plan-goal.md' },
  { 名: 'DALUO_OTEL_CAPTURE_CONTENT', 用途: '遥测是否上传 prompt/回复/工具输入输出（默认只传元数据，正文不上云，显式 1 才带且截断）', 缺省: '关（只传 model/usage/耗时/工具名等元数据）', 落点: 'spec/observability.md' },
  { 名: 'DALUO_OTEL_DISABLED', 用途: '强制关闭遥测（即使配了 LANGFUSE_*/OTEL_*）', 缺省: '不设（有 endpoint/keys 才启用；没有 = 零开销）', 落点: 'spec/observability.md' },
  { 名: 'DALUO_OTEL_SAMPLE_RATIO', 用途: '遥测 trace 采样率（0..1）', 缺省: '1（全采）', 落点: 'spec/observability.md' },
  { 名: 'DALUO_OTEL_SERVICE_NAME', 用途: 'OTLP resource 的 service.name', 缺省: 'daluo', 落点: 'spec/observability.md' },
  { 名: 'DALUO_RELEASE', 用途: '遥测上报的 release 版本（OTLP service.version）', 缺省: '不设（不带版本）', 落点: 'spec/observability.md' },
]

export const 旋钮名: ReadonlySet<string> = new Set(旋钮们.map((k) => k.名))
