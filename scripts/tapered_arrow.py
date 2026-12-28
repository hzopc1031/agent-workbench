#!/usr/bin/env python3
"""在图片上绘制渐细箭头、椭圆圈、文字说明和局部马赛克。

用法示例：
    python tapered_arrow.py 原图.png 标注后.png --arrow 900,120,300,520
    python tapered_arrow.py 原图.png 标注后.png
        --arrow 900,120,300,520 --arrow 760,420,340,560 --color "#FA5252"
    python tapered_arrow.py 原图.png 标注后.png --circle 640,360,80
    python tapered_arrow.py 原图.png 标注后.png --circle 640,360,120,70 --circle-width 6
    python tapered_arrow.py 原图.png 标注后.png --rect 120,300,760,520,24 --circle-width 6
    python tapered_arrow.py 原图.png 标注后.png --mosaic 370,831,513,853,16
    python tapered_arrow.py 原图.png 标注后.png --text "310,570,点击这里" --text-size 30
    python tapered_arrow.py 原图.png 标注后.png --text "310,570,点击这里" --text-color "#C62828"

--arrow 格式：x1,y1,x2,y2[,bend]
    x1,y1 = 箭尾（细的一端）
    x2,y2 = 箭尖（指向的目标）
    bend  = 可选，弯曲程度；0 为直线，正负表示向两侧弯，一般 0.1~0.35

--circle 格式：cx,cy,r 或 cx,cy,rx,ry
    cx,cy = 椭圆中心；r 为半径；rx,ry 为横向/纵向半径（可画椭圆圈）
    只画空心轮廓，宽度用 --circle-width 调整

--rect 格式：x0,y0,x1,y2[,radius]
    x0,y0 = 左上角；x1,y1 = 右下角；画空心圆角方框，radius 为圆角半径（默认 0）
    方形大目标（二维码、整张卡片）用它，椭圆圈方图会切角；宽度同样用 --circle-width 调整

--mosaic 格式：x1,y1,x2,y2[,block]
    左上角和右下角的原图像素坐标（不含右下边界），方块边长默认约 16 像素
    可重复指定多个区域，也可和箭头、椭圆圈一起使用

--text 格式：x,y,说明文字
    x,y = 文字说明框的左上角，默认字号 30 像素，默认字体为微软雅黑粗体
    可重复使用，--text-size 调字号，--font 可指定支持中文的字体文件
    --text-color 可指定说明文字颜色，默认 #182439

默认粗细会按箭头长度自动计算（接近你给的那张 #FA5252 截图的风格）；
也可以手动指定 --tail-width / --base-width / --head-width / --head-length / --notch。
高级用法：--spec arrows.json，格式见下。
"""
from __future__ import annotations

import argparse
import json
import math
import sys
from dataclasses import dataclass, replace
from typing import Iterable, Sequence

from PIL import Image, ImageColor, ImageDraw, ImageFont

Point = tuple[float, float]
PixelBox = tuple[int, int, int, int]


@dataclass(frozen=True)
class Style:
    tail_width: float | None = None   # 箭尾处的杆宽（总宽）
    base_width: float | None = None   # 箭头前杆宽（总宽）
    head_width: float | None = None   # 箭头两侧倒钩之间的总宽
    head_length: float | None = None  # 箭尖到倒钩连线的长度
    notch: float = 0.62               # 箭头内凹深度：0~1，越小箭尖后的 V 形缺口越深
    bend: float = 0.0                 # 弯曲程度，0 为直线
    color: str = "#FA5252"
    opacity: float = 1.0


@dataclass(frozen=True)
class Arrow:
    tail: Point
    tip: Point
    style: Style


@dataclass(frozen=True)
class Circle:
    center: Point
    rx: float
    ry: float
    style: Style
    stroke_width: float | None = None


