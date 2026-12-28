// Self-check for docs/index.html, the single page this project ships.
// Run: node test-frames.mjs
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';

const src = readFileSync(new URL('./docs/index.html', import.meta.url), 'utf8');
const body = src.match(/function\* objects\(buf\) \{[\s\S]*?\n\}/)[0];
const objects = new Function(`return ${body.replace('function*', 'function*')}`)();

const frames = (s) => [...objects(s)].map(([t]) => t);

// Two pretty-printed objects back to back.
assert.deepEqual(frames('{"a":1}\n{"b":2}'), ['{"a":1}', '{"b":2}']);

// Nested braces must not split early.
assert.deepEqual(frames('{"a":{"b":{"c":1}}}'), ['{"a":{"b":{"c":1}}}']);

// Braces and escaped quotes inside strings must be ignored.
assert.deepEqual(frames('{"t":"a}b{c"}{"u":"x\\"}y"}'), ['{"t":"a}b{c"}', '{"u":"x\\"}y"}']);

// A truncated trailing object yields nothing, so the caller keeps it buffered.
assert.deepEqual(frames('{"a":1}{"b":'), ['{"a":1}']);

// The byte offset lets the caller drop exactly the consumed prefix.
const buf = '{"a":1}{"b":2}{"c":';
const [, end] = [...objects(buf)].at(-1);
assert.equal(buf.slice(end), '{"c":');

// Real ProPresenter shape: pretty-printed, newline separated.
const live = '{"url":"status/slide","data":{\n  "current": {\n    "text": "Haleluya"\n  }\n}}\n' +
             '{"url":"timer/system_time","data":1798387046}';
assert.deepEqual(frames(live).map((f) => JSON.parse(f).url),
                 ['status/slide', 'timer/system_time']);

// --- slide index resolution -------------------------------------------------
// Mirrors applyIndex(): ProPresenter reports an unknown position as 0xFFFFFFFF,
// which is positive, so a plain `< 0` guard lets it through and every thumbnail
// URL built from it 404s.
const UNKNOWN_INDEX = 0xffffffff;
const resolve = (reported, text, slides) =>
  reported >= 0 && reported < UNKNOWN_INDEX ? reported : slides.indexOf(text);

const SLIDES = ['Verse one line', 'Second line', 'Chorus line'];

assert.equal(resolve(2, 'Chorus line', SLIDES), 2);          // trusted as-is
assert.equal(resolve(UNKNOWN_INDEX, 'Second line', SLIDES), 1); // sentinel -> text match
assert.equal(resolve(UNKNOWN_INDEX, 'Not in song', SLIDES), -1); // unmatched stays invalid
assert.equal(resolve(-1, 'Chorus line', SLIDES), 2);         // signed -1 also falls back
assert.ok(UNKNOWN_INDEX > 0, 'sentinel is positive, so `< 0` alone cannot catch it');

// --- playlist persistence across Clear -------------------------------------
// Clearing the slide makes ProPresenter report playlist: null. Mirrors
// onPlaylist(): a null playlist must leave the last known one on screen, or the
// operator loses the song list exactly when they want to jump while cleared.
function makePanel() {
  const ui = { playlist: '—', song: '—', loaded: '' };
  return {
    ui,
    onPlaylist(p) {
      if (!p?.playlist?.uuid) return;
      ui.playlist = p.playlist.name || '—';
      ui.song = p.item?.name || '—';
      ui.loaded = p.playlist.uuid;
    },
  };
}

const PL = { playlist: { uuid: 'pl-1', name: 'Siang' }, item: { name: 'BE 683' } };
const CLEARED = { playlist: null, item: null };

const panel = makePanel();
panel.onPlaylist(PL);
assert.deepEqual(panel.ui, { playlist: 'Siang', song: 'BE 683', loaded: 'pl-1' });

// Clear must not wipe the list.
panel.onPlaylist(CLEARED);
assert.deepEqual(panel.ui, { playlist: 'Siang', song: 'BE 683', loaded: 'pl-1' });

// A real switch still replaces it.
panel.onPlaylist({ playlist: { uuid: 'pl-2', name: 'Pagi' }, item: { name: 'BE 577' } });
assert.deepEqual(panel.ui, { playlist: 'Pagi', song: 'BE 577', loaded: 'pl-2' });

// Clearing before anything loaded leaves the placeholders, not a crash.
const fresh = makePanel();
fresh.onPlaylist(CLEARED);
assert.equal(fresh.ui.loaded, '');

// The label must survive Clear too: an earlier revision wrote it before the
// guard, so the name blanked to the placeholder while the list stayed.
const labelled = makePanel();
labelled.onPlaylist(PL);
labelled.onPlaylist(CLEARED);
assert.equal(labelled.ui.playlist, 'Siang', 'playlist label must survive Clear');
assert.equal(labelled.ui.song, 'BE 683', 'song label must survive Clear');

// Song buttons must address the playlist by uuid. An "active"-relative trigger
// has no target while cleared, which is why the buttons did nothing.
const songTrigger = (plUuid, index) => `/v1/playlist/${plUuid}/${index}/trigger`;
assert.equal(songTrigger('pl-1', 3), '/v1/playlist/pl-1/3/trigger');
assert.ok(!songTrigger('pl-1', 3).includes('active'),
  'must not depend on an active playlist');

// The page must not have regressed to the active-relative form.
const page = readFileSync(new URL('./docs/index.html', import.meta.url), 'utf8');
assert.ok(!/playlist\/active\/presentation\/' \+ it\.id\.index/.test(page),
  'song buttons still use the active-relative trigger');
assert.equal((page.match(/\$\('#playlist-name'\)\.textContent/g) || []).length, 1,
  'playlist label must be written in exactly one place (inside the guard)');

// --- cleared state ----------------------------------------------------------
// Clearing the slide empties current.text while next.text keeps reporting the
// queued slide. The UI hides the thumbnail and current text, turns the standing
// slide's outline amber, and keeps Next readable.
// status/slide reports an empty current text BOTH when cleared and midway
// through a song change, so it cannot distinguish them. Captured live:
//   slide  : cur='' next='Nang denggan basaNa i,'   <- during a song switch
// The slide layer in status/layers is the authoritative signal.
const isCleared = (layers) => !layers.slide;
assert.equal(isCleared({ slide: true }), false);
assert.equal(isCleared({ slide: false }), true, 'layer off means cleared');

