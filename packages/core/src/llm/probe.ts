/**
 * 接入前探测（spec/provider-probe.md，`G7-10`）：**写配置之前**先证明「这条线真能出话」。
 *
 * 走 `LlmClient` 的公开面（`withConfig` / `listModels` / `completeStream`）——**不新开网络面**：
 * 探测与真调用走同一条路，才有意义（`client.ts` 的 `listModels` 注释里已写明这条态度）。
 *
 * 三步（对齐天枢 `src/api/provider-probe.ts`）：
 *   ① 列模型（失败降级、不致命）② 一次最小补全（`max_tokens: 8` + `"hi"`）③ 视觉真测（显式要求时）
 *
 * **本片与参考实现有一处刻意相反的口径**：参考把「200 但不是 SSE」判成失败并提示「缺 /v1?」；
 * 本仓把同一现象当**既有容错路径**（`client.ts` 明确「网关不认 stream ⇒ 退回非流式解析，用户照样拿到回复」，
 * 且有判据钉着）⇒ 这里**算成功**，`/v1` 指引只挂在 404 上。理由与代价见 spec §边界。
 */
import type { ChatContentPart, ChatMessage, LlmClient } from './client.ts'
import { LlmHttpError } from './error-classify.ts'

/**
 * 视觉真测内置图：**16×16 纯红方块**（79 字节 PNG，逐字取参考实现那张，本片独立解码复算过：
 * IHDR 16×16 / 位深 8 / 色彩类型 2（真彩）/ 全部像素 (255,0,0)）。
 *
 * 为什么内置而不是现找一张：探测要在**任何**机器、**任何**网络下都能跑，图必须是常量；
 * 而「模型能不能看图」这件事只能**真打一次**才知道（型号名像不像视觉档不算证据）。
 */
export const VISION_PROBE_IMAGE_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR42mP4z8BAEmIY1TCqYfhqAACQ+f8B8u7oVwAAAABJRU5ErkJggg=='

/** 内置图的**真值**——随报告回给页面，由人眼核对（不做字符串自动判分，见 spec）。 */
export const VISION_PROBE_GROUND_TRUTH = '一张 16×16 像素的纯红色正方形图片'

/** 视觉真测的提问（要求一句短描述："看不清"与"一片红色"在人眼里天差地别）。 */
export const VISION_PROBE_PROMPT = '请用一句简短的话描述这张图片的内容。'

/** 默认截止时间：冷端点不该把设置页挂住（对齐参考的 15s）。 */
const DEFAULT_TIMEOUT_MS = 15_000

/** 最小补全只要 8 个 token —— 目的是「能不能出话」，不是「说得好不好」。 */
const PROBE_MAX_TOKENS = 8

/** 视觉档放宽到 100：一句描述比 `"hi"` 长，8 个 token 会把它截成半句。 */
const VISION_PROBE_MAX_TOKENS = 100

export interface ProviderProbeOptions {
  baseUrl: string
  apiKey?: string
  /** 要探的型号；不给则用清单里的第一个。都没有 ⇒ 跳过补全并把原因写进 `errors`。 */
  model?: string
  /**
   * 显式要求视觉真测。
   *
   * **本仓没有别名能力表**（那是 `G7-19` 的地盘）⇒ 探测**不替调用方猜**「这个型号是不是视觉档」：
   * 给 `true` 就带图真打，不给就纯文本。猜错型号的代价是用户以为视觉不通（而其实只是选错了型号）。
   */
  vision?: boolean
  /** 单步截止时间；缺省 15s。 */
  timeoutMs?: number
}

export interface ProviderProbeReport {
  /** 清单（取不到时为空数组，原因在 `errors` 里）。 */
  models: string[]
  /** 列模型这一步成不成。 */
  modelsOk: boolean
  /** 最小补全成不成 —— **「这把 key 真能出话」的答案**。 */
  completionOk: boolean
  /** 实际探的型号。 */
  probedModel?: string
  /** 首字延迟（毫秒）。 */
  latencyMs?: number
  /** 内置图是否真随请求发了出去（**与成败无关**：图上了线就是上了线）。 */
  visionTested?: boolean
  /** 视觉真测的回答文本：**仅成功时携带**（失败不展示模型输出）。 */
  visionAnswer?: string
  /** 内置图的真值（`visionTested` 时随报告回，供人眼核对）。 */
  visionGroundTruth?: string
  /** 逐条人话；全成功时为空数组。 */
  errors: string[]
}

