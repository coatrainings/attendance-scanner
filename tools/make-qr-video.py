#!/usr/bin/env python3
"""Makes a short test "camera" video that shows ONE synthetic QR code, for Chromium's fake camera
(--use-file-for-fake-video-capture=<file>.y4m). TEST TOOL ONLY: needs the Python packages qrcode and Pillow and the ffmpeg program.
   python3 tools/make-qr-video.py "14-K7Q2" out.y4m [size-in-pixels]
Synthetic text only: never put a real participant's QR text in a test video."""
import subprocess, sys, tempfile, os
import qrcode
from PIL import Image
text, out = sys.argv[1], sys.argv[2]
size = int(sys.argv[3]) if len(sys.argv) > 3 else 200      # QR size in pixels inside the 640x480 picture (a real camera sees the code smaller than the frame)
qr = qrcode.QRCode(border=4, box_size=12, error_correction=qrcode.constants.ERROR_CORRECT_M)
qr.add_data(text); qr.make(fit=True)
img = qr.make_image(fill_color="black", back_color="white").convert("RGB")
canvas = Image.new("RGB", (640, 480), "white")
img = img.resize((size, size)); canvas.paste(img, ((640 - size) // 2, (480 - size) // 2))
with tempfile.TemporaryDirectory() as d:
    png = os.path.join(d, "qr.png"); canvas.save(png)
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-loop", "1", "-i", png, "-t", "3", "-r", "10", "-pix_fmt", "yuv420p", out], check=True)
