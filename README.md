# Jodi

One drawing prompt a day, the same for everyone. You get sixty seconds, six inks and three pens. Then
Jodi shows you the stranger whose drawing came out most like yours, and replays the two side by side,
stroke by stroke, on one clock. Or open a room, send the link to friends, and play round after round:
everyone draws the same prompt, and the closest pairs score.

*Jodi* (जोडी) means a pair.

![Today's prompt over a field of everyone's drawings, out of focus at different depths](docs/images/today.webp)

The backend is ten services designed in [Covise](https://github.com/Omdeepb69/CoVise) from one
`system.yaml`. It uses six datastores, and each one does a job the others would do badly. The website is
static and served from GitHub Pages. The server runs on one machine, free, behind a Cloudflare tunnel.

## What it does

### Sixty seconds, round the edge of the paper

The clock is the paper's own border: a line that runs out as you draw. The server keeps time, not the
browser. Ink arrives in small batches every two seconds while you draw, so a dropped connection loses
at most two seconds of drawing, and a batch sent twice is stored once.

Under the paper are six inks, three pen sizes, undo and redo. On a keyboard, 1 to 6 pick an ink,
`[` and `]` change the pen, and Ctrl+Z undoes. The ink log is append-only, so undo doesn't delete
anything: finishing tells the server which strokes were undone, and every reader skips them.

![Drawing: the prompt, the paper with its border running out, and the inks, pens and undo below](docs/images/drawing.webp)

### Then the lens finds your twin

When you finish, the page shows today's crowd sharp and your drawing blurred. Once your twin is
found, the focus moves: the crowd goes soft and the two drawings come sharp. Then both replay at the
same speed, so you also see who drew faster.

![Your drawing in ballpoint blue, its twin in red pencil, and how alike they are](docs/images/twins.webp)

"Lay them on top" scales both to the same size, the way the matcher compared them. Where the lines
agree, the two inks mix.

![The two drawings laid over each other](docs/images/overlay.webp)

A twin can be mutual (you are each other's closest) or one-way, and it can change until midnight UTC as
more people draw. The first person of the day doesn't get an empty page: until someone else draws, Jodi
finds their twin among earlier days' drawings and says so. "Whose twin are they?" follows the chain
to the next stranger.

### Sharing

"Share these two" opens a sheet with the picture people will see: both drawings and how alike they
are. The server draws it with Pillow, 1200 × 630, the size chat apps and social sites show. On phones,
Share sends the picture itself. Copy link gives a `/s/{id}` address on the server. Pasted into
WhatsApp, Discord, X or iMessage, it unfolds into that picture, and opening it lands on the pair. Save the
replay (GIF) draws both being drawn, in 32 frames.

![The share sheet: the preview image and the ways to send it](docs/images/share.webp)

### Play with friends

A room has a five-letter code and an invite link, takes 2 to 12 players, and runs 3, 5 or 8 rounds of
30, 45 or 60 seconds. The host starts each round. Everyone draws the same quick prompt, and after
each round you see who drew like whom. A pair scores how alike they are, out of 100, plus 25 if it goes
both ways (unless the two aren't alike at all). At the end, the two who matched most often are named drawing soulmates.

![Round results: each player, whom they drew like, how alike, and the points](docs/images/room-round.webp)

<p>
<img src="docs/images/phone-room-drawing.webp" width="260" alt="Drawing in a room on a phone, dark mode, with who is still drawing">
</p>

Room drawings stay out of the daily crowd, search and sketchbooks, and don't use up your daily
drawing.

### On phones too

<p>
<img src="docs/images/phone-today.webp" width="260" alt="Today's prompt on a phone, dark mode">
<img src="docs/images/phone-twins.webp" width="260" alt="Two twins on a phone, dark mode">
</p>

There are no accounts. Your browser gets a random name (rename it in your sketchbook) and a token that
renews every visit. The sketchbook shows your streak and the last 28 days. The site can be installed
to a phone's home screen. Search covers titles, prompts and names, and forgives typos. Three reports from
different people take a drawing down everywhere.

## Architecture

![Jodi's system in the Covise designer: gateway, api, RabbitMQ and shaper, with Postgres, Redis, Cassandra, Qdrant, MongoDB and Elasticsearch](docs/images/covise-diagram.webp)

This is `server/system.yaml` open in Covise. Each box is a block and each line is a connection; the
label on a line is the client Covise wires into the code (`SQL pool 5`, `CQL LOCAL_QUORUM`,
`drawings publish`). From this one file Covise generates the Docker Compose file, every container's
config, and each service's `gen/` package: connection pools, settings, health checks, the outbox relay
and the RabbitMQ consumer. The game itself lives in each service's `app/` folder, which Covise never
touches.

| Block | Kind | Job |
| --- | --- | --- |
| `gateway` | nginx | The only way into the system. Sends `/api/*` to `api` and spreads it across both copies. |
| `api` | FastAPI, 2 copies | Everything a player does: prompts, drawings, ink, twins, rooms, search, share images. |
| `db` | Postgres | The truth: players, prompts, drawings, reports, and the outbox. |
| `cache` | Redis | What changes every second: open drawings' clocks, live counts, rooms, short caches. |
| `ink` | Cassandra | Every pen point ever drawn. |
| `mq` | RabbitMQ | The `drawings` queue between `api` and `shaper`. |
| `shaper` | Python worker | Turns a finished drawing into a vector, a card and a search entry. |
| `shapes` | Qdrant | One shape vector per drawing, for "who drew it most like me". |
| `cards` | MongoDB | What the crowd, sketchbooks and search results show. |
| `search` | Elasticsearch | Typo-tolerant search over titles, prompts and names. |

### The whole path

Covise draws the system. Two more pieces sit outside it: the website, and the door from the internet.

```mermaid
flowchart LR
  web[Website on GitHub Pages] -->|HTTPS| cf[Cloudflare tunnel]
  cf --> edge[edge nginx<br/>CORS, per-visitor limits]
  edge --> gw[gateway nginx]
  gw --> api[api x2<br/>FastAPI]
  api --> pg[(Postgres<br/>players, drawings, reports, outbox)]
  api --> cas[(Cassandra<br/>every pen point)]
  api --> redis[(Redis<br/>clocks, live counts, caches)]
  api -->|outbox| mq[[RabbitMQ<br/>drawings]]
  mq --> shaper[shaper worker]
  shaper --> cas
  shaper --> qd[(Qdrant<br/>shape vectors)]
  shaper --> mongo[(MongoDB<br/>cards)]
  shaper --> es[(Elasticsearch<br/>search)]
  api -.reads.-> qd & mongo & es
```

1. **The website** is static files on GitHub Pages: React, Vite and TypeScript in `web/`. A GitHub
   Actions workflow (`.github/workflows/pages.yml`) builds it on every push to `main` and writes the
   server's address from `site.json` into the site's `config.json`, which the page reads at start.
2. **The tunnel** (ngrok or Cloudflare's `cloudflared`) dials out from the server. No port is open on
   the machine, and its own address is never shown.
3. **The edge proxy** (`server/edge/`) is the only container the tunnel can reach. It allows a fixed
   list of paths, adds CORS for the website's origin only, and limits each visitor by
   the address the tunnel reports. It is yours, not Covise's: it lives in `docker-compose.override.yml`, which
   Docker Compose merges over the generated file.
4. **The gateway** is Covise's nginx block. It strips `/api` and balances across the two `api` copies.
   Both copies keep nothing in memory between requests, so either can answer anyone.

### The six stores

Each store has one writer. `api` writes the record, the ink and the live state. `shaper` writes the three
stores that are built from them, and `api` only reads those three.

| Store | Holds | Why this one |
| --- | --- | --- |
| Postgres | Players, drawings, reports, the outbox | The truth must be exact. A partial unique index allows one finished daily drawing per player per day, enforced by the database. A report is a primary key, so reporting twice changes nothing. |
| Cassandra | Every pen point, `PRIMARY KEY ((drawing), chunk, stroke)` | Write-heavy and append-only. Each drawing is one partition read in order for a replay, and a resent batch overwrites itself. |
| Redis | Who owns an open drawing and when it started, "drawing right now", day counts, the twin cache, rooms, share images | Short-lived state read on every page load. A room is a few hashes that expire after six hours; each phase change is one Lua compare-and-set, so two hosts' clicks can't start a round twice. |
| Qdrant | One 384-number shape vector per drawing, with its pool (the day, or a room's round), player and hidden as payload | Nearest neighbour inside one pool, excluding your own drawings and hidden ones, in one filtered query. |
| MongoDB | A card per drawing: a simplified SVG path, title, name, counts | The documents the crowd, sketchbooks and search results show, read in one query without touching the ink. |
| Elasticsearch | Titles, prompts and names | Fuzzy search: `pancak` finds "a perfectly round pancake". |

### While you draw

- `POST /drawings` opens a drawing in Postgres and puts its owner and closing time in Redis. Every
  later write checks those two first, so nobody can add ink to someone else's drawing, or after the
  60 seconds are up.
- The page sends the ink in small batches while you draw: `POST /drawings/{id}/ink`, several a second.
  Each batch goes straight into Cassandra, keyed by drawing, batch and stroke, so a batch the phone
  resends overwrites itself instead of doubling the line. Redis counts the points (at most 9,000) and
  keeps the "drawing right now" set that the home page counts.
- Nothing else is touched while the pen moves. The slow work waits for the last stroke.

### From the last stroke to a twin

1. `POST /drawings/{id}/finish` marks the drawing finished in Postgres. In the same transaction it stages a
   `finished` message in the outbox. The drawing and the message commit together or not at all.
2. Covise's outbox relay in `api` publishes the message to RabbitMQ.
3. `shaper` reads the ink from Cassandra and builds the shape vector:
   - The drawing is fitted to a square and drawn thick, then blurred down to 16 × 16 pixels. This records
     where the ink is.
   - In each of 4 × 4 regions, it counts how much of the line runs in each of 8 directions. This records
     which way the lines go, so a circle and a square in the same place still differ.
   - Neither depends on where on the paper you drew, or how big. There is no ML model: numpy and Pillow.
   - Each part is centred before it is normalised. Ink counts are never negative, so without this any two
     drawings overlap a lot, and unrelated ones scored about 0.5.
4. `shaper` writes the card to MongoDB, then the search document, then the vector, in that order. A twin
   is found through its vector, so its card must exist first.
5. `GET /drawings/{id}/twin` asks Qdrant for the nearest drawing in the same pool by someone else. It then
   asks the reverse question to tell whether the match is mutual, and caches the answer in Redis for
   15 seconds. If the day has no one else yet, it searches every earlier day instead.

The score becomes a percentage on one scale for every page, share image and room. On labelled test
drawings, unrelated pairs score about 0.21 and drawings of the same thing about 0.74, so 0.30 reads
as 0% and 0.90 as 100%. From 70% the two are twins. From 47% they are close. Below that, no twin is
claimed: the page says nobody drew it like you yet, shows the closest so far, and sharing sends your
drawing alone as an invitation.

After changing the vector, `docker compose exec api python -m app.admin reshape v3` (any new tag) sends
every drawing through shaper again.

RabbitMQ delivers at least once, so every shaper write is an upsert keyed by the drawing: handling a
message twice leaves the same state as handling it once. A drawing hidden before its `finished` message
arrives stays hidden. A rename and a takedown travel through the same outbox, so they reach every
store.

### Rooms

A room lives only in Redis: a few hashes under `room:<code>` (phase, round, host, players, who has
drawn) that expire six hours after the last move. Postgres holds only the drawings, the same as on a
normal day.

- Each phase change (lobby, drawing, reveal, done) is one Lua script that checks the phase
  and round it expects before writing. If two clicks arrive at once, one script wins and
  the other changes nothing, so a round can't start twice.
- There are no timers on the server. A room moves on when something happens: the last player
  finishes, or anyone asks for the room after the round's clock has run out.
- A round's drawings get their own pool in Qdrant, so its results are the same twin search, only
  among the people in the room.
- The page asks for the room's state every 1.5 seconds. Every answer carries a version number, which
  goes up on every change.

### Reading

The pages read what `shaper` built, never the ink, except for a replay:

| Page | Reads |
| --- | --- |
| Today | Postgres for the prompt, Redis for the day's counts and who is drawing now, MongoDB for the latest 12 cards |
| Your twin | Qdrant for the nearest drawing, MongoDB for both cards, Cassandra for both replays |
| Sketchbook | MongoDB, one query by player |
| Search | Elasticsearch for the ids, then MongoDB for the cards |
| Share image and GIF | Cassandra for the ink, drawn with Pillow, cached in Redis for two minutes |

### The code

| Path | What |
| --- | --- |
| `server/system.yaml` | The architecture. Open it in VS Code with Covise to see and edit the diagram. |
| `server/services/api/app/` | Routes, models, the ink table, the prompts, twins, rooms, share images, the moderation command |
| `server/services/shaper/app/` | The message handler and the shape vector (`shape.py`) |
| `server/services/*/gen/`, `server/docker-compose.yml`, `server/infra/` | Generated by Covise. Rewritten on every generate. |
| `server/docker-compose.override.yml`, `server/edge/` | The public door: edge proxy and the two kinds of tunnel |
| `server/smoke.py` | Plays the whole game against a server and checks each store did its part |
| `web/` | The website: Vite, React, TypeScript, no UI library |

## Set it up

### What you need

- Linux or macOS with Docker and Docker Compose 2.24.4 or newer.
- About 5 GB of free memory and 10 GB of disk. The services' memory limits add up to about 4.5 GB,
  mostly Cassandra, Elasticsearch and MongoDB.
- Node.js 20.19 or newer, to build the website.
- A GitHub account, for the website.

Every image the server uses is also built for ARM, so an ARM cloud machine should work. So far it has been tested on x86 only.

### 1. Get your own copy

Fork this repo on GitHub, then clone your fork:

```sh
git clone https://github.com/<you>/jodi.git
cd jodi
```

### 2. Run the setup script

```sh
./setup.sh
```

It checks your tools, writes random passwords to `server/.env` (git-ignored: keep a copy, because the
databases only open with these passwords), builds the two services, starts all of them with a free
Cloudflare quick tunnel, and points `web/public/config.json` at the tunnel. The first start takes a
minute or two: Cassandra and Elasticsearch are slow to wake.

Run it again any time. It keeps existing passwords and never deletes drawings.

### Try it on one computer first

```sh
./setup.sh --local
cd web && npm ci && npm run dev
```

Then open http://localhost:5173. Check the whole backend with:

```sh
python3 server/smoke.py
```

The smoke test leaves its drawings behind, so don't run it against the server real people use.

## Publish the website

The first time, give it the server's public address (`setup.sh` prints it):

```sh
./publish.sh --api https://<your tunnel address>
```

It writes the address into `site.json`, commits it, and pushes `main`. Once, in your fork's settings,
under **Pages**, set **Source** to **GitHub Actions**. From then on the `Pages` workflow builds `web/`
and serves it on every push to `main` that changes the site or `site.json`. You can follow it in the
repo's **Actions** tab. The site appears at `https://<you>.github.io/jodi/`.

After that, plain `./publish.sh` keeps whatever server the site already talks to. The server keeps the
site pointed at itself: `server/live.sh sync` commits a new `site.json` to `main`, and nothing else,
whenever the tunnel's address changes. With a fixed address (ngrok or a named tunnel) that never happens.

## Hosting it for real people, for free

The website costs nothing on GitHub Pages. The server needs one always-on machine and a way in.

### The machine

Measured with every service running and idle, Jodi uses about **2 GB of memory**. Cassandra and
Elasticsearch take 600 MB each, everything else is small. Its memory limits add up to 5.3 GB, so plan
for 8 GB, or 4 GB plus swap at a pinch. Every image runs on both Arm and x86.

| Option | Cost | Notes |
| --- | --- | --- |
| Oracle Cloud Always Free, Ampere A1 (Arm) | Free | Up to 2 cores and 12 GB in total, as of 2026: plenty for Jodi. Oracle reclaims free machines that look idle for a week: under 20% on CPU, network and memory all at once. Create it with 2 cores and **8 GB**, not all 12: Jodi's 2 GB is then above the memory line. New machines can be scarce in busy regions. Keep backups. |
| Hetzner CAX21 (Arm, 4 cores, 8 GB) | About €11 a month with an IPv4 address | The most predictable. CAX11 (4 GB) is about €6.50 but tight. Prices rose in 2026, and these plans have been hard to order at times. |
| Your own computer | Free | Fine for a weekend with friends. The site is down when the computer sleeps. |

### Setting up the server

On a fresh Ubuntu 22.04 or 24.04 machine:

```sh
git clone https://github.com/<you>/jodi && cd jodi
sudo server/provision.sh
```

`provision.sh` installs Docker, adds 4 GB of swap, sets the kernel limit Elasticsearch needs, turns on
automatic security updates, and caps Docker's logs. It also installs three systemd units:

| Unit | What it does |
| --- | --- |
| `jodi.service` | Starts Jodi and its tunnel at boot |
| `jodi-sync.timer` | Every 5 minutes, points the website at the tunnel's current address |
| `jodi-backup.timer` | Every night at 03:30 UTC, backs up the drawings, keeping 14 |

It makes a deploy key so the server can update `site.json`, and prints the page where you add it, with
**Allow write access** ticked. A deploy key reaches this one repository and nothing else on your account.
Then log out and back in, run `./setup.sh`, and `sudo systemctl start jodi jodi-sync.timer jodi-backup.timer`.
No port needs to be open except SSH: the tunnel dials out.

### The door: a tunnel

The tunnel connects outward from your machine, so you open no ports and the machine's address stays
private. Jodi's traffic is small JSON and images. There are three kinds; `TUNNEL` in `server/.env`
picks one.

- **ngrok** (`TUNNEL=ngrok`): a free ngrok account comes with one fixed `*.ngrok-free.dev` address, so
  links never change and no domain is needed. Find it in the ngrok dashboard under **Domains**, then
  add to `server/.env`:

  ```sh
  TUNNEL=ngrok
  NGROK_AUTHTOKEN=<your authtoken, from the dashboard or ~/.config/ngrok/ngrok.yml>
  PUBLIC_URL=https://<your-domain>.ngrok-free.dev
  ```

  Then run `server/live.sh start` and `./publish.sh --api <that address>`. The free plan shows a
  warning page to browsers that visit an ngrok address directly. The website sends the header that
  skips it, so players never see it. A person who opens a shared link sees the warning once before it
  forwards them to the site; chat apps' link previews are not affected. The free plan also caps
  traffic each month, enough for a launch with friends.

- **Quick tunnel** (the default, `TUNNEL=quick` in `server/.env`): free, no account and no domain. Its
  `trycloudflare.com` address changes whenever the tunnel restarts. `jodi-sync.timer` republishes the
  new address within 5 minutes, and GitHub Pages can take a few more to serve it. Cloudflare offers quick
  tunnels for testing, with no uptime promise and a cap on requests in flight. Fine for a launch with
  friends.
- **Named tunnel** (`TUNNEL=named`): one fixed address on your own domain, so links never change. A
  `.xyz` domain is about $1 for the first year and about $11 a year after. In the Cloudflare dashboard,
  open Zero Trust, then Networks, then Tunnels. Create a tunnel, add a public hostname such as
  `api.yourdomain.com` pointing to the service `http://edge:8080`, and copy its token. Then add to
  `server/.env`:

  ```sh
  TUNNEL=named
  TUNNEL_TOKEN=<the token>
  PUBLIC_URL=https://api.yourdomain.com
  ```

  Then run `server/live.sh start` and `server/live.sh sync`.

### Backups

`server/live.sh backup` saves the two stores that hold the truth: Postgres (players, drawings, reports)
and the ink in Cassandra. It also copies `server/.env`, into `server/backups/<date>/`, readable only by you.
Cards, search and shapes are built from those two, so they need no backup. Copy the folder off the
machine now and then: `scp -r server:jodi/server/backups .`

To bring a server back, on a fresh machine set up as above:

```sh
server/live.sh restore server/backups/<date>
```

It loads Postgres and the ink, checks that every ink row arrived, then sends every drawing through
shaper again, which rebuilds the cards, search and shapes.

### What protects it

- Only the edge proxy is reachable from the tunnel. It answers a fixed list of paths and returns 404
  for everything else, including the API's docs.
- CORS allows only your website's origin.
- Per-visitor limits use the visitor's real address: Cloudflare's `CF-Connecting-IP`, or the last
  `X-Forwarded-For` entry, the one ngrok adds:
  - new players: 6 a minute
  - starting a drawing: 20 a minute
  - ink: 15 batches a second
  - reads: 30 a second
  - share images: 4 a second, each drawn once and kept for two minutes
  - plus a cap of 400 requests a second for the whole server
- The server checks every pen point: on the paper, within the time, at most 9,000 per drawing.
- A room holds at most 12 players, only its host can start a round, and it expires six hours after
  its last move.
- Each drawing's clock and owner live in Redis, so nobody can add ink to someone else's drawing, or add
  any after time is up.
- The database ports, Cassandra, Elasticsearch, Qdrant and MongoDB are not published at all. The gateway
  and the RabbitMQ console listen only on 127.0.0.1.

## Running it

```sh
server/live.sh start           # everything, with the tunnel from .env
server/live.sh start --local   # everything, no tunnel
server/live.sh status          # services and the public address
server/live.sh logs shaper     # follow one service
server/live.sh hide <id>       # take a drawing down now (the 10 characters after #/d/ in its link)
server/live.sh sync            # point the website at this server's current address
server/live.sh backup          # save the drawings to server/backups/
server/live.sh restore <dir>   # bring them back on a fresh server
server/live.sh stop
```

The RabbitMQ console is at http://localhost:15674 (user `app`, password `MQ_PASSWORD` from
`server/.env`). It shows the `drawings` queue and its dead letters. The `otel-collector` service receives
traces from every service, and Covise's live view in VS Code draws them on the diagram as they happen.

## Changing it

The prompts are in `server/services/api/app/prompts.py`, one a day in order. To change the architecture,
edit `server/system.yaml`, or the diagram in VS Code with Covise, and run **Covise: Generate**. It
rewrites only the generated files. Your code in `app/` stays as it is.
