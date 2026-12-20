/* INVADERS
 *
 * A Space Invaders-style game in one file. No build step, no dependencies, no assets:
 * sprites are bitmaps written as strings and pre-rendered to offscreen canvases, sound is
 * synthesised with WebAudio, everything else is fillRect.
 *
 * Shape of the file:
 *   sprites + palette      pixel art as strings
 *   state (S)              everything mutable lives here, nothing hides in closures
 *   waves / entities       setup, spawning, marching
 *   update(dt)             simulation, fixed timestep
 *   render()               draw, scaled from a fixed 800x600 logical space
 *   input                  keyboard + touch + on-screen buttons
 *   audio                  three synthesised blips, lazily created after a user gesture
 *   window.__INVADERS__    the seam tools/smoke.mjs and the headless check drive
 *
 * Coordinates are logical (800x600) and never change with device size: the canvas backing
 * store is scaled by devicePixelRatio and the CSS box is letterboxed, so gameplay is
 * identical on a phone and a 4K monitor and tests can assert on real numbers.
 */
(() => {
  'use strict';

  /* ============================ constants ============================ */

  const W = 800;                 // logical play field width
  const H = 600;                 // logical play field height
  const GROUND_Y = 566;          // invaders landing here ends the game
  const HUD_H = 44;              // DOM HUD overlays the top; keep play clear of it

  // 39x21 is the baked ship sprite at scale 3; the hitbox matches the pixels, not a fudge factor.
  // Three shots in flight (not the arcade's one) because aim is coarse on a phone and a
  // 0.9s round trip otherwise makes later waves a war of attrition rather than a march.
  const PLAYER = { w: 39, h: 21, y: 524, speed: 320, cooldown: 0.14, maxShots: 3 };
  const BULLET = { w: 3, h: 12, speed: 620 };
  const BOMB = { w: 3, h: 11, speed: 210 };

  const GRID = { cols: 11, gapX: 54, gapY: 38, stepX: 9, dropY: 17 };
  const ROWS_BY_WAVE = (wave) => Math.min(5, 3 + Math.floor(wave / 2));  // 3,3,4,4,5,...
  const MARCH_BASE = (wave) => Math.max(0.09, 0.62 - (wave - 1) * 0.045); // seconds per step
  const START_TOP = (wave) => 78 + Math.min(9, wave - 1) * 11;           // lower each wave
  const BOMB_RATE = (wave) => Math.min(5.5, 0.55 + (wave - 1) * 0.35);   // shots/sec from the swarm
  const MAX_BOMBS = (wave) => Math.min(7, 2 + Math.floor(wave / 2));

  const EXTRA_LIFE_EVERY = 1500;   // classic 1500-point bonus
  const MAX_LIVES = 5;
  const BEST_KEY = 'invaders-best';
  const MUTE_KEY = 'invaders-muted';

  /* ============================ sprites ============================
   * '#' = pixel on, '.' = off. Two frames per invader for the classic march.
   */

  const SPR = {
    squid: [
      [
        '..#.....#..',
        '...#...#...',
        '..#######..',
        '.##.###.##.',
        '###########',
        '#.#######.#',
        '#.#.....#.#',
        '...##.##...',
      ],
      [
        '..#.....#..',
        '#..#...#..#',
        '#.#######.#',
        '###.###.###',
        '###########',
        '.#########.',
        '..#.....#..',
        '.#.......#.',
      ],
    ],
    crab: [
      [
        '#...#....#...#',
        '.#..#....#..#.',
        '##############',
        '.###..###..###',
        '##############',
        '...##....##...',
        '..##..##..##..',
        '.##........##.',
      ],
      [
        '.#..#....#..#.',
        '#...######...#',
        '##############',
        '.##..####..##.',
        '.############.',
        '..##......##..',
        '.#..######..#.',
        '##..........##',
      ],
    ],
    octopus: [
      [
        '....####....',
        '.##########.',
        '############',
        '###..##..###',
        '############',
        '...##..##...',
        '..##.##.##..',
        '##..........',
      ],
      [
        '....####....',
        '.##########.',
        '############',
        '###..##..###',
        '############',
        '..###..###..',
        '.##..##..##.',
        '..##....##..',
      ],
    ],
    ufo: [
      '.....######.....',
      '...##########...',
      '..############..',
      '.##.##.##.##.##.',
      '################',
      '..###..##..###..',
      '...##........##.',
    ],
    ship: [
      '......#......',
      '.....###.....',
      '.....###.....',
      '.###########.',
      '#############',
      '#############',
      '#############',
    ],
  };

  const PALETTE = {
    squid: '#41ff8f',
    crab: '#7ad7ff',
    octopus: '#ffd166',
    ufo: '#ff5d73',
    ship: '#d7f5e3',
    boom: '#ff9f43',
    bunker: '#41ff8f',
    bullet: '#ffffff',
    bomb: '#ff5d73',
  };

  /* ============================ canvases ============================ */

  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d', { alpha: false });

  let DPR = 1;

  /** Pre-render one sprite frame to an offscreen canvas, scaled and tinted. */
  function bake(rows, color, scale) {
    const w = rows[0].length * scale;
    const h = rows.length * scale;
    const c = document.createElement('canvas');
    c.width = Math.max(1, w);
    c.height = Math.max(1, h);
    const g = c.getContext('2d');
    g.fillStyle = color;
    for (let y = 0; y < rows.length; y++) {
      const row = rows[y];
      for (let x = 0; x < row.length; x++) {
        if (row[x] === '#') g.fillRect(x * scale, y * scale, scale, scale);
      }
    }
    return c;
  }

  /** Baked sprite cache: key -> canvas. Sprites are few and fixed, so this is just memoised. */
  const BAKED = new Map();
  /** Single-frame sprites are stored flat (a list of rows); multi-frame ones nest a list per frame. */
  function framesOf(name) {
    const def = SPR[name];
    return typeof def[0] === 'string' ? [def] : def;
  }

  function sprite(name, frame, color, scale) {
    const key = `${name}|${frame}|${color}|${scale}`;
    let c = BAKED.get(key);
    if (!c) {
      const frames = framesOf(name);
      c = bake(frames[frame] || frames[0], color, scale);
      BAKED.set(key, c);
    }
    return c;
  }

  /* ============================ state ============================ */

  const S = {
    phase: 'menu',        // menu | playing | paused | over
    overReason: '',
    score: 0,
    best: 0,
    lives: 3,
    wave: 1,
    nextLifeAt: EXTRA_LIFE_EVERY,
    player: { x: W / 2 - PLAYER.w / 2, alive: true, cooldown: 0, invuln: 0 },
    invaders: [],         // { col, row, x, y, kind, alive }
    swarm: { dir: 1, timer: 0, frame: 0, alive: 0 },
    shots: [],            // player bullets
    bombs: [],
    bunkers: [],          // { x, y, cells: Uint8Array, cols, rows, cw, ch }
    ufo: null,
    ufoTimer: 18,
    particles: [],        // explosions / score pops
    shake: 0,
    stars: [],
    time: 0,
    muted: false,
  };

  /* ============================ setup ============================ */

  function makeStars() {
    const stars = [];
    for (let i = 0; i < 70; i++) {
      stars.push({
        x: Math.random() * W,
        y: Math.random() * H,
        r: Math.random() < 0.85 ? 1 : 2,
        tw: Math.random() * Math.PI * 2,
      });
    }
    return stars;
  }

  /** Invader kinds by row, top row worth most: 30 / 20 / 10 (classic). */
  function kindFor(row, rows) {
    if (row === 0) return 'squid';
    if (row < Math.ceil(rows * 0.5)) return 'crab';
    return 'octopus';
  }

  const POINTS = { squid: 30, crab: 20, octopus: 10, ufo: 0 };

  function invaderScale(kind) {
    return kind === 'squid' ? 3 : kind === 'crab' ? 3 : 3;
  }

  function makeBunker(cx, y) {
    // 14 x 9 cells of 4px: a chunky shield with chamfered top corners and an arched doorway at
    // the bottom centre, the shape bullets chew through.
    const cols = 14;
    const rows = 9;
    const cw = 4;
    const cells = new Uint8Array(cols * rows);
    for (let ry = 0; ry < rows; ry++) {
      for (let rx = 0; rx < cols; rx++) {
        // Chamfer the top corners so the shield reads as a dome rather than a brick.
        const corner = (ry === 0 && (rx < 2 || rx > cols - 3)) || (ry === 1 && (rx < 1 || rx > cols - 2));
        // Doorway: the bottom three rows, minus a couple of cells either side, stay open.
        const door = ry >= rows - 3 && rx > 4 && rx < cols - 5;
        if (!corner && !door) cells[ry * cols + rx] = 1;
      }
    }
    return { x: cx - (cols * cw) / 2, y, cols, rows, cw, ch: cw, cells };
  }

  function makeBunkers() {
    const out = [];
    const y = 470;
    for (let i = 0; i < 4; i++) out.push(makeBunker(90 + i * 206, y));
    return out;
  }

  function startWave(wave) {
    const rows = ROWS_BY_WAVE(wave);
    const top = START_TOP(wave);
    const invaders = [];
    const gridW = (GRID.cols - 1) * GRID.gapX;
    const left = (W - gridW) / 2;
    for (let row = 0; row < rows; row++) {
      const kind = kindFor(row, rows);
      for (let col = 0; col < GRID.cols; col++) {
        invaders.push({
          col, row, kind,
          x: left + col * GRID.gapX,
          y: top + row * GRID.gapY,
          alive: true,
        });
      }
    }
    S.invaders = invaders;
    S.swarm = { dir: 1, timer: 0, frame: 0, alive: invaders.length };
    S.bombs.length = 0;
    S.shots.length = 0;
    S.ufo = null;
    S.ufoTimer = Math.max(6, 20 - wave);
    S.wave = wave;
  }

  function startGame() {
    S.score = 0;
    fireLatch.pending = false;
    S.lives = 3;
    S.nextLifeAt = EXTRA_LIFE_EVERY;
    S.player = { x: W / 2 - PLAYER.w / 2, alive: true, cooldown: 0, invuln: 1.2 };
    S.particles.length = 0;
    S.shake = 0;
    S.bunkers = makeBunkers();
    S.overReason = '';
    startWave(1);
    S.phase = 'playing';
    syncHud(true);
    hidePanels();
    tone('start');
  }

  function gameOver(reason) {
    if (S.phase === 'over') return;
    S.phase = 'over';
    S.overReason = reason;
    if (S.score > S.best) {
      S.best = S.score;
      try { localStorage.setItem(BEST_KEY, String(S.best)); } catch (e) { /* private mode */ }
    }
    tone('over');
    showPanel('over');
    syncHud(true);
  }

  /* ============================ entities ============================ */

  function playerFire() {
    const p = S.player;
    if (S.phase !== 'playing' || !p.alive || p.cooldown > 0) return false;
    if (S.shots.length >= PLAYER.maxShots) return false;
    S.shots.push({ x: p.x + PLAYER.w / 2 - BULLET.w / 2, y: PLAYER.y - BULLET.h, vy: -BULLET.speed });
    p.cooldown = PLAYER.cooldown;
    tone('shoot');
    return true;
  }

  function invaderBounds() {
    let minX = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const iv of S.invaders) {
      if (!iv.alive) continue;
      const w = SPR[iv.kind][0][0].length * invaderScale(iv.kind);
      minX = Math.min(minX, iv.x);
      maxX = Math.max(maxX, iv.x + w);
      maxY = Math.max(maxY, iv.y + SPR[iv.kind].length * invaderScale(iv.kind));
    }
    return { minX, maxX, maxY, empty: minX === Infinity };
  }

  /** The classic march: the whole swarm steps sideways; on touching an edge it drops and turns. */
  function stepSwarm() {
    const b = invaderBounds();
    if (b.empty) return;
    const margin = 26;
    let dir = S.swarm.dir;
    let dropped = false;
    if ((dir > 0 && b.maxX + GRID.stepX > W - margin) || (dir < 0 && b.minX - GRID.stepX < margin)) {
      // At an edge the swarm spends its step dropping and turning instead of moving sideways.
      dir = -dir;
      for (const iv of S.invaders) if (iv.alive) iv.y += GRID.dropY;
      dropped = true;
    }
    S.swarm.dir = dir;
    if (!dropped) {
      for (const iv of S.invaders) if (iv.alive) iv.x += GRID.stepX * dir;
      S.swarm.frame ^= 1;
    }
    tone('march');
  }

  function marchInterval() {
    const total = ROWS_BY_WAVE(S.wave) * GRID.cols;
    const left = Math.max(1, S.swarm.alive);
    // Fewer invaders left => the swarm snaps along faster (the classic tension curve).
    return MARCH_BASE(S.wave) * (0.16 + 0.84 * (left / total));
  }

  function dropBomb() {
    if (S.bombs.length >= MAX_BOMBS(S.wave)) return;
    // Only the bottom-most invader of a column may fire, so shots come from the front line.
    const columns = new Map();
    for (const iv of S.invaders) {
      if (!iv.alive) continue;
      const cur = columns.get(iv.col);
      if (!cur || iv.y > cur.y) columns.set(iv.col, iv);
    }
    if (!columns.size) return;
    const shooters = [...columns.values()];
    const iv = shooters[(Math.random() * shooters.length) | 0];
    S.bombs.push({ x: iv.x + SPR[iv.kind][0].length * invaderScale(iv.kind) / 2 - BOMB.w / 2, y: iv.y + 22, vy: BOMB.speed + (S.wave - 1) * 9 });
  }

  function maybeSpawnUfo(dt) {
    if (S.ufo) return;
    S.ufoTimer -= dt;
    if (S.ufoTimer > 0) return;
    if (S.swarm.alive < 8) { S.ufoTimer = 10; return; }   // no free rides in the endgame
    const fromLeft = Math.random() < 0.5;
    S.ufo = { x: fromLeft ? -60 : W + 60, y: 58, vx: (fromLeft ? 1 : -1) * 132, scored: false };
    S.ufoTimer = Math.max(9, 22 - S.wave) + Math.random() * 8;
    tone('ufo');
  }

  function explode(x, y, color, count) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 40 + Math.random() * 150;
      S.particles.push({
        kind: 'bit', x, y,
        vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
        life: 0.35 + Math.random() * 0.45, max: 0.8, color,
      });
    }
  }

  function popScore(x, y, text) {
    S.particles.push({ kind: 'pop', x, y, vx: 0, vy: -34, life: 0.8, max: 0.8, color: '#d7f5e3', text });
  }

  function addScore(points, x, y) {
    S.score += points;
    popScore(x, y, `+${points}`);
    while (S.score >= S.nextLifeAt) {
      S.nextLifeAt += EXTRA_LIFE_EVERY;
      if (S.lives < MAX_LIVES) {
        S.lives++;
        popScore(W / 2, H / 2, 'EXTRA LIFE');
        tone('life');
      }
    }
  }

  function killInvader(iv, x, y) {
    iv.alive = false;
    S.swarm.alive--;
    addScore(POINTS[iv.kind] || 10, x, y - 12);
    explode(x, y, PALETTE[iv.kind] || '#fff', 12);
    tone('kill');
    syncHud();
  }

  function hurtPlayer() {
    const p = S.player;
    if (!p.alive || p.invuln > 0) return;
    p.alive = false;
    S.lives--;
    S.shake = 0.5;
    explode(p.x + PLAYER.w / 2, PLAYER.y + PLAYER.h / 2, PALETTE.ship, 26);
    tone('death');
    syncHud(true);
    if (S.lives <= 0) {
      gameOver('the swarm got through');
      return;
    }
    // Brief pause, then respawn in the middle with a moment of invulnerability.
    p.respawn = 1.1;
  }

  /** Carve a hole in a bunker where a bullet or bomb landed. */
  function chewBunker(bunker, px, py, radius) {
    let hit = false;
    const cx = Math.floor((px - bunker.x) / bunker.cw);
    const cy = Math.floor((py - bunker.y) / bunker.ch);
    const r = radius;
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        const rx = cx + dx;
        const ry = cy + dy;
        if (rx < 0 || ry < 0 || rx >= bunker.cols || ry >= bunker.rows) continue;
        if (dx * dx + dy * dy > r * r + 0.4) continue;
        const i = ry * bunker.cols + rx;
        if (bunker.cells[i]) {
          bunker.cells[i] = 0;
          hit = true;
        }
      }
    }
    return hit;
  }

  function bunkerHit(bunker, x, y, w, h, r) {
    // Sample the projectile's box against the cell grid; a few points is plenty at this scale.
    for (let i = 0; i <= 4; i++) {
      const py = y + (h * i) / 4;
      const px = x + w / 2;
      if (px < bunker.x || px > bunker.x + bunker.cols * bunker.cw) continue;
      if (py < bunker.y || py > bunker.y + bunker.rows * bunker.ch) continue;
      if (chewBunker(bunker, px, py, r)) return true;
    }
    return false;
  }

  /* ============================ simulation ============================ */

  function updateParticles(dt) {
    for (let i = S.particles.length - 1; i >= 0; i--) {
      const p = S.particles[i];
      p.life -= dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (p.kind === 'bit') p.vy += 260 * dt;
      if (p.life <= 0) S.particles.splice(i, 1);
    }
    if (S.shake > 0) S.shake = Math.max(0, S.shake - dt);
  }

  function update(dt) {
    S.time += dt;
    const p = S.player;

    // --- player ---
    if (p.alive) {
      let vx = 0;
      if (input.left) vx -= PLAYER.speed;
      if (input.right) vx += PLAYER.speed;
      p.x = Math.max(14, Math.min(W - PLAYER.w - 14, p.x + vx * dt));
      if (p.cooldown > 0) p.cooldown -= dt;
      if (p.invuln > 0) p.invuln -= dt;
      // A held button keeps firing at the cooldown rate; a tap fires once via the latch.
      if (input.fire || fireLatch.pending) {
        playerFire();
        fireLatch.pending = false;
      }
    } else if (p.respawn !== undefined) {
      p.respawn -= dt;
      fireLatch.pending = false;   // a shot fired into the respawn gap would be a freebie
      if (p.respawn <= 0) {
        p.respawn = undefined;
        p.alive = true;
        p.x = W / 2 - PLAYER.w / 2;
        p.invuln = 1.6;
        p.cooldown = 0;
      }
    }

    // --- swarm march ---
    S.swarm.timer += dt;
    if (S.swarm.timer >= marchInterval()) {
      S.swarm.timer = 0;
      stepSwarm();
    }

    // --- swarm gunfire ---
    if (Math.random() < BOMB_RATE(S.wave) * dt) dropBomb();

    // --- mystery ship ---
    maybeSpawnUfo(dt);
    if (S.ufo) {
      S.ufo.x += S.ufo.vx * dt;
      if (S.ufo.x < -80 || S.ufo.x > W + 80) S.ufo = null;
    }

    // --- player shots ---
    for (let i = S.shots.length - 1; i >= 0; i--) {
      const s = S.shots[i];
      s.y += s.vy * dt;
      if (s.y + BULLET.h < HUD_H - 20) { S.shots.splice(i, 1); continue; }

      let gone = false;

      // bunkers first: your own shots chew your cover, as they should
      for (const b of S.bunkers) {
        if (bunkerHit(b, s.x, s.y, BULLET.w, BULLET.h, 1)) { gone = true; break; }
      }
      if (gone) { S.shots.splice(i, 1); continue; }

      for (const iv of S.invaders) {
        if (!iv.alive) continue;
        const iw = SPR[iv.kind][0].length * invaderScale(iv.kind);
        const ih = SPR[iv.kind].length * invaderScale(iv.kind);
        if (s.x + BULLET.w < iv.x || s.x > iv.x + iw) continue;
        if (s.y + BULLET.h < iv.y || s.y > iv.y + ih) continue;
        killInvader(iv, s.x + BULLET.w / 2, s.y);
        S.shots.splice(i, 1);
        gone = true;
        break;
      }
      if (gone) continue;

      if (S.ufo && !S.ufo.scored) {
        const uw = SPR.ufo[0].length * 3;
        const uh = SPR.ufo.length * 3;
        if (s.x + BULLET.w > S.ufo.x && s.x < S.ufo.x + uw && s.y + BULLET.h > S.ufo.y && s.y < S.ufo.y + uh) {
          const bonus = [50, 100, 150, 200, 300][(Math.random() * 5) | 0];
          S.ufo.scored = true;
          addScore(bonus, S.ufo.x + uw / 2, S.ufo.y);
          explode(S.ufo.x + uw / 2, S.ufo.y + uh / 2, PALETTE.ufo, 20);
          S.ufo = null;
          S.shots.splice(i, 1);
          tone('ufohit');
          continue;
        }
      }
    }

    // --- bombs ---
    for (let i = S.bombs.length - 1; i >= 0; i--) {
      const b = S.bombs[i];
      b.y += b.vy * dt;
      if (b.y > GROUND_Y) { S.bombs.splice(i, 1); continue; }

      let gone = false;
      for (const bunker of S.bunkers) {
        if (bunkerHit(bunker, b.x, b.y, BOMB.w, BOMB.h, 1)) { gone = true; break; }
      }
      if (gone) { S.bombs.splice(i, 1); continue; }

      if (p.alive && p.invuln <= 0) {
        const overlap =
          b.x + BOMB.w > p.x && b.x < p.x + PLAYER.w &&
          b.y + BOMB.h > PLAYER.y && b.y < PLAYER.y + PLAYER.h;
        if (overlap) {
          S.bombs.splice(i, 1);
          hurtPlayer();
          continue;
        }
      }
    }

    // --- invaders reach the ground, or the swarm is wiped ---
    const bounds = invaderBounds();
    if (!bounds.empty && bounds.maxY >= GROUND_Y) {
      gameOver('they landed');
      return;
    }
    if (bounds.empty) {
      startWave(S.wave + 1);
      S.player.invuln = Math.max(S.player.invuln, 0.8);
      popScore(W / 2, H / 2 - 40, `WAVE ${S.wave}`);
      tone('wave');
      syncHud(true);
      return;
    }

    updateParticles(dt);
  }

  /* ============================ rendering ============================ */

  function resize() {
    DPR = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(W * DPR);
    canvas.height = Math.round(H * DPR);
    ctx.imageSmoothingEnabled = false;
  }

  function blit(img, x, y) {
    ctx.drawImage(img, Math.round(x), Math.round(y));
  }

  function drawSpriteCentre(name, frame, cx, cy, color, scale) {
    const img = sprite(name, frame, color, scale);
    blit(img, cx - img.width / 2, cy - img.height / 2);
  }

  function render() {
    ctx.save();
    ctx.scale(DPR, DPR);

    // backdrop
    ctx.fillStyle = '#05060a';
    ctx.fillRect(0, 0, W, H);

    // stars (twinkle is cheap: one sin per star)
    for (const st of S.stars) {
      const a = 0.25 + 0.35 * (0.5 + 0.5 * Math.sin(S.time * 1.6 + st.tw));
      ctx.fillStyle = `rgba(215,245,227,${a.toFixed(3)})`;
      ctx.fillRect(st.x | 0, st.y | 0, st.r, st.r);
    }

    if (S.shake > 0) {
      const m = S.shake * 9;
      ctx.translate((Math.random() - 0.5) * m, (Math.random() - 0.5) * m);
    }

    // bunkers
    ctx.fillStyle = PALETTE.bunker;
    for (const b of S.bunkers) {
      for (let ry = 0; ry < b.rows; ry++) {
        for (let rx = 0; rx < b.cols; rx++) {
          if (b.cells[ry * b.cols + rx]) ctx.fillRect(b.x + rx * b.cw, b.y + ry * b.ch, b.cw, b.ch);
        }
      }
    }

    // invaders
    for (const iv of S.invaders) {
      if (!iv.alive) continue;
      blit(sprite(iv.kind, S.swarm.frame, PALETTE[iv.kind], invaderScale(iv.kind)), iv.x, iv.y);
    }

    // mystery ship
    if (S.ufo) blit(sprite('ufo', 0, PALETTE.ufo, 3), S.ufo.x, S.ufo.y);

    // player: blinks while invulnerable so the grace period is visible
    const p = S.player;
    if (p.alive && (p.invuln <= 0 || ((S.time * 12) | 0) % 2 === 0)) {
      blit(sprite('ship', 0, PALETTE.ship, 3), p.x, PLAYER.y);
    }

    // projectiles
    ctx.fillStyle = PALETTE.bullet;
    for (const s of S.shots) ctx.fillRect(s.x | 0, s.y | 0, BULLET.w, BULLET.h);
    ctx.fillStyle = PALETTE.bomb;
    for (const b of S.bombs) ctx.fillRect(b.x | 0, b.y | 0, BOMB.w, BOMB.h);

    // particles + score pops
    ctx.textAlign = 'center';
    ctx.font = '700 15px ui-monospace, SFMono-Regular, Menlo, monospace';
    for (const pt of S.particles) {
      const a = Math.max(0, Math.min(1, pt.life / pt.max));
      if (pt.kind === 'bit') {
        ctx.globalAlpha = a;
        ctx.fillStyle = pt.color;
        ctx.fillRect(pt.x | 0, pt.y | 0, 3, 3);
      } else {
        ctx.globalAlpha = a;
        ctx.fillStyle = pt.color;
        ctx.fillText(pt.text, pt.x, pt.y);
      }
      ctx.globalAlpha = 1;
    }

    // ground line
    ctx.fillStyle = '#1b3a2b';
    ctx.fillRect(0, GROUND_Y, W, 2);

    ctx.restore();
  }

  /* ============================ HUD + panels ============================ */

  const el = {};
  for (const id of ['score', 'best', 'wave', 'lives', 'menu', 'paused', 'over', 'over-reason',
    'final-score', 'final-wave', 'final-best', 'btn-start', 'btn-resume', 'btn-restart', 'touch',
    't-left', 't-right', 't-fire']) {
    el[id] = document.getElementById(id);
  }

  let lastHud = { score: -1, best: -1, wave: -1, lives: -1 };

  function syncHud(force) {
    if (!force && S.score === lastHud.score && S.wave === lastHud.wave && S.lives === lastHud.lives) return;
    lastHud = { score: S.score, best: S.best, wave: S.wave, lives: S.lives };
    if (el.score) el.score.textContent = String(S.score);
    if (el.best) el.best.textContent = String(Math.max(S.best, S.score));
    if (el.wave) el.wave.textContent = String(S.wave);
    if (el.lives) {
      el.lives.textContent = '';
      for (let i = 0; i < Math.max(0, S.lives); i++) el.lives.appendChild(document.createElement('i'));
    }
  }

  function hidePanels() {
    for (const key of ['menu', 'paused', 'over']) el[key] && el[key].classList.remove('show');
  }

  function showPanel(which) {
    hidePanels();
    if (which === 'over') {
      if (el['final-score']) el['final-score'].textContent = String(S.score);
      if (el['final-wave']) el['final-wave'].textContent = String(S.wave);
      if (el['final-best']) el['final-best'].textContent = String(S.best);
      if (el['over-reason']) el['over-reason'].textContent = S.overReason ? `(${S.overReason})` : '';
    }
    el[which] && el[which].classList.add('show');
    // Focus the primary button so Enter/Space activate it natively instead of scrolling the page.
    const btn = which === 'menu' ? el['btn-start'] : which === 'over' ? el['btn-restart'] : el['btn-resume'];
    if (btn && document.activeElement !== btn) btn.focus({ preventScroll: true });
  }

  function togglePause(force) {
    if (S.phase === 'playing' && force !== false) {
      S.phase = 'paused';
      input.left = input.right = input.fire = false;
      fireLatch.pending = false;
      showPanel('paused');
    } else if (S.phase === 'paused' && force === false) {
      S.phase = 'playing';
      hidePanels();
    }
  }

  /* ============================ audio ============================ */

  let actx = null;

  function audioCtx() {
    if (S.muted) return null;
    if (!actx) {
      const Ctor = window.AudioContext || window.webkitAudioContext;
      if (!Ctor) return null;
      try { actx = new Ctor(); } catch (e) { return null; }
    }
    if (actx.state === 'suspended' && actx.resume) actx.resume().catch(() => {});
    return actx;
  }

  const LAST_TONE = { march: 0 };

  function tone(kind) {
    if (S.muted) return;
    const ac = audioCtx();
    if (!ac) return;
    const now = ac.currentTime;

    // The march tick fires on every swarm step; throttle it or it machine-guns at high waves.
    if (kind === 'march') {
      if (now - LAST_TONE.march < 0.05) return;
      LAST_TONE.march = now;
    }

    const spec = {
      shoot: { type: 'square', f0: 880, f1: 220, dur: 0.09, gain: 0.05 },
      kill: { type: 'triangle', f0: 300, f1: 90, dur: 0.13, gain: 0.07 },
      death: { type: 'sawtooth', f0: 220, f1: 40, dur: 0.5, gain: 0.09 },
      over: { type: 'sawtooth', f0: 160, f1: 30, dur: 0.9, gain: 0.08 },
      wave: { type: 'square', f0: 420, f1: 840, dur: 0.25, gain: 0.06 },
      life: { type: 'square', f0: 660, f1: 1320, dur: 0.3, gain: 0.06 },
      ufo: { type: 'sine', f0: 520, f1: 900, dur: 0.4, gain: 0.04 },
      ufohit: { type: 'square', f0: 1200, f1: 300, dur: 0.2, gain: 0.06 },
      start: { type: 'square', f0: 330, f1: 660, dur: 0.18, gain: 0.05 },
      march: { type: 'square', f0: 90, f1: 70, dur: 0.05, gain: 0.03 },
    }[kind];
    if (!spec) return;

    const osc = ac.createOscillator();
    const g = ac.createGain();
    osc.type = spec.type;
    osc.frequency.setValueAtTime(spec.f0, now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, spec.f1), now + spec.dur);
    g.gain.setValueAtTime(spec.gain, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + spec.dur);
    osc.connect(g).connect(ac.destination);
    osc.start(now);
    osc.stop(now + spec.dur + 0.02);
  }

  function setMuted(muted) {
    S.muted = muted;
    try { localStorage.setItem(MUTE_KEY, muted ? '1' : '0'); } catch (e) { /* private mode */ }
    if (muted && actx && actx.suspend) actx.suspend().catch(() => {});
  }

  /* ============================ input ============================ */

  const input = { left: false, right: false, fire: false };
  // A tap can begin and end between two frames (pointerdown+pointerup arrive in one task), which
  // would swallow the shot entirely. Latch the press so the next update always sees it.
  const fireLatch = { pending: false };
  const held = new Set();

  function keyName(e) {
    const k = (e.key || '').toLowerCase();
    if (k === 'arrowleft' || k === 'a') return 'left';
    if (k === 'arrowright' || k === 'd') return 'right';
    // Enter is deliberately absent: on a panel it belongs to the focused button (see keydown).
    if (k === ' ' || k === 'spacebar' || k === 'arrowup' || k === 'w') return 'fire';
    return null;
  }

  function applyInput() {
    input.left = held.has('left');
    input.right = held.has('right');
    input.fire = held.has('fire');
  }

  /** Record a fire press; the latch is what survives a tap shorter than a frame. */
  function pressFire() {
    fireLatch.pending = true;
  }

  function primaryAction() {
    if (S.phase === 'menu' || S.phase === 'over') startGame();
    else if (S.phase === 'paused') togglePause(false);
  }

  /** Is the keyboard sitting on a panel button? Those own Enter/Space natively. */
  function onPanelButton(e) {
    const t = e.target;
    return !!(t && typeof t.closest === 'function' && t.closest('button'));
  }

  window.addEventListener('keydown', (e) => {
    unlockAudio();
    const k = (e.key || '').toLowerCase();
    const activating = k === 'enter' || k === ' ' || k === 'spacebar';

    // Enter/Space are the standard activation keys. Swallowing them here broke every panel for
    // keyboard users (and made the "focus the primary button" comment a lie), so while a panel
    // is up the browser keeps them: a focused button activates itself, and with nothing focused
    // they start or resume anyway.
    if (activating && S.phase !== 'playing') {
      if (onPanelButton(e)) return;
      e.preventDefault();
      primaryAction();
      return;
    }

    const name = keyName(e);
    if (name) {
      // Space must not scroll the page while playing; the arrows never should.
      if (name !== 'fire' || S.phase === 'playing') e.preventDefault();
      held.add(name);
      if (name === 'fire') pressFire();
      applyInput();
      return;
    }

    if (k === 'p' || k === 'escape') { e.preventDefault(); togglePause(S.phase === 'playing'); return; }
    if (k === 'm') { setMuted(!S.muted); return; }
    if (k === 'r') { startGame(); return; }
  });

  window.addEventListener('keyup', (e) => {
    const name = keyName(e);
    if (name) { held.delete(name); applyInput(); }
  });

  window.addEventListener('blur', () => { held.clear(); applyInput(); togglePause(true); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) { held.clear(); applyInput(); togglePause(true); } });
  window.addEventListener('contextmenu', (e) => e.preventDefault());
  window.addEventListener('resize', resize);

  /* --- on-screen buttons --- */
  function bindHold(node, name) {
    if (!node) return;
    const on = (e) => { e.preventDefault(); unlockAudio(); held.add(name); if (name === 'fire') pressFire(); node.classList.add('held'); applyInput(); };
    const off = (e) => { e.preventDefault(); held.delete(name); node.classList.remove('held'); applyInput(); };
    node.addEventListener('pointerdown', on);
    node.addEventListener('pointerup', off);
    node.addEventListener('pointercancel', off);
    node.addEventListener('pointerleave', off);
  }
  bindHold(el['t-left'], 'left');
  bindHold(el['t-right'], 'right');
  bindHold(el['t-fire'], 'fire');

  /* --- drag on the field: slide to steer, hold to fire (phones without the buttons) --- */
  let dragX = null;
  canvas.addEventListener('pointerdown', (e) => {
    unlockAudio();
    if (S.phase !== 'playing') return;
    dragX = e.clientX;
    canvas.setPointerCapture?.(e.pointerId);
    held.add('fire'); pressFire(); applyInput();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (dragX === null || S.phase !== 'playing' || !S.player.alive) return;
    const scale = canvas.getBoundingClientRect().width / W;
    const dx = (e.clientX - dragX) / (scale || 1);
    dragX = e.clientX;
    S.player.x = Math.max(14, Math.min(W - PLAYER.w - 14, S.player.x + dx));
  });
  const endDrag = () => { dragX = null; held.delete('fire'); applyInput(); };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);

  el['btn-start'] && el['btn-start'].addEventListener('click', () => { unlockAudio(); startGame(); });
  el['btn-restart'] && el['btn-restart'].addEventListener('click', () => { unlockAudio(); startGame(); });
  el['btn-resume'] && el['btn-resume'].addEventListener('click', () => togglePause(false));

  function unlockAudio() {
    audioCtx();   // browsers only allow an AudioContext after a gesture; creating it here is the unlock
  }

  /** Reserve exactly as much room for the thumb buttons as they actually take, whatever the CSS says. */
  function fitTouchReserve() {
    if (!el.touch || !el.touch.classList.contains('on') || !document.body) return;
    const h = Math.ceil(el.touch.getBoundingClientRect().height);
    if (h > 0) document.body.style.setProperty('--touch-h', `${h}px`);
  }

  /** Show the thumb buttons on touch devices (and on the first real touch, whichever comes first). */
  function enableTouchUi() {
    if (!el.touch || el.touch.classList.contains('on')) return;
    el.touch.classList.add('on');
    // Reserve room for them so a landscape phone does not bury the ship under the buttons.
    document.body.classList.add('touch-ui');
    fitTouchReserve();
  }
  if (window.matchMedia && window.matchMedia('(hover: none) and (pointer: coarse)').matches) enableTouchUi();
  window.addEventListener('touchstart', enableTouchUi, { once: true, passive: true });
  window.addEventListener('resize', fitTouchReserve);

  /* ============================ main loop ============================ */

  let last = performance.now();
  let acc = 0;
  const STEP = 1 / 120;   // physics at 120Hz so fast bullets cannot tunnel through invaders

  function frame(now) {
    requestAnimationFrame(frame);
    let dt = (now - last) / 1000;
    last = now;
    if (!(dt > 0)) dt = 1 / 60;
    if (dt > 0.25) dt = 0.25;         // a backgrounded tab must not simulate a minute at once

    if (S.phase === 'playing') {
      acc += dt;
      let guard = 0;
      while (acc >= STEP && guard++ < 240) {
        update(STEP);
        acc -= STEP;
        if (S.phase !== 'playing') { acc = 0; break; }
      }
      syncHud();
    } else if (S.phase === 'menu') {
      // idle attract: keep the starfield alive behind the menu
      S.time += dt;
      updateParticles(dt);
    }
    render();
  }

  /* ============================ boot ============================ */

  try { S.best = Number(localStorage.getItem(BEST_KEY) || 0) || 0; } catch (e) { S.best = 0; }
  try { S.muted = localStorage.getItem(MUTE_KEY) === '1'; } catch (e) { S.muted = false; }

  S.stars = makeStars();
  S.bunkers = makeBunkers();
  startWave(1);
  S.phase = 'menu';
  resize();
  syncHud(true);
  showPanel('menu');
  requestAnimationFrame(frame);

  /* ============================ test seam ============================
   * tools/smoke.mjs (node) and the headless browser check drive the real state machine
   * through this object; nothing in the game itself reads it. tick() advances the
   * simulation without waiting for wall-clock frames, which is what makes "score
   * increments, game over happens, restart resets" a fast, deterministic assertion.
   */
  window.__INVADERS__ = {
    state: S,
    input,
    sprites: SPR,
    /** Baked pixel size of one frame at scale 1: catches flat/nested sprite definition mistakes. */
    spriteSize(name, frame = 0) {
      const img = sprite(name, frame, '#ffffff', 1);
      return { w: img.width, h: img.height };
    },
    dims: { player: PLAYER, bullet: BULLET, bomb: BOMB, grid: GRID },
    W, H,
    POINTS,
    start: startGame,
    tick(ms) {
      let left = ms;
      while (left > 0 && S.phase === 'playing') {
        const dt = Math.min(STEP, left / 1000);
        update(dt);
        left -= dt * 1000;
      }
      render();
      return S;
    },
    render,
    fire: playerFire,
    setMuted,
    phase: () => S.phase,
    hud: () => ({ score: S.score, best: S.best, wave: S.wave, lives: S.lives }),
    /** Pixel sanity: how many non-background samples are on the field. -1 without getImageData
     *  (the node harness's canvas stub has none), so a caller can tell "nothing drawn" from
     *  "cannot measure". */
    ink() {
      try {
        const d = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        let n = 0;
        for (let i = 0; i < d.length; i += 4 * 37) {   // stride: sampling is enough for a smoke check
          if (d[i] > 40 || d[i + 1] > 40 || d[i + 2] > 40) n++;
        }
        return n;
      } catch (e) {
        return -1;
      }
    },
  };
})();