/** 一步的截止时间：拿到 signal，并记下「到点」这件事本身（与外来 abort 可区分）。 */
function 截止(timeoutMs: number | undefined): { signal: AbortSignal; 到点了: () => boolean; 收工: () => void } {
  const ms = timeoutMs ?? DEFAULT_TIMEOUT_MS
  const ctl = new AbortController()
  let 到点 = false
  const timer = setTimeout(() => {
    到点 = true
    ctl.abort()
  }, ms)
  return { signal: ctl.signal, 到点了: () => 到点, 收工: () => clearTimeout(timer) }
}

/**
 * 一条失败翻成人话：**阶段名 + provider 的原话**，再加**仅 404** 的路径指引。
 *
 * 为什么不给分类维度（`rate-limit` / `auth` / …）：那些类别是给**机器**消费方用的（重试 / 等多久 / 换模型），
 * 或给终端 hint 用的；设置页要的是「哪一步失败了、上游原话是什么、是不是路径写错了」。原话本身已经回答了
 * 「为什么不通」（这条态度是本仓既有判据的原话，见 `client.ts` 的 `listModels` 注释）。
 */
function 人话(err: unknown, 到点了: boolean, timeoutMs: number | undefined): string {
  const 原话 = err instanceof Error ? err.message : String(err)
  if (到点了) return `超时（${timeoutMs ?? DEFAULT_TIMEOUT_MS}ms 到点）——${原话}`
  if (err instanceof LlmHttpError && err.status === 404) {
    return `${原话} —— 路径可能不对：baseUrl 是不是少了 /v1?（也可能这个型号名不存在）`
  }
  return 原话
}

/** 视觉档的请求内容：图 + 描述指令（顺序与参考一致：图在前）。 */
function 视觉内容(): ChatContentPart[] {
  return [
    { type: 'image_url', image_url: { url: VISION_PROBE_IMAGE_DATA_URI } },
    { type: 'text', text: VISION_PROBE_PROMPT },
  ]
}

/**
 * 探一次端点。**不抛**：所有失败都进 `errors`，两个结论（清单 / 补全）各自独立成立 ——
 * 「取不到清单」不等于「出不了话」（一个 provider 取不到清单，不该把「key 到底行不行」的答案一起丢掉）。
 */
export async function probeProvider(llm: LlmClient, options: ProviderProbeOptions): Promise<ProviderProbeReport> {
  const 目标 = llm.withConfig({
    baseUrl: options.baseUrl,
    ...(options.apiKey !== undefined ? { apiKey: options.apiKey } : {}),
  })
  const errors: string[] = []
  const report: ProviderProbeReport = { models: [], modelsOk: false, completionOk: false, errors }

  const 清单截止 = 截止(options.timeoutMs)
  let models: string[] = []
  try {
    models = await 目标.listModels(清单截止.signal)
    report.models = models
    report.modelsOk = true
  } catch (err) {
    errors.push(`列模型失败：${人话(err, 清单截止.到点了(), options.timeoutMs)}`)
  } finally {
    清单截止.收工()
  }

  // 显式指定的型号优先：用户探的是「我准备用的那个」，不是清单里的第一名
  const 型号 = options.model ?? models[0]
  if (型号 === undefined) {
    errors.push('没给型号、清单里也没取到 ⇒ 最小补全没测（填一个型号名，或先修好清单这步）')
    return report
  }
  report.probedModel = 型号

  const 视觉 = options.vision === true
  const 补全截止 = 截止(options.timeoutMs)
  const 起点 = Date.now()
  try {
    const messages: ChatMessage[] = [{ role: 'user', content: 视觉 ? 视觉内容() : 'hi' }]
    const 回复 = await 目标.completeStream(messages, {
      model: 型号,
      maxTokens: 视觉 ? VISION_PROBE_MAX_TOKENS : PROBE_MAX_TOKENS,
      signal: 补全截止.signal,
      onDelta: () => {
        // 首字延迟：第一次真的吐出增量算起（拿不到就退回整步耗时）
        report.latencyMs ??= Date.now() - 起点
      },
    })
    report.completionOk = true
    report.latencyMs ??= Date.now() - 起点
    if (视觉) {
      report.visionTested = true
      report.visionGroundTruth = VISION_PROBE_GROUND_TRUTH
      // 空回答不算「看到了」——「描述不出来」正是没通过的样子
      if (回复.content.trim() !== '') report.visionAnswer = 回复.content
    }
  } catch (err) {
    // 请求已经构造并发出（体里带了图）⇒ 如实说「测过」，但**不带**回答文本
    if (视觉) {
      report.visionTested = true
      report.visionGroundTruth = VISION_PROBE_GROUND_TRUTH
    }
    errors.push(`最小补全失败：${人话(err, 补全截止.到点了(), options.timeoutMs)}`)
  } finally {
    补全截止.收工()
  }

  return report
}
