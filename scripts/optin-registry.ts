/**
 * **默认关闭的面**登记表（`G10-31`：*默认关闭子系统形成生产死代码 —— opt-in 路径缺生产证据*）。
 *
 * **要解决什么**：默认关闭的能力面（opt-in）有一条天然的腐烂路径 —— 谁都不开它，它就**从没被跑过**，
 * 于是「代码在、测试绿、生产里其实没人用」；等到真要用时才发现它早已与主路径漂开。上游的形态是
 * 「多域只有 mock、真 SDK 从未跑通」。本仓的答案**不是**「把默认打开」也不是「删掉」，而是：
 * **登记 + 逐条写清证据档位与消费方 + 写明「等到什么才算有生产证据」**（触发条件）。
 * 与 `G10-25` 同一条纪律：**不许靠印象**，要靠可查的字段。
 *
 * **与 `config-registry.ts` 的分工**：那边管「全部用户可设旋钮的合法性」；本表只管**默认关闭的那些面**，
 * 且要求**双向穷尽**：旋钮表里标了 `默认关的子系统` 的，必须在本表里有一条；本表里的旋钮条目，
 * 也必须在旋钮表里真的标着 —— 新增一个默认关闭的子系统而忘了登记 ⇒ 判据红。
 *
 * **全局边界（如实记）**：本仓**尚未发布**（`G10-16` 的裁定：当前无发布需求）⇒ **所有 opt-in 面的
 * 「生产证据」都还不存在**，因此统一是 `只有测试证据`；各自的**触发条件**写明「等到什么」才该回来补证据
 * （首个生产部署是共同前提，逐条另有额外条件，如真 GUI / 真 MCP 宿主 / 外部宿主接入）。
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { 旋钮们, type 旋钮记载 } from './config-registry.ts'

/** opt-in 面的**证据档位**（闭集；不许留空 —— 留空就是没表态）。 */
export type 证据档位 =
  /** 生产里真跑过（当前本仓没有这一档；留着是为了将来能有）。 */
  | '生产已验证'
  /** 有真判据（真 runner / 真装配 / 真子进程），但只在测试里跑过。 */
  | '只有测试证据'
  /** 连判据都只有 mock/stub（最危险的一档：改坏了不知道）。 */
  | '只有 mock'

export interface OptIn记载 {
  /** 旋钮名（`DALUO_*`）或 CLI / 包面（如 `daluo mcp`）。 */
  面: string
  /** 「开了才有什么」——一句话说清这个子系统是什么。 */
  开了才有什么: string
  /** **谁在跑它**（真消费方；「没人」也要如实写）。 */
  消费方: string
  /** 证据档位（闭集，见上）。 */
  证据: 证据档位
  /** 契约落点（仓根相对路径；判据会校验它存在）。 */
  落点: string
  /**
   * **触发条件**：等到什么才该回来把证据补上（`只有测试证据` / `只有 mock` **必须**给）。
   * 没有它 = 「没说清什么时候算补上」，等于把这条腐烂路径继续挂着不表态。
   */
  触发条件?: string
}

