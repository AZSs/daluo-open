import { useState } from 'react'

import { planSteps } from '../data.ts'

interface ThreadProps {
  readonly extraUser: readonly string[]
}

/** 会话流（原型静态样例）：目标条 / 用户行 / 思考 / 计划 / 工具行 / 终端 / 审批 / 动作行。 */
export function Thread({ extraUser }: ThreadProps) {
  const [thinkingOpen, setThinkingOpen] = useState(false)

  return (
    <>
      <div className="goal-strip">
        <span className="tag g">◆ 目标</span>
        <span className="txt">把 dsh 的 Web 前端按模块搬进大罗，只换功能层</span>
        <span className="right">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M20 6 9 17l-5-5" />
          </svg>
          3 / 12 步
        </span>
      </div>

      <div className="turn user-turn">
        <div>
          <div className="user-bubble">
            <span className="u-mark">❯</span>
            先给我看主页面：左栏会话、中列对话、右边一个可收起的文件/终端面板。留出目标条和输入卡的位置。
          </div>
          <div className="user-meta">
            <span>10:24</span>
            <span>·</span>
            <span>已编辑</span>
          </div>
        </div>
      </div>

      <div className="turn">
        <div className="ai">
          <div className="ai-avatar g">●</div>
          <div className="ai-body">
            <div className="ai-head">
              <span className="ai-name">大罗</span>
              <span className="ai-model">deepseek-v4 · 1M 上下文</span>
              <span className="ai-time">10:24</span>
            </div>

            <button className="disclosure" aria-expanded={thinkingOpen} onClick={() => setThinkingOpen((open) => !open)}>
              <span className="g g-accent">✻</span>
              思考 12 秒
              <span className="chev">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="m9 6 6 6-6 6" />
                </svg>
              </span>
            </button>
            <div className={thinkingOpen ? 'disclosure-body open' : 'disclosure-body'}>
              <p>用户要的是「主页面原型」而不是完整应用：先定三栏骨架（会话列表 / 对话 / 可收起面板），再定输入卡与目标条位置。</p>
              <p>参考 dsh 的比例：侧栏 272，中列内容宽 812，右栏 320；输入卡浮在底部、圆角 24，目标条放在对话流顶部而非输入框上方。</p>
            </div>

            <div className="prose">
              <p>
                好，先给一版静态原型：三栏骨架 + 目标条 + 输入卡 + 右侧文件/终端面板（可收起）。配色按 dsh 的中性灰，主色只用在「运行中 / 选中」这类状态上。
              </p>
            </div>

            <div className="plan">
              <div className="plan-head">
                <span className="g">◆</span>
                执行计划
                <span className="badge chip">2 / 4</span>
              </div>
              <ul className="plan-list">
                {planSteps.map((step) => (
                  <li key={step.text} className={step.state === 'done' ? 'done' : step.state === 'doing' ? 'doing' : undefined}>
                    <span className={step.state === 'doing' ? 'tick g g-accent' : 'tick g'}>{step.state === 'done' ? '✓' : step.state === 'doing' ? '◌' : ''}</span>
                    {step.text}
                    <span className="step-note">{step.note}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="tool-row">
              <span className="ic g g-ok">✓</span>
              <span className="name">读取</span>
              <span className="target">packages/server/src/web.ts</span>
              <span className="state">0.8s</span>
            </div>
            <div className="tool-row">
              <span className="ic g g-run">◌</span>
              <span className="name">运行</span>
              <span className="target">npm run typecheck</span>
              <span className="state">进行中</span>
            </div>

            <div className="terminal">
              <div className="bar">
                <span className="g">·</span> zsh · 大罗工作区
              </div>
              <pre>
                <span className="dim">$</span> npm run typecheck{'\n'}
                <span className="ok">✓</span> 0 errors (187 files, 2.4s){'\n'}
                <span className="dim">$</span> npm run check:gates{'\n'}
                <span className="ok">✓</span> 13/13 gates green
              </pre>
            </div>

            <div className="approval">
              <div className="row1">
                <span className="g g-warn" style={{ fontSize: '15px' }}>
                  !
                </span>
                需要你确认 <span className="warn">·</span> <span style={{ fontWeight: 500, color: 'var(--text-2)' }}>写操作</span>
              </div>
              <p>
                准备删除临时产物目录并重建：<code>rm -rf .scratch/web-prototype/out && npm run build</code>
              </p>
              <div className="actions">
                <button className="btn">拒绝</button>
                <button className="btn danger">本次跳过</button>
                <button className="btn primary">允许执行</button>
              </div>
            </div>

            <div className="prose">
              <p>原型先出骨架。你看三栏比例、目标条位置、输入卡的形状；哪里不对我按你的意见改，之后再把真实数据接进来。</p>
            </div>

            <div className="ai-actions">
              <button className="g" title="复制">
                复制
              </button>
              <button className="g" title="重试">
                ↻ 重试
              </button>
              <span className="sep" />
              <span className="hint">12.4k tokens · 12s</span>
            </div>
          </div>
        </div>
      </div>

      {extraUser.map((text, index) => (
        <div className="turn user-turn" key={`${text}-${String(index)}`}>
          <div>
            <div className="user-bubble">
              <span className="u-mark">❯</span>
              {text}
            </div>
            <div className="user-meta">
              <span>刚刚</span>
            </div>
          </div>
        </div>
      ))}
    </>
  )
}