def parse_arrow_arg(value: str, style: Style) -> Arrow:
    parts = [p.strip() for p in value.split(",")]
    if len(parts) not in (4, 5):
        raise argparse.ArgumentTypeError(
            "--arrow 需要 x1,y1,x2,y2 或 x1,y1,x2,y2,bend")
    try:
        x1, y1, x2, y2 = (float(v) for v in parts[:4])
        bend = float(parts[4]) if len(parts) == 5 else style.bend
    except ValueError as exc:
        raise argparse.ArgumentTypeError(f"--arrow 不是合法数字: {value}") from exc
    return Arrow((x1, y1), (x2, y2), replace(style, bend=bend))


def parse_circle_arg(value: str, style: Style) -> Circle:
    parts = [p.strip() for p in value.split(",")]
    if len(parts) not in (3, 4):
        raise argparse.ArgumentTypeError(
            "--circle 需要 cx,cy,r 或 cx,cy,rx,ry")
    try:
        cx, cy, rx = (float(v) for v in parts[:3])
        ry = float(parts[3]) if len(parts) == 4 else rx
    except ValueError as exc:
        raise argparse.ArgumentTypeError(f"--circle 不是合法数字: {value}") from exc
    if rx <= 0 or ry <= 0:
        raise argparse.ArgumentTypeError("--circle 半径必须大于 0")
    return Circle((cx, cy), rx, ry, style)


@dataclass(frozen=True)
class Rect:
    box: tuple[float, float, float, float]   # x0, y0, x1, y1
    radius: float
    style: Style
    stroke_width: float | None = None


def parse_rect_arg(value: str, style: Style) -> Rect:
    parts = [p.strip() for p in value.split(",")]
    if len(parts) not in (4, 5):
        raise argparse.ArgumentTypeError("--rect 需要 x0,y0,x1,y2 或 x0,y0,x1,y2,radius")
    try:
        x0, y0, x1, y1 = (float(v) for v in parts[:4])
        radius = float(parts[4]) if len(parts) == 5 else 0.0
    except ValueError as exc:
        raise argparse.ArgumentTypeError(f"--rect 不是合法数字: {value}") from exc
    if x1 <= x0 or y1 <= y0:
        raise argparse.ArgumentTypeError("--rect 右下角必须在左上角的右下方")
    return Rect((x0, y0, x1, y1), radius, style)


def parse_mosaic_arg(value: str) -> tuple[PixelBox, int]:
    parts = value.split(",")
    if len(parts) not in (4, 5):
        raise argparse.ArgumentTypeError("需要 x1,y1,x2,y2 或 x1,y1,x2,y2,block")
    try:
        x1, y1, x2, y2 = (int(part) for part in parts[:4])
        block = int(parts[4]) if len(parts) == 5 else 16
    except ValueError as exc:
        raise argparse.ArgumentTypeError("坐标和方块边长必须是整数") from exc
    if not (0 <= x1 < x2 and 0 <= y1 < y2):
        raise argparse.ArgumentTypeError("需要非负坐标，且左上角在右下角的左上方")
    if block < 2:
        raise argparse.ArgumentTypeError("方块边长至少为 2 像素")
    return (x1, y1, x2, y2), block


def parse_text_arg(value: str) -> tuple[int, int, str]:
    try:
        x_arg, y_arg, text = value.split(",", 2)
        x, y = int(x_arg), int(y_arg)
    except ValueError as exc:
        raise argparse.ArgumentTypeError("需要 x,y,说明文字，坐标必须是整数") from exc
    if x < 0 or y < 0 or not text.strip():
        raise argparse.ArgumentTypeError("坐标必须非负，说明文字不能为空")
    return x, y, text


def load_spec(path: str, style: Style) -> list[Arrow]:
    """JSON 可为对象列表；每个对象可覆盖颜色、粗细等字段。"""
    with open(path, "r", encoding="utf-8-sig") as fh:
        raw = json.load(fh)
    if isinstance(raw, dict):
        raw = [raw]
    arrows: list[Arrow] = []
    for item in raw:
        s = replace(style)
        for key in ("tail_width", "base_width", "head_width", "head_length",
                    "notch", "bend", "color", "opacity"):
            if key in item:
                s = replace(s, **{key: item[key]})
        tail = item.get("tail")
        tip = item.get("tip")
        if tail is None or tip is None:
            raise ValueError("JSON 每条箭头都要有 tail 和 tip")
        arrows.append(Arrow((float(tail[0]), float(tail[1])),
                            (float(tip[0]), float(tip[1])), s))
    return arrows