/** 默认关闭的**子系统**（旋钮表里标 `默认关的子系统` 的那些，逐一登记）。 */
export const 默认关闭的面: readonly OptIn记载[] = [
  {
    面: 'DALUO_COMPUTER_USE',
    开了才有什么: '计算机使用（cua）驱动：把桌面控制工具挂进工具面',
    消费方: '真实桌面自动化场景（本仓无生产消费方）',
    证据: '只有测试证据',
    落点: 'spec/tools.md',
    触发条件: '首个真桌面场景接入时（另需真 GUI 与权限，测试里只用假 driver）',
  },
  {
    面: 'DALUO_RUN_MODS',
    开了才有什么: '无头 `daluo run` 装配 mods/CC 桥（session/turn 钩子、命令面）',
    消费方: '无头跑插件工作流的场景（如 code-modernization）',
    证据: '只有测试证据',
    落点: 'spec/mods-cc.md',
    触发条件: '确实需要无头跑插件工作流、且截图/产物验收通过之后',
  },
  {
    面: 'DALUO_PLUGIN_SKILLS',
    开了才有什么: '插件包内 `skills/**/SKILL.md` 被发现并注册进 daluo 的 SkillRegistry（来源=插件包）',
    消费方: '装了带 skills 的 CC/Wave 插件的会话（CLI run/chat/tui 与 server）',
    证据: '只有测试证据',
    落点: 'spec/mods-cc.md',
    触发条件: '首个生产部署里真开过插件 skills 之后（本机已用真实 procode-client-agent 做过真机会话验收，见 spec/mods-cc.md）',
  },
  {
    面: 'DALUO_MODS_ISOLATE',
    开了才有什么: 'mods 执行搬到常驻子进程（桌面/server 的隔离宿主）',
    消费方: '桌面端/server 的 mods 面（createLazyModsService）',
    证据: '只有测试证据',
    落点: 'spec/mods-isolation.md',
    触发条件: '隔离路径成为缺省并真机长跑验证过内存/崩溃恢复之后',
  },
  {
    面: 'DALUO_GOAL',
    开了才有什么: '目标模式：把「做到什么算完」写成目标并据此收敛',
    消费方: '显式开目标模式的使用者（CLI / web 的设置面板）',
    证据: '只有测试证据',
    落点: 'spec/goal.md',
    触发条件: '首个生产部署里真开过目标模式之后',
  },
  {
    面: 'DALUO_DANGER',
    开了才有什么: '不挂 Guardian 的 LLM 审查、权限档固定 danger-full（危险模式）',
    消费方: '信任当前仓库、被 Guardian 误报反复卡住的人（CI 与长会话）',
    证据: '只有测试证据',
    落点: 'spec/permission-response.md',
    触发条件: '有人在被误报卡住的现场真用它跑完一轮之后（Guardian 的 review 一旦能转人工确认，它的必要性会大幅下降）',
  },
  {
    面: 'DALUO_INVARIANTS',
    开了才有什么: '每轮请求前后跑「可重建」不变式断言（诊断开关）',
    消费方: '排查「请求不可从日志重建」类问题的开发者',
    证据: '只有测试证据',
    落点: 'spec/llm-transport.md',
    触发条件: '首个真实诊断现场用过之后（它是 dev 档，缺省关是设计）',
  },
  {
    面: 'DALUO_LLM_FALLBACK_MODELS',
    开了才有什么: '容量类错误（529/429）时的**逐模型重发链**',
    消费方: '配上多模型的部署',
    证据: '只有测试证据',
    落点: 'spec/llm-errors.md',
    触发条件: '首个真有容量故障、且配了 fallback 链的部署',
  },
  {
    面: 'DALUO_PLUGINS',
    开了才有什么: '插件路径清单：把第三方插件装进决策点 / 工具面',
    消费方: '带用户插件的部署（`daluo.plugins.ts`）',
    证据: '只有测试证据',
    落点: 'spec/plugin-system.md',
    触发条件: '首个第三方插件接入之后',
  },
  {
    面: 'DALUO_PLUGINS_FILE',
    开了才有什么: '插件清单文件路径（同上的另一入口）',
    消费方: '带用户插件的部署',
    证据: '只有测试证据',
    落点: 'spec/plugin-system.md',
    触发条件: '同 `DALUO_PLUGINS`（同一个子系统的两个入口）',
  },
  {
    面: 'daluo mcp',
    开了才有什么: '把工具面作为 MCP server 暴露出去（stdio；缺省只读收窄）',
    消费方: '外部 MCP 宿主（本仓只在测试里用自带 client 当对手方）',
    证据: '只有测试证据',
    落点: 'spec/mcp-server.md',
    触发条件: '首个真实 MCP 宿主接入之后',
  },
  {
    面: 'createAgentSession',
    开了才有什么: '可嵌入的会话工厂 + 会话级订阅（把 daluo 当库用）',
    消费方: '外部宿主程序（本仓无生产消费方）',
    证据: '只有测试证据',
    落点: 'spec/embedding-sdk.md',
    触发条件: '首个外部宿主接入之后',
  },
  {
    面: 'serve 对外模式',
    开了才有什么: '把本机服务绑到非 loopback（配 `DALUO_SERVE_HOST` / `DALUO_SERVE_TOKEN` 供别的机器访问）',
    消费方: '对外部署（本仓缺省只绑 loopback）',
    证据: '只有测试证据',
    落点: 'spec/web-transport.md',
    触发条件: '首个真实对外部署之后（在那之前 loopback 就是缺省）',
  },
  {
    面: 'DALUO_SLOW_OP_MS',
    开了才有什么: '`--debug` 下打开同步热路径的**慢操作探针**（卡住时点名是谁：`JSON.stringify(历史)` / 投影 / 逐个文件哈希）',
    消费方: '本仓开发者在本机排障（`--debug`；本仓无生产用户）',
    证据: '只有测试证据',
    落点: 'spec/perf-probe.md',
    触发条件: '首个「卡住但说不出卡在哪」的真实现场之后，或发布后第一次真用 `--debug` 排障',
  },
  {
    面: 'DALUO_SESSION_AUTO_TITLE',
    开了才有什么: '会话跑完后自动生成一个标题（`session/renamed{source:auto}`）；用户起的名字与已生成的标题都不覆盖',
    消费方: '`daluo run` / `daluo chat` 的收尾（列表与侧栏显示它）',
    证据: '只有测试证据',
    落点: 'spec/session-lifecycle.md',
    触发条件: '会话列表长到「首条用户消息当标题不够用」之后（本条自己的触发条件），或发布后第一个真实的「一屏全是提问截断」现场',
  },
  {
    面: 'DALUO_LLM_CACHE_BREAKPOINTS',
    开了才有什么: '给最后一条有正文的消息挂一个 `cache_control` 断点（Anthropic 系不标点就是 0 命中）',
    消费方: '接 Anthropic 形状端点的用户（`spec/llm-transport.md:189` 实测 11k tokens 一条不命中）',
    证据: '只有测试证据',
    落点: 'spec/llm-transport.md',
    触发条件: '拿到一个 Anthropic 形状（或其网关透传）的端点并实测「开断点后 `cachedTokens > 0`」之后 —— 在那之前缺省关，因为对自动缓存的那几家插它没有收益。',
  },
  {
    面: 'DALUO_LLM_RESPONSE_FORMAT',
    开了才有什么:
      '给请求体加 `response_format: {type:"json_object"}`：`structured` 只作用于「本来就要 JSON」的旁路调用（guardian / auto-memory / council），`always` 连主循环一起发（助手正文会被上游强制成 JSON）',
    消费方:
      '想让工具参数更稳的部署（宿主侧解析 `tool_calls` 的场景）。缺省**没有任何部署打开**——实测（2026-10-22，同一网关 24 次带 tools 请求）不开它时工具参数零破坏，收益测不出来，而代价（空 `content` 概率、正文变 JSON、prompt 必须含 json 字样）是确定的',
    证据: '只有测试证据',
    落点: 'spec/llm-transport.md',
    触发条件:
      '出现「工具参数走样」的真实高频样本（≥ 每百次一次）并量到开启后确实下降之后 —— 在那之前缺省关。开的时候先只开 `structured`（主循环不受影响），确认旁路四个消费者都正常再考虑 `always`。',
  },
  {
    面: 'DALUO_LLM_EXTRA_HEADERS',
    开了才有什么:
      '发给 LLM 的厂商自定义请求头（静态 JSON 表；每请求可变的那部分走 HTTP 面 `llmHeaders`，不用这个旋钮）',
    消费方: '要按网关约定做成本归因 / 路由 / 版本标记的外部接入方 —— 本仓没有生产消费方',
    证据: '只有测试证据',
    落点: 'spec/llm-transport.md',
    触发条件:
      '首个外部网关真接入、并用请求级那个归因 id 把 token 成本对上账之后 —— 在那之前缺省一个头都不发（只发 Content-Type 与 Authorization，与改动前逐字一致），所以留着它不会悄悄改变任何端点的行为。',
  },
]

