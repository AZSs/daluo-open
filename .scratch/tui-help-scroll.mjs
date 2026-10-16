// scratch：判定「连按 ↑ 无效」的机理 —— 是 (a) 闭包旧值被覆盖，还是 (b) ink 把合并字节块只解成一次按键。
// 用法：node .scratch/tui-help-scroll.mjs
import { spawn } from 'node-pty'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
const CLI = join(ROOT, 'packages/cli/src/run.ts')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const cwd = await mkdtemp(join(tmpdir(), 'scratch-help-'))
const home = await mkdtemp(join(tmpdir(), 'scratch-home-'))
await mkdir(join(home, '.config'), { recursive: true })

const t = spawn(process.execPath, [CLI, 'tui', '--trust'], {
  name: 'xterm-256color', cols: 110, rows: 16, cwd,
  env: { PATH: process.env.PATH, HOME: home, TERM: 'xterm-256color', XDG_CONFIG_HOME: join(home, '.config'),
    DALUO_LLM_BASE_URL: 'http://127.0.0.1:1/v1', DALUO_LLM_API_KEY: 'k', DALUO_LLM_MODEL: 'm' },
})
let out = ''
t.onData((d) => { out += d })
const 末帧 = () => out.slice(out.lastIndexOf('\x1b[?2026h')).replace(/\u001b\[[0-9;]*m/g, '')
const 状态 = () => 末帧().split('\n').find((l) => l.includes('键位与命令')) ?? '(没有状态行)'

await sleep(3000)
t.write('?')
await sleep(400)
console.log('开着面板:', 状态())
t.write('\x1b[6~') // PgDn
await sleep(400)
console.log('PgDn 之后:', 状态())

// (A) 5 次 ↑，每次之间留 80ms（模拟人手速）
for (let i = 0; i < 5; i++) { t.write('\x1b[A'); await sleep(80) }
await sleep(300)
console.log('A 慢按 5 次 ↑:', 状态())

// (B) 5 次 ↑ 一口气写进去（同一个 tick）
for (let i = 0; i < 5; i++) t.write('\x1b[A')
await sleep(400)
console.log('B 连按 5 次 ↑（一口气）:', 状态())

t.kill()
await rm(cwd, { recursive: true, force: true })
await rm(home, { recursive: true, force: true })
await writeFile('/dev/null', '').catch(() => {})
