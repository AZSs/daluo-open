/**
 * 真 pty 冒烟：`/` 命令与补全（刀9）。**scratch**。
 * 用法：node .scratch/tui-slash-smoke.mjs
 */
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const require = createRequire(import.meta.url)
const pty = require('node-pty')
const ROOT = resolve(import.meta.dirname, '..')
const CLI = join(ROOT, 'packages', 'cli', 'src', 'run.ts')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function startMock(mode, recordFile) {
  const script = join(ROOT, 'packages', 'cli', 'test', 'fixtures', 'mock-llm.mjs')
  const child = spawn(process.execPath, [script, mode], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, ...(recordFile ? { MOCK_LLM_RECORD: recordFile } : {}) },
  })
  const port = await new Promise((res, rej) => {
    let buf = ''
    const t = setTimeout(() => rej(new Error(`mock-llm 未就绪：${buf}`)), 10_000)
    child.stdout.on('data', (c) => {
      buf += c.toString()
      const m = /http:\/\/127\.0\.0\.1:(\d+)/.exec(buf)
      if (m) { clearTimeout(t); res(Number(m[1])) }
    })
    child.on('exit', (code) => rej(new Error(`mock-llm 提前退出 code=${code}`)))
  })
  return { port, close: () => { child.kill() } }
}

