import { describe, expect, it } from 'vitest'

import {
  DEFAULT_SESSION_TTL_MS,
  hostInPublicAllowlist,
  evaluateTrust,
  isLoopbackHostname,
  parseCookies,
  resolvePublicTrust,
  resolveServeHost,
  signSession,
  verifySession,
} from '../src/trust.ts'

/**
 * 传输载体的安全原语（spec/web-transport.md）：**纯函数**，每条判据都配阴性样本。
 *
 * 这层的性质：错了不是「功能不对」而是「把 RCE 交给网络」或「cookie 可伪造」，
 * 所以判据用**允许集**（loopback 白名单）而不是黑名单——不枚举坏值。
 */

describe('resolveServeHost：只允许 loopback，其它 fail loud', () => {
  it('缺省与空串 → 127.0.0.1', () => {
    expect(resolveServeHost(undefined)).toBe('127.0.0.1')
    expect(resolveServeHost('')).toBe('127.0.0.1')
    expect(resolveServeHost('   ')).toBe('127.0.0.1')
  })

  it('三家 loopback 表示都接受（并归一化）', () => {
    for (const h of ['127.0.0.1', 'localhost', '::1', '[::1]']) {
      expect(resolveServeHost(h), h).toBe('127.0.0.1')
    }
  })

  it('★ 非法值 fail loud（不静默回落——回落会让「我明明填了 0.0.0.0」变成查不出的悬案）', () => {
    for (const bad of ['0.0.0.0', '192.168.1.5', 'example.com', '10.0.0.1', '::']) {
      expect(() => resolveServeHost(bad), bad).toThrow(/DALUO_SERVE_HOST/)
    }
  })

  it('★ 对外模式（拿到了声明策略）才放行非 loopback；loopback 仍归一化（spec/web-transport.md §8）', () => {
    const policy = resolvePublicTrust({ origin: 'https://daluo-abc.example.com' })!
    for (const h of ['0.0.0.0', '::', '192.168.1.5']) {
      expect(resolveServeHost(h, policy), h).toBe(h)
    }
    expect(resolveServeHost('localhost', policy)).toBe('127.0.0.1')
    // 相反的一面：**没策略**时同一条命令仍然拒，且错误信息指出"要同时声明公开源"
    expect(() => resolveServeHost('0.0.0.0')).toThrow(/DALUO_SERVE_PUBLIC_ORIGIN/)
  })
})

describe('isLoopbackHostname', () => {
  it('loopback 主机名（可带端口、可带方括号 IPv6）', () => {
    for (const h of ['127.0.0.1', '127.0.0.1:3000', 'localhost', 'localhost:8080', '[::1]', '[::1]:3000']) {
      expect(isLoopbackHostname(h), h).toBe(true)
    }
  })

  it('★ 其它一律不是（含前缀混淆）', () => {
    for (const h of ['', '0.0.0.0', '127.0.0.1.evil.com', 'localhost.evil.com', '192.168.0.1', 'evil.com:127.0.0.1']) {
      expect(isLoopbackHostname(h), h).toBe(false)
    }
  })

  it('★ `]` 之后只允许空或「:端口」（2026-12-02 对抗审查：`[::1]evil.com` 曾判为 loopback）', () => {
    for (const h of ['[::1]evil.com', '[::1]x', '[::1]@evil.com', '[::1]::1', '[::1]:abc', '[::1]:3000:4000']) {
      expect(isLoopbackHostname(h), h).toBe(false)
    }
    for (const h of ['[::1]', '[::1]:3000']) expect(isLoopbackHostname(h), h).toBe(true)
  })
})

