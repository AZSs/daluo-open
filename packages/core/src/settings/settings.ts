/**
 * 用户级设置（spec/settings.md 决策 1）：命名空间的键值对，落 `<configHome>/settings.json`。
 *
 * **两条与 `user-config.ts` 相反的纪律**，都是踩过才知道要的：
 * ①**保留未知键**——凭证那条路的读写只认已知字段，往同一份文件塞东西会被下一次保存**静默抹掉**，
 *   所以设置另起一个文件；并且这里反过来：未知键（更早/更晚版本、别的工具写的）必须原样留着；
 * ②损坏当空、不抛（与 `loadUserConfig` 同一条容错纪律：手改坏一份设置不该让产品不可用）。
 *
 * 键用点分命名空间（`workspace.activeRoot`），值必须是 JSON 能表达的东西。
 */
import { existsSync, readFileSync } from 'node:fs'

import { atomicWriteFile } from '../session/storage/atomic-file.ts'
import { withFileLock } from '../workspace/file-lock.ts'
import { projectSettingsFile } from '../session/project-paths.ts'
import { 可项目级键, 设置项们 } from './settings-schema.ts'

import { normalizeHookConfigs, type ExternalHookConfig } from '../hooks/external.ts'

export const SETTINGS_VERSION = 1

/**
 * **默认人格文件**（`--persona` 的常驻默认；`spec/system-prompt.md` 决策 9 + `spec/a4-memory.md` 人格记忆隔离）。
 *
 * `--persona <file>` 按次覆盖它；没传 flag 时启动就用这里的文件。**只留用户级、不进项目级白名单**：
 * 人格文本会整份进 system（`coreSystem`），拉一个仓库不该能改掉你的 agent 身份
 * （与 `permission.*` / `hooks.*` 同一条「仓库带进来的内容不许替用户做决定」）。
 * 相对路径按**会话 cwd** 解析——与 `--persona` 同一口径（用户在项目里 `cd` 时相对路径的意义就是那个项目）。
 */
export const SETTING_AGENT_PERSONA_FILE = 'agent.personaFile'

/** 当前活动工作区根（用户「选了哪个项目」的持久化）。 */
export const SETTING_ACTIVE_WORKSPACE_ROOT = 'workspace.activeRoot'
/** 新会话的起点模型（spec/session-model.md 决策 5；显式切换时一并更新）。 */
export const SETTING_MODEL_DEFAULT = 'models.default'
/** 用户显式列的「已知模型」（目录兜底：provider 的 /models 取不到时还能选，spec 决策 2）。 */
export const SETTING_MODELS_KNOWN = 'models.known'
/**
 * 定价表（`spec/pricing.md`，`G8-30`）：`{ "<模型名>": { promptPerMillion, completionPerMillion, cachedPromptPerMillion? } }`。
 * **只在配了它时才显示成本**——没配就整块不出现，不显示 0（本仓禁止「没有消费方不铺空壳」）。
 */
export const SETTING_PRICING_MODELS = 'pricing.models'
/** 定价表的货币代码（报告里**原样回显**，不换算；缺省 `USD`）。 */
export const SETTING_PRICING_CURRENCY = 'pricing.currency'
/** 允许浏览/切换的根目录列表（缺省 `[$HOME]`；加宽要有理由，见 spec 决策 2）。 */
export const SETTING_PICKER_ROOTS = 'workspace.pickerRoots'
/**
 * **显式加进来的只读根**（刀64，`spec/permission-response.md` 演进）：绝对路径列表，用户级、跨项目。
 *
 * 对应上游两家同一个东西：claudecode 的 `additionalDirectories`（`/add-dir`）与 opencode 的
 * `external_directory` 权限项。**只加读、不加写**——`policy` 的双根（`cwd` + `readOnlyRoots`）
 * 本来就在（技能根走的同一条路），这里补的是「用户自己说了算的那一份」。
 */
