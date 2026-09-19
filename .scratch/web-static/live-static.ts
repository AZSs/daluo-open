/**
 * R2 活体验收的启动器（真端口 + 真目录 + 真 HTTP）：
 * 最凶的那种装配——产品 SPA **占住 `/`**（带 fallback，任何未命中都回 index.html），
 * 另加一块**受保护**的静态面。要验的就是：API 有没有被 SPA 吃掉、越界与授权有没有松。
 *
 * 直接跑（Node 会剥类型）：node .scratch/web-static/live-static.ts
 */
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { LlmClient } from '@daluo/core'
import { createDaluoServer } from '../../packages/server/src/server.ts'

const 根 = await mkdtemp(join(tmpdir(), 'live-static-'))
const 站点 = join(根, 'dist')
await mkdir(join(站点, 'assets'), { recursive: true })
await writeFile(
  join(站点, 'index.html'),
  '<!doctype html><title>产品 SPA</title><div id=root></div><script src="/assets/index-a1b2.js"></script>',
)
await writeFile(join(站点, 'assets', 'index-a1b2.js'), 'console.log("产品前端产物")')
await writeFile(join(站点, 'style.css'), '.a{color:red}')
await writeFile(join(站点, 'mystery.daluox'), '认不出扩展名的那种文件')
const 私密 = join(根, 'private')
await mkdir(私密, { recursive: true })
await writeFile(join(私密, 'index.html'), '<!doctype html><title>受保护的一块</title>')
// 挂载目录**之外**的机密文件（越界与穿链接的目标）
await writeFile(join(根, 'secret.txt'), '这是挂载目录外的机密，绝不该被读到')

const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, (async () =>
  new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch)

const server = createDaluoServer({
  llm,
  cwd: join(根, 'work'),
  configHome: join(根, 'config'), // 别碰用户真实配置（仓里那条先例）
  guardian: false,
  ui: false, // 产品 SPA 占 `/`：内建 UI 那两条让位（R2 决策 9）
  staticMounts: [
    // 产品 SPA 占根，且 fallback 到 index.html——最容易被"静态优先"吃掉 API 的形态
    { prefix: '/', dir: 站点, fallback: 'index.html', auth: 'public' },
    // 受保护的一块：缺省档（any），无凭证必须 401
    { prefix: '/priv', dir: 私密 },
  ],
})

await new Promise<void>((r) => server.listen(3123, '127.0.0.1', () => r()))
console.log(`live 服务已起：http://127.0.0.1:3123`)
console.log(`token=${server.launchToken}`)
console.log(`站点目录=${站点}`)
console.log(`外面机密=${join(根, 'secret.txt')}`)