describe('evaluateTrust：每个请求都过的围栏', () => {
  const ok = { host: '127.0.0.1:3000' }

  it('本机同源请求放行（无 Origin / 无 Fetch-Metadata 也算）', () => {
    expect(evaluateTrust(ok)).toEqual({ ok: true })
    expect(evaluateTrust({ ...ok, origin: 'http://127.0.0.1:3000' })).toEqual({ ok: true })
    expect(evaluateTrust({ ...ok, secFetchSite: 'same-origin' })).toEqual({ ok: true })
    expect(evaluateTrust({ host: 'localhost:3000' })).toEqual({ ok: true })
  })

  it('★ 同源是**严格**的：主机名/scheme/端口任一不同即拒（2026-09-15 独立自审证伪过旧实现）', () => {
    // 旧实现只比端口（且两端都有端口时才比）→ 下面这些全部被放行。浏览器场景里两端必然一致
    // （页面按哪个地址访问、Host 就是哪个），所以严格比较不会误伤；而宽松比较与「同源」声明不符。
    for (const origin of [
      'http://localhost:3000',        // 主机名不同（同 IP 但不是同源）
      'http://127.0.0.1',             // 缺端口（Host 是 :3000）
      'https://127.0.0.1:3000',       // scheme 不同
      'http://[::1]:3000',            // IPv6 写法不同
      'http://127.0.0.1:3000/',       // 多路径（URL 规范化后 host 相同 → 这条其实应放行，见下）
    ].slice(0, 4)) {
      expect(evaluateTrust({ ...ok, origin }).ok, origin).toBe(false)
    }
    // 对照：完全一致 → 放行（含带路径/尾斜杠的合法 Origin：同源比较只看 scheme+host+port）
    expect(evaluateTrust({ ...ok, origin: 'http://127.0.0.1:3000/' })).toEqual({ ok: true })
    expect(evaluateTrust({ ...ok, origin: 'http://127.0.0.1:3000/some/path' })).toEqual({ ok: true })
    // ★ 回归（2026-09-15 二次自审证伪）：**完全一致的 IPv6** 必须放行——
    // WHATWG `URL.hostname` 对 IPv6 返回带方括号的 `[::1]`，不去括号会与 `::1` 永不相等而误拒。
    expect(evaluateTrust({ host: '[::1]:3000', origin: 'http://[::1]:3000' })).toEqual({ ok: true })
    expect(evaluateTrust({ host: '[::1]', origin: 'http://[::1]' })).toEqual({ ok: true })
    // 但 IPv6 与 IPv4 仍不是同源
    expect(evaluateTrust({ host: '[::1]:3000', origin: 'http://127.0.0.1:3000' }).ok).toBe(false)
  })

  it('★ 缺 Host → 拒', () => {
    const v = evaluateTrust({})
    expect(v).toMatchObject({ ok: false, status: 403 })
  })

  it('★ 非 loopback Host → 拒（rebinding / 外部访问）', () => {
    for (const host of ['evil.com', 'evil.com:3000', '0.0.0.0:3000', '192.168.1.5:3000', '127.0.0.1.evil.com']) {
      const v = evaluateTrust({ host })
      expect(v.ok, host).toBe(false)
    }
  })

  it('★ 跨站 Origin → 拒（同主机不同端口也算跨源）', () => {
    expect(evaluateTrust({ ...ok, origin: 'http://evil.com' }).ok).toBe(false)
    expect(evaluateTrust({ ...ok, origin: 'http://127.0.0.1:4000' }).ok).toBe(false) // 端口不同
    expect(evaluateTrust({ ...ok, origin: 'null' }).ok).toBe(false) // 沙箱 iframe 的 origin
    expect(evaluateTrust({ ...ok, origin: 'not a url' }).ok).toBe(false) // 解析不了 → 不信任
  })

  it('★ Sec-Fetch-Site: cross-site → 拒（浏览器主动声明跨站）', () => {
    expect(evaluateTrust({ ...ok, secFetchSite: 'cross-site' }).ok).toBe(false)
    // 大小写/空白不该成为绕过口
    expect(evaluateTrust({ ...ok, secFetchSite: ' Cross-Site ' }).ok).toBe(false)
  })
})

/**
 * **存活探针豁免**（2026-12-02 下游审查 issue #2，`postmortem/0017`）：编排系统的探活 Host **不带域**
 * （K8s kubelet 直连 Pod IP、Docker healthcheck、反代内部名），`DALUO_SERVE_TRUST_HOST_SUFFIX` 铺不到它
 * ⇒ 判据一把 `/health` 挡在门外，而 `auth: 'public'` 只免认证、不免围栏——存活端点成了空话。
 * `{ok:true}` 不携带任何会话内容，围栏的威胁模型（rebinding）对它无物可失。
 *
 * 三条边界一起钉：①豁免不是默认（不声明 `probe` 照拒）；②**只豁免判据一**——缺 Host /
 * `Sec-Fetch-Site: cross-site` / 非公开源 Origin 照旧；③**本机模式不认**这条豁免（那里 Host 是 rebinding
 * 唯一伪造不了的 header，而探活用 loopback 就够——本机形态逐字不变）。
 */
describe('evaluateTrust：Origin 的严格性（2026-12-02 对抗审查）', () => {
  const 对外 = resolvePublicTrust({ origin: 'https://a.example.com' })!

  it('★ 带 userinfo 的 Origin 一律拒（`https://evil.com@a.example.com` 的 host 也是 a.example.com）', () => {
    for (const origin of ['https://evil.com@a.example.com', 'https://u:p@a.example.com', 'http://x@127.0.0.1:3000']) {
      const v = evaluateTrust({ host: 'a.example.com', origin }, 对外)
      expect(v.ok, origin).toBe(false)
      if (!v.ok) expect(v.reason, origin).toContain('userinfo')
    }
  })

  it('★ 手写策略的后缀漏了前导点 ⇒ 不放行（`endsWith` 会命中 evildemo.corp）', () => {
    // PublicTrustPolicy 是导出类型，嵌入方可手写；形状校验因此要在函数内再校一次，不能只靠 resolvePublicTrust
    const 手写 = { origin: 'https://a.example.com', host: 'a.example.com', hostSuffix: 'demo.corp' }
    expect(hostInPublicAllowlist('evildemo.corp', 手写), '漏点的后缀不该命中').toBe(false)
    expect(hostInPublicAllowlist('demo.corp', 手写)).toBe(false)
    // 合格的后缀照旧生效
    expect(hostInPublicAllowlist('x.demo.corp', { ...手写, hostSuffix: '.demo.corp' })).toBe(true)
  })
})

