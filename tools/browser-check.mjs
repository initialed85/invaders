/* Headless-browser gameplay check for the served game.
 *
 *   INVADERS_URL=http://127.0.0.1:18080 node tools/browser-check.mjs
 *
 * This drives a real Chromium against a real served copy of the game (the container, not the
 * files on disk) and asserts the things a node stub cannot: that the canvas actually paints,
 * that real key events reach the game, that the DOM HUD and panels update, that no console
 * error fires, that the page phones home to nobody, and that a phone viewport is usable.
 * Screenshots land in $SHOT_DIR (default ./shots) for the PR/ticket.
 *
 * Requires playwright, which is deliberately NOT a dependency of the game - the game itself is
 * three static files with nothing to install. Point PLAYWRIGHT_FROM at a checkout that already
 * has it (ESM ignores NODE_PATH, so it has to be said out loud):
 *
 *   PLAYWRIGHT_FROM=/path/to/a/checkout-with-playwright \
 *   PLAYWRIGHT_BROWSERS_PATH=$HOME/.cache/ms-playwright \
 *   node tools/browser-check.mjs
 *
 * The dependency-free gameplay gate is `node tools/smoke.mjs`; this is the rendering proof.
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

/** playwright from the local install, or from PLAYWRIGHT_FROM if this repo has none. */
async function loadPlaywright() {
  try {
    return await import('playwright');
  } catch {
    if (!process.env.PLAYWRIGHT_FROM) throw new Error("playwright not installed here; set PLAYWRIGHT_FROM=/path/to/a/checkout");
    const req = createRequire(path.join(process.env.PLAYWRIGHT_FROM, 'noop.js'));
    return req('playwright');
  }
}
const { chromium } = await loadPlaywright();

const URL_ = process.env.INVADERS_URL || 'http://127.0.0.1:18080/';
const SHOT_DIR = process.env.SHOT_DIR || path.resolve('shots');
fs.mkdirSync(SHOT_DIR, { recursive: true });

let failures = 0;
const ok = (name, cond, detail) => {
  if (cond) console.log(`ok   - ${name}`);
  else {
    failures++;
    console.log(`FAIL - ${name}${detail ? `: ${detail}` : ''}`);
  }
};

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });

