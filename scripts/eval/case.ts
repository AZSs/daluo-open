/**
 * 评测用例（`G8-16`，spec/eval-harness.md）：**用例是数据，不是代码**。
 *
 * 为什么用例走 JSON 而不是 TS 函数：①同一批用例既给人读也**给闸读**（闸的夹具就是「一条断言故意错的用例」——
 * 数据文件才造得出来）；②断言声明式 ⇒ 增删断言不必改 harness，也不会顺手把 harness 改成「顺着用例写」。
 *
 * **未知键一律报错**（`strictObject`）：本模块最危险的失败形态是**写了却不生效的断言**（键名打错一字，
 * 用例照样绿）。宁可装载时就红，也不要一条永不生效的判据。
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'

/**
 * 一轮脚本化回应（形状照真 provider 的非流式载荷：`content` / `tool_calls` / `usage`）。
 * `usage` 是**夹具声明**的（不是模型报的）⇒ 它验证的是管道（解析 → 落日志 → 聚合），见 spec 的边界节。
 */
const 回应Schema = z.strictObject({
  文本: z.string().optional(),
  工具调用: z.array(z.strictObject({ 名称: z.string().min(1), 参数: z.unknown() })).optional(),
  usage: z.strictObject({
    prompt_tokens: z.number().int().nonnegative(),
    completion_tokens: z.number().int().nonnegative(),
    cached_tokens: z.number().int().nonnegative().optional(),
  }).optional(),
})

/**
 * 断言组。**全部从运行后的会话日志（+ 工作目录落盘文件）现算**，不读 runner 的内存态 ——
 * 「跑完自己说成功」不算证据，日志里能重算出来的才算（与全仓「真相 = 事件日志」同一条纪律）。
 */
const 断言Schema = z.strictObject({
  /** 工具调用**有序子序列**（允许中间夹别的调用；漏一个或次序颠倒即失败）。 */
  工具调用序列: z.array(z.string().min(1)).optional(),
  /** 工具结果事件的**精确条数**（配上面那条子序列用：它管「有没有多跑」，这条管「有没有重复/漏」）。 */
  工具结果数: z.number().int().nonnegative().optional(),
  /** 最后一条带正文的 assistant 消息必须包含这些子串。 */
  末条文本含: z.array(z.string()).optional(),
  /** 整份日志文本**都不得**含这些子串（如 `ENOENT` / 越界路径 —— 「没留下痕迹」类判据）。 */
  全文不含: z.array(z.string()).optional(),
  /** 整份日志文本**必须**含这些子串（如 `policy-denied` —— 「该发生的判据真的发生了」）。 */
  全文含: z.array(z.string()).optional(),
  /** 运行结束后工作目录里这些文件的**内容逐字相等**（证明工具真动了盘，不是只写在回复里）。 */
  文件: z.record(z.string(), z.string()).optional(),
  /**
   * 运行结束后在工作目录里跑这些命令，看**退出码**（缺省 0）。
   *
   * 为什么这条是真模式的**主判据**：真模型的产物不可能逐字对上某个期望文件（措辞、缩进、注释都会变），
   * 而「测试过不过」是任务自己带的判据 —— 评测者不比字，只按项目自己的验证命令验收。
   * 这也是「不发明评分表」的落地形态：命令来自任务，不来自评测者。
   */
  命令: z.array(z.strictObject({
    /** 在工作目录里执行（`shell` 解析，跨平台靠 `node`/`npm` 这类可执行名，别写 bash 专有语法）。 */
    运行: z.string().min(1),
    /** 期望退出码，缺省 0。 */
    退出码: z.number().int().optional(),
  })).optional(),
  /** 脚本声明 usage 的聚合值（管道判据；`withUsage` 应等于带回 usage 的轮数）。 */
  usage: z.strictObject({
    requests: z.number().int().nonnegative().optional(),
    withUsage: z.number().int().nonnegative().optional(),
    promptTokens: z.number().int().nonnegative().optional(),
    completionTokens: z.number().int().nonnegative().optional(),
  }).optional(),
  /** **本仓自己量出来的**提示规模上界（token，走 `measureSessionTokens` + 缺省 4 字符/token）——防提示与工具面悄悄变胖。 */
  提示规模上限: z.number().int().positive().optional(),
})

/**
 * 真模式（`--real`）的预算闸。
 *
 * 为什么需要：脚本模式的轮数由 `脚本` 数组长度**定死**（用完还请求就抛）；真模式下轮数是
 * 模型自己决定的 —— 没有上界，一次跑飞就是 N 倍的账单，而且没人会在跑之前知道自己被跑了多久。
 * 所以真用例必须声明上界，**不声明就是装载期的事**（见 harness 的互斥校验）。
 */