export const SETTING_PERMISSION_READ_ROOTS = 'permission.readRoots'
/**
 * **用户权限规则表**（刀66，`spec/permission-response.md` 演进）：`[{ action, tool, prefix? }]`。
 *
 * 与 `permission.readRoots` 同一类东西（用户说了算的安全决定，落用户级设置、不上网页 `/settings`），
 * 但它是**匹配器**而不是清单：`deny` 比缺省更严、`allow` 只在「本来要问」的地方生效。
 * 语义全在 `agent/permission-rules.ts` 的头注；这里只管键名（`SETTING_*` 常量与 schema 逐字一致）。
 */
export const SETTING_PERMISSION_RULES = 'permission.rules'
/** 项目规范的排除模式（`spec/project-docs.md` 决策 5；只作用 User/Project/Local）。 */
export const SETTING_PROJECT_DOCS_EXCLUDES = 'projectDocs.excludes'
/**
 * `@include` 是否可读工作区之外的文件（`spec/project-docs.md` 决策 4）。
 * **只认用户级设置**：项目级文件随仓库分发，放开它等于让仓库把本机文本读进 prompt。
 */
export const SETTING_PROJECT_DOCS_INCLUDE_EXTERNAL = 'projectDocs.includeExternal'
/**
 * **追加的只读安全程序**（`P1-11`，2026-10-21）：`string[]`，如 `["jq", "fd", "tree"]`。
 *
 * 与上面两条同一类（用户说了算的安全决定，落用户级设置）——因为「装了哪些只读工具」是
 * **用户环境**的事实，不是产品能枚举的。**只加不减**：内置九个删不掉（见 `agent/policy.ts`
 * 的 `只读白名单`），收紧要走 `permission.rules` 的 `deny`。
 */
export const SETTING_PERMISSION_READ_ONLY_PROGRAMS = 'permission.readOnlyPrograms'

/**
 * **外部命令 hook**（`P1-70`，`spec/external-hooks.md`）：`object[]`，一条 = 一个事件 + 一条命令。
 *
 * **只留用户级，永不进项目级白名单**：`.daluo/settings.json` 是仓库带进来的内容，而 hook 是
 * **执行任意命令**——那样「拉一个仓库」就等于「执行它写好的命令」，比 `permission.rules` 里
 * 一条 `allow bash ← rm` 更硬。理由与 `permission.*` 同源（见 `settings-schema.ts` 的
 * `可项目级键` 注释）。
 */
export const SETTING_HOOKS_COMMANDS = 'hooks.commands'

/**
 * **被页面停用的用户插件 id**（模块 11「插件」页，`spec/plugin-system.md` 演进节）。
 *
 * 只放**用户插件**的 id：内置 / 注册表插件不允许停止（用户 2026-11-04 定稿），所以这里写进去
 * 也不会让它们停（装配侧只对用户条目过滤）。缺省空数组 = 全启，行为与改动前逐字相同。
 *
 * 为什么落在 settings.json 而不是插件配置文件里：开关是**用户偏好**（跟主题同类），而插件配置是
 * `daluo.plugins.ts`（可能随仓库分发）——让页面去改仓库里的 TS 是不合理的（也不安全）。
 */
export const SETTING_PLUGINS_DISABLED = 'plugins.disabled'

/**
 * 从设置值里读出外部 hook 配置（**三载体同源的一处**）：脏项逐条丢、缺省补齐都在
 * `normalizeHookConfigs` 里，载体拿到的是「已经能用」的数组，不再各自判一遍形状。
 *
 * 丢了几条这件事在这里不吞：返回 `dropped` 交给调用方决定怎么告知（TUI 走 `bootNotices`）。
 */
export function 外部Hook配置(values: Record<string, unknown> | undefined): { configs: ExternalHookConfig[]; dropped: number } {
  return normalizeHookConfigs(values?.[SETTING_HOOKS_COMMANDS])
}

/* --- 界面偏好（spec/settings.md 决策 5）：**网页上真的会改行为**的那几条，才配一个控件 --- */

