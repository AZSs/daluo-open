/**
 * **错误码词表**（R3；spec/web-errors.md）：基座所有 4xx/5xx JSON 响应的 `code` 都取自这里。
 *
 * 清单原话：「`{error, code?}` 的 `code` **时有时无**……我不能依赖它」。本仓实测：**202 处错误响应里
 * 36 处没有 `code`**、4 处 405 的码写成 `bad-request`（与状态码矛盾）——产品只能去解析 `error` 那句
 * 人话，而人话随文案改动。这个模块把"错误长什么样"从**各处手写**收敛到**一处声明**。
 *
 * 三层分工：
 * - `ERROR_CODES`：**封闭词表**（产品可以拿它 `switch` 穷尽）；
 * - `DEFAULT_ERROR_CODE`：状态码 → 缺省码（能推出的不必每条手写，于是不会漂移）；
 * - `withErrorCode`：给 4xx/5xx 的响应体补码；**推不出又没给、或给的码不在词表里，一律抛**
 *   （"少一个字段"是最难查的一类缺陷——要在服务端当场炸，而不是让客户端读到 `undefined`）。
 *
 * **纯函数、不碰 IO**：判据直接喂输入，不必起服务。
 */

/**
 * 封闭词表。**加一个码就要改这里 + spec/web-errors.md**（它们是同一件事的两面）。
 * 分两组只为读起来清楚，**语义上是一层**（决策 4：产品要的是 `switch (code)` 能穷尽，
 * 分两层必然有人只查一层）。
 */
export const ERROR_CODES = [
  // ① 由状态码推出的通用码（下表 `DEFAULT_ERROR_CODE` 的值域）
  'bad-request', // 400
  'unauthorized', // 401：没身份（"你是谁"没答上来）
  'forbidden', // 403：有身份但权限不够
  'not-found', // 404
  'method-not-allowed', // 405
  'conflict', // 409
  'payload-too-large', // 413
  'unsupported-media-type', // 415
  'internal', // 500
  'not-implemented', // 501
  'too-many-requests', // 429：并发/速率上限（`POST /chat` 的并发闸，spec/web-concurrency.md）——等一会儿再来
  'service-unavailable', // 503：实例未就绪/暂不可用（`/ready` 的依赖检查有一项不过，spec/web-readiness.md）——编排器据它摘流量，不是出错
  // ② 领域特定的显式码（比状态码更具体，写在 payload 里，**显式优先**）
  'busy', // 409：资源正被占用（会话在跑）——与"冲突"分开，因为重试语义不同
  'disabled', // 409：这个提供方/能力被关掉了，要先去打开
  'unsupported', // 501：这个平台做不到（如"打开工作区"在某平台）
  'unknown-command', // 400：不认识的命令
  'unknown-app', // 400：不认识的应用
  'outside-workspace', // 400：越出工作区边界
  'not-directory', // 400：要列目录，路径不是目录
  'not-regular-file', // 400：要读文件，路径不是普通文件（目录/设备/断链）
  'not-text', // 415：不是文本（NUL 或非法 UTF-8）——与 not-regular-file 是两件事
  'no-screen', // 501：这个会话没有屏幕（管道档）
  'launch-failed', // 500：宿主动作（打开外部应用）真的失败了
  'corrupt-session', // 409：会话日志损坏/截头（修不了、别重试——重试永远不会成功）
  'unsupported-format', // 409：日志比本版本新（要升级 build，不是文件坏了）
] as const

export type ErrorCode = (typeof ERROR_CODES)[number]

/**
 * 状态码 → **缺省**错误码。这里没有的状态码，其错误响应**必须显式给 `code`**
 * （否则 `withErrorCode` 抛——新增状态码就该顺手进这张表，别让契约悄悄开个洞）。
 */
export const DEFAULT_ERROR_CODE: Readonly<Record<number, ErrorCode>> = {
  400: 'bad-request',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not-found',
  405: 'method-not-allowed',
  409: 'conflict',
  413: 'payload-too-large',
  415: 'unsupported-media-type',
  500: 'internal',
  501: 'not-implemented',
  429: 'too-many-requests',
  503: 'service-unavailable',
}

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && (ERROR_CODES as readonly string[]).includes(value)
}

/**
 * 给错误响应体补 `code`（`status >= 400` 才动它）。**唯一入口**——`json()` 与 node:http 适配器
 * 的 413 都走它，形状只有一份。
 *
 * 三条 fail loud（决策 3）：
 * ① 体不是 JSON 对象 ⇒ 抛（错误响应必须有结构化的 `error`；实测当前 0 处违反）；
 * ② 显式给的 `code` 不在词表里 ⇒ 抛；
 * ③ 没给、状态码又不在 `DEFAULT_ERROR_CODE` 里 ⇒ 抛。
 */
export function withErrorCode(status: number, body: unknown): unknown {
  if (status < 400) return body // 成功响应不带 code（决策 6）
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new Error(`错误响应（${status}）的体必须是 JSON 对象，收到 ${JSON.stringify(body)}`)
  }
  const 体 = body as Record<string, unknown>
  const 显式 = 体.code
  if (显式 !== undefined) {
    if (!isErrorCode(显式)) {
      throw new Error(`错误码不在词表里：${JSON.stringify(显式)}（改词表要同步 spec/web-errors.md）`)
    }
    return 体
  }
  const 缺省 = DEFAULT_ERROR_CODE[status]
  if (缺省 === undefined) {
    throw new Error(`状态码 ${status} 没有缺省错误码（DEFAULT_ERROR_CODE），这条响应必须显式给 code`)
  }
  return { ...体, code: 缺省 }
}
