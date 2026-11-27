import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { 基线路径, 标归属, 标新增, 我方进程树, 读监听端口, 解析lsof, 读基线, 写基线, type 监听项 } from '../../src/agent/ports.ts'
import { 孤儿账本路径 } from '../../src/agent/orphan-reaper.ts'

/**
 * 端口发现（`G2-45`，spec/ports.md）。
 *
 * 判据钉两句纪律：①**归属靠进程树**（只有账本记过的 pid 及其子孙算「本仓」，别的端口再眼熟也算「别处」）；
 * ②**基线固定为首次快照**（基线里有的不标「新出现」——否则满机系统服务会淹掉自己刚起的那一个）。
 */

const dirs: string[] = []
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'daluo-ports-'))
  dirs.push(d)
  mkdirSync(join(d, '.daluo'), { recursive: true })
  return d
}
const 子进程们: number[] = []
afterEach(() => {
  for (const pid of 子进程们) {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      /* 已退 */
    }
  }
  子进程们.length = 0
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
  dirs.length = 0
})

const 样例 = [
  'COMMAND     PID     USER   FD   TYPE             DEVICE SIZE/OFF NODE NAME',
  'rapportd    982 zhangzhi   11u  IPv4 0x92fd19bcba8f193f      0t0  TCP *:60674 (LISTEN)',
  'rapportd    982 zhangzhi   12u  IPv6 0xe35ec3b0b1af0a8a      0t0  TCP *:60674 (LISTEN)',
  'node      4242 zhangzhi   23u  IPv4 0x1111              0t0  TCP 127.0.0.1:5173 (LISTEN)',
  'node      4242 zhangzhi   24u  IPv6 0x2222              0t0  TCP [::1]:5173 (LISTEN)',
  'node      4242 zhangzhi   25u  IPv4 0x3333              0t0  TCP 127.0.0.1:5173->127.0.0.1:51234 (ESTABLISHED)',
  'bash      7777 zhangzhi    9u  IPv4 0x4444              0t0  TCP *:8080 (LISTEN)',
].join('\n')

describe('解析与归属（纯逻辑）', () => {
  it('★ 只认 LISTEN 行；IPv4/IPv6/`*` 三种写法都解析得出（ESTABLISHED 不算监听）', () => {
    const 项s = 解析lsof(样例)
    expect(项s).toEqual<监听项[]>([
      { 命令: 'rapportd', pid: 982, 地址: '*', 端口: 60674 },
      { 命令: 'rapportd', pid: 982, 地址: '*', 端口: 60674 },
      { 命令: 'node', pid: 4242, 地址: '127.0.0.1', 端口: 5173 },
      { 命令: 'node', pid: 4242, 地址: '[::1]', 端口: 5173 },
      { 命令: 'bash', pid: 7777, 地址: '*', 端口: 8080 },
    ])
  })

  it('★ 归属：只有「我们的」集合里的 pid 算本仓；别的再眼熟也是「别处」', () => {
    const 项s = 解析lsof(样例)
    const 标好 = 标归属(项s, new Set([4242]))
    expect(标好.filter((x) => x.归属 === '本仓').map((x) => x.端口)).toEqual([5173, 5173])
    expect(标好.filter((x) => x.归属 === '别处').map((x) => x.pid)).toEqual([982, 982, 7777])
  })

  it('★ 基线差：基线里有的不标「新出现」；端口号相同（地址写法不同）也算老面孔；没基线才全算新', () => {
    const 项s: 监听项[] = [
      { 命令: 'node', pid: 1, 地址: '*', 端口: 5173 },
      { 命令: 'node', pid: 1, 地址: '127.0.0.1', 端口: 6000 },
      { 命令: 'node', pid: 1, 地址: '*', 端口: 9999 },
    ]
    const 标好 = 标归属(项s, new Set())
    // 基线里只有 `127.0.0.1:5173`：①`*:5173` 是同一件事的另一种写法 ⇒ 老面孔；②`127.0.0.1:6000` 真新；③`*:9999` 真新
    const 有基线 = 标新增(标好, { 项s: [{ 地址: '127.0.0.1', 端口: 5173 }] })
    expect(有基线.map((x) => x.新增)).toEqual([false, true, true])
    const 没基线 = 标新增(标好, undefined)
    expect(没基线.every((x) => x.新增 === true), '没基线就全算新（如实，不假装）').toBe(true)
  })

  it('基线的读写：没写过 ⇒ undefined；写过 ⇒ 读得回；坏文件 ⇒ undefined（不假装有）', () => {
    const cwd = tempDir()
    expect(读基线(cwd)).toBeUndefined()
    写基线(cwd, [{ 地址: '*', 端口: 5173 }])
    expect(读基线(cwd)?.项s).toEqual([{ 地址: '*', 端口: 5173 }])
    writeFileSync(基线路径(cwd), '{ 这不是 JSON', 'utf8')
    expect(读基线(cwd)).toBeUndefined()
  })
})

const posix = it.skipIf(process.platform === 'win32')

describe('真采（lsof）', () => {
  posix('★ 账本记过的 pid 的监听端口 ⇒ 本仓；没记过的 ⇒ 别处', async () => {
    const cwd = tempDir()
    // 起两个真监听：一个记进孤儿账本（= 我们起的），一个不记（= 别处）
    const 起监听 = async (): Promise<{ pid: number; 端口: number }> => {
      const 子 = spawn(process.execPath, ['-e', `
        const net = require('node:net');
        const s = net.createServer(() => {});
        s.listen(0, '127.0.0.1', () => process.stdout.write('PORT ' + s.address().port + '\\n'));
      `], { cwd, stdio: ['ignore', 'pipe', 'ignore'] })
      子进程们.push(子.pid!)
      const 端口 = await new Promise<number>((resolve) => {
        let buf = ''
        子.stdout.on('data', (d: Buffer) => {
          buf += String(d)
          const m = /PORT (\d+)/.exec(buf)
          if (m) resolve(Number(m[1]))
        })
      })
      return { pid: 子.pid!, 端口 }
    }
    const 我们的 = await 起监听()
    const 别处 = await 起监听()
    // 只把「我们的」那个记进账本（进程树归属判定的唯一依据）
    writeFileSync(
      孤儿账本路径(cwd),
      `${JSON.stringify({ pid: 我们的.pid, command: 'node -e …', cwd, startedAt: new Date().toISOString() })}\n`,
      'utf8',
    )
    const 采 = 读监听端口()
    expect('项s' in 采, `lsof 采不到：${'不可用' in 采 ? 采.不可用 : ''}`).toBe(true)
    if (!('项s' in 采)) return
    const 标好 = 标归属(采.项s, 我方进程树(cwd))
    const 我们那条 = 标好.find((x) => x.端口 === 我们的.端口)
    const 别处那条 = 标好.find((x) => x.端口 === 别处.端口)
    expect(我们那条?.归属, '账本记过的 ⇒ 本仓').toBe('本仓')
    expect(别处那条?.归属, '没记过的 ⇒ 别处（绝不按端口盲认）').toBe('别处')
  }, 30_000)
})
