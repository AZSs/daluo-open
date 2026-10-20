/**
 * 工具结果的图 → **请求里的图像分片**（spec/mcp-client.md 演进节）。
 *
 * 三条纪律：
 * ① **不下采样**（不引原生图像库）：只做「上限 + 超限如实跳过」。客户端声明支持视觉与否**缺省 false**（fail-closed）：
 *    没声明就一张都不发，并留一行说明——宁可模型知道「这次没图」，也不让它以为自己看过。
 * ② 字节**从 artifact 文件读**（事件里只记了路径）：文件被清掉/读不动 ⇒ 如实说、不发图。
 * ③ 与 `output` 无关：图引用是事件里 `images` 字段，预算那一步动不了它。
 * ④ 共享预算**按「最新优先」分配**（`G1-30` 的对偶）：上游 dsh 的 image-offload 把**最早的**图卸载成占位；
 *    我们这边没有「历史里堆积的图字节」可卸载（事件只记路径），但共享预算同样要选先给谁 ——
 *    先给**最近的**（模型最可能问的就是「我刚看的那张」），**最旧的先被挤掉**并如实说明。
 */
import { readFile } from 'node:fs/promises'

import type { FoldedSession } from '../session/fold.ts'

/** 一次请求最多附几张（多张=多次工具结果累计）。 */
export const TOOL_IMAGE_MAX_COUNT = 4
/** 单张图的上限（超过就不附；**不缩图**，如实说）。 */
export const TOOL_IMAGE_MAX_BYTES = 4 * 1024 * 1024
/** 一次请求累计上限。 */
export const TOOL_IMAGE_MAX_TOTAL_BYTES = 8 * 1024 * 1024

/** 一条工具结果对应的附图计划（`dataUrls` 顺序 = 工具结果里图序）。 */
export interface ToolImageAttachment {
  /** 真能附给模型的图（data URL）。 */
  dataUrls: string[]
  /** 没附上的张数 + 原因（全附上时 undefined=不写说明）。 */
  skippedNote?: string
}

/** 读字节的可注入面（判据不需要真文件就能测上限/跳过/说明）。 */
export type ImageReader = (path: string) => Promise<Uint8Array>

const 默认读: ImageReader = (path) => readFile(path)

/** 附图决策的公共入参（工具图与用户图同一套上限口径）。 */
export interface ImagePlanOptions {
  vision: boolean
  read?: ImageReader
  maxCount?: number
  maxBytes?: number
  maxTotalBytes?: number
}

/** 一张待附的图引用（`ToolResultImage` / `UserImage` 的最小公共形状）。 */
interface 图引用 {
  path: string
  mediaType: string
  bytes: number
}

/**
 * 「一组 key → 图引用」按**新 → 旧**摊预算，产出 key → 附件计划。
 *
 * 抽出来是因为工具图（刀`G2-23`）与用户粘贴的图（刀72）**同一条纪律**：预算先给最近的、
 * 没声明视觉就一张不读只留说明、超限/读不到如实说而不是静默少一张。两处各写一遍，
 * 迟早会在某一处漏掉「如实说」——那种漏不会报错，只会让模型以为它看过了。
 */
async function 摊图<K>(
  entries: Iterable<readonly [K, readonly 图引用[]]>,
  opts: ImagePlanOptions & { 无视觉说明: (张数: number) => string },
): Promise<Map<K, ToolImageAttachment>> {
  const plan = new Map<K, ToolImageAttachment>()
  const maxCount = opts.maxCount ?? TOOL_IMAGE_MAX_COUNT
  const maxBytes = opts.maxBytes ?? TOOL_IMAGE_MAX_BYTES
  const maxTotalBytes = opts.maxTotalBytes ?? TOOL_IMAGE_MAX_TOTAL_BYTES
  const read = opts.read ?? 默认读
  let 已附 = 0
  let 已附字节 = 0

  // **反序摊**（新 → 旧）：预算先给最近的那一组，最旧的图先被挤掉（见文件头④）。
  // 返回的 Map 只按 key 取用，顺序不影响消费方。
  for (const [key, images] of [...entries].reverse()) {
    if (images.length === 0) continue
    // 模型没声明视觉：**一张都不读、都不发**，只留说明（省一次读盘，也让模型知道图在哪、怎么开）
    if (!opts.vision) {
      plan.set(key, { dataUrls: [], skippedNote: opts.无视觉说明(images.length) })
      continue
    }
    const dataUrls: string[] = []
    let skipped = 0
    const reasons: string[] = []
    for (const image of images) {
      if (已附 >= maxCount) {
        skipped += 1
        reasons.push('超过每次请求的张数上限')
        continue
      }
      if (image.bytes > maxBytes) {
        skipped += 1
        reasons.push('单张超过体积上限')
        continue
      }
      if (已附字节 + image.bytes > maxTotalBytes) {
        skipped += 1
        reasons.push('超过每次请求累计体积上限')
        continue
      }
      let bytes: Uint8Array
      try {
        bytes = await read(image.path)
      } catch {
        skipped += 1
        reasons.push('图文件读不到（可能已被清理）')
        continue
      }
      dataUrls.push(`data:${image.mediaType};base64,${Buffer.from(bytes).toString('base64')}`)
      已附 += 1
      已附字节 += bytes.byteLength
    }
    const note =
      skipped === 0 ? undefined : `${skipped} 张没附上（${[...new Set(reasons)].join('；')}），图仍在磁盘上`
    plan.set(key, note === undefined ? { dataUrls } : { dataUrls, skippedNote: note })
  }
  return plan
}

/**
 * 按 fold 态算出「这次请求要附哪些工具结果图」。**纯决策 + 读文件**；不碰日志、不改状态。
 * 返回 Map 的 key 是 `toolCallId`（to-llm 按它对上那条工具结果）。
 */
export async function planToolImages(
  state: FoldedSession,
  opts: ImagePlanOptions,
): Promise<Map<string, ToolImageAttachment>> {
  const 条目 = [...state.toolCalls.entries()].map(([toolCallId, call]) => [toolCallId, call.images ?? []] as const)
  return 摊图(条目, {
    ...opts,
    无视觉说明: (张数) => `${张数} 张未随请求发送：当前模型未声明视觉输入（配 DALUO_LLM_VISION=1 后重试）`,
  })
}

/**
 * 用户消息里**用户自己附的**图（刀72）：返回 Map 的 key 是**消息在 `state.messages` 里的下标**
 * （to-llm 遍历同一数组，两处口径一致）。
 *
 * 为什么用下标而不是「消息 id」：fold 的用户消息没有 id（连续两句相同的话本就是两条），
 * 而两处遍历的是**同一个数组**、同一次投影调用内不会有人插入——下标在这里是稳定且零成本的。
 *
 * 预算**与工具图分开记**（两个独立调用、各自 `TOOL_IMAGE_MAX_*`）：用户主动贴的图不该被
 * 这一轮工具截的图挤掉，反之亦然。最坏是两账各满（16MiB）；真到那一步该由用户/上下文预算说话，
 * 不该由「谁先算」决定。
 */
export async function planUserImages(
  state: FoldedSession,
  opts: ImagePlanOptions,
): Promise<Map<number, ToolImageAttachment>> {
  const 条目 = state.messages.map((m, i) => [i, m.role === 'user' ? (m.images ?? []) : []] as const)
  return 摊图(条目, {
    ...opts,
    无视觉说明: (张数) =>
      `${张数} 张用户附的图未随请求发送：当前模型未声明视觉输入（配 DALUO_LLM_VISION=1 后重试）`,
  })
}
