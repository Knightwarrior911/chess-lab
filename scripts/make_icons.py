"""Generate Chess Lab PWA icons: a white knight silhouette on chess.com green.

Writes public/icons/icon-192.png, icon-512.png, icon-maskable-512.png and
apple-touch-icon.png (180x180, opaque — iOS applies its own corner mask).
Rerun after editing this file to regenerate all four.
"""

from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "public" / "icons"
GREEN = (129, 182, 76, 255)  # --green
KNIGHT = "\u265e"  # solid chess-knight glyph (silhouette, not an outline)
FONT = Path("C:/Windows/Fonts/seguisym.ttf")


def _font(size):
    return ImageFont.truetype(str(FONT), size)


def _draw_knight(img, scale, dy=0.0):
    size = img.width
    draw = ImageDraw.Draw(img)
    draw.text((size / 2, size / 2 + size * dy), KNIGHT, font=_font(int(size * scale)), fill="white", anchor="mm")


def rounded_icon(size, radius_pct=0.18, scale=0.72):
    """App icon: knight on a rounded green square (OS may mask further)."""
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, size - 1, size - 1), radius=int(size * radius_pct), fill=255)
    bg = Image.new("RGBA", (size, size), GREEN)
    img.paste(bg, (0, 0), mask)
    _draw_knight(img, scale)
    return img


def maskable_icon(size, scale=0.5):
    """Full-bleed square; artwork kept inside the ~80% safe-zone circle."""
    img = Image.new("RGBA", (size, size), GREEN)
    _draw_knight(img, scale)
    return img


def flat_icon(size, scale=0.68):
    """Opaque square for apple-touch-icon (iOS rounds corners itself)."""
    img = Image.new("RGB", (size, size), GREEN[:3])
    _draw_knight(img, scale)
    return img


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    rounded_icon(192).save(OUT / "icon-192.png")
    rounded_icon(512).save(OUT / "icon-512.png")
    maskable_icon(512).save(OUT / "icon-maskable-512.png")
    flat_icon(180).save(OUT / "apple-touch-icon.png")
    print(f"Wrote icons to {OUT}")


if __name__ == "__main__":
    main()
