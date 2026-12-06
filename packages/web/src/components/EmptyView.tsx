import { useRef, useState } from 'react'

import { suggestions } from '../data.ts'
import { Composer, type ComposerHandle } from './Composer.tsx'
import { AttachmentDropOverlay, useFileDrop } from './AttachmentDrop.tsx'
import { EnvBar } from './EnvBar.tsx'
import { KeyHints } from './KeyHints.tsx'
import { TopBar, type 顶栏视图 } from './TopBar.tsx'

interface EmptyViewProps {
  readonly onToggleTheme: () => void
  /** 顶栏分段控件的当前视图（决策 103，与右栏开关同源）；不给就不画分段控件。 */
  readonly view?: 顶栏视图
  readonly onView?: (next: 顶栏视图) => void
  /** 第三个参数是**新会话首轮的计划模式**（undefined = 没碰过，沿用服务端默认/auto）。 */
  readonly onSend: (text: string, images?: readonly { readonly path: string }[], planMode?: boolean) => void
}

/** 新建会话（空态）：层天字标 + 标题 + 输入卡 + 环境条 + 建议卡。 */
export function EmptyView({ onToggleTheme, onSend, view, onView }: EmptyViewProps) {
  const [draft, setDraft] = useState('')
  /** 空态计划模式：三态（undefined = 没动过 / true 开 / false 显式关），发送时随 `/chat` 一起给。 */
  const [计划模式, set计划模式] = useState<boolean | undefined>(undefined)
  // 空态也接拖拽：整个中列都是投递区，文件交给输入卡。
  const composerRef = useRef<ComposerHandle>(null)
  const drop = useFileDrop(
    (files) => { composerRef.current?.addFiles(files) },
    // 桌面载体能拿到真实路径 ⇒ 插路径（不复制文件）；浏览器载体走不到这里（桥为 null）
    (paths) => { composerRef.current?.addPaths(paths) },
  )

  /** 收到的是输入卡已并好引用/附件的正文（`composePrompt` 的结果）；图随 `images` 单独给（模块 17）。 */
  const send = (text: string, images?: readonly { readonly path: string }[]): void => {
    const body = text.trim()
    if (body === '') return
    onSend(body, images, 计划模式)
    setDraft('')
  }

  return (
    <div className="view" style={{ display: 'flex' }} {...drop.handlers}>
      <TopBar
        {...(view === undefined ? {} : { view })}
        {...(onView === undefined ? {} : { onView })}
        onToggleTheme={onToggleTheme}
      />

      <div className="empty-body">
        <div className="empty-wrap">
          <div className="empty-inner">
            <div className="empty-hero">
              <pre className="empty-mark">
                {'      '}
                <span className="star">✦</span>
                {'\n  ╭───────╮\n  │ · '}
                <span className="star">◆</span>
                {' · │\n╭─┴───────┴─╮\n│ ·  '}
                <span className="star">✦</span>
                {'  · '}
                <span className="star">✦</span>
                {' │\n╰───────────╯'}
              </pre>
              <h1 className="empty-title">有什么可以帮你的？</h1>
              <p className="empty-sub">说一句话就开始</p>
            </div>

            <Composer
              ref={composerRef}
              value={draft}
              onChange={setDraft}
              contextLabel="ctx 0%"
              onSend={send}
              empty
              planMode={计划模式 === true}
              onTogglePlan={() => { set计划模式((当前) => 当前 === true ? false : true) }}
            />

            <EnvBar rightText="事件流已连接" />

            <div className="suggestions">
              {suggestions.map((item) => (
                <button
                  className="sugg"
                  key={item.title}
                  onClick={() => {
                    setDraft(item.prompt)
                  }}
                >
                  <span className="ico">{item.icon}</span>
                  <span>
                    <span className="t">{item.title}</span>
                    <span className="d">{item.desc}</span>
                  </span>
                </button>
              ))}
            </div>

            <div className="empty-foot">
              <KeyHints />
            </div>
          </div>
        </div>
      </div>
      {drop.dragging ? <AttachmentDropOverlay /> : null}
    </div>
  )
}
