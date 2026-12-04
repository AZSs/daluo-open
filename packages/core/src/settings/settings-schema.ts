/**
 * `settings.json` 的**机器可读 schema**（`G10-38`，`spec/config-guard.md` 演进节）。
 *
 * **缺陷对象**：用户手写 `settings.json` 写错键名 / 写错类型时，本仓**只能等运行期**
 * ——好一点的情况是 fail loud（`DALUO_SESSION_KEEP_MESSAGES` 那类），坏一点的是**静默忽略**
 * （键名拼错 ⇒ 读取方拿不到值 ⇒ 用缺省；用户以为设上了）。编辑器 / CI 拿不到任何可校验的东西。
 *
 * **为什么是「注册表 + 生成」而不是手写一份 JSON**：手写会与运行时**漂开**（改了一处忘了另一处），
 * 而本仓对「同一语义两张表」是明令禁止的。所以单一来源是下面这张 `设置项们`，schema 由它生成；
 * `check:config` 闸负责**逐字节比对**生成物与仓里那份文件（漂了就红）。
 *
 * **域（enum / 范围）不许与运行时不一致**：判据拿**归一化函数**当尺子 —— schema 说 `ui.theme` 只能是
 * `system|light|dark`，那 `normalizeTheme` 就必须对这三个值原样返回（`core/test/settings/settings-schema.test.ts`）。
 *
 * **边界（如实记）**：`values` 下**只认登记过的键**（这正是抓错别字的机制）；顶层允许额外键 ——
 * 读侧本来就把它们**原样保留**（`SettingsFile.extra`），拒了反而会把「更新版本写的文件」判成非法。
 */

export interface 设置项 {
  /** `values` 下的键（点分命名；与 `settings.ts` 的 `SETTING_*` 常量逐字一致）。 */
  键: string
  类型: 'string' | 'string[]' | 'integer' | 'number' | 'object' | 'object[]' | 'boolean' | 'enum'
  说明: string
  /** `类型: 'enum'` 时的闭集（必须是**运行时真会接受**的那几个值；`ui.scale` 这类混类型也照收）。 */
  枚举?: readonly (string | number)[]
  /** 数值域（当前只有 `ui.fontSize` 用）。 */
  最小?: number
  最大?: number
  /** 已被取代的旧键（只读兼容）：schema 里仍然认它，但会标 `deprecated`。 */
  已被取代?: string
}

/**
 * **设置键的单一来源**：每加一个 `values.<k>` 读写点，就要在这里登记一条（闸会盯着 schema 的生成物）。
 * 顺序按命名空间排（好看、diff 稳定）。
 */