// A blank current text must NOT by itself mean cleared.
const blankMidSwitch = { slide: true };
assert.equal(isCleared(blankMidSwitch), false,
  'empty text during a song switch must not read as cleared');

// Next stays visible either way.
const showNext = (t) => t.trim() || '—';
assert.equal(showNext('Next line'), 'Next line');

// The highlight must survive Clear: matching on an empty string would return
// -1 and silently drop the amber outline the operator relies on.
const resolveIdx = (known, reported, text, slides, prev) =>
  known ? reported : (text ? slides.indexOf(text) : prev);

const SONG2 = ['V1a', 'V1b', 'V2a'];
assert.equal(resolveIdx(false, 0, 'V1b', SONG2, -1), 1);
assert.equal(resolveIdx(false, 0, '', SONG2, 1), 1, 'cleared keeps the previous index');
assert.notEqual(resolveIdx(false, 0, '', SONG2, 1), -1);

// Thumbnail must not be refetched while cleared.
const wantsThumb = (uuid, idx, isCleared) => !!uuid && idx >= 0 && !isCleared;
assert.equal(wantsThumb('u', 1, false), true);
assert.equal(wantsThumb('u', 1, true), false, 'no thumbnail fetch while cleared');
// Mid-switch the text is blank but the layer is still on, so the thumbnail
// must still be fetched — a text-based guard would wrongly skip it.
assert.equal(wantsThumb('u', 1, false), true, 'blank text mid-switch still fetches');

// Restoring from cleared must force one thumbnail fetch: refreshes are skipped
// while cleared, so the cached key can still match a slide that has moved on.
function makeThumb() {
  let key = '', fetches = 0, isCleared = false;
  const refresh = (k) => { if (!isCleared && k !== key) { key = k; fetches++; } };
  return {
    get fetches() { return fetches; },
    slide(k) { refresh(k); },
    layers(slideOn) {
      const was = isCleared;
      isCleared = !slideOn;
      if (was && !isCleared) { key = ''; refresh(this.pending); }
    },
    pending: '',
  };
}

const th = makeThumb();
th.slide('u/0');                       // live
assert.equal(th.fetches, 1);
th.layers(false);                      // cleared
th.slide('u/3');                       // ignored while cleared
assert.equal(th.fetches, 1, 'no fetch while cleared');
th.pending = 'u/3';
th.layers(true);                       // restored
assert.equal(th.fetches, 2, 'restore forces one fetch');

