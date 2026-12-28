"""Share images and link previews.

A link to a drawing is a link to the website, which is static and can't tell a chat app what to
show. So shared links point here first: /s/<id> answers with the preview tags (og:image) and
sends the visitor on to the website. The image is drawn here with Pillow: the two drawings side
by side and how alike they are, and an animated GIF of both being drawn.

Images are cached in Redis for two minutes: a twin can change while people draw.
"""

import asyncio
import base64
import html
import io
import json
from pathlib import Path as FilePath
from typing import Any

from fastapi import APIRouter, HTTPException, Request, Response, status
from PIL import Image, ImageDraw, ImageFont
from sqlalchemy import select

from app import ink, twins
from app.common import DrawingId, likeness, public_base, site_url
from app.models import Drawing, Player
from app.prompts import party_prompt, prompt_for
from gen.deps import CacheRedis, DbSession, InkCql, ShapesQdrant

router = APIRouter()

FONTS = FilePath(__file__).parent / "fonts"
CACHE_S = 120

GROUND = (238, 242, 247)
PAPER = (252, 253, 255)
TEXT = (22, 28, 44)
MUTED = (88, 96, 116)
RED = (186, 52, 30)
# The browser's inks, in the same order (light-mode values).
INKS = [(42, 68, 179), (224, 73, 44), (43, 47, 58), (31, 138, 90), (224, 163, 33), (217, 72, 143)]
WIDTHS = [0.6, 1.0, 2.0]


def _font(name: str, size: int, weight: int) -> ImageFont.FreeTypeFont:
    font = ImageFont.truetype(str(FONTS / name), size)
    try:
        axes = font.get_variation_axes()
    except OSError:
        return font  # not a variable font
    values = []
    for axis in axes:
        label = axis["name"].decode() if isinstance(axis["name"], bytes) else str(axis["name"])
        if label.lower() == "weight":
            values.append(max(axis["minimum"], min(axis["maximum"], weight)))
        elif label.lower().startswith("optical"):
            values.append(axis["maximum"])  # display sizes
        else:
            values.append(axis["default"])
    font.set_variation_by_axes(values)
    return font


def _fit(strokes: list[ink.Stroke], size: int, margin: float = 0.08):  # noqa: ANN202
    xs = [p[0] for s in strokes for p in s["p"]]
    ys = [p[1] for s in strokes for p in s["p"]]
    if not xs:
        return lambda x, y: (size / 2, size / 2)
    span = max(max(xs) - min(xs), max(ys) - min(ys)) or 1
    scale = size * (1 - 2 * margin) / span
    ox = (size - (max(xs) - min(xs)) * scale) / 2 - min(xs) * scale
    oy = (size - (max(ys) - min(ys)) * scale) / 2 - min(ys) * scale
    return lambda x, y: (x * scale + ox, y * scale + oy)


def _paper(strokes: list[ink.Stroke], size: int, upto: float = float("inf"), tilt: float = 0) -> Image.Image:
    scale = 3  # drawn large and shrunk, for smooth lines
    big = Image.new("RGB", (size * scale, size * scale), PAPER)
    pen = ImageDraw.Draw(big)
    fit = _fit(strokes, size * scale)
    base = max(2, round(size * scale / 130))
    for stroke in strokes:
        colour = INKS[stroke["i"] % len(INKS)]
        width = max(2, round(base * WIDTHS[stroke["w"] % len(WIDTHS)]))
        shown = [fit(x, y) for x, y, t in stroke["p"] if t <= upto]
        if len(shown) == 1:
            (x, y) = shown[0]
            pen.ellipse((x - width / 2, y - width / 2, x + width / 2, y + width / 2), fill=colour)
        elif shown:
            pen.line(shown, fill=colour, width=width, joint="curve")
            for x, y in (shown[0], shown[-1]):
                pen.ellipse((x - width / 2, y - width / 2, x + width / 2, y + width / 2), fill=colour)
    paper = big.resize((size, size), Image.Resampling.LANCZOS)
    if tilt:
        paper = paper.convert("RGBA").rotate(tilt, resample=Image.Resampling.BICUBIC, expand=True)
    return paper



def _shadow(canvas: Image.Image, box: tuple[int, int, int, int]) -> None:
    from PIL import ImageFilter

    layer = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
    ImageDraw.Draw(layer).rectangle(box, fill=(60, 70, 100, 70))
    canvas.alpha_composite(layer.filter(ImageFilter.GaussianBlur(14)), (0, 0))


