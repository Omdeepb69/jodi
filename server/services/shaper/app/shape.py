"""A drawing's shape as a vector, and a small preview of it.

No learned model: two hand-made descriptors that sketch search has used for years.
- Where the ink is: the drawing scaled to fit a square, drawn thick, blurred and shrunk to
  16 x 16, so lines that nearly meet count as meeting.
- Which way it runs: in each of 4 x 4 regions, how much of the line points in each of
  8 directions, so a circle and a square in the same place still differ.
Both ignore where on the canvas and how big the drawing was. Cosine distance between the
vectors is what "closest" means: a twin is a drawing laid out the same way, not the same idea.

Each part is centred (its mean taken away) before it is scaled to length one. Ink amounts are never
negative, so without centring any two drawings share a lot of "some ink here" and two unrelated
drawings scored about 0.5. Centred, the score works like a correlation: unrelated drawings land
near 0.2, drawings of the same thing near 0.75, and 1 means the same layout.
"""

import math

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

Strokes = list[list[list[int]]]

DIMENSIONS = 16 * 16 + 4 * 4 * 8
_RASTER = 96


def _fit(strokes: Strokes, size: float, margin: float) -> list[np.ndarray]:
    """Each stroke's points scaled into a size x size square, centred, keeping proportions."""
    arrays = [np.asarray([p[:2] for p in s], dtype=np.float64) for s in strokes if s]
    every = np.concatenate(arrays)
    low, high = every.min(axis=0), every.max(axis=0)
    span = float(max(high - low)) or 1.0
    scale = (size * (1 - 2 * margin)) / span
    offset = (size - (high - low) * scale) / 2
    return [(a - low) * scale + offset for a in arrays]


def _raster(strokes: list[np.ndarray]) -> np.ndarray:
    image = Image.new("L", (_RASTER, _RASTER), 0)
    pen = ImageDraw.Draw(image)
    for s in strokes:
        if len(s) == 1:
            x, y = s[0]
            pen.ellipse((x - 2, y - 2, x + 2, y + 2), fill=255)
        else:
            pen.line([tuple(p) for p in s], fill=255, width=4, joint="curve")
    small = image.filter(ImageFilter.GaussianBlur(4)).resize((16, 16), Image.Resampling.BOX)
    return np.asarray(small, dtype=np.float64).ravel()


def _directions(strokes: list[np.ndarray]) -> np.ndarray:
    hist = np.zeros((4, 4, 8))
    for s in strokes:
        if len(s) < 2:
            continue
        a, b = s[:-1], s[1:]
        delta = b - a
        length = np.hypot(delta[:, 0], delta[:, 1])
        angle = np.mod(np.arctan2(delta[:, 1], delta[:, 0]), math.pi)
        bins = np.minimum((angle / math.pi * 8).astype(int), 7)
        mid = (a + b) / 2
        cells = np.clip((mid / _RASTER * 4).astype(int), 0, 3)
        np.add.at(hist, (cells[:, 1], cells[:, 0], bins), length)
    return hist.ravel()


def _unit(v: np.ndarray) -> np.ndarray:
    norm = float(np.linalg.norm(v))
    return v / norm if norm > 0 else v


def _centred(v: np.ndarray) -> np.ndarray:
    return _unit(v - v.mean())


def vector(strokes: Strokes) -> list[float]:
    fitted = _fit(strokes, _RASTER, 0.08)
    joined = np.concatenate([_centred(_raster(fitted)) * 0.75, _centred(_directions(fitted)) * 0.66])
    return [round(float(x), 6) for x in _unit(joined)]


def _simplify(points: np.ndarray, tolerance: float) -> np.ndarray:
    """Ramer-Douglas-Peucker: drop points that sit within tolerance of the line between their neighbours."""
    if len(points) < 3:
        return points
    keep = np.zeros(len(points), dtype=bool)
    keep[0] = keep[-1] = True
    stack = [(0, len(points) - 1)]
    while stack:
        first, last = stack.pop()
        if last - first < 2:
            continue
        a, b = points[first], points[last]
        segment = b - a
        span = float(np.hypot(*segment))
        inner = points[first + 1 : last]
        if span < 1e-9:
            # A closed stroke (a circle ends where it began): measure from the point itself.
            distance = np.hypot(inner[:, 0] - a[0], inner[:, 1] - a[1])
        else:
            distance = np.abs(segment[0] * (inner[:, 1] - a[1]) - segment[1] * (inner[:, 0] - a[0])) / span
        index = int(np.argmax(distance))
        if distance[index] > tolerance:
            middle = first + 1 + index
            keep[middle] = True
            stack += [(first, middle), (middle, last)]
    return points[keep]


def preview(strokes: Strokes, budget: int = 420) -> str:
    """An SVG path on a 100 x 100 square, small enough to draw a crowd of them."""
    fitted = _fit(strokes, 100, 0.06)
    tolerance = 0.4
    while True:
        kept = [_simplify(s, tolerance) for s in fitted]
        if sum(len(s) for s in kept) <= budget or tolerance > 6:
            break
        tolerance *= 1.6
    parts = []
    for s in kept:
        coords = [f"{x:.0f} {y:.0f}" for x, y in s]
        parts.append(f"M{coords[0]}" + ("".join(f"L{c}" for c in coords[1:]) if len(coords) > 1 else "l0 0"))
    return "".join(parts)
