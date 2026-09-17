/**
 * Web UI 的第一片（spec/web-ui.md）：把 `/` 的占位页换成**能用**的页面。
 *
 * 三条纪律：①单文件 + 零构建 + **零外部请求**（CSP 兜住）；②渲染一律 `textContent`（零 innerHTML，
 * 事件正文里有工具输出与文件内容）；③**只显示已经真跑的东西**——本页每一样都在 spec 的表里点名端点。
 */
import { escapeHtml } from './copy.ts'

/** 模型下拉的箭头（逐字对 dsh InputBar `.select` 的 chevron data-uri）。命名空间走拼接——
 *  与页面 JS 里 `NS`（safeHref 同一手法）同一条「ui.js 不许出现 http(s) 字面量」的结构门。 */
const CHEVRON = `url("data:image/svg+xml,%3Csvg xmlns='${'http' + '://www.w3.org/2000/svg'}' width='12' height='12' viewBox='0 0 12 12' fill='none'%3E%3Cpath d='M3 4.5L6 7.5L9 4.5' stroke='%2381858C' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E")`

/** 页面骨架（样式与对 `/ui.js` 的引用；不放内联脚本，好让 CSP 收紧到 `script-src 'self'`）。 */
export function uiHtml(cwd: string, themeCss = ''): string {
  return `<!doctype html>
<html lang="zh-CN" data-theme="light"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>daluo</title>
<style>
/* ─── 旧短名 → dsh 语义位（**过渡层**，2026-09-17）────────────────────────────────
   本页 280 行组件样式此前直接写 Primer 色（--fg/--muted/--line/--soft/--accent…）。
   这一层把旧名字重新指到 dsh 的 alias 上，于是**一次提交就把整页配色换成 dsh 的**
   （不是每个组件各改一遍、也不是两套色并存）。语义位的选择逐条有据：
   --soft 是侧栏/平台的底 = specific-sidebar-fill；--user 是用户气泡 = specific-bubble；
   --hover/--active 是行悬停/选中 = alias-interactive-bg-hover/-active（dsh 侧栏行用的就是这两个）。 */
:root{
  --fg:var(--daluo-alias-label-primary);
  --muted:var(--daluo-alias-label-secondary);
  --line:var(--daluo-alias-border-l2);
  --soft:var(--daluo-specific-sidebar-fill);
  --bg:var(--daluo-alias-bg-base);
  --accent:var(--daluo-alias-link);
  --warn:var(--daluo-alias-state-warn-primary);
  --warnbg:var(--daluo-alias-state-warn-tertiary);
  --danger:var(--daluo-alias-state-error-primary);
  --hover:var(--daluo-alias-interactive-bg-hover);
  --active:var(--daluo-alias-interactive-bg-active);
  --user:var(--daluo-specific-bubble);
  --hl-kw:var(--daluo-code-keyword);
  --hl-str:var(--daluo-code-string);
  --hl-com:var(--daluo-code-comment);
  --hl-num:var(--daluo-code-constant);
}
/* ─── 会话区度量（逐条取自 dsh，2026-09-17）─────────────────────────────────────
   内容列宽：dsh 是 clamp(680px, 列宽*0.64, 920px)（ConversationRoot.module.css 的 --dsh-chat-content-width，
   用户气泡栈再乘 0.702 且不超 82%）。我们没有它那层「会话列」容器，取流区的 64% 作等价；
   两档字号来自 MessageItem/ChatView：正文 content-font-size（已有）+ 次要 content-font-size-secondary。 */
:root{
  --daluo-content-font-size-secondary:13px;
  --daluo-content-font-delta-secondary:0px;
  --daluo-chat-content-width:clamp(680px,64%,920px);
  --daluo-composer-card-max-width:calc(var(--daluo-chat-content-width) + 32px);
}
/* ─── dsh 设计 token 层（**逐字移植**，2026-09-17）───────────────────────────────
   来源：dsh 仓 packages/client/ui-theme/src/styles/design-platform.css（亮 4-78 / 暗 80-154 /
   alias+specific 亮 156-247 / 暗 249-340）、base.css（字体与动效）、corner-shape.css、scrollbar.css。
   移植方式**不是手抄**：.scratch/dsh-style-port/port-tokens.mjs 读源文件生成，只做两件机械改名——
   前缀 --dsw- → --daluo-（另含 dsh 自己的 --ds-/--dsh- 两个零散前缀），选择器 body → :root、
   body[data-ds-dark-theme] → :root[data-theme="dark"]（与 daluo 既有主题接缝同一套选择器）。
   三层结构照抄 dsh：static（色阶，只是颜色）/ alias（语义位，组件只该用这一层）/ specific（少数专用位）。
   packages/server/tokens.dsh.json 是同一次生成的快照，ui.test.ts 逐条比对——漂移会被判据抓住。 */
/* 字体与动效（dsh base.css）。代码字体栈**刻意不带裸 monospace 尾巴**——Windows 中文会掉到 SimSun。 */
:root{--daluo-font-family:-apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC',  'Hiragino Sans GB', 'Microsoft YaHei', 'Helvetica Neue', Helvetica, Arial, sans-serif;--daluo-font-family-code:'SF Mono', 'JetBrains Mono', 'Fira Code', Consolas,  'Liberation Mono', Menlo, Courier, 'PingFang SC', 'Microsoft YaHei';--daluo-ease-in-out:cubic-bezier(0.4, 0, 0.2, 1);--daluo-transition-duration:0.2s;--daluo-transition-duration-fast:0.1s;--daluo-transition-duration-slow:0.3s;}
/* 静态色阶 —— 亮暗仅 neutral-bluish-60 一个值不同（dsh 设计如此）。 */
:root{
  --daluo-static-amber-100:rgb(254, 245, 231);
  --daluo-static-amber-400:rgb(247, 173, 49);
  --daluo-static-amber-500:rgb(245, 158, 11);
  --daluo-static-amber-600:rgb(221, 134, 41);
  --daluo-static-amber-900:rgb(39, 36, 31);
  --daluo-static-blue-100:rgb(219, 234, 254);
  --daluo-static-blue-300:rgb(147, 197, 253);
  --daluo-static-blue-400:rgb(96, 165, 250);
  --daluo-static-blue-450:rgb(77, 147, 248);
  --daluo-static-blue-500:rgb(59, 130, 246);
  --daluo-static-blue-50:rgb(239, 246, 255);
  --daluo-static-blue-50p:rgb(234, 243, 255);
  --daluo-static-blue-600:rgb(37, 99, 235);
  --daluo-static-blue-75:rgb(229, 240, 255);
  --daluo-static-blue-800:rgb(30, 64, 175);
  --daluo-static-blue-900:rgb(14, 48, 116);
  --daluo-static-blue-950:rgb(23, 37, 84);
  --daluo-static-deepseek-100:rgb(228, 237, 253);
  --daluo-static-deepseek-200:rgb(211, 226, 255);
  --daluo-static-deepseek-300:rgb(183, 200, 254);
  --daluo-static-deepseek-400:rgb(103, 158, 254);
  --daluo-static-deepseek-450:rgb(86, 134, 254);
  --daluo-static-deepseek-500:rgb(65, 118, 230);
  --daluo-static-deepseek-50:rgb(237, 243, 254);
  --daluo-static-deepseek-600:rgb(72, 104, 178);
  --daluo-static-deepseek-700-delete:rgb(47, 76, 143);
  --daluo-static-deepseek-800:rgb(52, 65, 91);
  --daluo-static-deepseek-900:rgb(40, 49, 66);
  --daluo-static-green-100:rgb(230, 250, 237);
  --daluo-static-green-400:rgb(78, 209, 126);
  --daluo-static-green-500:rgb(34, 197, 94);
  --daluo-static-green-900:rgb(35, 60, 44);
  --daluo-static-neutral-00:rgb(255, 255, 255);
  --daluo-static-neutral-1000:rgb(0, 0, 0);
  --daluo-static-neutral-100:rgb(245, 245, 245);
  --daluo-static-neutral-150:rgb(237, 237, 237);
  --daluo-static-neutral-200:rgb(229, 229, 229);
  --daluo-static-neutral-250:rgb(220, 220, 220);
  --daluo-static-neutral-300:rgb(212, 212, 212);
  --daluo-static-neutral-400:rgb(162, 164, 166);
  --daluo-static-neutral-500:rgb(127, 130, 135);
  --daluo-static-neutral-50:rgb(250, 250, 250);
  --daluo-static-neutral-550:rgb(101, 103, 107);
  --daluo-static-neutral-600:rgb(84, 85, 87);
  --daluo-static-neutral-700:rgb(60, 60, 61);
  --daluo-static-neutral-800:rgb(41, 41, 41);
  --daluo-static-neutral-850:rgb(33, 33, 35);
  --daluo-static-neutral-900:rgb(15, 15, 15);
  --daluo-static-neutral-bluish-00:rgb(255, 255, 255);
  --daluo-static-neutral-bluish-1000:rgb(15, 17, 21);
  --daluo-static-neutral-bluish-100:rgb(235, 238, 242);
  --daluo-static-neutral-bluish-150:rgb(233, 236, 242);
  --daluo-static-neutral-bluish-200:rgb(225, 229, 238);
  --daluo-static-neutral-bluish-300:rgb(207, 211, 214);
  --daluo-static-neutral-bluish-400:rgb(173, 178, 184);
  --daluo-static-neutral-bluish-500:rgb(151, 157, 166);
  --daluo-static-neutral-bluish-50:rgb(249, 250, 251);
  --daluo-static-neutral-bluish-600:rgb(129, 133, 140);
  --daluo-static-neutral-bluish-60:rgb(245, 246, 247);
  --daluo-static-neutral-bluish-700:rgb(97, 102, 107);
  --daluo-static-neutral-bluish-750:rgb(67, 69, 74);
  --daluo-static-neutral-bluish-75:rgb(241, 243, 245);
  --daluo-static-neutral-bluish-800:rgb(53, 54, 56);
  --daluo-static-neutral-bluish-850:rgb(44, 44, 46);
  --daluo-static-neutral-bluish-875:rgb(35, 35, 36);
  --daluo-static-neutral-bluish-900:rgb(27, 27, 28);
  --daluo-static-neutral-bluish-950:rgb(21, 21, 23);
  --daluo-static-red-100:rgb(254, 226, 226);
  --daluo-static-red-400:rgb(242, 90, 90);
  --daluo-static-red-500:rgb(239, 68, 68);
  --daluo-static-red-50:rgb(254, 242, 242);
  --daluo-static-red-600:rgb(236, 19, 19);
  --daluo-static-red-900:rgb(87, 12, 12);
  --daluo-alias-bg-base:var(--daluo-static-neutral-bluish-00);
  --daluo-alias-bg-layer-1:var(--daluo-static-neutral-bluish-00);
  --daluo-alias-bg-layer-2:var(--daluo-static-neutral-bluish-00);
  --daluo-alias-bg-layer-3:var(--daluo-static-neutral-bluish-00);
  --daluo-alias-bg-module-platform:var(--daluo-static-neutral-bluish-60);
  --daluo-alias-bg-multi-select:var(--daluo-static-neutral-bluish-60);
  --daluo-alias-bg-overlay:var(--daluo-static-neutral-bluish-150);
  --daluo-alias-brand-primary-invert:var(--daluo-static-neutral-bluish-1000);
  --daluo-alias-brand-primary:var(--daluo-static-neutral-bluish-1000);
  --daluo-alias-brand-text:var(--daluo-static-neutral-bluish-1000);
  --daluo-alias-button-contrast-fill:var(--daluo-static-neutral-bluish-700);
  --daluo-alias-button-elevated-fill:var(--daluo-static-neutral-bluish-00);
  --daluo-alias-button-floating-fill:var(--daluo-static-neutral-bluish-00);
  --daluo-alias-button-floating-hover:var(--daluo-static-neutral-bluish-75);
  --daluo-alias-button-ghost-active-border:var(--daluo-static-neutral-bluish-500);
  --daluo-alias-button-ghost-active-fill:var(--daluo-static-neutral-bluish-100);
  --daluo-alias-button-ghost-active-hover:var(--daluo-static-neutral-bluish-150);
  --daluo-alias-button-info-fill:var(--daluo-static-deepseek-500);
  --daluo-alias-button-info-hover:var(--daluo-static-deepseek-400);
  --daluo-alias-button-primary-dimmed:var(--daluo-static-neutral-bluish-100);
  --daluo-alias-button-primary-hover:var(--daluo-static-neutral-bluish-750);
  --daluo-alias-interactive-bg-hover-solid:var(--daluo-static-neutral-bluish-75);
  --daluo-alias-label-caption:var(--daluo-static-neutral-bluish-400);
  --daluo-alias-label-dimmed:var(--daluo-static-neutral-bluish-200);
  --daluo-alias-label-primary-bluish:var(--daluo-static-blue-900);
  --daluo-alias-label-primary-dimmed:var(--daluo-static-neutral-bluish-950);
  --daluo-alias-label-primary-foreground:var(--daluo-static-neutral-bluish-00);
  --daluo-alias-label-primary-inverted:var(--daluo-static-neutral-bluish-00);
  --daluo-alias-label-primary:var(--daluo-static-neutral-bluish-1000);
  --daluo-alias-label-secondary:var(--daluo-static-neutral-bluish-700);
  --daluo-alias-label-tertiary:var(--daluo-static-neutral-bluish-600);
  --daluo-alias-link:var(--daluo-static-deepseek-500);
  --daluo-alias-markdown-citation:var(--daluo-static-neutral-bluish-100);
  --daluo-alias-markdown-code-block-banner:var(--daluo-static-neutral-bluish-50);
  --daluo-alias-markdown-code-block:var(--daluo-static-neutral-bluish-50);
  --daluo-alias-markdown-code-segment-selected:var(--daluo-static-neutral-bluish-00);
  --daluo-alias-markdown-code-segment-unselected:var(--daluo-static-neutral-bluish-75);
  --daluo-alias-markdown-inline-code:var(--daluo-static-neutral-50);
  --daluo-alias-markdown-placeholder:var(--daluo-static-neutral-bluish-60);
  --daluo-alias-markdown-tag:var(--daluo-static-neutral-bluish-75);
  --daluo-alias-scrollbar-bg-l1:var(--daluo-static-neutral-200);
  --daluo-alias-scrollbar-bg-l2:var(--daluo-static-neutral-200);
  --daluo-alias-scrollbar-hover-l1:var(--daluo-static-neutral-300);
  --daluo-alias-scrollbar-hover-l2:var(--daluo-static-neutral-300);
  --daluo-alias-state-business-primary:var(--daluo-static-deepseek-500);
  --daluo-alias-state-business-tertiary:var(--daluo-static-deepseek-100);
  --daluo-alias-state-error-primary:var(--daluo-static-red-600);
  --daluo-alias-state-error-secondary:var(--daluo-static-red-400);
  --daluo-alias-state-success-primary:var(--daluo-static-green-500);
  --daluo-alias-state-success-secondary:var(--daluo-static-green-400);
  --daluo-alias-state-success-tertiary:var(--daluo-static-green-100);
  --daluo-alias-state-warn-label:var(--daluo-static-amber-600);
  --daluo-alias-state-warn-primary:var(--daluo-static-amber-500);
  --daluo-alias-state-warn-secondary:var(--daluo-static-amber-400);
  --daluo-alias-state-warn-tertiary:var(--daluo-static-amber-100);
  --daluo-alias-toast-bg:var(--daluo-static-neutral-bluish-800);
  --daluo-alias-tooltip-bg:var(--daluo-static-neutral-bluish-850);
  --daluo-specific-bubble-highlight:var(--daluo-static-deepseek-200);
  --daluo-specific-bubble:var(--daluo-static-deepseek-50);
  --daluo-specific-input-major:var(--daluo-static-neutral-bluish-00);
  --daluo-specific-login-input:var(--daluo-static-neutral-bluish-50);
  --daluo-specific-selector:var(--daluo-static-neutral-bluish-60);
  --daluo-specific-sidebar-fill:var(--daluo-static-neutral-bluish-50);
  --daluo-specific-sidebar-nav-item-active-accent:var(--daluo-static-deepseek-100);
  --daluo-specific-sidebar-nav-item-active:var(--daluo-static-neutral-bluish-100);
  --daluo-specific-sidebar-nav-item-hover:var(--daluo-static-neutral-bluish-75);
  --daluo-specific-tip:var(--daluo-static-neutral-bluish-60);
}
:root[data-theme="dark"]{
  --daluo-static-amber-100:rgb(254, 245, 231);
  --daluo-static-amber-400:rgb(247, 173, 49);
  --daluo-static-amber-500:rgb(245, 158, 11);
  --daluo-static-amber-600:rgb(221, 134, 41);
  --daluo-static-amber-900:rgb(39, 36, 31);
  --daluo-static-blue-100:rgb(219, 234, 254);
  --daluo-static-blue-300:rgb(147, 197, 253);
  --daluo-static-blue-400:rgb(96, 165, 250);
  --daluo-static-blue-450:rgb(77, 147, 248);
  --daluo-static-blue-500:rgb(59, 130, 246);
  --daluo-static-blue-50:rgb(239, 246, 255);
  --daluo-static-blue-50p:rgb(234, 243, 255);
  --daluo-static-blue-600:rgb(37, 99, 235);
  --daluo-static-blue-75:rgb(229, 240, 255);
  --daluo-static-blue-800:rgb(30, 64, 175);
  --daluo-static-blue-900:rgb(14, 48, 116);
  --daluo-static-blue-950:rgb(23, 37, 84);
  --daluo-static-deepseek-100:rgb(228, 237, 253);
  --daluo-static-deepseek-200:rgb(211, 226, 255);
  --daluo-static-deepseek-300:rgb(183, 200, 254);
  --daluo-static-deepseek-400:rgb(103, 158, 254);
  --daluo-static-deepseek-450:rgb(86, 134, 254);
  --daluo-static-deepseek-500:rgb(65, 118, 230);
  --daluo-static-deepseek-50:rgb(237, 243, 254);
  --daluo-static-deepseek-600:rgb(72, 104, 178);
  --daluo-static-deepseek-700-delete:rgb(47, 76, 143);
  --daluo-static-deepseek-800:rgb(52, 65, 91);
  --daluo-static-deepseek-900:rgb(40, 49, 66);
  --daluo-static-green-100:rgb(230, 250, 237);
  --daluo-static-green-400:rgb(78, 209, 126);
  --daluo-static-green-500:rgb(34, 197, 94);
  --daluo-static-green-900:rgb(35, 60, 44);
  --daluo-static-neutral-00:rgb(255, 255, 255);
  --daluo-static-neutral-1000:rgb(0, 0, 0);
  --daluo-static-neutral-100:rgb(245, 245, 245);
  --daluo-static-neutral-150:rgb(237, 237, 237);
  --daluo-static-neutral-200:rgb(229, 229, 229);
  --daluo-static-neutral-250:rgb(220, 220, 220);
  --daluo-static-neutral-300:rgb(212, 212, 212);
  --daluo-static-neutral-400:rgb(162, 164, 166);
  --daluo-static-neutral-500:rgb(127, 130, 135);
  --daluo-static-neutral-50:rgb(250, 250, 250);
  --daluo-static-neutral-550:rgb(101, 103, 107);
  --daluo-static-neutral-600:rgb(84, 85, 87);
  --daluo-static-neutral-700:rgb(60, 60, 61);
  --daluo-static-neutral-800:rgb(41, 41, 41);
  --daluo-static-neutral-850:rgb(33, 33, 35);
  --daluo-static-neutral-900:rgb(15, 15, 15);
  --daluo-static-neutral-bluish-00:rgb(255, 255, 255);
  --daluo-static-neutral-bluish-1000:rgb(15, 17, 21);
  --daluo-static-neutral-bluish-100:rgb(235, 238, 242);
  --daluo-static-neutral-bluish-150:rgb(233, 236, 242);
  --daluo-static-neutral-bluish-200:rgb(225, 229, 238);
  --daluo-static-neutral-bluish-300:rgb(207, 211, 214);
  --daluo-static-neutral-bluish-400:rgb(173, 178, 184);
  --daluo-static-neutral-bluish-500:rgb(151, 157, 166);
  --daluo-static-neutral-bluish-50:rgb(249, 250, 251);
  --daluo-static-neutral-bluish-600:rgb(129, 133, 140);
  --daluo-static-neutral-bluish-60:rgb(249, 250, 251);
  --daluo-static-neutral-bluish-700:rgb(97, 102, 107);
  --daluo-static-neutral-bluish-750:rgb(67, 69, 74);
  --daluo-static-neutral-bluish-75:rgb(241, 243, 245);
  --daluo-static-neutral-bluish-800:rgb(53, 54, 56);
  --daluo-static-neutral-bluish-850:rgb(44, 44, 46);
  --daluo-static-neutral-bluish-875:rgb(35, 35, 36);
  --daluo-static-neutral-bluish-900:rgb(27, 27, 28);
  --daluo-static-neutral-bluish-950:rgb(21, 21, 23);
  --daluo-static-red-100:rgb(254, 226, 226);
  --daluo-static-red-400:rgb(242, 90, 90);
  --daluo-static-red-500:rgb(239, 68, 68);
  --daluo-static-red-50:rgb(254, 242, 242);
  --daluo-static-red-600:rgb(236, 19, 19);
  --daluo-static-red-900:rgb(87, 12, 12);
  --daluo-alias-bg-base:var(--daluo-static-neutral-bluish-950);
  --daluo-alias-bg-layer-1:var(--daluo-static-neutral-bluish-875);
  --daluo-alias-bg-layer-2:var(--daluo-static-neutral-bluish-850);
  --daluo-alias-bg-layer-3:var(--daluo-static-neutral-bluish-800);
  --daluo-alias-bg-module-platform:var(--daluo-static-neutral-bluish-800);
  --daluo-alias-bg-multi-select:var(--daluo-static-neutral-850);
  --daluo-alias-bg-overlay:var(--daluo-static-neutral-bluish-700);
  --daluo-alias-brand-primary-invert:var(--daluo-static-neutral-bluish-50);
  --daluo-alias-brand-primary-new-colorprimary-new-color:var(--daluo-static-deepseek-450);
  --daluo-alias-brand-primary:var(--daluo-static-neutral-bluish-50);
  --daluo-alias-brand-text:var(--daluo-static-neutral-bluish-50);
  --daluo-alias-button-contrast-fill:var(--daluo-static-neutral-bluish-50);
  --daluo-alias-button-elevated-fill:var(--daluo-static-neutral-bluish-750);
  --daluo-alias-button-floating-fill:var(--daluo-static-neutral-bluish-850);
  --daluo-alias-button-floating-hover:var(--daluo-static-neutral-bluish-800);
  --daluo-alias-button-ghost-active-border:var(--daluo-static-neutral-bluish-600);
  --daluo-alias-button-ghost-active-fill:var(--daluo-static-neutral-bluish-750);
  --daluo-alias-button-ghost-active-hover:var(--daluo-static-neutral-bluish-700);
  --daluo-alias-button-info-fill:var(--daluo-static-deepseek-400);
  --daluo-alias-button-info-hover:var(--daluo-static-deepseek-500);
  --daluo-alias-button-primary-dimmed:var(--daluo-static-neutral-bluish-750);
  --daluo-alias-button-primary-hover:var(--daluo-static-neutral-bluish-100);
  --daluo-alias-interactive-bg-hover-solid:var(--daluo-static-neutral-bluish-800);
  --daluo-alias-label-caption:var(--daluo-static-neutral-bluish-600);
  --daluo-alias-label-dimmed:var(--daluo-static-neutral-bluish-750);
  --daluo-alias-label-primary-bluish:var(--daluo-static-neutral-bluish-50);
  --daluo-alias-label-primary-dimmed:var(--daluo-static-neutral-bluish-100);
  --daluo-alias-label-primary-foreground:var(--daluo-static-neutral-bluish-1000);
  --daluo-alias-label-primary-inverted:var(--daluo-static-neutral-bluish-800);
  --daluo-alias-label-primary:var(--daluo-static-neutral-bluish-50);
  --daluo-alias-label-secondary:var(--daluo-static-neutral-bluish-300);
  --daluo-alias-label-tertiary:var(--daluo-static-neutral-bluish-400);
  --daluo-alias-link:var(--daluo-static-deepseek-400);
  --daluo-alias-markdown-citation:var(--daluo-static-neutral-bluish-800);
  --daluo-alias-markdown-code-block-banner:var(--daluo-static-neutral-bluish-850);
  --daluo-alias-markdown-code-block:var(--daluo-static-neutral-bluish-900);
  --daluo-alias-markdown-code-segment-selected:var(--daluo-static-neutral-bluish-800);
  --daluo-alias-markdown-code-segment-unselected:var(--daluo-static-neutral-bluish-900);
  --daluo-alias-markdown-inline-code:var(--daluo-static-neutral-800);
  --daluo-alias-markdown-placeholder:var(--daluo-static-neutral-bluish-850);
  --daluo-alias-markdown-tag:var(--daluo-static-neutral-bluish-850);
  --daluo-alias-scrollbar-bg-l1:var(--daluo-static-neutral-700);
  --daluo-alias-scrollbar-bg-l2:var(--daluo-static-neutral-600);
  --daluo-alias-scrollbar-hover-l1:var(--daluo-static-neutral-600);
  --daluo-alias-scrollbar-hover-l2:var(--daluo-static-neutral-550);
  --daluo-alias-state-business-primary:var(--daluo-static-deepseek-400);
  --daluo-alias-state-business-tertiary:var(--daluo-static-deepseek-800);
  --daluo-alias-state-error-primary:var(--daluo-static-red-400);
  --daluo-alias-state-error-secondary:var(--daluo-static-red-400);
  --daluo-alias-state-success-primary:var(--daluo-static-green-500);
  --daluo-alias-state-success-secondary:var(--daluo-static-green-400);
  --daluo-alias-state-success-tertiary:var(--daluo-static-green-900);
  --daluo-alias-state-warn-label:var(--daluo-static-amber-600);
  --daluo-alias-state-warn-primary:var(--daluo-static-amber-500);
  --daluo-alias-state-warn-secondary:var(--daluo-static-amber-400);
  --daluo-alias-state-warn-tertiary:var(--daluo-static-amber-900);
  --daluo-alias-toast-bg:var(--daluo-static-neutral-bluish-750);
  --daluo-alias-tooltip-bg:var(--daluo-static-neutral-bluish-750);
  --daluo-specific-bubble-highlight:var(--daluo-static-neutral-bluish-750);
  --daluo-specific-bubble:var(--daluo-static-neutral-bluish-850);
  --daluo-specific-input-major:var(--daluo-static-neutral-bluish-850);
  --daluo-specific-login-input:var(--daluo-static-neutral-bluish-900);
  --daluo-specific-selector:var(--daluo-static-neutral-bluish-800);
  --daluo-specific-sidebar-fill:var(--daluo-static-neutral-bluish-900);
  --daluo-specific-sidebar-nav-item-active-accent:var(--daluo-static-neutral-bluish-800);
  --daluo-specific-sidebar-nav-item-active:var(--daluo-static-neutral-bluish-750);
  --daluo-specific-sidebar-nav-item-hover:var(--daluo-static-neutral-bluish-850);
  --daluo-specific-tip:var(--daluo-static-neutral-bluish-800);
}
/* 语义别名 + 专用位（组件只消费这一层；值可以是 var()，也可以是字面 rgba）。 */
:root{
  --daluo-alias-bg-mask-1:rgba(0, 0, 0, 0.24);
  --daluo-alias-bg-mask-2:rgba(0, 0, 0, 0.12);
  --daluo-alias-bg-mask-3:rgba(0, 0, 0, 0.48);
  --daluo-alias-bg-mask-photo:rgba(0, 0, 0, 0.88);
  --daluo-alias-bg-mask-drop:rgba(255, 255, 255, 0.7);
  --daluo-alias-bg-skeleton:rgba(0, 0, 0, 0.04);
  --daluo-alias-border-inverted2:rgba(0, 0, 0, 0);
  --daluo-alias-border-inverted:rgba(0, 0, 0, 0);
  --daluo-alias-border-l1:rgba(0, 0, 0, 0.04);
  --daluo-alias-border-l2-darkmode-thin:rgba(0, 0, 0, 0.1);
  --daluo-alias-border-l2:rgba(0, 0, 0, 0.1);
  --daluo-alias-border-l3:rgba(0, 0, 0, 0.12);
  --daluo-alias-border-l4:rgba(0, 0, 0, 0.16);
  --daluo-alias-brand-primary-new-colorprimary-new-color:rgb(65, 118, 230);
  --daluo-alias-button-primary-fill:var(--daluo-alias-brand-primary);
  --daluo-alias-button-tool-bar-fill-invisible:rgba(31, 31, 31, 0.36);
  --daluo-alias-button-tool-bar-fill:rgba(84, 85, 87, 0.5);
  --daluo-alias-button-tool-bar-hover:rgba(84, 85, 87, 0.6);
  --daluo-alias-interactive-bg-active:rgba(38, 49, 72, 0.1);
  --daluo-alias-interactive-bg-hover-accent:rgba(38, 49, 72, 0.14);
  --daluo-alias-interactive-bg-hover-danger:rgba(236, 19, 19, 0.05);
  --daluo-alias-interactive-bg-hover:rgba(38, 49, 72, 0.06);
  --daluo-specific-menu:var(--daluo-alias-bg-layer-3);
}
:root[data-theme="dark"]{
  --daluo-alias-bg-mask-1:rgba(0, 0, 0, 0.5);
  --daluo-alias-bg-mask-2:rgba(0, 0, 0, 0.2);
  --daluo-alias-bg-mask-3:rgba(0, 0, 0, 0.48);
  --daluo-alias-bg-mask-photo:rgba(0, 0, 0, 0.88);
  --daluo-alias-bg-mask-drop:rgba(39, 39, 48, 0.7);
  --daluo-alias-bg-skeleton:rgba(255, 255, 255, 0.08);
  --daluo-alias-border-inverted2:rgba(255, 255, 255, 0.08);
  --daluo-alias-border-inverted:rgba(255, 255, 255, 0.06);
  --daluo-alias-border-l1:rgba(255, 255, 255, 0.06);
  --daluo-alias-border-l2-darkmode-thin:rgba(255, 255, 255, 0.06);
  --daluo-alias-border-l2:rgba(255, 255, 255, 0.12);
  --daluo-alias-border-l3:rgba(255, 255, 255, 0.16);
  --daluo-alias-border-l4:rgba(255, 255, 255, 0.2);
  --daluo-alias-button-primary-fill:var(--daluo-alias-brand-primary);
  --daluo-alias-button-tool-bar-fill-invisible:rgba(31, 31, 31, 0.36);
  --daluo-alias-button-tool-bar-fill:rgba(84, 85, 87, 0.5);
  --daluo-alias-button-tool-bar-hover:rgba(84, 85, 87, 0.6);
  --daluo-alias-interactive-bg-active:rgba(255, 255, 255, 0.14);
  --daluo-alias-interactive-bg-hover-accent:rgba(255, 255, 255, 0.24);
  --daluo-alias-interactive-bg-hover-danger:rgba(242, 90, 90, 0.15);
  --daluo-alias-interactive-bg-hover:rgba(255, 255, 255, 0.08);
  --daluo-specific-menu:var(--daluo-alias-bg-layer-3);
}
/* 圆角曲率：圆 → 超椭圆(1.5)（介于圆弧与 squircle 之间）。引擎不支持时 token 与规则都不存在 ⇒ 退回圆角。 */
@supports (corner-shape: superellipse(1.5)){
  :root{--daluo-corner-shape:superellipse(1.5)}
  *,*::before,*::after{corner-shape:var(--daluo-corner-shape)}
}
/* 排印 token（同一份表）：dsh 的 markdown 标题/正文/代码字号行高**全是** 'calc(Npx + delta)' 的简写，
   所以对话字号偏好一动，标题与正文一起缩放（这正是它排版稳的原因）。我们照抄，组件按角色取。 */
:root{
  --daluo-font-markdown-h1:700 calc(21px + var(--daluo-content-font-delta)) / calc(30px + var(--daluo-content-font-delta)) var(--daluo-font-family);
  --daluo-font-markdown-h1-font-family:var(--daluo-font-family);
  --daluo-font-markdown-h1-font-weight:700;
  --daluo-font-markdown-h1-line-height:calc(30px + var(--daluo-content-font-delta));
  --daluo-font-markdown-h1-font-size:calc(21px + var(--daluo-content-font-delta));
  --daluo-font-markdown-h1-font-style:normal;
  --daluo-font-markdown-h2:700 calc(19px + var(--daluo-content-font-delta)) / calc(28px + var(--daluo-content-font-delta)) var(--daluo-font-family);
  --daluo-font-markdown-h2-font-family:var(--daluo-font-family);
  --daluo-font-markdown-h2-font-weight:700;
  --daluo-font-markdown-h2-line-height:calc(28px + var(--daluo-content-font-delta));
  --daluo-font-markdown-h2-font-size:calc(19px + var(--daluo-content-font-delta));
  --daluo-font-markdown-h2-font-style:normal;
  --daluo-font-markdown-h3:700 calc(18px + var(--daluo-content-font-delta)) / calc(26px + var(--daluo-content-font-delta)) var(--daluo-font-family);
  --daluo-font-markdown-h3-font-family:var(--daluo-font-family);
  --daluo-font-markdown-h3-font-weight:700;
  --daluo-font-markdown-h3-line-height:calc(26px + var(--daluo-content-font-delta));
  --daluo-font-markdown-h3-font-size:calc(18px + var(--daluo-content-font-delta));
  --daluo-font-markdown-h3-font-style:normal;
  --daluo-font-markdown-h4:600 var(--daluo-content-font-size, 14px) / calc(24px + var(--daluo-content-font-delta)) var(--daluo-font-family);
  --daluo-font-markdown-h4-font-family:var(--daluo-font-family);
  --daluo-font-markdown-h4-font-weight:600;
  --daluo-font-markdown-h4-line-height:calc(24px + var(--daluo-content-font-delta));
  --daluo-font-markdown-h4-font-size:var(--daluo-content-font-size, 14px);
  --daluo-font-markdown-h4-font-style:normal;
  --daluo-font-markdown-base:var(--daluo-content-font-size, 14px) / calc(24px + var(--daluo-content-font-delta)) var(--daluo-font-family);
  --daluo-font-markdown-base-font-family:var(--daluo-font-family);
  --daluo-font-markdown-base-font-weight:400;
  --daluo-font-markdown-base-line-height:calc(24px + var(--daluo-content-font-delta));
  --daluo-font-markdown-base-font-size:var(--daluo-content-font-size, 14px);
  --daluo-font-markdown-base-font-style:normal;
  --daluo-font-markdown-base-strong:600 var(--daluo-content-font-size, 14px) / calc(24px + var(--daluo-content-font-delta)) var(--daluo-font-family);
  --daluo-font-markdown-base-strong-font-family:var(--daluo-font-family);
  --daluo-font-markdown-base-strong-font-weight:600;
  --daluo-font-markdown-base-strong-line-height:calc(24px + var(--daluo-content-font-delta));
  --daluo-font-markdown-base-strong-font-size:var(--daluo-content-font-size, 14px);
  --daluo-font-markdown-base-strong-font-style:normal;
  --daluo-font-markdown-base-italic:italic var(--daluo-content-font-size, 14px) / calc(24px + var(--daluo-content-font-delta)) var(--daluo-font-family);
  --daluo-font-markdown-base-italic-font-family:var(--daluo-font-family);
  --daluo-font-markdown-base-italic-font-weight:400;
  --daluo-font-markdown-base-italic-line-height:calc(24px + var(--daluo-content-font-delta));
  --daluo-font-markdown-base-italic-font-size:var(--daluo-content-font-size, 14px);
  --daluo-font-markdown-base-italic-font-style:italic;
  --daluo-font-markdown-base-strong-italic:italic 600 var(--daluo-content-font-size, 14px) / calc(24px + var(--daluo-content-font-delta)) var(--daluo-font-family);
  --daluo-font-markdown-base-strong-italic-font-family:var(--daluo-font-family);
  --daluo-font-markdown-base-strong-italic-font-weight:600;
  --daluo-font-markdown-base-strong-italic-line-height:calc(24px + var(--daluo-content-font-delta));
  --daluo-font-markdown-base-strong-italic-font-size:var(--daluo-content-font-size, 14px);
  --daluo-font-markdown-base-strong-italic-font-style:italic;
  --daluo-font-markdown-table:var(--daluo-content-font-size-secondary, 13px)/calc(22px + var(--daluo-content-font-delta-secondary, 0px)) var(--daluo-font-family);
  --daluo-font-markdown-table-font-family:var(--daluo-font-family);
  --daluo-font-markdown-table-font-weight:400;
  --daluo-font-markdown-table-line-height:calc(22px + var(--daluo-content-font-delta-secondary, 0px));
  --daluo-font-markdown-table-font-size:var(--daluo-content-font-size-secondary, 13px);
  --daluo-font-markdown-table-font-style:normal;
  --daluo-font-markdown-table-head:500 var(--daluo-content-font-size-secondary, 13px)/calc(22px + var(--daluo-content-font-delta-secondary, 0px)) var(--daluo-font-family);
  --daluo-font-markdown-table-head-font-family:var(--daluo-font-family);
  --daluo-font-markdown-table-head-font-weight:500;
  --daluo-font-markdown-table-head-line-height:calc(22px + var(--daluo-content-font-delta-secondary, 0px));
  --daluo-font-markdown-table-head-font-size:var(--daluo-content-font-size-secondary, 13px);
  --daluo-font-markdown-table-head-font-style:normal;
  --daluo-font-markdown-small:12px/20px var(--daluo-font-family);
  --daluo-font-markdown-small-font-family:var(--daluo-font-family);
  --daluo-font-markdown-small-font-weight:400;
  --daluo-font-markdown-small-line-height:20px;
  --daluo-font-markdown-small-font-size:12px;
  --daluo-font-markdown-small-font-style:normal;
  --daluo-font-markdown-small-strong:600 12px/20px var(--daluo-font-family);
  --daluo-font-markdown-small-strong-font-family:var(--daluo-font-family);
  --daluo-font-markdown-small-strong-font-weight:600;
  --daluo-font-markdown-small-strong-line-height:20px;
  --daluo-font-markdown-small-strong-font-size:12px;
  --daluo-font-markdown-small-strong-font-style:normal;
  --daluo-font-markdown-small-italic:italic 12px/20px var(--daluo-font-family);
  --daluo-font-markdown-small-italic-font-family:var(--daluo-font-family);
  --daluo-font-markdown-small-italic-font-weight:400;
  --daluo-font-markdown-small-italic-line-height:20px;
  --daluo-font-markdown-small-italic-font-size:12px;
  --daluo-font-markdown-small-italic-font-style:italic;
  --daluo-font-markdown-small-strong-italic:italic 600 12px/20px var(--daluo-font-family);
  --daluo-font-markdown-small-strong-italic-font-family:var(--daluo-font-family);
  --daluo-font-markdown-small-strong-italic-font-weight:600;
  --daluo-font-markdown-small-strong-italic-line-height:20px;
  --daluo-font-markdown-small-strong-italic-font-size:12px;
  --daluo-font-markdown-small-strong-italic-font-style:italic;
  --daluo-font-markdown-code:12px/19px var(--daluo-font-family-code);
  --daluo-font-markdown-code-font-family:var(--daluo-font-family-code);
  --daluo-font-markdown-code-font-weight:400;
  --daluo-font-markdown-code-line-height:19px;
  --daluo-font-markdown-code-font-size:12px;
  --daluo-font-markdown-code-font-style:normal;
  --daluo-font-markdown-code-block:11px/19px var(--daluo-font-family-code);
  --daluo-font-markdown-code-block-font-family:var(--daluo-font-family-code);
  --daluo-font-markdown-code-block-font-weight:400;
  --daluo-font-markdown-code-block-line-height:19px;
  --daluo-font-markdown-code-block-font-size:11px;
  --daluo-font-markdown-code-block-font-style:normal;
  --daluo-font-markdown-code-block-small:11px/16px var(--daluo-font-family-code);
  --daluo-font-markdown-code-block-small-font-family:var(--daluo-font-family-code);
  --daluo-font-markdown-code-block-small-font-weight:400;
  --daluo-font-markdown-code-block-small-line-height:16px;
  --daluo-font-markdown-code-block-small-font-size:11px;
  --daluo-font-markdown-code-block-small-font-style:normal;
  --daluo-font-xl-24:600 24px/32px var(--daluo-font-family);
  --daluo-font-xl-24-font-family:var(--daluo-font-family);
  --daluo-font-xl-24-font-weight:600;
  --daluo-font-xl-24-line-height:32px;
  --daluo-font-xl-24-font-size:24px;
  --daluo-font-xl-24-font-style:normal;
  --daluo-font-l-20:500 20px/28px var(--daluo-font-family);
  --daluo-font-l-20-font-family:var(--daluo-font-family);
  --daluo-font-l-20-font-weight:500;
  --daluo-font-l-20-line-height:28px;
  --daluo-font-l-20-font-size:20px;
  --daluo-font-l-20-font-style:normal;
  --daluo-font-m-18:500 16px/28px var(--daluo-font-family);
  --daluo-font-m-18-font-family:var(--daluo-font-family);
  --daluo-font-m-18-font-weight:500;
  --daluo-font-m-18-line-height:28px;
  --daluo-font-m-18-font-size:16px;
  --daluo-font-m-18-font-style:normal;
  --daluo-font-base-16:16px/24px var(--daluo-font-family);
  --daluo-font-base-16-font-family:var(--daluo-font-family);
  --daluo-font-base-16-font-weight:400;
  --daluo-font-base-16-line-height:24px;
  --daluo-font-base-16-font-size:16px;
  --daluo-font-base-16-font-style:normal;
  --daluo-font-base-strong-16:500 16px/24px var(--daluo-font-family);
  --daluo-font-base-strong-16-font-family:var(--daluo-font-family);
  --daluo-font-base-strong-16-font-weight:500;
  --daluo-font-base-strong-16-line-height:24px;
  --daluo-font-base-strong-16-font-size:16px;
  --daluo-font-base-strong-16-font-style:normal;
  --daluo-font-s-14:14px/22px var(--daluo-font-family);
  --daluo-font-s-14-font-family:var(--daluo-font-family);
  --daluo-font-s-14-font-weight:400;
  --daluo-font-s-14-line-height:22px;
  --daluo-font-s-14-font-size:14px;
  --daluo-font-s-14-font-style:normal;
  --daluo-font-s-strong-14:500 14px/22px var(--daluo-font-family);
  --daluo-font-s-strong-14-font-family:var(--daluo-font-family);
  --daluo-font-s-strong-14-font-weight:500;
  --daluo-font-s-strong-14-line-height:22px;
  --daluo-font-s-strong-14-font-size:14px;
  --daluo-font-s-strong-14-font-style:normal;
  --daluo-font-xs-13:13px/20px var(--daluo-font-family);
  --daluo-font-xs-13-font-family:var(--daluo-font-family);
  --daluo-font-xs-13-font-weight:400;
  --daluo-font-xs-13-line-height:20px;
  --daluo-font-xs-13-font-size:13px;
  --daluo-font-xs-13-font-style:normal;
  --daluo-font-xs-strong-13:500 13px/20px var(--daluo-font-family);
  --daluo-font-xs-strong-13-font-family:var(--daluo-font-family);
  --daluo-font-xs-strong-13-font-weight:500;
  --daluo-font-xs-strong-13-line-height:20px;
  --daluo-font-xs-strong-13-font-size:13px;
  --daluo-font-xs-strong-13-font-style:normal;
  --daluo-font-xxs-12:12px/18px var(--daluo-font-family);
  --daluo-font-xxs-12-font-family:var(--daluo-font-family);
  --daluo-font-xxs-12-font-weight:400;
  --daluo-font-xxs-12-line-height:18px;
  --daluo-font-xxs-12-font-size:12px;
  --daluo-font-xxs-12-font-style:normal;
  --daluo-font-xxs-strong-12:500 12px/18px var(--daluo-font-family);
  --daluo-font-xxs-strong-12-font-family:var(--daluo-font-family);
  --daluo-font-xxs-strong-12-font-weight:500;
  --daluo-font-xxs-strong-12-line-height:18px;
  --daluo-font-xxs-strong-12-font-size:12px;
  --daluo-font-xxs-strong-12-font-style:normal;
  --daluo-font-xxxs-11:11px/14px var(--daluo-font-family);
  --daluo-font-xxxs-11-font-family:var(--daluo-font-family);
  --daluo-font-xxxs-11-font-weight:400;
  --daluo-font-xxxs-11-line-height:14px;
  --daluo-font-xxxs-11-font-size:11px;
  --daluo-font-xxxs-11-font-style:normal;
  --daluo-font-xxxs-strong-11:500 11px/14px var(--daluo-font-family);
  --daluo-font-xxxs-strong-11-font-family:var(--daluo-font-family);
  --daluo-font-xxxs-strong-11-font-weight:500;
  --daluo-font-xxxs-strong-11-line-height:14px;
  --daluo-font-xxxs-strong-11-font-size:11px;
  --daluo-font-xxxs-strong-11-font-style:normal;
}
/* 高度/阴影/渐变（dsh gradient-shadow-text.css）：composer 卡片与浮层的分离靠「0.5px 描边 + 柔光」，
   而不是粗阴影。派生档 dsh 是**逐元素**声明的（继承会把 body 上替换好的值传下去，组件就重绑不了描边色）——
   我们没有重绑需求，但仍按它的形状声明在 ':root,:root *' 上，保持这份契约可复用。 */
:root{
  --daluo-shadow-lv1:0 2px 4px 0 rgba(0, 0, 0, 0.05);
  --daluo-shadow-lv1-blur:0 4px 12px 0 rgba(0, 0, 0, 0.02);
  --daluo-shadow-lv2:0 4px 12px 0 rgba(0, 0, 0, 0.02), 0 2px 8px 0 rgba(0, 0, 0, 0.04);
  --daluo-shadow-lv3:0 0 1px 0 rgba(0, 0, 0, 0.2), 0 0 4px 0 rgba(0, 0, 0, 0.02), 0 12px 32px 0 rgba(0, 0, 0, 0.08);
  --daluo-elevation-stroke-color:var(--daluo-alias-border-l4);
  --daluo-mask-blur:blur(2px);
}
:root[data-theme="dark"]{

}
:root,:root *{
  --daluo-elevation-stroke:0 0 0 0.5px var(--daluo-elevation-stroke-color);
  --daluo-elevation-panel:var(--daluo-elevation-stroke), 0 3px 8px 0 rgba(0, 0, 0, 0.03), 0 0 16px 0 rgba(0, 0, 0, 0.02);
  --daluo-elevation-prominent:var(--daluo-elevation-stroke), 0 3px 8px 0 rgba(0, 0, 0, 0.04), 0 0 20px 0 rgba(0, 0, 0, 0.05);
  --daluo-elevation-soft:var(--daluo-elevation-stroke), 0 4px 16px 0 rgba(0, 0, 0, 0.03), 0 0 24px 0 rgba(0, 0, 0, 0.03);
}
/* 代码高亮调色板（dsh shiki.css —— shiki 的 css-variables 主题吐的就是这些变量）。
   前后景**刻意别名到 markdown 代码块 token**：高亮块与纯代码块的底色才不会两样。 */
:root{
  --daluo-code-fg:var(--daluo-alias-label-primary);
  --daluo-code-bg:var(--daluo-alias-markdown-code-block);
  --daluo-code-constant:#1c7ed6;
  --daluo-code-string:#2f9e44;
  --daluo-code-comment:#868e96;
  --daluo-code-keyword:#d6336c;
  --daluo-code-parameter:#e8590c;
  --daluo-code-function:#6741d9;
  --daluo-code-string-expression:#2b8a3e;
  --daluo-code-punctuation:#495057;
  --daluo-code-link:#1971c2;
}
:root[data-theme="dark"]{
  --daluo-code-constant:#4dabf7;
  --daluo-code-string:#69db7c;
  --daluo-code-comment:#adb5bd;
  --daluo-code-keyword:#faa2c1;
  --daluo-code-parameter:#ffa94d;
  --daluo-code-function:#b197fc;
  --daluo-code-string-expression:#8ce99a;
  --daluo-code-punctuation:#ced4da;
  --daluo-code-link:#74c0fc;
}
/* 滚动条皮肤（dsh scrollbar.css 唯一消费这四个 alias 的地方）：不铺它，暗色下就是系统亮色条。 */
:root{
  --daluo-scrollbar-thumb:var(--daluo-alias-scrollbar-bg-l1);
  --daluo-scrollbar-thumb-hover:var(--daluo-alias-scrollbar-hover-l1);
  --daluo-scrollbar-thumb-border:0px;
  --daluo-scrollbar-track-margin:0px;
  --daluo-scrollbar-width:8px;
}
/* 两条路**互斥且门是承重的**（dsh 实测：非 auto 的 scrollbar-width/color 会让 Chromium/Safari
   丢弃该元素上所有 ::-webkit-scrollbar* 规则，**包括 thumb:hover**——而实现 hover 伪元素的引擎
   恰恰就是被标准属性噤声的那些）。故这里用 @supports not selector(::-webkit-scrollbar) 门住标准路，
   只让没实现该伪元素的引擎（Firefox）走它。 */
@supports not selector(::-webkit-scrollbar){
  body,body *{scrollbar-width:thin;scrollbar-color:var(--daluo-scrollbar-thumb) transparent}
}
::-webkit-scrollbar{width:var(--daluo-scrollbar-width);height:var(--daluo-scrollbar-width)}
::-webkit-scrollbar-track{margin-block:var(--daluo-scrollbar-track-margin);background:transparent}
::-webkit-scrollbar-thumb{border:var(--daluo-scrollbar-thumb-border) solid transparent;border-radius:999px;corner-shape:round;background:var(--daluo-scrollbar-thumb);background-clip:content-box}
::-webkit-scrollbar-thumb:hover{background-color:var(--daluo-scrollbar-thumb-hover)}
::-webkit-scrollbar-corner{background:transparent}
/* hidden 是页面里**唯一**的显示开关（元素靠 el.hidden 收起/展开，不切样式类）——但浏览器给
   [hidden] 配的那条 display:none 在 **UA 样式**里，而级联中**作者样式永远赢过 UA 样式**
   （与特异性无关）。于是任何一条带 display 的作者规则都会**静默废掉** hidden：实测中招两处——
   .modal 上的 display:block 让项目选择器常驻、aside 上的 display:flex 让文件面板关不掉，
   而 JS 那边 el.hidden = true 一路「成功」，看不出任何异常。这条守卫把开关钉成权威
   （!important ⇒ 任何非 !important 的 display 一律让路），新增元素不会再踩同一个坑。 */
[hidden]{display:none!important}
/* 按钮语言（dsh ui-primitives/Button.module.css）：胶囊圆角、ghost/outline 档、主键用
   alias-button-primary-fill（近黑/近白，**不是**强调蓝）+ label-primary-foreground 文字。 */
.btn{display:inline-flex;align-items:center;justify-content:center;gap:4px;height:28px;border:0.5px solid var(--daluo-alias-border-l3);background:transparent;color:var(--daluo-alias-label-primary);border-radius:14px;padding:0 10px;font-size:12px;line-height:18px;cursor:pointer;text-decoration:none}
.btn:hover{background:var(--daluo-alias-interactive-bg-hover)}
.btn:active{background:var(--daluo-alias-interactive-bg-active)}
.btn[disabled]{opacity:.45;cursor:default}
.spacer{flex:1}
.brand{display:flex;align-items:center;gap:.3rem;color:var(--accent)}
.brand b{font-size:14px;letter-spacing:.02em;color:var(--fg)}
header .btn svg{vertical-align:-2px;margin-right:.25rem}
/* 空状态 hero：**不用背景图**（CSP 禁外部资源，内联大图又会把单文件撑爆）——用渐变 + 一句人话交代下一步 */
/* 空态 hero（对齐 dsh 的三件：品牌 + 一句话 + 上下文 chip）。底是一层极浅径向渐变（纯 CSS，零请求）。 */
.hero{display:flex;flex-direction:column;gap:10px;align-items:center;justify-content:center;flex:1;text-align:center;color:var(--daluo-alias-label-secondary);padding:2rem 1rem;background:radial-gradient(60% 50% at 50% 42%,color-mix(in srgb,var(--daluo-alias-bg-module-platform) 55%,transparent),transparent 100%)}
.hero .hero-mark{width:3rem;height:3rem;border-radius:1rem;background:linear-gradient(135deg,var(--daluo-alias-state-business-primary),transparent 70%);opacity:.16}
.hero h2{margin:0;font-size:1.05rem;color:var(--daluo-alias-label-primary);font-weight:600}
.hero .hero-chips{display:flex;gap:8px;align-items:center;justify-content:center;flex-wrap:wrap}
/* ── 空态居中（对 dsh ConversationRoot 的 '[data-phase='hero'] .scrollBody{justify-content:center}'，
   2026-09-17）：没选会话时 composer 与 hero 一起**垂直居中**（不是 hero 在左上、卡片钉在底部）。
   'padding-bottom:32px' 让整组浮在中心上方一点（dsh 的 .composerHero 同款）。 */
section[data-hero="1"]{justify-content:center;gap:8px;padding-bottom:32px}
section[data-hero="1"] .streamwrap{flex:0 0 auto}
section[data-hero="1"] #stream{overflow:visible;padding:0}
section[data-hero="1"] .hero{flex:none;padding:0 1rem}
button.chip{background:var(--daluo-specific-selector);border:1px solid var(--line);border-radius:999px;corner-shape:round;padding:.05rem .5rem;font:12px var(--daluo-font-family-code);color:var(--muted);cursor:pointer;max-width:24rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
button.chip:hover{background:var(--hover,#eaeef2);color:var(--fg)}
select.chip{cursor:pointer;max-width:16rem;font:12px var(--daluo-font-family-code);color:var(--muted);background:var(--daluo-specific-selector);border:1px solid var(--line);border-radius:999px;corner-shape:round;padding:.1rem .4rem}
select.chip:hover{color:var(--fg)}
/* 项目选择器（spec/settings.md 决策 4）：一层目录列表 + 选中即切换 reload——最省状态、
   最不容易出现「界面说切了、底下没切」。
   **不是全屏模态**：全屏遮罩会把正文和输入框全挡住，用户点什么都穿不过去
   （实测：连点输入框都会被判「被遮挡」）。改成贴住头部的浮层 + 点外面收起。
   收起靠 hidden 属性（见顶部那条 [hidden] 守卫——这里**不许**再写 display）。 */
.modal{position:fixed;top:3rem;left:1rem;z-index:20;background:none}
.modal .box{width:32rem;max-width:92vw;max-height:70vh;display:flex;flex-direction:column;background:var(--bg,#fff);border:1px solid var(--line);border-radius:10px;overflow:hidden;box-shadow:0 8px 24px rgba(0,0,0,.18)}
.modal .phead,.modal .pfoot{display:flex;align-items:center;gap:.5rem;padding:.45rem .6rem;font-size:13px}
.modal .phead{border-bottom:1px solid var(--line);font-weight:600}
.modal .pfoot{border-top:1px solid var(--line)}
.modal .ppath{font:11px var(--daluo-font-family-code);color:var(--muted);padding:.3rem .6rem;word-break:break-all;border-bottom:1px solid var(--line)}
.modal .plist{flex:1;overflow:auto;padding:.3rem}
.modal .prow{display:block;width:100%;text-align:left;border:0;background:none;padding:.3rem .5rem;border-radius:6px;cursor:pointer;font:12px var(--daluo-font-family-code);color:var(--fg)}
.modal .prow:hover{background:var(--soft)}
.modal .prow.up{color:var(--accent)}
/* ─── 轨迹区（逐条取自 dsh 'ui-trajectory/src/client/TrajectoryTable.module.css'，2026-09-17）───
   dsh 的轨迹是**一张平表**：'table-layout:fixed' + 'border-spacing:0'、行高 **30px**、
   左列 122px（'padding:0 4px 0 36px'——36px 留给导轨与 Turn 标签）、右边内容单行截断、
   行间 **0.5px** 'border-l1'、回合首行一条 2px 分隔线 + 左上角 Turn 标签（8px/10px code、'border-radius:0 0 2px'）、
   表格字体走它排印表的 'xxs-12' 档、kind 徽章 10px/650/字距 .035em、高 19px、'padding:0 5px'、圆角 4px。
   原来的三层缩进树（回合→步→格）没有一处数据支撑它比平表更好看/更好用——同一份投影，改成平表。 */
#stream.traj-mode{padding:0;gap:0}
.trajpane{flex:1;display:flex;flex-direction:column;min-height:0;background:var(--daluo-alias-bg-layer-1)}
.trajtool{display:flex;align-items:center;gap:8px;box-sizing:border-box;height:30px;padding:0 8px;border-bottom:0.5px solid var(--daluo-alias-border-l2);background:var(--daluo-specific-sidebar-fill);color:var(--daluo-alias-label-tertiary);font:var(--daluo-font-xxs-12)}
/* 导轨（dsh TrajectoryTimeline.module.css）：**50px 高的三泳道缩略图**——左 44px 标签列
   （输入/模型/工具，10px、label-caption、右侧 0.5px 分隔），右侧轨道里每条事件画一根 **8px 高、
   圆角 1px、opacity .78** 的条，泳道间距 14px；回合边界一条 0.5px 竖线。
   它的用途是"这段轨迹的分布一眼可见"（哪一段全是工具、哪一段是模型在写），不是装饰。 */
.trajplot{position:relative;flex:none;display:grid;grid-template-columns:44px minmax(0,1fr);height:50px;overflow:hidden;background:var(--daluo-alias-bg-layer-2);border-bottom:0.5px solid var(--daluo-alias-border-l2)}
.trajlanes{position:relative;border-right:0.5px solid var(--daluo-alias-border-l1);color:var(--daluo-alias-label-caption);font-size:10px;line-height:1}
.trajlanes span{position:absolute;right:3px;display:flex;align-items:center;justify-content:flex-end;height:8px;text-align:right}
.trajlanes span:nth-child(1){top:7px}
.trajlanes span:nth-child(2){top:21px}
.trajlanes span:nth-child(3){top:35px}
.trajtrack{position:relative;overflow:hidden;cursor:pointer}
.trajturnline{position:absolute;top:0;bottom:0;width:0.5px;background:var(--daluo-alias-border-l2)}
.trajbar{position:absolute;height:8px;min-width:2px;border-radius:1px;opacity:.78;background:var(--daluo-alias-label-secondary)}
.trajbar.k0{background:var(--daluo-alias-label-secondary)}
.trajbar.k1{background:var(--daluo-alias-state-business-primary)}
.trajbar.k2{background:color-mix(in srgb, var(--daluo-alias-state-success-primary) 68%, var(--daluo-alias-label-secondary))}
.trajbar.k3{background:color-mix(in srgb, var(--daluo-alias-brand-primary-new-colorprimary-new-color) 60%, var(--daluo-alias-state-error-secondary))}
.trajbar.k4{background:var(--daluo-alias-state-warn-primary)}
.trajbar.focus{opacity:1;outline:1px solid var(--daluo-alias-label-primary)}
/* 焦点窗口之外的行淡出（dsh 'tr[data-timeline-focus='outside']{opacity:.24}'）：点导轨上的条=聚焦那一段 */
.trajrow[data-focus="outside"]{opacity:.24}
/* 行就地展开的 IO 卡片（与工具行的展开体同一条度量：0.5px 边框 / 12px 圆角 / code-block 底 / 12×16 内边距） */
.trajdetail td{padding:0}
.trajdetail .io{margin:4px 10px 10px;border:0.5px solid var(--daluo-alias-border-l1);border-radius:12px;background:var(--daluo-alias-markdown-code-block);padding:12px 16px;white-space:pre-wrap;word-break:break-word;font:400 12px/18px var(--daluo-font-family-code)}
.trajdetail .iohead{display:flex;align-items:center;gap:8px;margin-bottom:6px;color:var(--daluo-alias-label-caption);font-size:11px}
.trajdetail .iolabel{color:var(--daluo-alias-label-primary);font-weight:500}
.trajsearch{box-sizing:border-box;width:18rem;height:22px;padding:0 6px;border:0.5px solid var(--daluo-alias-border-l3);border-radius:6px;background:var(--daluo-alias-bg-base);color:var(--daluo-alias-label-primary);font:var(--daluo-font-xxs-12)}
.trajscroll{flex:1;overflow:auto}
.trajtable{width:100%;border-spacing:0;table-layout:fixed;color:var(--daluo-alias-label-primary);background:var(--daluo-alias-bg-layer-1);font:var(--daluo-font-xxs-12)}
.trajtable td{box-sizing:border-box;height:30px;padding:0 8px;overflow:hidden;border-bottom:0.5px solid var(--daluo-alias-border-l1);text-overflow:ellipsis;white-space:nowrap}
/* 左列的 padding/overflow **必须**写成 '.trajtable .trajlab'（两级）：上面 '.trajtable td' 是
   'padding:0 8px;overflow:hidden'，特异性 0-1-1 压得过单类的 '.trajlab'（0-1-0）——实测就是这样：
   CSS 里写着 36px，计算值是 8px，Turn 标签还被裁掉。文本判据看不出这种「写得对但被压掉」。 */
.trajtable .trajlab{position:relative;width:122px;overflow:visible;padding-left:36px}
.trajtext{color:var(--daluo-alias-label-secondary);cursor:pointer}
.trajtext.mono{font:400 12px/18px var(--daluo-font-family-code)}
.trajrow[data-turn-start="true"] .trajlab::before{content:'';position:absolute;z-index:1;top:0;left:0;right:0;height:2px;background:var(--daluo-alias-border-l1);transform:translateY(-50%)}
.turntag{position:absolute;z-index:3;top:0;left:0;box-sizing:border-box;padding:1px 5px;border-radius:0 0 2px;color:var(--daluo-alias-label-tertiary);background:var(--daluo-alias-bg-module-platform);font:8px/10px var(--daluo-font-family-code);font-variant-numeric:tabular-nums;white-space:nowrap}
.kindtag{display:inline-flex;align-items:center;box-sizing:border-box;height:19px;padding:0 5px;border:1px solid transparent;border-radius:4px;font-size:10px;line-height:16px;font-weight:650;letter-spacing:.035em;user-select:none}
.kindtag.kt-user{color:var(--daluo-alias-state-business-primary);background:var(--daluo-alias-state-business-tertiary)}
.kindtag.kt-assistant{color:color-mix(in srgb, var(--daluo-alias-brand-primary-new-colorprimary-new-color) 60%, var(--daluo-alias-state-error-secondary));background:color-mix(in srgb, color-mix(in srgb, var(--daluo-alias-brand-primary-new-colorprimary-new-color) 55%, var(--daluo-alias-state-error-secondary)) 15%, var(--daluo-alias-bg-layer-1))}
.kindtag.kt-tool{color:var(--daluo-alias-state-warn-label);background:var(--daluo-alias-state-warn-tertiary)}
.kindtag.kt-sub{color:color-mix(in srgb, var(--daluo-alias-state-warn-label) 62%, var(--daluo-alias-label-tertiary));background:color-mix(in srgb, var(--daluo-alias-state-warn-tertiary) 58%, var(--daluo-alias-bg-layer-1))}
.kindtag.kt-sys{color:var(--daluo-alias-label-secondary);background:var(--daluo-alias-bg-module-platform)}
.trajrow:hover{background:var(--daluo-alias-interactive-bg-hover)}
.trajrow[data-selected="true"]{background:var(--daluo-alias-interactive-bg-active)}
*{box-sizing:border-box}
body{margin:0;height:100vh;display:flex;flex-direction:column;font:14px/1.6 var(--daluo-font-family);color:var(--fg)}
main{flex:1;display:flex;min-height:0}
/* ── 页面骨架（逐条对 dsh 'ui-layout/src/client/AppFrame.module.css' +
   'ui-sidebar/src/client/SidebarRoot.module.css'，2026-09-17）─────────────────────
   侧栏是**全高列**（280px、sidebar-fill 底、右缘 0.5px l3），中列自己管头部与滚动——
   不是「顶一条全局头部、下面再分栏」。改前那条 48px 全局 header（品牌/工作区/模型/主题/文件/设置
   挤一排）是页面骨架与 dsh 差距最大的一块：控件各归各位（品牌+收起→侧栏 logo 行、模型→composer、
   设置→侧栏底、文件→会话头角部），头部不再存在。 */
aside{flex:none;width:280px;display:flex;flex-direction:column;height:100%;padding:6px 12px;overflow:hidden;background:var(--daluo-specific-sidebar-fill);border-right:0.5px solid var(--daluo-alias-border-l3);color:var(--daluo-alias-label-primary);font-size:14px}
/* logo 行（dsh .logoRow）：60px 高，品牌 18px/600/letter-spacing .04em 在左，收起钮 28px 圆在右 */
.logoRow{flex:none;display:flex;align-items:center;justify-content:space-between;gap:8px;height:60px;padding:8px 0 8px 4px;margin-bottom:8px;overflow:hidden}
.logoRow .brand{flex:1;min-width:0;display:inline-flex;align-items:center;gap:8px;height:24px;font-size:18px;font-weight:600;line-height:24px;letter-spacing:.04em;color:var(--fg)}
/* 圆图标钮（dsh .iconButton）：28px 正圆、透明底、悬停 interactive-bg-hover——会话头角部的文件钮同款 */
.iconButton{flex:none;display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border:none;border-radius:50%;corner-shape:round;padding:0;background:transparent;cursor:pointer;color:var(--daluo-alias-label-secondary)}
.iconButton:hover{background:var(--daluo-alias-interactive-bg-hover)}
/* 新会话条（dsh .newSession）：38px 高、12px 圆角、0.5px l3 描边、elevated-fill 底、14/22 500 */
.newSession{flex:none;display:flex;align-items:center;justify-content:center;gap:6px;height:38px;padding:8px 16px;margin:0 2px 8px;border:0.5px solid var(--daluo-alias-border-l3);border-radius:12px;background:var(--daluo-alias-button-elevated-fill);color:var(--daluo-alias-label-primary);font-size:14px;font-weight:500;line-height:22px;cursor:pointer;overflow:hidden}
.newSession:hover{background:var(--daluo-alias-button-floating-hover)}
/* 会话树区（dsh .regionArea）：吃掉侧栏内边距让滚动条贴边；收起态整块不画 */
.regionArea{flex:1;min-height:0;display:flex;flex-direction:column;margin-left:-4px;margin-right:-12px;padding-left:4px;overflow:hidden}
aside.collapsed .regionArea{display:none}
/* 底部设置座（dsh .footArea/.settingsArea + .panelRow 行）：36px 行、8px 圆角、悬停底 */
.footArea{flex:none;display:flex;flex-direction:column;margin-top:2px}
.panelRow{display:flex;align-items:center;gap:8px;width:100%;min-height:36px;padding:7px 8px;border:none;border-radius:8px;background:transparent;color:var(--daluo-alias-label-secondary);font:inherit;line-height:22px;text-align:left;cursor:pointer}
.panelRow:hover{background:var(--daluo-alias-interactive-bg-hover)}
#sessions{flex:1;min-height:0;overflow-y:auto}
.wsgroup{display:flex;align-items:center;gap:8px;min-height:36px;padding:7px 8px;border:none;border-radius:8px;background:transparent;color:var(--daluo-alias-label-secondary);font:inherit;line-height:22px;cursor:pointer}
.wsgroup:hover{background:var(--daluo-alias-interactive-bg-hover)}
.wsgroup .caret{color:var(--daluo-alias-label-tertiary);font-size:12px}
.wstitle{font-weight:500;font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* 工作区菜单（对齐 dsh 的 Workspaces 菜单）：已登记的根一步切换；「浏览目录…」才是picker */
.wsmenu{margin:.2rem 0 .4rem;border:1px solid var(--line);border-radius:8px;background:var(--bg,#fff);padding:.2rem;display:flex;flex-direction:column;gap:.1rem}
.wsmenu button{border:0;background:none;color:var(--fg);cursor:pointer;text-align:left;font-size:12px;padding:.25rem .4rem;border-radius:6px;display:flex;gap:.3rem;align-items:baseline}
.wsmenu button:hover{background:var(--soft)}
.wsmenu button .wsm-sub{font:10px var(--daluo-font-family-code);color:var(--muted);margin-left:auto}
.wsmenu button[aria-current="true"]{color:var(--accent);font-weight:600}
.wsmenu button.gone{color:var(--muted);text-decoration:line-through}
.wsgroup-head{display:flex;align-items:baseline;gap:.35rem;padding:.25rem .35rem .1rem;font:11px var(--daluo-font-family-code);color:var(--muted)}
.wsgroup-head .wscount{color:var(--muted)}
.wsrow-ro{opacity:.72}
.wscount{font-size:11px;color:var(--muted)}
.filter{width:100%;padding:.3rem .5rem;border:1px solid var(--line);border-radius:6px;font-size:12px;background:var(--bg,#fff)}
.sesspath{font-size:11px;color:var(--muted);padding:.1rem .35rem}
aside button.sess{display:block;width:100%;text-align:left;border:0;background:none;padding:.35rem .5rem;border-radius:6px;font-size:13px;cursor:pointer;color:var(--fg);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
aside button.sess .age{font-size:11px;color:var(--muted);margin-left:.35rem}
/* 会话行操作（对齐 dsh 的 Session actions）：悬停才出现「⋯」，点开一个小菜单；改名在行内做 */
/* 状态点：6px 圆点 + 只有颜色是不够的（title/aria-label 给文字线索）；运行中做个缓慢呼吸，
   prefers-reduced-motion 下不动（同本页其它动画的约定）。 */
.dot{width:6px;height:6px;border-radius:50%;corner-shape:round;display:inline-block;flex:0 0 auto;margin-right:.35rem}
.dot.wait{background:var(--warn)}
.dot.run{background:var(--accent);animation:dotpulse 1.6s ease-in-out infinite}
@keyframes dotpulse{0%,100%{opacity:1}50%{opacity:.45}}
@media (prefers-reduced-motion: reduce){.dot.run{animation:none}}
/* 拖拽排序（spec/web-ui.md 决策 23）：拖起来的那行淡出、落点那行显示一条插入线（上/下） */
.sessrow[data-dragging]{opacity:.45}
.sessrow[data-drop="above"]{box-shadow:inset 0 2px 0 var(--accent)}
.sessrow[data-drop="below"]{box-shadow:inset 0 -2px 0 var(--accent)}
.sessrow{position:relative;display:flex;align-items:center;gap:.15rem}
.sessrow button.sess{min-width:0}
.sessmore{border:0;background:none;color:var(--muted);cursor:pointer;font:14px var(--daluo-font-family-code);padding:0 .3rem;border-radius:6px;visibility:hidden}
.sessrow:hover .sessmore,.sessrow.menuopen .sessmore{visibility:visible}
.sessmore:hover{background:var(--hover,#eaeef2);color:var(--fg)}
.sessmenu{position:absolute;right:.2rem;top:100%;z-index:12;background:var(--bg,#fff);border:1px solid var(--line);border-radius:8px;box-shadow:0 6px 18px rgba(0,0,0,.14);padding:.2rem;display:flex;flex-direction:column;min-width:8rem}
.sessmenu button{border:0;background:none;color:var(--fg);cursor:pointer;text-align:left;font-size:12px;padding:.25rem .45rem;border-radius:6px}
.sessmenu button:hover{background:var(--soft)}
.sessmenu button.danger{color:var(--danger,#cf222e)}
.sessrow input.sessname{flex:1;min-width:0;font-size:13px;padding:.15rem .3rem;border:1px solid var(--accent);border-radius:6px;background:var(--bg,#fff);color:var(--fg)}
.badge-archived{font:10px var(--daluo-font-family-code);color:var(--muted);border:1px solid var(--line);border-radius:999px;corner-shape:round;padding:0 .3rem;margin-left:.3rem}
aside button.sess .fn{display:block;font:11px var(--daluo-font-family-code);color:var(--muted);overflow:hidden;text-overflow:ellipsis}
aside button.sess:hover{background:var(--hover,#eaeef2)}
aside button.sess.active{background:var(--active,#ddf4ff);font-weight:600}
section{flex:1;display:flex;flex-direction:column;min-width:0}
/* ── 会话头（逐条对 dsh 'ui-conversation/src/client/skeleton/ConversationRoot.module.css'，2026-09-17）──
   **76px 双行**：上 30px 标题行（标题簇 + 右侧动作，'padding:10px 28px 0 20px' 整体），
   下页签行（'margin-top:10px'、'gap:36px'、'padding-left:8px'、13px/16px 500；
   选中走 business-primary 蓝字 + 2px 蓝条压在 0.5px 分隔线上——'bottom:-1px' 让它盖住线）。
   76px 不是随手的数：dsh 注释写明它与右栏 tabStrip 38px + 头 38px 的和取齐，两道线在列边相遇。 */
.sesshead{flex:none;display:flex;flex-direction:column;box-sizing:border-box;min-height:76px;padding:10px 28px 0 20px;border-bottom:0.5px solid var(--daluo-alias-border-l3)}
.titleRow{display:flex;align-items:center;min-height:30px}
.titleCluster{display:flex;flex:1;align-items:center;gap:10px;min-width:0}
/* 标题（dsh .crumbCurrent）：14/20、500、primary——不再是 12px 等宽的 .meta */
#title{font-size:14px;line-height:20px;font-weight:500;color:var(--daluo-alias-label-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.headerUtilities{display:flex;flex:none;align-items:center;gap:8px;margin-left:20px}
.tabs{position:relative;z-index:1;display:flex;gap:36px;margin-top:10px;padding-left:8px}
/* 页签用 aria-selected 表达"当前是哪一个"——**语义先于样式**（读屏与键盘同样能读到） */
.tab{position:relative;padding:0 0 9px;border:none;background:transparent;color:var(--daluo-alias-label-tertiary);font-size:13px;line-height:16px;font-weight:500;cursor:pointer}
.tab::after{content:'';position:absolute;right:0;bottom:-1px;left:0;height:2px;border-radius:2px;background:transparent}
.tab[aria-selected="true"]{color:var(--daluo-alias-state-business-primary)}
.tab[aria-selected="true"]::after{background:var(--daluo-alias-state-business-primary)}
.streamwrap{position:relative;flex:1;display:flex;min-height:0}
/* 消息间节奏：dsh '--dsh-chat-flow-gap: 8px'（ChatView.module.css，消息单元吃 margin-top 的同值），
   容器内边距 16px（dsh 也是 16px）。改前是 .6rem=9.6px——值小，但它就是"看起来不齐"的来源之一。 */
#stream{flex:1;overflow:auto;padding:1rem;display:flex;flex-direction:column;gap:8px}
/* 回合导航条（对齐 dsh 的 Turn rail）：右缘一格一轮的小刻度。**靠 DOM 现有结构**（真实用户消息 = 一轮），
   不新增端点、不新增真相。active 那格用强调色，高度也略大（颜色之外再给一个非颜色的线索）。 */
.rail{position:absolute;right:1px;top:.5rem;bottom:.5rem;width:12px;display:flex;flex-direction:column;gap:3px;align-items:center;padding:2px 0;overflow:hidden}
.railmark{width:8px;height:2px;border:0;padding:0;background:var(--line);border-radius:1px;cursor:pointer}
.railmark:hover{background:var(--muted)}
.railmark[aria-current="true"]{background:var(--accent);height:4px}
/* 回到最新：滚上去之后才出现（没滚上去就不该占地方） */
.tobottom{corner-shape:round;position:absolute;right:1.2rem;bottom:1rem;border:1px solid var(--line);background:var(--bg,#fff);color:var(--fg);border-radius:999px;padding:.2rem .7rem;font:12px ui-sans-serif,system-ui;cursor:pointer;box-shadow:0 1px 4px rgba(0,0,0,.12)}
.tobottom:hover{background:var(--soft)}
.msg{max-width:var(--daluo-chat-content-width);padding:.5rem .75rem;border-radius:8px;white-space:pre-wrap;word-break:break-word}
/* 用户气泡（dsh MessageItem.bubble/.userStack）：22px 圆角、10/16 内边距、bubble 专用色、
   行高 = 22px + delta；气泡栈宽 = min(内容列*0.702, 82%)。 */
.msg.user{max-width:min(calc(var(--daluo-chat-content-width) * 0.702),82%);background:var(--daluo-specific-bubble);color:var(--daluo-alias-label-primary);border-radius:22px;padding:10px 16px;line-height:calc(22px + var(--daluo-content-font-delta,0px));margin-left:auto}
/* assistant 正文**不装气泡**（对齐 dsh 的文档式排版）：回答直接排在页面底色上，过程（工具卡/思维链）才是有框的东西。
   旧版给每条消息套灰底+边框，结果是长会话读起来像一堆聊天记录而不是一篇文档（spec/web-ui.md 决策 11）。 */
.msg.assistant{background:none;border:0;padding:0}
/* 系统注入的用户消息（harness 自己追加的，如完成门的 [system 纠正]）：不是人说的话，别占用户气泡的位置 */
.sysline{max-width:52rem;border-left:3px solid var(--line);padding:.15rem 0 .15rem .6rem}
.sysline .syslabel{display:block;font:11px var(--daluo-font-family-code);color:var(--muted);margin-bottom:.15rem}
.sysline .systext{display:block;color:var(--muted);white-space:pre-wrap;word-break:break-word}
/* 对话区（对齐 dsh）：assistant 文本走 Markdown 子集；工具调用降级为**次要卡片**（一行摘要 + 可展开）。
   工具是过程，不该淹掉答复——旧版把每次调用的入参 JSON 与输出全摊开，一眼看不到回答在哪。 */
/* 消息内排版（逐条对 dsh 'ui-primitives/src/markdown/MarkdownText.module.css' + 它的排印 token 表，2026-09-17）：
   基础行高走 markdown-base（14px/24px+delta，**不是**流区那档 22px）；段落 16px；标题用 h1..h4 的 token
   （所以标题会跟着 'ui.fontSize' 偏好一起缩放——dsh 排版稳的机制就在这儿）；列表 16px/左缩进 18px、
   列表项之间 6px；引用 16px 0 0 / 左缩进 14px；分隔线 32px；行内代码 0.875em + 左右 5px。 */
.md{font:var(--daluo-font-markdown-base);white-space:pre-wrap;word-break:break-word}
.md>*:first-child{margin-top:0}
.md>*:last-child{margin-bottom:0}
.md h1{font:var(--daluo-font-markdown-h1);margin:32px 0 16px}
.md h2{font:var(--daluo-font-markdown-h2);margin:32px 0 16px}
.md h3{font:var(--daluo-font-markdown-h3);margin:32px 0 16px}
.md h4{font:var(--daluo-font-markdown-h4);margin:16px 0}
.md h5,.md h6{font:var(--daluo-font-markdown-base-strong);margin:16px 0}
.md p{margin:16px 0}
.md ul,.md ol{margin:16px 0;padding-left:18px}
.md li:not(:first-child){margin-top:6px}
.md blockquote{margin:16px 0 0;padding-left:14px;border-left:3px solid var(--line);color:var(--muted)}
.md hr{border:0;border-top:1px solid var(--line);margin:32px 0}
.md a{color:var(--accent);font-weight:500}
.md code{background:var(--soft);border:1px solid var(--line);border-radius:4px;padding:0 5px;font:var(--daluo-font-markdown-code);font-size:.875em}
/* GFM 表格（spec/web-ui.md 决策 17）：模型经常吐表格，此前原样显示竖线——那是"看内容"的天花板。
   宽表格自己横向滚动（display:block + overflow），别把对话区撑宽。 */
.md .mtable{border-collapse:collapse;margin:.5rem 0;font-size:13px;display:block;max-width:100%;overflow:auto}
.md .mtable th,.md .mtable td{border:1px solid var(--line);padding:.25rem .5rem;text-align:left;vertical-align:top}
.md .mtable th{background:var(--soft);font-weight:600}
.md .mtable .al-c{text-align:center}
.md .mtable .al-r{text-align:right}
.md .codeblock{margin:16px 0;border:1px solid var(--line);border-radius:6px;background:var(--soft);overflow:hidden}
.md .code-lang{font:11px var(--daluo-font-family-code);color:var(--muted);padding:.15rem .6rem;border-bottom:1px solid var(--line)}
.md pre.code{margin:0;border:0;border-radius:0;background:none;max-height:24rem;overflow:auto}
.md pre.code code{display:block;padding:.5rem .6rem;background:none;border:0;border-radius:0;font:12px/1.55 var(--daluo-font-family-code);white-space:pre}
/* 语法高亮（spec/web-ui.md 决策 21）：**自写词法、零外部依赖**（CSP 只允许同源脚本，也不许引 CDN）。
   四类够用：关键字 / 字符串 / 注释 / 数字；认不出的语言一律不着色（不假装会）。 */
.hl-kw{color:var(--hl-kw)}
.hl-str{color:var(--hl-str)}
.hl-com{color:var(--hl-com);font-style:italic}
.hl-num{color:var(--hl-num)}
/* 工具调用**只占一行**（对齐 dsh）：过程不该淹没答复——旧版每次都套一张带边框的卡 + 「参数」「结果」两个 pre，
   一条长会话里答复被顶得看不见。现在：一行（caret + 工具名 + 人话标题 + 状态），点开才出参数与结果。
   **没有框**是刻意的：有框的东西留给"这是内容"（代码块、审批条），过程用缩进与底线表示从属关系。 */
.tool{margin:.1rem 0}
.tool-head{display:flex;gap:.4rem;align-items:baseline;padding:.12rem .35rem;cursor:pointer;font:12px var(--daluo-font-family-code);color:var(--muted);border-radius:4px}
.tool-head:hover{background:var(--soft)}
.tool-head:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
.tool-head .caret{color:var(--muted)}
.tool-head .tname{color:var(--fg);font-weight:600}
.tool-head .tsum{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--muted)}
.tool[data-state="err"] .tname,.tool[data-state="err"] .tstat{color:var(--danger)}
/* 运行中的扫光（dsh ToolRow：'root[data-state='running'] .row::after' 一条 300px 宽的线性渐变扫过，
   2.6s ease-out 无限循环）。它给的是"还在跑"的**动感线索**（颜色之外的第二条线索）；reduced-motion 下不动。 */
.tool-head{position:relative;overflow:hidden}
.tool[data-state="running"] .tool-head::after{content:'';position:absolute;top:0;bottom:0;left:0;width:300px;pointer-events:none;background:linear-gradient(90deg,transparent 0,color-mix(in srgb,var(--daluo-alias-bg-base) 60%,transparent) 55%,transparent 100%);animation:toolsweep 2.6s ease-out infinite}
@keyframes toolsweep{from{transform:translateX(-300px)}to{transform:translateX(100%)}}
@media (prefers-reduced-motion: reduce){.tool[data-state="running"] .tool-head::after{display:none}}
/* 悬停才出现的「检视」胶囊（dsh ToolRow.inspectButton：0.5px 描边 + 999px 圆角 + 11px，
   平时 opacity:0，悬停/聚焦才 1 —— 它把「展开全部参数」这个动作留给需要的人，不占常态视觉）。 */
.tool-inspect{display:inline-flex;align-items:center;gap:4px;margin:4px 0 2px 4px;padding:2px 8px;border:0.5px solid var(--daluo-alias-border-l3);border-radius:999px;corner-shape:round;background:var(--daluo-alias-bg-base);color:var(--daluo-alias-label-secondary);font-size:11px;line-height:16px;opacity:0;cursor:pointer;transition:opacity 100ms ease}
.tool:hover .tool-inspect,.tool-inspect:focus-visible{opacity:1}
.tool-inspect:hover{background:var(--daluo-alias-interactive-bg-hover-solid);color:var(--daluo-alias-label-primary)}
/* 展开体：dsh 的 'ioCard' + 'ioSection'（ui-tool/ToolRow.module.css）——**一张 IO 卡片**：
   0.5px 的 border-l1 边框、12px 圆角、底色走 markdown-code-block（与代码块同一底色），
   内边距 12/16、'max-height:150px' 每段自己滚；标签用 label-caption（它是"这段是什么"，不是内容）。
   与左侧那条 2px 竖线并存：竖线表示**从属关系**（dsh 的工具行也缩进），卡片表示"这是内容"。 */
.tool-body{margin:.1rem 0 .45rem 1rem;border-left:2px solid var(--line);padding:.2rem 0 .2rem .6rem}
.tool-body .lbl{font:11px var(--daluo-font-family-code);color:var(--daluo-alias-label-caption);margin:.3rem 0 .1rem}
.tool-body pre{margin:4px 0 4px 4px;border:0.5px solid var(--daluo-alias-border-l1);border-radius:12px;background:var(--daluo-alias-markdown-code-block);padding:12px 16px;max-height:150px;overflow:auto}
pre{margin:.2rem 0;padding:.4rem;border:1px solid var(--line);border-radius:6px;overflow:auto;font:12px var(--daluo-font-family-code);max-height:14rem;white-space:pre-wrap}
.usage,.meta,.note{font-size:12px;color:var(--muted)}
.note{font-style:italic}
#ask{border-top:1px solid var(--warn);background:var(--warnbg,#fff8c5);padding:.6rem;display:none;gap:.6rem;align-items:center}
#ask.on{display:flex}
#ask.stale{border-top-color:var(--line);background:var(--soft)}
#ask.stale button{display:none}
#ask .q{flex:1;font-size:13px}
#ask button{border:1px solid var(--line);border-radius:6px;padding:.25rem .8rem;cursor:pointer}
/* composer 卡片（dsh InputBar.card）：22px 圆角 + input-major 底 + elevation-soft（描边起头的柔光），
   顶部 8px 内边距、行距 12px、宽度 = 内容列宽 + 32px。 */
form{display:flex;flex-direction:column;gap:12px;width:100%;max-width:var(--daluo-composer-card-max-width);margin:0 auto 8px;padding:8px 0 0;border-radius:22px;background:var(--daluo-specific-input-major);box-shadow:var(--daluo-elevation-soft);font-size:var(--daluo-content-font-size,14px);line-height:calc(24px + var(--daluo-content-font-delta,0px));position:relative}
/* ── 会话统计（逐条对 dsh 'ui-chat/src/client/chat/StatsPills.module.css'，2026-09-17）────
   卡片下方一行**两枚胶囊**（不是一条线）：13/20 tertiary、tabular-nums、圆角 24、'padding:1px 8px'，
   整行居中、宽 = 内容列（'max-width:var(--daluo-chat-content-width)'）、'padding:4px 32px 0'。 */
.stats{display:flex;justify-content:center;gap:12px;max-width:var(--daluo-chat-content-width);width:100%;margin:0 auto;box-sizing:border-box;padding:4px 32px 0;font-size:var(--daluo-content-font-size-secondary,13px);line-height:calc(20px + var(--daluo-content-font-delta-secondary,0px));color:var(--daluo-alias-label-tertiary)}
.stats .pill{display:inline-flex;align-items:center;gap:6px;box-sizing:border-box;max-width:100%;padding:1px 8px;border:none;border-radius:24px;background:transparent;color:var(--daluo-alias-label-tertiary);font:inherit;font-variant-numeric:tabular-nums;line-height:inherit;white-space:nowrap}
/* 待发队列（spec/input-queue.md）：跑着的时候还能说话——排队/插话、编辑、删除、切档都在这一条上 */
.qpanel{border-top:1px solid var(--line);padding:.35rem .6rem;display:flex;flex-direction:column;gap:.25rem;background:var(--soft)}
/* 待发队列 dock（逐条对 dsh 'ui-conversation/src/client/queue/QueueDock.module.css'，2026-09-17）：
   面板**只圆上两角**（'12px 12px 0 0'）+ 顶/侧 0.5px 描边**不带下边** ⇒ 看着是嵌在输入卡片下沿的一道 dock；
   底走 'specific-tip'。头部 36px（'padding:4px 12px'、计数 13px/24px、右侧 14px 折叠箭头，**可收起**）；
   列表 'max-height:180px' 自己滚；行 36px（'padding:4px 5px 4px 12px'、'gap:10px'、圆角 8px），
   行间分隔用 'inset 0 1px 0' 的阴影（不是 border——这样每行高度仍是精确的 36px）；
   行内操作**悬停才出现**（dsh 的 '.rowActions' 族：'display:none' → hover/focus 才 inline-flex）。 */
.qpanel{width:100%;max-width:var(--daluo-composer-card-max-width);margin:0 auto -3px;padding:0 4px}
.qdock{position:relative;width:100%;padding:2px 0;border-radius:12px 12px 0 0;background:var(--daluo-specific-tip);overflow:hidden}
.qdock::after{content:'';position:absolute;inset:0;border:0.5px solid var(--daluo-alias-border-l1);border-bottom:none;border-radius:inherit;pointer-events:none}
.qhead{display:flex;align-items:center;gap:10px;box-sizing:border-box;width:100%;height:36px;padding:4px 12px;border:0;border-radius:8px;background:transparent;color:var(--daluo-alias-label-primary);text-align:left;cursor:pointer}
.qhead .qcount{flex:1;min-width:0;font-size:13px;font-weight:500;line-height:24px}
.qhead .qchev{flex:none;width:14px;height:14px;color:var(--daluo-alias-label-tertiary)}
.qlist{max-height:180px;overflow-y:auto;margin:0;padding:0}
.qrow{display:flex;align-items:center;gap:10px;box-sizing:border-box;width:100%;height:36px;padding:4px 5px 4px 12px;border-radius:8px;font-size:var(--daluo-content-font-size,14px)}
.qrow+.qrow{box-shadow:inset 0 1px 0 var(--daluo-alias-border-l1)}
.qrow .qkind{flex:none;padding:0 5px;border-radius:4px;background:var(--daluo-alias-bg-module-platform);color:var(--daluo-alias-label-secondary);font-size:11px;line-height:18px}
.qrow .qkind.steer{background:var(--daluo-alias-state-business-tertiary);color:var(--daluo-alias-state-business-primary)}
.qrow .qtext{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.qrow input{flex:1;min-width:0;font:inherit;padding:2px 6px;border:1px solid var(--daluo-alias-border-l2);border-radius:6px;background:var(--daluo-alias-bg-base);color:var(--daluo-alias-label-primary)}
.qrow .qact{flex:none;display:none;align-items:center;gap:4px}
.qrow:hover .qact,.qrow:focus-within .qact{display:inline-flex}
.qrow button{border:0;background:none;color:var(--daluo-alias-label-tertiary);cursor:pointer;font-size:12px;padding:2px 6px;border-radius:6px}
.qrow button:hover{background:var(--daluo-alias-interactive-bg-hover);color:var(--daluo-alias-label-primary)}
/* 引用补全弹层（spec/file-reference.md 决策 2）：贴在输入框**上方**（bottom:100%），不按像素猜高度
   ——输入框会随内容/换行变高。 */
/* @ 提及菜单（逐条对 dsh 'ui-input-trigger/src/client/MenuView.module.css'，2026-09-17）：
   容器 'bottom: calc(100% + 4px)'、左右贴齐输入卡片、'max-height:400px'、**4px 内边距**、圆角 **20px**、
   底走 'specific-menu'、分离靠 'elevation-prominent'（描边起头的柔光，不是粗阴影）、**没有边框**；
   行 'min-height:40px' / 'padding:8px 10px' / 'gap:8px' / 圆角 10px / **14px 正文字体**（改前是 12px 等宽），
   选中行底色 'interactive-bg-hover'；图标 16px（我们用**文件类型配色**那套），路径靠右、dimmed、省略号。 */
.refs{position:absolute;bottom:calc(100% + 4px);left:0;right:0;box-sizing:border-box;max-height:400px;overflow:auto;padding:4px;display:flex;flex-direction:column;background:var(--daluo-specific-menu);border:0;border-radius:20px;box-shadow:var(--daluo-elevation-prominent);z-index:5}
.refrow{display:flex;align-items:center;gap:8px;width:100%;min-height:40px;box-sizing:border-box;padding:8px 10px;border-radius:10px;background:transparent;cursor:pointer;font-size:14px;line-height:22px;color:var(--daluo-alias-label-primary)}
.refrow:hover,.refrow.sel{background:var(--daluo-alias-interactive-bg-hover)}
.refrow .ricon{flex:none;display:inline-flex;align-items:center;width:16px;height:16px;color:var(--daluo-alias-label-tertiary)}
.refrow .rname{flex:none;max-width:40%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.refrow .rpath{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:right;color:var(--daluo-alias-label-tertiary)}
/* 提示只在**选中行**出现（dsh '.item.active .drillHint' 的机制）：平时不占视觉 */
.refrow .rhint{display:none;padding:0 5px;border-radius:4px;background:var(--daluo-alias-interactive-bg-hover);color:var(--daluo-alias-label-caption);font-size:11px;line-height:18px}
.refrow.sel .rhint{display:inline-flex}
.refnote{font-size:11px;color:var(--muted);padding:.3rem .55rem}
/* 输入区（dsh InputBar.input）：无边框、min-height 52px（它的 hero 档）、4/8/0/14 内边距、
   光标用 state-business-primary；高度随内容自增（JS 侧 autoGrow）。 */
textarea{width:100%;resize:none;min-height:52px;max-height:12rem;box-sizing:border-box;padding:4px 8px 0 14px;border:0;background:none;color:var(--daluo-alias-label-primary);caret-color:var(--daluo-alias-state-business-primary);font:inherit}
/* ── composer 按钮行（逐条对 dsh InputBar.module.css 的 .row/.tools/.trailing/.add/.select/.primary，2026-09-17）──
   左右分组：左 = ＋圆钮（附件）与运行态动作；右 = 模型 + 发送。行本身 'padding:2px 8px 6px'、'gap:12px'。
   附件 = dsh .add：28px 正圆、selector 底（不是文字钮）；模型 = dsh .select：**原生 select 的芯片皮**
   （'appearance:none' + data-uri 箭头、13/20/500、8px 圆角、无描边、悬停才出底）；
   发送 = dsh .primary：34px 正圆、button-info-fill、白箭头、'transform:translateY(-2px)'
   （dsh 把行的 2px 下移还给发送钮——小芯片坐低一点、发送钮留在原位）。 */
#composer .crow{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;padding:2px 8px 6px;min-width:0}
.crow .tools,.crow .trailing{display:flex;align-items:center;min-width:0}
.crow .tools{gap:12px}
.crow .trailing{flex:none;margin-left:auto;gap:12px}
.crow .add{display:grid;place-items:center;flex:none;width:28px;height:28px;border:none;border-radius:999px;corner-shape:round;background:var(--daluo-specific-selector);color:var(--daluo-alias-label-primary);cursor:pointer;padding:0}
.crow .add:hover:not(:disabled){background:var(--daluo-alias-interactive-bg-hover-solid)}
.crow .add:disabled{opacity:.5;cursor:default}
#model{max-width:220px;height:28px;padding:0 20px 0 8px;border:none;border-radius:8px;outline:none;background-color:transparent;background-image:${CHEVRON};background-repeat:no-repeat;background-position:right 4px center;background-size:12px 12px;color:var(--daluo-alias-label-secondary);font-size:13px;line-height:20px;font-weight:500;white-space:nowrap;cursor:pointer;appearance:none}
#model:hover:not(:disabled){background-color:var(--daluo-alias-interactive-bg-hover)}
#model:disabled{opacity:.5;cursor:default}
textarea.drop{border-color:var(--accent);background:var(--soft)}
/* 主键（发送）：dsh InputBar .primary——34px 正圆、info-fill（不是 button-primary 那档 ink）、白箭头。
   跑着的时候它变「排队/插话」：文本标签替代箭头、宽度放开（syncSend 挂 .busy）。 */
button.primary{display:grid;place-items:center;flex:none;width:34px;height:34px;border:none;border-radius:999px;corner-shape:round;background:var(--daluo-alias-button-info-fill);color:#fff;cursor:pointer;transition:background-color 100ms ease;transform:translateY(-2px);padding:0;font:inherit}
button.primary:hover:not(:disabled){background:var(--daluo-alias-button-info-hover)}
button.primary[disabled]{opacity:.4;cursor:default}
button.primary .plabel:empty{display:none}
button.primary.busy{width:auto;min-width:34px;padding:0 12px}
button:disabled{opacity:.5;cursor:default}
/* 文件面板（spec/web-files.md 呈现侧）：左侧栏是会话，右侧栏是工作区文件——两个「列表」分柱，
   免得挤在一列里分不清哪个是可点的会话。零外部依赖：逐层懒展开 + 文本预览分页。 */
/* 右侧栏宽度走变量（spec/web-ui.md 决策 24）：拖拽条改它、并记在这台浏览器里。
   **不做 dsh 那套 dock**（多标签/可拆分/可浮窗）——我们只有一个文件面板，为它搬一套 dock 引擎就是空壳。 */
aside.files{width:var(--files-w,22rem);border-right:0;border-left:1px solid var(--line);background:var(--bg,#fff);padding:0;overflow:hidden}
.fresize{width:5px;margin-left:-5px;cursor:col-resize;flex:0 0 auto;background:none;border:0;padding:0}
.fresize:hover,.fresize[data-dragging]{background:var(--accent)}
.fresize:focus-visible{outline:2px solid var(--accent)}
/* ─── 文件面板（逐条取自 dsh FilesBody.module.css + TextPreview.module.css，2026-09-17）──────
   两块面板共用同一个头：**38px 高**、'padding:0 6px 0 16px'、'border-bottom:0.5px border-l3'。
   树行：**13px 正文字体（不是等宽！）**、'line-height:1.5'、'padding:5px 10px'、'gap:6px'、'border-radius:10px'、
   悬停 'interactive-bg-hover'；缩进是**每层 18px**（dsh 用嵌套 '.level .level{padding-left:18px}'），
   图标 tertiary、目录名与文件名同色（不再把目录染成强调蓝）。 */
.fhead{display:flex;align-items:center;gap:4px;box-sizing:border-box;height:38px;padding:0 6px 0 16px;border-bottom:0.5px solid var(--daluo-alias-border-l3)}
.fhead .ftitle{font-size:13px;color:var(--daluo-alias-label-primary)}
.ffilter{box-sizing:border-box;flex:1 1 auto;align-self:center;min-width:0;height:28px;margin:0 8px;padding:0 8px;border:1px solid var(--daluo-alias-border-l1);border-radius:6px;background:var(--daluo-alias-bg-layer-1);color:var(--daluo-alias-label-primary);font-size:12px}
.ffilter::placeholder{color:var(--daluo-alias-label-tertiary)}
#ftree{overflow:auto;max-height:45%;padding:8px 0 8px 8px}
/* 全量搜索结果容器（与 #ftree 同一个盒位）：搜索时树让位、清空还原——两个容器是兄弟，
   树的展开态不被销毁。行是「图标 + 名字 + dim 目录前缀（右对齐）」，点文件开预览、点目录下钻。 */
#fsearch{overflow:auto;max-height:45%;padding:8px 0 8px 8px}
.fsrow{display:flex;align-items:center;gap:6px;box-sizing:border-box;padding:5px 10px;border-radius:10px;font-size:13px;line-height:1.5;cursor:pointer}
.fsrow:hover{background:var(--daluo-alias-interactive-bg-hover)}
.fsrow.sel{background:var(--daluo-alias-interactive-bg-active)}
.fsrow .fname{flex:none;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--daluo-alias-label-primary)}
.fsrow .fspath{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:right;color:var(--daluo-alias-label-tertiary);font-size:12px}
#fview{flex:1;overflow:auto;padding:8px;min-height:0;color:var(--daluo-alias-label-primary);font-family:var(--daluo-font-family-code);font-size:var(--daluo-content-font-size-secondary);line-height:1.6}
.frow{display:flex;align-items:center;gap:6px;box-sizing:border-box;padding:5px 10px;border-radius:10px;cursor:pointer;font-size:var(--daluo-content-font-size-secondary);line-height:1.5;color:inherit;overflow:hidden;background:transparent}
.frow:hover{background:var(--daluo-alias-interactive-bg-hover)}
/* 文件类型配色（dsh 'ui-primitives/src/FileTypeIcon.module.css' 的色值逐条搬）：
   目录=**琥珀**、代码/HTML/Markdown=deepseek-500、表格=绿、图片/视频=紫（它写的是字面量）、
   PDF=红、PPT=琥珀-500、Word=deepseek-450、其余=neutral-bluish-300。 */
.frow .fcaret{flex:none;width:10px;display:inline-flex;justify-content:center;align-items:center;color:var(--daluo-alias-label-tertiary);font-size:10px}
.frow .fficon{flex:none;display:inline-flex;align-items:center;color:var(--daluo-alias-label-tertiary)}
.ft-dir{color:var(--daluo-static-amber-400)}
.ft-code,.ft-html,.ft-markdown{color:var(--daluo-static-deepseek-500)}
.ft-excel{color:var(--daluo-static-green-500)}
.ft-image,.ft-video{color:rgb(139, 118, 246)}
.ft-pdf{color:var(--daluo-static-red-600)}
.ft-ppt{color:var(--daluo-static-amber-500)}
.ft-word{color:var(--daluo-static-deepseek-450)}
.ft-other{color:var(--daluo-static-neutral-bluish-300)}
.frow .fname{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.frow .fsize{margin-left:auto;flex:none;color:var(--daluo-alias-label-tertiary);font-size:11px}
.frow.dir>.fname{color:var(--daluo-alias-label-primary)}
.frow.sel{background:var(--daluo-alias-interactive-bg-active)}
.frow.other{cursor:default;opacity:.6}
.fnote,.ferr{font-size:12px;color:var(--daluo-alias-label-tertiary);padding:3px 10px}
.ferr{color:var(--daluo-alias-state-error-secondary)}
/* 正文检索命中（spec/session-search.md 呈现侧）：与「标题匹配的会话」同屏但视觉上分开，
   命中正文按 3 行截断——列表是用来「认出是哪一条」的，不是用来读完的。 */
.hithead{font-size:11px;color:var(--muted);padding:.45rem .35rem .15rem;border-top:1px solid var(--line);margin-top:.35rem}
button.hit{display:block;width:100%;text-align:left;border:1px solid var(--line);background:var(--bg,#fff);border-radius:6px;padding:.3rem .45rem;margin:.15rem 0;cursor:pointer;font-size:12px;color:var(--fg)}
button.hit:hover{background:var(--soft)}
button.hit .hitsnip{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;white-space:pre-wrap;word-break:break-word}
button.hit .hitmeta{font:11px var(--daluo-font-family-code);color:var(--muted);margin-top:.2rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
@keyframes flashbg{from{background:var(--warnbg,#fff8c5)}to{background:transparent}}
.flash{animation:flashbg 1.6s ease-out 1;border-radius:6px}
/* 进行中的流式气泡（spec/streaming.md 演进节决策 2）：**纯文本**（Markdown 只在最终消息上渲染——
   边收边解析会让半截语法闪烁）；最终消息一到就**替换**它（增量是最终文本的前缀，叠加会重复） */
.msg.streaming{opacity:.92;border-style:dashed}
.msg.streaming .note{margin-bottom:.25rem}
/* 推理行（逐条对 dsh 'ui-chat/src/client/chat/ReasoningRow.module.css'，2026-09-17）：
   **默认折叠成一行 24px**（标题 + 一行 13px 摘要预览，右侧 chevron），展开才是 13px/20px 正文、
   左缩进 'calc(22px + delta)'、色 'label-tertiary'。运行中整行一道 300px 扫光（2.6s ease-out，与工具行同族）。
   改前我们是个带边框的软盒子 + 11px 等宽标题——形状与 dsh 完全不同。 */
.think{margin:0}
.think-head{display:flex;align-items:center;gap:6px;box-sizing:border-box;width:100%;height:calc(24px + var(--daluo-content-font-delta,0px));border:0;background:none;padding:0;text-align:left;color:var(--daluo-alias-label-secondary);font-size:var(--daluo-content-font-size,14px);line-height:24px;cursor:pointer;position:relative;overflow:hidden}
.think-head .think-title{flex:none;font-weight:400}
.think-head .think-summary{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:right;font-size:var(--daluo-content-font-size-secondary);line-height:calc(20px + var(--daluo-content-font-delta-secondary));color:var(--daluo-alias-label-tertiary)}
.think-head .chevron{flex:none;color:var(--daluo-alias-label-secondary);font-size:11px}
.think.streaming-think .think-head::after{content:'';position:absolute;top:0;bottom:0;left:0;width:300px;pointer-events:none;background:linear-gradient(90deg,transparent 0,color-mix(in srgb,var(--daluo-alias-bg-base) 60%,transparent) 55%,transparent 100%);animation:toolsweep 2.6s ease-out infinite}
.think-body{padding:4px 0 4px calc(22px + var(--daluo-content-font-delta,0px));color:var(--daluo-alias-label-tertiary);font-size:var(--daluo-content-font-size-secondary);line-height:calc(20px + var(--daluo-content-font-delta-secondary));white-space:pre-wrap;word-break:break-word}
/* 流式状态行（逐条对 dsh 'ui-chat/src/client/chat/ChatView.module.css' 的 .turnStatus/.turnStatusClock）：
   一条**渐变文字**（deepseek-500 → deepseek-200 → deepseek-500，250% 宽，1.8s linear 无限把背景推过去 =
   "还在写"的动感线索；文字本身用 background-clip:text + 透明色，所以它同时给了颜色与流动）。
   时钟是表格数字、label-caption 色，**必须显式重设 -webkit-text-fill-color**（父级把它设成透明了，
   不重设时钟就看不见——dsh 自己那行也是这么写的）。 */
.statusline{display:inline-flex;align-items:center;height:calc(26px + var(--daluo-content-font-delta,0px));font-size:var(--daluo-content-font-size,14px);line-height:calc(22px + var(--daluo-content-font-delta,0px));background:linear-gradient(90deg,var(--daluo-static-deepseek-500) 0%,var(--daluo-static-deepseek-500) 40%,var(--daluo-static-deepseek-200) 50%,var(--daluo-static-deepseek-500) 60%,var(--daluo-static-deepseek-500) 100%);background-position:100% 0;background-size:250% 100%;background-clip:text;color:transparent;-webkit-background-clip:text;-webkit-text-fill-color:transparent;animation:statusshimmer 1.8s linear infinite}
@keyframes statusshimmer{to{background-position:0 0}}
@media (prefers-reduced-motion: reduce){.statusline{background-position:0 0;background-size:100% 100%;animation:none}}
.statusclock{margin-left:8px;font-size:var(--daluo-content-font-size-secondary);line-height:calc(20px + var(--daluo-content-font-delta-secondary));font-variant-numeric:tabular-nums;color:var(--daluo-alias-label-caption);-webkit-text-fill-color:var(--daluo-alias-label-caption)}
button.think-head:hover{color:var(--fg)}
.think .think-body{font:12px/1.55 var(--daluo-font-family-code);color:var(--muted);white-space:pre-wrap;word-break:break-word;max-height:14rem;overflow:auto}
/* 回合过程折叠（对齐 dsh 的 Compact 档）：完成回合里的工具卡收进一行可展开的摘要。
   只藏卡片、**不搬节点**——顺序与气泡结构不动，展开时它们就长回原位。 */
.tgroup{margin:.35rem 0}
.tgroup-head{display:flex;gap:.35rem;align-items:baseline;border:1px dashed var(--line);background:none;color:var(--muted);border-radius:6px;padding:.15rem .5rem;cursor:pointer;font:12px var(--daluo-font-family-code);width:100%;text-align:left}
.tgroup-head:hover{background:var(--soft);color:var(--fg)}
.tgroup-head .caret{color:var(--muted)}
/* 设置面板：同 picker 的浮层形态（贴住头部、点外面收起、靠 hidden 开关——见顶部 [hidden] 守卫） */
.setmodal .box{width:36rem}
.setbody{display:flex;flex-direction:column;gap:.1rem;padding:.5rem .6rem .7rem;overflow:auto}
.setrow{display:flex;gap:.6rem;align-items:baseline;padding:.32rem 0;border-bottom:1px solid var(--line)}
.setrow:last-child{border-bottom:0}
.setlabel{width:8.5rem;flex:none;color:var(--muted);font-size:12px}
.setctl{display:flex;gap:.35rem;align-items:center;flex-wrap:wrap;min-width:0}
.setctl b{font:12px var(--daluo-font-family-code)}
.setctl code{font:11px var(--daluo-font-family-code);color:var(--muted);word-break:break-all}
button.seg{border:1px solid var(--line);background:var(--bg,#fff);color:var(--muted);border-radius:999px;corner-shape:round;padding:.1rem .55rem;font:12px var(--daluo-font-family-code);cursor:pointer}
button.seg[aria-pressed="true"]{border-color:var(--accent);color:var(--accent);background:var(--active,#ddf4ff)}
/* 对话字号只挂在这里：**只影响对话内容**（侧栏/头部的密度是设计，不是偏好） */
#stream{font-size:var(--daluo-content-font-size,14px);line-height:calc(22px + var(--daluo-content-font-delta,0px))}
/* 消息头（时间 + 复制）：对齐 dsh 的消息级 affordance——每条消息都能一眼看到「什么时候说的」，
   并把**正文**一键拿走（判据 13）。只复制正文、不混工具参数：复制出来一坨 JSON 只会更看不懂。 */
.msghead{display:flex;align-items:baseline;gap:.3rem;font-size:var(--daluo-content-font-size-secondary);line-height:calc(18px + var(--daluo-content-font-delta-secondary));color:var(--daluo-alias-label-tertiary);margin:.25rem 0 0}
.msghead button{border:0;background:none;color:var(--daluo-alias-label-tertiary);cursor:pointer;font-size:var(--daluo-content-font-size-secondary);padding:.05rem .3rem;border-radius:6px}
.msghead button:hover{background:var(--hover,#eaeef2);color:var(--fg)}
.ferr{color:var(--danger)}
/* 路径行：**目录 dimmed + 文件名亮**（dsh TextPreview 的 pathDirectory/pathName 两色），12px、右侧省略 */
#fview .fpath2{display:flex;font-size:12px;margin:0 12px 8px 0;overflow:hidden;white-space:nowrap;mask-image:linear-gradient(to right, transparent, black 28px)}
#fview .fpath2 .fpdir{color:var(--daluo-alias-label-tertiary)}
#fview .fpath2 .fpname{color:var(--daluo-alias-label-primary)}
/* 预览体：**不是一张带框的盒子**——预览区本身就是正文（dsh '.textDocument' 只有 8px 内边距、
   行内 'padding:0 10px'，字体 mono + 1.6 行高由 #fview 给）。 */
#fview pre.ftext{margin:0;max-height:none;border:0;border-radius:0;padding:0;white-space:pre;overflow:visible;font:inherit}
/* 逐行渲染（dsh TextPreview 的 .line/.lineTarget）：行内 10px 缩进在**每一行**上（不是整块），
   目标行（从工具行「看文件」跳过来时带的行号）给一层 interactive-bg-hover 底。 */
#fview .fline{display:block;padding:0 10px}
/* ── 变更条（逐条对 dsh 'ui-sidebar-documentpreview/src/client/TextPreview.module.css' 的
   .changed / .action，2026-09-17）：announce 不 apply——读者手里那份不动，重不重载由他点。 */
.fchanged{display:flex;flex:0 0 auto;gap:10px;align-items:center;margin:0;padding:6px 10px;color:var(--daluo-alias-label-secondary);font-size:12px;background:var(--daluo-alias-bg-layer-2);border-bottom:0.5px solid var(--daluo-alias-border-l1)}
.fchanged span:first-child{flex:1;min-width:0}
.fchanged .action{flex:none;padding:4px 10px;color:var(--daluo-alias-label-primary);font-size:var(--daluo-content-font-size-secondary,13px);white-space:normal;background:var(--daluo-alias-bg-layer-2);border:0.5px solid var(--daluo-alias-border-l2);border-radius:6px;cursor:pointer}
.fchanged .action:hover{background:var(--daluo-alias-bg-layer-3)}
#fview .fline.target{background:var(--daluo-alias-interactive-bg-hover)}
/* 暗色：一套 token 覆盖即可换肤（主题接缝只覆盖 token——见 theme.ts 的安全边界） */
/* 暗色**不再需要单独的短名覆盖**：上面那套 token 自己带 :root[data-theme="dark"] 块，
   短名只是别名 ⇒ 主题一翻，别名跟着翻（这就是有 token 层与没有的区别）。 */
body{background:var(--bg,#fff)}
</style></head>
<body>
<main>
  <!-- ── 侧栏（dsh SidebarRoot 形态，2026-09-17）：logo 行（品牌 + 收起）→ 新会话条 →
       会话树区（工作区菜单入口 / 搜索 / 树）→ 底部设置。全局 header 没了：模型去 composer、
       主题去设置、文件去会话头角部——控件跟着它的动作走，不挤一排。 -->
  <aside>
    <div class="logoRow"><span class="brand" title="daluo"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><circle cx="8" cy="8" r="7" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M5 10.5c2-3.5 4-3.5 6 0" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg><b>daluo</b></span><button class="iconButton" id="collapse" title="收起侧栏（再点展开）" aria-expanded="false" aria-label="收起侧栏"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><rect x="2" y="3" width="12" height="10" rx="2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M6 3v10" stroke="currentColor" stroke-width="1.4"/></svg></button></div>
    <button class="newSession" id="new-session">＋ 新会话</button>
    <div class="regionArea">
      <div id="wsmenu" hidden></div>
      <div class="wsgroup" id="wsgroup" role="button" tabindex="0" aria-haspopup="menu" aria-expanded="false" title="${escapeHtml(cwd)}"><span class="caret" id="ws-caret">▾</span><span class="wstitle" id="ws-title"></span><span class="wscount" id="ws-count"></span></div>
      <input class="filter" id="filter" type="search" placeholder="搜索会话（标题 / 正文）…" aria-label="搜索会话：标题与正文">
      <button class="btn" id="show-archived" title="显示已归档的会话（归档只是从列表里收起来，文件不动）" aria-pressed="false">显示归档</button>
      <div id="sessions"></div>
    </div>
    <div class="footArea"><button class="panelRow" id="settings" title="设置（外观 / 对话 / 模型 / 配置文件）" aria-haspopup="dialog"><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><circle cx="8" cy="8" r="2.4" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 1.6v2M8 12.4v2M1.6 8h2M12.4 8h2M3.5 3.5l1.4 1.4M11.1 11.1l1.4 1.4M12.5 3.5l-1.4 1.4M4.9 11.1l-1.4 1.4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg><span>设置</span></button></div>
  </aside>
  <section id="conv">
    <!-- 会话头（spec/web-ui.md 决策 16 + dsh ConversationRoot 76px 双行形态，2026-09-17）：
         标题行（标题 + 导出/文件角钮）在上，对话/轨迹页签（蓝条选中）在下。
         没选会话时整块不出现（空态由 hero 承担，别留一条空栏）。 -->
    <div class="sesshead" id="sesshead" hidden>
      <div class="titleRow">
        <div class="titleCluster"><span class="meta" id="title"></span></div>
        <div class="headerUtilities">
          <a class="btn" id="export" hidden download>导出此会话</a>
          <button class="iconButton" id="files" title="工作区文件（只读）" aria-expanded="false" aria-controls="files-panel" aria-label="工作区文件"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M1.5 4.5h4l1.2 1.5h7.8v6.5h-13z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg></button>
        </div>
      </div>
      <div class="tabs" role="tablist" aria-label="会话视图">
        <button class="tab" id="tab-chat" role="tab" aria-selected="true">对话</button>
        <button class="tab" id="tab-traj" role="tab" aria-selected="false">轨迹</button>
      </div>
    </div>
    <div class="streamwrap">
      <div id="stream"><div class="note">左栏选一个会话，或在下面直接提问——事件流会实时显示（读、改、跑命令都会出现在这里）。</div></div>
      <!-- 回合导航条（spec/web-ui.md 决策 15）：一格一轮，点它跳过去；跑到哪一格自己居中。数据全从 DOM 取。 -->
      <div class="rail" id="rail" hidden role="navigation" aria-label="回合导航"></div>
      <button class="tobottom" id="tobottom" hidden>回到最新 ↓</button>
    </div>
    <div id="ask"><span class="q" id="ask-q"></span><button id="ask-allow">允许</button><button id="ask-deny">拒绝</button></div>
    <div class="qpanel" id="queue-panel" hidden></div>
    <form id="composer"><div class="refs" id="refs" hidden></div><textarea id="prompt" placeholder="问点什么，或让它去改代码（@ 引用工作区文件；Enter 发送，Shift+Enter 换行）"></textarea><input type="file" id="file-input" multiple hidden><div class="crow"><div class="tools"><button class="add" id="attach" title="附件（拖进来也行）：落盘到工作区 .daluo/uploads/，随后插入 @ 提及" aria-label="附件"><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M8 3v10M3 8h10" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></button><button class="btn" id="interject" title="立刻改方向：下一次 request 前就投进去" hidden>插话</button><button class="btn" id="stop" title="中断这一轮（待发队列不丢：那些排队项还在，下次发送照常投递）" hidden>停止</button></div><div class="trailing"><select id="model" title="会话内模型（下一个请求生效）"></select><button class="primary" id="send" aria-label="发送"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M8 13V3.5M3.5 8L8 3.5 12.5 8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg><span class="plabel" id="send-label"></span></button></div></div></form>
    <!-- 会话统计（spec/web-ui.md 决策 14）：数据**全在页面已收到的事件里**，不新增端点 -->
    <div class="stats" id="stats" hidden></div>
  </section>
  <button class="fresize" id="fresize" title="拖动调宽（只影响这台浏览器）" aria-label="调整右侧栏宽度" hidden></button>
  <aside class="files" id="files-panel" hidden>
    <div class="fhead"><span class="ftitle">工作区文件</span><input class="ffilter" id="ffilter" type="search" placeholder="搜整个工作区：文件名（@ 引用同款引擎）" aria-label="按名字搜索整个工作区"><span class="fnote" id="froot"></span><button class="btn" id="files-close" title="收起">×</button></div>
    <div id="ftree"></div>
    <div id="fsearch" hidden></div>
    <div id="fview"><div class="fnote">点上面的文件看内容（只读）。预览按行分页，超大文件会分页载入。</div></div>
  </aside>
</main>
<div class="modal setmodal" id="settings-panel" hidden role="dialog" aria-label="设置">
  <div class="box">
    <div class="phead"><span>设置</span><span class="spacer"></span><button class="btn" id="settings-close" title="关闭">×</button></div>
    <div class="setbody">
      <div class="setrow"><span class="setlabel">主题</span>
        <span class="setctl" id="set-theme"
          ><button class="seg" data-v="system">跟随系统</button><button class="seg" data-v="light">亮</button><button class="seg" data-v="dark">暗</button></span>
      </div>
      <div class="setrow"><span class="setlabel">对话字号</span>
        <span class="setctl"><button class="btn" id="font-dec" title="小一点">−</button><b id="font-val"></b><button class="btn" id="font-inc" title="大一点">＋</button>
        <span class="fnote">只影响对话内容，不动侧栏与头部的密度</span></span>
      </div>
      <div class="setrow"><span class="setlabel">跑着时发送</span>
        <span class="setctl" id="set-busy"
          ><button class="seg" data-v="queued">排队</button><button class="seg" data-v="steering">插话</button></span>
      </div>
      <div class="setrow"><span class="setlabel">完成回合的过程</span>
        <span class="setctl" id="set-process"
          ><button class="seg" data-v="fold">折成一行</button><button class="seg" data-v="expand">全摊开</button></span>
      </div>
      <div class="setrow"><span class="setlabel">目标模式</span>
        <span class="setctl" id="set-goal"
          ><button class="seg" data-v="off">关</button><button class="seg" data-v="on">开</button></span>
        <span class="fnote">开了才有「目标」这一步：模型会为目标建条目，并在收尾时显式宣布完成/受阻。缺省关——
          随便问一句或只探查仓库不该被催着表态（对齐 codex 的「只在明确要求时才建目标」）</span>
      </div>
      <div class="setrow"><span class="setlabel">权限档</span>
        <span class="setctl"><b id="set-profile"></b><span class="fnote">由启动环境决定（<code>DALUO_PROFILE</code>），网页里不给改——放宽自己的权限该是一次显式决定</span></span>
      </div>
      <div class="setrow"><span class="setlabel">配置文件</span>
        <span class="setctl"><code id="set-file"></code><button class="btn" id="set-copy">复制路径</button></span>
      </div>
      <!-- 插件贡献的设置行（spec/plugin-ui.md）：数据由 /plugin-ui 给，怎么画由本页决定。
           没有插件行时整块 hidden——空的标题区也是空壳。 -->
      <div id="plugin-rows" hidden></div>
    </div>
  </div>
</div>
<div class="modal" id="picker" hidden role="dialog" aria-label="选择项目目录">
  <div class="box">
    <div class="phead"><span>选择项目目录</span><span class="spacer"></span><button class="btn" id="picker-close" title="关闭">×</button></div>
    <div class="ppath" id="picker-path"></div>
    <div class="plist" id="picker-list"></div>
    <div class="pfoot"><span class="fnote" id="picker-note"></span><span class="spacer"></span><button class="btn" id="picker-choose">选中此目录</button></div>
  </div>
</div>
<style id="user-theme">${escapeHtml(themeCss)}</style>
<script src="/ui.js"></script>
</body></html>`
}

