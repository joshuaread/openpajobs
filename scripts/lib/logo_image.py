#!/usr/bin/env python3
# OPJ-7 helper for scripts/fetch-logos.mjs (needs Pillow; cairosvg only for SVG candidates).
# Usage:
#   logo_image.py analyze FILE            -> JSON {ok, format, w, h, reason}
#   logo_image.py normalize FILE OUT.png  -> writes a <=256px PNG on a square canvas; JSON {ok, w, h, tile, bytes}
#   logo_image.py sheet OUT.png SLUG=FILE ... -> contact sheet: each logo at 60px badge size on light and dark badge backgrounds
import sys, io, json
from PIL import Image, ImageDraw, ImageFont

MIN_PX = 64
MAX_PX = 256
DARK = (15, 23, 42, 255)

def load(path):
    b = open(path, 'rb').read()
    head = b[:300].lstrip().lower()
    if b'<svg' in head or (head.startswith(b'<?xml') and b'<svg' in b[:3000].lower()):
        import cairosvg
        return Image.open(io.BytesIO(cairosvg.svg2png(bytestring=b, output_width=512))).convert('RGBA'), 'SVG', b
    im = Image.open(io.BytesIO(b)); fmt = im.format
    if fmt == 'ICO':
        try:
            best = max(im.ico.sizes(), key=lambda s: s[0] * s[1]); im = im.ico.getimage(best)
        except Exception:
            pass
    return im.convert('RGBA'), fmt, b

def lum(p):
    p = [x / 255 for x in p]
    p = [x / 12.92 if x <= 0.03928 else ((x + 0.055) / 1.055) ** 2.4 for x in p]
    return 0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2]

def contrast(a, b):
    return (max(a, b) + 0.05) / (min(a, b) + 0.05)

def analyze(path):
    try:
        im, fmt, _ = load(path)
    except Exception as e:
        return {'ok': False, 'reason': 'unreadable: %s' % e}
    w, h = im.size
    alpha = im.getchannel('A')
    if alpha.getextrema()[1] < 16:
        return {'ok': False, 'format': fmt, 'w': w, 'h': h, 'reason': 'fully transparent'}
    px = [p for p in im.get_flattened_data() if p[3] >= 128]
    buckets = set((p[0] // 16, p[1] // 16, p[2] // 16) for p in px)
    colors = len(buckets)
    gray = all(max(b) - min(b) <= 1 for b in buckets)
    out = {'ok': True, 'format': fmt, 'w': w, 'h': h, 'colors': colors}
    if max(w, h) < MIN_PX:
        out.update(ok=False, reason='smaller than %dpx' % MIN_PX)
    elif colors <= 2 and gray and fmt != 'SVG':
        out.update(ok=False, reason='near-blank gray/black/white (%d colors)' % colors)
    return out

def normalize(path, out):
    im, fmt, raw = load(path)
    if fmt == 'SVG' and b'var(' not in raw and b'<script' not in raw.lower() and b'<image' not in raw.lower():
        svg_out = out[:-4] + '.svg' if out.endswith('.png') else out
        open(svg_out, 'wb').write(raw)
        return {'ok': True, 'file': svg_out, 'format': 'SVG', 'bytes': len(raw)}
    # Trim transparent margins so padding is even.
    bb = im.getchannel('A').point(lambda a: 255 if a > 32 else 0).getbbox()
    c = im.crop(bb) if bb else im
    px = [p for p in c.get_flattened_data() if p[3] >= 128]
    w_, h_ = c.size
    border = [c.getpixel((x, 0)) for x in range(w_)] + [c.getpixel((x, h_ - 1)) for x in range(w_)] + [c.getpixel((0, y)) for y in range(h_)] + [c.getpixel((w_ - 1, y)) for y in range(h_)]
    transp_border = sum(1 for q in border if q[3] < 32) / len(border)
    tile = None
    if transp_border >= 0.5 and px:
        dl = lum(DARK[:3]); wl = lum((255, 255, 255))
        weak_dark = sum(1 for p in px if contrast(lum(p[:3]), dl) < 2.0) / len(px)
        weak_light = sum(1 for p in px if contrast(lum(p[:3]), wl) < 2.0) / len(px)
        if weak_light > 0.5 and weak_light > weak_dark:
            tile = DARK          # light mark on transparency (e.g. York): dark slate tile
        elif weak_dark > 0.45:
            tile = (255, 255, 255, 255)  # dark mark on transparency: white tile (dark theme badge is #0f172a)
    if tile:
        side = max(int(round(max(c.size) / 0.84)), max(c.size))
        canvas = Image.new('RGBA', (side, side), tile)
    else:
        side = max(c.size)
        canvas = Image.new('RGBA', (side, side), (0, 0, 0, 0))
    canvas.alpha_composite(c, ((side - c.width) // 2, (side - c.height) // 2))
    if side > MAX_PX:
        canvas = canvas.resize((MAX_PX, MAX_PX), Image.LANCZOS)
    canvas.save(out, 'PNG', optimize=True)
    import os
    return {'ok': True, 'file': out, 'format': 'PNG', 'w': canvas.size[0], 'h': canvas.size[1],
            'tile': None if not tile else ('dark' if tile == DARK else 'white'), 'bytes': os.path.getsize(out)}

def sheet(out, items):
    font = ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', 13)
    cols = 4; cw = 330; ch = 140
    rows = max(1, (len(items) + cols - 1) // cols)
    S = Image.new('RGB', (cols * cw, rows * ch), '#e5e7eb'); d = ImageDraw.Draw(S)
    for i, (slug, path) in enumerate(items):
        x = (i % cols) * cw; y = (i // cols) * ch
        try:
            im = load(path)[0]
        except Exception:
            d.text((x + 6, y + 60), slug + ' (unreadable)', fill='red', font=font); continue
        for k, bg in enumerate(['#ffffff', '#0f172a']):
            B = Image.new('RGBA', (60, 60), bg)
            t = im.copy(); t.thumbnail((48, 48), Image.LANCZOS)
            B.alpha_composite(t, ((60 - t.width) // 2, (60 - t.height) // 2))
            S.paste(B.resize((120, 120), Image.NEAREST).convert('RGB'), (x + 6 + k * 126, y + 4))
        d.text((x + 6, y + 126), slug[:40], fill='black', font=font)
    S.save(out)
    return {'ok': True, 'file': out, 'items': len(items)}

if __name__ == '__main__':
    cmd = sys.argv[1]
    if cmd == 'analyze':
        print(json.dumps(analyze(sys.argv[2])))
    elif cmd == 'normalize':
        print(json.dumps(normalize(sys.argv[2], sys.argv[3])))
    elif cmd == 'sheet':
        print(json.dumps(sheet(sys.argv[2], [a.split('=', 1) for a in sys.argv[3:]])))
