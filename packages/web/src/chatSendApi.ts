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