/** 旋钮类条目（名字来自旋钮表；判据据此做双向穷尽）。 */
export function 旋钮面们(表: readonly OptIn记载[] = 默认关闭的面): OptIn记载[] {
  return 表.filter((e) => e.面.startsWith('DALUO_'))
}

/** 旋钮表里标了「默认关的子系统」的那些（`G10-31` 的旋钮侧真值）。 */
export function 旋钮表标记的默认关子系统(表: readonly 旋钮记载[] = 旋钮们): 旋钮记载[] {
  return 表.filter((e) => e.默认关的子系统 === true)
}

export interface OptInViolation {
  kind: '未登记' | '登记了但旋钮表没标' | '空表态' | '缺触发条件' | '落点不存在'
  detail: string
}

/** 纯判定：给定表与旋钮表、仓根，返回违规（空 = 过）。 */
export function evaluateOptInRegistry(input: {
  表: readonly OptIn记载[]
  旋钮: readonly 旋钮记载[]
  仓根: string
  /** 已有文件判定（判据可注入；缺省真读盘）。 */
  存在?: (path: string) => boolean
}): OptInViolation[] {
  const 存在 = input.存在 ?? ((p: string) => existsSync(p))
  const 违规: OptInViolation[] = []
  const 表旋钮名 = new Set(旋钮面们(input.表).map((e) => e.面))
  const 标记的 = 旋钮表标记的默认关子系统(input.旋钮)
  const 标记名 = new Set(标记的.map((e) => e.名))
  // ① 旋钮表标了「默认关的子系统」⇒ 本表必须有
  for (const k of 标记的) {
    if (!表旋钮名.has(k.名)) 违规.push({ kind: '未登记', detail: `${k.名} 在旋钮表里标了「默认关的子系统」，但本表没有登记` })
  }
  // ② 本表的旋钮条目 ⇒ 旋钮表必须真的标着（防「表里凭空多一条」）
  for (const name of 表旋钮名) {
    if (!标记名.has(name)) 违规.push({ kind: '登记了但旋钮表没标', detail: `${name} 在本表里，但旋钮表没标「默认关的子系统」` })
  }
  // ③ 不许空表态 + ④ 弱证据必须给触发条件 + ⑤ 落点必须存在
  for (const e of input.表) {
    if (e.消费方.trim() === '' || e.开了才有什么.trim() === '') 违规.push({ kind: '空表态', detail: `${e.面}：消费方 / 「开了才有什么」不许为空` })
    if (e.证据 !== '生产已验证' && (e.触发条件 ?? '').trim() === '') {
      违规.push({ kind: '缺触发条件', detail: `${e.面}：证据档位是「${e.证据}」却没有写触发条件（等于没说什么算补上）` })
    }
    if (!存在(join(input.仓根, e.落点))) 违规.push({ kind: '落点不存在', detail: `${e.面}：落点 ${e.落点} 不存在` })
  }
  return 违规
}

