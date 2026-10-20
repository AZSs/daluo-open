/**
 * 后台子代理的**常驻读数**（刀73b）：状态栏「还有几个在跑」与 `/status` 一条一行的数据源。
 *
 * **为什么是轮询而不是订阅**：registry 是**进程内的运行态**（`spec/async-subagent.md` 的豁免语义，
 * 进程死即灭、不进事件日志），它对 core 之外的唯一事实就是「此刻这个 Map 里谁是 running」。
 * 为它加一条订阅通道，等于把「运行态」抬成一种要维护的生命周期（谁注册、何时退订、泄漏怎么办），
 * 而这里要的只是**半秒一次的一个数字**。轮询的代价是每 500ms 遍历一个小 Map（后台上限 20 条），
 * 换掉的是「后台跑完时那一位的 setState」——这笔账怎么算都划算。
 *
 * **只在真变了才 setState**：不做这层比较，每 500ms 都会重渲染整个 app（消息区、markdown、
 * 状态栏都在里面）——那是一个看得见的卡顿，而读数根本没变。比较用 id 拼的键（同一批 id 就是同一屏）。
 *
 * **挂载即生效**：这一格的意义是「一轮结束了，屏幕静下来了，其实还有东西在跑」——它不能等着
 * 某轮 submit 才被采样（那时用户已经看不到它了）。
 */
import { runningBackgroundSubagents, type RunningSubagentReadout } from '@daluo/core'
import { useEffect, useState } from 'react'

/** 采样间隔（毫秒）。半秒：后台任务的状态变化是「秒级」事件，更快只是白烧 CPU。 */
export const 后台读数间隔 = 500

/**
 * 采样本函数（纯的，测试直接打它）：拉一次当前在跑的后台子代理。
 *
 * `读` 是可注入的（缺省就是 core 那个只读面）：测试里造不出「真跑着的后台子代理」——
 * 那是另一个会话在跑 LLM，得真起进程；而「读数没变就不 setState」这条必须被打红。
 *
 * **缺省参数不能用 `[]` 之类的兜底**：这一格的全部价值就是「真的问到了 core」，
 * 兜底成空数组等于把它变成一个永远不亮、也没有人会发现的装饰。
 */
export function 采后台读数(读: () => readonly RunningSubagentReadout[] = runningBackgroundSubagents): RunningSubagentReadout[] {
  try {
    return [...读()]
  } catch {
    // 读数失败不该让 app 崩：这一格本来就是「多一个信息」，不是一条功能（同 git 分支段的处理）
    return []
  }
}

/** 两个读数是不是同一批（id 顺序也算：状态栏只数个数，顺序无关紧要，但键必须稳定）。 */
export function 同一批读数(a: readonly RunningSubagentReadout[], b: readonly RunningSubagentReadout[]): boolean {
  return a.length === b.length && a.every((x, i) => x.id === b[i]?.id)
}

/** React 侧：跟着后台任务变化自动更新的一份读数（`useSyncExternalStore` 之外的轮询版）。 */
export function use后台读数(间隔: number = 后台读数间隔): readonly RunningSubagentReadout[] {
  const [读数, set读数] = useState<RunningSubagentReadout[]>([])
  useEffect(() => {
    const 采 = (): void => {
      set读数((旧) => {
        const 新 = 采后台读数()
        return 同一批读数(旧, 新) ? 旧 : 新
      })
    }
    采() // 挂载就采一次：否则要等半秒才看见（那半秒正好是「刚发完后在看屏」的半秒）
    const t = setInterval(采, 间隔)
    // `unref`：定时器不该一个人撑住进程（读数是附带的，会话结束进程就该走）
    ;(t as unknown as { unref?: () => void }).unref?.()
    return () => clearInterval(t)
  }, [间隔])
  return 读数
}
