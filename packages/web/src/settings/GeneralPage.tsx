/**
 * 通用设置页（`spec/settings.md` 决策 5）：**每一项背后都有真的会改行为的实现**。
 *
 * 写入口只有一条：`POST /settings`（经 `store.setPref`，以服务端为准、不做乐观更新；失败由
 * store 的提示条如实转出）。主题/字号/缩放落到 CSS 变量是 App 的 `useApplyPrefs` 的事——这里只写偏好，
 * 不自己碰 `document.documentElement`（两处写必然漂）。
 */
import type { ReactNode } from 'react'

import type { Prefs } from '../lib/types.ts'

import {
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  GOAL_MODE_OPTIONS,
  PROCESS_DISPLAY_OPTIONS,
  SCALE_OPTIONS,
  SEND_WHILE_BUSY_OPTIONS,
  THEME_OPTIONS,
  profileLabel,
  segValueOf,
  type SegPrefKey,
} from './pref.ts'
import { SegBox, SetRow } from './parts.tsx'

export interface GeneralPageProps {
  hidden: boolean
  prefs: Prefs
  profile: string | null
  settingsFile: string | null
  onSeg: (key: SegPrefKey, value: string) => void
  onFontStep: (delta: number) => void
  onCopyFile: () => void
}

export function GeneralPage({
  hidden,
  prefs,
  profile,
  settingsFile,
  onSeg,
  onFontStep,
  onCopyFile,
}: GeneralPageProps): ReactNode {
  return (
    <div className="setpage" id="setpage-general" role="tabpanel" aria-labelledby="setnav-general" hidden={hidden}>
      <SetRow label="主题">
        <SegBox id="set-theme" options={THEME_OPTIONS} value={segValueOf('theme', prefs)} onPick={(v) => onSeg('theme', v)} />
      </SetRow>
      <SetRow label="对话字号" desc="只影响对话内容，不动侧栏与头部的密度">
        <span className="setctl">
          <span className="stepper">
            <button
              id="font-dec"
              type="button"
              title="小一点"
              aria-label="小一点"
              disabled={prefs.fontSize <= FONT_SIZE_MIN}
              onClick={() => onFontStep(-1)}
            >
              −
            </button>
            <span className="stepvalue" id="font-val">
              {prefs.fontSize}
            </span>
            <span className="stepunit">px</span>
            <button
              id="font-inc"
              type="button"
              title="大一点"
              aria-label="大一点"
              disabled={prefs.fontSize >= FONT_SIZE_MAX}
              onClick={() => onFontStep(1)}
            >
              ＋
            </button>
          </span>
        </span>
      </SetRow>
      <SetRow
        label="界面缩放"
        desc="整页一起放大（字号、间距、面板宽）——大屏上按设计尺寸画会显得小。自动档只在窗口明显大于设计参照（1280×800）时放大：≥1.5 倍取 150%，≥2 倍取 200%，否则 100%"
      >
        <SegBox id="set-scale" options={SCALE_OPTIONS} value={segValueOf('scale', prefs)} onPick={(v) => onSeg('scale', v)} />
      </SetRow>
      <SetRow label="跑着时发送">
        <SegBox
          id="set-busy"
          options={SEND_WHILE_BUSY_OPTIONS}
          value={segValueOf('sendWhileBusy', prefs)}
          onPick={(v) => onSeg('sendWhileBusy', v)}
        />
      </SetRow>
      <SetRow label="完成回合的过程">
        <SegBox
          id="set-process"
          options={PROCESS_DISPLAY_OPTIONS}
          value={segValueOf('processDisplay', prefs)}
          onPick={(v) => onSeg('processDisplay', v)}
        />
      </SetRow>
      <SetRow
        label="目标模式"
        desc="开了才有「目标」这一步：模型会为目标建条目，并在收尾时显式宣布完成/受阻。缺省关——随便问一句或只探查仓库不该被催着表态"
      >
        <SegBox id="set-goal" options={GOAL_MODE_OPTIONS} value={segValueOf('goalMode', prefs)} onPick={(v) => onSeg('goalMode', v)} />
      </SetRow>
      <SetRow
        label="权限档"
        desc="这是启动缺省那一档（DALUO_PROFILE）。会话内可以在 composer 的芯片上切——用户可双向切（收紧与放宽都是你的显式决定，下一次请求生效），而模型自己只能申请往高切、要你批准"
      >
        <span className="setctl">
          <b id="set-profile">{profileLabel(profile)}</b>
        </span>
      </SetRow>
      <SetRow label="配置文件">
        <span className="setctl">
          <code id="set-file">{settingsFile ?? '（还没读到：GET /settings 没回 file）'}</code>
          <button className="btn" id="set-copy" type="button" onClick={onCopyFile}>
            复制路径
          </button>
          <span className="fnote">提供方与密钥存这里（mode 0600）</span>
        </span>
      </SetRow>
    </div>
  )
}