/** 内建自证：坏样本必须命中、好样本必须不命中（同本仓其余闸的 `selfTest`）。 */
export function selfTest(): { ok: boolean; reason?: string } {
  // 自证跑在真仓上：`pathname` 在 Windows 得到 `/D:/...`（盘符前多一个 `/`），
  // `existsSync(join(仓根, 落点))` 会拼成 `D:\D:\...` ⇒ 好样本恒被误报「落点不存在」。
  const 仓根 = fileURLToPath(new URL('..', import.meta.url))
  const 好表: OptIn记载[] = [{
    面: 'DALUO_X', 开了才有什么: 'x', 消费方: 'y', 证据: '只有测试证据', 落点: 'spec/tools.md', 触发条件: 'z',
  }]
  const 好旋钮: 旋钮记载[] = [{ 名: 'DALUO_X', 用途: 'x', 缺省: '关', 落点: 'spec/tools.md', 默认关的子系统: true }]
  if (evaluateOptInRegistry({ 表: 好表, 旋钮: 好旋钮, 仓根 }).length !== 0) {
    return { ok: false, reason: '合法样本被误报 —— 闸会挡住合法提交' }
  }
  const 坏表: OptIn记载[] = [{ ...好表[0]!, 触发条件: undefined }]
  if (!evaluateOptInRegistry({ 表: 坏表, 旋钮: 好旋钮, 仓根 }).some((v) => v.kind === '缺触发条件')) {
    return { ok: false, reason: '缺触发条件的样本没有被判违规 —— 闸门已失效' }
  }
  if (!evaluateOptInRegistry({ 表: [], 旋钮: 好旋钮, 仓根 }).some((v) => v.kind === '未登记')) {
    return { ok: false, reason: '漏登记的样本没有被判违规 —— 闸门已失效' }
  }
  return { ok: true }
}
