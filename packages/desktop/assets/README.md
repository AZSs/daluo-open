# 桌面端图标

- 源：`.scratch/brand-mark/ref.png`（**RGBA 透明底**，黑色祥云 + 明珠）。
- 产物：`icon.png`（1024，透明画布 + 圆角白底 + 居中云纹）、`icon.icns`（16–1024 全尺寸）。
- 用法：dev 态 `app.dock.setIcon(icon.png)`；打包态覆盖 `Contents/Resources/electron.icns`
  （`Info.plist` 的 `CFBundleIconFile` 指向它）。

## 重新生成

需要 Pillow（本仓 office 运行时有）与 macOS 的 `iconutil`。核心一步：

```python
from PIL import Image, ImageDraw

src = Image.open('.scratch/brand-mark/ref.png').convert('RGBA')
mask = src.getchannel('A')          # 关键：用 alpha 通道，不能按亮度取（透明底 RGB 全 0）
bbox = mask.getbbox()
mark = Image.new('RGBA', mask.crop(bbox).size, (17, 17, 20, 255))
mark.putalpha(mask.crop(bbox))

canvas = Image.new('RGBA', (1024, 1024), (0, 0, 0, 0))
ImageDraw.Draw(canvas).rounded_rectangle([100, 100, 924, 924], radius=200, fill=(250, 249, 246, 255))
mark = mark.resize((620, int(mark.height * 620 / mark.width)), Image.LANCZOS)
canvas.alpha_composite(mark, ((1024 - mark.width) // 2, (1024 - mark.height) // 2 - 8))
canvas.save('packages/desktop/assets/icon.png')
```

再按 16/32/128/256/512（各含 `@2x`）导出 iconset，最后：

```bash
iconutil -c icns <iconset 目录> -o packages/desktop/assets/icon.icns
```

> 坑（2026-11-27 实际踩过）：按亮度做遮罩会得到**整块黑底**——参考图的背景是透明（alpha=0）而不是白色。
