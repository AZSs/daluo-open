/**
 * `daluo ports`（`spec/ports.md`，`G2-45`）：这台机器在听哪些端口 / 哪些**属于这个工作区**。
 *
 * 与 `daluo doctor` / `daluo log` 同档：**本地只读、不需要 LLM 凭证**（故在 `run.ts` 里放在目录信任与
 * 凭证引导之前）。模型也能通过 bash 直接调它 —— 「我刚起的那个服务在哪个端口」从此是一条命令，
 * 不必去啃可能被截断的命令输出。
 *
 * 三条口径（与 `spec/ports.md` 一致）：
 * ① 归属靠**进程树**（孤儿账本记过的 pid ∪ 子孙），不靠端口号或进程名；
 * ② 基线**固定为首次快照**（`<cwd>/.daluo/ports-baseline.json`），之后只把基线里没有的标「新出现」；
 * ③ 采不到就**如实说**（`lsof` 缺失 / win32），不假装「没有监听」。
 *
 * `--set-baseline` 是这条命令里**唯一**会写盘的动作（显式「现在这一幕算基线」）。
 */
import {
  去重监听项, 标归属, 标新增, 我方进程树, 读监听端口, 读基线, 写基线, type 带归属的监听项,
} from '@daluo/core/internal'

export interface PortsIo {
  out: (line: string) => void
  err: (line: string) => void
}

export interface PortsOptions {
  cwd: string
  json?: boolean
  setBaseline?: boolean
  /** 测试注入（真实现是 `读监听端口`）。 */
  采?: () => ReturnType<typeof 读监听端口>
}

export interface PortsResult {
  exitCode: number
  /** `--json` 时的机器可读报告（非 json 模式为 undefined）。 */
  json?: unknown
}

/** 排序：本仓的在前、新的在前、端口小的在前（人读时最先看到的是「我刚起的那个」）。 */
function 排(项s: 带归属的监听项[]): 带归属的监听项[] {
  return [...项s].sort((a, b) => {
    const 组 = (x: 带归属的监听项): number => (x.归属 === '本仓' ? 0 : 1) * 2 + (x.新增 === false ? 1 : 0)
    return 组(a) - 组(b) || a.端口 - b.端口 || (a.地址 < b.地址 ? -1 : a.地址 > b.地址 ? 1 : 0)
  })
}

export async function runPortsCommand(args: readonly string[], io: PortsIo, opts: PortsOptions): Promise<number> {
  const 要JSON = opts.json === true || args.includes('--json')
  const 定基线 = opts.setBaseline === true || args.includes('--set-baseline')
  const 采 = (opts.采 ?? 读监听端口)()
  if ('不可用' in 采) {
    // 采不到**如实说**并给非零退出码：这不是「没有监听」，是「这条路走不通」
    io.err(`daluo ports: 采不到监听端口 —— ${采.不可用}`)
    return 1
  }
  // 采集器已去重；这里再收一次，防注入/未来采集器把 IPv4/IPv6 双栈行原样带进来。
  const 标好: 带归属的监听项[] = 标归属(去重监听项(采.项s), 我方进程树(opts.cwd))
  const 基线 = 读基线(opts.cwd)
  const 全: 带归属的监听项[] = 标新增(标好, 基线)

  if (定基线) {
    const 基线条数 = await 写基线(opts.cwd, 全.map(({ 地址, 端口 }) => ({ 地址, 端口 })))
    io.out(`已把当前 ${基线条数} 个监听端口定为基线（${基线 === undefined ? '首次' : '覆盖原有'}）：之后只标「新出现」的那个）`)
    return 0
  }
  const 本仓 = 全.filter((x) => x.归属 === '本仓')
  const 新 = 全.filter((x) => x.归属 === '别处' && x.新增 === true)
  if (要JSON) {
    const 报告 = {
      本仓: 本仓.map((x) => ({ 端口: x.端口, 地址: x.地址, pid: x.pid, 命令: x.命令, ...(x.新增 === true ? { 新出现: true } : {}) })),
      新出现: 新.map((x) => ({ 端口: x.端口, 地址: x.地址, pid: x.pid, 命令: x.命令 })),
      基线: 基线 === undefined ? '（还没有基线：这条命令第一次跑；用 --set-baseline 定它）' : `${基线.项s.length} 条`,
    }
    io.out(JSON.stringify(报告, null, 2))
    return 0
  }
  if (本仓.length === 0 && 新.length === 0) {
    io.out(基线 === undefined
      ? '没有属于这个工作区的监听端口（也还没有基线 —— 用 `daluo ports --set-baseline` 把当前这一幕定下来）'
      : '没有属于这个工作区的监听端口，也没有基线之外的新端口')
    return 0
  }
  if (基线 === undefined) {
    io.out(`（还没有基线：下面这 ${新.length} 条全算「新出现」；用 \`daluo ports --set-baseline\` 把现在这一幕定下来，之后只看新增）`)
  }
  if (本仓.length > 0) {
    io.out(`属于这个工作区的监听端口（${本仓.length}）：`)
    for (const x of 本仓) io.out(`  ${x.端口}\t${x.地址}\tpid ${x.pid}\t${x.命令}${x.新增 === true ? '\t（新出现）' : ''}`)
  } else {
    io.out('属于这个工作区的监听端口：无（下面这些是基线之外新出现的，但不属于本仓）')
  }
  if (新.length > 0) {
    io.out(`基线之外新出现（不属于本仓，别按端口盲认；${新.length}）：`)
    for (const x of 排(新)) io.out(`  ${x.端口}\t${x.地址}\tpid ${x.pid}\t${x.命令}`)
  }
  return 0
}