// Cleared styling must preserve layout, or everything below the frame jumps.
const css = readFileSync(new URL('./docs/index.html', import.meta.url), 'utf8');
assert.ok(!/body\.cleared [^{]*\{[^}]*display:none/.test(css),
  'cleared styling must not use display:none, which collapses the layout');
assert.ok(/body\.cleared #thumb \{ filter:brightness\(0\); \}/.test(css),
  'thumbnail is blackened in place');

const nav = readFileSync(new URL('./docs/index.html', import.meta.url), 'utf8');

// Prev/Next delegate to ProPresenter via /v1/trigger/{next,previous}. Three
// client-side schemes were tried and reverted, all worse:
//   active/{next,previous}/trigger -> restarts at cue 0 for a song started
//                                     mid-way through
//   active/focus + focused/next    -> pulls focus out of the playlist onto the
//                                     library copy
//   slideIndex +/- 1 locally       -> reliable, but walks the library order and
//                                     so ignores a custom arrangement, and
//                                     needed the client to cross songs too
// Delegating keeps the arrangement authoritative. Known trade-off: after
// jumping to a song out of playlist order, ProPresenter's cursor lags and
// Prev/Next follow the cursor rather than the song on screen.
assert.ok(!/presentation\/active\/focus/.test(nav),
  'focus-then-step was reverted: it pulls focus out of the playlist');
assert.ok(!/function step\(/.test(nav), 'local index stepping was reverted');
assert.ok(!/playlistItems/.test(nav), 'playlist crossing was reverted with it');
// Next text is derived locally again, this time because Prev/Next act on the
// active presentation rather than the playlist cursor. The reported value is
// kept only as the fallback for an unknown index.
assert.ok(/d\.next\?\.text/.test(nav), 'the reported next is still captured as a fallback');
assert.ok(/function showNext\(\)/.test(nav), 'Next text is derived from the song on screen');

// Tapping a song in the playlist must NOT put it on screen. It loads the song
// into the remote so the operator can pick the starting verse with a group
// chip; going live is always a deliberate second tap. An earlier revision
// added /v1/presentation/{uuid}/trigger here and was reverted.
assert.ok(!/presentation\/' \+ it\.id\.uuid \+ '\/trigger/.test(nav),
  'tapping a song must not trigger it on screen');
assert.ok(/b\.onclick = \(\) => \{ preview\(it\.id\.uuid\); \}/.test(nav),
  'tapping a song previews it');

// Group chips and slide buttons address the song by uuid: a previewed song is
// not the active one, so an active-relative trigger would fire on whatever is
// still on screen.
assert.ok(!/presentation\/active\/group\//.test(nav),
  'group chips must not be active-relative');
assert.ok(!/presentation\/active\/' \+ idx/.test(nav),
  'slide buttons must not be active-relative');
assert.ok(/presentation\/' \+ uuid \+ '\/group\/'/.test(nav), 'chips address the song by uuid');
assert.ok(/presentation\/' \+ uuid \+ '\/' \+ idx \+ '\/trigger'/.test(nav),
  'slide buttons address the song by uuid');

// A held preview must survive live updates about the song still on screen,
// and must clear once the previewed song is the one playing.
function previewState() {
  let preview = '', shown = '';
  return {
    tap(u) { preview = u; shown = u; },
    live(onScreen) {
      if (preview && preview !== onScreen) return shown;  // keep the preview
      preview = '';
      shown = onScreen;
      return shown;
    },
    get grid() { return shown; },
  };
}

// Stepping back onto the song on screen must cancel the preview, not hold
// one. No index frame arrives for a song already playing, so a preview held
// here would strand Prev disabled and the grid on a song already left.
const pvSrc = readFileSync(new URL('./docs/index.html', import.meta.url), 'utf8');
assert.ok(/if \(uuid === slideUuid\) \{ endPreview\(\); syncIndex\(\); return; \}/.test(pvSrc),
  'returning to the song on screen cancels the preview');
inOrder(pvSrc, 'function endPreview()', 'if (uuid === slideUuid)',
  'the cancel path reuses the same teardown the live update uses');

const pv = previewState();
pv.live('song-A');
assert.equal(pv.grid, 'song-A');
pv.tap('song-B');
assert.equal(pv.grid, 'song-B', 'grid shows the previewed song');
pv.live('song-A');
assert.equal(pv.grid, 'song-B', 'live updates must not steal the preview back');
pv.live('song-B');
assert.equal(pv.grid, 'song-B', 'preview clears once it is on screen');
pv.live('song-C');
assert.equal(pv.grid, 'song-C', 'after the preview clears, live wins again');

// --- group chips: position without relying on colour ----------------------
// Measured from /v1/groups on the live machine: Verse 1-6 are all blues
// (rgb(0,x,y)) and Chorus 1-4 all dark reds, so hue cannot separate them. A
// group with no colour comes back as rgba(1,1,1,0) — white at alpha 0 — which
// rendered as a solid white chip with a white label.
const chipBg = (c) =>
  !c || c.alpha === 0 ? '#3a3a3a'
                      : `rgb(${c.red*255|0},${c.green*255|0},${c.blue*255|0})`;
const chipInk = (c) =>
  !c || c.alpha === 0 ? '#eee'
    : (0.2126*c.red + 0.7152*c.green + 0.0722*c.blue) > 0.55 ? '#111' : '#fff';

const BLANK = { red: 1, green: 1, blue: 1, alpha: 0 };
const VERSE1 = { red: 0, green: 0.467, blue: 0.8, alpha: 1 };
const INTERLUDE = { red: 0.14, green: 0.7, blue: 0.3, alpha: 1 };   // lum 0.554

assert.equal(chipBg(BLANK), '#3a3a3a', 'blank group must not render white');
assert.notEqual(chipBg(BLANK), 'rgb(255,255,255)');
assert.equal(chipInk(BLANK), '#eee', 'blank group keeps a readable label');
assert.equal(chipBg(VERSE1), 'rgb(0,119,204)');
assert.equal(chipInk(VERSE1), '#fff', 'dark chip gets white text');
assert.equal(chipInk(INTERLUDE), '#111', 'light chip gets dark text');
assert.equal(chipBg(undefined), '#3a3a3a', 'missing colour is safe');

// Each chip shows its slide count, and its progress while playing — this is
// what tells the operator whether the last slide of Verse 1 has gone by.
function chipLabel(first, count, cur) {
  const last = first + count - 1;
  const here = cur >= first && cur <= last;
  return {
    text: here ? `${cur - first + 1}/${count}` : `${count}`,
    on: here,
    done: cur > last,
  };
}

// Verse 1 = slides 0..3, Verse 2 = 4..7.
assert.deepEqual(chipLabel(0, 4, -1), { text: '4', on: false, done: false });
assert.deepEqual(chipLabel(0, 4, 0), { text: '1/4', on: true, done: false });
assert.deepEqual(chipLabel(0, 4, 3), { text: '4/4', on: true, done: false },
  'last slide of the group reads 4/4');
assert.deepEqual(chipLabel(0, 4, 4), { text: '4', on: false, done: true },
  'once past, the group is marked done');
assert.deepEqual(chipLabel(4, 4, 3), { text: '4', on: false, done: false },
  'a later group is neither active nor done');

const chips = readFileSync(new URL('./docs/index.html', import.meta.url), 'utf8');
assert.ok(/#groups button\.done \{ opacity:/.test(chips), 'done chips are dimmed');
assert.ok(/#groups button\.on \{ border-color:#fff/.test(chips),
  'active chip is ringed, not only coloured');
assert.ok(/body\.cleared #groups button\.on \{ box-shadow:0 0 0 3px #f90/.test(chips),
  'cleared turns the active chip amber, matching the slide grid');

// --- Prev/Next target ------------------------------------------------------
// Maintainer's call: /v1/trigger/* follows the playlist cursor, which lags
// behind a direct song trigger and threw the screen back to an earlier song.
// /v1/presentation/active/* acts on what is actually on screen.
// Known trade-off: "active" stays inside the song, so Next will NOT cross into
// the next song at the end — the operator taps the next song instead.
const nav2 = readFileSync(new URL('./docs/index.html', import.meta.url), 'utf8');
assert.ok(/'\/v1\/presentation\/active\/next\/trigger'/.test(nav2), 'Next uses active');
assert.ok(/go\('\/v1\/presentation\/active\/previous\/trigger'\)/.test(nav2), 'Prev uses active');
assert.ok(!/go\('\/v1\/trigger\/next'\)/.test(nav2), 'Next no longer follows the cursor');
assert.ok(!/go\('\/v1\/trigger\/previous'\)/.test(nav2), 'Prev no longer follows the cursor');

// While a preview is held, "active" is still the PREVIOUS song, so active/next
// advances that one and the previewed song never opens. Next then has to
// trigger the previewed song by uuid instead, exactly as the lyric grid does.
const nextTarget = (previewUuid) => previewUuid
  ? '/v1/presentation/' + previewUuid + '/0/trigger'
  : '/v1/presentation/active/next/trigger';
assert.equal(nextTarget(''), '/v1/presentation/active/next/trigger',
  'no preview: Next continues the song on screen');
assert.equal(nextTarget('song-B'), '/v1/presentation/song-B/0/trigger',
  'previewing: Next opens the previewed song instead of advancing the old one');
assert.ok(nav2.includes("? '/v1/presentation/' + previewUuid + '/0/trigger'") &&
  nav2.includes("'/v1/presentation/active/next/trigger'"),
  'the page branches on previewUuid the same way the model above does');
assert.ok(/<button class="big" id="next-btn" onclick="slideNext\(\)">/.test(nav2),
  'Next goes through slideNext(), not a hardcoded active trigger');
// Prev has nothing to go back to in a song that has not started, and "active"
// is still the song on screen, so it would quietly rewind that one.
inOrder(nav2, 'previewUuid = uuid;', "$('#prev').disabled = true;",
  'previewing disables Prev');
inOrder(nav2, "previewUuid = '';", "$('#prev').disabled = false;",
  'dropping the preview re-enables Prev');
assert.ok(/button\[disabled\] \{ opacity:[.\d]+; cursor:not-allowed; \}/.test(nav2),
  'a disabled button looks disabled, not merely unresponsive');
// Same position, different action: the label says so rather than looking identical.
assert.ok(/\$\('#next-btn'\)\.textContent = 'Start song ▶';/.test(nav2),
  'Next renames itself while previewing');
assert.ok(/\$\('#next-btn'\)\.textContent = 'Next ▶';/.test(nav2),
  'the label goes back once the preview clears');

// The "Next" label must follow the buttons, not the cursor, or it predicts a
// slide the buttons will never show.
const nextText = (idx, slides, reported) =>
  (idx >= 0 ? slides[idx + 1] || '' : reported || '').trim() || '\u2014';

const SONG = ['v1a', 'v1b', 'v2a'];
assert.equal(nextText(0, SONG, 'cursor-says'), 'v1b', 'next comes from the song on screen');
assert.equal(nextText(1, SONG, 'cursor-says'), 'v2a');
assert.equal(nextText(2, SONG, 'cursor-says'), '\u2014',
  'end of song shows nothing, since Next will not cross songs');
assert.equal(nextText(-1, SONG, 'cursor-says'), 'cursor-says',
  'unknown index falls back to the reported value');
assert.equal(nextText(-1, SONG, ''), '\u2014');

// --- browsing to the next song without going live -------------------------
// The maintainer wanted a "next song" button above Prev/Next. No API call is
// needed: the playlist is already loaded client-side. Deliberately NOT
// /v1/presentation/next/focus — focus endpoints once pulled ProPresenter out
// of the playlist and into the library.
function songStepper(list, startUuid) {
  let cur = startUuid;
  return {
    step(delta) {
      const at = list.indexOf(cur);
      const to = list[(at < 0 ? 0 : at + delta)];
      if (to) cur = to;
      return cur;
    },
    get at() { return cur; },
  };
}

const STEP_PL = ['s1', 's2', 's3'];
const st = songStepper(STEP_PL, 's1');
assert.equal(st.step(1), 's2');
assert.equal(st.step(1), 's3');
assert.equal(st.step(1), 's3', 'stops at the end instead of wrapping');
assert.equal(st.step(-1), 's2');
assert.equal(st.step(-1), 's1');
assert.equal(st.step(-1), 's1', 'stops at the start instead of wrapping');
// A song outside the playlist (triggered from the library) must not throw.
assert.equal(songStepper(STEP_PL, 'gone').step(1), 's1', 'unknown song falls back to the first');

// Stepping away and back, which is how an operator corrects a mis-tap. The
// grid cursor moves on every step, so the way back is never blocked, and
// landing on the song still on screen ends the preview instead of holding one.
function previewNav(list, onScreen) {
  let grid = onScreen, held = '';
  const goTo = (u) => {
    grid = u;
    held = u === onScreen ? '' : u;
  };
  return {
    step(d) { const to = list[list.indexOf(grid) + d]; if (to) goTo(to); return this; },
    tap(u) { goTo(u); return this; },
    get grid() { return grid; },
    get previewing() { return held !== ''; },
    get prevEnabled() { return held === ''; },
  };
}

const pn = previewNav(STEP_PL, 's1');
assert.equal(pn.step(1).grid, 's2', 'Next song moves the grid forward');
assert.ok(pn.previewing && !pn.prevEnabled, 'previewing s2 disables Prev');
assert.equal(pn.step(-1).grid, 's1', 'Prev song steps back from the previewed song');
assert.ok(!pn.previewing && pn.prevEnabled,
  'stepping back onto the song on screen ends the preview and frees Prev');
assert.equal(previewNav(STEP_PL, 's1').step(1).tap('s1').grid, 's1',
  'tapping the playing song in the list gets back to it too');
assert.ok(!previewNav(STEP_PL, 's1').step(1).tap('s1').previewing,
  'and that tap ends the preview rather than holding one');
assert.equal(previewNav(STEP_PL, 's1').step(1).step(1).grid, 's3',
  'stepping twice keeps moving, it does not stick on the first previewed song');

const br = readFileSync(new URL('./docs/index.html', import.meta.url), 'utf8');
assert.ok(/onclick="songStep\(1\)"/.test(br) && /onclick="songStep\(-1\)"/.test(br),
  'song stepper buttons are wired');
// songStep walks from the grid's song, not the one on screen, or the second
// step would bounce back to the playing song every time.
assert.ok(/b\.dataset\.uuid === songUuid/.test(br) && !/b\.dataset\.uuid === slideUuid/.test(br),
  'the stepper walks from the song in the grid');
// Match a call, not the comment that records the endpoint as a known dead end.
assert.ok(!/go\([^)]*\/focus'/.test(br), 'no focus endpoint is called');
inOrder(br, 'songStep(1)', 'id=\"next-btn\"',
  'song buttons sit above the slide Prev/Next row');

// Layout, top to bottom: song nav, slide nav, clear, transport, then the grid.
// The maintainer moved the clear/transport rows above the chips so the controls
// stay together and the chip grid does not push them off-screen.
const order = (needle) => br.indexOf(needle);
inOrder(br, 'songStep(-1)', 'id=\"prev\"', 'song row above the slide row');
inOrder(br, 'id=\"next-btn\"', '/v1/clear/layer/slide', 'slide row above the clear row');
assert.ok(order('/v1/clear/layer/media') < order('/v1/transport/presentation/play'));
assert.ok(order('/v1/transport/presentation/pause') < order('id="groups"'),
  'transport row sits above the group chips');
assert.ok(order('id="groups"') < order('id="slides"'));
// Browsing ahead must be visibly distinct from what is on screen.
assert.ok(/body\.preview #song-name::after/.test(br), 'preview is labelled');
assert.ok(/classList\.add\('preview'\)/.test(br) && /classList\.remove\('preview'\)/.test(br),
  'preview flag is both set and cleared');

// --- connection setup ------------------------------------------------------
// A port must be a usable number, or the page would dial port 0/NaN.
const okPort = (v) => { const n = Number(v); return n > 0 && n < 65536; };
assert.ok(okPort('56386'));
assert.ok(!okPort(''), 'empty port rejected');
assert.ok(!okPort('abc'), 'non-numeric port rejected');
assert.ok(!okPort('0') && !okPort('70000'), 'out-of-range port rejected');

const conn = readFileSync(new URL('./docs/index.html', import.meta.url), 'utf8');
assert.ok(/localStorage\.setItem\(KEY/.test(conn) && /localStorage\.getItem\(KEY/.test(conn),
  'connection survives a refresh');
// Every localStorage access is wrapped: it throws in private mode on some
// browsers, and the remote must still load.
assert.ok(!/(?<!try \{ )localStorage\.(get|set|remove)Item/.test(conn) ||
  (conn.match(/localStorage\./g) || []).length ===
  (conn.match(/try \{ [^\n]*localStorage\./g) || []).length,
  'localStorage access is guarded against private-mode throws');
assert.ok(/id="live"/.test(conn) && conn.indexOf('id="live"') < conn.indexOf('id="now"'),
  'the live indicator sits in the header, above the content');
// On the setup screen nothing is being attempted yet, so "connecting…" would
// be a lie; it only appears once start() actually opens the stream.
assert.ok(/id="live" class="down"[^>]*>not connected</.test(conn),
  'the header reads "not connected" until a connection is attempted');
assert.ok(/\$\('#live'\)\.textContent = 'connecting\u2026';/.test(conn),
  'start() switches the header to connecting');
assert.ok(conn.indexOf("textContent = 'connecting\u2026'") > conn.indexOf('function start()'),
  'the switch happens inside start(), not at load');
assert.ok(conn.indexOf('id="err"') < conn.indexOf('id="now"'),
  'errors appear at the top of the page');
assert.ok(/#err:empty \{ display:none/.test(conn),
  'the error box takes no space when there is nothing wrong');
assert.ok(/btoa\(user \+ ':' \+ pass\)/.test(conn), 'credentials are sent as HTTP Basic');
assert.ok(!/localStorage[^\n]*pass/.test(conn),
  'the raw password is not stored under its own key');

// --- connection probe ------------------------------------------------------
// Without a handshake the form hands over to a stream that can only fail, and
// the operator reads "reconnecting…" on a page that was never connected. The
// real probe() is pulled out of the page and run against fake servers below,
// so every branch is exercised rather than pattern-matched.
// indexOf returns -1 for a missing needle, and -1 is less than any index, so
// an ordering assertion has to prove both ends exist before comparing them.
function inOrder(src, first, second, msg) {
  const a = src.indexOf(first);
  const b = src.indexOf(second);
  assert.notEqual(a, -1, msg + ' (missing: ' + first + ')');
  assert.notEqual(b, -1, msg + ' (missing: ' + second + ')');
  assert.ok(a < b, msg);
}
inOrder(conn, 'await probe(c)', 'conn = c;',
  'saveConn() commits the connection only after the probe succeeds');
inOrder(conn, 'function start()', 'probe(conn).then(start',
  'a saved connection is re-checked at load, not trusted');
assert.ok(!/^\s*if \(conn\?\.host\) start\(\);/m.test(conn),
  'load never calls start() directly on a stale saved connection');
for (const phrase of ['Preferences > Network', 'same Wi-Fi', 'not ProPresenter'])
  assert.ok(conn.includes(phrase), 'the failure text names a cause: ' + phrase);

const probeStart = conn.indexOf('async function probe(');
const probeSrc = conn.slice(probeStart, conn.indexOf('\n}', probeStart) + 2);
assert.ok(probeSrc.includes('api_version'), 'the probe verifies it is ProPresenter');
assert.ok(/AbortSignal\.timeout/.test(probeSrc), 'the probe cannot hang forever');
// fetch() in Node rejects the non-standard init key the browser needs.
const probe = new Function(
  probeSrc.replace(/targetAddressSpace: 'local',\s*/, '') + '; return probe;')();

const serve = (handler) => new Promise((res) => {
  const s = createServer(handler);
  s.listen(0, '127.0.0.1', () => res({ s, port: s.address().port }));
});
const probeErr = async (c, ms) => {
  try { await probe(c, ms); return null; } catch (e) { return e.message; }
};

for (const [name, handler, want] of [
  ['live ProPresenter', (q, r) => r.end('{"name":"PC","api_version":"v1"}'), null],
  ['password rejected', (q, r) => { r.statusCode = 401; r.end(); }, 'auth'],
  ['forbidden', (q, r) => { r.statusCode = 403; r.end(); }, 'auth'],
  ['server error', (q, r) => { r.statusCode = 500; r.end(); }, 'status 500'],
  ['wrong port, some app', (q, r) => r.end('{"hello":"world"}'), 'not propresenter'],
  ['wrong port, a router', (q, r) => r.end('<html>login</html>'), 'not propresenter'],
]) {
  const { s, port } = await serve(handler);
  const got = await probeErr({ host: '127.0.0.1', port, auth: '' });
  s.close();
  assert.equal(got, want, name + ': expected ' + want + ', got ' + got);
}

const hung = await serve(() => {});
const t0 = Date.now();
let hungErr;
try { await probe({ host: '127.0.0.1', port: hung.port, auth: '' }, 300); }
catch (e) { hungErr = e.name; }
hung.s.close();
assert.equal(hungErr, 'TimeoutError', 'a server that never answers times out');
assert.ok(Date.now() - t0 < 2000, 'the timeout fires on time');

let refused;
// Port 9 (discard) is reserved and never listening.
try { await probe({ host: '127.0.0.1', port: 9, auth: '' }, 1000); }
catch (e) { refused = e.constructor.name; }
assert.equal(refused, 'TypeError', 'nothing listening surfaces as a TypeError');

let sentAuth;
const hdr = await serve((q, r) => {
  sentAuth = q.headers.authorization;
  r.end('{"api_version":"v1"}');
});
await probe({ host: '127.0.0.1', port: hdr.port, auth: '' });
assert.equal(sentAuth, undefined, 'no auth header when the fields are empty');
await probe({ host: '127.0.0.1', port: hdr.port, auth: 'YWI6Y2Q=' });
assert.equal(sentAuth, 'Basic YWI6Y2Q=', 'sends Basic auth when given');
hdr.s.close();

// --- setup overlay ---------------------------------------------------------
// The control page must not be rebuilt or reflowed by the setup form: the form
// overlays it. An earlier version wrapped the controls in a plain <div>, which
// became a single grid child of <body> and collapsed every gap inside it.
const ov = readFileSync(new URL('./docs/index.html', import.meta.url), 'utf8');
// display:contents dissolves the wrappers so the controls are body grid
// children again; anything else (block, flex without a gap) collapses them.
assert.ok(/#remote, \.pane, \.controls \{ display:contents; \}/.test(ov),
  'the wrappers dissolve so the body grid keeps spacing the controls');
for (const sel of ['.pane', '.controls'])
  assert.ok(new RegExp('\\' + sel + ' \\{ display:grid; gap:\\d+px').test(ov),
    'carries its own gap once it stops being display:contents: ' + sel);
assert.ok(/#setup-wrap \{ position:fixed/.test(ov), 'the form overlays the page');

// --- two-pane layout -------------------------------------------------------
// On a phone the controls read top to bottom in one column; on a wide screen
// the chips move beside the slide being read. Both orders come from the same
// markup, so the DOM order and the `order` override have to agree.
// Splitting beats a non-greedy match here: the panes hold nested <div>s, so
// the first closing tag is never the pane's own.
const panes = ov.slice(ov.indexOf('<div id="remote">'), ov.indexOf('<script>'))
  .split('<div class="pane">').slice(1);
assert.equal(panes.length, 2, 'the control page splits into exactly two panes');
// Left pane is what the operator reads, right pane is what they touch, so the
// controls sit beside the chips they work with rather than across the screen.
for (const [id, pane] of [['thumb', 0], ['slide', 0], ['next', 0], ['songs', 0],
                          ['groups', 1], ['slides', 1]])
  assert.ok(panes[pane].includes('id="' + id + '"'),
    '#' + id + ' belongs to pane ' + (pane + 1));
for (const action of ['previous/trigger', 'slideNext()', 'clear/layer/slide',
                      'transport/presentation/play', 'songStep(1)'])
  assert.ok(panes[1].includes(action) && !panes[0].includes(action),
    'the control is in the right-hand pane only: ' + action);
// The panes dissolve on a phone, so DOM order alone would put the playlist and
// Disconnect above the buttons. order:1 drops them back to the bottom.
for (const tag of ['<details class="late">', '<div class="row late">'])
  assert.ok(ov.includes(tag), 'kept last on a phone: ' + tag);
assert.ok(/\.late \{ order:1; \}/.test(ov), 'the phone order is restored by order:1');
assert.ok(!/class="[^"]*\blate\b/.test(panes[1]),
  'nothing in the right pane is reordered, where order:1 has no phone stack to fix');
assert.ok(/@media \(min-width:1000px\) and \(min-height:560px\)/.test(ov),
  'two panes need width and height, or a short landscape phone gets them too');
assert.ok(/max-height:calc\(100dvh - 32px\);\s*\n?\s*overflow-y:auto/.test(ov),
  'each pane scrolls on its own');
assert.ok(!/100vh/.test(ov), 'dvh, not vh: mobile browser chrome overflows vh');
// The lyric grid is the long part of the right pane, so without this the
// buttons scroll away exactly when a long song makes them needed.
assert.ok(/\.controls \{ display:grid;[^}]*position:sticky/.test(ov),
  'the buttons stay put while the lyric grid scrolls under them');
assert.ok(/\.controls \{[^}]*background:#111/.test(ov),
  'the sticky buttons are opaque, or the chips show through them');
// The preview outline sits 8px above #groups (6px offset plus 2px stroke) in a
// 12px gap. An opaque sticky background padded at the bottom reaches into that
// gap and, carrying z-index:1, paints over the outline.
assert.ok(/\.controls \{[^}]*padding:8px 0 0;[^}]*margin:-8px 0 0;/.test(ov),
  'the sticky background stops at the gap, clear of the preview outline');
assert.ok(/#groups \{ outline:2px dashed #f90; outline-offset:6px/.test(ov),
  'the preview outline is the 8px the padding above was measured against');
inOrder(ov, '<div class="controls">', '<div id="groups">',
  'the buttons sit above the chips they drive');
assert.ok(/<div id="remote">/.test(ov) && !/<div id="remote" hidden>/.test(ov),
  'the control page is always mounted, never hidden');
assert.ok(/<div id="setup-wrap" hidden>/.test(ov), 'the overlay starts hidden');
assert.ok(/#setup-wrap \[hidden\]|#setup-wrap\[hidden\] \{ display:none/.test(ov),
  'hidden beats the overlay display:grid, which would otherwise show it');
// Duplicate ids are invalid and break querySelector lookups.
const ids = [...ov.matchAll(/\bid="([\w-]+)"/g)].map((m) => m[1]);
assert.equal(ids.length, new Set(ids).size, 'every id appears once: ' +
  ids.filter((x, i) => ids.indexOf(x) !== i));

// Disconnect must actually stop the stream loop, not just show the form.
function connLoop() {
  let running = false, aborted = 0, laps = 0;
  return {
    start() { if (running) return; running = true; },
    lap() { if (running) laps++; return running; },
    disconnect() { running = false; aborted++; },
    get state() { return { running, aborted, laps }; },
  };
}
const cl = connLoop();
cl.start();
assert.ok(cl.lap(), 'loop runs once started');
cl.start();
assert.equal(cl.state.laps, 1, 'a second start does not stack a second loop');
cl.disconnect();
assert.ok(!cl.lap(), 'loop stops after disconnect');
assert.equal(cl.state.aborted, 1, 'the in-flight request is aborted');

assert.ok(/controller\?\.abort\(\)/.test(ov), 'disconnect aborts the open stream');
assert.ok(/signal: controller\.signal/.test(ov), 'the stream is abortable');
assert.ok(/e\.name !== 'AbortError'/.test(ov), 'a deliberate abort is not shown as an error');
assert.ok(/if \(running\) return;/.test(ov), 'reconnecting does not stack loops');
// With no connection the helpers must stay silent rather than throw on null.
const hdrs = (c) => (c?.auth ? { authorization: 'Basic ' + c.auth } : {});
assert.deepEqual(hdrs(null), {}, 'no headers while disconnected');
assert.deepEqual(hdrs({ auth: 'abc' }), { authorization: 'Basic abc' });
assert.ok(/conn\?\.auth \?/.test(ov), 'ppHeaders guards a null conn');
assert.ok(/conn \? 'http:\/\/' \+ conn\.host/.test(ov),
  'base() returns empty while disconnected instead of throwing');

// --- icons -----------------------------------------------------------------
// Relative hrefs, so a GitHub Pages project subfolder resolves them. The old
// pattern matched href="/..." and quietly matched nothing once they changed.
import { existsSync as iconExists } from 'node:fs';
const head = readFileSync(new URL('./docs/index.html', import.meta.url), 'utf8');
const linked = [...head.matchAll(/href="([\w.-]+\.(?:ico|png|webmanifest))"/g)].map((m) => m[1]);
assert.ok(linked.length >= 5, 'the page links its icons: found ' + linked.length);
for (const f of linked) {
  assert.ok(iconExists(new URL('./docs/' + f, import.meta.url)),
    'linked icon is missing from docs/: ' + f);
}
// --- setup help ------------------------------------------------------------
const shots = [...head.matchAll(/<img src="([\w.-]+\.webp)"/g)].map((m) => m[1]);
assert.equal(shots.length, 2, 'the help panel shows both setup screenshots');
for (const f of shots) {
  assert.ok(iconExists(new URL('./docs/' + f, import.meta.url)),
    'help screenshot is missing from docs/: ' + f);
  // Without intrinsic size the panel reflows as each shot decodes.
  const tag = head.slice(head.indexOf('"' + f + '"'));
  assert.ok(/width="\d+" height="\d+"/.test(tag.slice(0, 120)),
    'help screenshot declares its size: ' + f);
  assert.ok(/alt="[^"]{20,}"/.test(tag.slice(0, 400)),
    'help screenshot describes itself for a screen reader: ' + f);
}
assert.ok(head.indexOf('id="help"') < head.indexOf('id="c-host"'),
  'the help panel sits above the connection fields');
assert.ok(/<details id="help">/.test(head),
  'help is collapsed by default, so it never blocks a repeat connection');

assert.ok(/rel="manifest"/.test(head) && /rel="apple-touch-icon"/.test(head),
  'manifest and iOS home-screen icon are linked');
assert.ok(/name="theme-color" content="#111111"/.test(head),
  'theme colour matches the dark UI, not the generator default');

// --- antislop audit 001 fixes ---------------------------------------------
const a11y = readFileSync(new URL('./docs/index.html', import.meta.url), 'utf8');

// #2 Clearing blanks the congregation's screen, so it needs a second tap.
function armGuard() {
  let armed = null, ran = 0;
  return {
    tap(btn) {
      if (armed === btn) { armed = null; ran++; return 'ran'; }
      armed = btn; return 'armed';
    },
    expire() { armed = null; },
    get ran() { return ran; },
  };
}
const g = armGuard();
assert.equal(g.tap('clear'), 'armed', 'first tap only arms');
assert.equal(g.ran, 0, 'the screen is not cleared by one tap');
assert.equal(g.tap('clear'), 'ran', 'second tap runs it');
assert.equal(g.ran, 1);
g.tap('clear'); g.expire();
assert.equal(g.tap('clear'), 'armed', 'after expiry it must be armed again');
assert.equal(g.ran, 1, 'an expired arm never fires on its own');
// Arming one button must not leave another primed.
const g2 = armGuard();
g2.tap('clear-slide');
assert.equal(g2.tap('clear-media'), 'armed', 'arming moves, it does not stack');
assert.equal(g2.ran, 0);

assert.ok(/arm\(this, '\/v1\/clear\/layer\/slide'\)/.test(a11y), 'Clear Slide is guarded');
assert.ok(/arm\(this, '\/v1\/clear\/layer\/media'\)/.test(a11y), 'Clear Media is guarded');
assert.ok(/arm\(this, forgetConn\)/.test(a11y), 'Forget connection is guarded');
assert.ok(/setTimeout\(\(\) => disarm\(false\), 3000\)/.test(a11y), 'arming expires');
// Play/Pause and the transport are reversible, so they must stay one tap.
assert.ok(/onclick="go\('\/v1\/transport\/presentation\/play'\)"/.test(a11y),
  'reversible actions are not slowed down by a guard');

// #1 A focus ring must exist and must not reuse a state colour.
assert.ok(/:focus-visible \{ outline:3px solid #6cf/.test(a11y), 'focus ring defined');
assert.ok(!/outline:\s*(none|0)/.test(a11y), 'no focus outline is ever removed');

// #3 Every text colour that failed AA is gone. Ratios computed with the
// antislop-human checker: #8a8a8a is 4.99:1 on #1b1b1b and 5.47:1 on #111.
for (const dead of ['color:#666', 'color:#777']) {
  assert.ok(!a11y.includes(dead), 'sub-AA text colour still present: ' + dead);
}

// #5 Tap targets: the chips are the primary control and were the smallest.
assert.ok(/#groups button \{ padding:14px 16px[^}]*min-height:44px/.test(a11y),
  'group chips meet the 44px target');
assert.ok(/\.minor \{[^}]*min-height:44px/.test(a11y), 'minor buttons meet the target');
assert.ok(/#slides button \{[^}]*min-height:48px/.test(a11y), 'slide buttons clear 44px');

// #4 Connection loss must be announced, not only shown.
assert.ok(/id="live"[^>]*aria-live="polite"/.test(a11y), 'status is announced');
assert.ok(/id="err" role="alert"/.test(a11y), 'errors are announced');

// --- Next slide must not lag one step behind -----------------------------
// The bug: onSlide computed the next line from the OLD slideIndex, and
// applyIndex then updated slideIndex without recomputing it. Advancing 2 -> 3
// showed songSlides[3], which had just become the current slide. The next line
// has to be recomputed after slideIndex lands, not before.
function nextPanel(slides) {
  let idx = -1, reported = '', shown = '—';
  const show = () => {
    const local = idx >= 0 ? slides[idx + 1] || '' : reported;
    shown = local.trim() || '\u2014';
  };
  return {
    onSlide(r) { reported = r; show(); },          // index not updated yet
    onIndex(i) { idx = i; show(); },               // index lands, recompute
    preview() { idx = -1; reported = ''; show(); },
    get text() { return shown; },
    get index() { return idx; },
  };
}

const SONG3 = ['v1', 'v2', 'v3', 'v4'];
const np = nextPanel(SONG3);
np.onSlide('cursor');
np.onIndex(0);
assert.equal(np.text, 'v2', 'at slide 0 the next line is v2');
// Advance: the slide frame arrives first with the old index, then the index.
np.onSlide('cursor');
np.onIndex(1);
assert.equal(np.text, 'v3', 'at slide 1 the next line is v3, never the current one');
np.onSlide('cursor');
np.onIndex(2);
assert.notEqual(np.text, 'v3', 'the next line must not echo the current slide');
assert.equal(np.text, 'v4');
// Last slide: Next will not cross into another song, so show nothing.
np.onSlide('next song first line');
np.onIndex(3);
assert.equal(np.text, '\u2014', 'no next line at the end of the song');
// Unknown index falls back to what ProPresenter reported.
const np2 = nextPanel(SONG3);
np2.onSlide('reported line');
assert.equal(np2.text, 'reported line', 'unknown index uses the reported value');
// Previewing another song clears the stale line rather than keeping the live one.
np.preview();
assert.equal(np.text, '\u2014', 'preview does not leave the previous next line up');

const nx = readFileSync(new URL('./docs/index.html', import.meta.url), 'utf8');
assert.ok(/markSong\(\);\s*\n\s*\/\/[^\n]*\n\s*\/\/[^\n]*\n\s*showNext\(\);/.test(nx) ||
  nx.indexOf('showNext();') > nx.indexOf('markSong();'),
  'showNext runs after slideIndex is assigned in applyIndex');
assert.equal((nx.match(/showNext\(\);/g) || []).length, 3,
  'showNext is called from onSlide, applyIndex and preview');

// --- single build ---------------------------------------------------------
// One page, served over HTTP from docs/ (GitHub Pages or any local server).
// It calls ProPresenter directly, so there is no proxy and no generated file.
assert.ok(!src.includes("'/api"), 'no proxy paths remain');
assert.ok(/fetch\(base\(\) \+ p/.test(src), 'requests go straight to ProPresenter');
assert.ok(/const base = \(\) => \(conn \? 'http:\/\/' \+ conn\.host/.test(src),
  'the base URL comes from the saved connection');
assert.ok(/authorization: 'Basic '/.test(src), 'credentials use a real Authorization header');
assert.ok(!/x-pp-host|pp_auth/.test(src), 'proxy routing headers and params are gone');
assert.ok(/'\?quality=400&t=' \+ Date\.now\(\)/.test(src), 'thumbnails stay cache-busted');
// Relative, so a GitHub Pages project subfolder resolves them.
assert.ok(/rel="manifest" href="site\.webmanifest"/.test(src), 'manifest is linked relatively');
assert.ok(!/href="\/favicon|href="\/site\./.test(src), 'no root-relative asset paths');

// --- hosted build: Local Network Access ------------------------------------
// This is the Feishin pattern: a static page that calls the LAN address
// directly, with no proxy on either side (verified: Feishin's /api/proxy is
// 404). Chrome 142's Local Network Access prompt exempts the request from the
// mixed-content block, but only when it knows the destination is local before
// resolving it: a private IP literal, a .local name, or targetAddressSpace.
assert.ok(/targetAddressSpace: 'local'/.test(src),
  'the hosted build annotates the fetch so the LNA exemption can apply');
assert.ok(/targetAddressSpace: 'local'/.test(src),
  'the file:// build keeps it too: browsers that do not know it ignore it');

// Every iOS browser is a WebKit shell under App Store rule 2.5.6, and WebKit
// has no Local Network Access permission, so Chrome on iPhone blocks this.
// The hosted build must say so before the operator hits it during a service.
assert.ok(/id="lan-note"/.test(src), 'the hosted build warns unsupported browsers');
assert.ok(/#lan-note \{ color:#f90/.test(src), 'the warning is styled to be readable');
assert.ok(/'targetAddressSpace' in Request\.prototype/.test(src),
  'support is feature-detected, not sniffed from the user agent');
assert.ok(/location\.protocol === 'https:'/.test(src),
  'the warning is scoped to https, where mixed content actually blocks');
// Feature detection, not user-agent sniffing: a browser either exposes the
// option or it does not.
const warn = (proto, hasOption) => proto === 'https:' && !hasOption;
assert.equal(warn('https:', false), true, 'hosted page on WebKit warns');
assert.equal(warn('https:', true), false, 'hosted page on Chromium stays quiet');
assert.equal(warn('file:', false), false, 'a local file never warns');
assert.equal(warn('http:', false), false, 'plain http has no mixed-content block');

// Phone layout: the song list sits after the transport row. The two panes put
// them in different wrappers, so DOM order no longer shows this; order:1 does,
// and the pane assertions above fix which wrapper each one is in.
const html = readFileSync(new URL('./docs/index.html', import.meta.url), 'utf8');
assert.ok(/<details class="late">\s*\n\s*<summary>Songs in playlist/.test(html),
  'song list must come after the Play/Pause row on a phone');
assert.ok(/body\.cleared #slides button\.on \{ outline-color:#f90/.test(html),
  'cleared highlight must be amber');

console.log('ok');