describe('evaluateTrust：存活探针豁免（options.probe，只在对外模式成立）', () => {
  const 对外 = resolvePublicTrust({ origin: 'https://daluo.example.com' })!
  const kubelet = { host: '10.244.0.7:3000' }

  it('★ 对外模式 + probe：Host 不在允许集也放行（kubelet 形态）', () => {
    expect(evaluateTrust(kubelet, 对外).ok, '不声明 probe ⇒ 判据一照拒（豁免不是默认）').toBe(false)
    expect(evaluateTrust(kubelet, 对外, { probe: true })).toEqual({ ok: true })
    // 公开主机 / loopback 原本就放行，带上 probe 不变
    expect(evaluateTrust({ host: 对外.host }, 对外, { probe: true })).toEqual({ ok: true })
    expect(evaluateTrust({ host: '127.0.0.1:3000' }, 对外, { probe: true })).toEqual({ ok: true })
  })

  it('★ 只豁免判据一：缺 Host / cross-site / 非公开源 Origin 照样拒', () => {
    expect(evaluateTrust({ host: undefined }, 对外, { probe: true }).ok, '缺 Host 仍拒').toBe(false)
    expect(evaluateTrust({ ...kubelet, secFetchSite: 'cross-site' }, 对外, { probe: true }).ok).toBe(false)
    expect(evaluateTrust({ ...kubelet, origin: 'https://evil.com' }, 对外, { probe: true }).ok).toBe(false)
    expect(
      evaluateTrust({ ...kubelet, origin: 'http://127.0.0.1:3000' }, 对外, { probe: true }).ok,
      '对外模式不给 loopback Origin 例外——这条也不因 probe 松动',
    ).toBe(false)
  })

  it('★ 本机模式不认这条豁免（没有策略时 Host 判据一条不让）', () => {
    expect(evaluateTrust(kubelet, undefined, { probe: true }).ok).toBe(false)
    expect(evaluateTrust(kubelet, undefined).ok).toBe(false)
  })
})

describe('会话 cookie：签名、过期、篡改', () => {
  const SECRET = 'k'.repeat(64)
  const SID = 'sid-abc'
  const NOW = 1_700_000_000_000

  it('往返：签出来的 cookie 能验过', () => {
    const cookie = signSession(SECRET, SID, NOW)
    expect(verifySession(SECRET, cookie, NOW)).toBe(true)
    expect(verifySession(SECRET, cookie, NOW + DEFAULT_SESSION_TTL_MS - 1000)).toBe(true)
  })

  it('★ 过期即失效', () => {
    const cookie = signSession(SECRET, SID, NOW, 1000)
    expect(verifySession(SECRET, cookie, NOW + 1001)).toBe(false)
  })

  it('★ 篡改（改 sid / 改 exp / 改签名）都失败', () => {
    const cookie = signSession(SECRET, SID, NOW)
    const [sid, exp, sig] = cookie.split('.') as [string, string, string]
    expect(verifySession(SECRET, `${sid}x.${exp}.${sig}`, NOW)).toBe(false)
    expect(verifySession(SECRET, `${sid}.${Number(exp) + 60_000}.${sig}`, NOW)).toBe(false)
    expect(verifySession(SECRET, `${sid}.${exp}.${sig.slice(0, -2)}00`, NOW)).toBe(false)
  })

  it('★ 换 secret（另一个进程的 launch token）验不过', () => {
    const cookie = signSession(SECRET, SID, NOW)
    expect(verifySession('x'.repeat(64), cookie, NOW)).toBe(false)
  })

  it('★ 畸形输入不抛异常（长度不同、段数不对、空值）——只返回 false', () => {
    for (const bad of [undefined, '', 'a', 'a.b', 'a.b.c.d', '..', `${SID}.`, `.${NOW}`]) {
      expect(() => verifySession(SECRET, bad as string, NOW)).not.toThrow()
      expect(verifySession(SECRET, bad as string, NOW), String(bad)).toBe(false)
    }
  })
})

describe('parseCookies', () => {
  it('多 cookie、带空白、值里有 = 都能解析', () => {
    expect(parseCookies('a=1; b=2')).toEqual({ a: '1', b: '2' })
    expect(parseCookies('daluo_session=x.y.z; other=1')).toMatchObject({ daluo_session: 'x.y.z' })
    expect(parseCookies('t=a=b; u=2')).toMatchObject({ t: 'a=b' })
    expect(parseCookies(undefined)).toEqual({})
    expect(parseCookies('')).toEqual({})
  })
})
