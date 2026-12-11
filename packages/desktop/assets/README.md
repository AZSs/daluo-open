# 桌面端图标

- 源：TUI 首屏的「层天」品牌图形（`packages/cli/src/tui/welcome.ts` 的 `图形` 六行；
  Web 端 `packages/web/src/components/EmptyView.tsx` 是同一份）。**不是位图**——这里按那六行的
  几何（两个圆角箱体 + 顶上一颗星 + 箱内 `· / ◆ / ✦`）重绘成 1024 图标。
- 产物：`icon.png`（1024，透明画布 + 黑色圆角底 + 青色标记）、`icon.icns`（16–1024 全尺寸）。
- 托盘：`trayTemplate.png`（18×18）与 `trayTemplate@2x.png`（36×36），**透明底 + 单色 alpha 遮罩**；
  macOS 菜单栏会按明暗自动反色。不能拿 `icon.png` 当模板——它有整块黑底，会被遮罩成白方块。
- 用法：dev 态 `app.dock.setIcon(icon.png)`；打包态覆盖 `Contents/Resources/electron.icns`
  （`Info.plist` 的 `CFBundleIconFile` 指向它）。

## 约定

- 线稿灰 `#969ba2`、标记青 `#5ad6ea`、底 `#000`——与 TUI/Web 首屏同一套色。
- 图形是横向的（13×6 字符格），所以图标上下留黑是**有意**的：缩到 16px 时横向两箱仍分得开。

## 改图形时

以 `welcome.ts` 的 `图形` 为准同步改：①这里的生成脚本；②`packages/desktop/src/splash.html`
的 `<pre class="mark">`；③Web `EmptyView.tsx` 的 `empty-mark`。三处任一先改都会让品牌标记分叉。
