#!/usr/bin/env python3
"""Plays Jodi against a running server and checks every store did its part.

    python3 smoke.py [http://localhost:8096]

Four strangers draw: two circles, a square and a face. The circles must find each other.
It leaves its drawings behind, so run it on a server you are testing, not the live one.
Standard library only.
"""

import json
import math
import random
import sys
import time
import urllib.error
import urllib.request

BASE = (sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8096").rstrip("/") + "/api"


def call(method: str, path: str, body: object = None, token: str | None = None) -> tuple[int, object]:
    data = None if body is None else json.dumps(body).encode()
    request = urllib.request.Request(BASE + path, data=data, method=method)
    request.add_header("Content-Type", "application/json")
    request.add_header("Origin", "http://localhost:5173")
    if token:
        request.add_header("Authorization", f"Bearer {token}")
    for _ in range(12):
        status, answer = _once(request)
        if status != 429:
            return status, answer
        time.sleep(5)  # the edge's per-visitor limits; new players are 6 a minute
    return status, answer


def _once(request: urllib.request.Request) -> tuple[int, object]:
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            raw = response.read()
            return response.status, json.loads(raw) if raw else None
    except urllib.error.HTTPError as error:
        raw = error.read()
        try:
            return error.code, json.loads(raw)
        except ValueError:
            return error.code, raw.decode(errors="replace")


def check(what: str, ok: bool, detail: object = "") -> None:
    print(("ok    " if ok else "FAIL  ") + what + (f"  {detail}" if detail and not ok else ""))
    if not ok:
        sys.exit(1)


def circle(cx: float, cy: float, r: float) -> list[list[list[int]]]:
    return [
        [
            [round(cx + r * math.cos(i / 40 * math.tau)), round(cy + r * math.sin(i / 40 * math.tau)), i * 40]
            for i in range(41)
        ]
    ]


def square(x: float, y: float, s: float) -> list[list[list[int]]]:
    corners = [(x, y), (x + s, y), (x + s, y + s), (x, y + s), (x, y)]
    points = []
    for (a, b), (c, d) in zip(corners, corners[1:], strict=False):
        for k in range(10):
            points.append([round(a + (c - a) * k / 10), round(b + (d - b) * k / 10), len(points) * 40])
    return [points]


def face(cx: float, cy: float, r: float) -> list[list[list[int]]]:
    eyes = [
        [
            [
                round(cx + dx + 12 * math.cos(i / 8 * math.tau)),
                round(cy - r * 0.3 + 12 * math.sin(i / 8 * math.tau)),
                2000 + i * 40,
            ]
            for i in range(9)
        ]
        for dx in (-r * 0.35, r * 0.35)
    ]
    mouth = [
        [round(cx - r * 0.4 + i * r * 0.04), round(cy + r * 0.3 + math.sin(i / 20 * math.pi) * r * 0.2), 3000 + i * 40]
        for i in range(21)
    ]
    return circle(cx, cy, r) + eyes + [mouth]


def draw(name: str, strokes: list[list[list[int]]], caption: str) -> tuple[str, str, str]:
    status, player = call("POST", "/players", {"handle": name})
    check(f"{name} joins", status == 201, player)
    token = player["token"]
    status, drawing = call("POST", "/drawings", {}, token)
    check(f"{name} starts drawing", status == 201, drawing)
    # Two batches, the first sent twice, as a flaky connection would.
    batches = [
        [{"s": i, "p": s} for i, s in enumerate(strokes)][:1],
        [{"s": i, "p": s} for i, s in enumerate(strokes)][1:],
    ]
    for number, batch in enumerate(b for b in batches if b):
        for _ in range(2 if number == 0 else 1):
            status, body = call("POST", f"/drawings/{drawing['id']}/ink", {"batch": number, "strokes": batch}, token)
            check(f"{name} sends ink batch {number}", status == 204, body)
    status, body = call("POST", f"/drawings/{drawing['id']}/finish", {"caption": caption}, token)
    check(f"{name} finishes", status == 202, body)
    return player["id"], token, drawing["id"]


def raw(path: str) -> tuple[int, bytes, str]:
    request = urllib.request.Request(BASE.removesuffix("/api") + path)
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return response.status, response.read(), response.headers.get("Content-Type", "")
    except urllib.error.HTTPError as error:
        return error.code, error.read(), ""


def undo_and_rooms(stamp: str, mark: list[list[list[int]]]) -> None:
    # Undo: the scribble (stroke 1) is drawn, sent, then undone. It must not come back.
    status, player = call("POST", "/players", {"handle": f"undo-{stamp}"})
    token = player["token"]
    status, drawing = call("POST", "/drawings", {}, token)
    strokes = [{"s": 0, "i": 3, "w": 2, "p": circle(500, 500, 300)[0]}, {"s": 1, "p": square(0, 0, 900)[0]}]
    status, body = call("POST", f"/drawings/{drawing['id']}/ink", {"batch": 0, "strokes": strokes}, token)
    check("coloured ink is accepted", status == 204, body)
    status, body = call("POST", f"/drawings/{drawing['id']}/finish", {"caption": "", "removed": [1]}, token)
    check("finish with one stroke undone", status == 202, body)
    status, view = call("GET", f"/drawings/{drawing['id']}")
    check("the undone stroke is gone", len(view["strokes"]) == 1 and view["strokes"][0]["i"] == 3, view)

    # A room: three friends, one round. Two draw circles, one a square.
    names = ["host", "ana", "ben"]
    tokens = []
    for name in names:
        status, p = call("POST", "/players", {"handle": f"{name}-{stamp}"})
        tokens.append((p["id"], p["token"]))
    status, room = call("POST", "/rooms", {"rounds": 1, "seconds": 30}, tokens[0][1])
    check("make a room", status == 201 and room["phase"] == "lobby", room)
    code = room["code"]
    status, body = call("POST", f"/rooms/{code}/next", {}, tokens[0][1])
    check("a room needs two players", status == 409, body)
    for _, t in tokens[1:]:
        status, body = call("POST", f"/rooms/{code}/join", {}, t)
        check("a friend joins", status == 200 and body["joined"], body)
    status, body = call("POST", f"/rooms/{code}/next", {}, tokens[1][1])
    check("only the host starts rounds", status == 403, body)
    status, body = call("POST", f"/rooms/{code}/next", {}, tokens[0][1])
    check("the host starts round 1", status == 200 and body["phase"] == "drawing" and body["prompt"], body)
    shapes = [circle(500, 500, 300) + mark, circle(480, 520, 250) + mark, square(200, 200, 600)]
    drawn = {}
    for (pid, t), strokes in zip(tokens, shapes, strict=True):
        status, d = call("POST", f"/rooms/{code}/draw", {}, t)
        check("start a room drawing", status == 201, d)
        batch = {"batch": 0, "strokes": [{"s": i, "p": stroke} for i, stroke in enumerate(strokes)]}
        call("POST", f"/drawings/{d['id']}/ink", batch, t)
        status, body = call("POST", f"/drawings/{d['id']}/finish", {"caption": ""}, t)
        check("finish a room drawing", status == 202, body)
        drawn[pid] = d["id"]
    status, state = call("GET", f"/rooms/{code}", None, tokens[0][1])
    check("when everyone is done, the round reveals", state["phase"] == "reveal", state)
    results = {}
    for _ in range(60):
        status, results = call("GET", f"/rooms/{code}/rounds/1", None, tokens[1][1])
        if results.get("ready"):
            break
        time.sleep(0.5)
    check("round results arrive", results.get("ready") is True, results)
    pairs = {p["player"]: p for p in results["pairs"]}
    check(
        "the two circles are a mutual pair",
        pairs[tokens[0][0]]["twinPlayer"] == tokens[1][0] and pairs[tokens[0][0]]["mutual"],
        results,
    )
    check("and they count as twins", pairs[tokens[0][0]]["tier"] == "twin", results)
    square_pair = pairs[tokens[2][0]]
    check(
        "a square is nobody's twin: no claim, no bonus",
        square_pair["tier"] == "far" and not square_pair["mutual"] and square_pair["points"] < 47,
        square_pair,
    )
    status, body = call("POST", f"/rooms/{code}/next", {}, tokens[0][1])
    check("after the last round the game ends", body["phase"] == "done" and body["players"][0]["score"] > 0, body)
    status, crowd = call("GET", "/crowd?limit=200")
    check("room drawings stay out of the crowd", not set(drawn.values()) & {x["id"] for x in crowd["drawings"]}, crowd)

    # Sharing
    status, data, kind = raw(f"/share/{drawn[tokens[0][0]]}.png")
    check("share image", status == 200 and kind == "image/png" and data[:4] == b"\x89PNG", (status, kind))
    status, data, kind = raw(f"/share/{drawn[tokens[0][0]]}.gif")
    check("share replay", status == 200 and data[:3] == b"GIF", (status, kind))
    again = [raw(f"/share/{drawn[tokens[0][0]]}.{ext}") for ext in ("png", "gif")]
    check(
        "and both come back from the cache",
        [a[0] for a in again] == [200, 200] and again[0][1][:4] == b"\x89PNG",
        [a[0] for a in again],
    )
    status, data, kind = raw(f"/s/{drawn[tokens[0][0]]}")
    check("link preview page", status == 200 and b"og:image" in data and b"% alike" in data, data[:300])


def twin_of(drawing: str, token: str) -> dict:
    for _ in range(60):
        status, body = call("GET", f"/drawings/{drawing}/twin", None, token)
        if status == 200 and body.get("ready") and body.get("twin"):
            return body
        time.sleep(0.5)
    return body


def main() -> None:
    stamp = str(int(time.time()))[-6:]
    status, today = call("GET", "/today")
    check("today has a prompt", status == 200 and bool(today["prompt"]), today)

    # A squiggle only this run draws, shared by the two circles, so earlier runs' circles can't tie with them.
    rng = random.Random(stamp)
    mark = [[[rng.randint(380, 620), rng.randint(380, 620), 3000 + i * 40] for i in range(12)]]
    a = draw(f"ada-{stamp}", circle(500, 500, 350) + mark, "a perfectly round pancake")
    b = draw(f"bo-{stamp}", circle(500, 500, 340) + mark, "fried egg, no yolk")
    c = draw(f"cy-{stamp}", square(150, 150, 700), "toast")
    d = draw(f"di-{stamp}", face(500, 500, 300), "smiling porridge")

    status, again = call("POST", "/drawings", {}, a[1])
    check("one drawing a day", status == 409, again)

    status, view = call("GET", f"/drawings/{a[2]}")
    check(
        "replay comes back stroke for stroke",
        status == 200 and len(view["strokes"]) == 2 and len(view["strokes"][0]["p"]) == 41,
        view,
    )

    found = twin_of(a[2], a[1])
    check("the round pancake's twin is the other circle", found.get("twin", {}).get("id") == b[2], found)
    check("and they are each other's twin", found.get("mutual") is True, found)
    check("and close enough to be called twins", found.get("tier") == "twin" and found.get("alike", 0) >= 70, found)
    square_twin = twin_of(c[2], c[1])
    check("the toast finds a twin too", bool(square_twin.get("twin")), square_twin)

    status, crowd = call("GET", "/crowd")
    ids = {x["id"] for x in crowd["drawings"]}
    check("all four are in today's crowd", {a[2], b[2], c[2], d[2]} <= ids, crowd)
    check("cards carry a preview path", all(x["preview"].startswith("M") for x in crowd["drawings"]), crowd)

    time.sleep(1.5)  # Elasticsearch makes new documents searchable once a second
    status, hits = call("GET", "/search", None)
    check("search needs a query", status == 422, hits)
    status, hits = call("GET", "/search?q=pancak")
    check("search forgives a typo", status == 200 and a[2] in [x["id"] for x in hits["drawings"]], hits)

    status, renamed = call("PATCH", "/players/me", {"handle": f"ada-renamed-{stamp}"}, a[1])
    check("rename", status == 200, renamed)
    for _ in range(40):
        status, book = call("GET", f"/players/{a[0]}/sketchbook")
        if book["drawings"] and book["drawings"][0]["handle"] == f"ada-renamed-{stamp}":
            break
        time.sleep(0.25)
    check("the new name reaches the cards", book["drawings"][0]["handle"] == f"ada-renamed-{stamp}", book)

    for reporter in (b, c, d):
        status, body = call("POST", f"/drawings/{a[2]}/report", {}, reporter[1])
        check("report", status == 202, body)
    for _ in range(40):
        status, crowd = call("GET", "/crowd")
        if a[2] not in {x["id"] for x in crowd["drawings"]}:
            break
        time.sleep(0.25)
    check("three reports hide it from the crowd", a[2] not in {x["id"] for x in crowd["drawings"]}, crowd)
    time.sleep(16)  # past the twin cache
    found = twin_of(b[2], b[1])
    check("and from twins", found.get("twin", {}).get("id") != a[2], found)
    status, view = call("GET", f"/drawings/{a[2]}")
    check("and from replays", status == 404, view)

    status, body = call("POST", "/drawings", {})
    check("drawing needs a player", status == 401, body)
    undo_and_rooms(stamp, mark)
    print("all good")


if __name__ == "__main__":
    main()
