import { mkdtemp, rm } from 'node:fs/promises'
import { connect, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createDaluoFetch, createDaluoServer, hostInPublicAllowlist, resolvePublicTrust } from '../src/server.ts'

/**
 * **对外模式**（spec/web-transport.md §8）：把围栏的允许集从「只有 loopback」
 * 换成「loopback + 声明的公开源/后缀」。
 *
 * 这一层错了的后果不是「功能不对」而是 **RCE 外流**（agent 能执行命令与写文件），
 * 所以每条判据都配阴性样本，且明确覆盖两个最容易犯的错：
 * ① 把开关做成**旁路**（有策略 = 全放行）而不是换一个允许集；
 * ② 把「反代不保留 Host」当成不存在（那会让每个请求 403，应用直接不可用）。
 *
 * 三个字段是 2026-09-20 **实测**出来的（探针应用读到的真实请求头），不是推测：
 * - 浏览器发的 `Origin` 原样透传（`https://<domainPrefix>.app.workbuddy.host`）；
 * - 容器看到的 `Host` 被留在平台内部端点上（`<port>-<sandboxId>.e2b.<region>.sandbox.cloudstudio.club`）。
 * 两条合起来 ⇒「Origin 用精确源比、Host 用声明后缀兜」是唯一成立又仍然收紧的判据。
 *
 * 两条入口都测（围栏在 seam 与 HTTP 适配器上是同一份代码）：
 * 伪造/公开 Host 只能打在 **seam** 上（undici 不给 `Host` 自动加头，同 server.test.ts 的说明）；
 * 真实 HTTP 那条打 **Origin**，并顺带证「真起服务的路径也认这套策略」。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-trust-public-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

function mockLlm(): LlmClient {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }],
  }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
}

/** 用真实部署的形态做样本：公开源是域名前缀 + 平台基域，容器 Host 在平台内部后缀下。 */
const PUBLIC_ORIGIN = 'https://daluo-web.app.example-host.net'
const HOST_SUFFIX = '.sandbox.example-net.club'
const policy = resolvePublicTrust({ origin: PUBLIC_ORIGIN, hostSuffix: HOST_SUFFIX })!

describe('resolvePublicTrust：声明的公开源（对外模式的唯一开关）', () => {
  it('未声明 origin → undefined（本机模式，行为与今天逐字相同）', () => {
    expect(resolvePublicTrust({})).toBeUndefined()
    expect(resolvePublicTrust({ origin: undefined })).toBeUndefined()
    expect(resolvePublicTrust({ origin: '' })).toBeUndefined()
    expect(resolvePublicTrust({ origin: '   ' })).toBeUndefined()
  })

  it('声明的源 → { origin, host }（host 不带端口；origin 带有效端口）', () => {
    expect(policy).toMatchObject({ origin: PUBLIC_ORIGIN, host: 'daluo-web.app.example-host.net', hostSuffix: HOST_SUFFIX })
    // 全集（spec/web-transport-public-deploy.md）：单值时就是它自己
    expect(policy.origins).toEqual([PUBLIC_ORIGIN])
    expect(policy.hosts).toEqual(['daluo-web.app.example-host.net'])
    // 带端口时 origin 必须**包含端口**——浏览器发的 Origin 带端口，少一段就是永不放行的哑闸
    expect(resolvePublicTrust({ origin: 'http://127.0.0.1:8080' })).toMatchObject({ origin: 'http://127.0.0.1:8080', host: '127.0.0.1' })
    // 大小写/尾斜杠归一（配置写 `HTTPS://X.example.com/` 与写小写等价）
    expect(resolvePublicTrust({ origin: 'HTTPS://X.example.com/' })).toMatchObject({ origin: 'https://x.example.com', host: 'x.example.com' })
    // 不声明后缀时**不放行任何后缀**（缺省最紧，不是"随便什么域名都行"）
    expect(hostInPublicAllowlist('anything.example-host.net', resolvePublicTrust({ origin: PUBLIC_ORIGIN })!)).toBe(false)
  })

  it('★ 非法公开源 fail loud（解析不了 / 非 http(s) / 带路径·查询·片段）', () => {
    for (const bad of ['not a url', 'ftp://h', 'https://h/x', 'https://h?q=1', 'https://h#f', 'file:///tmp']) {
      expect(() => resolvePublicTrust({ origin: bad }), bad).toThrow(/DALUO_SERVE_PUBLIC_ORIGIN/)
    }
  })

  it('★ 只声明后缀不声明源 → fail loud（半个对外模式，谁也不认识该信谁）', () => {
    expect(() => resolvePublicTrust({ hostSuffix: '.example.com' })).toThrow(/DALUO_SERVE_TRUST_HOST_SUFFIX/)
  })

  it('★ 后缀形态要合法（`..`、结尾 `.`、不带点一律拒——松着收会让"匹配一切"悄悄成立）', () => {
    for (const bad of ['example.com', '.', '..', '.example.com.', '.exa mple.com']) {
      expect(() => resolvePublicTrust({ origin: PUBLIC_ORIGIN, hostSuffix: bad }), bad)
        .toThrow(/DALUO_SERVE_TRUST_HOST_SUFFIX/)
    }
    // 合法：单标签后缀也认（`.local` 这类内网部署）
    expect(resolvePublicTrust({ origin: PUBLIC_ORIGIN, hostSuffix: '.local' })?.hostSuffix).toBe('.local')
  })
})

