/**
 * Web `/chat` 的用户附图（模块 17；spec/web-ui.md 模块 17）。
 *
 * 请求里**只给路径**（上传响应原样的工作区相对路径，如 `.daluo/uploads/粘贴图片-101010.png`）：
 * 服务端自己过路径门、读字节、按**字节头**认类型与像素尺寸——**不采信客户端报的 mediaType/bytes**。
 * 为什么：`message/user.images` 是回放/排障的唯一真相，写错不会报错（上游只会 400 或收到错图）；
 * 而字节已经在磁盘上，读一遍就能把「真相」定死。
 *
 * 与 TUI 的区别只在**字节存哪**：TUI 复制到 `.daluo/tool-results/user-images/`，Web 直接复用
 * `POST /upload` 落在 `.daluo/uploads/` 的那一份（不复制、不搬家：同一份字节两个入口看到的是同一张图）。
 * 事件里的 `path` 仍按契约记**绝对路径**（`UserImageSchema`），呈现层再由 `/thread` 换成相对路径。
 */
import { relative, sep } from 'node:path'

import { TOOL_IMAGE_MAX_BYTES, imageDimensions, sniffImageMediaType, type ThreadView, type UserImage } from '@daluo/core/internal'

import { FileApiError, readWorkspaceBytes, resolveWorkspacePath } from './files.ts'

/** 一次随消息最多附几张（与 core 的 `TOOL_IMAGE_MAX_COUNT` 同数：多出来的那张无论如何不会被发出去）。 */
export const CHAT_IMAGES_MAX = 4

/**
 * 校验 → 读字节 → 产出 `UserImage[]`（绝对路径 + 真实 mediaType/bytes/尺寸）。
 *
 * 所有失败都是 `FileApiError`（调用方用 `fileErrorStatus` 统一映射）：400 = 形状/不是图片，
 * 404 = 文件不存在（上传没成功却来发图），413 = 单张超限（**不缩图**，如实拒绝并给缩图建议）。
 */
export async function resolveChatImages(root: string, raw: unknown): Promise<UserImage[]> {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) throw new FileApiError(400, 'bad-request', 'images 要是数组（每项 {path}，路径来自上传响应）')
  if (raw.length > CHAT_IMAGES_MAX) {
    throw new FileApiError(400, 'bad-request', `一次最多随消息附 ${String(CHAT_IMAGES_MAX)} 张图（收到 ${String(raw.length)} 张）`)
  }
  const images: UserImage[] = []
  for (const item of raw) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new FileApiError(400, 'bad-request', 'images[] 每项要是 { path } 对象')
    }
    const path = (item as { path?: unknown }).path
    if (typeof path !== 'string' || path.trim() === '') {
      throw new FileApiError(400, 'bad-request', 'images[].path 要是非空字符串（上传响应里的 path）')
    }
    const { bytes } = await readWorkspaceBytes(root, path, { maxBytes: TOOL_IMAGE_MAX_BYTES })
    const mediaType = sniffImageMediaType(bytes)
    if (mediaType === undefined) {
      throw new FileApiError(400, 'bad-request', `不是支持的图片（只收 PNG/JPEG/GIF/WebP）：${path}`)
    }
    const 尺寸 = imageDimensions(bytes)
    images.push({
      // 契约是绝对路径（`UserImageSchema`）：请求装配时按它读字节，不依赖进程 cwd
      path: await resolveWorkspacePath(root, path),
      mediaType,
      bytes: bytes.byteLength,
      ...(尺寸 === undefined ? {} : 尺寸),
    })
  }
  return images
}

/**
 * `/thread` 呈现用：把用户附图的绝对路径换成**相对工作区**的路径（页面用 `/file/raw?path=` 取图）。
 *
 * 为什么不在 `buildThread` 里做：投影是载体无关的纯函数（TUI 也用同一份），工作区根只有载体知道；
 * 而绝对路径**不该发给浏览器**（泄露本机目录结构，且 `/file/raw` 本来就只收相对路径）。
 * 工作区外的图（例如日志来自别的目录）**丢掉**——画不出来，宁可不显示，也不把绝对路径透出去。
 */
export function threadImagesRelative(view: ThreadView, root: string): ThreadView {
  const turns = view.turns.map((turn) => {
    if (turn.images === undefined || turn.images.length === 0) return turn
    const images = turn.images.flatMap((image) => {
      const rel = relative(root, image.path)
      const 段 = rel.split(sep)
      if (rel === '' || 段.includes('..')) return []
      return [{ ...image, path: 段.join('/') }]
    })
    return { ...turn, images }
  })
  return { ...view, turns }
}