def _add(a: Point, b: Point) -> Point:
    return (a[0] + b[0], a[1] + b[1])


def _sub(a: Point, b: Point) -> Point:
    return (a[0] - b[0], a[1] - b[1])


def _mul(a: Point, k: float) -> Point:
    return (a[0] * k, a[1] * k)


def _norm(a: Point) -> Point:
    length = math.hypot(a[0], a[1])
    if length == 0:
        raise ValueError("箭尾和箭尖不能重合")
    return (a[0] / length, a[1] / length)


def _perp(a: Point) -> Point:
    return (-a[1], a[0])


def _mid(a: Point, b: Point) -> Point:
    return ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)


def _quad(p0: Point, pc: Point, p1: Point, t: float) -> Point:
    u = 1.0 - t
    return (u * u * p0[0] + 2 * u * t * pc[0] + t * t * p1[0],
            u * u * p0[1] + 2 * u * t * pc[1] + t * t * p1[1])


def _quad_deriv(p0: Point, pc: Point, p1: Point, t: float) -> Point:
    u = 1.0 - t
    return (2 * u * (pc[0] - p0[0]) + 2 * t * (p1[0] - pc[0]),
            2 * u * (pc[1] - p0[1]) + 2 * t * (p1[1] - pc[1]))


def _arc_table(p0: Point, pc: Point, p1: Point, steps: int) -> tuple[list[float], list[float]]:
    ts = [i / steps for i in range(steps + 1)]
    lens = [0.0]
    prev = p0
    for t in ts[1:]:
        cur = _quad(p0, pc, p1, t)
        lens.append(lens[-1] + math.hypot(cur[0] - prev[0], cur[1] - prev[1]))
        prev = cur
    return ts, lens


def _t_for_length(ts: list[float], lens: list[float], target: float) -> float:
    if target <= 0:
        return 0.0
    if target >= lens[-1]:
        return 1.0
    lo, hi = 0, len(lens) - 1
    while hi - lo > 1:
        mid = (lo + hi) // 2
        if lens[mid] <= target:
            lo = mid
        else:
            hi = mid
    span = lens[hi] - lens[lo]
    frac = (target - lens[lo]) / span if span else 0.0
    return ts[lo] + (ts[hi] - ts[lo]) * frac


def _resolved(style: Style, chord: float) -> dict[str, float]:
    """未指定时按箭头长度自动取比例，接近参考截图的 2 : 7 : 22 : 28 感觉。"""
    tail_width = style.tail_width if style.tail_width is not None else max(1.5, chord * 0.012)
    base_width = style.base_width if style.base_width is not None else max(3.0, chord * 0.048)
    head_width = style.head_width if style.head_width is not None else max(10.0, chord * 0.16)
    head_length = style.head_length if style.head_length is not None else max(12.0, chord * 0.17)
    notch = min(max(style.notch, 0.05), 0.98)
    tail_width = max(0.0, tail_width)
    base_width = max(tail_width, base_width)
    head_width = max(base_width * 1.2, head_width)
    head_length = max(4.0, head_length)
    return {
        "tail_width": tail_width,
        "base_width": base_width,
        "head_width": head_width,
        "head_length": head_length,
        "notch": notch,
    }