/** 主题三态：`system` / `light` / `dark`。 */
export const SETTING_UI_THEME = 'ui.theme'
/** 对话区字号（**只影响对话内容**：侧栏/头部的密度是设计，不是偏好）。 */
export const SETTING_UI_FONT_SIZE = 'ui.fontSize'
/** 跑着的时候「发送」默认做什么：`queued`=排队（跑完接着做）/ `steering`=插话（下一次 request 前投进去）。 */
export const SETTING_UI_SEND_WHILE_BUSY = 'ui.sendWhileBusy'
/** 完成回合的过程怎么显示：`fold`=折成一行（缺省）/ `expand`=全摊开。 */
export const SETTING_UI_PROCESS_DISPLAY = 'ui.processDisplay'
/**
 * 会话列表的**手工顺序**（spec/web-ui.md 决策 23）：`{ [工作区根]: 会话文件名[] }`。
 *
 * 为什么存这里而不是另开文件：它就是一条**用户偏好**（跟主题/字号同类），而 settings.json 已经是
 * "跨浏览器同一份偏好"的落点（`spec/settings.md`）。没排过的会话按 mtime 兜底，**不写进这份表**
 * （表里只放用户真正动过的顺序——否则每次新会话都要回写一次）。
 */
export const SETTING_UI_SESSION_ORDER = 'ui.sessionOrder'
/**
 * 目标模式（spec/a2-plan-goal.md 演进）：**用户显式开启**、缺省 `off`。
 *
 * 这是 2026-09-16 的改判——以前是"缺省开 + 动手即契约 + harness 代建目标"，
 * 三家上游实读都没有那种形态（codex：`create_goal` only when explicitly requested /
 * do not infer goals from ordinary tasks；dsh 的续跑只在 goal armed 时；claudecode 根本没有 goal 对象）。
 */
export const SETTING_UI_GOAL_MODE = 'ui.goalMode'

/** 归一化：只认 'on'/'off'，其余（含 undefined）一律 'off'——**缺省关**。 */
export function normalizeGoalMode(value: unknown): 'on' | 'off' {
  return value === 'on' ? 'on' : 'off'
}

/**
 * vim 按键模式（spec/tui.md 刀24）：`on` = TUI 输入区分「普通/插入」两态（Esc 回普通、i/a/o 回插入）。
 *
 * 钉在**设置文件**里（与 `ui.theme` 同一份）而不是环境旋钮：它是一条用户偏好，且改键位习惯的人
 * 每次启动都要它生效——「屏上换了、下次启动变回去」正是 `theme.ts` 那条取舍里最难查的毛病。
 * 它的**唯一消费者是 TUI**（网页端不读它）；这一份文件本来就是跨端偏好的落点（`spec/settings.md`）。
 */
export const SETTING_UI_VIM = 'ui.vim'

/** 归一化：只认字面 `'on'`，其余一律 `'off'`——**缺省关**（不替所有人换掉输入习惯）。 */
export function normalizeVim(value: unknown): 'on' | 'off' {
  return value === 'on' ? 'on' : 'off'
}

/**
 * 界面缩放（spec/web-ui.md 决策 62）：`'auto'` = 按「窗口 vs 设计参照视口」的比例推断；数字 = 用户钉死。
 *
 * 为什么默认只能「自动 + 有限档位」：本页的 px 值是逐字对着 dsh 的 1280×800 视口比过的（不能重写），
 * 于是在 2560×1440 上整页只有一半视觉尺寸（用户实测 2026-09-18：「整体多小」）。而显示器物理尺寸与
 * 观看距离浏览器问不到（同分辨率的 27 吋与 15 吋笔电 DPR 都是 1），所以自动档只能是**保守推断**；
 * 给用户钉死的选项就是几档——没有「1.37 倍」这种只在截图里存在过的档。
 */
export const SETTING_UI_SCALE = 'ui.scale'
/** 用户可选的缩放档（1 = 100%）。自动档只会落到 1 / 1.5 / 2（见页面侧 `resolveUiScale`）。 */
export const UI_SCALE_STEPS = [1, 1.25, 1.5, 2] as const

