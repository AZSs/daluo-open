/**
 * HTTP 请求体的**形状**（`spec/b3-server.md`；`/chat` 与 `/answer` 两条写入口）。
 *
 * **搬运动机**（拆 `server.ts`，第 8 刀）：`/chat` 与 `/answer` 的处理器正在往外搬，请求体形状是它们的
 * 唯一契约面 —— 跟着请求走，别让路由模块反过来 import 载体（那才是真的循环）。
 *
 * **对外面不变**：`server.ts` 照旧 `export type { ChatRequest, AnswerRequest }`——
 * 从包入口 `@daluo/server` 拿这两个类型的地方一行不用改。
 */
export interface ChatRequest {
  prompt: string
  /** 流式（spec/streaming.md 演进节）：页面发 true，增量经 `/live` 出；缺省 false（不改既有 API 行为）。 */
  stream?: boolean
  /**
   * **本次 run 没有审批通道**（`L-01` 的 IM 渠道用）：true ⇒ 服务端**不装**任何 ask 通道，
   * 需要审批的操作走 `permission-ask-flow` 的 fail-safe 分支**立即拒绝**（并带 `无通道拒绝标记`），
   * 而不是挂 5 分钟等一个永远不会来的回答。
   *
   * 缺省 false = 既有行为逐字不变。只有「外部渠道（IM/脚本）明确没有审批 UI」时才该传。
   */
  noApprovalChannel?: boolean
  sessionId?: string
  logFile?: string
  /**
   * **这次 run 的关联标签**（R14；spec/run-registry.md「R14」节）：产品在"记录 42"这个按钮上触发 run，
   * 当下就知道它属于哪条业务实体，随请求给出最直接（清单 R14 那句 `RunInput.metadata`）。
   *
   * - 与**会话标签**（R25 的 `session/labels`）**共用一套词汇与上限**（`assertLabelsOk`：32/64/256），
   *   形状不合法回 400；**不新开第二套"run 专属元数据"概念**（同一 notion 的两个存放点）。
   * - **不给**（`undefined`）⇒ 快照开跑那一刻的会话标签（会话本身就是信封，R25）；
   *   **给空对象**（`{}`）⇒ 显式清空、**不继承**——两种"空"必须分得开，否则产品没法起一条与实体无关的 run。
   */
  /**
   * **新会话的首轮计划模式**（2026-11-20：网页空态的「计划模式」chip 此前点了没效果）。
   *
   * 三态（与 `meta` 同一套"显式空"先例）：
   * - 不给：沿用宿主 `opts.planMode ?? 'auto'`（既有默认，不改行为）；
   * - `true`：这一轮启动即进入计划模式（runner 的 `planMode:'always'` ⇒ 循环前 append `plan/mode`）；
   * - `false`：显式关闭（`planMode:'off'`）——**连 auto 判据也不跑**，用户点了「关」就是关。
   *
   * 只对**这一轮 run** 生效；会话建好之后的切换走 `POST /plan-mode`（写同一事件）。
   */
  planMode?: boolean
  meta?: Record<string, string>
  /**
   * 用户随这句附的图（模块 17，`spec/web-ui.md` 模块 17）：**只给工作区相对路径**
   * （上传响应里的 `path`）。服务端自己过路径门、读字节、按字节头认类型与尺寸
   * （不采信客户端报的 mediaType/bytes），解析成 `message/user.images` 的绝对路径引用。
   * 缺省 = 纯文本；带图但当前模型没声明视觉输入时，core 会如实记一行「没随请求发送」。
   */
  images?: readonly { path: string }[]
  /**
   * **这一次 run 发给 LLM 的厂商自定义请求头**（`spec/llm-transport.md` 演进「自定义请求头」）。
   *
   * 为什么在请求级而不是只在 env：网关侧按调用方归因的头里有一类**每次请求都变**
   * （如「这一轮属于哪条记录」的 id）——env 是进程级快照，放不下它。
   * 规则的**唯一一份**在 `assertExtraHeaders`（core）：名字须是 RFC 7230 token、值不许含换行、
   * `authorization` / `cookie` / `host` / `content-length` 这类身份与传输层头**不许覆盖**；
   * 不合规回 **400**（不静默丢弃——静默丢头会让归因错得很安静）。
   * 缺省不给 = 只带 `Content-Type` 与 `Authorization`（逐字同改动前）。
   */
  llmHeaders?: Record<string, string>
  /**
   * **本轮的 agent 装配档**（`spec/agent-profiles.md`）：`.daluo/agents/<name>.md` 的档名。
   *
   * 为什么要请求级：`/chat` 的装配此前全是进程级（技能注册表无参、工具面来自全局
   * `assembleTools`、MCP 来自 `DALUO_MCP_SERVERS`、模型走 `/session-model`）⇒「主分析 / 取证 /
   * 分类 / 检索 / 修复 / 对话」这类各有 prompt + 工具白名单 + 模型的 agent 只能靠起多个 serve。
   *
   * 档能改四样：**模型**（声明了即压过 `/session-model`）、**工具白名单**、**MCP server 子集**、
   * **system 附加文本**。缺省不给 = 逐字同改动前。名字不存在 ⇒ **400**（带可用清单）——
   * 静默退回缺省会让「档没生效」变成「行为莫名其妙」。
   */
  agentProfile?: string
}

/** `/answer` 的请求体（spec/ask-channel.md 决策 3）：对一条 `ask/requested` 作答。 */
export interface AnswerRequest {
  /** 会话文件名（与 `/events` 的 `session` 同一条路径门）。 */
  session: string
  /** 待应答项 id（从 `/events` 的 `ask/requested` 里取）。 */
  id: string
  /** kind=permission：是否放行。 */
  allow?: boolean
  /**
   * kind=permission：回了**哪个按钮**（`ask/requested.permissionOptions` 里的 `optionId`；
   * `spec/permission-response.md`）。认不出的 id 由通道的解析层拒（409，不静默降级）。
   */
  optionId?: string
  /** kind=permission：**改后批准**——改写后的输入（会重过 policy 再执行）。 */
  modifiedInput?: unknown
  /** kind=question：自由文本答案与选中的 label。 */
  answer?: string
  selected?: string[]
}

/** 会话导出缺省上限（64 MiB）：超过就该走「分段/外部工具」，而不是让服务端把整份拉进内存。 */
