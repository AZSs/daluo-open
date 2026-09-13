# 16 基础设施与配置

范围/源码坐标：
- 文档声明的范围：`src/bootstrap/state.ts`（称 56KB、1,759 行）、`src/entrypoints/init.ts`（称 341 行）、`src/utils/config.ts`、`src/utils/settings/`、`src/utils/secureStorage/`、`src/utils/tokens.ts`、`src/utils/claudemd.ts`、`src/utils/signal.ts`、`src/utils/git/`、`src/utils/thinking.ts`、`src/utils/cleanupRegistry.ts`、`src/utils/startupProfiler.ts`
- 本地实测相关坐标：`src/bootstrap/state.ts`（1,758 行 / 56,109 字节）、`src/entrypoints/init.ts`（340 行 / 13,780 字节）、`src/utils/settings/constants.ts`、`src/utils/settings/settings.ts`（1,015 行）、`src/utils/settings/managedPath.ts`、`src/utils/settings/changeDetector.ts`、`src/utils/secureStorage/index.ts`、`src/utils/signal.ts`（43 行）、`src/utils/lazySchema.ts`、`src/utils/tokenBudget.ts`、`src/utils/git/gitFilesystem.ts`、`src/memdir/memdir.ts`、`src/utils/config.ts`（1,817 行）

一句话概括：文档描述了 Claude Code 的底层骨架（叶模块全局状态单例 + 分层配置 + 五层设置合并 + 安全存储 + 轻量事件原语），多数机制在本地源码中可逐字对应，但“state.ts 仅导入外部包和类型、唯一例外是 randomUUID”这一核心论断与真实源码不符。

## 机制（逐条，带数字与标识符）

