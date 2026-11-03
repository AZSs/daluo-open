import { useState } from 'react'

import { fileTree } from '../data.ts'

type DockTab = 'files' | 'term' | 'diff'

interface DockProps {
  readonly onCollapse: () => void
}

const tabs: readonly { id: DockTab; label: string }[] = [
  { id: 'files', label: '文件' },
  { id: 'term', label: '终端' },
  { id: 'diff', label: '改动' },
]

function FileTree() {
  return (
    <div className="tree">
      {fileTree.map((node) =>
        node.kind === 'dir' ? (
          <div className="item dir" key={node.name} style={{ paddingLeft: `${String(8 + node.depth * 16)}px` }}>
            {node.depth === 0 ? (
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="m6 9 6 6 6-6" />
              </svg>
            ) : (
              <svg className="ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
                <path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
              </svg>
            )}
            {node.name}
          </div>
        ) : (
          <div className={node.selected === true ? 'item sel' : 'item'} key={node.name} style={{ paddingLeft: `${String(8 + node.depth * 16)}px` }}>
            <svg className="ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
              <path d="M14 2v6h6" />
            </svg>
            {node.name}
            {node.tag === undefined ? null : <span className="tag">{node.tag}</span>}
          </div>
        ),
      )}
    </div>
  )
}

/** 右栏：文件 / 终端 / 改动 三 tab + 底部事件流状态。 */
export function Dock({ onCollapse }: DockProps) {
  const [tab, setTab] = useState<DockTab>('files')

  return (
    <aside className="dock">
      <div className="dock-tabs">
        {tabs.map((item) => (
          <button key={item.id} className={tab === item.id ? 'dock-tab active' : 'dock-tab'} onClick={() => setTab(item.id)}>
            {item.label}
          </button>
        ))}
        <span className="grow" />
        <button className="icon-btn" title="收起面板" aria-label="收起面板" onClick={onCollapse}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <path d="M15 4v16" />
          </svg>
        </button>
      </div>

      {tab === 'files' ? (
        <div className="dock-body">
          <FileTree />
        </div>
      ) : null}

      {tab === 'term' ? (
        <div className="dock-body">
          <div className="mini-tabs">
            <button className="mini-tab active">zsh</button>
            <button className="mini-tab">typecheck</button>
            <button className="mini-tab">gates</button>
          </div>
          <div className="terminal" style={{ margin: 0 }}>
            <div className="bar">zsh · daluo</div>
            <pre>
              <span className="dim">$</span> npm run typecheck{'\n'}
              <span className="ok">✓</span> passed{'\n'}
              <span className="dim">$</span> npm run check:gates{'\n'}
              <span className="ok">✓</span> 13/13 green{'\n'}
              <span className="dim">$</span> <span style={{ color: 'var(--text)' }}>▌</span>
            </pre>
          </div>
        </div>
      ) : null}

      {tab === 'diff' ? (
        <div className="dock-body">
          <div className="dock-empty">
            本轮改动：
            <br />+ 3 files · − 1 file
            <br />
            <br />
            接入事件流后再显示 diff。
          </div>
        </div>
      ) : null}

      <div className="dock-footer">
        <span className="status-line">
          <span style={{ width: '6px', height: '6px', borderRadius: '50%', background: 'var(--green)', display: 'inline-block' }} />
          事件流已连接
        </span>
        <span style={{ marginLeft: 'auto' }}>seq · 1,284</span>
      </div>
    </aside>
  )
}
