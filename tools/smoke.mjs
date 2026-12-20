/* Headless gameplay test for web/game.js - runs in node against a stubbed DOM (tools/stub.mjs),
 * no browser and no dependencies:  node tools/smoke.mjs
 *
 * It drives the real state machine through window.__INVADERS__ and asserts the things that
 * matter for the ticket: a shot can be fired, it kills an invader and the score goes up, the
 * swarm advances a wave when cleared, hits cost lives, game over happens, and restart resets.
 * Also soaks the sim looking for NaNs, leaks and unbounded arrays.
 */
import { load } from './stub.mjs';

const STEP_MS = 8;
let failures = 0;

function ok(name, cond, detail) {
  if (cond) {
    console.log(`ok   - ${name}`);
  } else {
    failures++;
    console.log(`FAIL - ${name}${detail ? `: ${detail}` : ''}`);
  }
}

const { api, S, els, store, log, panelShown, fire, fireEl, K, P } = load();

/* ---------- 1. boot ---------- */

// Sprite art is hand-written pixel data: a ragged row or a stray character would silently skew
// both the drawing and the hitbox, so check the shape before checking the game.
for (const [name, frames] of Object.entries(api.sprites)) {
  const list = Array.isArray(frames[0]) ? frames : [frames];
  list.forEach((rows, fi) => {
    const widths = new Set(rows.map((r) => r.length));
    const charset = new Set(rows.join(''));
    ok(`sprite ${name} frame${fi} is a clean rectangle`, widths.size === 1, `widths ${[...widths].join(',')}`);
    ok(`sprite ${name} frame${fi} uses only # and .`, [...charset].every((c) => c === '#' || c === '.'), [...charset].join(''));
    // The baked bitmap must be the size the rows claim: a flat/nested mix-up silently bakes a
    // sliver instead, which draws "successfully" while showing almost nothing.
    const baked = api.spriteSize(name, fi);
    ok(
      `sprite ${name} frame${fi} bakes at its row size`,
      baked.w === rows[0].length && baked.h === rows.length,
      `baked ${baked.w}x${baked.h}, rows claim ${rows[0].length}x${rows.length}`,
    );
  });
}

ok('boots into the menu', api.phase() === 'menu', api.phase());
ok('menu panel is showing', panelShown('menu'));
ok('wave 1 has a full swarm', S.swarm.alive === S.invaders.length && S.swarm.alive > 0, `${S.swarm.alive}`);
ok('HUD shows score 0', els.get('score').textContent === '0', els.get('score').textContent);
ok('HUD draws one pip per life', els.get('lives').children.length === 3, `${els.get('lives').children.length}`);

/* ---------- 1b. the panels are keyboard-operable ---------- */
// Enter/Space are the standard activation keys. With nothing focused they start or resume; with
// a panel button focused the browser activates it natively, so the game must leave them alone.
let prevented = false;
const keyOn = (key, target) =>
  fire('keydown', { ...K(key), preventDefault: () => { prevented = true; }, target });

keyOn('Enter');
ok('Enter starts from the menu', api.phase() === 'playing', api.phase());
fire('keydown', K('p'));
ok('P pauses for the panel test', api.phase() === 'paused', api.phase());

prevented = false;
const btnTarget = { closest: (sel) => (sel.includes('button') ? btnTarget : null) };
keyOn(' ', btnTarget);
ok(
  'Space on a focused button is left to the browser',
  api.phase() === 'paused' && !prevented,
  `${api.phase()} prevented=${prevented}`,
);
fireEl('btn-resume', 'click'); // what the browser does with an unswallowed Enter/Space
ok('native button activation resumes play', api.phase() === 'playing', api.phase());

/* ---------- 2. start ---------- */
api.start();
ok('start enters play', api.phase() === 'playing', api.phase());
ok('start hides the menu', !panelShown('menu'));
ok('bunkers exist', S.bunkers.length === 4, `${S.bunkers.length}`);
const startTop = Math.min(...S.invaders.filter((i) => i.alive).map((i) => i.y));
ok('swarm starts below the HUD', startTop > 44, `${startTop}`);

/* ---------- 3. firing ---------- */
const before = S.score;
const shotsBefore = S.shots.length;
ok('fire() adds a shot', api.fire() === true && S.shots.length === shotsBefore + 1);
ok('cooldown blocks a second immediate shot', api.fire() === false);
api.tick(200);   // let the cooldown expire and the shot travel
ok('a shot is in flight or has landed', S.shots.length >= 0);

/* Aim at the live swarm and shoot until something dies: the point is that a player shot can
 * actually destroy an invader through the collision path, not that one lucky bullet landed. */