// ---- 压缩旋钮（`P1-29` 第二批，spec/compaction.md 演进节）----
//
// 这五个旋钮此前**只有 env**（`DALUO_SESSION_*`）。为什么要有设置面：env 是**进程级**的，而压缩
// 是**项目级**的意图——同一台机器上，这个大仓想留 40 条 / 20k token，那个小脚本想留 8 条。
// 靠 env 只能整台机器一个值（或每次启动前 export），而「改一次设置」本来就是设置文件存在的理由。
//
// **优先级：设置 > env > 产品缺省**。设置文件是用户对**这个项目**的显式意图（手改，或将来由面板写）；
// env 是进程默认（部署 / CI 的粗调）。两者都给且不同时**以设置为准**——否则「我明明在设置里设了」
// 会变成最难查的那类现场。这条口径写在 `spec/settings.md`，判据钉在 `context-budget.test.ts`。
//
// **非法值一律 fail loud**（与 env 同口径）：同一个旋钮两套容错（env 抛、设置静默取缺省）会让
// 「设了没生效」变成常态——而压缩设错的后果是「每轮都压」或「压了等于没压」，静默跑坏会话更糟。

/** 压缩后保留的**条数**（替代 `DALUO_SESSION_KEEP_MESSAGES`）。 */
export const SETTING_COMPACTION_KEEP_MESSAGES = 'compaction.keepMessages'

/** 压缩后保留窗口的 **token 上限**（替代 `DALUO_SESSION_KEEP_TOKENS`）。 */
export const SETTING_COMPACTION_KEEP_TOKENS = 'compaction.keepTokens'

/** 阈值公式里的**输出预留**（替代 `DALUO_SESSION_RESERVE_OUTPUT_TOKENS`）。 */
export const SETTING_COMPACTION_RESERVE_OUTPUT_TOKENS = 'compaction.reserveOutputTokens'

/** 阈值公式里的**压缩 buffer**（替代 `DALUO_SESSION_COMPACT_BUFFER_TOKENS`）。 */
export const SETTING_COMPACTION_BUFFER_TOKENS = 'compaction.bufferTokens'

/** 摘要来源（替代 `DALUO_SESSION_LLM_SUMMARY`）：`on` = LLM 摘要（**缺省**），`off` = 规则摘要。 */
export const SETTING_COMPACTION_LLM_SUMMARY = 'compaction.llmSummary'

/**
 * **结构化输出档**（`off` / `structured` / `always`，2026-10-22）：`response_format` 的开关。
 *
 * 为什么给设置面而不是只给 env：它是个**按人**的口味（同一个仓库，有人要 JSON 便于机器接管，
 * 有人要人话），不是项目属性。反过来它也**不许进项目级白名单**——仓库带进来的文件不该改
 * 「请求长什么样」（`settings-schema.ts` 的 `可项目级键` 注释里已经把 `llm.*` 列进禁入清单）。
 * 语义与 `DALUO_LLM_RESPONSE_FORMAT` 逐字相同（层级：设置 > env > 项目 .env）。
 */
export const SETTING_LLM_RESPONSE_FORMAT = 'llm.responseFormat'

/** 保留条数的下限（小于它等于把会话历史清空——连当前任务书都留不住）。 */
export const COMPACTION_KEEP_MESSAGES_MIN = 3
/** 保留 token 与输出预留的下限（比这更小装不下「当前这一步」）。 */
export const COMPACTION_TOKENS_MIN = 1_000

/** 归一化：只认字面 `'on'`，其余一律 `'off'`——**缺省规则摘要**（不替用户悄悄多打一次看不见的调用）。 */
export function normalizeLlmSummary(value: unknown): 'on' | 'off' {
  return value === 'on' ? 'on' : 'off'
}

