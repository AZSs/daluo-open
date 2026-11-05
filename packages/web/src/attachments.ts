/**
 * 附件上传（模块 16）：`+` / 拖拽 / 粘贴截图 → `POST /upload`（原始字节）→ 发送时并成正文 `@path`。
 *
 * 口径 `spec/attachments.md`（服务端那侧早已落地，Web 只是接上）：
 * - 落 `<工作区>/.daluo/uploads/`，**永不覆盖**（重名加后缀），所以写面不需要逐次审批；
 * - 上限与请求体**同源**（1 MiB），超限 413 原话交给页面显示；
 * - 响应 `textLike` 区分两种结局：**文本**能读；**非文本**（图片等）只落盘（读面 `/file` 只回文本，
 *   所以本模块里图不会变正文——`spec/web-ui.md` 模块 16 的边界）；
 * - 进对话靠 `@path` 纯文本提及（零契约变更）：真相仍只是那条 `message/user`，模型自己 `read_file`；
 * - 图片附件另有一道发送闸（2026-11-05 用户裁定）：当前模型没声明图片输入时，发送那一刻直接提示
 *   「本模型不支持图片」，不把图静默丢掉、也不假装发过。
 */
import { 请求 } from './apiHttp.ts'
import type { MentionRef } from './composerMentions.ts'

/** `POST /upload` 的响应（服务端字段原样：`note` 只在非文本时出现）。 */
export interface 上传结果 {
  readonly name: string
  readonly path: string
  readonly bytes: number
  readonly textLike: boolean
  readonly note?: string
}

export type 附件状态 = 'uploading' | 'ok' | 'failed'

/** 输入卡里的一个附件。`id` 只是本次输入的临时身份，不进日志、刷新即弃。 */
export interface 附件项 {
  readonly id: string
  readonly name: string
  readonly state: 附件状态
  readonly result?: 上传结果
  readonly error?: string
  /** 浏览器给的 MIME（`File.type`）——图片闸用它判「这次到底有没有图」；上传响应里没有这个字段。 */
  readonly mediaType?: string
}

let 附件序号 = 0

/** 每个输入卡内的临时 id（附件真相在磁盘文件与发送后的 `@path` 里，不在这里）。 */
export function 新附件ID(): string {
  附件序号 += 1
  return `att-${String(附件序号)}`
}

/** 上传一个文件：body 是**原始字节**（服务端不做解码；这里也不做任何转换）。 */
export function 上传附件(file: File): Promise<上传结果> {
  return 请求<上传结果>(`/upload?name=${encodeURIComponent(file.name)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body: file,
  })
}

/** 芯片上的字节数（1 KiB = 1024 B，与响应里的 `bytes` 同口径）。 */
export function 格式化字节(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/** 剪贴板图片的落盘名：`粘贴图片-HHMMSS.png`；同一时刻多张加 `-N`（服务端还会兜一层重名后缀）。 */
export function 粘贴文件名(now: Date, index = 0): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  const stamp = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  return `粘贴图片-${stamp}${index === 0 ? '' : `-${String(index)}`}.png`
}

/** 发送时并回正文的引用：只算已上传成功的，按路径去重（正文里同一条提及不出现两遍）。 */
export function 附件引用(附件: readonly 附件项[]): readonly MentionRef[] {
  const seen = new Set<string>()
  const refs: MentionRef[] = []
  for (const item of 附件) {
    if (item.state !== 'ok' || item.result === undefined) continue
    if (seen.has(item.result.path)) continue
    seen.add(item.result.path)
    refs.push({ path: item.result.path, kind: 'file' })
  }
  return refs
}

/**
 * 输入卡能不能发送：正文 / 引用 / 附件**任一**即可（只传附件就发，正文就是那行 `@path`）；
 * 但只要还有上传中或失败的附件就不发——别让用户发出一条「附件还没落盘」或「已经被拒」的消息。
 */
export function 可以发送(draft: string, refs: readonly MentionRef[], 附件: readonly 附件项[]): boolean {
  if (附件.some((item) => item.state !== 'ok')) return false
  return draft.trim() !== '' || refs.length > 0 || 附件.length > 0
}

/** 这个附件是不是图片（`File.type` 优先；粘贴的截图也带 `image/*`。识别不了就看扩展名兜底）。 */
const 图片扩展名 = /\.(?:png|jpe?g|gif|webp|avif|bmp|heic|heif)$/iu
export function 是图片附件(item: 附件项): boolean {
  const 类型 = item.mediaType?.trim().toLowerCase() ?? ''
  if (类型 !== '') return 类型.startsWith('image/')
  return 图片扩展名.test(item.name)
}

/** 本次输入里有没有图片（发送前的提示只看这个，不看 `textLike`——二进制不都是图）。 */
export function 有图片附件(附件: readonly 附件项[]): boolean {
  return 附件.some(是图片附件)
}

/**
 * 图片发送闸：**只有明确「当前模型没声明图片输入」才拦**（`null` = 能力未知/还在加载，不拦——
 * 拦错比漏提示更糟：用户会看到一个没有依据的拒绝）。拦下时返回要显示的那句话。
 */
export function 图片发送提示(附件: readonly 附件项[], 当前模型支持图片: boolean | null): string | null {
  if (当前模型支持图片 !== false) return null
  return 有图片附件(附件) ? '本模型不支持图片' : null
}
