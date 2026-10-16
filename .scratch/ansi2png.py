#!/usr/bin/env python3
"""ANSI 帧 → PNG（scratch，只为**看**，不进仓库判据）。

为什么要逐字节回放：ink 在 alt screen 里只重画**变化的行**（末帧是 diff，不是整屏——实测一轮之后
末帧只剩 ~1.3KB）。要判断版式必须把整条流按光标/擦除语义回放成一张字符网格。

**回放器本身踩过的坑（改它之前先读）**：`\x1b[<n>E`（CNL，下移一行）是 ink 给**没变的行**发的
（`log-update.js` 的 `cursorNextLine`）——不认它，后面每一行都会落在上一行上，假的「两行粘成一行」
就出来了；`\x1b[2K` 是**整行**擦除（ink 的 `eraseLine`），光标未必在行首。

用法：python3 .scratch/ansi2png.py <capture.stream> <out.png> [cols] [rows]
（**喂 `<capture>.stream`**：`tui-shot.mjs` 把整流写在那里；`.ansi` 是末帧、只是快查用。）
"""
import re
import sys
import unicodedata
from PIL import Image, ImageDraw, ImageFont

COLS = int(sys.argv[3]) if len(sys.argv) > 3 else 100
ROWS = int(sys.argv[4]) if len(sys.argv) > 4 else 32

# 16 色（深色终端观感；调过黑底对比度，别用纯饱和色）
PALETTE = [
    (0x1b, 0x1d, 0x23), (0xff, 0x5c, 0x57), (0x5a, 0xda, 0x8a), (0xe5, 0xc0, 0x7b),
    (0x6a, 0x9f, 0xff), (0xc5, 0x8a, 0xf9), (0x39, 0xc5, 0xcf), (0xd6, 0xd6, 0xd6),
    (0x66, 0x6a, 0x75), (0xff, 0x7b, 0x72), (0x8b, 0xe2, 0xa8), (0xf0, 0xd0, 0x8a),
    (0x9a, 0xbb, 0xff), (0xd8, 0xa8, 0xff), (0x6f, 0xdd, 0xe4), (0xf2, 0xf2, 0xf2),
]
BG = (0x10, 0x12, 0x17)
FG = (0xd6, 0xd6, 0xd6)


class Cell:
    __slots__ = ('ch', 'fg', 'bold', 'dim', 'inv', 'wide')

    def __init__(self):
        self.ch, self.fg, self.bold, self.dim, self.inv, self.wide = ' ', 7, False, False, False, False


