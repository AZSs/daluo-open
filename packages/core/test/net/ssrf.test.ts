import { describe, expect, it } from 'vitest'

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { isBlockedIp, normalizeHost, assertFetchableUrl } from '../../src/net/ssrf.ts'
import { fetchPublicText } from '../../src/net/fetch.ts'
import { htmlToText } from '../../src/net/html.ts'

/** SSRF 防护纯函数（spec/web-fetch.md）：禁私网/元数据/保留/IPv6 内嵌 v4/主机名黑名单。 */

describe('isBlockedIp', () => {
  it('IPv4 私网/回环/链路本地/元数据/保留段 → true', () => {
    for (const ip of [
      '10.0.0.1', '10.255.255.255',
      '127.0.0.1', '127.1.2.3',
      '169.254.1.1', '169.254.169.254', // 元数据
      '172.16.0.1', '172.31.255.255',
      '192.168.0.1', '192.168.255.255',
      '100.64.0.1', '100.127.255.255', // CGNAT
      '0.0.0.0', '198.18.0.1', '198.51.100.1', '203.0.113.1',
      '224.0.0.1', '255.255.255.255',
    ]) {
      expect(isBlockedIp(ip), ip).toBe(true)
    }
  })

  it('IPv4 公网 → false', () => {
    for (const ip of ['8.8.8.8', '1.1.1.1', '93.184.216.34', '104.16.0.1']) {
      expect(isBlockedIp(ip), ip).toBe(false)
    }
  })

  it('IPv6 回环/ULA/链路本地/组播/未指定 → true', () => {
    for (const ip of ['::1', '::', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'ff02::1']) {
      expect(isBlockedIp(ip), ip).toBe(true)
    }
  })

  it('IPv6 内嵌 v4（v4-mapped/NAT64/6to4）解出内嵌 v4 再判', () => {
    expect(isBlockedIp('::ffff:127.0.0.1')).toBe(true)
    expect(isBlockedIp('::ffff:10.0.0.1')).toBe(true)
    expect(isBlockedIp('64:ff9b::7f00:1')).toBe(true) // NAT64 127.0.0.1
    expect(isBlockedIp('2002:7f00:1::')).toBe(true) // 6to4 127.0.0.1
    expect(isBlockedIp('::ffff:8.8.8.8')).toBe(false) // 内嵌公网 v4
  })

  it('IPv6 公网 → false', () => {
    expect(isBlockedIp('2606:4700:4700::1111')).toBe(false)
  })

  it('非 IP → false（调用方走 DNS 解析路径）', () => {
    expect(isBlockedIp('example.com')).toBe(false)
  })
})

describe('normalizeHost', () => {
  it('小写 + 去尾点', () => {
    expect(normalizeHost('LOCALHOST.')).toBe('localhost')
    expect(normalizeHost('Example.COM')).toBe('example.com')
  })
})

describe('assertFetchableUrl', () => {
  it('http/https 合法；ftp/缺 host 拒绝', () => {
    expect(assertFetchableUrl('https://example.com/x').hostname).toBe('example.com')
    expect(assertFetchableUrl('http://example.com').protocol).toBe('http:')
    expect(() => assertFetchableUrl('ftp://x.com')).toThrow(/http/)
    expect(() => assertFetchableUrl('not-a-url')).toThrow(/非法/)
  })
})

describe('htmlToText', () => {
  it('去 script/style/注释/标签 + 折叠空白 + 解码实体', () => {
    const html = '<html><head><script>var x=1;</script><style>p{}</style></head><body><h1>标题 &amp; 内容</h1><!-- 注释 --><p>a&nbsp;b</p></body></html>'
    expect(htmlToText(html)).toBe('标题 & 内容 a b')
  })
})

/** fetchPublicText 真跑（真 demo HTTP server + allowPrivateHosts 注入——连 localhost 测试必须显式放开）。 */

describe('fetchPublicText（真 demo HTTP server + allowPrivateHosts）', () => {
  it('★ G2-05：真 GBK 响应（charset=gbk）**真解出中文**（此前固定 utf8 ⇒ 乱码）', async () => {
    const http = await import('node:http')
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=gbk' })
      // GBK 的「中文」= D6 D0 CE C4（真字节，不是 utf8 转出来的）
      res.end(Buffer.from([0xd6, 0xd0, 0xce, 0xc4]))
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const port = (server.address() as { port: number }).port
    try {
      const r = await fetchPublicText(`http://127.0.0.1:${port}/gbk`, { allowPrivateHosts: true })
      expect(r.text).toBe('中文')
      expect(r.charset).toBe('gbk')
      expect(r.decodeNote, '解对了就不该带说明').toBeUndefined()
      // 阳性对照：同样的字节按 utf8 解是乱码（证明上面那条不是「碰巧能过」）
      expect(Buffer.from([0xd6, 0xd0, 0xce, 0xc4]).toString('utf8')).not.toBe('中文')
    } finally {
      server.close()
    }
  })

  it('★ G2-05：声明了本机不认识的 charset ⇒ 层里就带出「如实」说明（不许在这一层吞掉）', async () => {
    const http = await import('node:http')
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain; charset=x-not-a-real-charset' })
      res.end('hello')
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const port = (server.address() as { port: number }).port
    try {
      const r = await fetchPublicText(`http://127.0.0.1:${port}/odd`, { allowPrivateHosts: true })
      expect(r.text).toBe('hello')
      expect(r.decodeNote, '说明必须在传输层就带出来（上面那层只负责转给模型）').toContain('不认识')
    } finally {
      server.close()
    }
  })

  it('抓取文本 + 手动重定向逐跳校验', async () => {
    const server = spawn(process.execPath, ['-e', `
      const http = require('node:http');
      const s = http.createServer((req, res) => {
        if (req.url === '/redir') { res.writeHead(302, { location: '/final' }); res.end(); return; }
        res.writeHead(200, { 'content-type': 'text/plain' }); res.end('via-redirect-ok');
      });
      s.listen(0, '127.0.0.1', () => process.stdout.write('READY ' + s.address().port + '\\n'));
    `]) as ChildProcessWithoutNullStreams
    const children: ChildProcessWithoutNullStreams[] = []
    children.push(server)
    const url = await new Promise<string>((resolve) => {
      let buf = ''
      server.stdout.on('data', (d: Buffer) => {
        buf += String(d)
        const m = /READY (\d+)/.exec(buf)
        if (m) resolve(`http://127.0.0.1:${m[1]}`)
      })
    })
    const r = await fetchPublicText(`${url}/redir`, { allowPrivateHosts: true })
    expect(r.text).toBe('via-redirect-ok')
    expect(r.status).toBe(200)
    server.kill()
  })

  it('默认（不 allowPrivateHosts）抓 localhost → SSRF 拦截', async () => {
    await expect(fetchPublicText('http://127.0.0.1:8080/x')).rejects.toThrow(/SSRF|私网/)
  })
})