const 预算Schema = z.strictObject({
  /**
   * 主会话轮数的**产品侧**闸：映射到 `DALUO_SESSION_MAX_TURNS`（spec/budget.md 的缺省 200 轮）。
   *
   * 早先是 harness 在注入的 `fetch` 上现数的实时闸 —— 真模式改成 spawn `daluo run` 之后
   * harness 碰不到那个 fetch 了，而**产品本来就有这条上界**。用产品的闸，量到的才是用户真会
   * 撞到的那条；从外面再包一层只会造出「评测里有、产品里没有」的第二套。
   */
  最多请求: z.number().int().positive().optional(),
  /** prompt token 的**事后**闸：从落盘日志 `sumUsage` 重算，超了判红并报实际值。 */
  最多prompt: z.number().int().positive().optional(),
})

export const 用例Schema = z.strictObject({
  name: z.string().min(1),
  /** 运行前铺进工作目录的文件（相对路径 → 内容）。目录会自动建。 */
  工作目录文件: z.record(z.string(), z.string()).optional(),
  提示: z.string().min(1),
  /**
   * 从内置工具面里按**名字**取（取不到即装载失败 —— 名字打错必须当场红）。
   *
   * **只在脚本模式生效**：真模式跑的是 `daluo run` 的全套产品工具面（16 个），点名选不出来，
   * 所以真用例写了它就是写错（互斥校验会报）。缺省空数组 = 真用例的形态。
   */
  工具: z.array(z.string().min(1)).default([]),
  /**
   * 脚本化回应（脚本模式）。**真模式下必须不写**、脚本模式下必须写 —— 这条互斥校验在
   * harness 里做（模式是运行期才知道的，schema 判不了）。
   */
  脚本: z.array(回应Schema).min(1).optional(),
  /** 真模式预算（只在 `--real` 下有意义；脚本模式写了也不生效，属于写错）。 */
  预算: 预算Schema.optional(),
  /**
   * 这条用例**靠哪条记忆才能做对**（记忆的 `key`）—— 只被消融（`--ablate`）读，不进普通断言。
   *
   * 为什么它不是断言：断言对**两组**都评，而关组本来就不该注入任何东西 —— 写成断言会让每条用例
   * 的关组必红。它回答的是另一个问题：「开组到底有没有把那条记忆送进去」。
   *
   * 为什么必须由用例**声明**而不是从 `.daluo/memory.jsonl` 猜：一个用例可以铺好几条记忆，而
   * 「哪条才是必需的」是**用例作者的知识**，不是文件里能推出来的。猜错的后果很具体：明明是
   * `漏召回`（召回器没选中）会被判成 `坏`（去修用例），处置正好相反。见 `ablate.ts` 的同名说明。
   *
   * 词面不撞的用例**必须**声明它：不声明就只能退回 `坏`，而 `坏` 分不出「用例坏了」和
   * 「词法召回没选中」—— 后者正是那批用例想测的东西。
   */
  期望注入: z.string().min(1).optional(),
  断言: 断言Schema,
})

export type 用例 = z.infer<typeof 用例Schema>
export type 脚本回应 = z.infer<typeof 回应Schema>

export interface 用例集 {
  name: string
  用例s: 用例[]
}

/** 装载一个用例集目录里的全部 `*.json`（按文件名排序 ⇒ 报告顺序稳定、可 diff）。 */
export function 读用例集(目录: string): 用例集 {
  const 文件s = readdirSync(目录).filter((f) => f.endsWith('.json')).sort()
  if (文件s.length === 0) throw new Error(`eval: 用例集目录里没有 *.json 用例：${目录}`)
  const 用例s = 文件s.map((f) => {
    const 路径 = join(目录, f)
    let 原始: unknown
    try {
      原始 = JSON.parse(readFileSync(路径, 'utf8'))
    } catch (error) {
      throw new Error(`eval: 用例 ${路径} 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`)
    }
    const 解 = 用例Schema.safeParse(原始)
    if (!解.success) {
      const 明细 = 解.error.issues.map((i) => `${i.path.join('.') || '(根)'}：${i.message}`).join('；')
      throw new Error(`eval: 用例 ${路径} 不合规：${明细}`)
    }
    return 解.data
  })
  return { name: 目录.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? 目录, 用例s }
}