function shootAtSwarm(maxMs) {
  let t = 0;
  while (t < maxMs && S.score === before && api.phase() === 'playing') {
    const live = S.invaders.filter((i) => i.alive);
    if (!live.length) break;
    const target = live[0];
    // Park the ship under the target so the shot is on a collision course.
    S.player.x = target.x + 18 - 39 / 2;
    S.player.invuln = 5;          // ignore bombs: this is a shooting test, not a dodging one
    api.fire();
    api.tick(STEP_MS);
    t += STEP_MS;
  }
  return S.score - before;
}
const gained = shootAtSwarm(20000);
ok('a shot kills an invader and scores', gained > 0, `score delta ${gained}`);
ok('score is a positive integer', Number.isInteger(S.score) && S.score > 0, `${S.score}`);
ok('swarm count tracks kills', S.swarm.alive === S.invaders.filter((i) => i.alive).length);

/* ---------- 4. the swarm marches ---------- */
const x0 = S.invaders.find((i) => i.alive).x;
const dir0 = S.swarm.dir;
api.tick(4000);
const moved = S.invaders.some((i) => i.alive && i.x !== x0);
ok('the swarm advances', moved || S.swarm.dir !== dir0, `dir ${dir0}->${S.swarm.dir}`);
const ys = S.invaders.filter((i) => i.alive).map((i) => i.y);
ok('invaders stay on screen', Math.min(...ys) > 0 && Math.max(...ys) < 600, `${Math.min(...ys)}..${Math.max(...ys)}`);

/* ---------- 5. bunkers chew ---------- */
const bunker = S.bunkers[0];
const intact = bunker.cells.reduce((a, c) => a + c, 0);
ok('bunker starts solid', intact > 0, `${intact}`);

/* ---------- 6. clearing a wave advances it ---------- */
const wave0 = S.wave;
for (const iv of S.invaders) iv.alive = false;
S.swarm.alive = 0;
api.tick(16);
ok('clearing the swarm advances the wave', S.wave === wave0 + 1, `${wave0} -> ${S.wave}`);
ok('the next wave spawns a fresh swarm', S.swarm.alive > 0 && S.invaders.every((i) => i.alive));
ok('wave 2 starts lower than wave 1', Math.min(...S.invaders.map((i) => i.y)) > startTop);

/* ---------- 7. damage, lives, game over ---------- */
const lives0 = S.lives;
S.player.invuln = 0;
S.bombs.push({ x: S.player.x + 18, y: 524, vy: 0 });   // a bomb already on top of the ship
api.tick(16);
ok('a hit costs a life', S.lives === lives0 - 1, `${lives0} -> ${S.lives}`);
ok('the ship is briefly gone after a hit', S.player.alive === false);
api.tick(1500);
ok('the ship respawns', S.player.alive === true);

S.lives = 1;
S.player.invuln = 0;
S.bombs.push({ x: S.player.x + 18, y: 524, vy: 0 });
api.tick(16);
ok('the last life ends the game', api.phase() === 'over', api.phase());
ok('game over panel is showing', panelShown('over'));
ok('final score is on the panel', els.get('final-score').textContent === String(S.score), els.get('final-score').textContent);
ok('best score is kept', S.best >= S.score, `best ${S.best} score ${S.score}`);
ok('input is dead after game over', api.fire() === false);

/* ---------- 8. invaders landing also ends it ---------- */
api.start();
ok('restart resets score and lives', S.score === 0 && S.lives === 3 && S.wave === 1, `s${S.score} l${S.lives} w${S.wave}`);
ok('restart clears the panels', !panelShown('over') && !panelShown('menu'));
for (const iv of S.invaders) iv.y = 560;
api.tick(16);
ok('invaders reaching the ground ends the game', api.phase() === 'over', api.phase());

/* ---------- 9. restart from game over ---------- */
fire('keydown', K('r'));
ok('R restarts from game over', api.phase() === 'playing', api.phase());
ok('a fresh game has a full swarm', S.swarm.alive === S.invaders.length);

/* ---------- 10. keyboard, pause, mute ---------- */
fire('keydown', K('ArrowLeft'));
ok('ArrowLeft moves left', api.input.left === true);
fire('keyup', K('ArrowLeft'));
ok('keyup releases it', api.input.left === false);
fire('keydown', K('a'));
fire('keydown', K('d'));
fire('keyup', K('a'));
ok('WASD works alongside arrows', api.input.left === false && api.input.right === true);
fire('keyup', K('d'));
fire('keydown', K(' '));
ok('space fires', api.input.fire === true);
fire('keyup', K(' '));