1. state.ts 叶模块约束：源码确实有 `custom-rules/bootstrap-isolation` 的 eslint-disable 与 `import { randomUUID } from 'src/utils/crypto.js'`（`src/bootstrap/state.ts:17-18`），上方注释说明走路径别名（path-alias）绕过只检查 `./` 与 `/` 前缀的规则，并且这是为 browser-sdk 构建替换 `crypto.ts → crypto.browser.ts` 的纯叶再导出。文档此段描述基本准确。
2. 粘性锁存字段（sticky-on latch）：四个字段均为 `boolean | null`——`afkModeHeaderLatched`、`fastModeHeaderLatched`、`cacheEditingHeaderLatched`、`thinkingClearLatched`，位于 `src/bootstrap/state.ts:229/233/237/242`，注释在 226-228 行，与文档“state.ts:226-242”基本吻合。`promptCache1hEligible` 在 `state.ts:225`（session-stable 锁存），文档把它单列在锁存分类中亦正确。初始化默认值均为 `null`（`state.ts:414-417`）。访问器为 `getAfkModeHeaderLatched/setAfkModeHeaderLatched` 等（`state.ts:1708-1732`）。
3. AFK 锁存的经济账注释：源码注释原文为 “Shift+Tab toggles don't bust the ~50-70K token prompt cache”（`state.ts:226-228`），与文档的 ~50-70K token 数字一致。
4. 原子会话切换 `switchSession(sessionId, projectDir = null)`：`src/bootstrap/state.ts:468-479`，函数体依次是 `STATE.planSlugCache.delete(STATE.sessionId)`、`STATE.sessionId = sessionId`、`STATE.sessionProjectDir = projectDir`、`sessionSwitched.emit(sessionId)`。行号与文档完全一致；`sessionSwitched` 定义在其后 481 行（`createSignal<[id: SessionId]>()`），`onSessionSwitch` 为其 subscribe 别名（489 行）。
5. 交互时间批处理：`let interactionTimeDirty = false`（`state.ts:665`），`updateLastInteractionTime(immediate?)` 在 667 行，immediate 分支直接 flush，否则置 `interactionTimeDirty = true`（671 行），脏位在 681-688 行被检查/清空。与文档 `state.ts:665-689` 吻合。
6. 五层设置来源：`SETTING_SOURCES` 为 `as const` 数组，顺序 `userSettings → projectSettings → localSettings → flagSettings → policySettings`，注释明确 “Order matters - later sources override earlier ones”（`src/utils/settings/constants.ts:7-24`）。文档的五个标识符、顺序、覆盖语义全部正确。
7. 企业 drop-in 目录：`loadManagedFileSettings()`（`src/utils/settings/settings.ts:74`）先合并基础 `managed-settings.json`（最低优先级），再读取 `getManagedSettingsDropInDir()`，过滤 `.json`、排除以 `.` 开头的文件、`.sort()` 字母序后逐个 merge（后者覆盖前者）。注释原文提到 systemd/sudoers 约定与 `10-otel.json, 20-security.json`；源文件只举了这两个例子，文档额外写出的 `30-models.json` 在本地无对应注释。drop-in 目录由 `managedPath.ts:28-33` 定义为 `<managedFilePath>/managed-settings.d`，`changeDetector.ts:127/233/366` 也会监听该目录。
8. `lazySchema`：`src/utils/lazySchema.ts:5-8`，实现为 `let cached: T | undefined; return () => (cached ??= factory())`，注释说明用于把 Zod schema 构造从模块初始化延迟到首次访问。文档伪代码写作 `cached ?? (cached = factory())`，语义等价、写法略有差异。
9. 安全存储平台链：`getSecureStorage()`（`src/utils/secureStorage/index.ts:9-17`）在 `process.platform === 'darwin'` 时 `createFallbackStorage(macOsKeychainStorage, plainTextStorage)`，否则 `return plainTextStorage`，并有 `// TODO: add libsecret support for Linux`（14 行）。与文档完全一致。
10. Signal 原语：`createSignal<Args>()`（`src/utils/signal.ts:27-43`）内部 `new Set()`，`subscribe` 返回取消订阅闭包，`emit` 遍历调用，`clear()` 清空；`Signal` 类型只有 subscribe/emit/clear 三个成员（18-25 行），无快照/getState，印证文档的 “Signal vs Store” 区分。
11. Git 文件系统级解析：`resolveGitDir(startPath?)`（`src/utils/git/gitFilesystem.ts:40`）先查 `resolveGitDirCache`，`findGitRoot` 后对 `.git` 做 `stat`；`st.isFile()` 时读取内容、判断 `content.startsWith('gitdir:')`、`content.slice('gitdir:'.length).trim()` 再 `resolve(root, rawDir)`（59-66 行），否则按目录仓库返回 `gitPath`。注释引用 Git 源码 `setup.c read_gitfile_gently`。文档三种情况描述吻合；源码另有 `resolveGitDirCache` 缓存（文档未提）。
12. 用户 token 预算解析：`src/utils/tokenBudget.ts` 有三个正则——`SHORTHAND_START_RE = /^\s*\+(\d+(?:\.\d+)?)\s*(k|m|b)\b/i`、`SHORTHAND_END_RE`（尾部 `+500k`）、`VERBOSE_RE = /\b(?:use|spend)\s+(\d+(?:\.\d+)?)\s*(k|m|b)\s*tokens?\b/i`；`MULTIPLIERS = { k: 1_000, m: 1_000_000, b: 1_000_000_000 }`（11-15 行）。文档 “+500k → 500,000” 成立，但仅限消息开头/结尾的 shorthand；`+500k fix the login bug` 位于开头，命中 `SHORTHAND_START_RE`。
13. MEMORY.md 截断策略：`MAX_ENTRYPOINT_LINES = 200`、`MAX_ENTRYPOINT_BYTES = 25_000`（`src/memdir/memdir.ts:35-38`）。逻辑先按 `contentLines.slice(0, MAX_ENTRYPOINT_LINES).join('\n')` 截行，再 `truncated.lastIndexOf('\n', MAX_ENTRYPOINT_BYTES)` 在换行边界切字节（`cutAt > 0 ? cutAt : MAX_ENTRYPOINT_BYTES`），并追加 `> WARNING: ...` 提示。与文档 200 行 / 25,000 字节、按行边界切割一致（文档未提 warning 与 “under ~200 chars” 提示）。
14. init.ts 遥测延迟加载：`setMeterState()`（`src/entrypoints/init.ts:305-311`）用 `await import('../utils/telemetry/instrumentation.js')` 延迟加载，注释原文 “Lazy-load instrumentation to defer ~400KB of OpenTelemetry + protobuf”（306 行）；文件头注释另有 “gRPC exporters (~700KB via @grpc/grpc-js) are further lazy-loaded within instrumentation.ts”（44-46 行）。文档的 ~400KB / ~700KB 与延迟到信任后加载的说法成立（`initializeTelemetryAfterTrust()` 在 247 行）。
15. config.ts 重入防护：`let insideGetConfig = false`（`src/utils/config.ts:51`），`if (!insideGetConfig) { insideGetConfig = true; try { logError(error); ... logEvent('tengu_config_parse_error', { has_backup: hasBackup }) } finally { insideGetConfig = false } }`（1481-1501 行）。注释点明递归链 `logEvent → shouldSampleEvent → getGlobalConfig → getConfig`，且“仅在最外层调用记录分析”。文档的调用链 `getConfig → logEvent → getGlobalConfig → getConfig` 与“短路返回默认配置”的描述与源码实现不完全一致（见差异节）。