def _line(tier: str) -> str:
    """What the two players are to each other."""
    return "strangers who drew it the same way." if tier == "twin" else "strangers who drew it much the same way."


def card_image(mine: dict[str, Any], theirs: dict[str, Any] | None, score: float | None, site: str) -> bytes:
    """1200 x 630, the size every chat app previews."""
    canvas = Image.new("RGBA", (1200, 630), GROUND + (255,))
    pen = ImageDraw.Draw(canvas)
    display = _font("BigShoulders.ttf", 150, 800)
    label = _font("BigShoulders.ttf", 46, 800)
    body = _font("AtkinsonHyperlegibleNext.ttf", 26, 500)
    small = _font("AtkinsonHyperlegibleNext.ttf", 22, 500)

    pen.text((60, 52), mine["prompt"].upper(), font=label, fill=TEXT)
    if theirs is not None and score is not None:
        alike, tier = likeness(score)
        pen.text((60, 120), f"{alike}%", font=display, fill=RED)
        pen.text((60, 270), "ALIKE", font=display, fill=TEXT)
        names = f"{mine['handle']} and {theirs['handle']},"
        if pen.textlength(names, font=body) > 450:
            lines = [f"{mine['handle']} and", f"{theirs['handle']},", _line(tier)]
        else:
            lines = [names, _line(tier)]
        for i, line in enumerate(lines):
            pen.text((60, 450 + i * 34 - (len(lines) - 2) * 17), line, font=body, fill=MUTED)
    else:
        pen.text((60, 150), "DRAW IT", font=display, fill=TEXT)
        pen.text((60, 300), "TOO", font=display, fill=RED)
        pen.text((60, 470), f"by {mine['handle']}. Nobody has drawn it", font=body, fill=MUTED)
        pen.text((60, 504), "the same way yet. Could you?", font=body, fill=MUTED)
    pen.text((60, 560), f"Sixty seconds, one prompt a day. {site}", font=small, fill=MUTED)

    papers = [(mine, -1.2)] + ([(theirs, 1.4)] if theirs else [])
    size = 300 if theirs else 400
    x = 530 if theirs else 700
    for drawing, tilt in papers:
        paper = _paper(drawing["strokes"], size, tilt=tilt)
        y = (630 - paper.height) // 2
        _shadow(canvas, (x + 10, y + 18, x + paper.width - 10, y + paper.height + 6))
        canvas.alpha_composite(paper.convert("RGBA"), (x, y))
        x += size + 30
    out = io.BytesIO()
    canvas.convert("RGB").save(out, "PNG", optimize=True)
    return out.getvalue()


def replay_gif(mine: dict[str, Any], theirs: dict[str, Any] | None) -> bytes:
    """Both drawings being drawn on one clock, then held: about 4 seconds, small enough for chats."""
    size = 300
    drawings = [mine] + ([theirs] if theirs else [])
    end = max(max((p[2] for s in d["strokes"] for p in s["p"]), default=0) for d in drawings) or 1
    frames: list[Image.Image] = []
    steps = 32
    for k in range(steps + 1):
        upto = end * k / steps
        frame = Image.new("RGB", (size * len(drawings) + 20 * (len(drawings) + 1), size + 40), GROUND)
        for i, drawing in enumerate(drawings):
            frame.paste(_paper(drawing["strokes"], size, upto), (20 + i * (size + 20), 20))
        frames.append(frame.quantize(colors=64, method=Image.Quantize.MEDIANCUT))
    out = io.BytesIO()
    durations = [90] * steps + [2200]
    frames[0].save(out, "GIF", save_all=True, append_images=frames[1:], duration=durations, loop=0, optimize=True)
    return out.getvalue()


async def _load(session: DbSession, cql: InkCql, drawing_id: str) -> dict[str, Any]:
    row = (
        await session.execute(
            select(Drawing, Player.handle).join(Player, Player.id == Drawing.player_id).where(Drawing.id == drawing_id)
        )
    ).first()
    if row is None or row[0].status != "finished":
        raise HTTPException(status.HTTP_404_NOT_FOUND, "no such drawing")
    drawing, handle = row
    prompt = party_prompt(drawing.room, drawing.round) if drawing.room and drawing.round else prompt_for(drawing.day)
    return {
        "id": drawing.id,
        "prompt": prompt,
        "handle": handle,
        "caption": drawing.caption,
        "strokes": await ink.read_strokes(cql, drawing.id, drawing.removed or ()),
    }


