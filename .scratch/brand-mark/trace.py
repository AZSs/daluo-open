#!/usr/bin/env python3
"""把选定的位图标记描成单色矢量（cv2 轮廓 → 平滑三次贝塞尔 → SVG path）。

自证：跑完必须打印「外轮廓数 / 孔洞数 / 各孔洞面积 / 保留与丢弃的孔」，
否则「描出来了」只是一句话。用法：
  python3 trace.py <位图> [--drop-holes-below N] [--keep-highlight]
"""
import argparse
import sys

import cv2
import numpy as np


def catmull_to_bezier(pts, closed=True):
    """把点列转成三次贝塞尔段（Catmull-Rom → Bezier）。返回 [(c1,c2,p), ...]。"""
    n = len(pts)
    if n < 3:
        return []
    segs = []
    for i in range(n if closed else n - 1):
        p0 = np.array(pts[(i - 1) % n], dtype=float)
        p1 = np.array(pts[i], dtype=float)
        p2 = np.array(pts[(i + 1) % n], dtype=float)
        p3 = np.array(pts[(i + 2) % n], dtype=float)
        c1 = p1 + (p2 - p0) / 6.0
        c2 = p2 - (p3 - p1) / 6.0
        segs.append((c1, c2, p2))
    return segs


def contour_to_path(contour, mapxy, eps, prec=2):
    approx = cv2.approxPolyDP(contour.reshape(-1, 1, 2), eps, True).reshape(-1, 2)
    if len(approx) < 3:
        return ''
    pts = []
    for x, y in approx:
        tx, ty = mapxy(float(x), float(y))
        pts.append((round(tx, prec), round(ty, prec)))
    d = 'M{},{}'.format(pts[0][0], pts[0][1])
    for c1, c2, p in catmull_to_bezier(pts):
        d += 'C{},{},{},{},{},{}'.format(
            round(c1[0], prec), round(c1[1], prec),
            round(c2[0], prec), round(c2[1], prec),
            round(p[0], prec), round(p[1], prec))
    return d + 'Z'


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('src')
    ap.add_argument('--box', type=float, default=32.0, help='目标画板边长')
    ap.add_argument('--margin', type=float, default=1.6, help='画板内留白')
    ap.add_argument('--eps', type=float, default=2.0, help='多边形简化容差（源图像素）')
    ap.add_argument('--min-hole', type=float, default=60.0, help='小于此面积的孔洞按噪点填充')
    ap.add_argument('--keep-highlight', action='store_true', help='保留珠上的高光（默认填掉）')
    args = ap.parse_args()

    raw = cv2.imread(args.src, cv2.IMREAD_UNCHANGED)
    if raw is None:
        sys.exit('读不到位图：' + args.src)
    h, w = raw.shape[:2]
    # 掩膜：**有 alpha 就用 alpha**（透明底图若按灰度二值化，透明区的黑会被当成形状——
    # 这正是第一版把包围盒算成整张图的原因）；无 alpha 才退回灰度阈值。
    if raw.ndim == 3 and raw.shape[2] == 4:
        alpha = raw[:, :, 3]
        bgr = raw[:, :, :3].astype(np.float32)
        luma = (0.114 * bgr[:, :, 0] + 0.587 * bgr[:, :, 1] + 0.299 * bgr[:, :, 2])
        bw = (((alpha >= 128) & (luma < 128)) * 255).astype(np.uint8)
        print('有 alpha 通道：掩膜 = 不透明 且 深色（珠上高光是浅色 ⇒ 自动成为孔洞）')
    else:
        gray = raw if raw.ndim == 2 else cv2.cvtColor(raw, cv2.COLOR_BGR2GRAY)
        _, bw = cv2.threshold(gray, 128, 255, cv2.THRESH_BINARY_INV)
        print('无 alpha 通道：按灰度阈值二值化')
    fg = int((bw > 0).sum())
    print('源图 {}x{}，形状像素 {} ({:.1f}%)'.format(w, h, fg, 100.0 * fg / (w * h)))

    contours, hierarchy = cv2.findContours(bw, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_NONE)
    if hierarchy is None:
        sys.exit('没找到轮廓——二值化阈值可能不对')
    hierarchy = hierarchy[0]
    outers, holes = [], []
    for i, c in enumerate(contours):
        area = cv2.contourArea(c)
        if hierarchy[i][3] == -1:
            outers.append((area, c))
        else:
            holes.append((area, c))
    outers.sort(key=lambda t: -t[0])
    holes.sort(key=lambda t: -t[0])
    print('外轮廓 {} 个（最大面积 {:.0f}），孔洞 {} 个'.format(
        len(outers), outers[0][0] if outers else 0, len(holes)))
    for area, _ in holes:
        keep = area >= args.min_hole or args.keep_highlight
        print('  孔洞面积 {:8.0f} → {}'.format(area, '保留' if keep else '填掉(噪点)'))

    kept = [c for a, c in outers if a > 20]
    kept_holes = [c for a, c in holes if a >= args.min_hole or args.keep_highlight]
    if not kept:
        sys.exit('外轮廓全被面积下限滤掉了——下限设错了')

    all_pts = np.vstack([c.reshape(-1, 2) for c in kept])
    x0, y0 = all_pts[:, 0].min(), all_pts[:, 1].min()
    x1, y1 = all_pts[:, 0].max(), all_pts[:, 1].max()
    bw_, bh_ = float(x1 - x0), float(y1 - y0)
    inner = args.box - 2 * args.margin
    longs = max(bw_, bh_)
    scale = inner / longs
    # 在**目标坐标系**里做居中：长边占满 [margin, box-margin]，短边按差值一半居中
    padx = args.margin + (longs - bw_) * scale / 2.0
    pady = args.margin + (longs - bh_) * scale / 2.0

    def mapxy(x, y):
        return (x - x0) * scale + padx, (y - y0) * scale + pady

    print('形状包围盒 {}x{} px → 画板 {:.0f}，缩放 {:.5f}，宽高比 {:.2f}:1，落位 x {:.2f}..{:.2f} y {:.2f}..{:.2f}'.format(
        int(bw_), int(bh_), args.box, scale, bw_ / bh_,
        padx, padx + bw_ * scale, pady, pady + bh_ * scale))

    paths = [contour_to_path(c, mapxy, args.eps) for c in kept + kept_holes]
    paths = [p for p in paths if p]
    d = ' '.join(paths)
    nodes = d.count('C') + d.count('M')
    print('输出 path：{} 段，{} 个节点，{} 字符'.format(len(paths), nodes, len(d)))
    with open('traced.path', 'w') as fh:
        fh.write(d)
    print('已写 traced.path')


if __name__ == '__main__':
    main()
