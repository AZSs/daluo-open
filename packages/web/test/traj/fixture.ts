/**
 * 轨迹判据的共享素材：一份**逐字对服务端回包形状**的投影（`buildTrajectory` 的 `{preamble, turns}`）。
 *
 * 刻意构造多类格子：preamble 元数据 / 回合元数据 / step 内的 assistant 与工具往返 /
 * 子代理（子调用）/ 无摘录也无时长的兜底事件——拍平顺序、位置列、耗时列、徽章映射都靠它覆盖。
 */
import type { Trajectory } from '../../src/traj/model.ts'

/** 一格的时间戳（固定值：判据不依赖时钟；`spec/trajectory.md` 判据 1 的确定性要求）。 */
const T = '2026-11-02T00:00:00.000Z'

export function 示例轨迹(): Trajectory {
  return {
    preamble: [
      { kind: 'goal', fromSeq: 1, toSeq: 1, ref: '', label: '目标：修 502', ts: T, durationMs: null, tokens: null },
    ],
    turns: [
      {
        fromSeq: 2,
        toSeq: 9,
        cells: [
          { kind: 'user', fromSeq: 2, toSeq: 2, ref: '', label: '把 502 修了', ts: T, durationMs: null, tokens: null },
          { kind: 'compaction', fromSeq: 3, toSeq: 3, ref: '', label: '压缩了上下文', ts: T, durationMs: null, tokens: null },
        ],
        steps: [
          {
            fromSeq: 4,
            toSeq: 7,
            cells: [
              {
                kind: 'assistant-text',
                fromSeq: 4,
                toSeq: 4,
                ref: '',
                label: '我先看日志',
                ts: T,
                durationMs: 1500,
                tokens: null,
              },
              {
                kind: 'tool-call',
                fromSeq: 5,
                toSeq: 6,
                ref: 'call-1',
                label: 'bash: tail -n 50 server.log',
                ts: T,
                durationMs: 900,
                tokens: null,
              },
            ],
          },
          {
            fromSeq: 8,
            toSeq: 9,
            cells: [
              {
                kind: 'subagent',
                fromSeq: 8,
                toSeq: 8,
                ref: 'agent-1',
                label: '子代理：跑测试',
                ts: T,
                durationMs: 12000,
                tokens: null,
              },
              { kind: 'event', fromSeq: 9, toSeq: 9, ref: '', label: '', ts: '', durationMs: null, tokens: null },
            ],
          },
        ],
      },
    ],
  }
}

/** 空投影（只有 `session/created` 那种会话）：`{preamble: [], turns: []}`。 */
export function 空轨迹(): Trajectory {
  return { preamble: [], turns: [] }
}
