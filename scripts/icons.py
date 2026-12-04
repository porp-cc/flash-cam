"""Generate the Checkpoint View raster icons using Python's standard library."""
import math
import pathlib
import struct
import zlib

OUTPUT = pathlib.Path(__file__).resolve().parents[1] / "site" / "icons"
OUTPUT.mkdir(exist_ok=True)

def chunk(tag, content):
    return struct.pack(">I", len(content)) + tag + content + struct.pack(">I", zlib.crc32(tag + content))

def rounded(x, y, left, top, right, bottom, radius):
    dx = max(left + radius - x, 0, x - right + radius)
    dy = max(top + radius - y, 0, y - bottom + radius)
    return dx * dx + dy * dy <= radius * radius

def sample(x, y, maskable):
    blue = (25, 53, 77, 255)
    white = (241, 248, 252, 255)
    mint = (117, 235, 191, 255)
    if not maskable and not rounded(x, y, .035, .035, .965, .965, .19):
        return (25, 53, 77, 0)
    if rounded(x, y, .244, .335, .623, .665, .065):
        if math.hypot(x - .432, y - .50) < .084:
            return blue if math.hypot(x - .432, y - .50) < .051 else mint
        return white
    if .65 <= x <= .756 and abs(y - .5) < .060 + (x - .65) * .55:
        return mint
    return blue

for size, name in [(192, "icon-192"), (512, "icon-512"), (512, "maskable-512")]:
    rows = bytearray()
    for row in range(size):
        rows.append(0)
        for col in range(size):
            samples = [sample((col + dx) / size, (row + dy) / size, name.startswith("maskable"))
                       for dx, dy in [(.25, .25), (.75, .25), (.25, .75), (.75, .75)]]
            rows.extend(sum(color[channel] for color in samples) // 4 for channel in range(4))
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
    png += chunk(b"IDAT", zlib.compress(rows, 9)) + chunk(b"IEND", b"")
    (OUTPUT / (name + ".png")).write_bytes(png)

