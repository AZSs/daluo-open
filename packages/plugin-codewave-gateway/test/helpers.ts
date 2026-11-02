/**
 * 测试公用件（不是 `*.test.ts`，不会被 vitest 当用例收集）。
 *
 * 这些 helper 只碰 `node:` 内置模块：端口探测 / 临时目录 / 起停一个裸 http server。
 * **不引入 `@daluo/*`**——本包的 src 侧零依赖，测试侧也不制造跨包类型耦合。
 */
import { createServer, type Server } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** 起一个裸 http server 在 `127.0.0.1:0`，返回实际端口。 */
export async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('服务器没有绑定 TCP 端口')
  return address.port
}

/** 关掉裸 http server（强制断掉 keep-alive 连接，否则会挂住）。 */
export async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve) => {
    server.close(() => resolve())
    server.closeAllConnections()
  })
}

/** 建临时目录（调用方负责用 `removeDir` 收尾）。 */
export async function tempDir(prefix = 'daluo-codewave-'): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix))
}

/** 删临时目录（吞掉不存在/已被删的情况）。 */
export async function removeDir(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true })
}

/** 拿一个当前空闲的本地端口（先 listen 0 再立即关掉，测试里够用）。 */
export async function freePort(): Promise<number> {
  const server = createServer()
  const port = await listen(server)
  await closeServer(server)
  return port
}

/** 轮询直到条件成立或超时；返回是否成立（不抛，调用方自己断言）。 */
export async function waitFor(check: () => Promise<boolean>, timeoutMs = 5000, stepMs = 50): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return true
    await new Promise<void>((resolve) => setTimeout(resolve, stepMs))
  }
  return false
}

/** 目标 `/healthz` 是否可达且 `ok === true`（用于「起没起来 / 停没停掉」的判定）。 */
export async function healthy(url: string, timeoutMs = 1200): Promise<boolean> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(`${url}/healthz`, { signal: controller.signal })
    if (!response.ok) return false
    const body = (await response.json()) as { ok?: unknown }
    return body.ok === true
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}