def _shaft_and_head(arrow: Arrow) -> tuple[list[list[Point]], tuple]:
    tail, tip = arrow.tail, arrow.tip
    chord_vec = _sub(tip, tail)
    chord = math.hypot(*chord_vec)
    s = _resolved(arrow.style, chord)
    if chord == 0:
        raise ValueError("箭尾和箭尖不能重合")

    direction = _norm(chord_vec)
    control = _mid(tail, tip)
    if arrow.style.bend:
        # 负号让“正 bend”在屏幕坐标里向行进方向的右手侧弯，符合直觉
        side = _perp(direction)
        control = _add(control, _mul(side, arrow.style.bend * chord))

    steps = 400
    ts, lens = _arc_table(tail, control, tip, steps)
    total_len = lens[-1]
    head_len = s["head_length"]
    notch_dist = head_len * s["notch"]
    # 箭杆画到箭头内凹顶点处（而不是画到尖端），箭头区域由头部多边形覆盖
    stop_len = max(total_len - notch_dist, 0.0)
    t_stop = _t_for_length(ts, lens, stop_len)

    # 结束处的切线方向就是箭头朝向；直线时与 tail->tip 一致
    end_dir = _norm(_quad_deriv(tail, control, tip, t_stop)) if t_stop < 1 else _norm(_quad_deriv(tail, control, tip, 1.0))
    # 细调：使用箭尖处的切线，避免头部在强弯曲时略微歪斜
    end_dir = _norm(_quad_deriv(tail, control, tip, 1.0)) if arrow.style.bend else direction
    head_back = _mul(end_dir, -1.0)
    head_perp = _perp(end_dir)

    notch_point = _add(tip, _mul(head_back, notch_dist))
    barb_base = _add(tip, _mul(head_back, head_len))
    half_head = s["head_width"] / 2.0
    barb_a = _add(barb_base, _mul(head_perp, half_head))
    barb_b = _add(barb_base, _mul(head_perp, -half_head))

    # 头部：尖端 -> 一侧倒钩 -> 内凹顶点 -> 另一侧倒钩
    head_poly = [tip, barb_a, notch_point, barb_b]

    # 箭杆：沿二次贝塞尔，把宽度从 tail_width 线性过渡到 base_width
    n = max(24, int(steps * t_stop) + 2)
    if arrow.style.bend == 0:
        n = 2
    left_side: list[Point] = []
    right_side: list[Point] = []
    for i in range(n):
        t = t_stop * i / (n - 1) if n > 1 else t_stop
        p = _quad(tail, control, tip, t)
        tangent = _norm(_quad_deriv(tail, control, tip, t))
        normal = _perp(tangent)
        frac = (t / t_stop) if t_stop else 1.0
        width = s["tail_width"] + (s["base_width"] - s["tail_width"]) * frac
        half = width / 2.0
        left_side.append(_add(p, _mul(normal, half)))
        right_side.append(_add(p, _mul(normal, -half)))
    shaft_poly = left_side + list(reversed(right_side))

    return [shaft_poly, head_poly], (s, end_dir)


def draw_arrows(image: Image.Image, arrows: Sequence[Arrow], supersample: int = 4) -> Image.Image:
    """返回带箭头的新 RGBA 图片（不修改原图对象）。"""
    base = image.convert("RGBA")
    for arrow in arrows:
        polys, (sizes, _) = _shaft_and_head(arrow)
        rgba = ImageColor.getrgb(arrow.style.color)
        if len(rgba) == 3:
            rgba = (rgba[0], rgba[1], rgba[2], 255)
        opacity = min(max(arrow.style.opacity, 0.0), 1.0)
        if opacity <= 0:
            continue

        all_pts = [pt for poly in polys for pt in poly]
        min_x = max(0, math.floor(min(p[0] for p in all_pts)) - 2)
        min_y = max(0, math.floor(min(p[1] for p in all_pts)) - 2)
        max_x = min(base.width, math.ceil(max(p[0] for p in all_pts)) + 2)
        max_y = min(base.height, math.ceil(max(p[1] for p in all_pts)) + 2)
        if max_x <= min_x or max_y <= min_y:
            continue

        w, h = max_x - min_x, max_y - min_y
        ss = max(1, supersample)
        hi = Image.new("RGBA", (w * ss, h * ss), (0, 0, 0, 0))
        hi_draw = ImageDraw.Draw(hi)
        fill = (rgba[0], rgba[1], rgba[2], 255)
        for poly in polys:
            hi_draw.polygon(
                [((x - min_x) * ss, (y - min_y) * ss) for x, y in poly],
                fill=fill,
            )
        patch = hi.resize((w, h), Image.LANCZOS)
        if opacity < 1.0:
            alpha = patch.getchannel("A").point(lambda a: int(round(a * opacity)))
            patch.putalpha(alpha)
        base.alpha_composite(patch, dest=(min_x, min_y))
    return base


