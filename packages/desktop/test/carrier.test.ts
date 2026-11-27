import { describe, expect, it } from 'vitest'

import { 桌面请求, 内部主机, 内部源, 内部请求, 是桌面请求 } from '../src/carrier.ts'

/**
 * 桌面载体的请求重写（`spec/web-desktop-shell.md`）。
 *
 * 这层是纯函数：错了不是「页面打不开」，而是**请求被信任围栏拒掉**（403），
 * 或者更糟——把非本应用的 origin 也替人转发。所以每条都配阴性样本。
 */
describe('桌面载体：app://daluo → loopback 内部请求', () => {
  it('[AC-1] ★ app://daluo 重写成 loopback Host（显式补 host、删 Origin）', () => {
    const 原 = new Request('app://daluo/sessions?x=1', {
      headers: { origin: 'app://daluo', accept: 'application/json' },
    })
    const 内部 = 桌面请求(原)

    expect(内部).not.toBeNull()
    expect(内部?.url).toBe(`${内部源}/sessions?x=1`)
    expect(内部?.headers.get('origin')).toBeNull()
    // 围栏要 loopback Host：这个 Request 不走网络层，必须由重写显式补上。
    expect(内部?.headers.get('host')).toBe(内部主机)
    expect(内部?.headers.get('accept')).toBe('application/json')
  })

  it('[AC-2] 方法 / 查询串 / 请求体原样转交', async () => {
    const 原 = new Request('app://daluo/input?session=a&after=3', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ 文本: '你好' }),
    })
    const 内部 = 桌面请求(原)

    expect(内部?.method).toBe('POST')
    expect(内部?.url).toBe(`${内部源}/input?session=a&after=3`)
    expect(内部?.headers.get('content-type')).toBe('application/json')
    expect(await 内部?.text()).toBe(JSON.stringify({ 文本: '你好' }))
  })

  it('[AC-4] 非 app://daluo 的地址一律不接（不替人转发）', () => {
    expect(桌面请求(new Request('https://example.com/'))).toBeNull()
    expect(桌面请求(new Request('http://127.0.0.1/health'))).toBeNull()
    expect(桌面请求(new Request('app://other/'))).toBeNull()
    // 主机名是前缀相似但不同的域：必须按完整主机名比较，不能 startsWith。
    expect(桌面请求(new Request('app://daluo.evil/'))).toBeNull()
  })
})

// **`D-08` 的真缺陷**：主进程自己发起的内部请求如果不带 loopback Host，服务端围栏一律 403；
// 而轮询把非 ok 当"没有数据" ⇒ **静默失败伪装成"一切空闲"**（我第一版就是这样，现场恒为 {0,0,0}）。
describe('[AC-20] 内部请求必须带 loopback Host（D-08 的真缺陷）', () => {
  it('★ 带 Host（围栏只认它；Request 对象不会自动补）', () => {
    const r = 内部请求('/tasks')
    expect(r.headers.get('host'), '★ 少了它每条都是 403「缺少 Host header」').toBe('127.0.0.1')
  })

  it('★ 不带 Origin（跨站判定会把它当跨站）', () => {
    const r = 内部请求('/tasks', { headers: { origin: 'app://daluo' } })
    expect(r.headers.get('origin')).toBeNull()
  })

  it('★ 路径与查询串原样（`/runs?status=running` 的语义全在查询串里）', () => {
    expect(内部请求('/runs?status=running').url).toBe('http://127.0.0.1/runs?status=running')
    expect(内部请求('tasks').url, '缺前导斜杠也要能拼对').toBe('http://127.0.0.1/tasks')
  })

  it('★ POST 带体与方法透传', async () => {
    const r = 内部请求('/workspace', { method: 'POST', body: JSON.stringify({ path: '/a' }) })
    expect(r.method).toBe('POST')
    expect(await r.text()).toBe(JSON.stringify({ path: '/a' }))
  })
})

// **`U-32` 审查**：只比 hostname 会把 `app://daluo:8080` 当成自己人 —— 按 WHATWG 它是**另一个源**。
describe('[AC-27] 端口不同的 `app://daluo:8080` 不是本应用的源（U-32）', () => {
  it('★ 带端口的 app:// URL ⇒ 不认', () => {
    expect(是桌面请求(new URL('app://daluo/tasks'))).toBe(true)
    expect(是桌面请求(new URL('app://daluo:8080/tasks')), '★ 另一个源不该被当自己人').toBe(false)
  })
})
