/**
 * **带锁的 typecheck**（`G2-56`，`spec/tech-stack.md` 演进节）：`tsc --incremental --tsBuildInfoFile <共享文件>`
 * 是**跨进程共享**的缓存 —— 两条 `tsc` 同时跑会把 buildinfo 交错写坏（下一轮增量反而更慢、甚至读不回来），
 * 而**没有任何一层知道**。这里用 `带锁运行()` 把同一份 buildinfo 上的 typecheck 串起来。
 *
 * 用法与语义：
 *   `node scripts/typecheck.ts [额外给 tsc 的参数…]`
 * - 抢不到锁 ⇒ **等到超时**（缺省 60s，`DALUO_TYPECHECK_LOCK_WAIT_MS` 可调）后**明确报错**（退出码 `3`）
 *   —— 不静默降级成「无锁跑」（那正是这条要防的）；
 * - 陈旧锁（持有者 pid 已死）会被**接管**并出声；
 * - 子进程的退出码/输出**原样透传**（`npm run check` 的链上判据看的就是它）。
 *
 * **边界（如实记）**：锁是**约定** —— 绕过这个脚本直接跑 `tsc` 的进程不受约束。改 `package.json` 的
 * `typecheck` 脚本就是为了让**本仓自己**走这条路；别人手敲 `tsc` 不拦（也不该拦）。
 */
import { spawn } from 'node:child_process'
import { join } from 'node:path'

import { 锁占用错误, 带锁运行 } from '../packages/core/src/workspace/file-lock.ts'

const 仓根 = process.cwd()
const 构建信息 = join(仓根, 'node_modules', '.cache', 'tsbuildinfo')
const 锁文件 = `${构建信息}.lock`

const 等多久 = Number(process.env.DALUO_TYPECHECK_LOCK_WAIT_MS ?? '')
const 上限 = Number.isFinite(等多久) && 等多久 > 0 ? 等多久 : undefined

let 退出码 = 0
try {
  await 带锁运行(
    锁文件,
    () =>
      new Promise<void>((resolve) => {
        // **两个 TS 程序**（spec/web-frontend.md 决策 1）：
        // ①仓根 tsconfig（node 侧：core/cli/server/插件，lib 只有 ESNext）；
        // ②packages/web（浏览器侧：lib 加 DOM、jsx=react-jsx）。
        // 为什么必须分开：DOM lib 一旦进 node 侧程序，会和 @types/node 的 fetch/BodyInit 打架
        // （Buffer 不再是合法 body），实测一开就 5 处报错。两套 lib 只能各管一段。
        const 程序们 = [
          ['tsc', ['--noEmit', '--incremental', '--tsBuildInfoFile', 构建信息, ...process.argv.slice(2)]],
          ['tsc', ['-p', 'packages/web/tsconfig.json', ...process.argv.slice(2)]],
        ]
        let 下标 = 0
        const 跑下一个 = (): void => {
          const 当前 = 程序们[下标]
          下标 += 1
          if (当前 === undefined) {
            resolve()
            return
          }
          const [命令, 参数] = 当前
          const 子 = spawn('npx', [命令, ...参数], { stdio: 'inherit', cwd: 仓根 })
          子.on('close', (code) => {
            if ((code ?? 1) !== 0) {
              退出码 = code ?? 1
              resolve()
              return
            }
            跑下一个()
          })
          子.on('error', (error) => {
            process.stderr.write(`daluo typecheck: 起不来 tsc —— ${error.message}\n`)
            退出码 = 1
            resolve()
          })
        }
        跑下一个()
      }),
    { 说明: `typecheck（${构建信息}）`, ...(上限 !== undefined ? { 等多久毫秒: 上限 } : {}), on接管: (行) => process.stderr.write(`${行}\n`) },
  )
} catch (error) {
  if (error instanceof 锁占用错误) {
    process.stderr.write(`daluo typecheck: ${error.message}\n`)
    process.exit(3)
  }
  throw error
}
process.exit(退出码)