def draw_circles(image: Image.Image, circles: Sequence[Circle],
                 stroke_width: float | None = None,
                 supersample: int = 4) -> Image.Image:
    """返回画了空心椭圆圈的新 RGBA 图片（不修改原图对象）。"""
    base = image.convert("RGBA")
    for circle in circles:
        cx, cy = circle.center
        rx, ry = circle.rx, circle.ry
        sw = circle.stroke_width if circle.stroke_width is not None else stroke_width
        if sw is None:
            sw = max(2.0, min(rx, ry) * 0.05)
        rgba = ImageColor.getrgb(circle.style.color)
        if len(rgba) == 3:
            rgba = (rgba[0], rgba[1], rgba[2], 255)
        opacity = min(max(circle.style.opacity, 0.0), 1.0)
        if opacity <= 0:
            continue

        min_x = max(0, math.floor(cx - rx - sw) - 2)
        min_y = max(0, math.floor(cy - ry - sw) - 2)
        max_x = min(base.width, math.ceil(cx + rx + sw) + 2)
        max_y = min(base.height, math.ceil(cy + ry + sw) + 2)
        if max_x <= min_x or max_y <= min_y:
            continue

        w, h = max_x - min_x, max_y - min_y
        ss = max(1, supersample)
        hi = Image.new("RGBA", (w * ss, h * ss), (0, 0, 0, 0))
        hi_draw = ImageDraw.Draw(hi)
        box = [((cx - rx) - min_x) * ss, ((cy - ry) - min_y) * ss,
               ((cx + rx) - min_x) * ss, ((cy + ry) - min_y) * ss]
        hi_draw.ellipse(box, outline=(rgba[0], rgba[1], rgba[2], 255),
                        width=max(1, int(round(sw * ss))))
        patch = hi.resize((w, h), Image.LANCZOS)
        if opacity < 1.0:
            alpha = patch.getchannel("A").point(lambda a: int(round(a * opacity)))
            patch.putalpha(alpha)
        base.alpha_composite(patch, dest=(min_x, min_y))
    return base


def draw_rects(image: Image.Image, rects: Sequence[Rect],
               stroke_width: float | None = None,
               supersample: int = 4) -> Image.Image:
    """返回画了空心圆角方框的新 RGBA 图片（不修改原图对象）。"""
    base = image.convert("RGBA")
    for rect in rects:
        x0, y0, x1, y1 = rect.box
        sw = rect.stroke_width if rect.stroke_width is not None else stroke_width
        if sw is None:
            sw = 6.0
        rgba = ImageColor.getrgb(rect.style.color)
        if len(rgba) == 3:
            rgba = (rgba[0], rgba[1], rgba[2], 255)
        opacity = min(max(rect.style.opacity, 0.0), 1.0)
        if opacity <= 0:
            continue

        min_x = max(0, math.floor(x0 - sw) - 2)
        min_y = max(0, math.floor(y0 - sw) - 2)
        max_x = min(base.width, math.ceil(x1 + sw) + 2)
        max_y = min(base.height, math.ceil(y1 + sw) + 2)
        if max_x <= min_x or max_y <= min_y:
            continue

        w, h = max_x - min_x, max_y - min_y
        ss = max(1, supersample)
        hi = Image.new("RGBA", (w * ss, h * ss), (0, 0, 0, 0))
        hi_draw = ImageDraw.Draw(hi)
        box = [(x0 - min_x) * ss, (y0 - min_y) * ss, (x1 - min_x) * ss, (y1 - min_y) * ss]
        hi_draw.rounded_rectangle(box, radius=rect.radius * ss, outline=rgba,
                                  width=max(1, int(round(sw * ss))))
        patch = hi.resize((w, h), Image.LANCZOS)
        if opacity < 1.0:
            alpha = patch.getchannel("A").point(lambda a: int(round(a * opacity)))
            patch.putalpha(alpha)
        base.alpha_composite(patch, dest=(min_x, min_y))
    return base


