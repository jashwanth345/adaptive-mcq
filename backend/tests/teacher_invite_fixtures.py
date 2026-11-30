"""Synthetic teacher photo fixture; no invitation or owner access is needed."""
import base64
import pymupdf


def image_bytes():
    pix = pymupdf.Pixmap(pymupdf.csRGB, pymupdf.IRect(0, 0, 160, 100), False)
    pix.clear_with(220)
    return pix.tobytes('png')


def teacher_proof(database=None, email=None):
    return {'photo_base64': base64.b64encode(image_bytes()).decode()}
