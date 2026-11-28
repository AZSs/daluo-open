/** 发一条用户输入（`POST /chat`）：`logFile` 缺省 = 新建会话。拆出 api.ts（800 行预算）。 */
import { JSON_POST, 请求 } from './apiHttp.ts'

/** `POST /chat` 的响应：`logFile` 是会话文件名（新建会话时就靠它跳过去）。 */
export interface ChatResult {
  readonly logFile: string
  readonly sessionId?: string
  /** 聚合后的回复正文（服务端 `/chat` 本来就带；旁路对话面板用它显示）。 */
  readonly reply?: string
}

/** 发一条用户输入。`logFile` 缺省 = 新建会话（响应里的 `logFile` 即新会话名）。 */
/**
 * 随消息附一张图：**只给上传响应里的 `path`**（工作区相对路径）。
 * 服务端自己读字节、按字节头认类型/尺寸——客户端不编 mediaType/bytes（`ChatRequest.images` 的注释写了理由）。
 */
export interface ChatImageRefData {
  readonly path: string
}

export function sendPrompt(
  prompt: string,
  logFile?: string,
  sessionId?: string,
  images?: readonly ChatImageRefData[],
  planMode?: boolean,
): Promise<ChatResult> {
  return 请求<ChatResult>('/chat', JSON_POST({
    prompt,
    stream: true, // 网页面显式要流式（issue #69）：不开这一位就永远收不到 `/live` 增量（详见 spec/streaming.md）
    ...(logFile === undefined || logFile === '' ? {} : { logFile }),
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(images === undefined || images.length === 0 ? {} : { images }),
    ...(planMode === undefined ? {} : { planMode }),
  }))
}

/**
 * **建一个空会话**（`D-27`）：`POST /sessions` ⇒ `{ logFile, sessionId }`。
 *
 * 为什么需要它：`POST /chat` **阻塞到整轮结束**才返回 `logFile`，所以「从空态发一句话」
 * 之前必须等跑完才能开标签页（真实现场：服务端在干活、界面停在空态）。
 * 现在先建会话 ⇒ 立刻开标签 ⇒ 再带 `logFile` 发消息；顺带 `/live` 增量也能按 logFile 接上。
 */
export function createSession(): Promise<{ logFile: string; sessionId: string }> {
  return 请求<{ logFile: string; sessionId: string }>('/sessions', JSON_POST({}))
}