class Screen:
    def __init__(self, cols, rows):
        self.cols, self.rows = cols, rows
        self.grid = [[Cell() for _ in range(cols)] for _ in range(rows)]
        self.r = self.c = 0
        self.fg, self.bold, self.dim, self.inv = 7, False, False, False

    def clear(self):
        self.grid = [[Cell() for _ in range(self.cols)] for _ in range(self.rows)]
        self.r = self.c = 0

    def _put(self, ch):
        wide = unicodedata.east_asian_width(ch) in ('W', 'F')
        if self.c >= self.cols:
            self.c = 0
            self.r = min(self.rows - 1, self.r + 1)
        cell = self.grid[self.r][self.c]
        cell.ch, cell.fg, cell.bold, cell.dim, cell.inv, cell.wide = ch, self.fg, self.bold, self.dim, self.inv, wide
        self.c += 1
        if wide and self.c < self.cols:
            nxt = self.grid[self.r][self.c]
            nxt.ch, nxt.wide = '', True  # 占位（宽字的右半）
            self.c += 1

    def feed(self, data):
        i, n = 0, len(data)
        while i < n:
            ch = data[i]
            if ch == '\x1b':
                m = re.match(r'\x1b\[([0-9;?]*)([A-Za-z])', data[i:])
                if not m:
                    i += 1
                    continue
                args, cmd = m.group(1), m.group(2)
                i += m.end()
                nums = [int(x) for x in args.replace('?', '').split(';') if x != ''] or [0]
                if cmd == 'm':
                    self._sgr(nums)
                elif cmd in 'Hf':
                    self.r = min(self.rows - 1, max(0, (nums[0] or 1) - 1))
                    self.c = min(self.cols - 1, max(0, (nums[1] if len(nums) > 1 else 1) - 1))
                elif cmd == 'A':
                    self.r = max(0, self.r - (nums[0] or 1))
                elif cmd == 'B':
                    self.r = min(self.rows - 1, self.r + (nums[0] or 1))
                elif cmd == 'C':
                    self.c = min(self.cols - 1, self.c + (nums[0] or 1))
                elif cmd == 'D':
                    self.c = max(0, self.c - (nums[0] or 1))
                elif cmd == 'G':
                    self.c = min(self.cols - 1, max(0, (nums[0] or 1) - 1))
                elif cmd == 'E':
                    # CNL（下移一行、归首列）：ink 对**没变的行**就发这一条（`log-update.js`
                    # 的 `cursorNextLine`）——不认它，后面每一行都会落在上一行上，看着像
                    # 「两行粘在一起」「条目凭空少了一条」。本轮就是被这个假象误导过一次。
                    self.c = 0
                    self.r = min(self.rows - 1, self.r + (nums[0] or 1))
                elif cmd == 'F':
                    self.c = 0
                    self.r = max(0, self.r - (nums[0] or 1))
                elif cmd == 'K':
                    # 0 = 光标到行尾；1 = 行首到光标；2 = **整行**（ink 的 `eraseLine` 用的就是 2，
                    # 它的光标此刻未必在行首）
                    if nums[0] == 2:
                        起, 止 = 0, self.cols
                    elif nums[0] == 1:
                        起, 止 = 0, self.c + 1
                    else:
                        起, 止 = self.c, self.cols
                    for cc in range(起, 止):
                        self.grid[self.r][cc] = Cell()
                elif cmd == 'J':
                    for rr in range(self.r, self.rows):
                        for cc in range(self.cols):
                            self.grid[rr][cc] = Cell()
                elif cmd == 'h' and args.startswith('?1049'):
                    self.clear()
                continue
            if ch == '\r':
                self.c = 0
            elif ch == '\n':
                # **LF 就是 CR+LF**：ink 只写 `\n`，靠 pty 的 `ONLCR` 由终端翻成回车换行
                # （实测帧 `"  │ LINE-1\n  │ LINE-2\n"`——若按「下移一行、列号不变」回放，
                # 就会逐行向右累积漂移，整张网格全错位）。
                self.c = 0
                self.r = min(self.rows - 1, self.r + 1)
            elif ch == '\b':
                self.c = max(0, self.c - 1)
            elif ch == '\t':
                self.c = min(self.cols - 1, (self.c // 8 + 1) * 8)
            elif ord(ch) >= 32:
                self._put(ch)
            i += 1

    def _sgr(self, nums):
        i = 0
        while i < len(nums):
            v = nums[i]
            if v == 0:
                self.fg, self.bold, self.dim, self.inv = 7, False, False, False
            elif v == 1:
                self.bold = True
            elif v == 2:
                self.dim = True
            elif v in (22,):
                self.bold = self.dim = False
            elif v == 7:
                self.inv = True
            elif v == 27:
                self.inv = False
            elif 30 <= v <= 37:
                self.fg = v - 30
            elif v == 39:
                self.fg = 7
            elif 90 <= v <= 97:
                self.fg = v - 90 + 8
            elif v == 38 and i + 1 < len(nums):
                if nums[i + 1] == 5 and i + 2 < len(nums):
                    self.fg = nums[i + 2] % 16
                    i += 2
                elif nums[i + 1] == 2 and i + 4 < len(nums):
                    self.fg = 7
                    i += 4
            i += 1


def color_of(cell, default):
    if cell.fg >= 8:  # bright
        base = PALETTE[cell.fg - 8]
        return tuple(min(255, x + 28) for x in base)
    return default if cell.fg == 7 else PALETTE[cell.fg]


def main():
    raw = open(sys.argv[1], encoding='utf8', errors='replace').read()
    scr = Screen(COLS, ROWS)
    scr.feed(raw)
    ascii_font = ImageFont.truetype('/System/Library/Fonts/Menlo.ttc', 15)
    cjk_font = ImageFont.truetype('/System/Library/Fonts/Hiragino Sans GB.ttc', 14)
    cw = int(round(ascii_font.getlength('M')))
    chh = 20
    img = Image.new('RGB', (cw * COLS, chh * ROWS), BG)
    d = ImageDraw.Draw(img)
    for r in range(ROWS):
        for c in range(COLS):
            cell = scr.grid[r][c]
            if cell.ch in ('', ' '):
                continue
            wide = unicodedata.east_asian_width(cell.ch) in ('W', 'F')
            fg = color_of(cell, FG)
            if cell.dim:
                fg = tuple(int(x * 0.55) for x in fg)
            bg = None
            if cell.inv:
                fg, bg = BG, fg
            x, y = c * cw, r * chh + 2
            if bg is not None:
                d.rectangle([x, y - 1, x + (cw * (2 if wide else 1)) - 1, y + chh - 4], fill=bg)
            d.text((x, y), cell.ch, font=(cjk_font if wide else ascii_font), fill=fg)
    img.save(sys.argv[2])
    with open(sys.argv[2] + '.grid.txt', 'w', encoding='utf8') as f:
        for r in range(ROWS):
            # 宽字的右半格是占位（ch == ''），导出时**跳过**——它只为渲染 PNG 占位，
            # 放进文本里会凭空多出一个空格、把行宽算错。
            行 = ''.join(
                (' ' if scr.grid[r][c].ch == '' and not scr.grid[r][c].wide else scr.grid[r][c].ch)
                for c in range(COLS)
            )
            f.write(行.rstrip() + '\n')
    print(f'✓ {sys.argv[2]}（{img.width}×{img.height}）')


main()