async function main() {
  const cwd = await mkdtemp(join(tmpdir(), 'daluo-slash-'))
  const home = await mkdtemp(join(tmpdir(), 'daluo-slash-home-'))
  const record = join(cwd, 'rec.jsonl')
  writeFileSync(record, '')
  const mock = await startMock('text', record)
  const term = pty.spawn(process.execPath, [CLI, 'tui', '--trust'], {
    name: 'xterm-256color', cols: 110, rows: 32, cwd,
    env: {
      PATH: process.env.PATH, HOME: home, TERM: 'xterm-256color',
      DALUO_LLM_BASE_URL: `http://127.0.0.1:${mock.port}/v1`,
      DALUO_LLM_API_KEY: 'k', DALUO_LLM_MODEL: 'm',
    },
  })
  let out = ''
  let exited = null
  term.onData((d) => { out += d })
  term.onExit(({ exitCode }) => { exited = exitCode })
  const waitFor = async (pred, ms, label) => {
    const t0 = Date.now()
    while (Date.now() - t0 < ms) { if (pred()) return true; await sleep(50) }
    throw new Error(`等不到「${label}」；尾部：\n${JSON.stringify(out.slice(-700))}`)
  }
  const 请求数 = () => readFileSync(record, 'utf8').trim().split('\n').filter(Boolean).length
  /**
   * **末帧**：alt screen 下屏是不断重画的，累积字节流里留着所有历史帧——
   * 拿 `out` 直接 `includes` 等于「历史上出现过」，会把已经不在屏上的东西算成还在。
   * ink 每帧以 `\x1b[?2026h` 起、`\x1b[?2026l` 止，故取最后一个起点之后的内容。
   */
  const 末帧 = () => out.slice(out.lastIndexOf('\x1b[?2026h'))

  try {
    await waitFor(() => out.includes('daluo TUI ·'), 30_000, '面板渲染')

    // ① 敲 `/` → 全表弹出来
    term.write('/')
    await waitFor(() => out.includes('/clear'), 5_000, '全表补全')
    console.log('✓ 敲 `/` 即弹补全：', out.includes('/help'), out.includes('/status'), out.includes('/exit'))

    // ② 继续打字过滤
    term.write('st')
    await sleep(300)
    console.log(`✓ 输入 /st 后收窄到 status（末帧里已无 clear/help）：${!/\/clear|\/help/.test(末帧())}`)

    // ③ 前缀优先：`/e` → exit 在上、clear/help 在下
    term.write('\x7f\x7f') // 从 '/st' 退两格 → '/'
    await sleep(200)
    term.write('e')
    await sleep(300)
    const f3 = 末帧()
    console.log('✓ `/e` 同时列出 exit 与 clear（前缀命中优先）：', f3.includes('/exit') && f3.includes('/clear'))
    console.log(`  exit 排在 clear 之前：${f3.indexOf('/exit') < f3.indexOf('/clear')}`)

    // ④ Tab 采纳 → 提交 → 命令执行（不进模型）
    term.write('\x7f') // 从 '/e' 退一格 → '/'
    await sleep(200)
    term.write('he')
    await sleep(250)
    console.log(`  输入为 /he（补全列表开着）：${末帧().includes('/help')}`)
    const 提交前请求数 = 请求数()
    term.write('\x09') // Tab 采纳 → '/help'
    await sleep(350)
    console.log(`  Tab 采纳后输入框变成 /help：${/> \S*\/help/.test(末帧().replace(/\u001b\[[0-9;]*m/g, ''))}`)
    console.log('  采纳后列表收起（不再画说明列）：', !/— 键位与命令一览/.test(末帧()))
    term.write('\r')
    await waitFor(() => 末帧().includes('[系统] 命令：'), 5_000, '/help 输出')
    console.log('✓ /help 落地：命令表与键位都在屏上：', /\/status/.test(末帧()) && /Ctrl\+C/.test(末帧()))
    console.log(`  ★ 命令没走 LLM（mock 请求数 ${提交前请求数} → ${请求数()}）：${请求数() === 提交前请求数}`)
    console.log(`  未把斜杠文本当 prompt：${!末帧().includes('你> /help')}`)

    // ⑤ 未知命令 → 出声报错且不进模型
    term.write('/nope')
    await sleep(250)
    term.write('\r')
    await waitFor(() => 末帧().includes('没有 /nope 这条命令'), 5_000, '未知命令报错')
    console.log(`✓ 未知命令出声报错（不静默、不发给模型）：${请求数() === 提交前请求数}`)

    // ⑥ /status 报出会话与日志位置
    term.write('/status')
    await sleep(250)
    term.write('\r')
    await waitFor(() => 末帧().includes('日志：'), 5_000, '/status 输出')
    const f6 = 末帧().replace(/\u001b\[[0-9;]*m/g, '')
    // 注意：绝对路径会被 ink 按终端宽度**硬折行**，所以不能按「一行内有 .jsonl」断言。
    const ok6 = ['模型：', '计划档：', '本会话 token：', '会话：', '日志：', '工作区：'].every((k) => f6.includes(k))
      && /\.daluo\/sessions\/s-/.test(f6.replace(/\r?\n/g, ''))
    console.log(`${ok6 ? '✓' : '✗'} /status 给出模型/计划档/token/会话/日志/工作区：${ok6}`)

    // ⑦ /clear：清屏上条目、不发请求
    const 清前请求数 = 请求数()
    term.write('/clear')
    await sleep(250)
    term.write('\r')
    await sleep(600)
    console.log(`✓ /clear 后屏上不再有旧条目（「命令：」块已消失）：${!末帧().includes('命令：')}`)
    console.log(`  /clear 也没走 LLM：${请求数() === 清前请求数}`)
    const 日志存在 = existsSync(join(cwd, '.daluo', 'sessions'))
    console.log(`  ★ 会话日志仍在（清屏不动真相）：${日志存在}`)

    // ⑧ /exit：收尾退出
    term.write('/exit')
    await sleep(250)
    term.write('\r')
    await waitFor(() => exited !== null, 10_000, '/exit 退出')
    console.log(`✓ /exit 收尾退出，exitCode=${exited}；alt screen 恢复 ×${(out.match(/\x1b\[\?1049l/g) ?? []).length}`)
  } finally {
    try { term.kill() } catch { /* ignore */ }
    mock.close()
    await rm(cwd, { recursive: true, force: true, maxRetries: 5 })
    await rm(home, { recursive: true, force: true, maxRetries: 5 })
  }
}

main().then(() => process.exit(0), (e) => { console.error('✗', e.message); process.exit(1) })
