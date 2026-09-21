/**
 * 页面样式（spec/web-ui.md）。**从 `ui.ts` 切出来的三段之一**（2026-09-21）。
 *
 * 为什么单独一个文件：此前 CSS / HTML / 页面 JS 全装在 `ui.ts` 一个 9177 行的模板字面量里，
 * 改任何一处都要在九千行里翻找，评审也看不出改的是哪一层。切分**不改内容**（判据是
 * `uiHtml()` 与 `UI_JS` 的输出逐字节相同），只按层分家。
 *
 * **它仍是模板字面量**：本文件里 12 处 CSS 注释引用了标识符，写作 \`xxx\`（转义的反引号）。
 * 少转义一个 = 模板当场提前闭合、余下 CSS 变普通 TS 代码（轻则 tsc 在几百行外报语法错），
 * 故 `scripts/check-embedded-templates.ts` 把本文件登记为受检目标。
 */
export const UI_CSS = `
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
/* ─── 界面缩放（spec/web-ui.md 决策 62，2026-09-18）──────────────────────────────
   问题：本页每个 px 都是对着 dsh 的 **1280×800** 视口逐条比过的（那些数字不能重写），
   于是在 2560×1440 上整页只有一半视觉尺寸——侧栏 280px 只占窗口 10.9%（用户实测「整体多小」）。

   做法：**root 缩放**。\`zoom\` 把整页（字号、内边距、0.5px 线）一起放大，一个设计数字都不动——
   这是选它而不选「把 px 全改成 rem」的理由：rem 化会推翻 8000 行里逐字验过的 dsh 值。

   两个**必须**记住的实测事实（2026-09-18，活体在 2560×1271 视口上量的）：
   ① 裸 \`100vw/100vh\` 会被 zoom 再乘一次 ⇒ \`zoom:1.5\` 时 \`100vw\` = **3840**（窗口才 2560）、
      \`documentElement.scrollWidth\` 也跟着 3840 ⇒ 整页横向溢出。所以要视口尺寸的地方**一律**
      走下面的 \`--ui-vw/--ui-vh\`（= 100vw ÷ 缩放，实测 = 2560 ✓）。
   ② 根元素的布局视口变成 \`innerWidth/缩放\`（\`body\` 实测 clientWidth 1699 = 2548/1.5）——
      这也正是「100vw 撑破」的同一件事的另一面。 */
:root{
  /* 当前缩放（页面 JS 的 applyUiScale 是**唯一**写它的地方：'auto' 档按窗口算）。 */
  --ui-scale:1;
  /* 缩放后的视口单位（布局空间的整屏宽/高）——视口尺寸一律走这两个。 */
  --ui-vw:calc(100vw / var(--ui-scale));
  --ui-vh:calc(100vh / var(--ui-scale));
  zoom:var(--ui-scale);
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
/* 品牌标记（大罗）：页内一处色 = --daluo-alias-brand-primary（亮 #0f1115 / 暗 #f9fafb），
   与 favicon 的两个色值同源；形状走 currentColor，不另配一套色。 */
.brandMark{flex:none;display:block;color:var(--daluo-alias-brand-primary)}
.hero .brandMark{width:3rem;height:3rem}
.hero h2{margin:0;font-size:1.05rem;color:var(--daluo-alias-label-primary);font-weight:600}
.hero .hero-chips{display:flex;gap:8px;align-items:center;justify-content:center;flex-wrap:wrap}
/* ── 空态居中（对 dsh ConversationRoot 的 '[data-phase='hero'] .scrollBody{justify-content:center}'，
   2026-09-17）：没选会话时 composer 与 hero 一起**垂直居中**（不是 hero 在左上、卡片钉在底部）。
   'padding-bottom:32px' 让整组浮在中心上方一点（dsh 的 .composerHero 同款）。 */
section[data-hero="1"]{justify-content:center;gap:8px;padding-bottom:32px}
section[data-hero="1"] .streamwrap{flex:0 0 auto}
section[data-hero="1"] #stream{overflow:visible;padding:0}
section[data-hero="1"] .hero{flex:none;padding:0 1rem}
/* 芯片（工作区名 / 模型名 + ▾）= dsh InputBar 的芯片状闭合控件（2026-09-20 决策 68 逐值）：
   '.select' 给形状与排印——**无边框**、圆角 8px、高 28px、13/20 **500** secondary；
   '.add' 给悬停档（interactive-bg-hover-**solid**，不是半透明那支）。
   底色 specific-selector 是决策 26 定的（与 dsh '.add' 同底），本轮只换形状与排印。
   改前：1px 实体描边 + 999px 胶囊 + 12px 等宽——三样都不是 dsh 的形状。 */
button.chip{display:inline-flex;align-items:center;max-width:24rem;height:28px;padding:0 8px;border:0;border-radius:8px;background:var(--daluo-specific-selector);color:var(--daluo-alias-label-secondary);cursor:pointer;font-size:var(--daluo-content-font-size-secondary,13px);line-height:calc(20px + var(--daluo-content-font-delta-secondary,0px));font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
button.chip:hover{background:var(--daluo-alias-interactive-bg-hover-solid);color:var(--daluo-alias-label-primary)}
select.chip{max-width:16rem;height:28px;padding:0 8px;border:0;border-radius:8px;background:var(--daluo-specific-selector);color:var(--daluo-alias-label-secondary);cursor:pointer;font-size:var(--daluo-content-font-size-secondary,13px);line-height:calc(20px + var(--daluo-content-font-delta-secondary,0px));font-weight:500}
select.chip:hover{color:var(--daluo-alias-label-primary)}
/* 项目选择器（spec/settings.md 决策 4）：一层目录列表 + 选中即切换 reload——最省状态、
   最不容易出现「界面说切了、底下没切」。
   **不是全屏模态**：全屏遮罩会把正文和输入框全挡住，用户点什么都穿不过去
   （实测：连点输入框都会被判「被遮挡」）。改成贴住头部的浮层 + 点外面收起。
   收起靠 hidden 属性（见顶部那条 [hidden] 守卫——这里**不许**再写 display）。 */
/* ── 设置面板（逐条对 dsh 设置模态框，2026-09-17）：**800×800 居中 + 左侧 188px 导航**。
   遮罩带 backdrop 模糊；面板 radius 32px、bg-layer-2、elevation-prominent（描边起头的柔光）；
   导航 22px 12px 0 内边距、条目 40px 高/12px 圆角（悬停/选中走 specific-sidebar-nav-item-*）；
   右侧内容区的头 54px、关闭钮贴右。**只做我们真有内容的页**（通用设置/模型/插件）——
   原型还有「智能体预设」，我们没有这个能力，不摆一页空壳。 */
.setoverlay{position:fixed;inset:0;z-index:1000;display:flex;align-items:center;justify-content:center}
.setmask{position:absolute;inset:0;background:var(--daluo-alias-bg-mask-1);backdrop-filter:var(--daluo-mask-blur);-webkit-backdrop-filter:var(--daluo-mask-blur)}
.setpanel{position:relative;z-index:1;display:flex;width:800px;height:min(800px,calc(var(--ui-vh) - 48px));max-width:calc(var(--ui-vw) - 48px);border-radius:32px;overflow:hidden;background:var(--daluo-alias-bg-layer-2);box-shadow:var(--daluo-elevation-prominent);--daluo-scrollbar-thumb:var(--daluo-alias-scrollbar-bg-l2);--daluo-scrollbar-thumb-hover:var(--daluo-alias-scrollbar-hover-l2)}
.setnav{flex:none;display:flex;flex-direction:column;gap:18px;width:188px;padding:22px 12px 0;box-sizing:border-box}
.setnavtitle{padding:0 12px;font-size:16px;line-height:24px;font-weight:500;color:var(--daluo-alias-label-primary)}
.setnavlist{display:flex;flex-direction:column;gap:4px}
.navcell{display:flex;align-items:center;gap:8px;height:40px;padding:9px 16px 9px 12px;box-sizing:border-box;border:none;border-radius:12px;background:transparent;cursor:pointer;font-family:inherit;font-size:14px;line-height:22px;color:var(--daluo-alias-label-primary);text-align:left}
.navcell:hover{background:var(--daluo-specific-sidebar-nav-item-hover)}
.navcell[aria-selected="true"]{background:var(--daluo-specific-sidebar-nav-item-active)}
.navcell span{flex:1;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.setcontent{flex:1;min-width:0;display:flex;flex-direction:column}
/* 头部 54px、左 10 右 14、上 20 下 8（dsh SettingsRoot.module.css:185-193 的 '.header'，
   审计 P2#9）。改前上内边距 14px——关闭钮那一行比参考高 6px。 */
.setheader{flex:none;display:flex;align-items:center;justify-content:flex-end;gap:8px;height:54px;padding:20px 14px 8px 10px;box-sizing:border-box}
/* 设置页里的输入控件（与文件面板过滤框同一套语言：0.5px l1、6px 圆角、layer-1 底） */
/* 提供方列表容器（行样式见下面的 .pvsideitem——决策 64 把「一行带按钮」换成了「左栏可选行」） */
.pvlist{display:flex;flex-direction:column;gap:4px;margin:4px 0 8px}
.pvempty{padding:8px 10px;font-size:12px;color:var(--daluo-alias-label-tertiary)}
/* ─── 模型设置页（spec/web-ui.md 决策 64，2026-09-19 用户指定参考图）─────────────────────────
   形态：**上面一条工具条**（标题/说明 + 刷新 + 添加供应商）+ **左右两栏**（左 = 提供方列表、
   右 = 选中那条的详情卡）。与参考图同一套结构；配色沿用本页已有的 token，不新引色。 */
.pvtoolbar{flex:none;display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin:0 0 14px}
.pvtoolbar .pvtitle{font:var(--daluo-font-l-20);font-weight:600;color:var(--daluo-alias-label-primary);margin:0 0 4px}
.pvtoolbar .pvsub{margin:0;font-size:13px;line-height:20px;color:var(--daluo-alias-label-tertiary)}
.pvtoolbar .pvactions{flex:none;display:flex;align-items:center;gap:8px}
.pvsplits{display:flex;gap:20px;align-items:flex-start;min-height:0}
/* 左栏：提供方列表（参考图里是一张卡里一列，当前那条高亮 + 状态点） */
.pvside{flex:none;width:240px;display:flex;flex-direction:column;gap:2px}
.pvsidegroup{padding:6px 10px;font-size:12px;line-height:18px;color:var(--daluo-alias-label-tertiary)}
.pvsideitem{display:flex;align-items:center;gap:8px;box-sizing:border-box;width:100%;height:38px;padding:0 10px;border:none;border-radius:9px;background:transparent;color:var(--daluo-alias-label-primary);font:inherit;font-size:14px;text-align:left;cursor:pointer}
.pvsideitem:hover{background:var(--daluo-alias-interactive-bg-hover)}
.pvsideitem[aria-selected="true"]{background:var(--daluo-alias-interactive-bg-active)}
.pvsideitem .pvsiglyph{flex:none;display:inline-flex;align-items:center;color:var(--daluo-alias-label-secondary)}
.pvsideitem .pvsidename{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* 状态点（**如实**：只有测过才有颜色，没测过是中性的灰——不拿"看起来通"糊弄）
   绿 = 上一次测试通了；红 = 上次测不通；灰 = 还没测过。 */
.pvdot{flex:none;width:7px;height:7px;border-radius:50%;corner-shape:round;background:var(--daluo-alias-label-tertiary)}
.pvdot[data-state="ok"]{background:var(--daluo-alias-state-success-primary)}
.pvdot[data-state="fail"]{background:var(--daluo-alias-state-error-primary)}
.pvdot[data-state="running"]{background:var(--daluo-alias-state-warn-primary)}
/* 右栏：详情卡 */
.pvdetail{flex:1;min-width:0}
.pvcard{box-sizing:border-box;padding:18px 20px 20px;border:0.5px solid var(--daluo-alias-border-l1);border-radius:14px;background:var(--daluo-alias-bg-layer-1)}
.pvcardhead{display:flex;align-items:center;gap:10px;margin:0 0 18px}
.pvcardhead .pvcardglyph{flex:none;display:inline-flex;align-items:center;color:var(--daluo-alias-label-secondary)}
.pvcardhead .pvcardname{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:16px;font-weight:600;color:var(--daluo-alias-label-primary)}
.pvfield{display:flex;flex-direction:column;gap:6px;margin:0 0 16px}
.pvfield .pvlabel{font-size:13px;line-height:20px;color:var(--daluo-alias-label-secondary)}
.pvfield .pvinputrow{display:flex;align-items:center;gap:6px}
.pvinput{box-sizing:border-box;flex:1;min-width:0;height:34px;padding:0 10px;border:0.5px solid var(--daluo-alias-border-l1);border-radius:8px;background:var(--daluo-alias-bg-base);color:var(--daluo-alias-label-primary);font-size:13px}
.pvinput::placeholder{color:var(--daluo-alias-label-tertiary)}
/* 「接口格式」：**只读事实**（不是下拉）——传输层目前只有 OpenAI 兼容一种，见决策 64 的如实记 */
.pvreadonly{display:flex;align-items:center;gap:8px;box-sizing:border-box;min-height:34px;padding:0 10px;border:0.5px solid var(--daluo-alias-border-l1);border-radius:8px;background:var(--daluo-alias-bg-layer-2);color:var(--daluo-alias-label-secondary);font-size:13px}
/* 模型列表：段头（标题 + 添加模型）+ 行 */
.pvmodelshead{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:20px 0 8px}
.pvmodelshead .pvlabel{font-size:13px;color:var(--daluo-alias-label-secondary)}
.pvmodel{border:0.5px solid var(--daluo-alias-border-l1);border-radius:10px;overflow:hidden}
.pvmodelrow{display:flex;align-items:center;gap:8px;box-sizing:border-box;padding:9px 10px;border-bottom:0.5px solid var(--daluo-alias-border-l1)}
.pvmodelrow:last-child{border-bottom:none}
.pvmodelrow .pvmname{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;color:var(--daluo-alias-label-primary)}
/* 窗口徽章（1M / 128K）——**它不是装饰**：声明的窗口真的驱动压缩阈值（决策 64） */
.pvbadge{flex:none;padding:0 6px;border:0.5px solid var(--daluo-alias-border-l1);border-radius:5px;font-size:11px;line-height:18px;color:var(--daluo-alias-label-tertiary)}
.pvbadge[data-tone="off"]{opacity:.55}
.pvmodelacts{flex:none;display:flex;align-items:center;gap:2px;color:var(--daluo-alias-label-tertiary)}
.pvmempty{padding:10px;font-size:12px;color:var(--daluo-alias-label-tertiary)}
/* 开关（对齐参考图的轨道+圆钮）：\`role="switch"\` 语义先行，样式只是外衣 */
.pvswitch{position:relative;flex:none;width:34px;height:20px;border:none;border-radius:10px;background:var(--daluo-alias-interactive-bg-active);cursor:pointer;padding:0}
.pvswitch::after{content:'';position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;corner-shape:round;background:var(--daluo-alias-bg-base);transition:transform .16s ease}
.pvswitch[aria-checked="true"]{background:var(--daluo-alias-state-success-primary)}
.pvswitch[aria-checked="true"]::after{transform:translateX(14px)}
.pvcardfoot{display:flex;align-items:center;gap:8px;margin:20px 0 0}
.pvcardfoot .pvfootnote{flex:1;min-width:0;font-size:12px;color:var(--daluo-alias-label-tertiary);text-align:right}
/* 设置页里的输入控件在 .pvinput（决策 64 把提供方表单换成左右两栏后，旧的 .setinput 没有消费者了） */
.setselect{box-sizing:border-box;max-width:16rem;height:28px;padding:0 8px;border:0.5px solid var(--daluo-alias-border-l1);border-radius:6px;background:var(--daluo-alias-bg-layer-1);color:var(--daluo-alias-label-primary);font-size:13px;cursor:pointer}
.setpages{flex:1;min-height:0;overflow:auto;padding:0 24px 24px}
/* 面板内的回执（决策 64）：一条会消失的横幅，落在**用户正操作的那个面**上。
   它不占位（[hidden] 时零高），所以没回执时面板看起来没有任何多余的东西。 */
.setnote{flex:none;margin:0 24px 10px;padding:8px 12px;border:0.5px solid var(--daluo-alias-border-l1);border-radius:8px;background:var(--daluo-alias-bg-layer-2);color:var(--daluo-alias-label-secondary);font-size:13px;line-height:20px}
.setnote[hidden]{display:none}
.setpage{display:flex;flex-direction:column}
.setpage[hidden]{display:none}
.setpagetitle{font-size:14px;line-height:22px;font-weight:500;color:var(--daluo-alias-label-primary);margin:0 0 8px}
.setpage .fnote{font-size:12px;line-height:18px;color:var(--daluo-alias-label-tertiary)}
.modal{position:fixed;top:3rem;left:1rem;z-index:20;background:none}
/* 目录选择器 = dsh 的 Modal 原语 + DirectoryBrowser（2026-09-20 决策 68 逐值对齐）。
   卡片 r24 取自 Modal 原语 '.dialog'（border-radius:24px + elevation-prominent + bg-layer-2）；
   DirectoryBrowser 又覆盖了它的 width min(680px,100%)、height min(500px,100dvh-32px)、padding 0、gap 0——
   我们这张是 fixed 定位的小卡，取同一组数与「头/尾固定、中间滚」的同构形状。 */
.modal .box{width:min(680px,calc(var(--ui-vw) * 0.92));max-height:min(500px,calc(var(--ui-vh) - 32px));display:flex;flex-direction:column;background:var(--daluo-alias-bg-layer-2);border:0;border-radius:24px;overflow:hidden;box-shadow:var(--daluo-elevation-prominent);--daluo-elevation-stroke-color:var(--daluo-alias-border-l1);--daluo-scrollbar-thumb:var(--daluo-alias-scrollbar-bg-l2);--daluo-scrollbar-thumb-hover:var(--daluo-alias-scrollbar-hover-l2)}
/* 头 = 题行 + 路径行，两行之间 8px（DirectoryBrowser '.header' 的 gap:8px），整块底下**一条**
   0.5px l3——dsh 的 header 也只有一条（题行与 crumb 行收在同一块里，线在块尾）。
   题 16px/24px/500（Modal '.title'），路径 13px/20px/500 tertiary（DirectoryBrowser '.crumb'）。 */
.modal .phead{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:28px;padding:16px 14px 0 24px}
.modal .phead>span:first-child{font-size:16px;line-height:24px;font-weight:500;color:var(--daluo-alias-label-primary)}
.modal .ppath{min-height:24px;padding:8px 14px 8px 24px;border-bottom:0.5px solid var(--daluo-alias-border-l3);font-size:13px;line-height:20px;font-weight:500;color:var(--daluo-alias-label-tertiary);word-break:break-all}
/* 列 = '.content' 的 16/16/16/24 内边距 + '.column' 的 2px 行距；行 = '.row'（28px / 4px / r6 / 13px-500），
   悬停走 interactive-bg-hover；「上一层」是导航行 ⇒ 取 '.rowIcon' 的 label-secondary（不是强调蓝）。 */
.modal .plist{flex:1;overflow:auto;display:flex;flex-direction:column;gap:2px;padding:16px 16px 16px 24px}
.modal .prow{width:100%;flex:none;display:flex;align-items:center;gap:4px;height:28px;padding:4px;border:0;border-radius:6px;background:none;text-align:left;cursor:pointer;font-size:13px;line-height:20px;font-weight:500;color:var(--daluo-alias-label-primary)}
.modal .prow:hover{background:var(--daluo-alias-interactive-bg-hover)}
.modal .prow.up{color:var(--daluo-alias-label-secondary)}
/* 尾 = '.footerBar'（16px 24px / gap 8 / 0.5px l3 顶线 / 窄卡折行，dsh 是为了 Open/Cancel 永远够得着）
   + '.footerAction' 的 min-width:72px；状态行 = '.status'（12/18 label-secondary，padding 4px）。 */
.modal .pfoot{display:flex;align-items:center;flex-wrap:wrap;gap:8px;padding:16px 24px;border-top:0.5px solid var(--daluo-alias-border-l3)}
.modal .pfoot .btn{min-width:72px}
.modal .pfoot .fnote,.modal .plist .fnote{padding:4px;font-size:12px;line-height:18px;color:var(--daluo-alias-label-secondary)}
/* ─── 轨迹区（逐条取自 dsh 'ui-trajectory/src/client/TrajectoryTable.module.css'，2026-09-17）───
   dsh 的轨迹是**一张平表**：'table-layout:fixed' + 'border-spacing:0'、行高 **30px**、
   左列 122px（'padding:0 4px 0 36px'——36px 留给导轨与 Turn 标签）、右边内容单行截断、
   行间 **0.5px** 'border-l1'、回合首行一条 2px 分隔线 + 左上角 Turn 标签（8px/10px code、'border-radius:0 0 2px'）、
   表格字体走它排印表的 'xxs-12' 档、kind 徽章 10px/650/字距 .035em、高 19px、'padding:0 5px'、圆角 4px。
   原来的三层缩进树（回合→步→格）没有一处数据支撑它比平表更好看/更好用——同一份投影，改成平表。 */
#stream.traj-mode{padding:0;gap:0}
.trajpane{flex:1;display:flex;flex-direction:column;min-height:0;background:var(--daluo-alias-bg-layer-1);--daluo-scrollbar-thumb:var(--daluo-alias-scrollbar-bg-l2);--daluo-scrollbar-thumb-hover:var(--daluo-alias-scrollbar-hover-l2)}
/* 轨迹工具栏：**一行、不折**（用户实测：窄列下四个投影按钮里的字各自换行成两行）。
   两处一起：①所有子元素 nowrap；②搜索框可缩（flex 基准 18rem、下限 6rem），统计文字可省略。 */
.trajtool{display:flex;flex-wrap:nowrap;align-items:center;gap:8px;box-sizing:border-box;height:30px;padding:0 8px;border-bottom:0.5px solid var(--daluo-alias-border-l2);background:var(--daluo-specific-sidebar-fill);color:var(--daluo-alias-label-tertiary);font:var(--daluo-font-xxs-12);white-space:nowrap}
.trajtool .trajstat{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis}
.trajtool .segbox,.trajtool .seg{flex:none;white-space:nowrap}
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
/* 就地展开的 IO 卡片**退场**（2026-09-17）：行内展开换成右侧详情面板（dsh 的 .details）——
   同一件事不留两套交互；「→ 对话」那个动作挪进详情面板头部。 */
.trajsearch{box-sizing:border-box;flex:0 1 18rem;min-width:6rem;height:22px;padding:0 6px;border:0.5px solid var(--daluo-alias-border-l3);border-radius:6px;background:var(--daluo-alias-bg-base);color:var(--daluo-alias-label-primary);font:var(--daluo-font-xxs-12)}
/* ── 轨迹详情面板（逐条对 dsh 'ui-trajectory/src/client/TrajectoryTable.module.css' 的
   .details/.detailsHeader/.detailTabs，2026-09-17）：点一行 ⇒ 右侧开一张详情面板（不是就地展开）。
   面板 'clamp(320px,38%,440px)'、右侧至少给表留 280px、左缘 0.5px l2、bg-layer-1；
   左缘一条 8px 拖拽条（'left:-4px'，可拖 320–720）；头部 42px（点 + 名 + 位置 + 关闭）；
   页签行 34px（横向可滚、滚动条不画），选中走 business-primary 蓝字 + 2px 下划线。 */
.trajsplit{position:relative;flex:1;display:flex;min-height:0}
.trajdetails{position:relative;display:flex;flex:none;flex-direction:column;width:clamp(320px,38%,440px);max-width:calc(100% - 280px);min-width:0;min-height:0;border-left:0.5px solid var(--daluo-alias-border-l2);background:var(--daluo-alias-bg-layer-1)}
.trajresize{position:absolute;z-index:6;top:0;bottom:0;left:-4px;width:8px;padding:0;border:0;background:transparent;cursor:col-resize;touch-action:none;user-select:none}
.trajdhead{display:flex;flex:none;align-items:center;justify-content:space-between;box-sizing:border-box;height:42px;padding:0 8px 0 12px;border-bottom:0.5px solid var(--daluo-alias-border-l2)}
.trajdtitle{display:flex;align-items:center;min-width:0;gap:8px;color:var(--daluo-alias-label-primary)}
.trajddot{flex:none;width:5px;height:5px;border-radius:50%;corner-shape:round;background:var(--daluo-alias-label-secondary)}
.trajdname{flex:none;font:500 12px/16px var(--daluo-font-family-code)}
.trajdloc{min-width:0;overflow:hidden;color:var(--daluo-alias-label-tertiary);font:11px/16px var(--daluo-font-family-code);text-overflow:ellipsis;white-space:nowrap}
.trajdclose{display:inline-flex;flex:none;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:0;border-radius:6px;color:var(--daluo-alias-label-secondary);background:transparent;cursor:pointer;font-size:18px;line-height:18px}
.trajdclose:hover{color:var(--daluo-alias-label-primary);background:var(--daluo-alias-interactive-bg-hover)}
.trajdtabs{display:flex;flex:none;box-sizing:border-box;width:100%;min-width:0;max-width:100%;height:34px;padding:0 8px;overflow-x:auto;overflow-y:hidden;gap:1px;border-bottom:0.5px solid var(--daluo-alias-border-l2);overscroll-behavior-x:contain;scrollbar-width:none}
.trajdtabs::-webkit-scrollbar{display:none}
.trajdtab{position:relative;flex:none;padding:0 9px;border:0;color:var(--daluo-alias-label-tertiary);background:transparent;cursor:pointer;font:var(--daluo-font-xs-13)}
.trajdtab:hover{color:var(--daluo-alias-label-primary);background:var(--daluo-alias-interactive-bg-hover)}
.trajdtab[aria-selected="true"]{color:var(--daluo-alias-state-business-primary)}
.trajdtab[aria-selected="true"]::after{content:'';position:absolute;right:9px;bottom:0;left:9px;height:2px;background:var(--daluo-alias-state-business-primary)}
.trajdbody{flex:1;min-height:0;overflow:auto;padding:12px;color:var(--daluo-alias-label-secondary);font:var(--daluo-font-xs-13)}
.trajdbody pre{margin:0;white-space:pre-wrap;word-break:break-word;font:400 12px/18px var(--daluo-font-family-code);color:var(--daluo-alias-label-primary)}
.trajdbody .kv{display:flex;gap:8px;margin-bottom:6px}
.trajdbody .kv .k{flex:none;color:var(--daluo-alias-label-tertiary)}
.trajdbody .kv .v{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--daluo-alias-label-primary)}.trajscroll{flex:1;overflow:auto}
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
.trajrow:hover{background:var(--daluo-alias-interactive-bg-hover)}*{box-sizing:border-box}
body{margin:0;height:var(--ui-vh);display:flex;flex-direction:column;font:14px/1.6 var(--daluo-font-family);color:var(--fg)}
main{flex:1;display:flex;min-height:0;overflow:hidden}
/* ── 页面骨架（逐条对 dsh 'ui-layout/src/client/AppFrame.module.css' +
   'ui-sidebar/src/client/SidebarRoot.module.css'，2026-09-17）─────────────────────
   侧栏是**全高列**（280px、sidebar-fill 底、右缘 0.5px l3），中列自己管头部与滚动——
   不是「顶一条全局头部、下面再分栏」。改前那条 48px 全局 header（品牌/工作区/模型/主题/文件/设置
   挤一排）是页面骨架与 dsh 差距最大的一块：控件各归各位（品牌+收起→侧栏 logo 行、模型→composer、
   设置→侧栏底、文件→会话头角部），头部不再存在。 */
aside{--rail-w:280px;flex:none;width:var(--rail-w);display:flex;flex-direction:column;height:100%;padding:6px 12px;overflow:hidden;background:var(--daluo-specific-sidebar-fill);border-right:0.5px solid var(--daluo-alias-border-l3);color:var(--daluo-alias-label-primary);font-size:14px}
/* logo 行（dsh .logoRow）：60px 高，品牌 18px/600/letter-spacing .04em 在左，收起钮 28px 圆在右 */
.logoRow{flex:none;display:flex;align-items:center;justify-content:space-between;gap:8px;height:60px;padding:8px 0 8px 4px;margin-bottom:8px;overflow:hidden}
.logoRow .brand{flex:1;min-width:0;display:inline-flex;align-items:center;gap:8px;height:24px;font-size:18px;font-weight:600;line-height:24px;letter-spacing:.04em;color:var(--fg)}
/* 圆图标钮（dsh .iconButton）：28px 正圆、透明底、悬停 interactive-bg-hover——会话头角部的文件钮同款 */
.iconButton{flex:none;display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border:none;border-radius:50%;corner-shape:round;padding:0;background:transparent;cursor:pointer;color:var(--daluo-alias-label-secondary)}
.iconButton:hover{background:var(--daluo-alias-interactive-bg-hover)}
/* 顶部动作列（spec/web-ui.md 决策 63，2026-09-19 用户指定参考图的形态）：
   一行 = 16px 字形 + 标签 + 右贴快捷键提示（32px 行、8px 圆角、悬停 interactive-bg-hover）。
   **为什么换掉原先那条 38px 的「新会话」大按钮**：参考图里顶部是一列**并列的动作**，不是一个主按钮；
   daluo 真有的动作有三个（新建/搜索/插件）——大按钮只装得下第一个。 */
.navList{flex:none;display:flex;flex-direction:column;gap:2px;margin:0 2px 10px}
.navRow{display:flex;align-items:center;gap:8px;width:100%;height:32px;padding:0 8px;border:none;border-radius:8px;background:transparent;color:var(--daluo-alias-label-primary);font:inherit;font-size:14px;line-height:22px;text-align:left;cursor:pointer}
.navRow:hover{background:var(--daluo-alias-interactive-bg-hover)}
.navglyph{flex:none;display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;color:var(--daluo-alias-label-secondary)}
.navlabel{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* 快捷键提示（12/20 tertiary、贴右）：它是**真的按得动**的键（Ctrl+N / Ctrl+K 见快捷键接线），
   不是装饰——写在这里是为了让人知道那个键存在。 */
.navkey{flex:none;font-size:12px;line-height:20px;color:var(--daluo-alias-label-tertiary)}
/* 视图页签（对齐参考图的「分组 | 项目」分段控件）：30px 槽 + 26px 选中片、圆角 9，
   底槽走 interactive-bg-hover、选中片浮上来（layer-2）——与设置面板 .segbox 同一套语言。 */
.viewTabs{flex:none;display:flex;align-items:center;gap:2px;height:30px;padding:2px;margin:0 0 6px;border-radius:9px;background:var(--daluo-alias-interactive-bg-hover)}
.viewTab{flex:1;min-width:0;height:26px;border:none;border-radius:7px;background:transparent;color:var(--daluo-alias-label-secondary);font:inherit;font-size:13px;line-height:20px;cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.viewTab[aria-selected="true"]{background:var(--daluo-alias-bg-layer-2);color:var(--daluo-alias-label-primary);font-weight:500}
/* 底部任务段（参考图的「任务」段）：数据是**已有**的 GET /tasks，此前只在会话头那颗钮的菜单里。
   36px 段头 + 行复用会话头菜单的 .taskrow/.tcmd/.tmeta 一族（同一份数据两处画，样式共用一套）。 */
.taskArea{flex:none;display:flex;flex-direction:column;margin-top:6px;padding-top:4px;border-top:0.5px solid var(--daluo-alias-border-l3)}
.taskHead{display:flex;align-items:center;gap:6px;height:28px;padding:0 8px;color:var(--daluo-alias-label-tertiary);font-size:13px;line-height:20px}
.taskHead .taskTitle{flex:1;min-width:0}
.taskHead .taskCount{flex:none}
#tasklist{display:flex;flex-direction:column;max-height:calc(var(--ui-vh) * 0.3);overflow-y:auto}
/* 空态：一行如实说（不画空框、不留空高度） */
.taskEmpty{height:28px;padding:0 8px;color:var(--daluo-alias-label-tertiary);font-size:12px;line-height:28px}
/* 会话树区（dsh .regionArea）：吃掉侧栏内边距让滚动条贴边；收起态整块不画 */
.regionArea{flex:1;min-height:0;display:flex;flex-direction:column;margin-left:-4px;margin-right:-12px;padding-left:4px;overflow:hidden}
/* 收起 = **折成 56px rail**（dsh SidebarRoot.module.css 的 .collapsed 一族，2026-09-17 用户实测）：
   列宽 56 = 36px 控件 + 2×10px 内边距；控件排 36×36、12px 竖节奏；字标与新会话文字退场。
   **改前只藏了 .regionArea** ⇒ 侧栏仍是 280px 一条白板，用户原话「点击收起，但侧边栏还在」。
   （dsh 收起时还会把品牌标记换成 hover 才现的展开钮；我们**保留那颗面板图标**——它是唯一的展开入口，
   藏起来会让人找不到回来的路。这条差异是有意的。） */
aside.collapsed{--rail-w:56px;width:var(--rail-w);padding:18px 10px 6px}
aside.collapsed .logoRow{height:36px;padding:0;margin-bottom:12px;justify-content:flex-start}
aside.collapsed .logoRow .brand b{display:none}
aside.collapsed .iconButton{width:36px;height:36px;color:var(--daluo-alias-label-primary)}
aside.collapsed .navList{margin:0 0 12px}
aside.collapsed .navRow{align-self:flex-start;width:36px;height:36px;padding:0;justify-content:center;gap:0}
aside.collapsed .navRow .navlabel,aside.collapsed .navRow .navkey{max-width:0;display:none}
aside.collapsed .panelRow{width:36px;height:36px;padding:0;justify-content:center}
aside.collapsed .panelRow>span{display:none}
aside.collapsed .regionArea,aside.collapsed .taskArea{display:none}
/* 收起时那三枚字形要撑满 36px 方块（图标自身 16px，悬停就是整块底色） */
aside.collapsed .navglyph{width:20px;height:20px;color:var(--daluo-alias-label-primary)}
/* 底部设置座（dsh .footArea/.settingsArea + 入口那行）：**42px 行、12px 圆角、
   '0 10px 0 8px' 内边距**、悬停底（dsh ui-settings-general/SettingsRoot.module.css:16-36 的 '.trigger'，
   审计 P2#8）。改前 36px/8px/'7px 8px'：矮一档、圆角小一档，左右内边距方向也反了
   （dsh 是「左窄右宽」——左边贴图标、右边给文字留口）。 */
.footArea{flex:none;display:flex;flex-direction:column;margin-top:2px}
.panelRow{display:flex;align-items:center;gap:8px;width:100%;height:42px;padding:0 10px 0 8px;box-sizing:border-box;border:none;border-radius:12px;background:transparent;color:var(--daluo-alias-label-secondary);font:inherit;line-height:22px;text-align:left;cursor:pointer}
.panelRow:hover{background:var(--daluo-alias-interactive-bg-hover)}
#sessions{flex:1;min-height:0;overflow-y:auto}
/* 侧栏会话区**段头**（逐字对 dsh ui-workspace WorkspaceBrowser.module.css 的 .sectionHeader/.sectionLabel，
   2026-09-17 第三轮改判）：36px 一行、gap 4px、padding-left 4px、非 rail 下 margin 2px -4px 4px 0。
   **标签自己没有字号**——上游 .sectionLabel 只给 line-height:20px（实测活体 dsh：14px/20px），
   色走 tertiary；改前写的 12/18/500 是照原型抄的，与上游源文件对不上，本轮按源文件翻正。
   右侧动作簇 gap 4px：归档开关 + ＋（都是 28px 圆图标钮）。**标签不是控件，两个钮都是真动作**。 */
/* 段头（dsh WorkspaceBrowser.module.css 的 .sectionHeader/.sectionLabel/.searchSlot/.headerActions）：
   **36px 一行**、右对齐、gap 4、圆角 12、tertiary 墨；标签最多占 45%。
   **搜索默认收成一枚 28px 图标**，点了原地展开成输入框——展开时标签与动作簇各自收成 0 宽（180ms 缓动），
   于是「搜索占满这一行」而不是另起一行（这正是 dsh 的形态；我们原来是常显一整行搜索框）。 */
.wsSection{flex:none;display:flex;align-items:center;justify-content:flex-end;gap:4px;height:36px;padding-left:4px;margin:2px -4px 4px 0;border-radius:12px;overflow:hidden;color:var(--daluo-alias-label-tertiary)}
.wsSection .wsSectionLabel{transition:max-width 180ms ease-in-out,opacity 120ms ease-in-out,visibility 0s linear}
.wsSection.open .wsSectionLabel{max-width:0;opacity:0;visibility:hidden;transition-delay:0s,0s,180ms}
.wsSection .wsSectionActions{transition:max-width 180ms ease-in-out,opacity 120ms ease-in-out,visibility 0s linear}
.wsSection.open .wsSectionActions{max-width:0;opacity:0;visibility:hidden;pointer-events:none;transition-delay:0s,0s,180ms}
/* 搜索槽：收起时就是那枚 28px 图标（输入框 0 宽），展开时吃掉整行 */
.searchSlot{flex:1;display:flex;align-items:center;margin-left:auto;min-width:0;padding-left:0}
.wsSection .searchSlot{max-width:28px;transition:max-width 180ms ease-in-out}
.wsSection.open .searchSlot{max-width:100%}
.wsSection .searchSlot .filter{width:0;min-width:0;opacity:0;visibility:hidden;transition:opacity 120ms ease-in-out}
.wsSection.open .searchSlot .filter{width:100%;opacity:1;visibility:visible}
.wsSectionActions{flex:none;display:flex;align-items:center;gap:4px}
.wsSectionLabel{flex:1;min-width:0;max-width:45%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;line-height:20px;color:var(--daluo-alias-label-tertiary)}
/* 工作区行（逐字对 dsh ui-workspace Rows.module.css 的 .projectRow）：**34px**（与 32px 的会话行不同高）、
   圆角 8、0 8px 内边距、gap 6px、label-primary。 */
.wsgroup{display:flex;align-items:center;justify-content:space-between;height:34px;padding:0 8px;border:none;border-radius:8px;background:transparent;color:var(--daluo-alias-label-primary);font:inherit;line-height:22px;cursor:pointer}
.wsgroup>.wslead{display:flex;align-items:center;gap:6px;min-width:0}
/* 当前项目行那枚文件夹字形（决策 63：与别的根的行同一个字形）。\`.wslead\` 是 flex，字形不许被压扁。 */
.wsgroup .wsrglyph{flex:none;display:inline-flex;align-items:center;color:var(--daluo-alias-label-secondary)}
.wsgroup:hover{background:var(--daluo-alias-interactive-bg-hover)}
.wsgroup .caret{color:var(--daluo-alias-label-tertiary);font-size:12px}
.wstitle{font-weight:500;font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* 工作区菜单（对齐 dsh 的 Workspaces 菜单）：已登记的根一步切换；「浏览目录…」才是picker */
.wsmenu{margin:.2rem 0 .4rem;border:0;border-radius:20px;background:var(--daluo-specific-menu);padding:4px;display:flex;flex-direction:column;gap:.1rem;--daluo-elevation-stroke-color:var(--daluo-alias-border-l1);box-shadow:var(--daluo-elevation-prominent);--daluo-scrollbar-thumb:var(--daluo-alias-scrollbar-bg-l2);--daluo-scrollbar-thumb-hover:var(--daluo-alias-scrollbar-hover-l2)}
.wsmenu button{display:flex;align-items:center;gap:8px;width:100%;min-height:40px;padding:8px 10px;border:0;border-radius:10px;background:none;color:var(--daluo-alias-label-primary);cursor:pointer;text-align:left;font-size:14px;line-height:22px}
.wsmenu button:hover{background:var(--daluo-alias-interactive-bg-hover)}
.wsmenu button .wsm-sub{font-size:12px;line-height:18px;color:var(--daluo-alias-label-tertiary);margin-left:auto}
.wsmenu button[aria-current="true"]{color:var(--accent);font-weight:600}
.wsmenu button.gone{color:var(--muted);text-decoration:line-through}
/* 「目录不在了」的**收拢行**（2026-09-17）：一行、28px、计数如实；它是按钮（可展开/收起），
   键盘也能到。**为什么必须有**：本机侧栏曾被 139 个死根铺满一屏（测试残留 + 挪走的项目）。 */
.wsdead{display:block;width:100%;height:28px;padding:0 8px;border:0;border-radius:8px;background:none;color:var(--daluo-alias-label-tertiary);font:inherit;font-size:12px;line-height:28px;text-align:left;cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wsdead:hover{background:var(--daluo-alias-interactive-bg-hover)}
/* 工作区菜单的一行：条目 + **悬停才出现**的「移除登记」（不占位——同会话行的 ⋯）。
   注意要写成 .wsmenu button.wsmdel（上面那条 .wsmenu button 更特指，光写 .wsmdel 压不过它）。 */
.wsmenu .wsmrow{display:flex;align-items:center;gap:2px}
.wsmenu .wsmrow>button:first-child{flex:1;min-width:0}
.wsmenu button.wsmdel{flex:none;display:none;width:auto;min-height:0;color:var(--daluo-alias-label-tertiary)}
.wsmenu .wsmrow:hover button.wsmdel,.wsmenu .wsmrow:focus-within button.wsmdel{display:flex}
.wsmenu button.wsmdel:hover{color:var(--daluo-alias-state-error-primary)}
/* 注：**.wsmenu button{width:100%} 只针对「菜单行」按钮**（起名/切换工作区那类整行入口），
   但 .wsmdel 是同一根目录里的 button——所以要给 wsmdel 明确写 width:auto 兜住（
   否则 flex:none 的基准尺寸取 width:100% ⇒ hover 时「移除」吃满整行、压住项目名，
   2026-09-20 客户实测+DOM 几何钉死）。这条的判据在 server/test/ui-layout.test.ts。 */
/* 别的根 = 项目行（dsh .projectRow：34px、圆角 8、0 8px、gap 6、悬停 interactive-bg-hover） */
.wsrootrow{display:flex;align-items:center;gap:6px;width:100%;min-width:0;height:34px;padding:0 8px;border:none;border-radius:8px;background:transparent;color:var(--daluo-alias-label-primary);font:inherit;line-height:22px;text-align:left;cursor:pointer}
.wsrootrow:hover{background:var(--daluo-alias-interactive-bg-hover)}
.wsrootrow .wsrglyph{flex:none;display:inline-flex;align-items:center}
.wsrootrow .wsrname{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wsrow-ro{opacity:.72}
/* 行尾计数 / 空态提示：dsh 的行内次要文本档是 **12px/20px tertiary**（Rows.module.css
   '.meta' / '.time' / '.searchResultSnippet'）——改前这里是 11px + '--muted'（= label-secondary，
   比档位还深一档），字号与色位两处都偏。 */
.wscount{font-size:12px;line-height:20px;color:var(--daluo-alias-label-tertiary)}
/* 搜索框（逐字对原型 Sidebar.module.css 的 .searchBox/.searchInput + dsh 的 .searchInput 字号）：
   32px 一条、圆角 8、0.5px l3 描边、elevated-fill 底、0 8px 内边距、gap 6px + 一枚 14px 放大镜；
   输入本身**无边框无底色**（边框属于外框——两处都画会看到双线），13/18、placeholder tertiary。 */
.filter{flex:1;min-width:0;width:100%;border:0;background:transparent;outline:none;font:inherit;font-size:13px;line-height:18px;color:var(--daluo-alias-label-primary)}
.filter::placeholder{color:var(--daluo-alias-label-tertiary)}
.sesspath{font-size:12px;line-height:20px;color:var(--daluo-alias-label-tertiary);padding:4px 8px}
/* 会话行（逐字对 dsh ui-workspace Rows.module.css 的 .sessionRow/.slot/.title/.time，2026-09-17 第三轮）：
   32px **单行**、圆角 8、0 8px 内边距；状态槽 16×20；标题 14/20（0 6px 0 4px）；时间 12/20 tertiary 贴右。
   **行里不显示文件名**——上游行内只有标题与时间（文件名留在 title 提示与行菜单里）。
   选中态与悬停同底（上游 .sessionRow.selected 就是 interactive-bg-hover），不再另加粗。 */
.sessrow{position:relative;display:flex;align-items:center;height:32px}
aside button.sess{display:flex;align-items:center;width:100%;min-width:0;height:32px;padding:0 8px;border:0;border-radius:8px;background:none;color:var(--daluo-alias-label-primary);font:inherit;font-size:14px;line-height:20px;text-align:left;cursor:pointer;overflow:hidden}
aside button.sess:hover{background:var(--daluo-alias-interactive-bg-hover)}
aside button.sess.active{background:var(--daluo-alias-interactive-bg-hover)}
.sessrow .slot{flex:none;display:inline-flex;align-items:center;justify-content:center;width:16px;height:20px;margin-right:4px;color:var(--daluo-alias-label-tertiary)}
.sessrow .stitle{flex:1;min-width:0;margin-right:6px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sessrow .age{flex:none;font-size:12px;line-height:20px;color:var(--daluo-alias-label-tertiary)}
/* 平铺视图行里的**工作区标签**（决策 63）：不分组就得说清这条是哪儿的；它排在标题与时间之间，可截断。 */
.sessrow .sws{flex:none;max-width:38%;margin-right:6px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;line-height:20px;color:var(--daluo-alias-label-tertiary)}
/* 会话行操作（对齐 dsh 的 Session actions）：悬停才出现「⋯」，点开一个小菜单；改名在行内做 */
/* 状态点：6px 圆点 + 只有颜色是不够的（title/aria-label 给文字线索）；运行中做个缓慢呼吸，
   prefers-reduced-motion 下不动（同本页其它动画的约定）。点画在行首 16px 的 .slot 里居中，
   所以点自己**不再带外边距**（间距由槽给——两处都给会偏右 5.6px）。 */
.dot{width:6px;height:6px;border-radius:50%;corner-shape:round;display:inline-block;flex:0 0 auto}
.dot.wait{background:var(--warn)}
.dot.run{background:var(--accent);animation:dotpulse 1.6s ease-in-out infinite}
@keyframes dotpulse{0%,100%{opacity:1}50%{opacity:.45}}
@media (prefers-reduced-motion: reduce){.dot.run{animation:none}}
/* 拖拽排序（spec/web-ui.md 决策 23）：拖起来的那行淡出、落点那行显示一条插入线（上/下） */
.sessrow[data-dragging]{opacity:.45}
.sessrow[data-drop="above"]{box-shadow:inset 0 2px 0 var(--accent)}
.sessrow[data-drop="below"]{box-shadow:inset 0 -2px 0 var(--accent)}
.sessrow button.sess{min-width:0}
/* 行操作（dsh .rowActions）：**悬停才出现**。用 display:none 而不是 visibility——visibility 会让
   ⋯ 一直占着 17px，时间被挤离右缘（实测行宽 239 vs 上游 256）。裸 16px 字形、tertiary。 */
.sessmore{flex:none;display:none;align-items:center;justify-content:center;width:16px;height:20px;border:0;background:none;color:var(--daluo-alias-label-tertiary);cursor:pointer;font:16px var(--daluo-font-family-code);padding:0}
.sessrow:hover .sessmore,.sessrow.menuopen .sessmore,.sessrow:focus-within .sessmore{display:inline-flex}
.sessmore:hover{color:var(--daluo-alias-label-primary)}
.sessmenu{position:absolute;right:.2rem;top:100%;z-index:12;background:var(--daluo-specific-menu);border:0;border-radius:20px;box-shadow:var(--daluo-elevation-prominent);padding:4px;display:flex;flex-direction:column;min-width:8rem;--daluo-elevation-stroke-color:var(--daluo-alias-border-l1);--daluo-scrollbar-thumb:var(--daluo-alias-scrollbar-bg-l2);--daluo-scrollbar-thumb-hover:var(--daluo-alias-scrollbar-hover-l2)}
.sessmenu button{display:flex;align-items:center;gap:8px;width:100%;min-height:40px;padding:8px 10px;border:0;border-radius:10px;background:none;color:var(--daluo-alias-label-primary);cursor:pointer;text-align:left;font-size:14px;line-height:22px}
.sessmenu button:hover{background:var(--daluo-alias-interactive-bg-hover)}
.sessmenu button.danger{color:var(--daluo-alias-state-error-primary)}
.sessmenu button.danger:hover{background:var(--daluo-alias-interactive-bg-hover-danger)}
.sessrow input.sessname{flex:1;min-width:0;padding:0 2px;border:0.5px solid var(--daluo-alias-border-l4);border-radius:4px;background:var(--daluo-alias-button-elevated-fill);color:inherit;outline:none;font-size:14px;line-height:20px}
/* 归档徽章：归到本页已有的**徽章族**（.pvbadge/.mmbadge，形状本身取自 dsh 轨迹表的 kind 徽章）——
   改前是 10px 等宽 + 1px 描边 + 999px 胶囊，是三处里唯一不在族里的一条。 */
.badge-archived{flex:none;padding:0 5px;border:0.5px solid var(--daluo-alias-border-l1);border-radius:5px;font-size:11px;line-height:17px;color:var(--daluo-alias-label-tertiary);margin-left:4px}
/* 对话列**不许被挤破**：里面那些东西有最小宽度（composer 的 clamp(680px,…)、轨迹表），
   列宽被压到它们以下时它们会**画到右栏上**（用户实测的截图）。裁剪一层，让它自己收着。
   右栏那边同时有上限（--dock-chat-floor）：两处一起才既不溢出也不重叠。 */
section{flex:1;display:flex;flex-direction:column;min-width:0;overflow:hidden}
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
.headerUtilities{position:relative;display:flex;flex:none;align-items:center;gap:8px;margin-left:20px}
.tabs{position:relative;z-index:1;display:flex;gap:36px;margin-top:10px;padding-left:8px}
/* 页签用 aria-selected 表达"当前是哪一个"——**语义先于样式**（读屏与键盘同样能读到） */
.tab{position:relative;padding:0 0 9px;border:none;background:transparent;color:var(--daluo-alias-label-tertiary);font-size:13px;line-height:16px;font-weight:500;cursor:pointer}
.tab::after{content:'';position:absolute;right:0;bottom:-1px;left:0;height:2px;border-radius:2px;background:transparent}
.tab[aria-selected="true"]{color:var(--daluo-alias-state-business-primary)}
.tab[aria-selected="true"]::after{background:var(--daluo-alias-state-business-primary)}
.streamwrap{position:relative;flex:1;display:flex;min-height:0}
/* 消息间节奏 = dsh '--dsh-chat-flow-gap' 的**默认值 16px**（ChatView.module.css:49-52：
   '.column > :not([hidden]) ~ :not([hidden]){margin-top:var(--dsh-chat-flow-gap,16px)}'），
   容器内边距 16px（dsh 同值）。**改前写 8px 是把特例当默认**：dsh 里 8px 只给
   '.flowItem[data-turn-process-answer]'（:62-64，收起的「过程→答复」对）。daluo 的 DOM 比 dsh 扁
   ——工具组('.tgroup')/回执都是 '#stream' 的直接孩子，dsh 里它们包在同一个 flowItem 内——
   没有那个配对单位可挂 ⇒ 取默认值、一律 16px（2026-09-20 样式差异审计 P1#1；spec/web-ui.md 决策 66）。
   **横向内边距 = max(32px, (流区 − 内容列宽)/2)**（决策 65 定的居中手法 + 决策 66 补的下限）——
   32px 是 dsh 的下限：'.scroll{padding:16px calc(var(--dsh-composer-side-clearance) + 16px)}'
   （side-clearance=16px，ConversationRoot.module.css:363）⇒ 窄视口下 dsh 的正文恒比视口窄 32px。
   改前是 'max(0px,…)'，流区比内容列窄时内边距归零、正文贴边（审计 P3#14）。
   居中收在**容器**这一层，所有孩子（含 '.msg.user' 的 'margin-left:auto'）自动落进同一条列，
   不必给每个消息类各写一遍。hero / traj 两态各自把 padding 归零（要满宽），特异性更高，不受影响。 */
#stream{flex:1;overflow:auto;padding:1rem max(32px, calc((100% - var(--daluo-chat-content-width)) / 2));display:flex;flex-direction:column;gap:16px}
/* 短会话**贴着输入框往上长**（2026-09-19，用户实测"这布局你自己看着对吗"）：改前内容顶在上面、
   下方空出一大片（1280×800 实测最后一条消息底边 y≈375 而输入框顶边 y≈655 ⇒ ~280px 纯空；
   2560×1271 上半屏以上），短会话看着像"没加载完"。
   **为什么不是 \`justify-content:flex-end\`**：那会让溢出的内容跑到滚动原点之上、**滚不回去**
   （\`overflow:auto\` 下的经典坑）。给首个孩子 \`margin-top:auto\` 是等价且安全的写法——
   内容不满时那片 auto 吃掉余量把它压到底；内容一溢出，auto 归零，滚动行为与改前逐字相同。 */
#stream > :first-child{margin-top:auto}
/* 回合导航条 = dsh 的 Turn rail（TurnNavigator.module.css 逐值，2026-09-20 决策 68）：
   刻度**贴右缘**（dsh '.mark{inset:0 0 0 auto}'）、静止 12×2 圆角 2 **border-l4**
   （改前 8×2 圆角 1 border-l2：一档偏短、一档偏深）；
   当前格是**加宽**不是加高（dsh '.markActive::before{width:20px;background:label-primary}'），
   悬停取 dsh 的 preview 档（18px + label-tertiary）；焦点环同 dsh（business-primary）。
   槽宽 = dsh '.mark' 的 20px，右缘 12px 内缩（dsh '.frame{right:calc(12px - …)}'）。 */
.rail{position:absolute;right:12px;top:.5rem;bottom:.5rem;width:20px;display:flex;flex-direction:column;gap:3px;align-items:flex-end;padding:2px 0;overflow:hidden}
.railmark{width:12px;height:2px;border:0;padding:0;background:var(--daluo-alias-border-l4);border-radius:2px;cursor:pointer}
.railmark:hover{background:var(--daluo-alias-label-tertiary);width:18px}
.railmark[aria-current="true"]{background:var(--daluo-alias-label-primary);width:20px}
.railmark:focus-visible{outline:1px solid var(--daluo-alias-state-business-primary)}
/* 回到最新：滚上去之后才出现（没滚上去就不该占地方） */
.tobottom{corner-shape:round;position:absolute;right:1.2rem;bottom:1rem;border:0.5px solid var(--daluo-alias-border-l2);background:var(--daluo-alias-bg-layer-1);color:var(--daluo-alias-label-primary);border-radius:999px;padding:.2rem .7rem;font:var(--daluo-font-xxs-12);cursor:pointer;box-shadow:var(--daluo-elevation-soft)}
.tobottom:hover{background:var(--soft)}
.msg{max-width:var(--daluo-chat-content-width);padding:.5rem .75rem;border-radius:8px;white-space:pre-wrap;word-break:break-word}
/* 用户消息 = **栈**（气泡 + 动作行），逐条对 dsh MessageItem 的 .userStack：flex column、
   align-items:flex-end、gap 8px，气泡栈宽 = min(内容列*0.702, 82%)。
   **动作行在气泡外面**（旧版把时间/复制塞进气泡里，看着像正文的一部分——dsh 是气泡下方独立一行）。 */
.msg.user{display:flex;flex-direction:column;align-items:flex-end;gap:8px;max-width:min(calc(var(--daluo-chat-content-width) * 0.702),82%);margin-left:auto;padding:0;border-radius:0;background:none}
/* 气泡本体（dsh .bubble）：22px 圆角、10/16 内边距、bubble 专用色、行高 = 22px + delta
   **min-width（2026-09-19）**：圆角 22px + 上下内边距 10px ⇒ 气泡高度 42px；单字符消息（如"1"）
   宽度只有 ~46px 就成了**近圆形**，看着像侧栏那种计数徽章、不像一条消息。给个下限让它保持横长比例；
   长消息完全不受影响（下限只在内容更窄时起作用）。 */
.msg.user .ububble{background:var(--daluo-specific-bubble);color:var(--daluo-alias-label-primary);border-radius:22px;padding:10px 16px;min-width:4.5em;line-height:calc(22px + var(--daluo-content-font-delta,0px));white-space:pre-wrap;word-break:break-word}
/* assistant 正文**不装气泡**（对齐 dsh 的文档式排版）：回答直接排在页面底色上，过程（工具卡/思维链）才是有框的东西。
   旧版给每条消息套灰底+边框，结果是长会话读起来像一堆聊天记录而不是一篇文档（spec/web-ui.md 决策 11）。 */
.msg.assistant{background:none;border:0;padding:0}
/* 系统注入的用户消息（harness 自己追加的，如完成门的 [system 纠正]）：不是人说的话，别占用户气泡的位置 */
.sysline{max-width:52rem;border-left:2px solid var(--daluo-alias-label-caption);padding:.15rem 0 .15rem .6rem}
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
/* 引用条 2px + label-caption（dsh MarkdownText.module.css:151-155：'border-left:2px solid
   var(--dsw-alias-label-caption)'）。改前 3px + '--line'——粗 1px，且颜色走的是「边框灰」，
   比参考淡一档（审计 P2#7）。 */
.md blockquote{margin:16px 0 0;padding-left:14px;border-left:2px solid var(--daluo-alias-label-caption);color:var(--muted)}
/* 分隔线 0.5px + border-l2（dsh MarkdownText.module.css:143-149：'border:none;height:0.5px;
   background:var(--dsw-alias-border-l2)'）。改前 1px——同色、粗细差一倍（审计 P2#12）。 */
.md hr{border:none;height:0.5px;margin:32px 0;background:var(--daluo-alias-border-l2)}
.md a{color:var(--accent);font-weight:500}
/* 行内码 0.5px + 6px 圆角 + markdown-inline-code 底（dsh MarkdownText.module.css:163-174）。
   改前 1px + 4px 圆角 + '--soft' 底——边框粗一倍、圆角小一档，底色也不是那个 token
   （'--soft' 是侧栏底 bluish-50，行内码该走 neutral-50）（审计 P2#11）。 */
.md code{background:var(--daluo-alias-markdown-inline-code);border:0.5px solid var(--daluo-alias-border-l1);border-radius:6px;padding:0 5px;font:var(--daluo-font-markdown-code);font-size:.875em}
/* GFM 表格（spec/web-ui.md 决策 17）：模型经常吐表格，此前原样显示竖线——那是"看内容"的天花板。
   宽表格自己横向滚动（display:block + overflow），别把对话区撑宽。 */
.md .mtable{border-collapse:collapse;margin:.5rem 0;font-size:13px;display:block;max-width:100%;overflow:auto}
.md .mtable th,.md .mtable td{border:1px solid var(--line);padding:.25rem .5rem;text-align:left;vertical-align:top}
.md .mtable th{background:var(--soft);font-weight:600}
.md .mtable .al-c{text-align:center}
.md .mtable .al-r{text-align:right}
/* 代码块一族（dsh ui-primitives/markdown/CodeBlock.module.css，审计 P1#2/#3/#4）：
   '.block' = 12px 圆角 + markdown-code-block 底 + **全文件没有 border**（改前 6px 圆角 + 一圈 1px 描边，
   比参考「硬」）；'.block :where(pre)' = 'padding:16px' + 'font: var(--dsl-code-block-content-font)'
   （= --dsw-font-markdown-code-block = 11px/19px，改前 8px 9.6px / 12px）；'.banner' = 'padding:9px 14px'
   + 'font: 11px/18px'（改前 2.4px 9.6px / 11px 无行高 ⇒ 语言条被压扁）。 */
.md .codeblock{margin:16px 0;border-radius:12px;background:var(--daluo-alias-markdown-code-block);overflow:hidden}
.md .code-lang{font:11px/18px var(--daluo-font-family-code);color:var(--muted);padding:9px 14px;border-bottom:0.5px solid var(--daluo-alias-border-l2)}
.md pre.code{margin:0;border:0;border-radius:0;background:none;max-height:24rem;overflow:auto}
.md pre.code code{display:block;padding:16px;background:none;border:0;border-radius:0;font:var(--daluo-font-markdown-code-block);white-space:pre}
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
/* 工具行摘要的字体 = **次要字号档 + 正文字体族**（dsh ToolRow.module.css:81-90 的 '.summary'：
   'font-size:var(--dsh-content-font-size-secondary,13px); line-height:calc(24px + delta)'，**未设
   font-family** ⇒ 走正文的 sans）。改前是 'font:12px var(--daluo-font-family-code)'——字号小一档
   **且**字体族是等宽，工具行与正文观感分家（审计 P2#5）；行高也要跟着立起来（'font:' 简写会把
   line-height 重置成 normal ≈14px，dsh 是「24px 单行」）。圆角 6px 对 dsh '.callRow'
   （ChatView.module.css:73-75，审计 P3#13）。 */
.tool-head{display:flex;gap:.4rem;align-items:baseline;padding:.12rem .35rem;cursor:pointer;font-size:var(--daluo-content-font-size-secondary,13px);line-height:calc(24px + var(--daluo-content-font-delta,0px));color:var(--muted);border-radius:6px}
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
.meta,.note{font-size:12px;color:var(--muted)}
/* 回执行：**与正文同一条居中列**（\`#stream\` 是 flex column，内容列宽由 \`.msg\` 自己夹；
   回执不跟上就贴在流的最左边——空会话里那一条压在侧栏边界上，看着像跑出去的碎字。
   2026-09-19 活体：换模型那条回执就是这么飘着的）。 */
.note{font-style:italic;max-width:var(--daluo-chat-content-width);width:100%;margin:0 auto;padding:0 .75rem;box-sizing:border-box}
#ask{border-top:1px solid var(--daluo-alias-state-warn-secondary);background:var(--daluo-alias-state-warn-tertiary);padding:.6rem;display:none;gap:.6rem;align-items:center}
#ask.on{display:flex}
#ask.stale{border-top-color:var(--line);background:var(--soft)}
#ask.stale button{display:none}
#ask .q{flex:1;font-size:13px}
/* 提问模式（kind='question'）：审批那两个按钮**换成**一个文本输入 + 提交。
   靠 data-mode 切换而不是各自一套 DOM——同一条 bar、同一份"等你拍板"的语义。 */
#ask[data-mode="question"] #ask-allow,#ask[data-mode="question"] #ask-deny{display:none}
#ask #ask-text{flex:1;min-width:8rem;border:1px solid var(--line);border-radius:6px;padding:.25rem .5rem;font:inherit}
#ask[data-mode="question"] #ask-q{flex:0 0 auto;max-width:38%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#ask button:disabled{opacity:.5;cursor:default}
#ask button{border:1px solid var(--line);border-radius:6px;padding:.25rem .8rem;cursor:pointer}
/* composer 卡片（dsh InputBar.card）：22px 圆角 + input-major 底 + elevation-soft（描边起头的柔光），
   顶部 8px 内边距、行距 12px、宽度 = 内容列宽 + 32px。 */
form{display:flex;flex-direction:column;gap:12px;width:100%;max-width:var(--daluo-composer-card-max-width);margin:0 auto 8px;padding:8px 0 0;border-radius:22px;background:var(--daluo-specific-input-major);box-shadow:var(--daluo-elevation-soft);font-size:var(--daluo-content-font-size,14px);line-height:calc(24px + var(--daluo-content-font-delta,0px));position:relative}
/* ── 会话统计（逐条对 dsh 'ui-chat/src/client/chat/StatsPills.module.css'，2026-09-17）────
   卡片下方一行**两枚胶囊**（不是一条线）：13/20 tertiary、tabular-nums、圆角 24、'padding:1px 8px'，
   整行居中、宽 = 内容列（'max-width:var(--daluo-chat-content-width)'）、'padding:4px 32px 0'。 */
/* 上下文用量芯片（dsh 的 "7% of context used" 位，2026-09-17）：**取不到就不画**——
   分母是 provider 的 contextWindowTokens（GET /provider），分子是**最近一次请求的 prompt tokens**
   （不是累计：累计是所有请求之和，拿它说"上下文占用"就是错的）。两者任一缺 → 整枚不画。 */
/* System prompt 开关（决策 49）：对话顶部一行——折叠态一行字 + 元信息，展开是等宽全文（可滚）。
   位置与形态对齐 dsh 的 "System prompt"（它在会话顶部，不在设置里）。 */
/* 「用其他应用打开」的候选菜单：与工作区菜单同皮（白底/0.5px 描边/8px 圆角），
   贴着那颗钮往下弹。**只在有清单时才出现那颗钮**（非 macOS 清单为空 ⇒ 整条动作不摆）。 */
/* 会话头「更多」菜单：与侧栏行菜单同皮，按定位祖先（headerUtilities）落点 */
.sessmenu.headmenu{position:absolute;z-index:13;min-width:12rem;right:auto;top:auto}
/* 标题行内改名：**长得像标题**（不是显眼的输入框）——改名是一次就地编辑，不是表单 */
.titlerename{font:inherit;color:var(--daluo-alias-label-primary);background:var(--daluo-alias-bg-module-platform);border:0.5px solid var(--daluo-alias-border-l3);border-radius:8px;padding:2px 8px;min-width:12rem;outline:none}
.titlerename:focus{border-color:var(--daluo-alias-label-secondary)}
.appmenu{position:absolute;z-index:12;max-height:320px;overflow:auto;min-width:10rem;padding:4px;background:var(--daluo-specific-menu);border:0;border-radius:20px;--daluo-elevation-stroke-color:var(--daluo-alias-border-l1);box-shadow:var(--daluo-elevation-prominent);--daluo-scrollbar-thumb:var(--daluo-alias-scrollbar-bg-l2);--daluo-scrollbar-thumb-hover:var(--daluo-alias-scrollbar-hover-l2)}
.appmenu button{display:block;width:100%;border:0;background:none;border-radius:6px;padding:6px 8px;text-align:left;font:inherit;font-size:13px;color:var(--daluo-alias-label-primary);cursor:pointer}
.appmenu button:hover{background:var(--daluo-alias-interactive-bg-hover)}
/* ＋ 菜单（dock 那张类型表）：贴按钮下方开、视口坐标（.appmenu 默认是相对定位祖先，这里得 fixed）。 */
.dockmenu{position:fixed;z-index:13}
.dockmenu button.on{color:var(--accent)}
.sysprompt{max-width:var(--daluo-chat-content-width);width:100%;margin:0 auto 8px;box-sizing:border-box}
.sphead{display:flex;align-items:center;gap:6px;width:100%;border:0;background:none;padding:2px 0;color:var(--daluo-alias-label-secondary);font:inherit;font-size:13px;line-height:20px;text-align:left;cursor:pointer}
.sphead:hover{color:var(--daluo-alias-label-primary)}
.spcaret{flex:none;color:var(--daluo-alias-label-tertiary)}
.splabel{flex:none}
.spmeta{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--daluo-alias-label-tertiary);font-size:12px}
.spbody{margin:6px 0 0;padding:10px 12px;max-height:420px;overflow:auto;white-space:pre-wrap;word-break:break-word;background:var(--daluo-alias-markdown-code-block);border-radius:12px;font:12px/1.6 var(--daluo-font-family-code);color:var(--daluo-alias-label-primary)}
/* 权限档芯片（dsh 的 Access mode 位，spec/policy.md 决策 9）：**可双向切**的是用户，
   模型自己的升级申请仍只能往高（那条约束在工具侧）。文案只有两个字 + 当前档，点开是三项菜单。 */
.accesschip{flex:none;display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px;border:0;border-radius:14px;background:var(--daluo-alias-bg-module-platform);color:var(--daluo-alias-label-secondary);font:inherit;font-size:13px;line-height:20px;cursor:pointer;white-space:nowrap}
.accesschip:hover{background:var(--daluo-alias-interactive-bg-hover);color:var(--daluo-alias-label-primary)}
.accessmenu{position:fixed;z-index:12;min-width:13rem;padding:4px;background:var(--daluo-specific-menu);border:0;border-radius:20px;--daluo-elevation-stroke-color:var(--daluo-alias-border-l1);box-shadow:var(--daluo-elevation-prominent);--daluo-scrollbar-thumb:var(--daluo-alias-scrollbar-bg-l2);--daluo-scrollbar-thumb-hover:var(--daluo-alias-scrollbar-hover-l2)}
.accessmenu button{display:block;width:100%;border:0;background:none;border-radius:6px;padding:6px 8px;text-align:left;font:inherit;font-size:13px;color:var(--daluo-alias-label-primary);cursor:pointer}
.accessmenu button:hover{background:var(--daluo-alias-interactive-bg-hover)}
.accessmenu button[aria-current="true"]{color:var(--daluo-alias-link);font-weight:500}
.accessmenu .amnote{padding:4px 8px 2px;font-size:12px;line-height:18px;color:var(--daluo-alias-label-tertiary)}
.ctxchip{flex:none;border:0;background:none;color:var(--daluo-alias-label-tertiary);font:inherit;font-size:13px;line-height:20px;padding:0 6px;border-radius:6px;cursor:pointer;white-space:nowrap}
.ctxchip:hover{background:var(--daluo-alias-interactive-bg-hover);color:var(--daluo-alias-label-primary)}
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
/* ── 任务面板（逐条对 dsh 'ui-conversation/src/client/skeleton/TodoPanel.module.css'，2026-09-17）──
   卡片'border:0.5px l1' + 'border-radius:12px' + 'specific-tip' 底，宽 = 输入卡宽 - 4×8px dock 内缩
   （dock 卡比输入卡窄一圈）；'body' 是 '6px 12px' + 'gap:8px'。
   头部一行：清单图标 + 「任务」13/24/500 + 进度计数 13/20 tertiary（flex:1 省略）+ 箭头（**缺省收起**）；
   展开后列表 'gap:8px'、'max-height:180px' 自己滚，条目 13/20 secondary、形/字两列 ('gap:10px')。
   三种状态形（14px 画在 16px 格里）：完成=绿实圈+对勾、进行中=蓝圈带渐变缺口+1s 旋转、待处理=虚线圈。 */
/* 任务面板：**嵌在输入卡上方的一块**（逐字对 dsh QueueDock.module.css 的 .dock/.panel，2026-09-18）：
   只圆上两角（12px 12px 0 0）、**不带下边描边**、margin-bottom:-3px 塞到输入卡下面
   ——上游注释原文 tuck 3px under the input card (square bottom), reading as one attached surface。
   改前是四角全圆的独立浮卡 + 整圈描边 ⇒ 被更宽的输入卡吞掉下半截，看着就是"半张卡卡在那儿"
   （用户实测「这里的样式很违和」）。待发队列早就是这个形状，这一条是它俩没对齐。 */
.tododock{box-sizing:border-box;width:100%;max-width:calc(var(--daluo-composer-card-max-width) - 32px);margin:0 auto -3px;border:0.5px solid var(--daluo-alias-border-l1);border-bottom:0;border-radius:12px 12px 0 0;background:var(--daluo-specific-tip);overflow:hidden;--daluo-scrollbar-thumb:var(--daluo-alias-scrollbar-bg-l2);--daluo-scrollbar-thumb-hover:var(--daluo-alias-scrollbar-hover-l2)}
.tododock .tdbody{display:flex;flex-direction:column;gap:8px;padding:6px 12px}
.tododock .tdhead{display:flex;align-items:center;gap:10px;width:100%;padding:0;border:none;background:transparent;text-align:left;cursor:pointer}
.tododock .tdlead{display:grid;flex:none;place-items:center;color:var(--daluo-alias-label-tertiary)}
.tododock .tdtitle{flex:none;font-size:13px;line-height:24px;font-weight:500;color:var(--daluo-alias-label-primary)}
.tododock .tdprogress{flex:1 1 auto;min-width:0;overflow:hidden;font-size:13px;line-height:20px;color:var(--daluo-alias-label-tertiary);text-overflow:ellipsis;white-space:nowrap}
.tododock .tdchev{display:grid;flex:none;place-items:center;color:var(--daluo-alias-label-tertiary)}
.tododock .tdlist{display:flex;flex-direction:column;gap:8px;margin:0;padding:0;list-style:none;max-height:180px;overflow-y:auto}
.tododock .tditem{display:flex;align-items:center;gap:10px;min-width:0;font-size:13px;line-height:20px;color:var(--daluo-alias-label-secondary)}
.tododock .tdglyph{display:grid;flex:none;place-items:center;width:16px;height:16px}
.tododock .tditem[data-status="completed"] .tdglyph{color:var(--daluo-alias-state-success-primary)}
.tododock .tditem[data-status="pending"] .tdglyph{color:var(--daluo-alias-label-caption)}
.tododock .tditem[data-status="in_progress"] .tdglyph{color:var(--daluo-alias-state-business-primary);animation:tdspin 1s linear infinite}
@keyframes tdspin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion: reduce){.tododock .tditem[data-status="in_progress"] .tdglyph{animation:none}}
.tododock .tdcontent{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.qpanel{width:100%;max-width:var(--daluo-composer-card-max-width);margin:0 auto -3px;padding:0 4px}
.qdock{position:relative;width:100%;padding:2px 0;border-radius:12px 12px 0 0;background:var(--daluo-specific-tip);overflow:hidden;--daluo-scrollbar-thumb:var(--daluo-alias-scrollbar-bg-l2);--daluo-scrollbar-thumb-hover:var(--daluo-alias-scrollbar-hover-l2)}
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
.refs{position:absolute;bottom:calc(100% + 4px);left:0;right:0;box-sizing:border-box;max-height:400px;overflow:auto;padding:4px;display:flex;flex-direction:column;background:var(--daluo-specific-menu);border:0;border-radius:20px;box-shadow:var(--daluo-elevation-prominent);z-index:5;--daluo-elevation-stroke-color:var(--daluo-alias-border-l1);--daluo-scrollbar-thumb:var(--daluo-alias-scrollbar-bg-l2);--daluo-scrollbar-thumb-hover:var(--daluo-alias-scrollbar-hover-l2)}
.refrow{display:flex;align-items:center;gap:8px;width:100%;min-height:40px;box-sizing:border-box;padding:8px 10px;border-radius:10px;background:transparent;cursor:pointer;font-size:14px;line-height:22px;color:var(--daluo-alias-label-primary)}
.refrow:hover,.refrow.sel{background:var(--daluo-alias-interactive-bg-hover)}
.refrow .ricon{flex:none;display:inline-flex;align-items:center;width:16px;height:16px;color:var(--daluo-alias-label-tertiary)}
.refrow .rname{flex:none;max-width:40%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.refrow .rpath{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:right;color:var(--daluo-alias-label-tertiary)}
/* 提示只在**选中行**出现（dsh '.item.active .drillHint' 的机制）：平时不占视觉 */
.refrow .rhint{display:none;padding:0 5px;border-radius:4px;background:var(--daluo-alias-interactive-bg-hover);color:var(--daluo-alias-label-caption);font-size:11px;line-height:18px}
.refrow.sel .rhint{display:inline-flex}
/* 斜杠命令候选：名字走代码字体（它是要**敲**的东西），说明贴右、tertiary（dsh 的 MenuView 同款分栏） */
.refrow .cname{flex:none;font:13px var(--daluo-font-family-code);color:var(--daluo-alias-label-primary)}
.refrow .cdesc{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:right;color:var(--daluo-alias-label-tertiary)}
/* 输入区（dsh InputBar.module.css:172-188 的 '.input'，审计 P2#6）：无边框、'min-height:36px'
   ——「一行 24px + 4px 顶距 = 28 内容高，36 给那行下面留 8px 呼吸」（原注）、4/8/0/14 内边距、
   光标用 state-business-primary；高度随内容自增（JS 侧 autoGrow），上限
   '--dsh-composer-text-max-height: 336px'（ConversationRoot.module.css:331）。
   **改前是 min-height 52px / max-height 12rem=192px**：52px 是 **hero 相位**的下限
   （'.hero .input'，InputBar.module.css:236-240）不是坐底态的；192px 让长文本提前 144px 截断。
   hero 那档见紧随其后的那条。 */
/* 输入区：**没有原生焦点环**（dsh .input 同款 outline:none）。
   为什么必须显式写：浏览器的 outline:auto 在这个环境下解析成 **1px 琥珀色**（实测
   auto 1px rgb(229, 151, 0) —— 用户当场问「选中为什么有黄框」），与全页的焦点语言（token 化的
   :focus-visible 环）不是一回事。焦点线索改由**卡片边缘**承担（下面那条 :focus-within）。 */
textarea{width:100%;resize:none;min-height:36px;max-height:336px;box-sizing:border-box;padding:4px 8px 0 14px;border:0;background:none;outline:none;color:var(--daluo-alias-label-primary);caret-color:var(--daluo-alias-state-business-primary);font:inherit}
/* hero（空态居中）保留两行下限 52px：dsh '.hero .input{min-height:52px}'（InputBar.module.css:238-240，
   注释原话「fits two lines」）。特异性高过上面那条，只在空态生效。 */
section[data-hero="1"] textarea{min-height:52px}
/* 焦点在输入区里 ⇒ 卡片边缘跟上（0.5px 的 label-tertiary；键盘/鼠标都看得见，也不是那道原生亮框）。
   这条是**对 dsh 的一处有意偏离**：它 outline:none 之后就不再给焦点线索（只有光标），
   而本页全页的约定是"焦点要看得见"（.act/.tool-head/.fresize 都有 :focus-visible 环）。 */
#composer:focus-within{box-shadow:var(--daluo-elevation-soft), 0 0 0 0.5px var(--daluo-alias-label-tertiary)}
/* ── composer 按钮行（逐条对 dsh InputBar.module.css 的 .row/.tools/.trailing/.add/.select/.primary，2026-09-17）──
   左右分组：左 = ＋圆钮（附件）与运行态动作；右 = 模型 + 发送。行本身 'padding:2px 8px 6px'、'gap:12px'。
   附件 = dsh .add：28px 正圆、selector 底（不是文字钮）；模型 = dsh .select：**原生 select 的芯片皮**
   （'appearance:none' + data-uri 箭头、13/20/500、8px 圆角、无描边、悬停才出底）；
   发送 = dsh .primary：34px 正圆、button-info-fill、白箭头、'transform:translateY(-2px)'
   （dsh 把行的 2px 下移还给发送钮——小芯片坐低一点、发送钮留在原位）。 */
/* 'container-type:inline-size' 是给芯片用的**尺寸容器**（dsh InputBar.module.css:265-269 在 '.row' 上
   干同一件事，注释原话「Size container so the chips inside can collapse to icon-only」）。
   本页只有一处消费它：模型座位的 '45cqw' 上限（见下）——没有这个容器，'cqw' 会落到视口上。
   **安全性**：菜单（'.modelmenu'/'.accessmenu'）是顶层节点、不在 '.crow' 里，所以这里引入的
   layout 包含不会改掉它们的 'position:fixed' 包含块。 */
#composer .crow{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;padding:2px 8px 6px;min-width:0;container-type:inline-size}
.crow .tools,.crow .trailing{display:flex;align-items:center;min-width:0}
.crow .tools{gap:12px}
.crow .trailing{flex:none;margin-left:auto;gap:12px}
.crow .add{display:grid;place-items:center;flex:none;width:28px;height:28px;border:none;border-radius:999px;corner-shape:round;background:var(--daluo-specific-selector);color:var(--daluo-alias-label-primary);cursor:pointer;padding:0}
.crow .add:hover:not(:disabled){background:var(--daluo-alias-interactive-bg-hover-solid)}
.crow .add:disabled{opacity:.5;cursor:default}
/* 模型座位（自绘，2026-09-19 用户实测「样式不行」驱动）：原生 <select> 在 200+ 项时是一长条
   系统平列表——没有分组标题、没有搜索、宽度也由系统定。改成按钮 + 浮动面板，形态对齐 dsh 的
   ModelSelect（根 pane 是「标签 + 当前值 + ›」的行，模型 pane 是分组列表），并加一个**过滤框**
   （dsh 的目录只有几个模型、用不着；我们两条提供方就 210 个，没有搜索没法用）。 */
/* 座位皮的度量逐值对 dsh ModelSelect.module.css:15-28 的 '.trigger'（审计 P3#15 + 实施时补核）：
   上限先给一条 legacy 兜底 220px，再给**行相对**的上限 'min(360px, 45cqw)'（长模型名多给点余量、
   又不让它吃掉整个 composer；cqw 靠上面 '.crow' 的尺寸容器）；gap 4px；'0 4px 0 8px' 内边距；
   圆角 14px（dsh 写 24px，但 28px 高的盒子上相邻圆角不得重叠 ⇒ 被夹到 28/2 = **14px**，
   与 '.accesschip' 同一个「写实际值」的口径）。改前 260px / gap 2px / '0 6px 0 8px' / 8px 圆角。 */
.modelseat{display:inline-flex;align-items:center;gap:4px;max-width:220px;max-width:min(360px,45cqw);height:28px;padding:0 4px 0 8px;border:none;border-radius:14px;background-color:transparent;color:var(--daluo-alias-label-secondary);font:inherit;font-size:13px;line-height:20px;font-weight:500;white-space:nowrap;cursor:pointer;overflow:hidden}
.modelseat:hover:not(:disabled){background-color:var(--daluo-alias-interactive-bg-hover)}
.modelseat:disabled{opacity:.5;cursor:default}
.modelseat .mslabel{overflow:hidden;text-overflow:ellipsis}
.modelseat .mscaret{flex:none;color:var(--daluo-alias-label-tertiary);font-size:11px}
/* 面板：fixed + 向上开（与权限档芯片同一个 .menu 语言）。宽度钉住，别让长模型名把面板拉宽。 */
/* 菜单卡片（第二轮样式审计 D 批，2026-09-20）：**所有下拉/弹层读起来是同一块材料**
   ——dsh 的规矩写在 ui-model-selection/ModelSelect.module.css:114-128 原话「Surface tokens match the
   Menu primitive card (ui-primitives Menu.module.css) so every dropdown reads as the same material」。
   那套材料是：**圆角 20px、无实体边框**、底走 specific-menu、分离靠 elevation-prominent
   （它自带 0.5px 柔光描边，故再画一圈实体 border 就是双线），描边色显式钉 l1
   （Menu.module.css:19 的 --dsw-elevation-stroke-color: var(--dsw-alias-border-l1)），
   以及**抬升面的滚动条拇指重绑到 l2**（同文件 :26-27）。
   改前：圆角 10px + 0.5px l3 实体描边 + 无重绑 ⇒ 比参考"方"且多一圈硬线。
   高度上限也对齐 ModelSelect.module.css:111 的 min(360px, calc(100vh - 96px))（本页 vh 用 --ui-vh）。 */
.modelmenu{position:fixed;z-index:14;display:flex;flex-direction:column;width:320px;max-height:min(360px,calc(var(--ui-vh) - 96px));padding:4px;background:var(--daluo-specific-menu);border:0;border-radius:20px;--daluo-elevation-stroke-color:var(--daluo-alias-border-l1);box-shadow:var(--daluo-elevation-prominent);--daluo-scrollbar-thumb:var(--daluo-alias-scrollbar-bg-l2);--daluo-scrollbar-thumb-hover:var(--daluo-alias-scrollbar-hover-l2);overflow:hidden}
.modelmenu[hidden]{display:none}
/* 根 pane 的行（dsh .cell）：标签左、当前值右、再一枚 › */
.mmcell{display:flex;align-items:center;gap:8px;width:100%;height:40px;padding:0 10px;border:0;border-radius:10px;background:none;color:var(--daluo-alias-label-primary);font:inherit;font-size:14px;line-height:22px;text-align:left;cursor:pointer}
.mmcell:hover{background:var(--daluo-alias-interactive-bg-hover)}
.mmcell .mmlabel{flex:none;color:var(--daluo-alias-label-secondary)}
.mmcell .mmvalue{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:right;color:var(--daluo-alias-label-primary)}
.mmcell .mmchev{flex:none;color:var(--daluo-alias-label-tertiary);font-size:11px}
/* 模型 pane：搜索 + 分组 + 行 */
.mmsearch{flex:none;margin:2px 2px 4px;padding:5px 8px;border:0.5px solid var(--daluo-alias-border-l1);border-radius:10px;background:var(--daluo-alias-bg-base);color:var(--daluo-alias-label-primary);font:inherit;font-size:13px;outline:none}
.mmsearch::placeholder{color:var(--daluo-alias-label-tertiary)}
.mmlist{flex:1;min-height:0;overflow-y:auto}
.mmhead{position:sticky;top:0;z-index:1;display:flex;align-items:center;gap:6px;padding:5px 8px 3px;background:var(--daluo-specific-menu);color:var(--daluo-alias-label-tertiary);font-size:12px;line-height:18px;font-weight:500}
.mmhead .mmpv{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mmrow{box-sizing:border-box;display:flex;align-items:center;gap:8px;width:100%;min-height:38px;padding:6px 8px;border:0;border-radius:10px;background:none;color:var(--daluo-alias-label-primary);font:inherit;font-size:14px;line-height:20px;text-align:left;cursor:pointer}
.mmrow:hover{background:var(--daluo-alias-interactive-bg-hover)}
.mmrow .mmname{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mmrow .mmbadge{flex:none;padding:0 5px;border:0.5px solid var(--daluo-alias-border-l1);border-radius:5px;font-size:11px;line-height:17px;color:var(--daluo-alias-label-tertiary)}
.mmrow .mmcheck{flex:none;width:12px;color:var(--daluo-alias-link)}
.mmempty{padding:8px;color:var(--daluo-alias-label-tertiary);font-size:12px}
/* 逐条提供方的失败如实摆在这儿（dsh 的 warning 行同款）——一行说清哪条探不到、原话是什么 */
.mmwarn{display:flex;gap:6px;margin:2px 2px 4px;padding:6px 8px;border-radius:7px;background:var(--daluo-alias-state-warn-tertiary);color:var(--daluo-alias-state-warn-primary);font-size:12px;line-height:17px}
.mmwarn span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis}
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
/* 忙时**文字替代箭头**（上面注释那句的实现）：grid 自动流会把 SVG 与标签排成两行，
   34px 高装不下 ⇒ 文字溢出被卡片下沿切掉（客户走查实拍）。dsh 的发送键永远只有图标、
   忙时措辞只进 tooltip；我们保留「忙时变文字胶囊」这个更直白的设计，但箭头必须让位。 */
button.primary.busy svg{display:none}
button:disabled{opacity:.5;cursor:default}
/* ─── 右侧栏 = dock（spec/web-ui.md 决策 24 于 2026-09-18 翻面；对齐 dsh ui-dockkit）────────────
   结构：**标签条 + 正文**，正文按当前标签换（一标签一页，页随标签活着）。标签类型由注册表给
   （文件 / 文本预览 / 引导 / 终端）——这正是当初「只有一个面板，搬 dock 是空壳」的触发条件解除之处。
   仍未做：dsh 的多面板拆分树、浮窗、拖拽放置（spec/web-ui.md 的三态表里记着理由）。
   **标签条逐条对 dockkit.module.css 的 .tabStrip/.stripTabs/.slot/.tab/.tabActive/.addTab**：
   一行 **38px = 顶部 10px 空隙 + 28px 胶囊带**（dsh 是 content-box，写 'height:28px;padding-top:10px'；
   我们全站 border-box ⇒ 这里写 'height:38px'——**不变量是 38/28 这组数**，不是字面写法）；
   胶囊 28px 高、圆角 12px、'padding:0 10px'、13px 二级墨、**最小 80px / 最大 170px**；
   两胶囊之间是 **10px 的槽**、槽心一道 0.5px border-l4 竖线；**当前胶囊是唯一填色块**（markdown-tag），
   且紧邻它的两个槽的竖线消失——这行因此读起来是「一块胶囊躺在裸标签之间」。
   关闭钮**不在流里**（绝对定位在胶囊尾部一个 20px 圆），悬停/聚焦/当前才现 ⇒ 胶囊宽度不因悬停变化。 */
aside.rightdock{--dock-chat-floor:320px;display:flex;flex-direction:column;width:var(--dock-w,22rem);max-width:calc(var(--ui-vw) - var(--rail-w, 280px) - var(--dock-chat-floor));min-width:0;border-right:0;border-left:0.5px solid var(--daluo-alias-border-l4);background:var(--daluo-alias-bg-base);padding:0;overflow:hidden}
/* 全屏档（dsh 的 push 模式）：对话列被推出去 ⇒ 上限那条要让开（宽度由 --dock-w 自己算） */
aside.rightdock.full{max-width:none}
.fresize{width:5px;margin-left:-5px;cursor:col-resize;flex:0 0 auto;background:none;border:0;padding:0}
.fresize:hover,.fresize[data-dragging]{background:var(--accent)}
.fresize:focus-visible{outline:2px solid var(--accent)}
.docktabs{display:flex;flex:none;gap:4px;align-items:center;height:38px;padding:10px 6px 0 10px}
.dockstrip{display:flex;flex:0 1 auto;align-items:center;min-width:0;overflow-x:auto;overflow-y:hidden;scroll-behavior:smooth;scrollbar-width:none;touch-action:none}
.dockstrip::-webkit-scrollbar{display:none}
/* 吃掉剩余宽度、且第一个让位：宽度不够先牺牲标签盒，绝不挤掉后面的控制钮（dsh 的 .stripFill 同义） */
.dockfill{flex:1 1 0;min-width:0}
.dockslot{display:flex;flex:none;align-items:center;justify-content:center;width:10px;height:28px}
.dockslot::before{content:'';width:0.5px;height:14px;background:var(--daluo-alias-border-l4)}
.docktab.cur+.dockslot::before,.dockslot:has(+.docktab.cur)::before{background:transparent}
.docktab{position:relative;display:flex;flex:0 1 auto;align-items:center;min-width:80px;max-width:170px;height:28px;padding:0 10px;border:0;border-radius:12px;background:transparent;color:var(--daluo-alias-label-secondary);font-family:inherit;font-size:13px;line-height:1;white-space:nowrap;cursor:pointer;touch-action:none;user-select:none}
.docktab:hover{background:var(--daluo-alias-interactive-bg-hover)}
.docktab.cur{color:var(--daluo-alias-label-primary);background:var(--daluo-alias-markdown-tag)}
.docktabtitle{display:flex;flex:1 1 auto;gap:5px;align-items:center;min-width:0;overflow:hidden;line-height:1.4}
.docktabtitle[data-clipped]{mask-image:linear-gradient(to right,black calc(100% - 16px),transparent)}
.docktab:not(.quiet):hover .docktabtitle,.docktab:not(.quiet):focus-within .docktabtitle,.docktab.cur .docktabtitle{mask-image:linear-gradient(to right,black calc(100% - 30px),transparent calc(100% - 14px))}
.dockx{position:absolute;top:4px;right:4px;display:flex;align-items:center;justify-content:center;width:20px;height:20px;padding:0;border:none;border-radius:20px;background:transparent;color:var(--daluo-alias-label-tertiary);line-height:1;cursor:pointer;opacity:0;pointer-events:none}
.docktab:hover .dockx,.docktab:focus-within .dockx,.docktab.cur .dockx{opacity:1;pointer-events:auto}
.dockx:hover{color:var(--daluo-alias-label-primary);background:var(--daluo-alias-interactive-bg-hover)}
/* 唯一且不可关的那个标签（引导页单独留着时）**是一个标签、不是一个选择**：无胶囊、无悬停底、
   标题也不给关闭钮让位（dsh 的 .tabQuiet 同义）。 */
.docktab.quiet,.docktab.quiet:hover{color:var(--daluo-alias-label-primary);background:transparent;cursor:default}
.docktab.quiet .docktabtitle{mask-image:none}
.dockadd{display:flex;flex:none;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:none;border-radius:12px;background:transparent;color:var(--daluo-alias-label-secondary);line-height:1;cursor:pointer}
.dockadd:hover{color:var(--daluo-alias-label-primary);background:var(--daluo-alias-interactive-bg-hover)}
.dockchrome{display:flex;flex:none;gap:8px;align-items:center;height:28px;margin-left:4px}
.dockpages{display:flex;flex:1;min-height:0}
.dockpage{display:flex;flex-direction:column;flex:1;min-width:0;min-height:0;--daluo-scrollbar-thumb:var(--daluo-alias-scrollbar-bg-l2);--daluo-scrollbar-thumb-hover:var(--daluo-alias-scrollbar-hover-l2)}
/* ─── 文件页 + 预览页（逐条取自 dsh FilesBody.module.css + TextPreview.module.css，2026-09-17）──
   页头 **38px 高**、'padding:0 6px 0 16px'、'border-bottom:0.5px border-l3'。
   树行：**13px 正文字体（不是等宽！）**、'line-height:1.5'、'padding:5px 10px'、'gap:6px'、'border-radius:10px'、
   悬停 'interactive-bg-hover'；缩进是**每层 18px**（dsh 用嵌套 '.level .level{padding-left:18px}'），
   图标 tertiary、目录名与文件名同色（不再把目录染成强调蓝）。
   **树与预览现在是两个页**（dsh 也是两个标签类型，点文件开一个预览标签），所以树占满整页，
   不再像以前那样给自己留 45% 去陪预览。 */
.fhead{display:flex;align-items:center;gap:4px;box-sizing:border-box;height:38px;padding:0 6px 0 16px;border-bottom:0.5px solid var(--daluo-alias-border-l3)}
/* 标题与根名**不参与挤**（flex:none + nowrap）：让位的是中间那个可伸的搜索框。
   活体实测（352px 宽的面板）：不写这两条时标题被压成两行「工作区文 / 件」、根名被压成「daluo-dock- / ws」——
   文本判据看不见这种折行（它是布局算出来的），只有截图看得见。 */
.fhead .ftitle{flex:none;white-space:nowrap;font-size:13px;color:var(--daluo-alias-label-primary)}
.fhead .fnote{flex:none;white-space:nowrap}
.ffilter{box-sizing:border-box;flex:1 1 auto;align-self:center;min-width:0;height:28px;margin:0 8px;padding:0 8px;border:0.5px solid var(--daluo-alias-border-l2);border-radius:6px;background:var(--daluo-alias-bg-layer-1);color:var(--daluo-alias-label-primary);font:var(--daluo-font-xxs-12)}
.ffilter::placeholder{color:var(--daluo-alias-label-tertiary)}
.ftree{flex:1;min-height:0;overflow:auto;padding:8px 0 8px 8px}
/* 全量搜索结果容器（与 .ftree 同一个盒位）：搜索时树让位、清空还原——两个容器是兄弟，
   树的展开态不被销毁。行是「图标 + 名字 + dim 目录前缀（右对齐）」，点文件开预览、点目录下钻。 */
.fsearch{flex:1;min-height:0;overflow:auto;padding:8px 0 8px 8px}
/* 后台任务浮层（spec/web-jobs.md）：与 appmenu 同皮；一行 = 命令 + 状态 + 用时（+ 运行中的停止钮）。 */
.taskmenu{position:fixed;z-index:13;width:min(30rem,calc(var(--ui-vw) - 2rem));max-height:22rem;overflow:auto;padding:4px;background:var(--daluo-specific-menu);border:0;border-radius:20px;--daluo-elevation-stroke-color:var(--daluo-alias-border-l1);box-shadow:var(--daluo-elevation-prominent);--daluo-scrollbar-thumb:var(--daluo-alias-scrollbar-bg-l2);--daluo-scrollbar-thumb-hover:var(--daluo-alias-scrollbar-hover-l2)}
.taskrow{display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:6px;cursor:pointer}
.taskrow:hover{background:var(--daluo-alias-interactive-bg-hover)}
.taskrow .tcmd{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:var(--daluo-font-family-code);font-size:12px;color:var(--daluo-alias-label-primary)}
.taskrow .tmeta{flex:none;font-size:12px;color:var(--daluo-alias-label-tertiary)}
.taskrow[data-state="running"] .tmeta{color:var(--daluo-alias-state-business-primary)}
.taskrow[data-state="error"] .tmeta{color:var(--daluo-alias-state-error-primary)}
.taskout{margin:0 8px 6px;padding:8px 10px;max-height:12rem;overflow:auto;border-radius:8px;background:var(--daluo-alias-markdown-code-block);font:var(--daluo-font-markdown-code-block);white-space:pre-wrap;word-break:break-word;color:var(--daluo-alias-label-secondary)}

/* 分支芯片（会话头，spec/web-git.md 的「① 顶部那条」缺口）：与 ctxchip 同皮，
   分支名长了省略（芯片不该把标题挤走）。**不是 git 仓库时不画**（假芯片是明令禁止的）。 */
.branchchip{flex:none;max-width:14rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;border:0;background:none;color:var(--daluo-alias-label-tertiary);font:inherit;font-size:13px;line-height:20px;padding:0 6px;border-radius:6px;cursor:pointer}
.branchchip:hover{background:var(--daluo-alias-interactive-bg-hover);color:var(--daluo-alias-label-primary)}
/* 计划模式指示：**不是按钮**（真状态、纯指示——退出由模型交出计划后自己走，网页里不切这个档），
   所以没有悬停底、光标也是默认；底色用 warn 档的淡色（它是一条「现在处于受限模式」的提示，不是普通元信息）。 */
.planchip{flex:none;padding:0 8px;border-radius:6px;background:color-mix(in srgb,var(--daluo-alias-state-warn-primary) 14%,transparent);color:var(--daluo-alias-state-warn-primary);cursor:default}

/* ─── 变更页 + 改动页（spec/web-git.md）──────────────────────────────────────────────────────
   列表一行 = 「状态 + 路径 + 计数」，点开进改动页（unified diff，按行的角色上色）。
   配色用现成的语义 token：新增走 success、删除走 error、hunk 头走二级墨、文件头走 caption——
   **不自己造色**（与文件类型图标那条同规矩）。 */
.gitwrap{display:flex;flex-direction:column;flex:1;min-height:0}
.ghead{display:flex;align-items:center;gap:6px;box-sizing:border-box;height:38px;padding:0 8px 0 16px;border-bottom:0.5px solid var(--daluo-alias-border-l3)}
.ghead .gbranch{flex:none;max-width:50%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;color:var(--daluo-alias-label-primary)}
.ghead .gtrack{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;color:var(--daluo-alias-label-tertiary)}
.gchanges{flex:1;min-height:0;overflow:auto;padding:8px}
.grow{display:flex;align-items:center;gap:8px;box-sizing:border-box;width:100%;padding:5px 10px;border:0;border-radius:10px;background:transparent;color:var(--daluo-alias-label-primary);font:inherit;font-size:13px;line-height:1.5;text-align:left;cursor:pointer}
.grow:hover{background:var(--daluo-alias-interactive-bg-hover)}
.grow .gstat{flex:none;width:3.2rem;color:var(--daluo-alias-label-tertiary);font-size:12px}
.grow .gpath{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.grow[data-state="added"] .gstat{color:var(--daluo-alias-state-success-primary)}
.grow[data-state="removed"] .gstat{color:var(--daluo-alias-state-error-primary)}
.grow[data-state="conflict"] .gstat{color:var(--daluo-alias-state-error-primary)}
.dhead{display:flex;align-items:center;gap:8px;box-sizing:border-box;height:38px;padding:0 16px;border-bottom:0.5px solid var(--daluo-alias-border-l3);font-size:13px}
.dhead .dpath{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--daluo-alias-label-primary)}
.dhead .dstat{flex:none;color:var(--daluo-alias-label-tertiary);font-size:12px}
.dbody{flex:1;min-height:0;overflow:auto;margin:0;padding:8px 0;background:var(--daluo-alias-markdown-code-block);font:var(--daluo-font-markdown-code-block);white-space:pre-wrap;word-break:break-word}
.dline{display:block;padding:0 10px}
.dline[data-role="add"]{color:var(--daluo-alias-state-success-primary)}
.dline[data-role="del"]{color:var(--daluo-alias-state-error-primary)}
.dline[data-role="hunk"]{color:var(--daluo-alias-state-business-primary)}
.dline[data-role="meta"]{color:var(--daluo-alias-label-caption)}

/* 终端正文的行与光标（spec/web-terminal.md 的「真终端」那一片）：
   已完结的行是一个 .tdone，**没换行的那一行**是活行 .tline-live（进度条靠回车原地重画，必须重画它）；
   光标是一个半角宽的方块 + 闪烁（prefers-reduced-motion 下不闪）。 */
.tout.tscreen{padding:6px 8px;white-space:pre}
.trow{display:block;white-space:pre}
.tcur{background:var(--daluo-alias-label-primary);color:var(--daluo-alias-bg-base);animation:tblink 1.1s steps(1,end) infinite}
@media (prefers-reduced-motion: reduce){.tcur{animation:none}}
.tdone{display:inline}
.tline-live{display:inline;white-space:pre-wrap}
.tcursor{display:inline-block;width:0.5em;height:1.05em;margin:0 1px;vertical-align:text-bottom;background:var(--daluo-alias-label-primary);animation:tblink 1.1s steps(1,end) infinite}
@keyframes tblink{0%,49%{opacity:1}50%,100%{opacity:0}}
@media (prefers-reduced-motion: reduce){.tcursor{animation:none}}

/* ─── 终端页（spec/web-terminal.md）────────────────────────────────────────────────────────
   输出是一块代码面：**圆角 12px、行高 22px、底色 markdown-code-block、代码字体**——这三个数
   逐条对 dsh 'ui-primitives/src/TerminalBlock.module.css' 的 --dsl-terminal-* 三件
   （它自己也把这三件当终端面的定义）。输入行照本页输入区那条约定：**焦点线索走边框，不画原生焦点环**。 */
.termwrap{display:flex;flex-direction:column;flex:1;min-height:0;gap:8px;padding:8px}
.thead{display:flex;align-items:center;gap:6px;flex:none;font-size:12px;color:var(--daluo-alias-label-tertiary)}
.thead .ftitle{font-size:13px;color:var(--daluo-alias-label-primary)}
.thead .tstatus{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tout{flex:1;min-height:0;overflow:auto;margin:0;padding:10px 12px;border-radius:12px;background:var(--daluo-alias-markdown-code-block);color:var(--daluo-alias-label-primary);font-family:var(--daluo-font-family-code);font-size:var(--daluo-font-markdown-code-block-font-size);line-height:22px;white-space:pre-wrap;word-break:break-word}
.tform{display:flex;align-items:center;gap:6px;flex:none}
.tprompt{flex:none;color:var(--daluo-alias-label-tertiary);font-family:var(--daluo-font-family-code);font-size:13px}
.tline{flex:1;min-width:0;height:32px;padding:0 10px;border:1px solid var(--daluo-alias-border-l1);border-radius:10px;background:var(--daluo-alias-bg-layer-1);color:var(--daluo-alias-label-primary);font-family:var(--daluo-font-family-code);font-size:13px}
.tline:focus{outline:none;border-color:var(--daluo-alias-label-tertiary)}
.tline:disabled{opacity:.5}

/* ─── 引导页（逐条对 dsh GuideBody.module.css）：一枚灰罗盘 + 注册表里每个类型一枚入口胶囊，
   居中、无标题（像浏览器起始页，门摆在那儿不用配一句话）。点一枚 = 在引导标签的位置打开那个类型
   （dsh 的 replaceTab：引导是**门**，不是常驻页）。 */
.guide{display:flex;flex-direction:column;gap:14px;align-items:center;justify-content:center;box-sizing:border-box;min-height:100%;padding:0 24px}
.guide::after{content:'';flex:0 1 10%}
.guidehero{display:flex;margin-bottom:16px;color:var(--daluo-static-neutral-200)}
:root[data-theme="dark"] .guidehero{color:var(--daluo-static-neutral-700)}
.guideentry{display:flex;gap:14px;align-items:center;box-sizing:border-box;width:380px;max-width:100%;min-height:56px;padding:14px 20px;color:var(--daluo-alias-label-primary);font:inherit;text-align:left;background:var(--daluo-alias-bg-layer-1);border:0.5px solid var(--daluo-alias-border-l4);border-radius:24px;cursor:pointer}
.guideentry:hover{background:var(--daluo-alias-interactive-bg-hover)}
.guideicon{display:flex;flex:none;align-items:center;justify-content:center;width:26px;height:26px;color:var(--daluo-alias-label-secondary)}
.guidetext{display:flex;flex-direction:column;gap:3px;min-width:0}
.guidetitle{overflow:hidden;font-size:15px;line-height:1.4;white-space:nowrap;text-overflow:ellipsis}
.guidedesc{overflow:hidden;color:var(--daluo-alias-label-caption);font-size:13px;line-height:1.4;white-space:nowrap;text-overflow:ellipsis}
.fsrow{display:flex;align-items:center;gap:6px;box-sizing:border-box;padding:5px 10px;border-radius:10px;font-size:13px;line-height:1.5;cursor:pointer}
.fsrow:hover{background:var(--daluo-alias-interactive-bg-hover)}
.fsrow.sel{background:var(--daluo-alias-interactive-bg-active)}
.fsrow .fname{flex:none;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--daluo-alias-label-primary)}
.fsrow .fspath{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:right;color:var(--daluo-alias-label-tertiary);font-size:12px}
.fview{flex:1;overflow:auto;padding:8px;min-height:0;color:var(--daluo-alias-label-primary);font-family:var(--daluo-font-family-code);font-size:var(--daluo-content-font-size-secondary);line-height:1.6}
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
.frow.other{color:var(--daluo-alias-label-tertiary);cursor:default}
.frow.other:hover{background:transparent}
.fnote,.ferr{font-size:12px;color:var(--daluo-alias-label-tertiary);padding:3px 10px}
.ferr{color:var(--daluo-alias-state-error-secondary)}
/* 正文检索命中（spec/session-search.md 呈现侧）：与「标题匹配的会话」同屏但视觉上分开，
   命中正文按 3 行截断——列表是用来「认出是哪一条」的，不是用来读完的。 */
.hithead{font-size:11px;color:var(--muted);padding:.45rem .35rem .15rem;border-top:1px solid var(--line);margin-top:.35rem}
button.hit{display:block;width:100%;text-align:left;border:0.5px solid var(--daluo-alias-border-l1);background:var(--daluo-alias-bg-layer-1);border-radius:10px;padding:.3rem .45rem;margin:.15rem 0;cursor:pointer;font-size:12px;color:var(--daluo-alias-label-primary)}
button.hit:hover{background:var(--soft)}
button.hit .hitsnip{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;white-space:pre-wrap;word-break:break-word}
button.hit .hitmeta{font:11px var(--daluo-font-family-code);color:var(--muted);margin-top:.2rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
@keyframes flashbg{from{background:var(--daluo-alias-state-warn-tertiary)}to{background:transparent}}
.flash{animation:flashbg 1.6s ease-out 1;border-radius:6px}
/* 进行中的流式气泡（spec/streaming.md 演进节决策 2）：**纯文本**（Markdown 只在最终消息上渲染——
   边收边解析会让半截语法闪烁）；最终消息一到就**替换**它（增量是最终文本的前缀，叠加会重复） */
.msg.streaming{opacity:.92;border-style:dashed}
.msg.streaming .note{margin-bottom:.25rem}
/* 推理行（逐条对 dsh 'ui-chat/src/client/chat/ReasoningRow.module.css'，2026-09-17）：
   **默认折叠成一行 24px**（标题 + 一行 13px 摘要预览，右侧 chevron），展开才是 13px/20px 正文、
   左缩进 'calc(22px + delta)'、色 'label-tertiary'。运行中整行一道 300px 扫光（2.6s ease-out，与工具行同族）。
   改前我们是个带边框的软盒子 + 11px 等宽标题——形状与 dsh 完全不同。

   **摘要改左对齐（2026-09-19，用户实测"这布局你自己看着对吗"）**：dsh 那份是 \`text-align:right\`
   （摘要吃满剩余宽度、贴右缘）。照抄之后，**宽屏下标签与摘要的间距会大到失去关联**——实测
   2560 宽时间距 ~830px（标签结束 x=570、摘要文字起点 x≈1402），1063 宽时 77px；
   于是那行读起来像"右侧那一列的东西"（而右侧正好是用户气泡），不像"这句在思考"。
   改成左对齐紧跟标签（+10px 间距）。**这是对 dsh 那一条 metric 的有意偏离**，
   \`ui-dsh-metrics.test.ts\` 里那条断言跟着改（原先钉 \`text-align:right\`），理由记在这里。 */
.think{margin:0}
.think-head{display:flex;align-items:center;gap:6px;box-sizing:border-box;width:100%;height:calc(24px + var(--daluo-content-font-delta,0px));border:0;background:none;padding:0;text-align:left;color:var(--daluo-alias-label-secondary);font-size:var(--daluo-content-font-size,14px);line-height:24px;cursor:pointer;position:relative;overflow:hidden}
.think-head .think-title{flex:none;font-weight:400}
.think-head .think-summary{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:left;padding-left:10px;font-size:var(--daluo-content-font-size-secondary);line-height:calc(20px + var(--daluo-content-font-delta-secondary));color:var(--daluo-alias-label-tertiary)}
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
.think .think-body{padding:4px 0 4px calc(22px + var(--daluo-content-font-delta,0px));font-size:var(--daluo-content-font-size-secondary,13px);line-height:calc(20px + var(--daluo-content-font-delta-secondary,0px));color:var(--daluo-alias-label-tertiary);white-space:pre-wrap;word-break:break-word;max-height:14rem;overflow:auto}
/* 回合过程折叠（对齐 dsh 的 Compact 档）：完成回合里的工具卡收进一行可展开的摘要。
   只藏卡片、**不搬节点**——顺序与气泡结构不动，展开时它们就长回原位。 */
/* 回合过程折叠 = dsh 的 Compact 档（TurnProcessNodeView.module.css 逐值，2026-09-20 决策 68）：
   这一行**不是盒子**——它是摘要行 + 底下一条 0.5px l2 的发丝线（dsh 的 .root 是 border:none +
   border-bottom:0.5px l2 且带 box-sizing:border-box，33px 里含底部 8px 的留白）；
   改前画的是 1px **虚线框** + 12px 等宽，两样都不是 dsh 的形状。文字 14px/24px、chevron 16px 左距 6px、
   收起时整行再往下留 8px（dsh 的 .root:not([data-open]) 那条）。 */
.tgroup{margin:.35rem 0}
.tgroup-head{box-sizing:border-box;display:flex;align-items:center;width:100%;min-width:0;height:33px;padding:0 0 8px;border:0;border-bottom:0.5px solid var(--daluo-alias-border-l2);background:none;color:var(--daluo-alias-label-secondary);cursor:pointer;text-align:left;font-size:14px;line-height:24px}
.tgroup[data-open="0"] .tgroup-head{margin-bottom:8px}
.tgroup-head:hover{color:var(--daluo-alias-label-primary)}
.tgroup-head .caret{flex:none;width:16px;margin-left:6px;color:var(--daluo-alias-label-tertiary)}
.tglabel{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* 设置面板：同 picker 的浮层形态（贴住头部、点外面收起、靠 hidden 开关——见顶部 [hidden] 守卫） */
/* 设置行（逐字对**活体 dsh** 的 .row/.rowText/.title/.desc，2026-09-17 第三轮）：
   padding 16px 0、gap 8px、border-bottom 0.5px（最后一行的线去掉，同 dsh 那条
   「.section > [data-slot] > :last-child{border-bottom:none}」）；文字列 gap 4px + **右留 48px**（给控件让位）；
   标题 **14/22 primary**、说明 **12/18 tertiary**。
    改前：.setrow 是 padding .32rem 0 + **1px** 线，.setlabel 是 **8.5rem 宽的 12px muted 标签**，
    说明（.fnote）挂在**控件那一侧**——三处都与上游对不上（上游说明在标题**下面**）。
    线的颜色 2026-09-20 再修一次（审计 P2#10）：上游各 section 行用 **border-l2**（活体核
    locale/LanguageRow.module.css:9 '0.5px solid var(--dsw-alias-border-l2)'），本页此前写的 l1 淡一档。 */
.setrow{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:16px 0;border-bottom:0.5px solid var(--daluo-alias-border-l2)}
.setrow:last-child{border-bottom:0}
/* 文字列**必须有下限**：.setctl 里的值是模型页那种长 URL 时，flex 会把没有下限的文字列压成
   「上/下/文/窗/口」一字一列（活体实测，改前靠 .setlabel 的固定 8.5rem 挡着才没露）。
   取 9rem = 标题最长那档仍能一行放下。控制侧 **不收缩 + 封顶 60%**：短值（danger-full 这类）保自然宽
   不换行，长值到 60% 封顶后就地换行。三条路都试过（活体各抓一次）：不设下限 ⇒ 长值把文字列挤扁；
   有下限但控制侧可收缩 ⇒ 短值被压成两行（danger-/full）；本式两处都对。 */
.settext{flex:1 1 auto;min-width:9rem;display:flex;flex-direction:column;gap:4px;padding-right:48px}
.setlabel{font-size:14px;line-height:22px;color:var(--daluo-alias-label-primary)}
.setdesc{font-size:12px;line-height:18px;color:var(--daluo-alias-label-tertiary)}
.setctl{flex:0 0 auto;display:flex;gap:.5rem;align-items:center;justify-content:flex-end;flex-wrap:wrap;min-width:0;max-width:60%}
.setctl b{font-size:13px;color:var(--daluo-alias-label-primary);overflow-wrap:anywhere}
.setctl code{font:11px var(--daluo-font-family-code);color:var(--daluo-alias-label-tertiary);word-break:break-all}
/* 分段控件（逐字对原型 SettingsRows.module.css 的 .segmented/.segment）：容器 3px 内边距 / 圆角 12 /
   bg-module-platform / gap 2；段 28px 高、圆角 9、13px secondary；选中 elevated-fill + primary + 500 + shadow-lv1。
   **改前是 1px 描边的 999px 药丸 + 12px 等宽字**——药丸语言是旧调色那套，与 dsh 的分段控件不是一回事。 */
.segbox{display:flex;gap:2px;padding:3px;border-radius:12px;background:var(--daluo-alias-bg-module-platform)}
button.seg{height:28px;padding:0 14px;border:0;border-radius:9px;background:transparent;color:var(--daluo-alias-label-secondary);font:inherit;font-size:13px;line-height:22px;cursor:pointer}
button.seg:hover{color:var(--daluo-alias-label-primary)}
button.seg[aria-pressed="true"]{background:var(--daluo-alias-button-elevated-fill);color:var(--daluo-alias-label-primary);font-weight:500;box-shadow:var(--daluo-shadow-lv1)}
/* 步进器（逐字对原型 .stepper/.stepBtn/.stepValue/.stepUnit）：32px 高 / 圆角 9 / bg-module-platform；
   步按钮 32px 宽占满高、值居中 48px 起、单位 11px tertiary。 */
.stepper{display:flex;align-items:center;height:32px;border-radius:9px;background:var(--daluo-alias-bg-module-platform)}
.stepper button{width:32px;height:100%;border:0;border-radius:9px;background:transparent;color:var(--daluo-alias-label-secondary);font-size:16px;cursor:pointer}
.stepper button:hover{background:var(--daluo-alias-interactive-bg-hover)}
.stepper .stepvalue{min-width:48px;text-align:center;font-size:13px;color:var(--daluo-alias-label-primary)}
.stepper .stepunit{margin-left:2px;margin-right:6px;font-size:11px;color:var(--daluo-alias-label-tertiary)}
/* 对话字号只挂在这里：**只影响对话内容**（侧栏/头部的密度是设计，不是偏好） */
#stream{font-size:var(--daluo-content-font-size,14px);line-height:calc(22px + var(--daluo-content-font-delta,0px))}
/* ── 消息动作行（逐条对 dsh 'ui-chat/src/client/chat/MessageIconActions.module.css' +
   'TurnUsagePanel.module.css'，2026-09-17）────────────────────────────────────────────
   行：'gap:8px'、高 'calc(28px + delta)'。**动作一律是图标**（28px 圆、6px 内边距、15px 字形、
   tertiary→secondary + interactive-bg-hover），不写字——文字留给了 tooltip 与无障碍名。
   用量/用时是**带图标的 pill**（数据库/时钟 + 标签，'padding:6px 8px'、'gap:4px'、13px/tabular-nums、
   相邻两枚 'margin-left:-6px' 读成一簇）；时间是纯文本（用户消息在图标**之前**，助手在**之后**）。 */
.actions{display:flex;align-items:center;gap:8px;height:calc(28px + var(--daluo-content-font-delta,0px))}
.actions .tstart{padding-right:12px;font-size:var(--daluo-content-font-size-secondary,13px);line-height:calc(24px + var(--daluo-content-font-delta,0px));color:var(--daluo-alias-label-tertiary);white-space:nowrap}
.actions .tend{font-size:var(--daluo-content-font-size-secondary,13px);line-height:calc(24px + var(--daluo-content-font-delta,0px));color:var(--daluo-alias-label-tertiary);white-space:nowrap}
.actions .act{display:inline-flex;align-items:center;justify-content:center;width:calc(28px + var(--daluo-content-font-delta,0px));height:calc(28px + var(--daluo-content-font-delta,0px));padding:6px;border:none;border-radius:28px;background:transparent;color:var(--daluo-alias-label-tertiary);cursor:pointer}
.actions .act svg{width:calc(15px + var(--daluo-content-font-delta,0px));height:calc(15px + var(--daluo-content-font-delta,0px))}
/* 反馈态（「已复制」）：临时从 28px 圆钮变成能放下三个字的小药丸——**不撑破动作行**，
   宽度随文字走（不加 transition：一闪而过的东西不该有动画尾巴）。 */
.actions .act.saying{width:auto;min-width:calc(28px + var(--daluo-content-font-delta,0px));padding:0 8px}
/* 反馈态把图标收起来（**必须走 CSS**：SVGElement 没有 hidden 的 IDL 属性，svg.hidden = true 不生效） */
.actions .act.saying svg{display:none}
.actions .act .actsay{font-size:var(--daluo-content-font-size-secondary,13px);line-height:calc(24px + var(--daluo-content-font-delta,0px));white-space:nowrap}
/* 悬停/按下/键盘焦点**三态都要有反馈**（2026-09-18 用户实测「点击没有反馈」——
   原来只有 :hover，鼠标点下去、键盘 Tab 过去都一样没动静）。按下走 interactive-bg-active，
   焦点环用 label-secondary（与全页焦点环同一档）。 */
.actions .act:hover{background:var(--daluo-alias-interactive-bg-hover);color:var(--daluo-alias-label-secondary)}
.actions .act:active{background:var(--daluo-alias-interactive-bg-active);color:var(--daluo-alias-label-primary)}
.actions .act:focus-visible{outline:2px solid var(--daluo-alias-label-secondary);outline-offset:2px}
.actions .pill{display:inline-flex;align-items:center;gap:4px;min-width:0;height:calc(28px + var(--daluo-content-font-delta,0px));padding:6px 8px;border:none;border-radius:28px;background:transparent;color:var(--daluo-alias-label-tertiary);font-size:var(--daluo-content-font-size-secondary,13px);font-variant-numeric:tabular-nums;line-height:calc(24px + var(--daluo-content-font-delta,0px));white-space:nowrap}
.actions .pill svg{width:calc(15px + var(--daluo-content-font-delta,0px));height:calc(15px + var(--daluo-content-font-delta,0px));flex:none}
.actions .pill+.pill{margin-left:-6px}
.actions .plabel{min-width:0;overflow:hidden;text-overflow:ellipsis}
/* 只有**最新一回合**的动作行常显；更早的那些悬停/聚焦才现（dsh '[data-actions-reveal=hover]'：
   长会话里每行都挂一串图标会淹掉正文）。opacity 而不是 display——布局不跳。
   触屏（无 hover）保底全显，与 dsh 同一条 @media 门。 */
@media (hover: hover){
  .actions[data-reveal="hover"]{opacity:0;transition:opacity 80ms ease}
  .msg:hover .actions[data-reveal="hover"],.msg:focus-within .actions[data-reveal="hover"]{opacity:1}
  .msg.user:has(~ .msg.user) .actions{opacity:0;transition:opacity 80ms ease}
  .msg.user:has(~ .msg.user):hover .actions,.msg.user:has(~ .msg.user):focus-within .actions{opacity:1}
}
.ferr{color:var(--danger)}
/* 路径行：**目录 dimmed + 文件名亮**（dsh TextPreview 的 pathDirectory/pathName 两色），12px、右侧省略 */
.fview .fpath2{display:flex;font-size:12px;margin:0 12px 8px 0;overflow:hidden;white-space:nowrap;mask-image:linear-gradient(to right, transparent, black 28px)}
.fview .fpath2 .fpdir{color:var(--daluo-alias-label-tertiary)}
.fview .fpath2 .fpname{color:var(--daluo-alias-label-primary)}
/* 预览体：**不是一张带框的盒子**——预览区本身就是正文（dsh '.textDocument' 只有 8px 内边距、
   行内 'padding:0 10px'，字体 mono + 1.6 行高由 .fview 给）。 */
.fview pre.ftext{margin:0;max-height:none;border:0;border-radius:0;padding:0;white-space:pre;overflow:visible;font:inherit}
/* 逐行渲染（dsh TextPreview 的 .line/.lineTarget）：行内 10px 缩进在**每一行**上（不是整块），
   目标行（从工具行「看文件」跳过来时带的行号）给一层 interactive-bg-hover 底。 */
.fview .fline{display:block;padding:0 10px}
/* ── 变更条（逐条对 dsh 'ui-sidebar-documentpreview/src/client/TextPreview.module.css' 的
   .changed / .action，2026-09-17）：announce 不 apply——读者手里那份不动，重不重载由他点。 */
.fchanged{display:flex;flex:0 0 auto;gap:10px;align-items:center;margin:0;padding:6px 10px;color:var(--daluo-alias-label-secondary);font-size:12px;background:var(--daluo-alias-bg-layer-2);border-bottom:0.5px solid var(--daluo-alias-border-l1)}
.fchanged span:first-child{flex:1;min-width:0}
.fchanged .action{flex:none;padding:4px 10px;color:var(--daluo-alias-label-primary);font-size:var(--daluo-content-font-size-secondary,13px);white-space:normal;background:var(--daluo-alias-bg-layer-2);border:0.5px solid var(--daluo-alias-border-l2);border-radius:6px;cursor:pointer}
.fchanged .action:hover{background:var(--daluo-alias-bg-layer-3)}
.fview .fline.target{background:var(--daluo-alias-interactive-bg-hover)}
/* 暗色：一套 token 覆盖即可换肤（主题接缝只覆盖 token——见 theme.ts 的安全边界） */
/* 暗色**不再需要单独的短名覆盖**：上面那套 token 自己带 :root[data-theme="dark"] 块，
   短名只是别名 ⇒ 主题一翻，别名跟着翻（这就是有 token 层与没有的区别）。 */
body{background:var(--daluo-alias-bg-base)}
`
