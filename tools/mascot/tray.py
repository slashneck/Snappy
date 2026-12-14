"""Draws the tray icons: her face, made for 16 pixels.

Shrinking the big drawing left a white shape with two dark eyes and a red badge in the corner, which is what Discord
looks like down there. So she's drawn for each size on its own: big shiny eyes set low, pink cheeks, a soft round body
that fills the icon, and the red light on her shutter button, where a camera has it, instead of a badge.

    python tray.py <output folder>     writes tray-<state>-<size>.png
"""
import os
import sys

from PIL import Image, ImageDraw

WHITE, INK, RED, PINK = (255, 252, 250, 255), (28, 24, 30, 255), (255, 74, 74, 255), (255, 150, 172, 255)
SLEEPY, SLEEPY_PINK, BUTTON = (196, 194, 202, 255), (214, 170, 184, 255), (206, 202, 208, 255)
EDGE = (28, 24, 30, 120)  # a soft edge: invisible on a dark taskbar, just enough on a light one
SS = 16  # drawn this many times bigger, then scaled down


def draw(state, size):
    u = size / 16
    img = Image.new('RGBA', (size * SS, size * SS), (0, 0, 0, 0))
    px = lambda v: round(v * u * SS)

    def shape(paint):
        # each part on a layer of its own, so half see-through ones blend
        layer = Image.new('RGBA', img.size, (0, 0, 0, 0))
        paint(ImageDraw.Draw(layer))
        img.alpha_composite(layer)

    def box(x0, y0, x1, y1, r, fill):
        shape(lambda d: d.rounded_rectangle([px(x0), px(y0), px(x1), px(y1)], px(r), fill=fill))

    def oval(x, y, rx, ry, fill):
        shape(lambda d: d.ellipse([px(x - rx), px(y - ry), px(x + rx), px(y + ry)], fill=fill))

    asleep = state == 'paused'
    body = SLEEPY if asleep else WHITE
    e = 0.45  # the edge's width
    # the shutter button, lit while she records
    box(2.6 - e, 1.3 - e, 7.0 + e, 6, 1.5 + e, EDGE)
    box(2.6, 1.3, 7.0, 6, 1.5, RED if state == 'recording' else body if asleep else BUTTON)
    box(0.3, 3.5 - e, 15.7, 15.3, 4.6 + e, EDGE)
    box(0.3 + e, 3.5, 15.7 - e, 15.3 - e, 4.6, body)

    # cheeks
    for x in (2.75, 13.25):
        oval(x, 11.7, 1.45, 0.95, SLEEPY_PINK if asleep else PINK)
    for x in (5.3, 10.7):
        if state in ('paused', 'saving'):
            # closed: asleep, or smiling
            up = state == 'saving'
            w = px(1.15)
            pts = []
            for i in range(41):
                t = i / 40 * 2 - 1
                bow = 1.9 * (1 - t * t)
                pts.append((px(x + t * 1.75), px(10.6 - bow if up else 8.9 + bow)))

            def curve(d, pts=pts, w=w):
                d.line(pts, fill=INK, width=w, joint='curve')
                for cx, cy in (pts[0], pts[-1]):
                    d.ellipse([cx - w / 2, cy - w / 2, cx + w / 2, cy + w / 2], fill=INK)
            shape(curve)
        else:
            oval(x, 9.3, 1.6, 2.35, INK)
            oval(x - 0.5, 8.15, 0.68, 0.85, WHITE)
            if size >= 24:
                oval(x + 0.55, 10.4, 0.34, 0.38, WHITE)
    return img.resize((size, size), Image.LANCZOS)


if __name__ == '__main__':
    out = sys.argv[1]
    os.makedirs(out, exist_ok=True)
    for state in ('idle', 'recording', 'paused', 'saving'):
        for size in (16, 20, 24, 32, 40, 48):
            draw(state, size).save(os.path.join(out, f'tray-{state}-{size}.png'))