describe('对外模式的围栏（seam 入口）：允许集 = loopback + 公开主机 + 声明后缀', () => {
  // 第三个参数是路径（缺省 `/health`）：**围栏的阴性样本要打在 `/auth` 上**——`/health` 声明了
  // `fence: 'liveness'`，对外模式下不判 Host（见本节末尾两条）；拿它当靶子会把豁免误判成「全放行」。
  const seam = async (cwd: string): Promise<(host: string, origin?: string, path?: string) => Promise<Response>> => {
    const handle = createDaluoFetch({ llm: mockLlm(), cwd, trust: policy })
    return (host: string, origin?: string, path = '/health'): Promise<Response> =>
      handle.fetch(new Request(`http://${host}${path}`, { headers: { host, ...(origin ? { origin } : {}) } }))
  }

  it('★ 声明的公开主机 → 放行（这就是"能对外"的正样本）', async () => {
    const s = await seam(await tempDir())
    expect((await s(policy.host)).status).toBe(200)
    expect((await s(policy.host, policy.origin)).status).toBe(200)
    // 反代通常不带端口传 Host；带了也认（后缀/主机名比较不看端口，严格性由 Origin 那条负责）
    expect((await s(`${policy.host}:443`)).status).toBe(200)
  })

  it('★ 反代不保留 Host 时：声明后缀下的主机也放行（真实部署形态，否则每个请求都 403）', async () => {
    const s = await seam(await tempDir())
    for (const host of [
      `3000-659f597fb223459ca4646431aa5c2b09${HOST_SUFFIX}`, // 实测到的那个形态
      `8080-other${HOST_SUFFIX}`,                             // 端口/sandbox id 都会变
      HOST_SUFFIX.slice(1),                                   // 裸后缀域本身
    ]) {
      expect((await s(host)).status, host).toBe(200)
    }
  })

  it('★ 本机回环仍在允许集里（操作员从容器内 curl /health 用得着）', async () => {
    const s = await seam(await tempDir())
    expect((await s('127.0.0.1:3000')).status).toBe(200)
    expect((await s('localhost:3000')).status).toBe(200)
  })

  it('★ 不在允许集的 Host 一律拒（有策略 ≠ 全放行；相近域名也不行）——靶子是 `/auth`，不是豁免 Host 判据的 `/health`', async () => {
    const s = await seam(await tempDir())
    for (const host of [
      'evil.com',                        // 完全无关
      `${policy.host}.evil.com`,         // 后缀拼接
      'daluo-other.app.example-host.net',// 公开源的兄弟主机
      `${HOST_SUFFIX}.evil.com`,         // 后缀被拼在自己域名后面（`endsWith` 不能只做子串匹配）
      'notsandbox.example-net.club',     // 后缀**前一个字符不是点**：`xsandbox.example-net.club` 不该被当成同族
      '0.0.0.0:3000',                    // 绑定地址不是"被访问的名字"
      '192.168.1.5:3000',
    ]) {
      expect((await s(host, undefined, '/auth')).status, `${host} → /auth`).toBe(403)
    }
  })

  /**
   * **存活探针豁免 Host 允许集**（2026-12-02 下游审查 issue #2，`postmortem/0017-repro-issue2-before.txt`）：
   * 编排系统的探活 Host 不带域——K8s kubelet 直连 Pod IP（`Host: <podIP>:<port>`）、Docker healthcheck、
   * 反代内部名；后缀白名单铺不到它 ⇒ 修前 `/health` 403、Pod 永远 NotReady。`{ok:true}` 不携带会话内容，
   * 围栏的威胁模型（rebinding）对它无物可失 ⇒ 对外模式下**只有这一条路由**不判 Host。
   */
  it('★ 存活探针豁免 Host 允许集：kubelet 直连 Pod IP / Docker healthcheck / 反代内部名的探活都 200 {ok:true}', async () => {
    const s = await seam(await tempDir())
    for (const host of [
      '10.244.0.7:3000',                               // K8s：kubelet 直连 Pod IP
      '192.168.1.5:3000',                              // Docker / 内网 IP
      '0.0.0.0:3000',                                  // 绑定地址形态
      'daluo.default.svc.cluster.local:3000',          // Service 名（不声明后缀时也不在允许集）
      `3000-abc${HOST_SUFFIX}`,                        // 反代内部端点名
      'evil.com',                                      // 豁免的是「Host 判据」，不是「只放行某类 IP」
    ]) {
      const res = await s(host)
      expect(res.status, `GET /health Host=${host}`).toBe(200)
      expect(await res.json()).toEqual({ ok: true })
    }
  })

  it('★ 豁免只给 `/health`：同一个 Host 打 `/auth`、带正确 Bearer 打 `/sessions` 仍 403（业务面一条不让）', async () => {
    const token = 't'.repeat(40)
    const handle = createDaluoFetch({ llm: mockLlm(), cwd: await tempDir(), trust: policy, launchToken: token })
    const pod = '10.244.0.7:3000'
    expect((await handle.fetch(new Request('http://x/auth', { headers: { host: pod } }))).status, 'POST/GET /auth 直连 Pod IP').toBe(403)
    expect((await handle.fetch(new Request('http://x/sessions', { headers: { host: pod, authorization: `Bearer ${token}` } }))).status).toBe(403)
    // 对照：换成声明的公开主机，同一个 Bearer 就进得去（证明上面的 403 是围栏给的，不是凭证不对）
    expect((await handle.fetch(new Request(`http://${policy.host}/sessions`, { headers: { host: policy.host, authorization: `Bearer ${token}` } }))).status).toBe(200)
  })

  it('★ 反向对照：**不传策略**（本机模式）时同一条 `/health` 对 Pod IP 形态的 Host 仍 403（本机形态逐字不变）', async () => {
    const handle = createDaluoFetch({ llm: mockLlm(), cwd: await tempDir() })
    expect((await handle.fetch(new Request('http://x/health', { headers: { host: '10.244.0.7:3000' } }))).status).toBe(403)
    expect((await handle.fetch(new Request('http://127.0.0.1:3000/health', { headers: { host: '127.0.0.1:3000' } }))).status).toBe(200)
  })

  it('★ 缺 Host 仍拒（这条判据没被对外模式换掉）', async () => {
    const handle = createDaluoFetch({ llm: mockLlm(), cwd: await tempDir(), trust: policy })
    // HTTP/1.0 允许不带 Host —— 适配器**不补**（补了就永远放行），故这里必须 403
    expect((await handle.fetch(new Request('http://x/health'))).status).toBe(403)
  })

  it('★ Origin 必须严格等于声明的公开源（不给 loopback 例外，也不接受别的源）', async () => {
    const s = await seam(await tempDir())
    for (const origin of [
      'https://evil.com',
      'http://daluo-web.app.example-host.net',            // scheme 不同
      'https://daluo-web.app.example-host.net:8443',      // 端口不同
      'https://daluo-other.app.example-host.net',         // 主机不同（兄弟主机也不行）
      `https://${HOST_SUFFIX.slice(1)}`,                  // 容器端点的源：**绕过反代直连**同样不许
      'http://127.0.0.1:3000',                            // loopback 例外**故意不给**
      `${PUBLIC_ORIGIN}/x`,                               // 带路径 → 不是"严格等于"
      'null',
    ]) {
      expect((await s(policy.host, origin)).status, origin).toBe(403)
    }
  })

  it('★ Sec-Fetch-Site: cross-site 在对外模式下照样拒', async () => {
    const handle = createDaluoFetch({ llm: mockLlm(), cwd: await tempDir(), trust: policy })
    const res = await handle.fetch(new Request(`http://${policy.host}/health`, {
      headers: { host: policy.host, 'sec-fetch-site': 'cross-site' },
    }))
    expect(res.status).toBe(403)
  })
})