async def _pair(
    session: DbSession, cql: InkCql, shapes: ShapesQdrant, cache: CacheRedis, drawing_id: str
) -> tuple[dict[str, Any], dict[str, Any] | None, float | None]:
    mine = await _load(session, cql, drawing_id)
    twin = await twins.cached(shapes, cache, drawing_id)
    # A weak match isn't a pair worth showing: the drawing goes out alone, as an invitation.
    if twin.get("ready") and twin.get("twin") and twin.get("tier") != "far":
        try:
            return mine, await _load(session, cql, twin["twin"]["id"]), twin["score"]
        except HTTPException:
            pass
    return mine, None, None


# The cache client decodes replies as text, so images are kept base64-encoded.
async def _cached_bytes(cache: CacheRedis, key: str) -> bytes | None:
    hit = await cache.get(key)
    return None if hit is None else base64.b64decode(hit)


async def _cache_bytes(cache: CacheRedis, key: str, data: bytes) -> None:
    await cache.set(key, base64.b64encode(data).decode("ascii"), ex=CACHE_S)


def _host(url: str) -> str:
    return url.split("://", 1)[-1].rstrip("/")


@router.get("/share/{drawing_id}.png")
async def share_png(
    drawing_id: DrawingId, session: DbSession, cql: InkCql, shapes: ShapesQdrant, cache: CacheRedis
) -> Response:
    key = f"share:png:{drawing_id}"
    data = await _cached_bytes(cache, key)
    if data is None:
        mine, theirs, score = await _pair(session, cql, shapes, cache, drawing_id)
        data = await asyncio.to_thread(card_image, mine, theirs, score, _host(site_url()))
        await _cache_bytes(cache, key, data)
    return Response(data, media_type="image/png", headers={"Cache-Control": f"public, max-age={CACHE_S}"})


@router.get("/share/{drawing_id}.gif")
async def share_gif(
    drawing_id: DrawingId, session: DbSession, cql: InkCql, shapes: ShapesQdrant, cache: CacheRedis
) -> Response:
    key = f"share:gif:{drawing_id}"
    data = await _cached_bytes(cache, key)
    if data is None:
        mine, theirs, _ = await _pair(session, cql, shapes, cache, drawing_id)
        data = await asyncio.to_thread(replay_gif, mine, theirs)
        await _cache_bytes(cache, key, data)
    return Response(data, media_type="image/gif", headers={"Cache-Control": f"public, max-age={CACHE_S}"})


@router.get("/s/{drawing_id}")
async def preview_page(
    drawing_id: DrawingId,
    request: Request,
    session: DbSession,
    cql: InkCql,
    shapes: ShapesQdrant,
    cache: CacheRedis,
) -> Response:
    """What a chat app reads when someone pastes the link; people are sent straight on to the website."""
    mine, theirs, score = await _pair(session, cql, shapes, cache, drawing_id)
    base = public_base(request)
    target = f"{site_url()}#/d/{drawing_id}"
    alike, tier = likeness(score)
    if theirs is not None and score is not None and tier != "far":
        title = f"{alike}% alike: {mine['prompt']}"
        same = "the same way" if tier == "twin" else "much the same way"
        text = f"{mine['handle']} and {theirs['handle']} drew it {same}, without ever meeting."
    else:
        title = f"{mine['prompt']}, drawn in sixty seconds"
        text = "One prompt a day, sixty seconds to draw it, then meet the stranger who drew it most like you."
    e = html.escape
    page = f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<title>{e(title)}</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta property="og:type" content="website">
<meta property="og:title" content="{e(title)}">
<meta property="og:description" content="{e(text)}">
<meta property="og:image" content="{e(base)}/share/{drawing_id}.png">
<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">
<meta property="og:url" content="{e(target)}">
<meta name="twitter:card" content="summary_large_image">
<meta http-equiv="refresh" content="0; url={e(target)}">
<link rel="canonical" href="{e(target)}">
</head><body><p><a href="{e(target)}">Open the drawing</a></p>
<script>location.replace({json.dumps(target)});</script></body></html>"""
    return Response(page, media_type="text/html; charset=utf-8", headers={"Cache-Control": "public, max-age=60"})
