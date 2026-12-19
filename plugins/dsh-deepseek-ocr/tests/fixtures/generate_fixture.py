"""Generate the OCR verification image used by the live plugin check."""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

OUT = Path(__file__).with_name("ocr-sample.png")
FONT = r"C:\Windows\Fonts\msyh.ttc"
BOLD = r"C:\Windows\Fonts\msyhbd.ttc"


def load(path: str, size: int) -> ImageFont.FreeTypeFont:
    try:
        return ImageFont.truetype(path, size)
    except OSError:
        return ImageFont.truetype(r"C:\Windows\Fonts\arial.ttf", size)


image = Image.new("RGB", (1000, 520), "white")
draw = ImageDraw.Draw(image)
draw.text((60, 50), "DeepSeek OCR 文档识别", font=load(BOLD, 52), fill="black")
draw.text((60, 150), "Plugin verification 2026-12-14", font=load(FONT, 38), fill="#1b1f2a")
draw.text((60, 230), "The quick brown fox jumps over the lazy dog.", font=load(FONT, 32), fill="#1b1f2a")
draw.text((60, 300), "Invoice No. 2026-0042    Total: 1234.56 CNY", font=load(FONT, 30), fill="#1b1f2a")
draw.line((60, 380, 940, 380), fill="#4d6bfe", width=4)
draw.text((60, 410), "Recognized by the official DeepSeek OCR API.", font=load(FONT, 26), fill="#4d6bfe")
image.save(OUT)
print(OUT)