describe('对外模式的围栏（真实 HTTP 入口）：真起服务也认这套策略', () => {
  it('★ 真 HTTP：Origin = 声明的公开源 → 403 消失、可正常换 cookie 与调用；别的源仍 403', async () => {
    const cwd = await tempDir()
    const server = createDaluoServer({ llm: mockLlm(), cwd, trust: policy })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    try {
      // 未授权 → 401（围栏过了，是授权这条在拦）
      expect((await fetch(`${base}/sessions`)).status).toBe(401)
      // 浏览器形态：带公开源 Origin 走 /auth 换 cookie（这条在**本机模式**下是 403，见下面反向那条）
      const auth = await fetch(`${base}/auth?token=${server.launchToken}`, {
        redirect: 'manual',
        headers: { origin: PUBLIC_ORIGIN },
      })
      expect(auth.status).toBe(302)
      const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
      const ok = await fetch(`${base}/sessions`, { headers: { cookie, origin: PUBLIC_ORIGIN } })
      expect(ok.status, '带 cookie + 公开源 Origin 应放行').toBe(200)
      // 别的源：围栏先拦（403 在授权之前）
      expect((await fetch(`${base}/sessions`, { headers: { cookie, origin: 'https://evil.com' } })).status).toBe(403)
    } finally {
      server.closeAllConnections()
      await new Promise<void>((r) => server.close(() => r()))
    }
  })

  it('★ 反向：**不传策略**时同一个公开源照样 403（本机模式的判据一条没变）', async () => {
    const cwd = await tempDir()
    const server = createDaluoServer({ llm: mockLlm(), cwd })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    try {
      expect((await fetch(`${base}/sessions`, { headers: { origin: PUBLIC_ORIGIN } })).status).toBe(403)
      expect((await fetch(`${base}/health`, { headers: { origin: PUBLIC_ORIGIN } })).status).toBe(403)
    } finally {
      server.closeAllConnections()
      await new Promise<void>((r) => server.close(() => r()))
    }
  })

  /**
   * **kubelet 形态走真 HTTP**（`postmortem/0017-repro-issue2-before.txt` 的对照用例）：
   * undici 的 `fetch` 不让改 `Host`，所以「伪造 Host」只能打 seam；而 kubelet 发的就是一条普通的
   * `GET /health HTTP/1.1` + `Host: <podIP>:<port>`——用裸 socket 原样发一遍，才是编排器真正会看到的状态行。
   */
  it('★ 真 HTTP · kubelet 形态：`Host: <podIP>:<port>` 的 GET /health → `HTTP/1.1 200`；同一条打 /auth → 403', async () => {
    const cwd = await tempDir()
    const server = createDaluoServer({ llm: mockLlm(), cwd, trust: policy })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const port = (server.address() as AddressInfo).port
    const raw = (requestLine: string): Promise<string> => new Promise((resolve, reject) => {
      const socket = connect(port, '127.0.0.1', () => {
        socket.write(`${requestLine}\r\nHost: 10.244.0.7:${port}\r\nConnection: close\r\n\r\n`)
      })
      let out = ''
      socket.on('data', (d: Buffer) => { out += d.toString('utf8') })
      socket.on('end', () => resolve(out))
      socket.on('error', reject)
    })
    try {
      const health = await raw('GET /health HTTP/1.1')
      expect(health.split('\r\n')[0]).toBe('HTTP/1.1 200 OK')
      // 响应可能是分块编码（正文前后带块长），只断言正文里带着它
      expect(health).toContain('{"ok":true}')
      const auth = await raw('GET /auth HTTP/1.1')
      expect(auth.split('\r\n')[0]).toBe('HTTP/1.1 403 Forbidden')
    } finally {
      server.closeAllConnections()
      await new Promise<void>((r) => server.close(() => r()))
    }
  })
})