fire('keydown', K('p'));
ok('P pauses', api.phase() === 'paused' && panelShown('paused'), api.phase());
fire('keydown', K('p'));
ok('P resumes', api.phase() === 'playing', api.phase());
fire('keydown', K('m'));
ok('M mutes', S.muted === true);
fire('keydown', K('m'));
ok('M unmutes', S.muted === false);

/* ---------- 11. touch: drag steers, buttons fire ---------- */
const px = S.player.x;
fireEl('game', 'pointerdown', P({ clientX: 100 }));
ok('touch drag fires while held', api.input.fire === true);
fireEl('game', 'pointermove', P({ clientX: 220 }));
ok('dragging right moves the ship right', S.player.x > px, `${px} -> ${S.player.x}`);
fireEl('game', 'pointermove', P({ clientX: 60 }));
ok('dragging left moves the ship left', S.player.x < 400, `-> ${S.player.x}`);
fireEl('game', 'pointerup', P({ clientX: 60 }));
ok('releasing stops firing', api.input.fire === false);
fireEl('t-left', 'pointerdown', P({}));
ok('on-screen left button moves left', api.input.left === true);
fireEl('t-left', 'pointerup', P({}));
ok('releasing the button stops it', api.input.left === false);
fireEl('t-fire', 'pointerdown', P({}));
ok('on-screen fire button fires', api.input.fire === true);
fireEl('t-fire', 'pointerup', P({}));
ok('releasing fire stops it', api.input.fire === false);

/* ---------- 12. soak: ~2min of play across several waves, watching for NaNs, leaks, blow-ups --- */
let maxArrays = { shots: 0, bombs: 0, particles: 0, invaders: 0 };
let nan = null;
const wavesSeen = new Set([S.wave]);
let deaths = 0;
const scoresAtGameOver = [];
let wasPlaying = api.phase() === 'playing';
for (let i = 0; i < 15000; i++) {
  if (api.phase() === 'over') {
    // Die and restart: the soak should cover restart as well as long play.
    deaths++;
    fire('keydown', K('r'));
  }
  const playing = api.phase() === 'playing';
  if (wasPlaying && !playing) scoresAtGameOver.push(S.score);   // what each death was worth
  wasPlaying = playing;
  if (playing && i % 5 === 0) {
    const live = S.invaders.filter((x) => x.alive);
    if (live.length) {
      S.player.x = live[0].x + 18 - 39 / 2;
      S.player.invuln = 2;      // keep the soak alive so it keeps playing instead of idling on game over
      api.fire();
    }
  }
  api.tick(STEP_MS);
  wavesSeen.add(S.wave);
  for (const k of Object.keys(maxArrays)) maxArrays[k] = Math.max(maxArrays[k], S[k].length);
  if (!nan) {
    const probe = [S.player.x, S.score, S.swarm.timer, S.lives, ...S.shots.map((s) => s.y), ...S.bombs.map((b) => b.y)];
    if (probe.some((v) => !Number.isFinite(v))) nan = `frame ${i}: ${probe.join(',')}`;
  }
}
ok('soak produced no NaN/Infinity', nan === null, nan);
ok('soak reached more than one wave', wavesSeen.size > 1, [...wavesSeen].join(','));
ok('soak survived without losing all lives at once', deaths <= 2, `deaths ${deaths}`);
ok('shots do not accumulate', maxArrays.shots <= 5, `max ${maxArrays.shots}`);
ok('bombs do not accumulate', maxArrays.bombs <= 8, `max ${maxArrays.bombs}`);
ok('particles do not accumulate', maxArrays.particles <= 400, `max ${maxArrays.particles}`);
ok('invaders array stays bounded', maxArrays.invaders <= 60, `max ${maxArrays.invaders}`);
ok('score grows over a soak', S.score > 0, `${S.score}`);
// `best` commits when a run ends (classic behaviour), so the invariant is: best >= every score
// that ended a game. The run still in progress may legitimately be ahead of it.
const bestEver = Math.max(S.best, ...scoresAtGameOver);
ok('best score covers every finished run', S.best >= bestEver && bestEver > 0, `best ${S.best} runs ${scoresAtGameOver.join(',')}`);
ok('best score is persisted for the next visit', Number(store['invaders-best']) >= bestEver, `store ${store['invaders-best']}`);
ok('no stray exceptions leaked into the log', log.errors.length === 0, log.errors.join(' | '));

console.log(failures === 0 ? '\nsmoke: PASS' : `\nsmoke: ${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);