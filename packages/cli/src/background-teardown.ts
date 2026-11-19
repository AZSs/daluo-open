/**
 * 进程收尾时终止**进程内**后台任务（GitHub issue #48，`spec/bash-background.md` 决策 8）。
 *
 * 为什么要收：后台任务（`bash run_in_background` / 超时转后台）是进程内运行态（进程死即灭、不跨进程
 * 续跑），可它的子进程是 detached + 管道 stdio 起的**活句柄** —— 不收，事件循环就不空，进程会被任意
 * 一条后台命令的 timeout 吊住（实测：`duration_ms=118ms` 的 run 墙钟 **60388ms**）。收尾即终止，
 * 等价于逐个 `task_stop`（`BackgroundRegistry.shutdown()` 里就是同一段 `stop()`）。
 *
 * **只此一处**：`run` / `chat` / `tuiOnce` / `mcp` 的收尾、`serve` 的 `close()`、以及 `run` / `chat` 的
 * Ctrl-C 强退（`process.exit` 会跳过 `finally`）都调它 —— 各写一遍必然有入口漏接（本次自审就翻出
 * `tuiOnce` / `serve` / `mcp` 三个漏点）。
 *
 * `stopped > 0` 才出一声（`out` 缺省 stderr —— 没有尾巴时不吵）。
 */
import { backgroundRegistry, type BackgroundShutdown } from '@daluo/core/internal'

export function 收尾后台任务(out: (message: string) => void = (m) => process.stderr.write(`${m}\n`)): BackgroundShutdown {
  const 读数 = backgroundRegistry().shutdown()
  if (读数.stopped > 0) out(`daluo: 已终止 ${读数.stopped} 个运行中的后台任务（进程内运行态，不跨进程续跑）`)
  return 读数
}