## 失败模式与风险（逐条，尽量保留原文措辞）

1. 循环依赖风险：文档称 “在一个 100+ 模块的代码库中，任何成为依赖中心的模块都会产生循环导入风险”，state.ts 作为叶节点是 “对抗循环依赖的架构免疫系统”。源码注释同调（“zero circular-dep risk”“bootstrap-isolation forbids importing sleep() from src/utils/”，`state.ts:820`），但实际并非零运行时导入。
2. prompt cache 被击穿：文档称每次翻转 header 会使服务端 prompt cache（~50–70K token）失效，按 $3/MTok 输入价每次浪费约 $0.15–$0.21。源码注释只给出 ~50-70K token 规模与“bust the server-side prompt cache”，未含 $3/MTok 与 $0.15–$0.21 的成本数字。
3. `/resume` 会话状态不同步：文档引 “注释 CC-34” 称 sessionId 与 sessionProjectDir 被独立设置时会导致 transcript 写入错误目录。本地 `switchSession` 附近只有说明性注释（“Every call resets the project dir; it never carries over”），未找到 “CC-34” 字样。
4. TLS 证书被忽略：文档称 Bun 用 BoringSSL 在启动时缓存证书存储，若额外 CA 不在首次 TLS 握手前应用，将在整个进程生命周期内被忽略。第 3 步（CA 证书）必须先于第 8 步（预连接）。
5. 代理/mTLS 与预连接冲突：文档称当代理/mTLS/Unix 套接字配置会阻止全局 HTTP 池复用预热连接时，预连接会被完全跳过；预连接必须使用已配置传输，故在 configureGlobalMTLS/configureGlobalAgents 之后。
6. 遥测隐私：文档称遥测栈仅在信任对话框被接受后加载，既是性能优化（`--version` 不付导入代价）也是 “同意之前没有遥测” 的隐私保证。
7. 配置损坏递归：Zod 验证失败的 settings.json 触发 React/Ink 对话框；非交互（SDK/无头）模式下对话框会破坏 JSON 消费者，故回退为写 stderr 并退出（文档 2.4）。重入防护缺失则 “日志事件获取了略微过时的数据，但系统不会崩溃”。
8. Keychain 故障：stale-while-error 缺失时，一次 `security` 子进程故障会表现为全局“未登录”，迫使用户重新认证；异步去重（`readInFlight` Promise 合并）用于防止对 Keychain 子进程的惊群效应。
9. Ref 注入：文档列三种攻击向量——路径遍历 `../../../etc/passwd`、参数注入（前导 `-`）、Shell 元字符注入（反引号、`$`、`;`、`|`、`&`），白名单仅允许 ASCII 字母数字 + `/._+-@`。

## 结论与建议（逐条）

