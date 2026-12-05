"""Draws Lumen's app icon (build/icon.png, 1024x1024): a blue light rising behind a dark horizon,
inside the macOS rounded-square grid. electron-builder turns it into .icns and .ico."""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

S = 1024
OUT = Path(__file__).with_name('icon.png')
img = Image.new('RGBA', (S, S), (0, 0, 0, 0))

# Apple's icon grid: an 824px rounded square centred on the canvas.
inset, size, radius = 100, 824, 186
box = (inset, inset, inset + size, inset + size)
mask = Image.new('L', (S, S), 0)
ImageDraw.Draw(mask).rounded_rectangle(box, radius, fill=255)

art = Image.new('RGBA', (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(art)
# Night sky: a vertical blend from deep blue-black to warm near-black at the horizon.
top, bottom = (12, 16, 30), (16, 30, 58)
for y in range(inset, inset + size):
    t = (y - inset) / size
    d.line([(inset, y), (inset + size, y)], fill=tuple(int(a + (b - a) * t) for a, b in zip(top, bottom)) + (255,))

horizon = inset + int(size * 0.64)
cx = S // 2
# Glow, then the disc of light, then the ground that hides its lower half.
glow = Image.new('RGBA', (S, S), (0, 0, 0, 0))
ImageDraw.Draw(glow).ellipse((cx - 330, horizon - 330, cx + 330, horizon + 330), fill=(47, 128, 237, 150))
art.alpha_composite(glow.filter(ImageFilter.GaussianBlur(70)))
d = ImageDraw.Draw(art)
r = 205
d.ellipse((cx - r, horizon - r, cx + r, horizon + r), fill=(88, 166, 255, 255))
d.ellipse((cx - r + 34, horizon - r + 34, cx + r - 34, horizon + r - 34), fill=(160, 208, 255, 255))
d.rectangle((inset, horizon, inset + size, inset + size), fill=(17, 15, 15, 255))
# Three light bars on the ground: reflected rays / lines of lyrics.
for i, w in enumerate((420, 300, 190)):
    y = horizon + 70 + i * 62
    k = 1 - i * 0.24  # fade into the ground with solid colours (drawn alpha would punch holes in the icon)
    d.rounded_rectangle((cx - w // 2, y, cx + w // 2, y + 22), 11, fill=tuple(int(17 + (c - 17) * k) for c in (47, 128, 237)) + (255,))

img.paste(art, (0, 0), mask)
img.save(OUT)
print('wrote', OUT)