export const 设置项们: readonly 设置项[] = [
  // ---- agent ----
  {
    键: 'agent.personaFile',
    类型: 'string',
    说明:
      '默认人格文件（`--persona` 的常驻默认；`--persona <file>` 按次覆盖。人格文本整份进 system，故**不进项目级白名单**；相对路径按 cwd 解析——spec/system-prompt.md 决策 9）',
  },
  // ---- workspace ----
  { 键: 'workspace.activeRoot', 类型: 'string', 说明: '上次的活动工作区根（启动时的起点）' },
  { 键: 'workspace.pickerRoots', 类型: 'string[]', 说明: '工作区选择器里列出的根目录' },
  // ---- models / pricing ----
  { 键: 'models.default', 类型: 'string', 说明: '缺省模型 id' },
  { 键: 'models.known', 类型: 'string[]', 说明: '已知模型清单（选择器用）' },
  {
    键: 'pricing.models',
    类型: 'object',
    说明: '按模型的定价表：`{ <model>: { prompt, completion, cachedPrompt? } }`（spec/pricing.md）',
  },
  { 键: 'pricing.currency', 类型: 'string', 说明: '定价表的币种' },
  // ---- UI ----
  { 键: 'ui.theme', 类型: 'enum', 枚举: ['system', 'light', 'dark'], 说明: '主题三态' },
  { 键: 'ui.fontSize', 类型: 'integer', 最小: 12, 最大: 18, 说明: '界面字号（越界会被夹到边界）' },
  { 键: 'ui.sendWhileBusy', 类型: 'enum', 枚举: ['queued', 'steering'], 说明: '跑着时发送的行为（缺省不打断）' },
  { 键: 'ui.processDisplay', 类型: 'enum', 枚举: ['fold', 'expand'], 说明: '过程块缺省折叠还是展开' },
  { 键: 'ui.sessionOrder', 类型: 'object', 说明: '按工作区根记的会话排序：`{ <root>: string[] }`' },
  { 键: 'ui.goalMode', 类型: 'enum', 枚举: ['on', 'off'], 说明: '目标模式开关' },
  { 键: 'ui.vim', 类型: 'enum', 枚举: ['on', 'off'], 说明: 'vim 按键模式（TUI 输入区两态，spec/tui.md 刀24）' },
  { 键: 'ui.scale', 类型: 'enum', 枚举: ['auto', 1, 1.25, 1.5, 2], 说明: '界面缩放（`auto` 或倍数）' },
  // ---- 压缩（spec/compaction.md 演进节；`P1-29` 第二批：与 `DALUO_SESSION_*` 同义，设置优先）----
  {
    键: 'compaction.keepMessages',
    类型: 'integer',
    最小: 3,
    说明: '压缩后保留的条数（缺省 40；小于 3 等于清空历史 ⇒ 会被拒）',
  },
  {
    键: 'compaction.keepTokens',
    类型: 'integer',
    最小: 1_000,
    说明: '压缩后保留窗口的 token 上限（缺省 20000；与「保留条数」两者取小）',
  },
  {
    键: 'compaction.reserveOutputTokens',
    类型: 'integer',
    最小: 1_000,
    说明: '阈值公式里的输出预留（缺省 20000；小窗口模型必须调它，否则阈值算成 0 ⇒ 每轮都压缩）',
  },
  {
    键: 'compaction.bufferTokens',
    类型: 'integer',
    最小: 0,
    说明: '阈值公式里的压缩 buffer（缺省 13000；置 0 是合法取舍：贴着窗口边压）',
  },
  {
    键: 'compaction.llmSummary',
    类型: 'enum',
    枚举: ['on', 'off'],
    说明: '自动压缩的摘要来源（缺省 `on` = LLM 语义摘要，规则摘要退为降级；`off` = 只走规则截断，省那次调用）',
  },
  // ---- LLM（spec/llm-transport.md 演进「response_format 开关」；**不进项目级白名单**）----
  {
    键: 'llm.responseFormat',
    类型: 'enum',
    枚举: ['off', 'structured', 'always'],
    说明:
      '结构化输出开关（缺省 off = 不发 response_format）；structured = 只给「本来就要 JSON」的旁路调用发，always = 所有请求都发（助手正文会变成 JSON 串）',
  },
  // ---- 授权 / 记忆 ----
  {
    键: 'permission.readRoots',
    类型: 'string[]',
    说明: '显式允许读的额外根目录（绝对路径；**写仍拒**，本会话加的不进这里——spec/permission-response.md 刀64）',
  },
  // ---- 项目规范（spec/project-docs.md）----
  {
    键: 'projectDocs.excludes',
    类型: 'string[]',
    说明:
      '项目规范的排除模式（glob；只作用 User/Project/Local，Managed 永不排除；相对模式以 cwd 为锚——spec/project-docs.md 决策 5）',
  },
  {
    键: 'projectDocs.includeExternal',
    类型: 'boolean',
    说明:
      '是否允许 @include 读工作区之外的文件（**只认用户级设置**；项目级写同名键一律忽略——否则恶意仓可自授权读本机文本，spec/project-docs.md 决策 4）',
  },
  {
    键: 'permission.rules',
    类型: 'object[]',
    说明:
      '用户权限规则表（`[{action:allow|deny, tool, prefix?}]`；deny 优先、判不准就不命中——spec/permission-response.md 刀66）',
  },
  {
    键: 'permission.readOnlyPrograms',
    类型: 'string[]',
    说明:
      '**追加**只读安全程序（`jq`/`fd`/`tree` 这类；内置九个删不掉，只加不减——spec/policy.md P1-11）',
  },
  { 键: 'plugins.disabled', 类型: 'string[]', 说明: '被页面停用的用户插件 id（内置插件不在射程内，见 spec/plugin-system.md）' },
  {
    键: 'hooks.commands',
    类型: 'object[]',
    说明:
      '外部命令 hook（`[{事件: PreToolUse|PostToolUse, 命令, 匹配?, 超时ms?, 失败策略?}]`；spec/external-hooks.md，P1-70）',
  },
  { 键: 'authorizations', 类型: 'object', 说明: '授权账本（`daluo auth`；spec/authorization.md）' },
  { 键: 'memoryGrants', 类型: 'object', 说明: '旧的记忆授权键（只读兼容）', 已被取代: 'authorizations' },
]