1. 本章适合作为“基础设施地图”，但涉及 state.ts 导入纯度、config.ts 重入实现、成本数字时需以源码为准；文档存在 1 处实质性不符与若干无源出处。
2. 行数/字节数整体可信（state.ts 差 1 行、init.ts 差 1 行，属正常版本漂移）；行号引用（468-479、665-689、226-242）基本准确。
3. 五层设置、drop-in、安全存储、Signal、lazySchema、tokenBudget、MEMORY.md 截断、gitdir 解析等可直接采信，标识符与常量逐一对应。
4. 建议标注文档中 “CC-34”“$3/MTok / $0.15–$0.21”“30-models.json” 为无本地出处，需要时以注释/常量实际值为准。
5. 建议不要把 state.ts 当作“纯叶/纯类型导入”示例照搬——本地它已含运行时导入（`settingsCache.js`、`signal.js`）。

## 核对表

| # | 原文说法 | 源码实际（文件:行号 + 摘录） | 结论 |
|---|---|---|---|
| 1 | state.ts 56KB / 1,759 行 | `src/bootstrap/state.ts` 实测 1,758 行 / 56,109 字节；`ls -l` 56109 | 基本属实（行数差 1） |
| 2 | init.ts 341 行 | `src/entrypoints/init.ts` 实测 340 行 / 13,780 字节 | 基本属实（行数差 1） |
| 3 | state.ts 用 `custom-rules/bootstrap-isolation` 禁用注释导入 randomUUID，位于 17-18 行 | `state.ts:17-18` `// eslint-disable-next-line custom-rules/bootstrap-isolation` + `import { randomUUID } from 'src/utils/crypto.js'` | 属实 |
| 4 | state.ts “仅导入外部包和仅类型声明”，唯一例外是 randomUUID | `state.ts:22` `import { resetSettingsCache } from 'src/utils/settings/settingsCache.js'`；`state.ts:24` `import { createSignal } from 'src/utils/signal.js'`（均为运行时值导入，无禁用注释） | **源码与文档不符**：存在其他运行时导入，“唯一例外”不成立 |
| 5 | 四个锁存字段在 state.ts:226-242，`boolean | null` | `state.ts:229/233/237/242` 四个字段；226-228 为注释；默认值 `null` 在 414-417 | 属实（字段行 229-242） |
| 6 | `switchSession` 在 state.ts:468-479 | `state.ts:468-479` 函数签名与 4 行函数体完全对应 | 属实 |
| 7 | sessionId 与 sessionProjectDir “没有任何一方的独立 setter” | `switchSession` 外另有 `state.ts:448` `STATE.sessionProjectDir = null`（属于 reset/清理路径） | 存疑：存在其他赋值点，非严格“唯一写入” |
| 8 | 交互时间批处理在 state.ts:665-689 | `state.ts:665` `let interactionTimeDirty = false`；667 函数；671 置脏；688 清脏 | 属实 |
| 9 | SETTING_SOURCES 五源顺序 user→project→local→flag→policy | `src/utils/settings/constants.ts:7-22` 顺序、注释 “later sources override earlier ones” 均一致 | 属实 |
| 10 | drop-in 目录 `managed-settings.d/*.json` 字母排序、后覆盖前，例 10-otel/20-security/30-models | `settings.ts:63-110` 先 base 后 `.sort()`；注释仅举 `10-otel.json, 20-security.json`；目录见 `managedPath.ts:28-33` | 属实（`30-models.json` 本地无出处） |
| 11 | `getSecureStorage` darwin→fallback，否则 plainText | `src/utils/secureStorage/index.ts:9-17` 逐字一致，含 Linux TODO | 属实 |
| 12 | `createSignal` 用 Set + 返回取消订阅 | `src/utils/signal.ts:27-43` 一致；类型仅 subscribe/emit/clear（18-25） | 属实 |
| 13 | `lazySchema` = `cached ?? (cached = factory())` | `src/utils/lazySchema.ts:5-8` `return () => (cached ??= factory())` | 语义属实（写法等价） |
| 14 | +500k 解析为 500,000 输出 token 预算 | `src/utils/tokenBudget.ts:3-15` shorthand 正则仅锚定首/尾 + `MULTIPLIERS.k=1_000` | 属实（限首/尾位置） |
| 15 | MEMORY.md 200 行 / 25,000 字节、换行边界切割 | `src/memdir/memdir.ts:35-38` 两常量；78-83 行 `lastIndexOf('\n', MAX_ENTRYPOINT_BYTES)` | 属实 |
| 16 | setMeterState 在 init.ts:305-311，延迟 ~400KB OTel+protobuf、~700KB @grpc/grpc-js | `init.ts:305-311` 函数与动态 import；306 行注释 ~400KB；44-46 行注释 ~700KB | 属实 |
| 17 | 重入防护 `insideGetConfig` 短路返回默认配置；链 getConfig→logEvent→getGlobalConfig→getConfig | `src/utils/config.ts:51` 标志；1481-1501 行仅在 `!insideGetConfig` 时执行 logError/logEvent，恢复于 finally | 部分不符：源码是“仅最外层执行日志”守卫，未见“重入返回 DEFAULT_GLOBAL_CONFIG”；注释链为 logEvent→shouldSampleEvent→getGlobalConfig→getConfig |
| 18 | resolveGitDir 处理正常仓库/Worktree/Submodule，读 `gitdir:` 指针 | `src/utils/git/gitFilesystem.ts:40-72` `st.isFile()` + `content.startsWith('gitdir:')` + `slice/trim/resolve`；另有 `resolveGitDirCache` | 属实（缓存未在文档提及） |
| 19 | AFK 锁存注释在 226-228，~50-70K token prompt cache | `state.ts:226-228` 注释逐字一致 | 属实 |
| 20 | 每次切换浪费约 $0.15–$0.21（$3/MTok） | 全章源码注释中未找到 $3/MTok 或 0.15/0.21 字样（搜索关键词：`$3`、`MTok`、`0.15`） | 本地找不到（成本数字无出处） |
| 21 | 注释 “CC-34” 驱动 /resume 设计 | 在 `state.ts:444-489` 及相关文件搜索关键词 `CC-34` 无命中 | 本地找不到 |
| 22 | Ref 白名单仅 ASCII 字母数字 + `/._+-@`，防三类注入 | 本轮未逐字验证该白名单正则（预算限制） | 未核对（需查 gitFilesystem 之外 ref 校验点） |

