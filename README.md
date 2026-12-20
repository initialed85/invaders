# invaders

A Space Invaders-style game that runs in the browser. One static page, no build
step, no dependencies, no backend, no tracking, no third-party requests.

Not deployed yet - <https://invaders.dev.initialed85.cc> is the target URL once the CI and
deploy tickets land (see Deployment at the bottom).

## Play

Open the page and press <kbd>START</kbd>.

| | |
|---|---|
| <kbd>&larr;</kbd> <kbd>&rarr;</kbd> / <kbd>A</kbd> <kbd>D</kbd> | move |
| <kbd>SPACE</kbd> / <kbd>W</kbd> | fire |
| <kbd>P</kbd> | pause |
| <kbd>M</kbd> | mute |
| <kbd>R</kbd> | restart |
| drag | touch: slide to move, tap to fire (on-screen buttons appear on touch devices) |

<kbd>ENTER</kbd> and <kbd>SPACE</kbd> also start and resume from the menu, pause and game-over
screens - the focused button takes them, so the panels work without a mouse.

Hold the line. Three rows of invaders are worth 30 / 20 / 10 points, the
mystery ship that crosses the top is worth 50-300, and the four bunkers soak up
fire - yours included - until they crumble. Every wave comes down faster and
lower than the last. Three lives; the high score is kept in `localStorage` on
your own machine and never leaves it.

## Run it

Anything that serves static files works:

```sh
python3 -m http.server -d web 8080
```

or as a container (the shape this repo ships):

```sh
docker build -t invaders .
docker run --rm -p 8080:8080 invaders
```

Then open <http://localhost:8080/>. `/healthz` answers `200 ok` for probes.

The image is `nginxinc/nginx-unprivileged` on port 8080 - no root, no build
step, nothing installed - and copies three files into `/usr/share/nginx/html`.

## Layout

```
web/index.html    markup: canvas, HUD, menu / pause / game-over panels, touch buttons
web/style.css     CRT-green theme; the canvas is scaled with CSS only
web/game.js       the game: fixed 800x600 field, 120Hz physics, sprites, audio, input
Dockerfile        nginx-unprivileged + the three files above
nginx.conf        serves /, /healthz, and correct cache headers
tools/            tests (see below)
```

The canvas backing store is always 800x600 and only CSS scales it, so game
coordinates, hitboxes and speeds are identical on a phone and on a 4K monitor.
Physics runs at a fixed 120Hz with an accumulator, so a slow frame cannot make
bullets tunnel through invaders.

Sprites are baked from ASCII art at load time into offscreen canvases (two
animation frames per invader type), which is why there are no image files.
Sound is generated with the Web Audio API - no audio files either. Nothing in
the page is fetched from anywhere else, including fonts.

## Tests

No dependencies, no browser needed for the first one:

```sh
node tools/smoke.mjs
```

`tools/smoke.mjs` boots the real `web/game.js` in a stubbed DOM (see
`tools/stub.mjs`) and drives it through a whole session: menu, waves, firing,
scoring, bunker damage, lives, game over, restart, keyboard, pause, mute,
touch, and a soak run that checks for `NaN`, unbounded arrays and leaked
timers. It also asserts every sprite is a legal rectangle and bakes to the
size the game thinks it is.

`tools/browser-check.mjs` does the same against a real Chromium (Playwright):
the page paints, a shot hits an invader and the score moves, game over and
restart work, no request leaves the origin, and a phone viewport is usable in
both portrait and landscape.

```sh
docker run --rm -d --name invaders -p 8080:8080 invaders
PLAYWRIGHT_FROM=/path/to/node-with-playwright INVADERS_URL=http://127.0.0.1:8080/ \
  node tools/browser-check.mjs
```

It is optional and not part of any build - the game has no test requirements
at runtime.

## Deployment

Built into a container image and published to `docker.io/initialed85/invaders`,
deployed to the `home-dev` cluster by Argo from `initialed85/home-ops`
(`clusters/dev/applications/invaders/`).

Prior art for the whole chain, follow it rather than inventing a new shape:

- `initialed85/slop-hello` - the smallest app that made it to a live dev host.
- `home-ops/SERVICES.md` - CI (Woodpecker), image publishing, ingress conventions.
- `home-ops/investigations/woodpecker-manual-repo-registration.md` - how to get
  a new repo running in Woodpecker when auto-discovery doesn't pick it up.