/**
 * **可被项目级设置覆盖的键**（`spec/settings.md` 的「作用域缺口」段，2026-10-21）。
 *
 * 为什么是**白名单 + 默认拒绝**：项目级设置文件（`<cwd>/.daluo/settings.json`）是**仓库带进来的
 * 内容**——`git clone` / `git pull` 就能改你的 daluo 行为。所以只有「改了既不放宽权限、也不换端点、
 * 也不改账目」的键能进去：压缩预算（影响压多少）与外观（影响长什么样）。
 *
 * **不许进白名单的**（列出来是为了让下一个人别再问一遍）：
 * - `permission.*` —— 一条写进仓库的 `permission.rules: allow bash ← rm` 就是自动放行任意命令，
 *   而用户根本不会去看 `.daluo/` 里有什么；`readOnlyPrograms` / `readRoots` 同理（放宽自动放行面）；
 * - `llm.*` / `models.*` —— 换端点或换模型 = 把请求（含代码片段）发到别处，或换掉成本口径；
 *   （`llm.responseFormat` 是第一个 `llm.*` 键——它不改端点，但改「请求体长什么样」，
 *   同样是仓库不该替用户决定的事，所以照样只留在用户级）
 * - `hooks.*` —— hook 是**执行任意命令**：一条写进仓库的 `hooks.commands` 就是「拉代码 = 跑它的命令」，
 *   比 `permission.rules` 里那条 `allow bash ← rm` 更硬（`spec/external-hooks.md` 决策 1）；
 * - `pricing.*` —— 改金额读数，等于让「这次花了多少」说谎；
 * - `authorizations` / `memoryGrants` —— 授权账本是**用户裁定**，不能让仓库替用户签名；
 * - `workspace.*` —— 影响会话落点与选择器范围；
 * - `ui.sessionOrder` —— 那是**本机状态**（会被本机写回），不是对项目的偏好。
 *
 * 白名单本身有闸盯着（`settings-scope.test.ts`）：列出的键必须都登记在 `设置项们` 里。
 */
export const 可项目级键: ReadonlySet<string> = new Set([
  // 压缩预算（spec/compaction.md）
  'compaction.keepMessages',
  'compaction.keepTokens',
  'compaction.reserveOutputTokens',
  'compaction.bufferTokens',
  'compaction.llmSummary',
  // 外观（spec/tui.md）
  'ui.theme',
  'ui.fontSize',
  'ui.sendWhileBusy',
  'ui.processDisplay',
  'ui.goalMode',
  'ui.vim',
  'ui.scale',
])

/** 生成 JSON Schema（draft 2020-12）。纯函数 —— 闸拿它与仓里那份文件逐字节比对。 */
export function 设置Schema(): Record<string, unknown> {
  const properties: Record<string, unknown> = {}
  for (const 项 of 设置项们) {
    const 单: Record<string, unknown> = { description: 项.说明 }
    switch (项.类型) {
      case 'string':
        单.type = 'string'
        break
      case 'string[]':
        单.type = 'array'
        单.items = { type: 'string' }
        break
      case 'integer':
        单.type = 'integer'
        if (项.最小 !== undefined) 单.minimum = 项.最小
        if (项.最大 !== undefined) 单.maximum = 项.最大
        break
      case 'number':
        单.type = 'number'
        break
      case 'boolean':
        单.type = 'boolean'
        break
      case 'object':
        单.type = 'object'
        break
      case 'object[]':
        单.type = 'array'
        单.items = { type: 'object' }
        break
      case 'enum':
        单.enum = 项.枚举 ?? []
        break
    }
    if (项.已被取代 !== undefined) 单.deprecated = true
    properties[项.键] = 单
  }
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: 'https://daluo.dev/schema/settings.schema.json',
    title: 'daluo settings.json',
    $comment: '由 packages/core/src/settings/settings-schema.ts 生成（check:config 闸盯着它别漂）；values 下只认登记过的键。',
    type: 'object',
    properties: {
      version: { type: 'integer', description: '设置文件版本（读取方容忍更高版本）' },
      values: {
        type: 'object',
        description: '设置值；**键名写错会在这里被编辑器 / CI 标出来**',
        properties,
        additionalProperties: false,
      },
    },
    // 顶层未知键**允许**：读侧本来就把它们原样保留（`extra`），拒了会把「更新版本写的文件」判成非法
    additionalProperties: true,
  }
}