def draw_mosaics(image: Image.Image, mosaics: Sequence[tuple[PixelBox, int]]) -> Image.Image:
    """缩小指定区域再用最近邻放大，得到整块像素的马赛克。"""
    base = image.convert("RGBA")
    # 重新导出像素，避免从原图元数据带出未遮挡的预览图。
    base.info.clear()
    for box, block in mosaics:
        patch = base.crop(box)
        grid = (math.ceil(patch.width / block), math.ceil(patch.height / block))
        pixels = patch.resize(grid, Image.Resampling.BOX)
        base.paste(pixels.resize(patch.size, Image.Resampling.NEAREST), box)
    return base


def draw_labels(image: Image.Image, labels: Sequence[tuple[int, int, str]],
                font: ImageFont.FreeTypeFont, outline: str,
                text_color: str = "#182439") -> Image.Image:
    base = image.convert("RGBA")
    draw = ImageDraw.Draw(base)
    pad_x = max(4, font.size // 3)
    pad_y = max(3, font.size // 4)
    for x, y, text in labels:
        left, top, right, bottom = draw.textbbox((0, 0), text, font=font)
        box = (x, y, x + right - left + 2 * pad_x, y + bottom - top + 2 * pad_y)
        draw.rounded_rectangle(box, radius=pad_y, fill="white", outline=outline,
                               width=max(1, font.size // 15))
        draw.text((x + pad_x - left, y + pad_y - top), text, font=font, fill=text_color)
    return base


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        description="在图片上绘制渐细箭头、椭圆圈、文字说明和局部马赛克。",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=(
            "示例:\n"
            '  python tapered_arrow.py 原图.png 标注后.png --arrow 900,120,300,520\n'
            '  python tapered_arrow.py 原图.png 标注后.png --arrow 900,120,300,520 '
            '--arrow 760,420,340,560 --color "#FA5252"\n\n'
            '  python tapered_arrow.py 原图.png 标注后.png --circle 640,360,80\n'
            '  python tapered_arrow.py 原图.png 标注后.png --circle 640,360,120,70 '
            '--circle-width 6\n\n'
            '  python tapered_arrow.py 原图.png 标注后.png --mosaic 370,831,513,853,16\n\n'
            "--arrow 格式: x1,y1,x2,y2[,bend]\n"
            "  x1,y1 = 箭尾（细的一端）; x2,y2 = 箭尖（指向的目标）; "
            "bend = 可选弯曲程度(0~0.35)\n"
            "--circle 格式: cx,cy,r 或 cx,cy,rx,ry\n"
            "  cx,cy = 中心; r = 半径; rx,ry = 横向/纵向半径（画椭圆圈）\n"
            "--rect 格式: x0,y0,x1,y2[,radius]\n"
            "  左上角, 右下角; 画空心圆角方框（二维码等方形大目标用）\n"
        ),
    )
    p.add_argument("input", help="输入图片")
    p.add_argument("output", help="输出图片（.png / .jpg）")
    p.add_argument("--arrow", action="append", default=[],
                   help="x1,y1,x2,y2[,bend]；箭尾->箭尖，可重复")
    p.add_argument("--circle", action="append", default=[],
                   help="cx,cy,r 或 cx,cy,rx,ry；画空心椭圆圈，可重复")
    p.add_argument("--rect", action="append", default=[],
                   help="x0,y0,x1,y2[,radius]；画空心圆角方框，可重复")
    p.add_argument("--mosaic", type=parse_mosaic_arg, action="append", default=[],
                   help="x1,y1,x2,y2[,block]；矩形马赛克，默认方块约 16 像素，可重复")
    p.add_argument("--text", type=parse_text_arg, action="append", default=[],
                   help="x,y,说明文字；说明框左上角，可重复")
    p.add_argument("--text-size", type=int, default=30, help="文字字号，默认 30 像素")
    p.add_argument("--text-color", default="#182439", help="说明文字颜色，默认 #182439")
    p.add_argument("--font", default="msyhbd.ttc", help="文字字体文件，默认微软雅黑粗体")
    p.add_argument("--spec", help="JSON 箭头配置（可批量、每支单独覆盖样式）")
    p.add_argument("--circle-width", type=float, help="圈/方框线条宽度（圈默认按半径自动，方框默认 6）")
    p.add_argument("--tail-width", type=float, help="箭尾杆宽（默认按长度自动）")
    p.add_argument("--base-width", type=float, help="箭头前杆宽（默认按长度自动）")
    p.add_argument("--head-width", type=float, help="箭头总宽（默认按长度自动）")
    p.add_argument("--head-length", type=float, help="箭头长度（默认按长度自动）")
    p.add_argument("--notch", type=float, default=0.62, help="箭头内凹比例，默认 0.62")
    p.add_argument("--bend", type=float, default=0.0, help="默认弯曲程度，0 为直线")
    p.add_argument("--color", default="#FA5252", help="颜色，默认 #FA5252")
    p.add_argument("--opacity", type=float, default=1.0, help="不透明度 0~1，默认 1")
    p.add_argument("--supersample", type=int, default=4, help="抗锯齿超采样倍数，默认 4")
    return p


def main(argv: Iterable[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    style = Style(
        tail_width=args.tail_width,
        base_width=args.base_width,
        head_width=args.head_width,
        head_length=args.head_length,
        notch=args.notch,
        bend=args.bend,
        color=args.color,
        opacity=args.opacity,
    )
    arrows = [parse_arrow_arg(a, style) for a in args.arrow]
    if args.spec:
        arrows.extend(load_spec(args.spec, style))
    circles = [parse_circle_arg(c, style) for c in args.circle]
    rects = [parse_rect_arg(r, style) for r in args.rect]
    if not arrows and not circles and not rects and not args.mosaic and not args.text:
        parser.error("至少给一个 --arrow、--circle、--mosaic、--text 或 --spec")
    if args.text and args.text_size <= 0:
        parser.error("--text-size 必须大于 0")

    with Image.open(args.input) as src:
        for box, _ in args.mosaic:
            if box[2] > src.width or box[3] > src.height:
                parser.error(f"--mosaic 区域 {box} 超出图片尺寸 {src.width}×{src.height}")
        result = draw_mosaics(src, args.mosaic) if args.mosaic else src
        result = draw_circles(result, circles, stroke_width=args.circle_width,
                              supersample=args.supersample)
        result = draw_rects(result, rects, stroke_width=args.circle_width,
                            supersample=args.supersample)
        result = draw_arrows(result, arrows, supersample=args.supersample)
        if args.text:
            font = ImageFont.truetype(args.font, args.text_size)
            result = draw_labels(result, args.text, font, outline=args.color,
                                 text_color=args.text_color)

    out = args.output
    ext = out.lower().rsplit(".", 1)[-1] if "." in out else ""
    if ext in ("jpg", "jpeg"):
        result.convert("RGB").save(out, quality=95, subsampling=0)
    else:
        result.save(out)
    parts = []
    if arrows:
        parts.append(f"{len(arrows)} 支箭头")
    if circles:
        parts.append(f"{len(circles)} 个圈")
    if rects:
        parts.append(f"{len(rects)} 个方框")
    if args.mosaic:
        parts.append(f"{len(args.mosaic)} 处马赛克")
    if args.text:
        parts.append(f"{len(args.text)} 条文字说明")
    print(f"已保存: {out}（{'、'.join(parts)}）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