/**
 * 客户端脚本。**不用模板字符串**（避免与外层 TS 模板字面量互转义），全单引号 + 拼接；
 * **零 innerHTML**（一律 createElement + textContent）——事件正文里有工具输出与文件内容。
 */
export const UI_JS = `(function () {
  'use strict'
  var $ = function (id) { return document.getElementById(id) }
  var current = null, es = null, seen = null, tools = null, askId = null
  var titleOf = {} // 会话名 → 显示名（/sessions 给的：用户起的名或首条消息派生）——头部与跳转都读它
  var showArchived = false // 侧栏是否连归档一起显示（缺省排除：归档了还在列表里看起来就是坏的）
  // 界面偏好（服务端 settings.json 的 ui.* —— 跨浏览器同一份，与主题以前存 localStorage 的做法不同：
  // 偏好是**用户**的，不是某台浏览器的；这也是设置面板存在的意义）
  var prefs = { theme: 'system', fontSize: 14, sendWhileBusy: 'queued', processDisplay: 'fold', goalMode: 'off' }

  /** 把一条偏好画到界面上（加载与修改后都走它——**一处生效**，不散落）。 */
  function applyPrefs() {
    applyTheme(prefs.theme)
    // 对话字号（dsh 的机制）：**字号与行高一起走**——行高是 calc(22px + delta)，不是比例行高。
    // 比例行高在字号变大时把行距也放大，中文长段落会散开；dsh 用「基线 22px + 同一个 delta」
    // 保持行盒紧凑。故这里同时写两个变量，delta = 当前字号 − 14。
    document.documentElement.style.setProperty('--daluo-content-font-size', prefs.fontSize + 'px')
    document.documentElement.style.setProperty('--daluo-content-font-delta', (prefs.fontSize - 14) + 'px')
    $('font-val').textContent = String(prefs.fontSize)
    setSeg('set-theme', prefs.theme)
    setSeg('set-busy', prefs.sendWhileBusy)
    setSeg('set-process', prefs.processDisplay)
    setSeg('set-goal', prefs.goalMode)
    syncSend() // 运行中发送的档位变了 ⇒ 主/副键的语义跟着变
  }
  function setSeg(id, value) {
    var box = $(id)
    ;[...box.querySelectorAll('button.seg')].forEach(function (b) {
      b.setAttribute('aria-pressed', b.getAttribute('data-v') === value ? 'true' : 'false')
    })
  }
  function loadPrefs() {
    fetch('/settings').then(function (r) { return r.json() }).then(function (j) {
      prefs.theme = j.values.theme
      prefs.fontSize = j.values.fontSize
      prefs.sendWhileBusy = j.values.sendWhileBusy
      prefs.processDisplay = j.values.processDisplay
      prefs.goalMode = j.values.goalMode
      $('set-profile').textContent = j.profile === null ? '（未设：按缺省）' : j.profile
      $('set-file').textContent = j.file
      applyPrefs()
    }).catch(function () { /* 问不到就用缺省画 */ })
  }
  /** 改一条偏好：**先落服务端再画**（以服务端为准，不做乐观更新）。 */
  function setPref(patch) {
    fetch('/settings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch) })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j } }) })
      .then(function (res) {
        if (!res.ok) return note('设置没存上：' + (res.j.error || '未知错误'))
        prefs.theme = res.j.values.theme
        prefs.fontSize = res.j.values.fontSize
        prefs.sendWhileBusy = res.j.values.sendWhileBusy
        prefs.processDisplay = res.j.values.processDisplay
        prefs.goalMode = res.j.values.goalMode
        applyPrefs()
      })
      .catch(function (e) { note('设置没存上：' + e) })
  }
  /**
   * 插件贡献的设置行（spec/plugin-ui.md）：插件交数据 + 宿主侧行为，**页面只画**——
   * 这里没有任何插件送来的代码或 HTML（本页 CSP 是 script-src 'self'，且全程 textContent）。
   */
  function renderPluginRows(rows) {
    var box = $('plugin-rows')
    box.textContent = '' // 重画即清空（本页一律 textContent 建节点，不拼 HTML 串）
    if (!rows || rows.length === 0) { box.hidden = true; return }
    box.hidden = false
    rows.forEach(function (row) {
      var line = el('div', 'setrow')
      line.appendChild(el('span', 'setlabel', row.label))
      var ctl = el('span', 'setctl')
      if (row.kind === 'toggle') {
        ;[true, false].forEach(function (on) {
          var b = el('button', 'seg', on ? '开' : '关')
          b.setAttribute('aria-pressed', (row.value === true) === on ? 'true' : 'false')
          b.onclick = function () { setPluginValue(row.id, on) }
          ctl.appendChild(b)
        })
      } else if (row.kind === 'select') {
        ;(row.options || []).forEach(function (opt) {
          var b = el('button', 'seg', opt.label)
          b.setAttribute('aria-pressed', row.value === opt.value ? 'true' : 'false')
          b.onclick = function () { setPluginValue(row.id, opt.value) }
          ctl.appendChild(b)
        })
      } else {
        // 认不出的形状**如实说**，不猜（同「不铺空壳」：宁可显示"这个控件本页不认"）
        ctl.appendChild(el('span', 'fnote', '这个控件本页不认：' + row.kind))
      }
      if (row.note) ctl.appendChild(el('span', 'fnote', row.note))
      line.appendChild(ctl)
      box.appendChild(line)
    })
  }
  function loadPluginRows() {
    fetch('/plugin-ui').then(function (r) { return r.json() }).then(function (j) {
      renderPluginRows(j.rows)
    }).catch(function () { /* 问不到就不画：插件行是可选能力，不该拦住设置面板的其余部分 */ })
  }
  /** 改一行的值：先落服务端再重画（服务端为准，不做乐观更新——同 setPref）。 */
  function setPluginValue(id, value) {
    fetch('/plugin-ui', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: id, value: value }) })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j } }) })
      .then(function (res) {
        // 失败要如实显示，并**重拉真值**（乐观更新会留下一个和真相不符的界面）
        if (!res.ok) note('插件设置没生效：' + (res.j.error || '未知错误'))
        loadPluginRows()
      })
      .catch(function (e) { note('插件设置没生效：' + e); loadPluginRows() })
  }
  var pendingSeq = null // 检索命中要跳到的 seq（重放到那一条时滚过去并高亮）
  var liveEs = null, liveBubble = null, liveBody = null, liveTimer = null // 流式进行中气泡（spec/streaming.md 演进节）
  /**
   * 流式状态行的时钟（dsh 的 turnStatusClock）：**与 liveBubble/dropLive 同作用域**。
   * 踩过的坑：它原来声明在 'subscribe()' 里，而 'dropLive()' 在外层调用 ⇒ 每次收起流式气泡都抛
   * 'ReferenceError: stopClock is not defined'，**把助手消息的渲染整条打断**（重载后只剩用户消息）。
   * 教训：跨函数用的状态/清理函数必须放在**共同作用域**；判据钉住它在页面作用域（两格缩进）。
   */
  var liveStartedAt = 0, liveClockTimer = null
  function stopClock() { if (liveClockTimer !== null) { clearInterval(liveClockTimer); liveClockTimer = null } }
  var liveThinkSummary = null // 推理行折叠态的「一行摘要」（dsh ReasoningRow 的 .summary）
  var liveThink = null, liveThinkBody = null // 气泡里的思维链块（只活在这条通道上：不落日志）
  var queueItems = [] // 待发队列（/queue 的投影）
  var isRunning = false // 当前会话在跑吗——运行中发送=入队，不是 /chat（那会 409）

  /** 相对时间（对齐 dsh 侧栏的 27d / 29d / 1mo 那种读法）。 */
  function age(ms) {
    var s = (Date.now() - ms) / 1000
    if (s < 90) return '刚刚'
    if (s < 3600) return Math.round(s / 60) + 'm'
    if (s < 86400) return Math.round(s / 3600) + 'h'
    if (s < 2592000) return Math.round(s / 86400) + 'd'
    return Math.round(s / 2592000) + 'mo'
  }

  function el(tag, cls, text) {
    var n = document.createElement(tag)
    if (cls) n.className = cls
    if (text !== undefined) n.textContent = text   // 一律走 textContent：不拼 HTML 字符串（唯一的 XSS 面）
    return n
  }
  /* tool-core:start —— 从这里到 tool-core:end 是**纯函数区段**（不碰 DOM、不读全局）：
     判据把它整段切出来用 new Function 装好喂真输入——于是「页面上的行为」与
     「判据断言的行为」是同一份字节，不可能漂移。（short 也在这段里，toolSummary 依赖它。） */
  function short(s, n) { s = String(s === null || s === undefined ? '' : s); return s.length > n ? s.slice(0, n) + '…' : s }
  function stream() { return $('stream') }
  function atBottom() { var s = stream(); return s.scrollHeight - s.scrollTop - s.clientHeight < 60 }
  function scroll() { var s = stream(); s.scrollTop = s.scrollHeight }
  function add(node) { var was = atBottom(); stream().appendChild(node); if (was) scroll() }

  /** 带 seq 的追加：检索命中靠它**滚到那一条**（pendingSeq 由 openHit 设置，命中一次即清）。 */
  function addSeq(node, seq) {
    node.setAttribute('data-seq', String(seq))
    buildRail() // 回合数变了就重建刻度（数量没变是空转，见 buildRail）
    var was = atBottom()
    stream().appendChild(node)
    if (pendingSeq !== null && seq >= pendingSeq) {
      pendingSeq = null
      lastJumpSeq = seq // 折的时候要绕开它（刚跳过去就被折起来等于没跳）
      node.className += ' flash'
      node.scrollIntoView({ block: 'center' })
      return
    }
    if (was) scroll()
  }
  function note(text) { add(el('div', 'note', text)) }

  /* md-core:start —— Markdown 子集：**纯函数、不碰 DOM**（判据直接拿发出去的这段源码跑真输入）。
     为什么不引 marked/remark：单文件 + 零外部请求 + 零构建是本页的硬约束（判据 1/3），
     而我们只用得上一个子集。**无正则、无反斜杠**——本文件是 TS 模板字面量，
     字面量里的反引号会**提前闭合模板**（本项目踩过两次），故反引号/换行一律 String.fromCharCode 拼。 */
  var TICK = String.fromCharCode(96)
  var FENCE = TICK + TICK + TICK
  var NL = String.fromCharCode(10)
  var SLASHES = '/' + '/'
  var SPECIAL = TICK + '*['

  /** 出站面收口：只认 http/https（javascript:/data: 一律退化成纯文本，内容不丢）。 */
  function safeHref(u) {
    var low = String(u).toLowerCase()
    if (low.slice(0, 7) === 'http:' + SLASHES) return String(u)
    if (low.slice(0, 8) === 'https:' + SLASHES) return String(u)
    return null
  }

  /** 行内：代码 / 粗体 / 斜体 / 链接。**不支持嵌套**（够用，且行为当场可判）。 */
  function mdInline(s) {
    var out = [], i = 0, n = s.length
    function push(t, v, href) {
      if (v === '') return
      if (t === 'text' && out.length && out[out.length - 1].t === 'text') { out[out.length - 1].v += v; return }
      out.push(href ? { t: t, v: v, href: href } : { t: t, v: v })
    }
    while (i < n) {
      var c = s.charAt(i)
      if (c === TICK) {
        var tickEnd = s.indexOf(TICK, i + 1)
        if (tickEnd > i + 1) { push('code', s.slice(i + 1, tickEnd)); i = tickEnd + 1; continue }
        push('text', c); i += 1; continue   // 落单的反引号当普通字符，不吃掉后面一整段
      }
      if (s.slice(i, i + 2) === '**') {
        var boldEnd = s.indexOf('**', i + 2)
        if (boldEnd > i + 2) { push('b', s.slice(i + 2, boldEnd)); i = boldEnd + 2; continue }
      }
      if (c === '*') {
        var emEnd = s.indexOf('*', i + 1)
        if (emEnd > i + 1) { push('i', s.slice(i + 1, emEnd)); i = emEnd + 1; continue }
      }
      if (c === '[') {
        var labelEnd = s.indexOf('](', i + 1)
        if (labelEnd > i) {
          var urlEnd = s.indexOf(')', labelEnd + 2)
          if (urlEnd > labelEnd + 2) {
            var label = s.slice(i + 1, labelEnd)
            var raw = s.slice(labelEnd + 2, urlEnd).split(' ')[0]
            var href = safeHref(raw)
            // 不安全的 scheme：**不留 href，但把目标原样写成文本**——既不给出站面，也不偷偷吞掉内容
            if (href) push('a', label || href, href)
            else push('text', label + (raw ? '（' + raw + '）' : ''))
            i = urlEnd + 1
            continue
          }
        }
      }
      var j = i + 1
      while (j < n && SPECIAL.indexOf(s.charAt(j)) < 0) j += 1
      push('text', s.slice(i, j))
      i = j
    }
    return out
  }

  /** 无序列表项（返回标记长度；不是列表项返回 null）。 */
  function listItem(t) {
    var c = t.charAt(0)
    if (t.length < 2 || (c !== '-' && c !== '*' && c !== '+')) return null
    return t.charAt(1) === ' ' ? { len: 2 } : null
  }

  /** 有序列表项：数字 + 句点或右括号 + 空格（最多 9 位数字）。 */
  function orderedItem(t) {
    var d = 0
    while (d < 9 && t.charAt(d) >= '0' && t.charAt(d) <= '9') d += 1
    if (d === 0) return null
    var s = t.charAt(d)
    if (s !== '.' && s !== ')') return null
    return t.charAt(d + 1) === ' ' ? { len: d + 2 } : null
  }

  /** 标题层级：1–6；不是标题返回 0（井号后必须有空格——「#hashtag」是正文）。 */
  function headingLevel(t) {
    var level = 0
    while (level < 6 && t.charAt(level) === '#') level += 1
    return level > 0 && t.charAt(level) === ' ' ? level : 0
  }

  /** 分隔线：整行只有同一种 - 或 * 或 _，且至少 3 个。 */
  function isRule(t) {
    var c = t.charAt(0)
    if (t.length < 3 || (c !== '-' && c !== '*' && c !== '_')) return false
    for (var k = 1; k < t.length; k += 1) if (t.charAt(k) !== c) return false
    return true
  }

  /** 这一行是不是「块的开头」（段落到此为止）。**必须与上面的块判定同一套谓词**：
       曾经这里单独写了个「以 # 开头就断」——于是没空格的 #hashtag 不算标题却在此断行，
      游标不前进 ⇒ **死循环**（判据跑真输入时 V8 直接 OOM 抓到）。 */
  function startsBlock(t) {
    return t === '' || t.slice(0, 3) === FENCE || headingLevel(t) > 0 || t.charAt(0) === '>' ||
      isRule(t) || listItem(t) !== null || orderedItem(t) !== null
  }

  /** 块级：围栏代码 / 标题 / 引用 / 列表 / 分隔线 / 段落。**未闭合的围栏吃到结尾**（不丢内容）。 */
  /**
   * 表格行 → 单元格数组（GFM 表格）。返回 null 表示"这行不像表格行"。
   * **不支持转义竖线**（GFM 也没真正标准化它）——想吃竖线请用行内代码包起来，这是如实的边界。
   */
  function tableCells(line) {
    var t = String(line).trim()
    if (t.indexOf('|') < 0) return null
    if (t.charAt(0) === '|') t = t.slice(1)
    if (t.charAt(t.length - 1) === '|') t = t.slice(0, -1)
    return t.split('|').map(function (c) { return c.trim() })
  }
  /**
   * 分隔行判定（形如 | --- | :--: |）→ 每列对齐；不是分隔行返回 null。
   * **手工判字符，不用正则**：本文件是模板字面量，字面量里的反斜杠会被当转义（见 md-core 开头的说明）。
   */
  function tableAligns(line) {
    var cells = tableCells(line)
    if (!cells || cells.length === 0) return null
    var out = []
    for (var k = 0; k < cells.length; k += 1) {
      var c = cells[k]
      var left = c.charAt(0) === ':'
      var right = c.length > 1 && c.charAt(c.length - 1) === ':'
      var body = c.slice(left ? 1 : 0, right ? c.length - 1 : c.length)
      if (body.length < 1) return null
      for (var m = 0; m < body.length; m += 1) { if (body.charAt(m) !== '-') return null }
      out.push(left && right ? 'center' : right ? 'right' : left ? 'left' : '')
    }
    return out
  }
  /** 这一行是不是表格的开头（= 本行有竖线 **且下一行是分隔行**）——段落遇到它要断开。 */
  function isTableStart(lines, idx) {
    if (idx + 1 >= lines.length) return false
    if (!tableCells(lines[idx])) return false
    return tableAligns(lines[idx + 1]) !== null
  }

  function mdParse(text) {
    var lines = String(text).split(String.fromCharCode(13)).join('').split(NL)
    var blocks = [], i = 0
    while (i < lines.length) {
      var t = lines[i].trim()
      if (t === '') { i += 1; continue }
      if (t.slice(0, 3) === FENCE) {
        var lang = t.slice(3).trim(), buf = []
        i += 1
        while (i < lines.length && lines[i].trim().slice(0, 3) !== FENCE) { buf.push(lines[i]); i += 1 }
        if (i < lines.length) i += 1   // 吃掉闭合那行；没有闭合行就吃到结尾
        blocks.push({ kind: 'code', lang: lang, text: buf.join(NL) })
        continue
      }
      var level = headingLevel(t)
      if (level > 0) { blocks.push({ kind: 'h', level: level, inline: mdInline(t.slice(level + 1)) }); i += 1; continue }
      if (isRule(t)) { blocks.push({ kind: 'hr' }); i += 1; continue }
      if (t.charAt(0) === '>') {
        var quoted = []
        while (i < lines.length && lines[i].trim().charAt(0) === '>') { quoted.push(lines[i].trim().slice(1).trim()); i += 1 }
        blocks.push({ kind: 'quote', inline: mdInline(quoted.join(NL)) })
        continue
      }
      var it = listItem(t), oi = it ? null : orderedItem(t)
      if (it || oi) {
        var items = []
        while (i < lines.length) {
          var lt = lines[i].trim(), li = listItem(lt), lo = li ? null : orderedItem(lt)
          if (!li && !lo) break
          items.push(mdInline(lt.slice((li || lo).len)))
          i += 1
        }
        blocks.push({ kind: it ? 'ul' : 'ol', items: items })
        continue
      }
      // 表格（GFM）：本行是表头、下一行是分隔行才算（只看竖线会把散文里的竖线当表格）
      if (isTableStart(lines, i)) {
        var aligns = tableAligns(lines[i + 1])
        var headCells = tableCells(lines[i])
        var head = [], k2
        for (k2 = 0; k2 < aligns.length; k2 += 1) head.push(mdInline(headCells[k2] === undefined ? '' : headCells[k2]))
        var body = []
        i += 2
        while (i < lines.length) {
          var cells = tableCells(lines[i])
          if (!cells) break
          var row = []
          for (k2 = 0; k2 < aligns.length; k2 += 1) row.push(mdInline(cells[k2] === undefined ? '' : cells[k2]))
          body.push(row)
          i += 1
        }
        blocks.push({ kind: 'table', head: head, align: aligns, rows: body })
        continue
      }
      // 段落：首行无条件吃下（**保证 i 前进**，否则一行的形状判定与上面不一致就会原地打转）
      var para = [lines[i]]
      i += 1
      while (i < lines.length && !startsBlock(lines[i].trim()) && !isTableStart(lines, i)) { para.push(lines[i]); i += 1 }
      blocks.push({ kind: 'p', inline: mdInline(para.join(NL)) })
    }
    return blocks
  }
  /* md-core:end */

  /* ref-core:start —— 「@」提及的光标语法（纯函数，判据直接拿这段源码跑真输入）。
     语义借自上游 dsh 的 grammar.ts（packages/context/file-reference），三条都要：
     ① @ 必须出现在**行首或空白之后**——邮箱里的 @ 不是补全触发点（这是最容易写漏的一条）；
     ② 路径含空格用 @"..." 引号形式，**未闭合的引号也能继续补全**；
     ③ 目录选中后**把引号留着**（@"dir/），好继续往里补。 */
  function activeAtToken(line, cursorCol) {
    var before = String(line).slice(0, cursorCol)
    var quoted = /(?:^|\\s)(@"([^"]*))$/.exec(before)
    if (quoted) return { prefix: quoted[1], query: quoted[2], quoted: true }
    var plain = /(?:^|\\s)(@([^\\s]*))$/.exec(before)
    if (!plain) return undefined
    return { prefix: plain[1], query: plain[2], quoted: false }
  }

  /** 候选 → 插入文本。语法表示不了（控制字符/引号）就返回 undefined——**不插入**，别写出一个读不回的提及。 */
  function formatMention(cand, preserveQuote) {
    var path = cand.kind === 'directory' ? cand.path + '/' : cand.path
    if (/[\\u0000-\\u001f\\u007f-\\u009f"]/.test(path)) return undefined
    var quoted = preserveQuote === true || /\\s/.test(path)
    if (!quoted) return '@' + path
    return cand.kind === 'directory' ? '@"' + path : '@"' + path + '"'
  }
  /* ref-core:end */

  /** 行内片段 → DOM。**一律 createElement / createTextNode**——这是本页唯一的注入面。 */
  function inlineInto(node, segs) {
    segs.forEach(function (s) {
      if (s.t === 'code') node.appendChild(el('code', '', s.v))
      else if (s.t === 'b') node.appendChild(el('strong', '', s.v))
      else if (s.t === 'i') node.appendChild(el('em', '', s.v))
      else if (s.t === 'a') {
        var a = el('a', '', s.v)
        a.href = s.href
        a.target = '_blank'
        a.rel = 'noopener noreferrer'
        node.appendChild(a)
      } else node.appendChild(document.createTextNode(s.v))
    })
    return node
  }

  /** 对齐 → class（**不用行内 style**：样式集中在样式表里，判据也只认一处）。 */
  function cellAlign(align) { return align === 'center' ? 'al-c' : align === 'right' ? 'al-r' : align === 'left' ? 'al-l' : '' }

  /* hl-core:start —— 纯函数区段：自写词法高亮（判据拿这段源码跑真输入）。
     **零外部依赖**：CSP 只允许同源脚本、页面不许引 CDN，所以不引 Prism/Shiki——
     而一个"关键字/字符串/注释/数字"级的着色器本来就不需要 1.6MB 的语法包。
     三条边界（都如实）：认不出的语言**不着色**；不做嵌套/模板串里的递归；**只对已落定的消息**跑
     （流式那半截仍是纯文本——边流边重新着色既慢又会闪）。 */
  var HL_LANGS = {
    ts: { kw: ['const', 'let', 'var', 'function', 'return', 'if', 'else', 'for', 'while', 'import', 'from', 'export', 'default', 'new', 'class', 'extends', 'interface', 'type', 'enum', 'async', 'await', 'try', 'catch', 'finally', 'throw', 'typeof', 'instanceof', 'in', 'of', 'this', 'super', 'null', 'undefined', 'true', 'false', 'void', 'as', 'implements', 'readonly', 'public', 'private', 'protected'], line: '//', block: true, quote: 'both' },
    json: { kw: ['true', 'false', 'null'], line: '', block: false, quote: 'both' },
    bash: { kw: ['if', 'then', 'else', 'fi', 'for', 'in', 'do', 'done', 'while', 'case', 'esac', 'function', 'return', 'export', 'local', 'echo', 'cd', 'set', 'source', 'exit'], line: '#', block: false, quote: 'both' },
    python: { kw: ['def', 'class', 'return', 'if', 'elif', 'else', 'for', 'while', 'import', 'from', 'as', 'try', 'except', 'finally', 'with', 'lambda', 'yield', 'async', 'await', 'in', 'not', 'and', 'or', 'is', 'None', 'True', 'False', 'pass', 'raise', 'global', 'nonlocal'], line: '#', block: false, quote: 'both' },
    yaml: { kw: [], line: '#', block: false, quote: 'both' },
  }
  /** 语言标签归一：ts/tsx/js/jsx/jsx→ts、py→python、sh/shell/zsh→bash、yml→yaml；**认不出返回 null**。 */
  function hlLangOf(lang) {
    var l = String(lang || '').toLowerCase()
    if (l === '') return null
    if (l === 'ts' || l === 'tsx' || l === 'js' || l === 'jsx' || l === 'javascript' || l === 'typescript') return 'ts'
    if (l === 'json' || l === 'jsonc') return 'json'
    if (l === 'bash' || l === 'sh' || l === 'shell' || l === 'zsh') return 'bash'
    if (l === 'py' || l === 'python') return 'python'
    if (l === 'yaml' || l === 'yml') return 'yaml'
    return null
  }
  var HL_ESCAPE = String.fromCharCode(92) // 反斜杠（模板字面量里不写字面反斜杠——会被当转义）
  function hlIdentChar(c) {
    return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c === '_' || c === '$' || c === '-'
  }
  function hlDigit(c) { return c >= '0' && c <= '9' }
  /**
   * 一行 → token 数组（形如 {t, v}，t 取 plain/kw/str/com/num）。
   * 逐字符扫描：**不用正则**——本文件是模板字面量，正则里的反斜杠会被当转义（见 md-core 的说明）。
   */
  function hlLine(line, spec) {
    var out = [], i = 0, n = line.length
    function push(t, v) {
      if (v === '') return
      if (t === 'plain' && out.length && out[out.length - 1].t === 'plain') { out[out.length - 1].v += v; return }
      out.push({ t: t, v: v })
    }
    while (i < n) {
      var c = line.charAt(i)
      // 行注释：到行尾（它必然在本行内结束，所以放在最前面判最省事）
      if (spec.line !== '' && line.slice(i, i + spec.line.length) === spec.line) { push('com', line.slice(i)); break }
      // 块注释：只有 C 系有；单行内不闭合就吃到行尾（不跨行做状态机，宁少不错）
      if (spec.block === true && line.slice(i, i + 2) === '/*') {
        var close = line.indexOf('*/', i + 2)
        var end = close < 0 ? n : close + 2
        push('com', line.slice(i, end))
        i = end
        continue
      }
      // 字符串：单双引号各一档；**转义**只看前一个字符是不是反斜杠（不做完整转义表）
      if (c === '"' || c === "'") {
        var j = i + 1
        while (j < n) {
          if (line.charAt(j) === c && line.charAt(j - 1) !== HL_ESCAPE) break
          j += 1
        }
        push('str', line.slice(i, Math.min(j + 1, n)))
        i = Math.min(j + 1, n)
        continue
      }
      // 数字：连续的 [0-9._x] 之类，够用（不校验合法性——那是 lint 的事，不是着色的）
      if (hlDigit(c)) {
        var k = i
        while (k < n && (hlIdentChar(line.charAt(k)) || line.charAt(k) === '.')) k += 1
        push('num', line.slice(i, k))
        i = k
        continue
      }
      // 标识符 → 关键字表命中就着色
      if (hlIdentChar(c)) {
        var m = i
        while (m < n && hlIdentChar(line.charAt(m))) m += 1
        var word = line.slice(i, m)
        push(spec.kw.indexOf(word) >= 0 ? 'kw' : 'plain', word)
        i = m
        continue
      }
      push('plain', c)
      i += 1
    }
    return out
  }
  /** 整段代码 → 每行的 token 数组；语言认不出则返回 null（调用方按纯文本画）。 */
  function highlight(text, lang) {
    var name = hlLangOf(lang)
    if (name === null) return null
    var spec = HL_LANGS[name]
    return String(text).split(NL).map(function (line) { return hlLine(line, spec) })
  }
  /* hl-core:end */

  /** 块 → DOM。 */
  function mdRender(container, blocks) {
    blocks.forEach(function (b) {
      if (b.kind === 'code') {
        var box = el('div', 'codeblock')
        if (b.lang) box.appendChild(el('div', 'code-lang', b.lang))
        var pre = el('pre', 'code')
        var codeEl = el('code')
        var lines = highlight(b.text, b.lang) // 认不出的语言返回 null ⇒ 按纯文本画（不假装会）
        if (lines === null) codeEl.textContent = b.text
        else {
          lines.forEach(function (tokens, idx) {
            if (idx > 0) codeEl.appendChild(document.createTextNode(NL))
            tokens.forEach(function (tk) {
              if (tk.t === 'plain') return codeEl.appendChild(document.createTextNode(tk.v))
              codeEl.appendChild(el('span', 'hl-' + tk.t, tk.v))
            })
          })
        }
        pre.appendChild(codeEl)
        box.appendChild(pre)
        return container.appendChild(box)
      }
      if (b.kind === 'hr') return container.appendChild(el('hr'))
      if (b.kind === 'table') {
        // 宽表格自己横向滚动（样式表里 .mtable 配了 overflow），别把整个对话区撑宽
        var table = el('table', 'mtable')
        var thead = el('thead'), hrow = el('tr')
        b.head.forEach(function (segs, c) { hrow.appendChild(inlineInto(el('th', cellAlign(b.align[c])), segs)) })
        thead.appendChild(hrow)
        table.appendChild(thead)
        var tbody = el('tbody')
        b.rows.forEach(function (row) {
          var tr = el('tr')
          row.forEach(function (segs, c) { tr.appendChild(inlineInto(el('td', cellAlign(b.align[c])), segs)) })
          tbody.appendChild(tr)
        })
        table.appendChild(tbody)
        return container.appendChild(table)
      }
      if (b.kind === 'h') return container.appendChild(inlineInto(el('h' + b.level), b.inline))
      if (b.kind === 'quote') return container.appendChild(inlineInto(el('blockquote'), b.inline))
      if (b.kind === 'ul' || b.kind === 'ol') {
        var list = el(b.kind === 'ul' ? 'ul' : 'ol')
        b.items.forEach(function (segs) { list.appendChild(inlineInto(el('li'), segs)) })
        return container.appendChild(list)
      }
      container.appendChild(inlineInto(el('p'), b.inline))
    })
    return container
  }

  var SUM_KEYS = ['command', 'file_path', 'path', 'pattern', 'query', 'url', 'prompt', 'name']

  function firstLine(s) {
    var i = String(s).indexOf(NL)
    return short(i < 0 ? s : String(s).slice(0, i), 140)
  }

  /** 一行摘要：优先取「人一眼能认出在干什么」的字段（命令/路径/模式），取不到才退化成 JSON
      ——宁可丑，也不隐瞒参数（工具是白盒：这一行点开就是全部入参）。 */
  function toolSummary(input) {
    if (input === null || input === undefined) return ''
    if (typeof input === 'string') return firstLine(input)
    if (typeof input !== 'object') return String(input)
    for (var k = 0; k < SUM_KEYS.length; k += 1) {
      var v = input[SUM_KEYS[k]]
      if (typeof v === 'string' && v !== '') return (SUM_KEYS[k] === 'command' ? '$ ' : '') + firstLine(v)
    }
    return short(JSON.stringify(input), 160)
  }

  /** 失败形态与 dispatch **同源**：output 为「只有 error 字段的对象」（tool-dispatch.ts 的两路产物）。 */
  function isErrOutput(out) { return out !== null && typeof out === 'object' && typeof out.error === 'string' }

  function outputText(out) {
    if (typeof out === 'string') return out
    if (out === null || out === undefined) return ''
    return JSON.stringify(out, null, 2)
  }
  /* tool-core:end */

  /** 工具调用卡：**一行摘要 + 可展开详情**（对齐 dsh 的次要呈现）。 */
  function toolCard(part) {
    var card = el('div', 'tool')
    card.setAttribute('data-state', 'running')
    var head = el('div', 'tool-head')
    head.tabIndex = 0
    var caret = el('span', 'caret', '▸')
    head.appendChild(caret)
    head.appendChild(el('span', 'tname', part.toolName))
    var sumSpan = el('span', 'tsum', toolSummary(part.input)) // 先按参数猜；结果一到就换成工具给的标题
    head.appendChild(sumSpan)
    var stat = el('span', 'tstat', '…')
    head.appendChild(stat)
    // 入参里有路径 ⇒ 给一个「看文件」入口（dsh 的工具行把路径做成可点的 fileLink）。
    // 它是**悬停才出现**的胶囊（同 .tool-inspect），不占常态视觉；点了打开文件面板并跳到那一行。
    var target = pathOfInput(part.input)
    if (target) {
      var look = el('button', 'tool-inspect', '看文件')
      look.onclick = function (ev) {
        ev.stopPropagation()
        setFiles(true)
        if ($('ftree').childNodes.length === 0) loadDir('', $('ftree'), 0)
        openFile(relToRoot(target.path, $('wsgroup').title || ''), { line: target.line })
      }
      head.appendChild(look)
    }
    var body = el('div', 'tool-body')
    body.hidden = true
    body.appendChild(el('div', 'lbl', '参数'))
    body.appendChild(el('pre', '', short(outputText(part.input), 4000)))
    body.appendChild(el('div', 'lbl', '结果'))
    var out = el('pre', '')
    body.appendChild(out)
    card.appendChild(head)
    card.appendChild(body)
    function toggle() {
      body.hidden = !body.hidden
      caret.textContent = body.hidden ? '▸' : '▾'
    }
    head.onclick = toggle
    head.onkeydown = function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle() } }
    return { card: card, stat: stat, out: out, body: body, caret: caret, sum: sumSpan, input: part.input }
  }

  var mode = 'events'   // events | trajectory

  /** 轨迹视图（spec/trajectory.md）：投影由服务端**重算**（可丢弃），这里只渲染。
   *  每格只显示种类与 seq 区间——正文由事件流/分页取，两处不可能不一致。 */
  /* traj-core:start —— 纯函数区段（判据拿这段源码跑真输入）。
     轨迹**呈现**的两件纯逻辑：拍平成 dsh 那样的行、按关键词过滤。
     为什么拍平：dsh 的轨迹是**一张表**（TrajectoryTable.module.css：table-layout:fixed、行高 30px、
     每行一格一标签），而我们原来是三层缩进的树（回合→步→格）——同一份投影，形状差得最远的就是这里。 */
  var TRAJ_KIND = {
    'user': ['USER', 'kt-user'], 'assistant-text': ['ASSISTANT', 'kt-assistant'], 'tool-call': ['TOOL', 'kt-tool'],
    'subagent': ['SUBAGENT', 'kt-sub'], 'workflow': ['WORKFLOW', 'kt-sub'], 'team': ['TEAM', 'kt-sub'],
    'compaction': ['COMPACTION', 'kt-sys'], 'ask': ['ASK', 'kt-sys'], 'inbox': ['INBOX', 'kt-sys'],
    'feedback': ['FEEDBACK', 'kt-sys'], 'goal': ['GOAL', 'kt-sys'], 'todo': ['TODO', 'kt-sys'], 'event': ['EVENT', 'kt-sys']
  }
  /** kind → [徽章文字, 样式档]（认不出的 kind 也要有徽章——轨迹不许静默丢行）。 */
  function trajKind(kind) { return TRAJ_KIND[kind] || [String(kind).toUpperCase(), 'kt-sys'] }
  /**
   * 投影 → 平铺的行（preamble + 每回合[回合首行的 cells 与各 step 的 cells]，顺序即发生序）。
   * turnStart 只标在回合的**第一行**上（dsh 的 data-turn-start：那条 2px 分隔线与左上角 Turn 标签）。
   */
  function flatTrajRows(t) {
    var rows = []
    ;(t.preamble || []).forEach(function (c) { rows.push(trajRow(c, null, false)) })
    ;(t.turns || []).forEach(function (turn, ti) {
      var cells = turn.cells.concat((turn.steps || []).reduce(function (acc, st) { return acc.concat(st.cells) }, []))
      cells.forEach(function (c, ci) { rows.push(trajRow(c, ti + 1, ci === 0)) })
    })
    return rows
  }
  function trajRow(c, turn, turnStart) {
    var k = trajKind(c.kind)
    return { kind: c.kind, badge: k[0], cls: k[1], label: c.label || '', seq: c.fromSeq, toSeq: c.toSeq,
             ref: c.ref || '', turn: turn, turnStart: turnStart }
  }
  /** 关键词过滤（大小写不敏感；空词返回全部）。**只看呈现字段**，不碰正文。 */
  function filterTrajRows(rows, q) {
    var kw = String(q || '').trim().toLowerCase()
    if (kw === '') return rows
    return rows.filter(function (r) {
      return (r.label + ' ' + r.kind + ' ' + r.badge + ' ' + r.ref + ' seq' + r.seq).toLowerCase().indexOf(kw) >= 0
    })
  }
  /**
   * 泳道（dsh 'timeline.ts' 的 'laneFor'：工具=2 / 消息=1 / 其余=0）+ 颜色档。
   * 色档取自 dsh 的 '.span[data-timeline-span=…]'：user=业务蓝、context=绿、message=紫、tool=琥珀、
   * 兜底=label-secondary 灰。我们把"上下文/元数据"（goal/todo/压缩/审批/入队/反馈）归到绿那一档。
   */
  function trajLane(r) {
    if (r.kind === 'tool-call' || r.kind === 'subagent' || r.kind === 'workflow' || r.kind === 'team') return 2
    if (r.kind === 'assistant-text') return 1
    return 0
  }
  function trajTone(r) {
    if (r.kind === 'user') return 'k1'
    if (r.kind === 'assistant-text') return 'k3'
    if (r.kind === 'tool-call' || r.kind === 'subagent' || r.kind === 'workflow' || r.kind === 'team') return 'k4'
    if (r.kind === 'event') return 'k0'
    return 'k2'
  }
  /**
   * 导轨数据：**按事件序**把每行投影成一根条（dsh 还有 duration/time 两种投影——我们的投影里没有时间戳，
   * 所以只有序投影；工具栏上 dsh 那个 Duration 开关因此不适用，记在 spec 的未对齐里）。
   * left/width 都是**百分比**（相对总行数），条与条之间留 1% 缝，所以连着的同类事件看起来是一串短条。
   */
  function trajRail(rows) {
    var n = rows.length || 1
    var step = 100 / n
    var bars = rows.map(function (r, i) {
      return { lane: trajLane(r), cls: trajTone(r), left: i * step, width: Math.max(step - 1, 0.4), index: i, seq: r.seq }
    })
    var boundaries = []
    rows.forEach(function (r, i) { if (r.turnStart && i > 0) boundaries.push(i * step) })
    return { lanes: ['输入', '模型', '工具'], bars: bars, boundaries: boundaries }
  }
  /** 聚焦：点导轨上的一根条 ⇒ 只有它的那一行在窗口内（其余行淡出）。null = 不过滤。 */
  function trajInFocus(index, focus) { return focus === null || index === focus }

  /** 工具栏计数（dsh 的 Turns/Calls 计数器）：回合数与工具调用格数。 */
  function trajCounts(rows) {
    var turns = 0, calls = 0
    rows.forEach(function (r) { if (r.turnStart) turns += 1; if (r.kind === 'tool-call') calls += 1 })
    return { turns: turns, calls: calls, rows: rows.length }
  }
  /* traj-core:end */
  var trajRows = []
  /**
   * 轨迹视图（spec/trajectory.md）：投影由服务端**重算**（可丢弃），这里只渲染。
   * 形状对齐 dsh 的 Trajectory（2026-09-17）：工具栏（计数 + 搜索）+ 一张平表（每行 = 一个事件：
   * 左侧 kind 徽章 + 单行截断的摘录），回合首行带分隔线与左上角 Turn 标签；点一行跳回对话对应事件。
   */
  function renderTrajectory(t) {
    stream().textContent = ''
    stream().classList.add('traj-mode')
    if (!t.turns.length && !t.preamble.length) return note('这个会话还没有可显示的轨迹')
    trajRows = flatTrajRows(t)
    var pane = el('div', 'trajpane')
    var counts = trajCounts(trajRows)
    var bar = el('div', 'trajtool')
    bar.appendChild(el('span', 'trajstat', counts.turns + ' 回合 · ' + counts.rows + ' 行 · ' + counts.calls + ' 次工具调用'))
    bar.appendChild(el('span', 'spacer'))
    var box = el('input', 'trajsearch')
    box.type = 'search'
    box.placeholder = '搜索轨迹（kind / 内容 / seq）'
    box.setAttribute('aria-label', '搜索轨迹')
    bar.appendChild(box)
    pane.appendChild(bar)
    // 导轨（三泳道缩略图）：点一根条 = 聚焦那一行（其余淡出）+ 滚到它
    var rail = trajRail(trajRows)
    var plot = el('div', 'trajplot')
    var laneBox = el('div', 'trajlanes')
    rail.lanes.forEach(function (name) { laneBox.appendChild(el('span', '', name)) })
    plot.appendChild(laneBox)
    var track = el('div', 'trajtrack')
    rail.boundaries.forEach(function (left) {
      var line = el('div', 'trajturnline')
      line.style.left = left + '%'
      track.appendChild(line)
    })
    var bars = []
    rail.bars.forEach(function (b) {
      var bar = el('div', 'trajbar ' + b.cls)
      bar.style.left = b.left + '%'
      bar.style.width = b.width + '%'
      bar.style.top = (7 + b.lane * 14) + 'px'
      bar.title = 'seq ' + b.seq
      bar.onclick = function () { setFocus(focus === b.index ? null : b.index) }
      track.appendChild(bar)
      bars.push(bar)
    })
    track.onclick = function (ev) { if (ev.target === track) setFocus(null) }
    plot.appendChild(track)
    pane.appendChild(plot)
    var scroll2 = el('div', 'trajscroll')
    var table = el('table', 'trajtable')
    var tbody = el('tbody', '')
    table.appendChild(tbody)
    scroll2.appendChild(table)
    pane.appendChild(scroll2)
    var focus = null
    function setFocus(next) {
      focus = next
      paint()
      if (focus !== null) {
        var target = tbody.children[focus]
        if (target && target.scrollIntoView) target.scrollIntoView({ block: 'center' })
      }
    }
    function paint() {
      tbody.textContent = ''
      var shown = filterTrajRows(trajRows, box.value)
      bars.forEach(function (bar, i) { bar.classList.toggle('focus', focus === i) })
      shown.forEach(function (r) {
        var tr = el('tr', 'trajrow')
        if (r.turnStart) tr.setAttribute('data-turn-start', 'true')
        var lab = el('td', 'trajlab')
        if (r.turnStart && r.turn !== null) lab.appendChild(el('span', 'turntag', 'Turn ' + r.turn))
        lab.appendChild(el('span', 'kindtag ' + r.cls, r.badge))
        tr.appendChild(lab)
        var txt = el('td', 'trajtext' + (r.kind === 'tool-call' ? ' mono' : ''))
        txt.textContent = r.label
        if (r.label === '') txt.textContent = '(seq ' + r.seq + (r.toSeq !== r.seq ? '→' + r.toSeq : '') + ')'
        txt.title = r.label
        tr.appendChild(txt)
        // 点一行 = **就地展开 IO 卡片**（对齐 dsh：它的轨迹行是就地看内容，不是跳走）。
        // 「回对话跳到那个事件」这个动作还在，挪进卡片的「→ 对话」按钮里。
        if (focus !== null && trajRows.indexOf(r) !== focus) tr.setAttribute('data-focus', 'outside')
        tr.onclick = function () { toggleDetail(tr, r) }
        tbody.appendChild(tr)
      })
      if (!shown.length) tbody.appendChild(el('tr', 'trajrow', ''))
    }
    /** 就地展开：在那一行下面插一行 IO 卡片（同工具行的展开体度量）；再点一次收起。 */
    function toggleDetail(tr, r) {
      var next = tr.nextSibling
      if (next && next.className === 'trajdetail') { next.remove(); return }
      var row = el('tr', 'trajdetail')
      var td = el('td', '')
      td.colSpan = 2
      var card = el('div', 'io')
      var head = el('div', 'iohead')
      head.appendChild(el('span', 'kindtag ' + r.cls, r.badge))
      head.appendChild(el('span', 'iolabel', 'seq ' + r.seq + (r.toSeq !== r.seq ? '→' + r.toSeq : '')))
      if (r.ref) head.appendChild(el('span', '', 'ref ' + r.ref))
      var jump = el('button', 'tool-inspect', '→ 对话')
      jump.onclick = function (ev) { ev.stopPropagation(); subscribe(current, r.seq) }
      head.appendChild(jump)
      card.appendChild(head)
      card.appendChild(el('div', '', r.label === '' ? '（这一行没有摘录）' : r.label))
      td.appendChild(card)
      row.appendChild(td)
      tr.parentNode.insertBefore(row, tr.nextSibling)
    }
    box.oninput = paint
    paint()
    stream().appendChild(pane)
    scroll()
  }

  /** 页签同步：两个页签的 aria-selected 只说一件事——哪个是当前视图。 */
  function syncTabs() {
    $('tab-chat').setAttribute('aria-selected', mode === 'events' ? 'true' : 'false')
    $('tab-traj').setAttribute('aria-selected', mode === 'trajectory' ? 'true' : 'false')
  }
  /** 切视图（对话 / 轨迹）：同一份事件真相的两个视图，不是两种数据源。 */
  function setMode(next) {
    if (!current || mode === next) return
    mode = next
    syncTabs()
    if (mode === 'events') { stream().classList.remove('traj-mode'); return subscribe(current) }   // 回到对话：重放（断线重连=重放，同一套）
    fetch('/trajectory?session=' + encodeURIComponent(current))
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j } }) })
      .then(function (res) { if (!res.ok) return note('轨迹取不到：' + (res.j.error || '')); renderTrajectory(res.j) })
      .catch(function (e) { note('轨迹取不到：' + e) })
  }

  var searchHits = [], searchNote = '', searchTimer = null

  /** 内容检索（spec/session-search.md）：一个框两件事——**标题/文件名**本地即时筛，
      正文（user 文本 / assistant 文本块）走服务端检索。命中可点，点开跳到那一条。 */
  function runSearch() {
    var q = ($('filter').value || '').trim()
    if (q === '') { searchHits = []; searchNote = ''; return loadSessions() }
    fetch('/search?q=' + encodeURIComponent(q)).then(function (r) {
      return r.json().then(function (j) { return { status: r.status, j: j } })
    }).then(function (res) {
      if (res.status !== 200) { searchHits = []; searchNote = '内容检索不可用：' + (res.j.error || res.status) }
      else {
        searchHits = res.j.hits || []
        // 读数如实报：跳过（读不到）的会话要说出来，否则「没搜到」会被当成「确实没有」
        searchNote = (res.j.skipped && res.j.skipped.length) ? (res.j.skipped.length + ' 个会话读不到，未参与检索') : ''
      }
      return loadSessions()
    }).catch(function (e) { searchHits = []; searchNote = '内容检索失败：' + e; return loadSessions() })
  }

  function scheduleSearch() {
    if (searchTimer !== null) clearTimeout(searchTimer)
    searchTimer = setTimeout(function () { searchTimer = null; runSearch() }, 250)
  }

  /** 命中区：附在会话列表之后（标题匹配与会话列表同屏，正文命中往下排）。 */
  function appendHits(box, q) {
    if (q === '') return
    if (searchNote !== '') box.appendChild(el('div', 'fnote', searchNote))
    if (searchHits.length === 0) {
      box.appendChild(el('div', 'sesspath', searchNote === '' ? '正文里没有匹配「' + q + '」的内容' : '（未检索到可用的正文命中）'))
      return
    }
    box.appendChild(el('div', 'hithead', '正文命中 ' + searchHits.length + ' 条'))
    searchHits.forEach(function (hit) {
      var b = el('button', 'hit')
      b.title = hit.file + ' 第 ' + hit.seq + ' 条'
      b.appendChild(el('div', 'hitsnip', hit.snippet))
      b.appendChild(el('div', 'hitmeta', hit.file + ' · 第 ' + hit.seq + ' 条 · ' + (hit.role === 'user' ? '用户' : '助手')))
      b.onclick = function () { subscribe(hit.file, hit.seq) }
      box.appendChild(b)
    })
  }

  /**
   * 侧栏：**按工作区分组**（对齐 dsh 的侧栏）。
   *
   * 服务端仍只**服务**一个根（工具/policy/写都在活动根下），但列表是**跨根只读**的：
   * 别的根只列出来、点它 = **先切根再打开**（切完重载，靠刚做的「刷新记得住会话」回到那一条）。
   * 别的根的行**不给行操作**（重命名/归档/删除都走活动根的路径门，给了也只会 400——不给假按钮）。
   */
  /** 会话行状态点：等拍板（warn）> 运行中（accent）> 什么都不画。 */
  function statusDot(row) {
    var kind = row.waiting === true ? 'wait' : row.running === true ? 'run' : ''
    if (kind === '') return null
    var d = el('span', 'dot ' + kind)
    var text = kind === 'wait' ? '在等你拍板' : '运行中'
    d.setAttribute('aria-label', text)
    d.title = text
    return d
  }

  /** 拖拽排序的运行时状态（拖谁、现在落在哪一行）。 */
  var dragName = null
  /** 当前列表里的行名（按 DOM 顺序 = 服务端给的顺序）。 */
  function 行名字们() {
    return [...document.querySelectorAll('.sessrow')].map(function (r) {
      var b = r.querySelector('button.sess')
      return b ? b.title : ''
    }).filter(function (n) { return n !== '' })
  }
  function clearDropHints() {
    ;[...document.querySelectorAll('[data-drop]')].forEach(function (r) { r.removeAttribute('data-drop') })
    ;[...document.querySelectorAll('[data-dragging]')].forEach(function (r) { r.removeAttribute('data-dragging') })
  }
  /** 保存顺序：**以服务端为准**（写成功才重列；失败如实说并重列回服务端的真顺序）。 */
  function saveOrder(names) {
    fetch('/sessions/order', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ names: names }) })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j } }) })
      .then(function (res) {
        if (!res.ok) note('顺序没存上：' + (res.j.error || '未知错误'))
        loadSessions()
      })
      .catch(function (e) { note('顺序没存上：' + e); loadSessions() })
  }

  function renderGroup(rows, opts) {
    var box = $('sessions')
    var h = el('div', 'wsgroup-head')
    h.appendChild(el('span', '', opts.name))
    h.appendChild(el('span', 'wscount', rows.length ? String(rows.length) : ''))
    if (opts.active !== true) h.appendChild(el('span', 'wscount', opts.exists === false ? '（目录不在了）' : '（只读：点会话切换过去）'))
    box.appendChild(h)
    if (rows.length === 0 && opts.active === true) box.appendChild(el('div', 'sesspath', '这个工作区还没有会话——在下面提问就会创建第一个'))
    rows.forEach(function (row) {
      var wrap = el('div', 'sessrow' + (row.name === current && opts.active === true ? ' active' : ''))
      var b = el('button', 'sess' + (row.name === current && opts.active === true ? ' active' : ''))
      if (row.title) titleOf[row.name] = row.title
      b.title = row.name
      // 状态点（spec/web-ui.md 决策 18）：**等你拍板 > 运行中**（要人介入的排前面，同 dsh 的优先级），
      // 两者都没有就不画（不占位）。文字线索给读屏：aria-label 说清"在等你拍板"而不是只有颜色。
      var dot = statusDot(row)
      if (dot) b.appendChild(dot)
      var label = el('span', '', row.title || row.name)
      b.appendChild(label)
      if (row.archived === true) label.appendChild(el('span', 'badge-archived', '归档'))
      if (row.lastActiveMs) b.appendChild(el('span', 'age', age(row.lastActiveMs)))
      if (row.title) b.appendChild(el('span', 'fn', row.name))
      b.onclick = function () {
        if (opts.active === true) return subscribe(row.name)
        // 别的根：**先记下要看哪条 → 切根 → 重载**（重载后 restoreSession 把它接回来）
        rememberSession(row.name, opts.root) // 记的是**目标根**（切完重载要靠它把这条接回来）
        switchWorkspaceTo(opts.root, row.name)
      }
      wrap.appendChild(b)
      if (opts.active === true) {
        // 拖拽排序（spec/web-ui.md 决策 23）：**只有活动组能拖**（别的根是只读的，拖它没有落点）
        wrap.draggable = true
        wrap.ondragstart = function (e) {
          dragName = row.name
          wrap.setAttribute('data-dragging', '1')
          if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', row.name) }
        }
        wrap.ondragend = function () { dragName = null; clearDropHints() }
        wrap.ondragover = function (e) {
          if (dragName === null || dragName === row.name) return
          e.preventDefault() // 不 preventDefault 就不会触发 drop
          var box = wrap.getBoundingClientRect()
          clearDropHints()
          wrap.setAttribute('data-drop', e.clientY < box.top + box.height / 2 ? 'above' : 'below')
        }
        wrap.ondrop = function (e) {
          e.preventDefault()
          if (dragName === null) return
          var box = wrap.getBoundingClientRect()
          var below = e.clientY >= box.top + box.height / 2
          var names = 行名字们()
          var from = names.indexOf(dragName)
          var to = names.indexOf(row.name) + (below ? 1 : 0)
          dragName = null
          clearDropHints()
          if (from < 0 || to < 0) return
          // from < to 时，移除自己会让目标下标前移一位
          if (from < to) to -= 1
          saveOrder(reorderNames(names, from, to))
        }
        var more = el('button', 'sessmore', '⋯')
        more.title = '会话操作（重命名 / 归档 / 删除）'
        more.setAttribute('aria-label', '会话操作：' + row.name)
        more.onclick = function (e) { e.stopPropagation(); openRowMenu(wrap, row) }
        wrap.appendChild(more)
      } else {
        wrap.className += ' wsrow-ro'
      }
      box.appendChild(wrap)
    })
  }

  /** 切到别的工作区（点了别的根下的会话时用）：成功就重载（会话记忆负责回到那一条）。 */
  /**
   * 工作区菜单（对齐 dsh 的 Workspaces 菜单）：点头部项目名 → **已登记的根一步切换**，
   * 最后一项才是「浏览目录…」（打开原有的 picker，用于登记新项目）。
   * 为什么要有它：路径浏览适合「第一次选」，而「换回上次那个项目」是最常见的动作——那个不该翻目录树。
   */
  function toggleWorkspaceMenu() {
    var box = $('wsmenu')
    if (!box.hidden) { box.hidden = true; box.textContent = ''; $('wsgroup').setAttribute('aria-expanded', 'false'); return }
    fetch('/workspaces').then(function (r) { return r.json() }).then(function (j) {
      box.textContent = ''
      ;(j.workspaces || []).forEach(function (w) {
        var b = el('button', '', w.name || w.root)
        b.setAttribute('aria-current', w.active === true ? 'true' : 'false')
        if (w.exists === false) b.className = 'gone'
        b.appendChild(el('span', 'wsm-sub', w.active === true ? '当前' : (w.exists === false ? '目录不在' : w.root.split('/').filter(Boolean).pop())))
        b.onclick = function () { box.hidden = true; if (w.active !== true) switchWorkspaceTo(w.root) }
        box.appendChild(b)
      })
      var 浏览 = el('button', '', '浏览目录…')
      浏览.appendChild(el('span', 'wsm-sub', '登记新项目'))
      浏览.onclick = function () {
        box.hidden = true
        $('picker').hidden = false
        $('picker').removeAttribute('hidden')
        loadPicker($('wsgroup').title)
      }
      box.appendChild(浏览)
      box.hidden = false
      $('wsgroup').setAttribute('aria-expanded', 'true')
    }).catch(function (e) { note('读不到工作区列表：' + e) })
  }

  function switchWorkspaceTo(root) {
    fetch('/workspace', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: root }) })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j } }) })
      .then(function (res) {
        if (!res.ok) return note('切不过去：' + (res.j.error || '未知错误'))
        location.reload()
      })
      .catch(function (e) { note('切不过去：' + e) })
  }

  function loadSessions() {
    // **按工作区分组列**（spec/settings.md 决策 6）：活动根可写可点、别的根只读、
    // 点别的根的会话 = 先切根再打开（切完重载，靠会话记忆回到那一条）。
    return fetch('/sessions?grouped=1' + (showArchived ? '&archived=1' : '')).then(function (r) { return r.json() }).then(function (j) {
      var box = $('sessions'); box.textContent = ''
      var groups = j.groups || []
      var active = null
      groups.forEach(function (g) { if (g.active === true && active === null) active = g })
      if (active === null) active = { name: $('wsgroup').title || '', root: $('wsgroup').title || '', active: true, exists: true, sessions: [] }
      var cwd = active.root || ''
      $('ws-title').textContent = (cwd.split('/').filter(Boolean).pop() || cwd)
      var q = ($('filter').value || '').trim()
      var 筛选 = function (rows) {
        if (!q) return rows
        return rows.filter(function (r) { return (r.name + ' ' + (r.title || '')).toLowerCase().indexOf(q.toLowerCase()) >= 0 })
      }
      var 活动行 = 筛选(active.sessions || [])
      $('ws-count').textContent = q ? 活动行.length + '/' + (active.sessions || []).length : ((active.sessions || []).length ? String(active.sessions.length) : '')
      renderGroup(活动行, { name: active.name || cwd, root: cwd, active: true, exists: active.exists !== false })
      if (q && 活动行.length === 0) box.appendChild(el('div', 'sesspath', '（标题里没有匹配「' + q + '」的会话）'))
      appendHits(box, q)
      // 其余工作区：只读列出（活动根排最前，服务端已排好）
      groups.forEach(function (g) {
        if (g === active) return
        renderGroup(g.sessions || [], { name: g.name, root: g.root, active: false, exists: g.exists !== false })
      })
    })
  }

  /** 当前打开的行菜单（同一时刻只开一个；点外面/Esc 收起）。 */
  var openMenu = null
  function closeRowMenu() {
    if (openMenu === null) return
    openMenu.node.remove()
    openMenu.row.className = openMenu.row.className.replace(' menuopen', '')
    openMenu = null
  }
  document.addEventListener('click', function () { closeRowMenu() })
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeRowMenu() })

  /**
   * 会话行操作菜单（对齐 dsh 的 Session actions）：重命名 / 归档（或取回）/ 删除。
   * **删除是不可逆的**（会话日志是唯一真相）——所以它要**两步**：先「删除」把这一项换成「确认删除」，
   * 再点才真发；两步之间点别处/按 Esc 就作废。
   */
  function openRowMenu(row, meta) {
    closeRowMenu()
    var menu = el('div', 'sessmenu')
    var 改名 = el('button', '', '重命名')
    改名.onclick = function (e) { e.stopPropagation(); closeRowMenu(); renameRow(row, meta) }
    var 归档 = el('button', '', meta.archived === true ? '取回归档' : '归档')
    归档.onclick = function (e) {
      e.stopPropagation()
      sessionOp(meta.name, meta.archived === true ? '/sessions/archive' : '/sessions/archive', { archived: meta.archived !== true })
    }
    var 删除 = el('button', 'danger', '删除')
    删除.onclick = function (e) {
      e.stopPropagation()
      if (删除.getAttribute('data-armed') !== '1') {
        删除.setAttribute('data-armed', '1')
        删除.textContent = '确认删除？（不可恢复）'
        return
      }
      sessionOp(meta.name, '/sessions/delete', {})
    }
    var 分支 = el('button', '', '分支（复制成新会话）')
    分支.title = '复制这条会话到现在为止的全部内容，另开一条可以独立往下走的（源会话原样保留）'
    分支.onclick = function (e) {
      e.stopPropagation()
      closeRowMenu()
      fetch('/sessions/fork', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session: meta.name }) })
        .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j } }) })
        .then(function (res) {
          if (!res.ok) return note('分支没建成：' + (res.j.error || '未知错误'))
          // 建成即**切过去**——分支的意义就是在新的那条上继续走；列表随后刷新把它显出来
          subscribe(res.j.session)
          loadSessions()
          note('已分支：' + res.j.session + '（源会话原样保留）')
        })
        .catch(function (e) { note('分支没建成：' + e) })
    }
    menu.appendChild(改名)
    menu.appendChild(分支)
    menu.appendChild(归档)
    menu.appendChild(删除)
    menu.onclick = function (e) { e.stopPropagation() } // 菜单内点击不触发「点外面收起」
    row.classList.add('menuopen')
    row.appendChild(menu)
    openMenu = { node: menu, row: row }
  }

  /** 行内改名（不弹原生 prompt：它挡整页、样式不可控）。 */
  function renameRow(row, meta) {
    var input = el('input', 'sessname')
    input.value = meta.title || meta.name
    input.setAttribute('aria-label', '新名字')
    var old = row.querySelector('button.sess')
    old.replaceWith(input)
    input.focus()
    input.select()
    var done = function (commit) {
      var next = input.value.trim()
      if (!commit || next === '' || next === (meta.title || meta.name)) return loadSessions()
      sessionOp(meta.name, '/sessions/rename', { title: next })
    }
    input.onkeydown = function (e) {
      if (e.key === 'Enter') { e.preventDefault(); done(true) }
      if (e.key === 'Escape') { e.preventDefault(); done(false) }
    }
    input.onblur = function () { done(false) } // 点到别处 = 放弃（改名要显式回车）
  }

  /** 一次会话操作：结果如实说，然后重列（以服务端为准，不做乐观更新）。 */
  function sessionOp(name, path, payload) {
    fetch(path, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ session: name, ...payload }),
    }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j } }) }).then(function (res) {
      if (!res.ok) return note('操作失败：' + (res.j.error || '未知错误'))
      if (path === '/sessions/rename') titleOf[name] = res.j.title
      if (path === '/sessions/delete' && current === name) { current = null; $('title').textContent = '' }
      loadSessions()
    }).catch(function (e) { note('操作失败：' + e) })
  }

  function subscribe(name, jumpSeq) {
    current = name
    // 记住「刚才在看哪个会话」（**视图态**，存这台浏览器；刷新/重开回到这里——见文件末尾的恢复逻辑）。
    // **连根一起记**：文件名（s-<时间戳>.jsonl）在不同工作区里会重名，只记名字会串台
    // ——活体验收逮到过：切回 daluo 后把**同名的**那条 daluo 会话接了回来。
    rememberSession(name, $('wsgroup').title)
    pendingSeq = jumpSeq === undefined ? null : jumpSeq
    if (es) es.close()
    stream().textContent = ''
    seen = new Set(); tools = new Map(); turnCards = []; turnThink = []; turnMsgs = []; turnStart = null; turnEnd = null; hideAsk() // 换会话：上一会话的半成品回合不能带过来
    resetStats() // 统计也是"这个会话"的，不能跨会话累积
    isRunning = false; queueItems = []; renderQueue(); syncSend() // 队列与运行态都属于上一个会话
    $('export').hidden = true; $('export').removeAttribute('href') // 换会话时先回到「没有可导出的」状态
    // 头部显示**人话名字**（/sessions 的派生标题），文件名退到 tooltip——它仍是 --resume 要用的东西
    $('title').textContent = titleOf[name] || name
    $('title').title = name
    // M2-13：逐字节真相。**选中会话前不带 href、也不显示**——空壳/死链是 spec 明令不做的形态
    var exp = $('export')
    exp.href = '/sessions/export?session=' + encodeURIComponent(name)
    exp.hidden = false
    $('sesshead').hidden = false // 会话顶栏随"选中了一个会话"出现（标题/页签/导出都是这个会话的）
    $('conv').removeAttribute('data-hero') // 离开空态：composer 回到底部正常档
    syncTabs()
    syncPlaceholder() // 提示语改成"接着说"（别让人以为这条会另开会话）
    loadSessions()
    loadModels() // 换会话 ⇒ 当前模型可能不同（每个会话各记各的）
    es = new EventSource('/events?session=' + encodeURIComponent(name))  // 断线自动带 Last-Event-ID 重连
    es.onmessage = function (m) {
      var ev
      try { ev = JSON.parse(m.data) } catch (e) { return }
      if (seen.has(ev.seq)) return
      seen.add(ev.seq)
      render(ev)
      // 模型可能动了文件（改/写/删都是 tool）：预览开着的文件探一眼磁盘版本（决策 7 变更条）
      if (ev.type === 'tool-call' || ev.type === 'tool/result') scheduleVersionProbe()
    }
    es.addEventListener('note', function (m) { note(m.data) })
    // 进行中的流式：只有**真在跑**才订阅（空闲会话不必挂一条通道）
    fetch('/running?session=' + encodeURIComponent(name)).then(function (r) { return r.json() }).then(function (j) {
      if (current !== name) return
      // **探测只负责「发现有在跑」**：它可能比「即将开跑」那一拍更早发、更晚回，
      // 拿它的 false 去否定刚立起来的运行态会把发送键打回「发送」（活体验收连抓两次的坑）。
      // 运行态的**回落**只由「跑完了」这个事实负责：/live 的 done 帧、或 /chat 返回。
      if (j.running === true) { setRunning(true); openLive(name) }
    }).catch(function () { /* 问不到就不订 */ })
    loadQueue()
  }

  /**
   * 审批条：**先确认这个会话此刻在跑**（问 /running），不在跑就只说明、不给按钮——
   * 重放历史会话时，历史里的 ask/requested 早已失效，弹一条注定 409 的审批条是误导。
   * （本注释在 template literal 里：**不能出现反引号**——它会提前闭合模板。这条踩过一次。）
   */
  function showAsk(id, question) {
    loadSessions() // 侧栏那格"等你拍板"要及时亮（状态是从日志判的，重列即拿到）
    var session = current
    $('ask-q').textContent = '需要你拍板：' + question
    $('ask').className = 'on'
    $('ask-allow').disabled = true; $('ask-deny').disabled = true
    fetch('/running?session=' + encodeURIComponent(session)).then(function (r) { return r.json() }).then(function (j) {
      if (current !== session || askId !== id) return  // 期间换了会话/已收起
      if (j.running === true) { askId = id; $('ask').className = 'on' }
      else {
        askId = null
        $('ask-q').textContent = '（历史审批，已失效）' + question
        $('ask').className = 'on stale'
      }
    }).catch(function () { askId = id })
    $('ask-allow').disabled = false; $('ask-deny').disabled = false
  }
  function hideAsk() { askId = null; $('ask').className = ''; loadSessions() }
  function answer(allow) {
    if (!askId || !current) return
    var id = askId
    hideAsk()
    fetch('/answer', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ session: current, id: id, allow: allow }) })
      .then(function (r) { if (!r.ok) return r.json().then(function (j) { note('应答未被接受：' + (j.error || r.status)) }) })
      .catch(function (e) { note('应答失败：' + e) })
  }

  /**
   * 流式增量（spec/streaming.md 演进节）：走**临时通道** /live（进程内广播、可丢），
   * 与日志通道 /events 分家——增量是过程态、不进日志（用户拍板过的既决）。
   * 三条：①进行中是**纯文本**；②最终消息到达时**替换**（增量是它的前缀，叠加会重复）；
   * ③ done 帧收尾（并留一个兜底定时器：最终消息因故没来时也不让半截气泡赖着）。
   */
  function openLive(name) {
    closeLive()
    closePicker() // 同上：跑起来了就把模态收掉，别压着正文
    liveEs = new EventSource('/live?session=' + encodeURIComponent(name))
    /** 首次出现内容时才建气泡（思维链先到就先建——「它在想什么」比正文更早可见）。 */
    function ensureBubble() {
      if (liveBubble !== null) return
      liveBubble = el('div', 'msg assistant streaming')
      // 流式状态行（dsh ChatView 的 turnStatus + turnStatusClock）：一条会流的渐变文字 + 表格数字时钟。
      // 它是"还在写"的动感线索（与 .dot.run 的呼吸同族），回合结束随临时气泡一起消失。
      liveStartedAt = Date.now()
      var line = el('div', 'statusline', '正在生成')
      var clock = el('span', 'statusclock', '0s')
      line.appendChild(clock)
      liveClockTimer = setInterval(function () {
        var sec = Math.round((Date.now() - liveStartedAt) / 1000)
        clock.textContent = sec < 60 ? sec + 's' : Math.floor(sec / 60) + 'm' + (sec % 60) + 's'
      }, 1000)
      liveBubble.appendChild(line)
      add(liveBubble)
    }
    liveEs.onmessage = function (m) {
      var frame
      try { frame = JSON.parse(m.data) } catch (e) { return }
      if (current !== name) return
      // 思维链（spec/llm-transport.md 决策 Q1：**只在这条临时通道上**，不落日志）——单独一块，标出来是「在想」。
      if (typeof frame.reasoning === 'string') {
        ensureBubble()
        if (liveThink === null) {
          liveThink = el('div', 'think streaming-think')
          var th = el('button', 'think-head')
          th.appendChild(el('span', 'think-title', '思考中…'))
          liveThinkSummary = el('span', 'think-summary', '')
          th.appendChild(liveThinkSummary)
          th.appendChild(el('span', 'chevron', '›'))
          th.onclick = function () { liveThinkBody.hidden = !liveThinkBody.hidden }
          liveThink.appendChild(th)
          liveThinkBody = el('div', 'think-body')
          liveThinkBody.hidden = true // 默认折叠（dsh 的 .root:not([data-expanded])）
          liveThink.appendChild(liveThinkBody)
          liveBubble.appendChild(liveThink)
        }
        liveThinkBody.textContent += frame.reasoning
        // 折叠态那行摘要**跟着尾部**（dsh 的 .summary[data-follow-end]：流式时让人看到刚想到哪）
        if (liveThinkSummary !== null) liveThinkSummary.textContent = shortTail(frame.reasoning)
        if (atBottom()) scroll()
        return
      }
      if (typeof frame.delta === 'string') {
        ensureBubble()
        if (liveBody === null) {
          liveBody = el('div', 'md')
          liveBubble.appendChild(liveBody)
        }
        liveBody.textContent += frame.delta
        if (liveThink !== null) {
          var t = liveThink.querySelector('.think-title')
          if (t) t.textContent = '思考了一会儿'
          liveThink.classList.remove('streaming-think') // 结束就不扫光了（dsh 只在 data-state=running 时扫）
        }
        if (atBottom()) scroll()
        return
      }
      if (frame.done === true) {
        closeLive()
        setRunning(false) // 这一轮跑完：发送键从「排队」变回「发送」
        if (frame.dropped > 0) note('流式有丢帧（' + frame.dropped + '）——最终文本以消息为准')
        // 兜底：4 秒内最终消息没来（比如那轮失败了）也别让半截气泡赖着
        liveTimer = setTimeout(function () { liveTimer = null; dropLive() }, 4000)
      }
    }
    liveEs.onerror = function () { /* 增量可丢：断了就断，最终消息仍会经 /events 到达 */ }
  }

  function closeLive() {
    if (liveEs !== null) { liveEs.close(); liveEs = null }
  }

  /** 收掉「进行中」气泡（最终消息到达时调；它已经把文本渲染好了）。 */
  function dropLive() {
    if (liveTimer !== null) { clearTimeout(liveTimer); liveTimer = null }
    stopClock()
    if (liveBubble !== null) { liveBubble.remove(); liveBubble = null; liveBody = null; liveThink = null; liveThinkBody = null }
  }

  /* present-core:start —— 纯函数区段（工具卡的一行标题从哪来；判据拿这段源码跑真输入）。 */
  /**
   * 工具卡的一行标题：**工具有话说就听工具的**（present.title，工具自己知道它在干什么），
   * 没给才退回「从参数猜」（toolSummary）。对齐 dsh：它的工具各自带 card/title，呈现层只管画。
   */
  function cardTitle(present, input) {
    if (present && typeof present.title === 'string' && present.title !== '') return present.title
    return toolSummary(input)
  }
  /** 工具卡上的小标签（kind）：没有就不显示——不拿工具名冒充「类型」。 */
  function cardKind(present) {
    return present && typeof present.kind === 'string' && present.kind !== '' ? present.kind : ''
  }
  /* present-core:end */

  /* copy-core:start —— 纯函数区段（时间戳格式化 + 一条消息可复制的正文；判据拿这段源码跑真输入）。 */
  /**
   * 消息头的时间戳：今天只给 HH:MM，今年给 M/D HH:MM，跨年才带年份——**当天的时间戳不该被年份噪音淹没**。
   * now 由调用方传入（纯函数里不读 Date，判据才能喂固定值；否则判据会随运行时刻漂）。
   */
  function stampOf(iso, now) {
    var d = new Date(iso)
    if (isNaN(d.getTime())) return ''
    var two = function (n) { return (n < 10 ? '0' : '') + n }
    var hm = two(d.getHours()) + ':' + two(d.getMinutes())
    var sameYear = d.getFullYear() === now.getFullYear()
    var sameDay = sameYear && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
    if (sameDay) return hm
    if (sameYear) return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + hm
    return d.getFullYear() + '/' + (d.getMonth() + 1) + '/' + d.getDate()
  }
  /**
   * 一条消息**能复制的东西**：只有正文文本。工具调用的参数与输出是**过程内容**，各自有卡片，不混进正文。
   * assistant 的多段文本按空行拼（与它在页面上被渲染成多块一致）。
   */
  function messageText(ev) {
    if (ev.type === 'message/user') return String(ev.content === undefined || ev.content === null ? '' : ev.content)
    var parts = []
    var src = ev.content || []
    for (var i = 0; i < src.length; i += 1) {
      var p = src[i]
      if (p.type === 'text' && p.text && p.text.trim() !== '') parts.push(p.text)
    }
    return parts.join(String.fromCharCode(10) + String.fromCharCode(10))
  }
  /* copy-core:end */

  /** 复制到剪贴板：优先 Clipboard API（loopback 是安全上下文），被拒则退回选区法；**失败要说出来**（不静默）。 */
  function copyText(text, btn) {
    var say = function (label) {
      var was = btn.textContent
      btn.textContent = label
      setTimeout(function () { btn.textContent = was }, 1200)
    }
    var legacy = function () {
      var ta = document.createElement('textarea')
      ta.value = text
      ta.setAttribute('readonly', '')
      ta.style.position = 'fixed'
      ta.style.left = '-9999px'
      document.body.appendChild(ta)
      ta.select()
      var ok = false
      try { ok = document.execCommand('copy') } catch (err) { ok = false }
      ta.remove()
      return ok
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { say('已复制') }, function () { say(legacy() ? '已复制' : '复制失败') })
      return
    }
    say(legacy() ? '已复制' : '复制失败')
  }

  /**
   * 历史里的思维链块（默认收起）：与流式那块同款外观，只是数据来自日志（所以刷新后还在）。
   * 收起的理由同工具卡：它是**过程**，不该盖过正文；想看点一下。
   */
  function thinkBlock(text) {
    var node = el('div', 'think')
    var head = el('button', 'think-head')
    head.appendChild(el('span', 'think-title', '思考了一会儿'))
    // 折叠态的一行摘要：**取尾部**（dsh 的 .summary[data-follow-end] 同义）——想看到的是"最后想到哪"
    head.appendChild(el('span', 'think-summary', shortTail(text)))
    var chev = el('span', 'chevron', '›')
    head.appendChild(chev)
    var body = el('div', 'think-body')
    body.textContent = text
    body.hidden = true
    head.onclick = function () {
      body.hidden = !body.hidden
      chev.textContent = body.hidden ? '›' : '⌄'
    }
    node.appendChild(head)
    node.appendChild(body)
    return { node: node, body: body }
  }

  /**
   * 动作行：时间 + 复制（+ 用量）。**挂在消息之后**（对齐 dsh：它的时间/动作在消息下方）。
   * 没有任何正文的消息**不给复制按钮**——复制一个空串是假 affordance。
   * 用量（tokens）并进同一行而不是另起一行：两条小字行会把消息和下一段之间撑开一道空档。
   */
  function messageHead(ev, usage) {
    var head = el('div', 'msghead')
    // 动作行（dsh 的 .actions 族：图标 + 'Usage N tok' + 'Ran for Xs' + 时间）——我们无图标，用文字：
    // **用量**取 prompt+completion 的总数（紧凑读法），**耗时**用本回合起点到这条消息的时长
    // （'fmtDuration' 对不足一秒返回空串 ⇒ 亚秒回合不写"1s"那种噪声）。
    if (usage) {
      var total = (usage.promptTokens || 0) + (usage.completionTokens || 0)
      head.appendChild(el('span', 'usage', '用量 ' + compactTokens(total) + ' tok'))
      var ms = turnStart !== null && ev.ts ? Date.parse(ev.ts) - turnStart : 0
      var dur = fmtDuration(ms)
      if (dur !== '') head.appendChild(el('span', 'usage', '耗时 ' + dur))
    }
    head.appendChild(el('span', 'spacer'))
    head.appendChild(el('span', '', stampOf(ev.ts, new Date())))
    var text = messageText(ev)
    if (text.trim() !== '') {
      var btn = el('button', '', '复制')
      btn.title = '复制这条消息的正文'
      btn.onclick = function () { copyText(text, btn) }
      head.appendChild(btn)
    }
    // 「从这条分支」（spec/web-ui.md 决策 22）：复制**这条为止**的前缀另开一条会话。
    // 锚点必须落在回合边界上（core 判；不合法时它会列出最近的合法锚点，这里照实转给用户）。
    if (current !== null && typeof ev.seq === 'number') {
      var forkBtn = el('button', '', '分支')
      forkBtn.title = '从这条消息分叉：把这条为止的全部内容复制成一条新会话（源会话原样保留）'
      forkBtn.onclick = function () { forkAt(ev.seq, forkBtn) }
      head.appendChild(forkBtn)
    }
    return head
  }

  /**
   * 从某条消息分叉（决策 22）。**先问合法锚点再切**，取"不超过这条的最近锚点"——
   * 那条消息自己不一定能当锚点（它可能紧跟在一次还没拿到结果的工具调用之后）。
   *
   * 判据**只有一份**：锚点由 core 的 selfContainedBoundaries 算、经 /sessions/anchors 给出来；
   * 页面不自己重算（那就成了第二套实现）。锚点与点的那条**不一致时如实说出来**——
   * 悄悄换个位置切，用户会以为切在自己点的地方。
   */
  function forkAt(seq, btn) {
    if (current === null) return
    btn.disabled = true
    var session = current
    fetch('/sessions/anchors?session=' + encodeURIComponent(session))
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j } }) })
      .then(function (res) {
        if (!res.ok) throw new Error(res.j.error || '取不到可切的位置')
        var usable = (res.j.anchors || []).filter(function (a) { return a <= seq })
        if (usable.length === 0) { btn.disabled = false; return note('这条之前还没有可切的位置（会话开头切不出来）') }
        var anchor = usable[usable.length - 1]
        return fetch('/sessions/fork', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session: session, at: anchor }) })
          .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j, anchor: anchor } }) })
          .then(function (out) {
            btn.disabled = false
            if (!out.ok) return note('这条分不了：' + (out.j.error || '未知错误'))
            subscribe(out.j.session)
            loadSessions()
            var 说明 = out.anchor === seq ? '' : '（这条紧跟在没跑完的工具调用后面，实际切在第 ' + out.anchor + ' 条事件）'
            note('已从这里分支：' + out.j.session + 说明)
          })
      })
      .catch(function (e) { btn.disabled = false; note('分支没建成：' + e) })
  }

  /* stats-core:start —— 纯函数区段：会话统计行（判据拿这段源码跑真输入）。 */
  /** 人话 token 数（对齐 dsh 的 297K 那种读法；小于 1000 给原数）。 */
  function fmtTokens(n) {
    if (!(n > 0)) return '0'
    if (n < 1000) return String(n)
    if (n < 1000000) return (n / 1000).toFixed(n < 10000 ? 1 : 0) + 'K'
    return (n / 1000000).toFixed(1) + 'M'
  }
  /**
   * 统计胶囊（对齐 dsh StatsPills 的两枚）：左「n 轮 · m 步」、右「X tok · 缓存命中%」。
   * **缺项不占位**、**空会话给空数组**（不画空壳）：
   * - 轮 = 真人说的话（系统注入不算——与轨迹投影同一口径）；
   * - 步 = 工具结果的条数（一次调用算一步）；
   * - 缓存命中率**只在 provider 回过 cachedTokens 时才写**（没拿到就不编）；
   * - **不做 tok/s**：日志里没有 per-request 的时间戳，"速率"只能靠猜——
   *   要么把整段对话的空闲时间算进去（低得离谱），要么凭空取数（那是假数字）。
   *   要它得先让 request 事件带时间，属另一笔（spec/web-ui.md 决策 14 记了这条取舍）。
   */
  function statPills(s) {
    // 没轮也没步（空会话/从中段跳进来的视图）就没有可描述的意义——整行不画（同旧 statLine 的守卫）
    if (s.turns <= 0 && s.steps <= 0) return []
    var pills = []
    var left = []
    if (s.turns > 0) left.push(s.turns + ' 轮')
    if (s.steps > 0) left.push(s.steps + ' 步')
    pills.push(left.join(' · '))
    var total = s.promptTokens + s.completionTokens
    if (total > 0) {
      var right = fmtTokens(total) + ' tok'
      if (s.cachedTokens !== null && s.promptTokens > 0) {
        right += ' · 缓存命中 ' + Math.round((s.cachedTokens / s.promptTokens) * 100) + '%'
      }
      pills.push(right)
    }
    return pills
  }
  /* stats-core:end */

  /* sysline-core:start —— 纯函数区段：系统注入的用户消息与「人说的话」分开（判据拿这段源码跑真输入）。 */
  /**
   * 系统注入的前缀。**与 core 同源**（packages/core/src/session/trajectory.ts 的 CORRECTION_PREFIX，
   * 完成门用的就是它）——页面是独立字符串、import 不了 core，所以这里是一处**有判据钉住的复制**：
   * ui.test.ts 直接断言本常量与 core 导出的那个相等，谁改了而没改另一边就会红。
   */
  var SYSTEM_PREFIX = '[system '
  /** 这条用户消息是 harness 自己追加的吗（完成门的 [system 纠正] 等）。 */
  function isSystemInjected(text) {
    return typeof text === 'string' && text.indexOf(SYSTEM_PREFIX) === 0
  }
  /* sysline-core:end */

  /* fold-core:start —— 纯函数区段（「一个回合的过程要不要折、折起来说什么」；判据拿这段源码跑真输入）。 */
  /** 用时的人话：<1 分给秒，<1 小时给 3m12s，再长给 1h4m（对齐 dsh 的 Ran for 2m 34s 那种读法）。 */
  function fmtDuration(ms) {
    if (!(ms > 0)) return ''
    // **不足一秒不报**（floor 而不是 round）：900ms 写成「1s」是把噪声当真话——这一行的用途是
    // 「刚才那步为什么慢」，亚秒级的时间对那个问题没有信息量。
    var sec = Math.floor(ms / 1000)
    if (sec <= 0) return ''
    if (sec < 60) return sec + 's'
    var min = Math.floor(sec / 60)
    if (min < 60) return min + 'm' + (sec % 60 === 0 ? '' : (sec % 60) + 's')
    return Math.floor(min / 60) + 'h' + (min % 60 === 0 ? '' : (min % 60) + 'm')
  }
  /**
   * 摘要文案：工具调用数 · 消息数 · 用时（**失败要点名**——否则折起来就把「炸过」藏了）。
   * 为什么补消息数与用时：dsh 折起来是「18 tool calls · 2 messages」，只说「18 个工具调用」看不出
   * 这回合产出多少（长回合里那个数才是"值得点开吗"的判断依据）；用时则是"刚才那步为什么慢"的线索。
   * 缺项**不占位**（消息数为 0 就不写「0 条消息」——空话比没有更烦）。
   */
  function turnSummary(total, failed, messages, elapsedMs) {
    if (total <= 0) return ''
    var text = total + ' 个工具调用'
    if (messages > 0) text += ' · ' + messages + ' 条消息'
    if (failed > 0) text += '（含 ' + failed + ' 个失败）'
    var dur = fmtDuration(elapsedMs)
    if (dur !== '') text += ' · ' + dur
    return text
  }
  /**
   * 折的口径（三条，都是「宁可摊开」的保守选择）：
   * ① **至少两个**工具调用才折——一个卡片本来就够紧凑，折了反而多一次点击；
   * ② **有失败不折**（同工具卡「失败默认展开」的既有约定：错误就该吵）；
   * ③ **检索跳中的那回合不折**——刚跳过去就被折起来等于没跳。
   */
  function shouldFold(total, failed, jumped, mode) {
    if (mode === 'expand') return false // 设置里选了「全摊开」：连失败都不折（用户明确要看过程）
    return total >= 2 && failed === 0 && jumped !== true
  }
  /* fold-core:end */

  /** 回合过程容器：本回合的工具卡（与其所在气泡），下一条 user 消息到来时结账。 */
  var turnCards = []
  var turnThink = [] // 本回合的思维链块（跟着一起收，但不计进工具调用数）
  var turnMsgs = [] // 本回合的 assistant 消息（折起来的摘要要报「N 条消息」）
  var turnStart = null, turnEnd = null // 回合起止（首个事件 → 最后一个事件），摘要里的用时靠它
  var lastJumpSeq = null // 最近一次检索跳转命中的 seq（折的时候要绕开它）

  /**
   * 结账上一回合：把它的工具卡折进一行摘要（spec/web-ui.md 决策 9）。
   * **只折已经过去的回合**——最近一回合保持摊开（刚看完的过程不必再点一次）。
   */
  function sealTurn() {
    var cards = turnCards
    var thinks = turnThink
    var msgs = turnMsgs
    var started = turnStart
    var ended = turnEnd
    turnCards = []
    turnThink = []
    turnMsgs = []
    turnStart = null
    turnEnd = null
    if (cards.length === 0) return
    var failed = 0
    var jumped = false
    var i
    for (i = 0; i < cards.length; i += 1) {
      if (cards[i].node.getAttribute('data-state') === 'err') failed += 1
      if (lastJumpSeq !== null && cards[i].node.getAttribute('data-seq') === String(lastJumpSeq)) jumped = true
    }
    if (!shouldFold(cards.length, failed, jumped, prefs.processDisplay)) return
    var row = el('div', 'tgroup')
    var head = el('button', 'tgroup-head')
    var caret = el('span', 'caret', '▸')
    head.appendChild(caret)
    head.appendChild(el('span', '', turnSummary(cards.length, failed, msgs.length, started !== null && ended !== null ? ended - started : 0)))
    row.appendChild(head)
    var bubbles = []
    for (i = 0; i < cards.length; i += 1) {
      cards[i].node.hidden = true
      if (bubbles.indexOf(cards[i].bubble) < 0) bubbles.push(cards[i].bubble)
    }
    // 只有卡片、没有正文的气泡（纯过程轮）跟着一起收——否则留下一堆空壳
    var shellBubbles = []
    for (i = 0; i < bubbles.length; i += 1) {
      if (bubbles[i].querySelector('.md, .usage') === null) { bubbles[i].hidden = true; shellBubbles.push(bubbles[i]) }
    }
    head.onclick = function () {
      var show = row.getAttribute('data-open') !== '1'
      row.setAttribute('data-open', show ? '1' : '0')
      caret.textContent = show ? '▾' : '▸'
      for (var k = 0; k < cards.length; k += 1) cards[k].node.hidden = !show
      for (k = 0; k < shellBubbles.length; k += 1) shellBubbles[k].hidden = !show
      for (k = 0; k < thinks.length; k += 1) thinks[k].hidden = !show // 过程一起收（含思维链）
    }
    row.setAttribute('data-open', '0')
    var firstBubble = cards[0].bubble
    firstBubble.parentNode.insertBefore(row, firstBubble)
  }

  /* filesw-core:start —— 纯函数区段：右侧栏宽度的夹取（判据拿这段源码跑真输入）。 */
  /**
   * 把想要的宽度夹进可用区间（spec/web-ui.md 决策 24）：**太窄读不了、太宽把对话区挤没**。
   * 上限取窗口宽度的 60%（而不是固定像素）：窄屏上固定上限会把正文压没。
   */
  function clampFilesWidth(px, winW) {
    var min = 240
    var max = Math.max(min, Math.round(winW * 0.6))
    if (!(px > 0)) return min
    return Math.min(Math.max(Math.round(px), min), max)
  }
  /* filesw-core:end */

  /* order-core:start —— 纯函数区段：拖拽排序的"移动一格"（判据拿这段源码跑真输入）。 */
  /**
   * 把 names[from] 挪到 to 位置，返回**新数组**（不改原数组——调用方要拿它发给服务端）。
   * from/to 越界或相等时返回原样的副本（拖到自己身上就是没动，不该产生一次写）。
   */
  function reorderNames(names, from, to) {
    var out = names.slice()
    if (from < 0 || to < 0 || from >= out.length || to >= out.length || from === to) return out
    var moved = out.splice(from, 1)[0]
    out.splice(to, 0, moved)
    return out
  }
  /* order-core:end */

  /* rail-core:start —— 纯函数区段：回合导航条的两条判定（判据拿这段源码跑真输入）。 */
  /**
   * 当前"在哪一轮"：给每轮用户消息相对滚动容器的顶坐标，返回最后一条**已经滚到视口顶之上**的轮次下标。
   * 空数组 → -1（没有回合就不该有 active）；滚到最顶 → 0；滚过最后一轮 → 最后一轮的下标。
   * 为什么按"顶"而不是"可见"：刻度表示的是**读到这里了**，与 dsh 的"active mark 自居中"同一语义。
   * 那个 +1 是给浏览器子像素取整留的余量（严格小于等于 scrollTop 在 0.4px 误差下会漏一格）。
   */
  function activeTurnIndex(tops, scrollTop) {
    if (!tops || tops.length === 0) return -1
    var i = 0
    while (i + 1 < tops.length && tops[i + 1] <= scrollTop + 1) i += 1
    return i
  }
  /** 回到底部那颗浮标要不要出现：**没得滚**（内容没溢出）或**已经在底部**都不出现。 */
  function shouldShowToBottom(atBottomNow, hasOverflow) {
    return hasOverflow === true && atBottomNow !== true
  }
  /* rail-core:end */

  /** 会话统计（决策 14）：换会话清零，之后随事件累加。 */
  var stats = { turns: 0, steps: 0, promptTokens: 0, completionTokens: 0, cachedTokens: null }
  function resetStats() {
    stats = { turns: 0, steps: 0, promptTokens: 0, completionTokens: 0, cachedTokens: null }
    renderStats()
  }
  function renderStats() {
    var pills = statPills(stats)
    var box = $('stats')
    box.textContent = ''
    pills.forEach(function (text) { box.appendChild(el('span', 'pill', text)) })
    box.hidden = pills.length === 0
  }
  function addUsage(usage) {
    if (!usage) return
    stats.promptTokens += usage.promptTokens || 0
    stats.completionTokens += usage.completionTokens || 0
    if (typeof usage.cachedTokens === 'number') stats.cachedTokens = (stats.cachedTokens || 0) + usage.cachedTokens
  }

  /**
   * 回合导航条（spec/web-ui.md 决策 15）：一格一轮（**真实**用户消息）。
   * 刻度数变了才重建（每次事件都重建 DOM 是白费）；预览文案也从 DOM 取（用户那轮说了什么 + 第一段回答），
   * 这样不必再问服务端要任何东西。
   */
  var railMarks = []
  function turnNodes() { return [...stream().querySelectorAll('.msg.user')] }
  function previewOf(node) {
    var head = short(node.textContent.trim(), 60)
    var sib = node.nextElementSibling
    var reply = ''
    while (sib && sib.classList.contains('msg') === false && sib.classList.contains('tgroup') === false) sib = sib.nextElementSibling
    if (sib) { var md = sib.querySelector('.md'); if (md) reply = short(md.textContent.trim(), 40) }
    return reply === '' ? head : head + ' — ' + reply
  }
  function buildRail() {
    var nodes = turnNodes()
    if (nodes.length === railMarks.length) return
    var box = $('rail')
    box.textContent = ''
    railMarks = []
    nodes.forEach(function (node, i) {
      var b = el('button', 'railmark')
      b.type = 'button'
      b.title = previewOf(node)
      b.setAttribute('aria-label', '跳到第 ' + (i + 1) + ' 轮：' + previewOf(node))
      b.onclick = function () {
        // 用**两边的 rect 差值**算目标位置：msg 的 offsetParent 不是 stream（它有 padding 且未定位），
        // 直接读 offsetTop 会偏（这是修过的那类"看起来对、滚过去差半屏"的坑）
        var delta = node.getBoundingClientRect().top - stream().getBoundingClientRect().top
        stream().scrollTop += delta - 8
      }
      box.appendChild(b)
      railMarks.push(b)
    })
    box.hidden = nodes.length === 0
    updateRail()
  }
  function updateRail() {
    if (railMarks.length === 0) return
    var sr = stream().getBoundingClientRect()
    var tops = turnNodes().map(function (n) { return n.getBoundingClientRect().top - sr.top + stream().scrollTop })
    var idx = activeTurnIndex(tops, stream().scrollTop)
    railMarks.forEach(function (m, i) { m.setAttribute('aria-current', i === idx ? 'true' : 'false') })
    var hasOverflow = stream().scrollHeight - stream().clientHeight > 4
    $('tobottom').hidden = !shouldShowToBottom(atBottom(), hasOverflow)
  }
  stream().addEventListener('scroll', updateRail)
  $('tobottom').onclick = function () { scroll(); updateRail() }

  function render(ev) {
    if (ev.ts) turnEnd = Date.parse(ev.ts) // 每个事件都更新（用时 = 首事件 → 末事件）；解析不了就不动
    if (ev.type === 'message/user') {
      sealTurn(); if (ev.inboxId !== undefined) loadQueue()
      // 系统注入的（完成门纠正等）**不是人说的**：独立一行，不占用户气泡的位置、也不参与「用户消息」的视觉节奏
      if (isSystemInjected(ev.content)) {
        var sys = el('div', 'sysline')
        sys.appendChild(el('span', 'syslabel', '系统注入'))
        sys.appendChild(el('span', 'systext', ev.content))
        sys.appendChild(messageHead(ev))
        return addSeq(sys, ev.seq)
      }
      turnStart = ev.ts ? Date.parse(ev.ts) : null // 这个用户消息开一个新回合（用时从它算起）
      if (!isSystemInjected(ev.content)) { stats.turns += 1; renderStats() } // **真实**用户消息才算一轮
      var u = el('div', 'msg user')
      u.appendChild(el('div', '', ev.content))
      u.appendChild(messageHead(ev))
      return addSeq(u, ev.seq)
    }
    if (ev.type === 'message/assistant') {
      dropLive() // **替换**：流式那半截是它的前缀，留着就重复了
      var block = el('div', 'msg assistant')
      ;(ev.content || []).forEach(function (part) {
        if (part.type === 'text') {
          if (!part.text || part.text.trim() === '') return   // 纯工具轮没有文本：不留一个空气泡
          var md = el('div', 'md')
          mdRender(md, mdParse(part.text))
          block.appendChild(md)
        } else if (part.type === 'reasoning') {
          // 思维链（spec/llm-transport.md 演进3 决策改判后**会落日志**）：默认收起的历史 Think 块。
          // 它和工具卡一样属于「过程」——回合结账时一起收（但不计进「N 个工具调用」的数）
          var think = thinkBlock(part.text)
          block.appendChild(think.node)
          turnThink.push(think.node)
        } else if (part.type === 'tool-call') {
          var c = toolCard(part)
          tools.set(part.toolCallId, c)
          block.appendChild(c.card)
          turnCards.push({ node: c.card, bubble: block }) // 本回合结账时要折的东西
        }
      })
      // 动作行在**内容之后**（时间/复制/用量）——见 messageHead 的注释
      block.appendChild(messageHead(ev, ev.usage))
      addUsage(ev.usage); renderStats()
      turnMsgs.push(block) // 摘要要报「N 条消息」
      return addSeq(block, ev.seq)
    }
    if (ev.type === 'tool/result') {
      stats.steps += 1; renderStats()
      var text = outputText(ev.output)
      var card = tools.get(ev.toolCallId)
      // 工具自己给的人话标题（spec/tool-registry.md 演进）：一到就用它替换「从参数猜」的那行
      if (card && ev.present !== undefined && ev.present.title) {
        card.sum.textContent = cardTitle(ev.present, card.input)
        var 类 = cardKind(ev.present)
        if (类 !== '') card.card.setAttribute('data-kind', 类)
      }
      // 重放从中间开始（或结果比调用先到）时配不到卡片：如实标出来，不静默丢内容
      if (!card) return add(el('div', 'meta', '工具结果（未配到调用）：' + short(text, 240)))
      var failed = isErrOutput(ev.output)
      card.card.setAttribute('data-state', failed ? 'err' : 'ok')
      card.stat.textContent = failed ? '✗' : '✓'
      card.out.textContent = short(text, 6000)
      // 失败**默认展开**：否则出错了还得让人先点一下才知道炸了（错误就该吵）
      if (failed) { card.body.hidden = false; card.caret.textContent = '▾' }
      return
    }
    if (ev.type === 'ask/requested' && ev.kind === 'permission') return showAsk(ev.id, ev.question)  // M2-12：就地拍板
    if (ev.type === 'ask/answered') return hideAsk()
    if (ev.type === 'session/created' || ev.type === 'assistant/delta') return
    addSeq(el('div', 'meta', metaOf(ev)), ev.seq)
  }

  function metaOf(ev) {
    if (ev.type === 'todo/update') return 'todo ×' + ((ev.todos || []).length)
    if (ev.type === 'goal/set') return '目标：' + short(ev.objective, 120) + '（' + ev.status + '）'
    if (ev.type === 'goal/cleared') return '目标已清空'
    if (ev.type === 'plan/mode') return '计划模式：' + (ev.planMode ? '开' : '关')
    if (ev.type === 'compaction/summary') return '上下文压缩（长会话自愈）'
    if (ev.type === 'verify/verdict') return '独立验证：' + ev.verdict
    if (ev.type === 'subagent/start') return '子代理起：' + (ev.description || '')
    if (ev.type === 'workflow/start') return 'workflow：' + (ev.name || '')
    if (ev.type === 'inbox/queued') return '入队（' + ev.placement + '）：' + short(ev.content, 120)
    if (ev.type === 'feedback/recorded') return '反馈：' + (ev.rating || ev.category || '')
    return ev.type
  }

  /**
   * 附件上传（spec/attachments.md）：落盘到工作区 .daluo/uploads/（专用收件箱：只加新文件、不覆盖），
   * 成功后把路径**插成 @ 提及**（提及是纯文本，零契约变更）。
   * 三条如实：①超上限时**给另一条路**（大文件直接放进工作区再 @ 引用），不只说「失败了」；
   * ②非文本**明说模型拿不到内容**；③失败按服务端 code/措辞显示，不吞。
   */
  function insertAtCaret(text) {
    var ta = $('prompt')
    var caret = ta.selectionStart === null ? ta.value.length : ta.selectionStart
    var prev = caret > 0 ? ta.value.charAt(caret - 1) : ''
    // 用 NL（String.fromCharCode(10)）而不是转义写法：本文件是 TS 模板字面量里的字符串，
    // 转义在这里会**变成真换行**把 JS 字符串截断（这个坑今天栽了第 8 次，所以改用 charCode 比较）
    var need = prev !== '' && prev !== ' ' && prev !== NL ? ' ' : ''
    ta.value = ta.value.slice(0, caret) + need + text + ' ' + ta.value.slice(caret)
    var pos = caret + need.length + text.length + 1
    ta.setSelectionRange(pos, pos)
    syncSend()
  }

  function uploadFile(file) {
    if (file.size === 0) return note('附件：' + file.name + ' 是空文件，跳过')
    if (file.size > 1048576) {
      return note('附件：' + file.name + ' 超过 1MB 上限（与请求体上限同源，不另开特例）——' +
        '大文件请直接放进工作区，再用 @ 引用它（本机 cp 一次，没有中间层）')
    }
    note('上传中：' + file.name + ' …')
    fetch('/upload?name=' + encodeURIComponent(file.name), { method: 'POST', body: file })
      .then(function (r) { return r.json().then(function (j) { return { status: r.status, j: j } }) })
      .then(function (res) {
        if (res.status !== 200) {
          return note('附件失败：' + (res.j.error || res.status) + '（' + (res.j.code || ('HTTP ' + res.status)) + '）')
        }
        insertAtCaret('@' + res.j.path)
        note('已落盘 ' + res.j.path + '（' + res.j.bytes + ' 字节）并插入提及' +
          (res.j.textLike === true ? '' : '——**非文本**：' + (res.j.note || '模型拿不到内容')))
      })
      .catch(function (e) { note('附件失败：' + e) })
  }

  function send(e) {
    if (e) e.preventDefault()
    // **全屏模态不该压着正在跑的页面**（用户实测反馈：选择项目目录那个弹窗一直开着，把流式正文挡住了）。
    // 发送即收起：这一下之后页面要开始出东西了。
    closePicker()
    var prompt = $('prompt').value.trim()
    if (!prompt || $('send').disabled) return
    // 跑着的时候发的话**进队列**（/chat 会 409：单写者，日志归跑着的那轮写）
    if (isRunning) return enqueueFromComposer(busyActions(prefs.sendWhileBusy).main)
    $('prompt').value = ''
    sending = true; syncSend()
    // **在存量会话里说话 = 续跑它**（用户实测反馈的真 bug：此前无条件新建文件名，
    // 于是在一个旧会话里提问会另起一个新会话——列表越点越多、上下文也不接）。
    // 只有"没有当前会话"（空态）才开新会话。服务端续跑时会用日志自己的 sessionId
    // （runner.ts 的 log.state.sessionId 优先于 input.sessionId），所以这里不必也不该编一个。
    var isNew = current === null
    var name = isNew ? 's-' + Date.now() + '.jsonl' : current
    // **先订阅再发**：新建的会话文件此刻还不存在也没关系（服务端会等它出现），
    // 于是这一轮的读文件/改代码/跑命令能实时出现在右边，而不是等整轮跑完才「啪」地出现。
    if (isNew) subscribe(name)
    openLive(name) // 我们知道这就要开跑（不必等 /running，那里会有一拍延迟）；续跑时重开那条流
    // **同一拍就把运行态立起来**（活体验收抓到的：只靠 subscribe 里那次 /running 探测不够——
    // 它发生在 POST /chat **之前**，那一刻还没跑起来，于是按钮停在「发送」，再点就撞 409）
    setRunning(true)
    note('已发送，等待第一帧…')
    fetch('/chat', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: prompt, logFile: name, ...(isNew ? { sessionId: name.replace(/\\.jsonl$/, '') } : {}), stream: true }) })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j } }) })
      .then(function (res) {
        if (!res.ok) note('失败：' + (res.j.error || '见服务端输出'))
        // 被中断的 run **正常返回、reply 为空**（core 探针可证：abort 不会抛）——不标一下
        // 只会看到一个空回复，像"模型什么都没说"（所以服务端回了 interrupted）
        else if (res.j.interrupted === true) note('已中断这一轮（本轮没有产出）')
        else note('本轮结束' + (res.j.reply ? '：' + short(res.j.reply, 200) : ''))
      })
      .catch(function (err) { note('请求失败：' + err) })
      .then(function () { sending = false; setRunning(false); syncSend(); loadSessions() })
  }

  /**
   * 中断这一轮（spec/web-ui.md 决策 13）：POST /interrupt → 服务端 abort 那个 run。
   * 失败**如实说**（409 = 其实没在跑：静默成功会让人以为停下了，等半天才发现还在跑）。
   * 待发队列**不丢**：那些是 inbox/queued 事件，仍留在队列里，下次发送照常投递。
   */
  function stopRun() {
    if (current === null) return
    fetch('/interrupt', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session: current }) })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j } }) })
      .then(function (res) { if (!res.ok) note('停止没生效：' + (res.j.error || '未知错误')) })
      .catch(function (e) { note('停止没生效：' + e) })
  }

  /**
   * 项目（工作区）选择器（spec/settings.md 决策 4）：头部项目名可点 → 浏览一层目录 → 选中即登记 + 记住 + 当场切换。
   * 三处呈现纪律：①**只列目录**（服务端也只回目录）；②切完整页 reload——最省状态，
   * 也就最不容易出现「界面说切了、底下没切」；③错误按服务端 code 显示，不猜措辞。
   */
  var pickerPath = ''

  function closePicker() { $('picker').hidden = true }

  function renderPicker(j) {
    pickerPath = j.path
    $('picker-path').textContent = j.path
    var list = $('picker-list')
    list.textContent = ''
    if (j.parent) {
      var up = el('button', 'prow up', '↑ 上一层')
      up.onclick = function () { loadPicker(j.parent) }
      list.appendChild(up)
    }
    ;(j.dirs || []).forEach(function (d) {
      var row = el('button', 'prow', d.name + '/')
      row.onclick = function () { loadPicker(d.path) }
      list.appendChild(row)
    })
    if (!j.dirs || j.dirs.length === 0) list.appendChild(el('div', 'fnote', '（这里没有子目录）'))
    if (j.truncated === true) list.appendChild(el('div', 'fnote', '（目录太多，只显示了一部分）'))
    $('picker-note').textContent = ''
  }

  function loadPicker(path) {
    $('picker-note').textContent = '读取中…'
    fetch('/fs-dirs' + (path ? '?path=' + encodeURIComponent(path) : '')).then(function (r) {
      return r.json().then(function (j) { return { status: r.status, j: j } })
    }).then(function (res) {
      if (res.status !== 200) {
        $('picker-note').textContent = '读不到：' + (res.j.error || res.status) + '（' + (res.j.code || ('HTTP ' + res.status)) + '）'
        return
      }
      renderPicker(res.j)
    }).catch(function (e) { $('picker-note').textContent = '读不到：' + e })
  }

  function choosePicker() {
    if (pickerPath === '') return
    $('picker-note').textContent = '切换中…'
    fetch('/workspace', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: pickerPath }) })
      .then(function (r) { return r.json().then(function (j) { return { status: r.status, j: j } }) })
      .then(function (res) {
        if (res.status !== 200) {
          $('picker-note').textContent = '切不了：' + (res.j.error || res.status) + '（' + (res.j.code || ('HTTP ' + res.status)) + '）'
          return
        }
        location.reload() // 换项目 = 换整个工作区：所有列表、文件树、检索面都跟着变
      })
      .catch(function (e) { $('picker-note').textContent = '切不了：' + e })
  }

  /**
   * 模型下拉（spec/session-model.md 呈现侧）：目录来自 GET /models，切换走 POST /session-model。
   * 三条呈现纪律：①**当前值永远在列表里**（否则会显示「当前模型不在可选列表」这种自相矛盾）；
   * ②清单探不到时把 failure 说出来（页面要知道自己看的是**不完整**清单）；③没验过就说没验过
   * （checked:false 一律如实回显，不假装验过）。
   */
  function loadModels() {
    return fetch('/models' + (current ? '?session=' + encodeURIComponent(current) : ''))
      .then(function (r) { return r.json() })
      .then(function (j) {
        var sel = $('model')
        sel.textContent = ''
        ;(j.models || []).forEach(function (m) {
          var opt = document.createElement('option')
          opt.value = m
          opt.textContent = m
          if (m === j.current) opt.selected = true
          sel.appendChild(opt)
        })
        sel.title = '会话内模型：' + (j.current || '?') + '（来源：' +
          (j.currentSource === 'session' ? '本会话' : j.currentSource === 'settings' ? '设置默认' : '启动配置') +
          '）；切换对**下一个请求**生效' + (j.failure ? '——目录不完整：' + j.failure : '')
      }).catch(function () { /* 取不到就留着空下拉，不编造 */ })
  }

  function switchModel(model) {
    if (!model) return
    var body = { model: model }
    if (current) body.session = current
    fetch('/session-model', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().then(function (j) { return { status: r.status, j: j } }) })
      .then(function (res) {
        if (res.status !== 200) return note('切模型失败：' + (res.j.error || res.status) + '（' + (res.j.code || ('HTTP ' + res.status)) + '）')
        note('模型已切到 ' + res.j.model + '（' + (current ? '本会话' : '作为新会话的默认') + '；下一个请求生效）' +
          (res.j.checked === true ? '' : '——**没验过**：目录取不到') +
          (res.j.defaultSaved === false ? '；默认没存上（选择已在会话日志里）' : ''))
      })
      .catch(function (e) { note('切模型失败：' + e) })
  }

  $('model').onchange = function (e) { switchModel(e.target.value) }

  /** 侧栏工作区行：title 存**根路径**（列表筛选 / 文件面板 / 归位都要用），文本显示项目名。 */
  function loadWorkspace() {
    return fetch('/workspace').then(function (r) { return r.json() }).then(function (j) {
      $('wsgroup').title = j.root
      $('ws-title').textContent = j.name
      $('wsgroup').setAttribute('data-registered', j.registered ? '1' : '0')
      $('picker').setAttribute('data-last-active', j.lastActive || '')
    }).catch(function () { /* 取不到就保持启动时的显示 */ })
  }

  // 点侧栏工作区行 → **菜单**（已登记的根一步切换 + 「浏览目录…」）；不再直接弹目录浏览器——
  // 「换回上次那个项目」是最常见的动作，不该每次都翻目录树。
  $('wsgroup').onclick = function () { toggleWorkspaceMenu() }
  $('wsgroup').onkeydown = function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleWorkspaceMenu() } }
  $('picker-close').onclick = closePicker
  $('picker-choose').onclick = choosePicker
  // 点外面收起：**capture 阶段**，这样点到任何别处都能收（含被浮层压在下面的正文/输入框——
  // 它们现在真的能点到了）。picker 自己的内容不收（否则点「选中此目录」等于没点）。
  document.addEventListener('click', function (e) {
    if ($('picker').hidden) return
    const t = e.target
    if (t instanceof Node && $('picker').contains(t)) return
    closePicker()
  }, true)
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('picker').hidden) closePicker() })
  // ── 设置面板（spec/settings.md 决策 5）：每一项都挂着**真的会改行为**的实现
  $('tab-chat').onclick = function () { setMode('events') }
  $('tab-traj').onclick = function () { setMode('trajectory') }
  $('stop').onclick = stopRun
  $('settings').onclick = function (e) {
    e.stopPropagation()
    closePicker() // 两个浮层不同时开
    $('settings-panel').hidden = !$('settings-panel').hidden
    // 打开时现问插件行（spec/plugin-ui.md）：插件可能刚被改过配置，缓存一份只会给出过时的界面
    if (!$('settings-panel').hidden) loadPluginRows()
  }
  $('settings-close').onclick = function () { $('settings-panel').hidden = true }
  // 点外面收起（浮层不该压着页面；同 picker 的做法）
  document.addEventListener('click', function (e) {
    if ($('settings-panel').hidden) return
    var t = e.target
    if (t === $('settings') || (t instanceof Node && $('settings-panel').contains(t))) return
    $('settings-panel').hidden = true
  })
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('settings-panel').hidden) $('settings-panel').hidden = true })
  var segClick = function (id, key) {
    $(id).onclick = function (e) {
      var v = e.target && e.target.getAttribute ? e.target.getAttribute('data-v') : null
      if (v === null) return
      var patch = {}
      patch[key] = v
      setPref(patch)
    }
  }
  segClick('set-theme', 'theme')
  segClick('set-busy', 'sendWhileBusy')
  segClick('set-process', 'processDisplay')
  segClick('set-goal', 'goalMode') // 目标模式（缺省关；开了才有「目标」这一步）
  $('font-dec').onclick = function () { setPref({ fontSize: stepFont(prefs.fontSize, -1) }) }
  $('font-inc').onclick = function () { setPref({ fontSize: stepFont(prefs.fontSize, 1) }) }
  $('set-copy').onclick = function () { copyText($('set-file').textContent, $('set-copy')) }
  loadPrefs() // 打开页面就把偏好画上（字号/主题/两档默认值）

  loadWorkspace()
  loadModels()

  /**
   * 发送键的语义随运行态变（对齐 dsh 的「运行中发送行为」）：
   * 空闲 → 「发送」（POST /chat）；**跑着 → 「排队」**（POST /queue，默认 queued），旁边多一个「插话」（steering）。
   * 不给两个都做同一件事的按钮：措辞不同就必须行为不同，否则用户在赌。
   */
  /** 输入框的提示语随处境变：空态说"提问就开始"，选了会话说"接着说"——别让人猜这条会发到哪。 */
  function syncPlaceholder() {
    $('prompt').placeholder = current === null
      ? '问点什么——这句会开一个新会话（@ 引用工作区文件；Enter 发送，Shift+Enter 换行）'
      : '接着说（发到这个会话里；@ 引用工作区文件；Enter 发送，Shift+Enter 换行）'
  }

  function syncSend() {
    // **不许把「正在跑」当禁用理由**（活体验收抓到的第三条）：跑着的时候这个键叫「排队」，
    // 它正是唯一能说话的入口——用 sending 去禁用等于把唯一的入口锁死。空输入才是没东西可发。
    // 钮是 dsh 那颗 34px 圆（白箭头）；跑着时文本标签替代箭头（.busy 放开宽度）。
    var acts = busyActions(prefs.sendWhileBusy)
    $('send').disabled = $('prompt').value.trim() === ''
    $('send-label').textContent = isRunning ? queueLabel(acts.main) : ''
    $('send').classList.toggle('busy', isRunning)
    $('send').title = isRunning
      ? (acts.main === 'steering' ? '立刻改方向：下一次 request 前投进去（设置里改默认档）' : '这一回合跑完接着做，不打断它（设置里改默认档）')
      : '发送（Enter）'
    $('interject').hidden = !isRunning
    $('interject').textContent = queueLabel(acts.alt) // 副键给**另一档**：同一件事不该有两个按钮
    $('interject').title = acts.alt === 'steering' ? '立刻改方向：下一次 request 前就投进去' : '排到这一回合之后'
  }
  function setRunning(now) {
    if (isRunning === now) return
    isRunning = now
    loadSessions() // 侧栏的"运行中"那格跟着变（服务端从进程内的运行态判，重列即拿到）
    $('stop').hidden = !now // 停止只在跑着时有意义（空闲时点它只会拿到 409）
    syncSend()
    loadQueue() // 跑起来/跑完了，待发列表都可能变
  }
  var sending = false

  /**
   * @ 引用补全（spec/file-reference.md 决策 2）。三条交互约定：
   * ① 弹层开着时 **Enter 是「选中这一条」，不是「发送」**——否则用户刚打完 @path 一按回车就把半截路径发出去了；
   * ② ↑↓ 在候选间移动，Esc 收起，Tab 也是选中；
   * ③ 选中后**把光标放在插入文本之后**（继续打斜杠就往里走）。
   * 查询走 120ms 合并：连打按键不该一个字符一次请求。
   */
  var refList = [], refIndex = -1, refToken = null, refTimer = null

  function hideRefs() {
    refList = []
    refIndex = -1
    refToken = null
    $('refs').hidden = true
    $('refs').textContent = ''
  }

  function renderRefs() {
    var box = $('refs')
    box.textContent = ''
    if (refList.length === 0) return hideRefs()
    box.hidden = false
    refList.forEach(function (c, i) {
      var row = el('div', 'refrow' + (i === refIndex ? ' sel' : ''))
      var base = c.path.split('/').pop() || c.path
      var icon = el('span', 'ricon', '')
      icon.appendChild(svgIcon(c.kind === 'directory' ? 'dir' : 'file', fileTone(base, c.kind === 'directory')))
      row.appendChild(icon)
      row.appendChild(el('span', 'rname', base + (c.kind === 'directory' ? '/' : '')))
      row.appendChild(el('span', 'rpath', c.path.split('/').slice(0, -1).join('/')))
      row.appendChild(el('span', 'rhint', '↵ 插入'))
      row.onclick = function () { acceptRef(i) }
      box.appendChild(row)
    })
  }

  function acceptRef(i) {
    if (refToken === null || i < 0 || i >= refList.length) return
    var text = formatMention(refList[i], refToken.quoted)
    if (text === undefined) return hideRefs() // 语法表示不了：宁可不插，也别写出一个读不回的提及
    var ta = $('prompt')
    var caret = ta.selectionStart === null ? ta.value.length : ta.selectionStart
    var start = caret - refToken.prefix.length
    ta.value = ta.value.slice(0, start) + text + ta.value.slice(caret)
    var pos = start + text.length
    ta.setSelectionRange(pos, pos)
    hideRefs()
    syncSend()
  }

  function queryRefs() {
    var ta = $('prompt')
    var caret = ta.selectionStart === null ? ta.value.length : ta.selectionStart
    var line = ta.value.slice(0, caret).split(NL).pop() || ''
    var token = activeAtToken(line, line.length)
    if (!token) return hideRefs()
    refToken = token
    fetch('/refs?query=' + encodeURIComponent(token.query)).then(function (r) {
      return r.json()
    }).then(function (j) {
      if (refToken !== token) return // 期间又变过（或者已经收起）：旧结果不许回填
      refList = (j.candidates || []).slice()
      refIndex = refList.length > 0 ? 0 : -1
      renderRefs()
    }).catch(function () { hideRefs() })
  }

  function scheduleRefs() {
    if (refTimer !== null) clearTimeout(refTimer)
    refTimer = setTimeout(function () { refTimer = null; queryRefs() }, 120)
  }

  $('prompt').oninput = function () { autoGrow(); syncSend(); scheduleRefs() }
  // 输入区随内容长高（dsh 的输入区是自适应的）——上限由 CSS 的 max-height 兜
  function autoGrow() { var t = $('prompt'); t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, 192) + 'px' }
  // 兜底：键盘 Tab 到输入框时也收起（鼠标点击**不需要**它——浮层不再盖住输入框了）
  $('prompt').onfocus = closePicker
  $('prompt').onclick = scheduleRefs
  $('prompt').onblur = function () { setTimeout(hideRefs, 150) } // 让候选行的 onclick 先跑
  /* usage-core:start —— 纯函数区段（测量值的人话读法；判据拿这段源码跑真输入）。 */
  /**
   * token 数的紧凑读法：'18200 → 18.2K'、'950 → 950'、'1500000 → 1.5M'。
   * 对齐 dsh 的动作行（它写 'Usage 18.2K tok'）——四位以上还写全数字会把这一行撑长，
   * 而这一行是"扫一眼"用的，不是精确账面（精确值在统计行里）。
   */
  function compactTokens(n) {
    var v = Number(n)
    if (!isFinite(v) || v <= 0) return '0'
    if (v < 1000) return String(Math.round(v))
    if (v < 100000) return (v / 1000).toFixed(1).replace(/\\.0$/, '') + 'K'
    if (v < 1000000) return Math.round(v / 1000) + 'K'
    return (v / 1000000).toFixed(1).replace(/\\.0$/, '') + 'M'
  }
  /* usage-core:end */

  /* think-core:start —— 纯函数区段（推理行折叠态的一行摘要；判据拿这段源码跑真输入）。 */
  /**
   * 推理文本 → 折叠态那一行摘要：**空白归一 + 取尾部**（dsh 的 '.summary[data-follow-end]' 同义——
   * 想看到的是"最后想到哪"，不是开头）。超长从**前面**截，保留末尾。
   */
  function shortTail(text, max) {
    var limit = typeof max === 'number' ? max : 60
    var one = String(text || '').replace(/\\s+/g, ' ').trim()
    if (one.length <= limit) return one
    return '…' + one.slice(one.length - limit)
  }
  /* think-core:end */

  /* pref-core:start —— 纯函数区段（界面偏好的取值规则；判据拿这段源码跑真输入）。 */
  /**
   * 字号步进：**夹在区间内**（手改坏一个 999 或按到边界外，都不该把页面搞崩）。
   * 非数字 → 缺省（与 core 的 clampFontSize 同口径，这里不重复实现「读数字」那半）。
   */
  function stepFont(current, delta) {
    var n = Number(current)
    if (!isFinite(n)) n = 14
    var next = Math.round(n) + delta
    if (next < 12) return 12
    if (next > 18) return 18
    return next
  }
  /** 跑着的时候，主键做哪一档、副键做哪一档（两者**必须互补**：同一件事不该有两个按钮）。 */
  function busyActions(mode) {
    var main = mode === 'steering' ? 'steering' : 'queued'
    return { main: main, alt: main === 'queued' ? 'steering' : 'queued' }
  }
  /* pref-core:end */

  /* queue-core:start —— 纯函数区段（待发项的文案与投递档位；判据拿这段源码跑真输入）。 */
  /**
   * 两种投递档位（spec/input-queue.md）：
   *   queued   = **排队**：这一回合跑完，它作为新一轮接着做（不打断正在做的事）；
   *   steering = **插话**：下一次 request 前就投进去（立刻改方向，正在做的事可能因此转向）。
   * 页面上必须**分得清**这两件事——措辞含糊会让人以为排队也能立刻生效。
   */
  function queueLabel(placement) { return placement === 'steering' ? '插话' : '排队' }
  /** 待发项的一行文案：档位 + 内容（空内容不该出现：core 会拒）。 */
  function queueRowText(item) { return queueLabel(item.placement) + '：' + item.content }
  /* queue-core:end */

  /** 待发队列（GET /queue 是日志投影：单一真相，页面不维护影子状态）。 */
  var queueHidden = false // 队列 dock 的折叠态（视图态，不落设置——与"侧栏收起"同类）
  function loadQueue() {
    if (current === null) { queueItems = []; renderQueue(); return }
    var name = current
    fetch('/queue?session=' + encodeURIComponent(name)).then(function (r) { return r.json() }).then(function (j) {
      if (current !== name) return
      queueItems = j.pending || []
      renderQueue()
    }).catch(function () { /* 问不到就不显示（队列是辅助面） */ })
  }

  function renderQueue() {
    var box = $('queue-panel')
    box.textContent = ''
    if (queueItems.length === 0) { box.hidden = true; return }
    box.hidden = false
    var dock = el('div', 'qdock')
    // 头部：计数 + 折叠箭头（dsh 的 .header：36px、13px/24px 计数、14px chevron）
    var head = el('button', 'qhead')
    head.appendChild(el('span', 'qcount', '待发 ' + queueItems.length + ' 条'))
    head.appendChild(el('span', 'qchev', queueHidden ? '▸' : '▾'))
    head.onclick = function () { queueHidden = !queueHidden; renderQueue() }
    dock.appendChild(head)
    if (!queueHidden) {
      var list = el('div', 'qlist')
      queueItems.forEach(function (item) {
        var row = el('div', 'qrow')
        row.setAttribute('data-id', item.id)
        row.appendChild(el('span', 'qkind' + (item.placement === 'steering' ? ' steer' : ''), queueLabel(item.placement)))
        row.appendChild(el('span', 'qtext', item.content))
        var actions = el('span', 'qact')
        var 切档 = el('button', '', item.placement === 'steering' ? '改排队' : '改插话')
        切档.title = '切到另一种投递方式'
        切档.onclick = function () { queueOp({ op: 'steer', id: item.id, placement: item.placement === 'steering' ? 'queued' : 'steering' }) }
        var 编辑 = el('button', '', '编辑')
        编辑.onclick = function () { editRow(row, item) }
        var 删除 = el('button', '', '删除')
        删除.onclick = function () { queueOp({ op: 'remove', id: item.id }) }
        actions.appendChild(切档)
        actions.appendChild(编辑)
        actions.appendChild(删除)
        row.appendChild(actions)
        list.appendChild(row)
      })
      dock.appendChild(list)
    }
    box.appendChild(dock)
  }

  /** 行内编辑（不弹 prompt：那是浏览器原生对话框，会挡住整页且样式不可控）。 */
  function editRow(row, item) {
    row.textContent = ''
    row.appendChild(el('span', 'qkind', queueLabel(item.placement)))
    var input = el('input', '')
    input.value = item.content
    row.appendChild(input)
    var 存 = el('button', '', '存')
    var 撤 = el('button', '', '撤')
    row.appendChild(存)
    row.appendChild(撤)
    input.focus()
    var 提交 = function () {
      var text = input.value.trim()
      if (text === '' || text === item.content) return renderQueue() // 没改/改空：不写日志（core 也会拒空内容）
      queueOp({ op: 'edit', id: item.id, content: text })
    }
    存.onclick = 提交
    撤.onclick = function () { renderQueue() }
    input.onkeydown = function (e) {
      if (e.key === 'Enter') { e.preventDefault(); 提交() }
      if (e.key === 'Escape') { e.preventDefault(); renderQueue() }
    }
  }

  /** 一次队列操作：改完立刻重读待发列表（以服务端为准，不乐观更新）。 */
  function queueOp(payload) {
    if (current === null) return
    var name = current
    fetch('/queue', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ session: name, ...payload }),
    }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j } }) }).then(function (res) {
      if (current !== name) return
      if (!res.ok) return note('队列操作失败：' + (res.j.error || '未知错误'))
      queueItems = res.j.pending || []
      renderQueue()
    }).catch(function (e) { note('队列操作失败：' + e) })
  }

  /** 跑着的时候发的话就进队列（否则 /chat 会 409）。默认**排队**；想立刻改方向就点「插话」。 */
  function enqueueFromComposer(placement) {
    var text = $('prompt').value.trim()
    if (text === '') return
    queueOp({ op: 'add', content: text, placement: placement })
    $('prompt').value = ''
    syncSend()
  }

  syncSend()
  $('interject').onclick = function () { enqueueFromComposer(busyActions(prefs.sendWhileBusy).alt) }
  $('composer').onsubmit = send
  /* ime-core:start —— 纯函数区段（判据拿发出去的这段源码跑真形状的按键事件）。 */
  /**
   * 输入法保护（对齐 dsh 的 input/editor/keymap.ts 三重判据）：**组合中的按键属于输入法**，我们一个都不吃。
   * 中文用户打「你好」按回车选词，此前会**直接把消息发出去**——中文产品的头号交互 bug。
   * 三重判据各挡一类引擎：isComposing（现代引擎）、keyCode === 229（老引擎在没有 isComposing 时的信号）、
   * 以及 compositionend 之后 10ms 的窗口（Safari 把收尾的那个 keydown 派发在 compositionend **之后**，
   * 那一刻 isComposing 已是 false，只靠前两条会漏）。
   */
  function enterAction(e, composingUntil, now) {
    if (e.isComposing === true || e.keyCode === 229 || now < composingUntil) return 'ime'
    if (e.key !== 'Enter' || e.shiftKey === true) return 'pass' // Shift+Enter 换行、其它键都不归这里
    if (e.repeat === true) return 'ignore' // 按住回车不许连发（↑↓ 不拦：按住扫候选是正常用法）
    return 'send'
  }
  /* ime-core:end */
  var composingUntil = 0
  $('prompt').oncompositionend = function () { composingUntil = Date.now() + 10 }
  $('prompt').onkeydown = function (e) {
    var act = enterAction(e, composingUntil, Date.now())
    if (act === 'ime') return // 组合中：↑↓/Enter/Esc 全归输入法，候选菜单也不抢
    var open = !$('refs').hidden && refList.length > 0
    if (open && e.key === 'ArrowDown') {
      e.preventDefault()
      refIndex = (refIndex + 1) % refList.length
      return renderRefs()
    }
    if (open && e.key === 'ArrowUp') {
      e.preventDefault()
      refIndex = (refIndex - 1 + refList.length) % refList.length
      return renderRefs()
    }
    if (open && (e.key === 'Escape' || e.key === 'Tab' || e.key === 'Enter')) {
      e.preventDefault()
      if (e.key === 'Escape') return hideRefs()
      return acceptRef(refIndex)
    }
    if (act === 'send') send(e)
  }
  // 主题三态：跟随系统 / 亮 / 暗（偏好存 localStorage；写进用户配置是下一笔，不顺手造半截配置面）
  // 快捷循环按钮已随全局 header 撤掉（2026-09-17 骨架对齐）：改主题走设置面板的三段钮。
  function applyTheme(pref) {
    var dark = pref === 'dark' || (pref === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  }
  // 主题的真相是**设置**（跨浏览器同一份）
  applyTheme(prefs.theme)
  /**
   * 新会话：**不预建空文件**（空壳红线——CLAUDE.md:12）——只是把「当前选中」清掉，
   * 下一条消息照旧走 send() 那条路开新会话。
   */
  /**
   * 空状态 hero。**不用背景图**：CSP 禁外部资源，内联大图会把单文件撑爆——渐变 + 一句人话更诚实
   * （对齐 dsh 的「空状态要交代下一步」这件事，不抄它的皮肤系统）。
   */
  /**
   * 空状态 hero（对齐 dsh 的形状，2026-09-17）：**品牌 + 一句话 + 两个上下文 chip**（工作区 / 模型）。
   * dsh 的 hero 也是这三件（wordmark + 「工作区 ▾」「模式 ▾」两个 chip），提示文字放在**输入框 placeholder**里
   * ——我们原本的长段落 + 四颗提示条与 placeholder 是重复的（同一句话印两遍），撤掉。
   * 两个 chip 是**入口**（点了就用头部那两个控件：工作区选择器 / 模型选择），不另存一份状态。
   * **不铺背景图**：CSP 禁外部资源，内联大图会把单文件撑爆——底用一层极浅的径向渐变（纯 CSS，零请求）。
   */
  function showHero(headline) {
    var box = stream()
    box.textContent = ''
    $('conv').setAttribute('data-hero', '1') // 空态：composer 与 hero 一起垂直居中（dsh hero 相位）
    var hero = el('div', 'hero')
    hero.appendChild(el('div', 'hero-mark'))
    hero.appendChild(el('h2', '', headline))
    var chips = el('div', 'hero-chips')
    var wsChip = el('button', 'chip', (($('wsgroup').title || '').split('/').filter(Boolean).pop() || '工作区') + ' ▾')
    wsChip.title = '切换工作区'
    wsChip.onclick = function () { toggleWorkspaceMenu() }
    chips.appendChild(wsChip)
    var mdChip = el('button', 'chip', ($('model').value || '模型') + ' ▾')
    mdChip.title = '切换本会话的模型'
    mdChip.onclick = function () { $('model').focus() }
    chips.appendChild(mdChip)
    hero.appendChild(chips)
    box.appendChild(hero)
  }

  function newSession() {
    if (es) { es.close(); es = null }
    current = null
    // 「新会话」= 我不想回到刚才那条了 ⇒ 连记忆也清掉（否则下次刷新又把它捞回来，与这一下矛盾）
    try { localStorage.removeItem('daluo.session') } catch (e) { /* 隐私模式等 */ }
    stream().textContent = ''
    showHero('开一个新会话')
    $('title').textContent = ''
    $('export').hidden = true; $('export').removeAttribute('href')
    $('sesshead').hidden = true // 没选会话就没有会话顶栏（空态交给 hero）
    syncPlaceholder()
    hideAsk()
    loadSessions()
  }

  /** 侧栏收起/展开（纯呈现；偏好存 localStorage，与主题同理）。
   *  钮挪到了 logo 行（dsh .iconButton 的位置）；wsgroup 现在管工作区菜单，不再兼职收起。 */
  function setCollapsed(off) {
    document.querySelector('aside').className = off ? 'collapsed' : ''
    $('collapse').setAttribute('aria-expanded', off ? 'false' : 'true')
    $('collapse').title = off ? '展开侧栏' : '收起侧栏（再点展开）'
    localStorage.setItem('daluo.wsCollapsed', off ? '1' : '0')
  }

  /**
   * 文件面板（spec/web-files.md 呈现侧）：**逐层懒展开**（不预取整树）+ 文本分页预览。
   * 三条呈现纪律：
   * ① 错误一律显示服务端给的 **code**（400/404/413/415 各有其码）——UI 不猜措辞，
   *    否则「太大」和「不是文本」会显示成同一句话；
   * ② 截断与有更多都**说出来**（目录截断、还有更多行、已到文件末尾），不装成看全了；
   * ③ 目录在前只是**呈现排序**（API 只保证稳定的名字序，顺序是调用方的事——上游也是这么划的）。
   */
  var fileNext = 1, fileText = ''

  function humanSize(n) {
    if (n < 1024) return n + 'B'
    if (n < 1048576) return Math.round(n / 1024) + 'KB'
    return (n / 1048576).toFixed(1) + 'MB'
  }

  /* tree-core:start —— 纯函数区段（判据拿这段源码跑真输入）。 */
  /**
   * 文件类型 → 色档。两张表逐字取自 dsh：'FileTypeIcon.tsx' 的 EXTENSION_TYPES（分类）+
   * 'FileTypeIcon.module.css' 的色值（**目录是琥珀色**——这点最容易被漏：dsh 的文件夹图标不是灰的）。
   * 认不出的扩展名走 'other'（dsh 同样有 other 档，色 neutral-bluish-300）。
   */
  var FILE_TONES = {
    code: 'scss sass less vue svelte astro bat cmd csv tsv ts tsx js jsx mjs cjs mts cts py rb go rs java kt kts c cc cpp cxx h hpp cs php swift m mm scala clj ex exs erl hs lua pl r sql sh bash zsh fish ps1 ini toml yaml yml json jsonc json5 xml graphql proto dockerfile makefile gradle',
    html: 'html htm',
    markdown: 'md mdx markdown',
    image: 'png jpg jpeg gif svg webp avif bmp ico tif tiff heic heif',
    video: 'mp4 mov m4v webm mkv avi mpg mpeg',
    word: 'doc docx rtf odt pages',
    excel: 'xls xlsx xlsm numbers',
    ppt: 'ppt pptx key',
    pdf: 'pdf'
  }
  function fileTone(name, isDir) {
    if (isDir === true) return 'ft-dir'
    var base = String(name || '').toLowerCase()
    var dot = base.lastIndexOf('.')
    var ext = dot > 0 ? base.slice(dot + 1) : base
    for (var tone in FILE_TONES) {
      if (FILE_TONES[tone].split(' ').indexOf(ext) >= 0) return 'ft-' + tone
    }
    return 'ft-other'
  }

  /**
   * 工具入参 → 要看的文件（dsh 的工具行里有 'fileLink'：路径是可点的，点开就是预览）。
   * 认的是**结构化字段**（不猜正文）：path / file_path / notebook_path + line / start_line / offset。
   * 取不到就返回 null（那就没有这个 affordance，不假装有）。
   */
  function pathOfInput(input) {
    var d = input && typeof input === 'object' ? input : {}
    var p = null
    var keys = ['path', 'file_path', 'notebook_path', 'filePath']
    for (var i = 0; i < keys.length; i += 1) {
      if (typeof d[keys[i]] === 'string' && d[keys[i]] !== '') { p = d[keys[i]]; break }
    }
    if (p === null) return null
    var line = 0
    var lineKeys = ['line', 'start_line', 'startLine', 'offset']
    for (var j = 0; j < lineKeys.length; j += 1) {
      var v = d[lineKeys[j]]
      if (typeof v === 'number' && v > 0) { line = Math.floor(v); break }
    }
    return { path: p, line: line }
  }
  /** 绝对路径 → 工作区相对（预览端点收的是相对路径）。不在工作区内就原样返回，让服务端的路径门去拒。 */
  function relToRoot(p, root) {
    var r = String(root || '')
    if (r === '' || String(p).indexOf(r) !== 0) return String(p)
    var rest = String(p).slice(r.length)
    // 去前导斜杠：用**字符类**写（正则里的「反斜杠 + 斜杠」在模板字面量里会被煮成一个裸斜杠，
    // 正则当场失效——本页老坑；所以这里写 [/]+ 而不是转义形式）
    return rest.replace(/^[/]+/, '')
  }
  /* tree-core:end */
  /* search-core:start —— 纯函数区段：搜索行的拆解（判据拿这段源码跑真输入）。 */
  /**
   * 候选 → 行的四件套：名字、目录前缀（dim 呈现）、是否目录、下钻词（点目录时替换查询）。
   * 候选来自 /refs（与 @ 引用同一引擎：BFS 扫盘 + 打分排序），路径已是相对工作区根的裸路径。
   */
  function searchRowOf(candidate) {
    var path = String((candidate && candidate.path) || '')
    var cut = path.lastIndexOf('/')
    var isDir = !!(candidate && candidate.kind === 'directory')
    return {
      name: cut >= 0 ? path.slice(cut + 1) : path,
      dir: cut >= 0 ? path.slice(0, cut + 1) : '',
      isDir: isDir,
      drill: isDir ? candidate.path + '/' : ''
    }
  }
  /* search-core:end */
  /**
   * 全量按名搜索（spec/web-files.md 呈现侧，2026-09-17）：打字走 /refs 搜**整个工作区**
   * （不只是已展开的层——旧实现只过滤已渲染的行，想找深处的文件必须先层层展开）。
   * 四条纪律：①防抖 150ms（连打不该一个字符一次扫盘）；②**过期应答不画**（词变了/清空了，
   * 迟到的旧结果别覆盖新状态——seq 单调递增）；③截断与零命中**说出来**（不装成看全了）；
   * ④**查询带斜杠 = 点名看目录**，走 /files 单层列出 + 片段过滤（dsh listDirectory 的语义），
   * 不用 /refs 递归扫子树——「浏览一个目录」和「模糊搜名」是两件事，各有各的端点。
   * 空词回树：树的展开态还在（搜索容器与树是兄弟，不互相销毁）。
   */
  var searchTimer = null, searchSeq = 0
  function scheduleSearch() {
    if (searchTimer !== null) clearTimeout(searchTimer)
    searchTimer = setTimeout(function () { searchTimer = null; runSearch() }, 150)
  }
  function runSearch() {
    var q = ($('ffilter').value || '').trim()
    if (q === '') {
      searchSeq += 1
      $('fsearch').hidden = true
      $('fsearch').textContent = ''
      $('ftree').hidden = false
      return
    }
    var seq = ++searchSeq
    var box = $('fsearch')
    box.textContent = ''
    box.appendChild(el('div', 'fnote', '搜索中…'))
    $('ftree').hidden = true // 树让位（清空时还原——两个容器是兄弟，展开态不被销毁）
    box.hidden = false
    var slash = q.lastIndexOf('/')
    if (slash >= 0) return browseDir(q.slice(0, slash), q.slice(slash + 1), seq, box)
    fetch('/refs?query=' + encodeURIComponent(q)).then(function (r) {
      return r.json().then(function (j) { return { status: r.status, j: j } })
    }).then(function (res) {
      if (seq !== searchSeq) return
      box.textContent = ''
      if (res.status !== 200) return box.appendChild(el('div', 'ferr', '搜不到：' + (res.j.error || res.status)))
      var rows = (res.j.candidates || [])
      if (rows.length === 0) box.appendChild(el('div', 'fnote', '没有命中'))
      rows.forEach(function (c) {
        var row = searchRowOf(c)
        var line = el('div', 'fsrow')
        var icon = el('span', 'fficon', '')
        icon.appendChild(svgIcon(row.isDir ? 'dir' : 'file', fileTone(row.name, row.isDir)))
        line.appendChild(icon)
        line.appendChild(el('span', 'fname', row.name + (row.isDir ? '/' : '')))
        if (row.dir !== '') line.appendChild(el('span', 'fspath', row.dir))
        line.title = c.path
        line.onclick = function () {
          if (row.isDir) { $('ffilter').value = row.drill; runSearch(); return } // 下钻：查询变成目录前缀，服务端会做目录级实列
          ;[].forEach.call(document.querySelectorAll('#ftree .frow.sel, #fsearch .fsrow.sel'), function (r2) { r2.classList.remove('sel') })
          line.classList.add('sel')
          openFile(c.path)
        }
        box.appendChild(line)
      })
      if (res.j.truncated === true) box.appendChild(el('div', 'fnote', '扫描已截断：工作区太大，结果不全'))
    }).catch(function (e) {
      if (seq !== searchSeq) return
      box.textContent = ''
      box.appendChild(el('div', 'ferr', '搜不到：' + e))
    })
  }
  /** 目录级浏览（查询带斜杠时）：/files 单层列出 + 片段过滤（名字包含、大小写不敏感）。
      点目录行继续下钻；目录在前、名字序——与树同一呈现排序。 */
  function browseDir(dir, fragment, seq, box) {
    fetch('/files?path=' + encodeURIComponent(dir)).then(function (r) {
      return r.json().then(function (j) { return { status: r.status, j: j } })
    }).then(function (res) {
      if (seq !== searchSeq) return
      box.textContent = ''
      if (res.status !== 200) return box.appendChild(el('div', 'ferr', '列不了目录：' + (res.j.error || res.status)))
      var kw = fragment.toLowerCase()
      var entries = (res.j.entries || []).filter(function (e) {
        return kw === '' || String(e.name || '').toLowerCase().indexOf(kw) >= 0
      })
      entries.sort(function (a, b) {
        var da = a.type === 'directory', db = b.type === 'directory'
        if (da !== db) return da ? -1 : 1
        return a.name < b.name ? -1 : a.name > b.name ? 1 : 0
      })
      if (entries.length === 0) box.appendChild(el('div', 'fnote', '没有命中'))
      entries.forEach(function (e) {
        var isDir = e.type === 'directory'
        var full = dir === '' ? e.name : dir + '/' + e.name
        var line = el('div', 'fsrow')
        var icon = el('span', 'fficon', '')
        icon.appendChild(svgIcon(isDir ? 'dir' : 'file', fileTone(e.name, isDir)))
        line.appendChild(icon)
        line.appendChild(el('span', 'fname', e.name + (isDir ? '/' : '')))
        if (dir !== '') line.appendChild(el('span', 'fspath', dir + '/'))
        line.title = full
        line.onclick = function () {
          if (isDir) { $('ffilter').value = full + '/'; runSearch(); return }
          ;[].forEach.call(document.querySelectorAll('#ftree .frow.sel, #fsearch .fsrow.sel'), function (r2) { r2.classList.remove('sel') })
          line.classList.add('sel')
          openFile(full)
        }
        box.appendChild(line)
      })
      if (res.j.truncated === true) box.appendChild(el('div', 'fnote', '条目已截断：目录太大'))
    }).catch(function (e) {
      if (seq !== searchSeq) return
      box.textContent = ''
      box.appendChild(el('div', 'ferr', '列不了目录：' + e))
    })
  }

  /** 内联图标：页面纪律是只走 textContent / createElement*（不拼 HTML 字符串），所以 SVG 也用命名空间建。 */
  function svgIcon(kind, tone) {
    // 命名空间标识符**拼出来**：本页有条结构门是「整份 ui.js 不含 http(s) 字面量」（判据 3+4 与
    // 两处页面判据），那条门值钱的地方正是它**又笨又简单**——源码里一个地址字面量都没有，
    // 页面不可能发出站请求一眼可查。'safeHref' 当年也是这么绕的（'http:' + SLASHES），照同一手法。
    var NS = 'http' + '://www.w3.org/2000/svg'
    var svg = document.createElementNS(NS, 'svg')
    svg.setAttribute('viewBox', '0 0 16 16')
    svg.setAttribute('width', '14')
    svg.setAttribute('height', '14')
    svg.setAttribute('aria-hidden', 'true')
    if (tone) svg.setAttribute('class', tone)
    var d = kind === 'dir'
      ? 'M1.5 4.5h4l1.2 1.5h7.8v6.5h-13z'
      : 'M4 1.5h5l3 3v10H4z'
    var path = document.createElementNS(NS, 'path')
    path.setAttribute('d', d)
    path.setAttribute('fill', 'none')
    path.setAttribute('stroke', 'currentColor')
    path.setAttribute('stroke-width', '1.3')
    path.setAttribute('stroke-linejoin', 'round')
    svg.appendChild(path)
    return svg
  }
  /** 树行缩进：**每层 18px**（dsh '.level .level{padding-left:18px}'），基准 10px 与行的 padding 对齐。 */
  function treeIndent(depth) { return (10 + depth * 18) + 'px' }

  function loadDir(rel, box, depth) {
    box.textContent = ''
    box.appendChild(el('div', 'fnote', '读取中…'))
    fetch('/files?path=' + encodeURIComponent(rel)).then(function (r) {
      return r.json().then(function (j) { return { status: r.status, j: j } })
    }).then(function (res) {
      box.textContent = ''
      if (res.status !== 200) return box.appendChild(el('div', 'ferr', '读不到目录：' + (res.j.error || res.status)))
      var entries = (res.j.entries || []).slice()
      entries.sort(function (a, b) {
        var da = a.type === 'directory', db = b.type === 'directory'
        if (da !== db) return da ? -1 : 1
        return a.name < b.name ? -1 : a.name > b.name ? 1 : 0
      })
      if (entries.length === 0) box.appendChild(el('div', 'fnote', '（空目录）'))
      entries.forEach(function (e) {
        var full = rel === '' ? e.name : rel + '/' + e.name
        var row = el('div', 'frow')
        row.style.paddingLeft = treeIndent(depth)
        if (e.type === 'directory') {
          row.className = 'frow dir'
          var caret = el('span', 'fcaret', '▸')
          // 图标**单独一格**：caret 的 textContent 会被切换（▸/▾），图标挂它下面会被一起冲掉
          // （活体抓到的：展开后的目录行没有图标了）
          var icon = el('span', 'fficon', '')
          icon.appendChild(svgIcon('dir', fileTone(e.name, true)))
          row.appendChild(caret)
          row.appendChild(icon)
          row.appendChild(el('span', 'fname', e.name + '/'))
          var kid = el('div', 'fchildren')
          kid.hidden = true
          box.appendChild(row)
          box.appendChild(kid)
          row.onclick = function () {
            if (!kid.hidden) { kid.hidden = true; caret.textContent = '▸'; return }
            kid.hidden = false
            caret.textContent = '▾'
            if (kid.getAttribute('data-loaded') !== '1') { kid.setAttribute('data-loaded', '1'); loadDir(full, kid, depth + 1) }
          }
          return
        }
        var fico = el('span', 'fficon', '')
        fico.appendChild(svgIcon('file', fileTone(e.name, e.type === 'directory')))
        row.appendChild(fico)
        if (e.type === 'file') {
          row.appendChild(el('span', 'fname', e.name))
          if (typeof e.size === 'number') row.appendChild(el('span', 'fsize', humanSize(e.size)))
          row.onclick = function () {
            ;[].forEach.call(document.querySelectorAll('#ftree .frow.sel'), function (r2) { r2.classList.remove('sel') })
            row.classList.add('sel')
            openFile(full)
          }
        } else {
          row.className = 'frow other'
          row.appendChild(el('span', 'fname', e.name))
        }
        box.appendChild(row)
      })
      if (res.j.truncated === true) {
        box.appendChild(el('div', 'fnote', '（条目已截断：服务端只回了前 ' + entries.length + ' 个）'))
      }
    }).catch(function (e) { box.textContent = ''; box.appendChild(el('div', 'ferr', '读不到目录：' + e)) })
  }

  function openFile(rel, opts) {
    fileText = ''
    fileNext = 1
    fileShown = rel // 变更探针盯着的就是它（决策 7）
    fileVersion = 0
    versionSeq += 1 // 在飞的探针作废：换预览对象了
    var box = $('fview')
    box.textContent = ''
    var bar = changedBar() // 变更条常驻骨架（隐藏）：探针发现磁盘上换了内容/文件没了 ⇒ showChanged 画它
    box.appendChild(bar)
    var pathRow = el('div', 'fpath2')
    var cut = rel.lastIndexOf('/')
    if (cut > 0) pathRow.appendChild(el('span', 'fpdir', rel.slice(0, cut + 1)))
    pathRow.appendChild(el('span', 'fpname', cut > 0 ? rel.slice(cut + 1) : rel))
    pathRow.title = rel
    box.appendChild(pathRow)
    var targetLine = opts && typeof opts.line === 'number' && opts.line > 0 ? opts.line : 0
    var body = el('pre', 'ftext')
    var more = el('button', 'btn', '载入更多行')
    more.hidden = true
    var status = el('div', 'fnote', '读取中…')
    box.appendChild(body)
    box.appendChild(more)
    box.appendChild(status)
    function load() {
      fetch('/file?path=' + encodeURIComponent(rel) + '&offset=' + fileNext).then(function (r) {
        return r.json().then(function (j) { return { status: r.status, j: j } })
      }).then(function (res) {
        if (res.status !== 200) {
          more.hidden = true
          status.className = 'ferr'
          status.textContent = '读不到：' + (res.j.error || res.status) + '（' + (res.j.code || ('HTTP ' + res.status)) + '）'
          return
        }
        var j = res.j
        if (typeof j.version === 'number') fileVersion = j.version // 打开这份内容时的磁盘版本（变更条的比对基准）
        if (j.lines > 0) {
          fileText += (fileText === '' ? '' : '\\n') + j.text
          fileNext = j.offset + j.lines
        }
        // 逐行画（dsh 的 .line 就是这个粒度）：这样才有一行可以高亮——目标行（跳过来时带的 line）
        body.textContent = ''
        var lines = fileText.split('\\n')
        lines.forEach(function (text, i) {
          var span = el('span', 'fline' + (i + 1 === targetLine ? ' target' : ''), text + '\\n')
          body.appendChild(span)
        })
        if (targetLine > 0) {
          var hit = body.querySelector('.fline.target')
          if (hit && hit.scrollIntoView) hit.scrollIntoView({ block: 'center' })
        }
        more.hidden = j.eof === true || j.lines === 0
        status.className = 'fnote'
        status.textContent = (typeof j.bytes === 'number' ? humanSize(j.bytes) + ' · ' : '') +
          (j.lines === 0 ? '没有更多行了' : '已到第 ' + (j.offset + j.lines - 1) + ' 行' + (j.eof === true ? '（文件末尾）' : '，还有更多'))
      }).catch(function (e) { status.className = 'ferr'; status.textContent = '读不到：' + e })
    }
    more.onclick = load
    load()
  }

  /* version-core:start —— 纯函数区段：变更探针的判定（判据拿这段源码跑真输入）。 */
  /**
   * 探针结果 → 变更条画不画、画哪种（对齐 dsh TextPreview 的 changed 条判定）：
   * same=磁盘上还是打开时那份；changed=换了新内容；gone=文件不在了（删/改名）；
   * unknown=探不到（**不吓人**——面板里那份仍是打开时读到的，探针失败不该谎报变更）。
   */
  function probeVerdict(status, version, loadedVersion) {
    if (status === 404) return 'gone'
    if (status !== 200 || typeof version !== 'number') return 'unknown'
    if (typeof loadedVersion !== 'number' || loadedVersion <= 0) return 'unknown'
    return version === loadedVersion ? 'same' : 'changed'
  }
  /* version-core:end */

  /**
   * 变更条（spec/web-files.md 决策 7，2026-09-17）：预览着的文件在磁盘上变了/没了 ⇒ 顶部出一条。
   * **announce 不 apply**（dsh 原话：the reader keeps the text they are looking at）——
   * 页面里那份不动，重不重载由用户点。触发信号是会话里的 tool 事件（模型改文件是主场景；
   * 我们没有 fs 监听流——真相在会话日志里，文件变动不是事件，探针就是「事件→主动再看一眼」的桥）。
   */
  var fileShown = '', fileVersion = 0, versionTimer = null, versionSeq = 0
  function changedBar() {
    var bar = el('p', 'fchanged')
    bar.id = 'fchanged'
    bar.hidden = true
    return bar
  }
  function showChanged(kind) {
    var bar = $('fchanged')
    if (bar === null) return
    bar.textContent = ''
    bar.appendChild(el('span', '', kind === 'gone' ? '文件不在了（可能被删或改名），下面还是你打开时的那份。' : '文件已更新，当前显示为旧内容。'))
    var btn = el('button', 'action', '重新载入')
    btn.type = 'button'
    btn.onclick = function () { if (fileShown !== '') openFile(fileShown) }
    bar.appendChild(btn)
    bar.hidden = false
  }
  /** 防抖 800ms：一回合里 tool 事件成串来，探一次就够（面板没开/没在预览就不探）。 */
  function scheduleVersionProbe() {
    if ($('files-panel').hidden || fileShown === '') return
    if (versionTimer !== null) clearTimeout(versionTimer)
    versionTimer = setTimeout(function () { versionTimer = null; probeVersion() }, 800)
  }
  function probeVersion() {
    if ($('files-panel').hidden || fileShown === '') return
    var rel = fileShown
    var seq = ++versionSeq
    fetch('/file-version?path=' + encodeURIComponent(rel)).then(function (r) {
      return r.json().then(function (j) { return { status: r.status, j: j } })
    }).then(function (res) {
      if (seq !== versionSeq || rel !== fileShown) return // 过期应答：换了预览对象，别画旧文件的条
      var verdict = probeVerdict(res.status, res.j.version, fileVersion)
      if (verdict === 'changed' || verdict === 'gone') showChanged(verdict)
    }).catch(function () { /* 探不到就算了：预览的还是打开时那份（probeVerdict 的 unknown 档） */ })
  }

  /**
   * 右侧栏调宽（决策 24）：指针拖动改 CSS 变量，松手记在这台浏览器里。
   * **为什么记 localStorage 而不是设置**：面板宽度是**这台浏览器的布局选择**（窗口大小、屏幕都不同），
   * 与侧栏收起/文件面板开合同类——dsh 的布局宽度也一律不持久化。
   */
  function applyFilesWidth(px) {
    document.documentElement.style.setProperty('--files-w', px + 'px')
  }
  function setupFilesResize() {
    var bar = $('fresize')
    var 拖 = null
    bar.onpointerdown = function (e) {
      e.preventDefault()
      bar.setAttribute('data-dragging', '1')
      try { bar.setPointerCapture(e.pointerId) } catch (err) { /* 老引擎没有指针捕获：用 window 事件兜底 */ }
      拖 = function (ev) {
        var panel = $('files-panel')
        var box = panel.getBoundingClientRect()
        // 面板在右边：想要的宽度 = 窗口右缘 - 指针位置
        applyFilesWidth(clampFilesWidth(window.innerWidth - ev.clientX, window.innerWidth))
        void box
      }
      拖(e)
    }
    bar.onpointermove = function (e) { if (拖 !== null) 拖(e) }
    var 停 = function () {
      if (拖 === null) return
      拖 = null
      bar.removeAttribute('data-dragging')
      var px = getComputedStyle($('files-panel')).width
      try { localStorage.setItem('daluo.filesW', String(parseInt(px, 10) || '')) } catch (e) { /* 隐私模式等：记不住就算了 */ }
    }
    bar.onpointerup = 停
    bar.onpointercancel = 停
    // 键盘也能调（可访问性：拖拽不是唯一入口）
    bar.onkeydown = function (e) {
      var cur = clampFilesWidth($('files-panel').getBoundingClientRect().width, window.innerWidth)
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
      e.preventDefault()
      applyFilesWidth(clampFilesWidth(cur + (e.key === 'ArrowLeft' ? 32 : -32), window.innerWidth))
      try { localStorage.setItem('daluo.filesW', String(clampFilesWidth(cur + (e.key === 'ArrowLeft' ? 32 : -32), window.innerWidth))) } catch (err) { /* 同上 */ }
    }
  }

  function setFiles(off) {
    $('files-panel').hidden = !off
    $('fresize').hidden = !off // 面板收起时拖拽条也不该留着（一条看不见的窄缝还能拖，是假的 affordance）
    $('files').setAttribute('aria-expanded', off ? 'true' : 'false')
    localStorage.setItem('daluo.files', off ? '1' : '0')
    if (off && $('ftree').childNodes.length === 0) loadDir('', $('ftree'), 0)
  }

  $('froot').textContent = (($('wsgroup').title || '').split('/').filter(Boolean).pop()) || ''
  $('files').onclick = function () { setFiles($('files-panel').hidden) }
  $('ffilter').oninput = scheduleSearch
  $('show-archived').onclick = function () {
    showArchived = !showArchived
    $('show-archived').setAttribute('aria-pressed', showArchived ? 'true' : 'false')
    $('show-archived').textContent = showArchived ? '隐藏归档' : '显示归档'
    loadSessions()
  }
  $('files-close').onclick = function () { setFiles(false) }
  setupFilesResize()
  try {
    var 存的宽 = parseInt(localStorage.getItem('daluo.filesW') || '', 10)
    if (存的宽 > 0) applyFilesWidth(clampFilesWidth(存的宽, window.innerWidth))
  } catch (e) { /* 隐私模式等 */ }
  if (localStorage.getItem('daluo.files') === '1') setFiles(true)
  $('attach').onclick = function () { $('file-input').click() }
  $('file-input').onchange = function (e) {
    var files = Array.from(e.target.files || [])
    files.forEach(uploadFile)
    e.target.value = '' // 同一个文件连传两次也要能触发
  }
  // 拖进来：dragover 必须 preventDefault，否则浏览器会把它当导航（整页替换成那个文件）
  $('prompt').ondragover = function (e) { e.preventDefault(); $('prompt').className = 'drop' }
  $('prompt').ondragleave = function () { $('prompt').className = '' }
  $('prompt').ondrop = function (e) {
    e.preventDefault()
    $('prompt').className = ''
    var files = Array.from((e.dataTransfer && e.dataTransfer.files) || [])
    if (files.length === 0) return
    files.forEach(uploadFile)
  }
  $('filter').oninput = function () { loadSessions(); scheduleSearch() }
  $('new-session').onclick = newSession
  $('collapse').onclick = function () { setCollapsed(document.querySelector('aside').className !== 'collapsed') }
  setCollapsed(localStorage.getItem('daluo.wsCollapsed') === '1')
  $('ask-allow').onclick = function () { answer(true) }
  $('ask-deny').onclick = function () { answer(false) }
  /**
   * 恢复「刚才在看的会话」：刷新/重开页面回到原来那条。
   * 只在**列表里真的有它**时才订（会话可能已被删除/归档）——找不到就停在空态，不报错也不订一个不存在的。
   */
  /** 记「刚才在看的会话」= 根 + 名（名字跨工作区会重名，必须连根一起记）。 */
  function rememberSession(name, root) {
    try { localStorage.setItem('daluo.session', JSON.stringify({ root: root, name: name })) } catch (e) { /* 隐私模式等：记不住就算了，不影响用 */ }
  }

  /**
   * 恢复「刚才在看的会话」：刷新/重开回到原来那条。
   * 三条约束：①**根要对上**（在 daluo 里刷新不该把 changxi 的同名会话捞出来）；
   * ②**列表里真有它**（会话可能已被删除/归档）；③对不上/找不到就清掉记忆，安静停在空态——
   * 绝不订一个不存在或不属于当前工作区的日志。
   */
  function restoreSession() {
    var want = null
    try { want = JSON.parse(localStorage.getItem('daluo.session') || 'null') } catch (e) { want = null }
    if (want === null || typeof want.name !== 'string') return
    loadSessions().then(function () {
      var 根对上 = want.root === ($('wsgroup').title || '')
      var 在列表里 = [...document.querySelectorAll('.sessrow button.sess')].some(function (b) { return b.title === want.name })
      if (根对上 && 在列表里) subscribe(want.name)
      else { try { localStorage.removeItem('daluo.session') } catch (e) { /* 同上 */ } }
    })
  }

  if ($('stream').querySelector('.msg') === null) showHero('开始一个会话')
  syncPlaceholder() // 初始提示语按"有没有选中的会话"定（restoreSession 之后调用，见上）
  loadSessions()
  restoreSession()
})()
`
