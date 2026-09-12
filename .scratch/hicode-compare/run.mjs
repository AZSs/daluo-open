/**
 * 启动 daluo 做 hicode-sandbox 双仓选型分析（scratch 启动器，不含任何凭证）。
 * 凭证由调用方经环境变量注入：DALUO_LLM_BASE_URL / DALUO_LLM_API_KEY / DALUO_LLM_MODEL。
 */
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'

// 提示词文件可经 argv[2] 覆盖（缺省 = hicode 双仓选型那一轮）
const PROMPT_FILE = process.argv[2] ?? 'D:/DesktopProjects/Nodejs/daluo/.scratch/hicode-compare/prompt.md'
const RUN_TS = 'D:/DesktopProjects/Nodejs/daluo/packages/cli/src/run.ts'
const CWD = 'D:/DesktopProjects/Nodejs'
const MAX_MS = 30 * 60 * 1000

const prompt = readFileSync(PROMPT_FILE, 'utf8')
// 注意：run.ts 是**总入口**（bin），第一个参数是子命令，故必须显式给 'run'
const child = spawn(process.execPath, [RUN_TS, 'run', prompt, '--trust', '--stream'], {
  cwd: CWD,
  stdio: 'inherit',
  env: process.env,
})

const killer = setTimeout(() => {
  console.error(`\n[launcher] 超过 ${MAX_MS / 60000} 分钟，终止 daluo`)
  child.kill('SIGKILL')
}, MAX_MS)

child.on('exit', (code, signal) => {
  clearTimeout(killer)
  console.log(`\n[launcher] daluo 退出：code=${String(code)} signal=${String(signal)}`)
  process.exit(code ?? 1)
})