try {
  /* ---------------- desktop ---------------- */
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();

  const consoleErrors = [];
  const pageErrors = [];
  const requests = [];
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  page.on('request', (r) => requests.push(r.url()));
  page.on('requestfailed', (r) => consoleErrors.push(`requestfailed ${r.url()}`));

  await page.goto(URL_, { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.__INVADERS__, null, { timeout: 5000 });

  ok('page loads and exposes the game', true);
  ok('title is INVADERS', (await page.title()) === 'INVADERS', await page.title());

  // Every request must be same-origin: the game ships no CDNs, fonts, analytics or trackers.
  const origin = new URL(URL_).origin;
  const external = requests.filter((u) => !u.startsWith(origin) && !u.startsWith('data:'));
  ok('no third-party requests', external.length === 0, external.join(', '));

  const boot = await page.evaluate(() => ({ phase: window.__INVADERS__.phase(), ink: window.__INVADERS__.ink() }));
  ok('boots to the menu', boot.phase === 'menu', boot.phase);
  ok('canvas paints (ink > 0)', boot.ink > 0, `ink ${boot.ink}`);
  await page.screenshot({ path: path.join(SHOT_DIR, '1-menu.png') });

  /* ---------------- real input starts a game ---------------- */
  await page.click('#btn-start');
  await page.waitForFunction(() => window.__INVADERS__.phase() === 'playing', null, { timeout: 3000 });
  ok('START button begins the game', true);

  const shotsBefore = await page.evaluate(() => window.__INVADERS__.state.shots.length);
  await page.keyboard.down(' ');
  await page.waitForTimeout(60);
  await page.keyboard.up(' ');
  const shotsAfter = await page.evaluate(() => window.__INVADERS__.state.shots.length);
  ok('a real Space keypress fires a shot', shotsAfter > shotsBefore, `${shotsBefore} -> ${shotsAfter}`);

  const xBefore = await page.evaluate(() => window.__INVADERS__.state.player.x);
  await page.keyboard.down('ArrowLeft');
  await page.waitForTimeout(200);
  await page.keyboard.up('ArrowLeft');
  const xAfter = await page.evaluate(() => window.__INVADERS__.state.player.x);
  ok('a real arrow keypress moves the ship', xAfter < xBefore - 5, `${xBefore} -> ${xAfter}`);

  /* ---------------- play: shoot, score, HUD ---------------- */
  // The aim-and-tick loop compresses wall-clock time; the collision, scoring and HUD paths
  // below it are the real ones.
  const played = await page.evaluate(async () => {
    const A = window.__INVADERS__;
    const sleep = () => new Promise((r) => setTimeout(r, 0));
    for (let i = 0; i < 4000 && A.state.score === 0 && A.phase() === 'playing'; i++) {
      const live = A.state.invaders.filter((x) => x.alive);
      if (live.length) {
        A.state.player.x = live[0].x + 16 - A.dims.player.w / 2;
        A.state.player.invuln = 3;
        A.fire();
      }
      A.tick(8);
      if (i % 200 === 0) await sleep();
    }
    return {
      score: A.state.score,
      hud: document.getElementById('score').textContent,
      wave: document.getElementById('wave').textContent,
      phase: A.phase(),
    };
  });
  ok('shots destroy invaders and score', played.score > 0, `score ${played.score}`);
  ok('HUD score matches the game', played.hud === String(played.score), `hud ${played.hud} vs ${played.score}`);
  ok('still playing after a scoring run', played.phase === 'playing', played.phase);
  await page.screenshot({ path: path.join(SHOT_DIR, '2-playing.png') });

  /* ---------------- game over, then restart ---------------- */
  const over = await page.evaluate(async () => {
    const A = window.__INVADERS__;
    A.state.lives = 1;
    A.state.player.invuln = 0;
    A.state.player.alive = true;
    A.state.bombs.push({ x: A.state.player.x + 18, y: 524, vy: 0 });
    for (let i = 0; i < 200 && A.phase() === 'playing'; i++) A.tick(8);
    const panel = document.getElementById('over');
    return {
      phase: A.phase(),
      visible: getComputedStyle(panel).display !== 'none',
      reason: document.getElementById('over-reason').textContent,
      final: document.getElementById('final-score').textContent,
      score: A.state.score,
    };
  });
  ok('running out of lives ends the game', over.phase === 'over', over.phase);
  ok('the game over panel is visible', over.visible);
  ok('the panel shows the final score', over.final === String(over.score), `${over.final} vs ${over.score}`);
  await page.screenshot({ path: path.join(SHOT_DIR, '3-game-over.png') });

  /* ---------------- the panels are keyboard-operable ---------------- */
  // Enter/Space are how a keyboard user activates a panel. They must reach the focused button
  // rather than being swallowed as "fire" - the bug this check exists to keep fixed.
  const focusId = await page.evaluate(() => document.activeElement && document.activeElement.id);
  ok('the panel focuses its primary button', focusId === 'btn-restart', String(focusId));
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.__INVADERS__.phase() === 'playing', null, { timeout: 3000 });
  ok('Enter at game over restarts the game', true);

  await page.evaluate(() => {
    const A = window.__INVADERS__;
    A.state.lives = 1;
    A.state.player.invuln = 0;
    A.state.player.alive = true;
    A.state.bombs.push({ x: A.state.player.x + 18, y: 524, vy: 0 });
    for (let i = 0; i < 200 && A.phase() === 'playing'; i++) A.tick(8);
    document.getElementById('btn-restart').focus();
  });
  await page.keyboard.press(' ');
  await page.waitForFunction(() => window.__INVADERS__.phase() === 'playing', null, { timeout: 3000 });
  ok('Space at game over restarts the game', true);

  await page.keyboard.press('r');
  await page.waitForFunction(() => window.__INVADERS__.phase() === 'playing', null, { timeout: 3000 });
  const reset = await page.evaluate(() => ({
    score: window.__INVADERS__.state.score,
    lives: window.__INVADERS__.state.lives,
    wave: window.__INVADERS__.state.wave,
    hud: document.getElementById('score').textContent,
    overVisible: getComputedStyle(document.getElementById('over')).display !== 'none',
  }));
  ok('R restarts from game over', reset.score === 0 && reset.lives === 3 && reset.wave === 1, JSON.stringify(reset));
  ok('the HUD resets with it', reset.hud === '0' && !reset.overVisible, JSON.stringify(reset));

  /* ---------------- pause ---------------- */
  await page.keyboard.press('p');
  const paused = await page.evaluate(() => ({
    phase: window.__INVADERS__.phase(),
    visible: getComputedStyle(document.getElementById('paused')).display !== 'none',
  }));
  ok('P pauses and shows the pause panel', paused.phase === 'paused' && paused.visible, JSON.stringify(paused));
  const resumeFocus = await page.evaluate(() => document.activeElement && document.activeElement.id);
  await page.keyboard.press(' ');
  await page.waitForFunction(() => window.__INVADERS__.phase() === 'playing', null, { timeout: 3000 });
  ok('Space resumes from the pause panel', resumeFocus === 'btn-resume', String(resumeFocus));

  ok('no page errors', pageErrors.length === 0, pageErrors.join(' | '));
  ok('no console errors', consoleErrors.length === 0, consoleErrors.join(' | '));
  await ctx.close();

  /* ---------------- phone viewport ---------------- */
  const mobile = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 3,
  });
  const mp = await mobile.newPage();
  const mErrors = [];
  mp.on('pageerror', (e) => mErrors.push(String(e)));
  await mp.goto(URL_, { waitUntil: 'load' });
  await mp.waitForFunction(() => !!window.__INVADERS__, null, { timeout: 5000 });

  // Menu geometry: rows must not overlap each other, and the panel must stay on screen.
  const menu = await mp.evaluate(() => {
    const rows = [...document.querySelectorAll('#menu .keys li')].map((li) => li.getBoundingClientRect());
    let overlap = false;
    for (let i = 0; i < rows.length; i++) {
      for (let j = i + 1; j < rows.length; j++) {
        const a = rows[i], b = rows[j];
        const wide = a.left < b.right - 1 && b.left < a.right - 1;   // side-by-side columns are fine
        if (wide && a.top < b.bottom - 1 && b.top < a.bottom - 1) overlap = true;
      }
    }
    const panel = document.getElementById('menu').getBoundingClientRect();
    return {
      rows: rows.length,
      overlap,
      onScreen: panel.top >= -1 && panel.left >= -1 && panel.bottom <= window.innerHeight + 1,
      clipped: [...document.querySelectorAll('#menu *')].some((e) => e.scrollWidth > e.clientWidth + 1),
    };
  });
  ok('phone: menu key rows do not overlap', menu.rows > 0 && !menu.overlap, JSON.stringify(menu));
  ok('phone: menu panel stays on screen', menu.onScreen && !menu.clipped, JSON.stringify(menu));

  await mp.evaluate(() => window.__INVADERS__.start());

  const layout = await mp.evaluate(() => {
    const doc = document.documentElement;
    const touch = document.getElementById('touch');
    const canvas = document.getElementById('game').getBoundingClientRect();
    return {
      overflowX: doc.scrollWidth > window.innerWidth + 1,
      overflowY: doc.scrollHeight > window.innerHeight + 1,
      touchVisible: getComputedStyle(touch).display !== 'none',
      canvasFits: canvas.width <= window.innerWidth + 1 && canvas.height <= window.innerHeight + 1,
      canvasBox: { w: Math.round(canvas.width), h: Math.round(canvas.height) },
    };
  });
  ok('phone: no horizontal overflow', !layout.overflowX, JSON.stringify(layout));
  ok('phone: canvas fits the viewport', layout.canvasFits, JSON.stringify(layout.canvasBox));
  ok('phone: on-screen controls are shown', layout.touchVisible, JSON.stringify(layout));

  // Tap the on-screen fire button and confirm the game reacts.
  const before = await mp.evaluate(() => window.__INVADERS__.state.shots.length);
  await mp.tap('#t-fire');
  await mp.waitForTimeout(80);
  const after = await mp.evaluate(() => window.__INVADERS__.state.shots.length);
  ok('phone: tapping FIRE fires', after > before, `${before} -> ${after}`);
  await mp.screenshot({ path: path.join(SHOT_DIR, '4-mobile.png') });
  ok('phone: no page errors', mErrors.length === 0, mErrors.join(' | '));
  await mobile.close();

  /* ---------------- landscape phone: the controls must not cover the ship ---------------- */
  const land = await browser.newContext({ viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true });
  const lp = await land.newPage();
  const lErrors = [];
  lp.on('pageerror', (e) => lErrors.push(String(e)));
  await lp.goto(URL_, { waitUntil: 'load' });
  await lp.waitForFunction(() => !!window.__INVADERS__, null, { timeout: 5000 });
  await lp.evaluate(() => window.__INVADERS__.start());
  const lLayout = await lp.evaluate(() => {
    const c = document.getElementById('game').getBoundingClientRect();
    const t = document.getElementById('touch').getBoundingClientRect();
    return {
      canvasBottom: Math.round(c.bottom),
      touchTop: Math.round(t.top),
      aspect: +(c.width / c.height).toFixed(2),
      overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
    };
  });
  ok('landscape: playfield clears the thumb controls', lLayout.canvasBottom <= lLayout.touchTop + 1, JSON.stringify(lLayout));
  ok('landscape: field keeps its 4:3 shape', Math.abs(lLayout.aspect - 4 / 3) < 0.02, JSON.stringify(lLayout));
  ok('landscape: no horizontal overflow', !lLayout.overflowX, JSON.stringify(lLayout));
  ok('landscape: no page errors', lErrors.length === 0, lErrors.join(' | '));
  await lp.screenshot({ path: path.join(SHOT_DIR, '5-landscape.png') });
  await land.close();
} finally {
  await browser.close();
}

console.log(failures === 0 ? `\nbrowser-check: PASS (screenshots in ${SHOT_DIR})` : `\nbrowser-check: ${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);