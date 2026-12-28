"""Names and helpers the api's routers share."""

import os
import uuid
from datetime import UTC, date, datetime
from typing import Annotated, Any

from fastapi import Path, Request, Response

from gen.resources import resources

# Written by shaper, read here. The names are shaper's, as the store convention asks.
CARDS_DB = "shaper"
INDEX = "shaper-cards"
COLLECTION = "shaper-shapes"
POINT_NAMESPACE = uuid.UUID("7a3c9e1e-5d0b-4c43-9a51-0f2f6f0f4a11")

INKS = 6  # colours the browser offers; the server stores the index
SIZES = 3

DrawingId = Annotated[str, Path(pattern=r"^[A-Za-z0-9_-]{10}$")]
PlayerId = Annotated[str, Path(pattern=r"^[A-Za-z0-9_-]{12}$")]
RoomCode = Annotated[str, Path(pattern=r"^[A-Z]{5}$")]


def today() -> date:
    return datetime.now(UTC).date()


def point_id(drawing: str) -> str:
    return str(uuid.uuid5(POINT_NAMESPACE, drawing))


def cards() -> Any:
    return resources.cards_client.get_database(CARDS_DB)["cards"]


def public(response: Response, seconds: int) -> None:
    response.headers["Cache-Control"] = f"public, max-age={seconds}"


def private(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"


def card_out(card: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": card["_id"],
        "day": card["day"],
        "prompt": card["prompt"],
        "player": card["player"],
        "handle": card["handle"],
        "caption": card.get("caption", ""),
        "preview": card["preview"],
        "durationMs": card["duration_ms"],
        "strokes": card["strokes"],
    }


# How alike two drawings look, from their shape score. Measured on labelled test drawings:
# unrelated pairs score about 0.21 (95% of them under 0.47), drawings of the same thing about 0.74.
ALIKE_ZERO = 0.30  # scores at or below this read as 0% alike
ALIKE_FULL = 0.90  # and at or above this as 100%
TWIN_FROM = 70  # percent: from here they are twins, "drew it the same way"
CLOSE_FROM = 47  # percent: from here they are close; below it, no twin is claimed


def likeness(score: float | None) -> tuple[int, str]:
    """(percent alike, tier): the tier is "twin", "close" or "far", and decides what the pages say."""
    if score is None:
        return 0, "far"
    alike = round(100 * min(1.0, max(0.0, (score - ALIKE_ZERO) / (ALIKE_FULL - ALIKE_ZERO))))
    return alike, "twin" if alike >= TWIN_FROM else "close" if alike >= CLOSE_FROM else "far"


def public_base(request: Request) -> str:
    """This server's public address, for links inside share previews."""
    configured = os.environ.get("PUBLIC_URL", "").rstrip("/")
    if configured:
        return configured
    host = request.headers.get("x-forwarded-host") or request.headers.get("host") or "localhost"
    local = host.startswith(("localhost", "127.0.0.1"))
    return f"{'http' if local else 'https'}://{host}"


def site_url() -> str:
    """The website's address with its path, such as https://you.github.io/jodi/."""
    return os.environ.get("SITE_URL", "http://localhost:5173/").rstrip("/") + "/"