/** 归一化缩放偏好：只认 `'auto'` 与档位内的数字，其余一律 `'auto'`（手改坏一个 99 不该把页面放大 99 倍）。 */
export function normalizeUiScale(value: unknown): 'auto' | number {
  if (value === 'auto') return 'auto'
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return 'auto'
  return (UI_SCALE_STEPS as readonly number[]).includes(n) ? n : 'auto'
}

/** 归一化：只留"根 → 非空字符串数组"的形状，坏值一律丢掉（手改坏的设置不该让页面崩）。 */
export function normalizeSessionOrder(value: unknown): Record<string, string[]> {
  if (typeof value !== 'object' || value === null) return {}
  const out: Record<string, string[]> = {}
  for (const [root, names] of Object.entries(value as Record<string, unknown>)) {
    if (!Array.isArray(names)) continue
    const list = names.filter((n): n is string => typeof n === 'string' && n !== '')
    if (list.length > 0) out[root] = list
  }
  return out
}

/** 字号的可选区间（超出就夹住——手改坏一个 999 不该把页面搞崩）。 */
export const UI_FONT_SIZE_MIN = 12
export const UI_FONT_SIZE_MAX = 18
export const UI_FONT_SIZE_DEFAULT = 14

/** 把任意输入夹成合法字号；非数字 → 缺省。 */
export function clampFontSize(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return UI_FONT_SIZE_DEFAULT
  return Math.min(UI_FONT_SIZE_MAX, Math.max(UI_FONT_SIZE_MIN, Math.round(n)))
}

/** 主题三态的合法值（其余 → `system`）。 */
export function normalizeTheme(value: unknown): 'system' | 'light' | 'dark' {
  return value === 'light' || value === 'dark' ? value : 'system'
}

/** 「跑着时发送」的合法值（其余 → `queued`：**不打断**是安全缺省）。 */
export function normalizeSendWhileBusy(value: unknown): 'queued' | 'steering' {
  return value === 'steering' ? 'steering' : 'queued'
}

/** 过程显示档（其余 → `fold`）。 */
export function normalizeProcessDisplay(value: unknown): 'fold' | 'expand' {
  return value === 'expand' ? 'expand' : 'fold'
}

export interface SettingsFile {
  version: number
  values: Record<string, unknown>
  /** 顶层未知键（原样保留，写回时不丢）。 */
  extra: Record<string, unknown>
}

function emptySettings(): SettingsFile {
  return { version: SETTINGS_VERSION, values: {}, extra: {} }
}

/** 读设置（同步版）：构造期要**同步**决定 activeRoot 这类起点值时用。 */
export function loadSettingsSync(file: string): SettingsFile {
  if (!existsSync(file)) return emptySettings()
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as unknown
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return emptySettings()
    const record = raw as Record<string, unknown>
    const values =
      typeof record.values === 'object' && record.values !== null && !Array.isArray(record.values)
        ? { ...(record.values as Record<string, unknown>) }
        : {}
    const extra: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(record)) {
      if (key !== 'version' && key !== 'values') extra[key] = value
    }
    return { version: typeof record.version === 'number' ? record.version : SETTINGS_VERSION, values, extra }
  } catch {
    return emptySettings()
  }
}

/** 写设置（保留顶层未知键）。自动建父目录。 */
export async function saveSettings(file: string, settings: SettingsFile): Promise<void> {
  const out = { ...settings.extra, version: settings.version, values: settings.values }
  // 同目录 tmp + fsync + rename（G3-08）：整份设置是单 JSON 快照，崩溃不留半截。
  await atomicWriteFile(file, JSON.stringify(out, null, 2) + '\n')
}

/**
 * **设置文件的读改写事务**（GitHub #132 的统一收口）：`load → mutate → save` 整段在
 * `withFileLock(file)` 内。所有生产写点都必须走这里，别在锁外拿旧快照调 `saveSettings`。
 * `mutate` 返回同一个对象 ⇒ 视为无变化，不写盘（仍持锁，保证判定基于最新状态）。
 */