## 结构性差异 / 找不到的条目

- **实质性差异（源码与文档不符）**：文档称 `src/bootstrap/state.ts` “仅导入外部包和仅类型声明……唯一的例外——通过 crypto.js 导入的 randomUUID——需要显式的 ESLint 禁用注释”。本地 `state.ts:22` 有运行时导入 `resetSettingsCache`（来自 `src/utils/settings/settingsCache.js`），`state.ts:24` 有运行时导入 `createSignal`（来自 `src/utils/signal.js`），二者均无 ESLint 禁用注释。因此 state.ts 并非“除 randomUUID 外纯类型/外部包”的叶模块；bootstrap-isolation 规则显然只检查相对路径前缀（源码注释自述 “rule only checks ./ and / prefixes”），路径别名导入可绕过。
- **部分不符**：文档称 config.ts 重入时 “短路返回 DEFAULT_GLOBAL_CONFIG”；源码实际是在 `!insideGetConfig` 时才记录错误/分析事件，`finally` 复位，并未返回默认配置。文档给出的调用链与源码注释（logEvent→shouldSampleEvent→getGlobalConfig→getConfig）方向不同。
- **无源出处**：`state.ts` 中未找到 `CC-34`；未见 `$3/MTok`、`$0.15–$0.21` 成本数字；drop-in 示例 `30-models.json` 无源码出处。
- **行数漂移**：state.ts 本地 1,758 行（文档 1,759，差 1）；init.ts 本地 340 行（文档 341，差 1）；字节 56,109（文档 “56KB” 属四舍五入）。
- **未覆盖项**：文档列的 `utils/tokens.ts`（tokenCountWithEstimation 算法）、`utils/claudemd.ts`（@include 系统）、`utils/thinking.ts`（三配置类型 / 1P-3P 能力检测 / ULTRATHINK feature 门控）、`utils/abortController.ts`（WeakRef 父子控制器）、`utils/cleanupRegistry.ts`、`utils/startupProfiler.ts`、`utils/git/` 的 ref 白名单，因 14 次工具调用预算限制未逐条核对。