export async function updateSettings(
  file: string,
  mutate: (settings: SettingsFile) => SettingsFile | Promise<SettingsFile>,
): Promise<SettingsFile> {
  return withFileLock(file, async () => {
    const 当前 = await loadSettings(file)
    const 下一份 = await mutate(当前)
    if (下一份 !== 当前) await saveSettings(file, 下一份)
    return 下一份
  })
}

/** 设一个键（`undefined` = 删掉它）。返回新对象，不改原对象。 */
export function setSetting(settings: SettingsFile, key: string, value: unknown): SettingsFile {
  const values = { ...settings.values }
  if (value === undefined) delete values[key]
  else values[key] = value
  return { ...settings, values }
}

/** 取字符串值：类型不对/空串当**没设**（坏值不静默当成有效值）。 */
export function stringSetting(settings: SettingsFile, key: string): string | undefined {
  const value = settings.values[key]
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

/** 取字符串列表：只保留非空字符串项；一项都没有当没设。 */
export function stringListSetting(settings: SettingsFile, key: string): string[] | undefined {
  const value = settings.values[key]
  if (!Array.isArray(value)) return undefined
  const list = value.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
  return list.length > 0 ? list : undefined
}

/** 读设置（异步壳，与 `loadSettingsSync` 同一实现——既有调用方都在 await 它）。 */
export async function loadSettings(file: string): Promise<SettingsFile> {
  return loadSettingsSync(file)
}

/**
 * 项目级覆盖的审计（`spec/settings.md` 的「作用域缺口」段）。
 *
 * `生效` 与 `被忽略` 都是**键名列表**（排序稳定，便于判据与屏上读数）：
 * - `生效`：项目级真的覆盖掉了用户级的那几个键；
 * - `被忽略`：项目级写了但**不许它生效**的键 —— 含「登记了但作用域只到用户级」与
 *   「根本没登记过」（写错了键名 / 更新版本写的文件）。两类都算**被忽略**：
 *   默认拒绝是「没有明确允许就是不许」，而「没登记」恰恰是最需要人看一眼的那类。
 *
 * 为什么要把「被忽略」返回而不是自己咽掉：静默忽略会让作者以为自己生效了
 * ——那正是 `settings-schema.ts` 头注里点名的「键名拼错 ⇒ 读方拿缺省 ⇒ 用户以为设上了」。
 */
export interface 项目级合并 {
  values: Record<string, unknown>
  生效: string[]
  被忽略: string[]
}

/**
 * 合并用户级与项目级设置（`P1-29` 作用域缺口的落地）。
 *
 * **只让 `可项目级键` 白名单里的键覆盖**，其余一律留在用户级；用户级本来就没设的键，
 * 项目级给了就照收（那也是「项目级在表达偏好」）。**白名单外的键不看值、只看键名**——
 * 值类型校验留给各自的读取方（`sessionCompactBudget` 那类 fail loud 仍在原位生效）。
 */
export function 合并项目级设置(
  用户值: Record<string, unknown>,
  项目值: Record<string, unknown>,
): 项目级合并 {
  const values = { ...用户值 }
  const 生效: string[] = []
  const 被忽略: string[] = []
  for (const [键, 值] of Object.entries(项目值)) {
    if (可项目级键.has(键)) {
      values[键] = 值
      生效.push(键)
    } else {
      被忽略.push(键)
    }
  }
  生效.sort()
  被忽略.sort()
  return { values, 生效, 被忽略 }
}

/** 带项目级审计的设置（业务读值只看 `values`；`项目级` 供装配层做「如实告知」）。 */
export interface 带项目级的设置 extends SettingsFile {
  项目级: 项目级合并
}

/**
 * 读设置并合并项目级覆盖（装配层入口；`cli-shared` 用它，`run`/`chat`/`tui` 三入口一次到位）。
 *
 * **写盘永远只写用户级那份**：调用方要落盘时用 `updateSettings(用户文件, mutate)`，
 * 不要拿这里的返回值去写——否则项目级里那几个「被忽略」的键会顺手被写进用户设置。
 */
export function loadSettingsForProject(用户文件: string, cwd: string): 带项目级的设置 {
  const 用户 = loadSettingsSync(用户文件)
  const 项目 = loadSettingsSync(projectSettingsFile(cwd))
  const 合并 = 合并项目级设置(用户.values, 项目.values)
  return { ...用户, values: 合并.values, 项目级: 合并 }
}

/**
 * 「项目级设置被忽略」的**一句话如实告知**（没有可忽略的键 ⇒ `undefined`，调用方只在非空时出声）。
 *
 * 三条信息缺一不可（`spec/settings.md` 作用域缺口段的前置条件②）：
 * ①**哪个文件**（`.daluo/settings.json`——用户多半不知道这个文件存在）；
 * ②**哪几个键**（点名，不写「有 N 个键」——被忽略的那个可能正是作者最在意的）；
 * ③**为什么**（只有预算与外观类能按项目覆盖）+ **去哪儿看全表**。
 */
export function 项目级忽略提示(被忽略: readonly string[]): string | undefined {
  if (被忽略.length === 0) return undefined
  const 键 = 被忽略.join(' / ')
  return `本仓 .daluo/settings.json 里有 ${被忽略.length} 个键不让项目级生效，已忽略：${键}`
    + '（只有压缩预算与外观类设置能按项目覆盖——项目级文件随仓库分发，放开权限/端点类等于让仓库改你的安全面；全表见 spec/settings.md）'
}

/** `设置项们` 的键集（模块级算一次：判定路径上只做 `has`）。 */
const 设置登记键集: ReadonlySet<string> = new Set(设置项们.map((项) => 项.键))

/**
 * **顶层写错层级**的设置键（`spec/settings.md` 演进「顶层错位」2026-10-23）。
 *
 * 症状（外部宿主 2026-10-23 实撞）：把 `{"permission.rules": [...]}` 直接写在 `settings.json` 顶层——
 * 文件在、能读、能保存，**但一个键都不生效**。因为顶层只认 `version` 与 `values`，其余原样进
 * `SettingsFile.extra`（那是「别的版本/别的工具写的键」的容错皿，见文件头纪律①）。
 *
 * 危害不在「少了一层 values」这件事本身，而在**症状离原因很远**：配了 `permission.rules` 却仍被
 * `policy-denied`，人只会去查策略、查工具名、查档位，不会想到「我少写了一层」。所以这里把它**认出来**。
 *
 * **判据收得极窄**：只看顶层键名**是否等于已登记的设置键**（`设置项们`）。
 * 顶层出现别的键一律不算——那条容错是有意的（更晚版本 / 别的工具写的），误报会把正常文件判成错。
 */
export function 顶层错位键(settings: SettingsFile): string[] {
  return Object.keys(settings.extra)
    .filter((键) => 设置登记键集.has(键))
    .sort()
}

/**
 * 「顶层写错层级」的**一句话如实告知**（没有错位 ⇒ `undefined`，调用方只在非空时出声）。
 *
 * 三条信息缺一不可（同 `项目级忽略提示`）：
 * ①**哪几个键**（点名——错的那个往往正是作者最在意的那个）；
 * ②**正确形状**（能照着改，不必再去翻文档）；
 * ③**去哪儿看全表**。
 *
 * 为什么不抛：`loadSettingsSync` 的纪律是「坏设置不当空、也不让产品不可用」（文件头纪律②）。
 * 写错一层的后果是「某项配置没生效」，不是「产品坏了」——出声 + 指路即可，不必把 CLI 拦下来。
 */
export function 顶层错位提示(settings: SettingsFile): string | undefined {
  const 键s = 顶层错位键(settings)
  if (键s.length === 0) return undefined
  return `settings.json 里有 ${键s.length} 个键写在了顶层、不会生效：${键s.join(' / ')}`
    + '（顶层只认 version 与 values，设置要写进 values 下：'
    + '{"version": 1, "values": {"permission.rules": [...]}}——全表见 spec/settings.md）'
}
