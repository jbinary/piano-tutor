// Runs the real app (OSMD + app.js) in jsdom and plays notes into it.
// Usage: npm install && npm test
import { JSDOM } from 'jsdom';
import 'fake-indexeddb/auto';
import * as esbuild from 'esbuild';
import fs from 'node:fs';
import assert from 'node:assert/strict';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const html = fs.readFileSync(`${ROOT}/index.html`, 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://localhost/' });
const w = dom.window;
w.setImmediate = setImmediate; w.indexedDB = indexedDB; w.IDBKeyRange = IDBKeyRange;
w.TextDecoder = TextDecoder; w.alert = (m) => { throw new Error('alert: ' + m); };
w.HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
w.HTMLDialogElement.prototype.close ??= function () { this.open = false; };
w.Element.prototype.scrollTo = () => {};
// layout stubs OSMD needs in jsdom
Object.defineProperty(w.HTMLElement.prototype, 'offsetWidth', { get: () => 1200 });
const anything = new Proxy(function () {}, { get: (o, k) => (k === Symbol.toPrimitive ? () => 0 : anything), apply: () => anything });
w.HTMLCanvasElement.prototype.getContext = () => new Proxy({ measureText: (t) => ({ width: String(t).length * 7, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2, fontBoundingBoxAscent: 8, fontBoundingBoxDescent: 2 }) }, { get: (o, k) => (k in o ? o[k] : () => anything), set: () => true });
w.SVGElement.prototype.getBBox = () => ({ x: 0, y: 0, width: 10, height: 10 });
w.eval(fs.readFileSync(`${ROOT}/vendor/opensheetmusicdisplay.min.js`, 'utf8'));
const bundle = await esbuild.build({ entryPoints: [`${ROOT}/app.js`], bundle: true, format: 'iife', write: false });
w.eval(bundle.outputFiles[0].text);

const t = w.__tutor;
const file = new w.File([fs.readFileSync(`${ROOT}/samples/test-two-hands.musicxml`)], 'test-two-hands.musicxml');
file.arrayBuffer ??= async () => { const b = fs.readFileSync(`${ROOT}/samples/test-two-hands.musicxml`); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); };
await t.addFile(file);

const S = t.state;
const fmt = (st) => st.notes.map((n) => n.hand + n.midi).join(' ') || '-';
console.log('steps:', S.steps.map((s) => `b${s.bar}[${fmt(s)}]`).join('  '));
assert.deepEqual([...S.steps.map(fmt)], ['R60 L48', 'R62', 'R64 L43', 'R60 R64 R67', 'R66 L48', '-', '-']);
assert.equal(S.step, 0);

const play = (...ns) => { for (const n of ns) t.noteOn(n); for (const n of ns) t.noteOff(n); };
const cursorBar = () => t.osmd.cursor.iterator.CurrentMeasureIndex;
const statsEl = w.document.querySelector('#pass-stats');
/** The piece ended: its stats pop up and it starts again from the beginning. */
const startedOver = (msg) => {
  assert.equal(statsEl.hidden, false, `${msg}: stats shown`);
  assert.equal(S.step, 0, `${msg}: back to the start`);
  assert.equal(S.wrong, 0); assert.equal(S.played, 0);
  statsEl.hidden = true;
};

play(60); assert.equal(S.step, 0, 'needs both hands');
play(61); assert.equal(S.wrong, 1);
play(48); assert.equal(S.step, 0, 'hands played one after another do not count');
play(60, 48); assert.equal(S.step, 1);
play(62); assert.equal(S.step, 2);
play(64, 43); assert.equal(S.step, 3);
play(60, 64); assert.equal(S.step, 3, 'chord incomplete');
play(67); assert.equal(S.step, 3, 'chord notes played one after another do not count');
t.noteOn(60); t.noteOn(64); t.noteOff(60); t.noteOn(67);
assert.equal(S.step, 3, 'a chord note released early does not count');
assert.ok(!w.document.querySelector('[data-midi="60"]').classList.contains('ok'), 'released chord note loses its green');
t.noteOn(60); assert.equal(S.step, 4, 'all held together'); assert.equal(cursorBar(), 1);
t.noteOff(60); t.noteOff(64); t.noteOff(67);
play(66, 48);
startedOver('both hands');
assert.equal(cursorBar(), 0);
console.log('both hands: ok');

// right hand only
w.document.querySelector('[data-hand=R]').click();
w.document.querySelector('#btn-restart').click();
assert.equal(S.step, 0); assert.equal(S.wrong, 0);
play(60); play(62); play(64); play(60, 64, 67);
assert.equal(S.step, 4); play(66); startedOver('right hand');
console.log('right hand: ok');

// left hand only: steps 0, 2, 4
w.document.querySelector('[data-hand=L]').click();
w.document.querySelector('#btn-restart').click();
play(48); assert.equal(S.step, 2); play(43); assert.equal(S.step, 4); play(48);
assert.ok(statsEl.querySelector('.details').textContent.startsWith('No wrong notes · 3 played 🎉'));
startedOver('left hand');
console.log('left hand: ok');

// loop bar 1 with both hands
w.document.querySelector('[data-hand=both]').click();
w.document.querySelector('#loop-to').value = '1';
w.document.querySelector('#loop-to').dispatchEvent(new w.Event('change'));
const lo = w.document.querySelector('#loop-on'); lo.checked = true; lo.dispatchEvent(new w.Event('change'));
assert.equal(S.step, 0);
// no tempo in the file: OSMD's default; play each quarter in twice its written time
const beat = 60 / S.steps[0].bpm;
assert.deepEqual([...S.steps.slice(0, 4).map((st) => st.seconds)], [beat, beat, beat, beat]);
let now = 1000;
w.performance.now = () => now;
play(60, 48); now += 2000 * beat; play(62); play(61); now += 2000 * beat; play(64, 43);
now += 60_000; // a long pause counts as at most 10 s
play(60, 64, 67);
assert.equal(S.step, 0, 'looped back'); assert.equal(cursorBar(), 0);
const stats = statsEl;
assert.equal(stats.hidden, false);
const passTime = 4 * beat + 10; // 0:12 at 120 bpm
const tempoPct = Math.round((100 * 3 * beat) / passTime);
const expectScore = Math.round(100 * (8 / 9) ** 2 * ((3 * beat) / passTime));
assert.equal(stats.querySelector('.score').textContent, `🔁 Score ${expectScore}`);
assert.equal(stats.querySelector('.details').textContent, `1 wrong · 11% of 9 notes played · 0:${String(Math.round(passTime)).padStart(2, '0')} · ${tempoPct}% of tempo`);
console.log('  pass stats:', stats.textContent);
assert.equal(S.wrong, 0, 'wrong count reset on each loop'); assert.equal(S.played, 0);
assert.ok(!w.document.querySelector('#progress').textContent.includes('✗'));
play(61);
assert.equal(w.document.querySelector('#progress').textContent, 'Bar 1 · 0% · 1 ✗');
assert.equal(w.document.querySelector('#progress .num').style.width, '1ch', 'bar number sized for the last bar');
assert.equal(stats.querySelector('.best').textContent, '🏆 New best!');
assert.equal(S.best['both bars 1-1'].score, expectScore);
assert.deepEqual({ ...S.best['both bars 1-1'], date: 0 }, { score: expectScore, wrong: 1, notes: 9, seconds: Math.round(passTime), tempo: tempoPct, date: 0 });
// a slower second pass keeps the best
play(60, 48); now += 60_000; play(62); now += 60_000; play(64, 43); now += 60_000; play(60, 64, 67);
assert.equal(stats.querySelector('.best').textContent.split(' · ')[0], `Best ${expectScore}`);
assert.equal(S.best['both bars 1-1'].score, expectScore);
// a pass where notes were skipped with ▶ can't be a best
play(60, 48); w.document.querySelector('#btn-next').click(); play(64, 43); play(60, 64, 67);
assert.equal(stats.querySelector('.best'), null);
console.log('loop: ok');

// a tempo of your own: half the written one gives each quarter twice the time, and its own best
const tempoIn = w.document.querySelector('#tempo');
assert.equal(tempoIn.placeholder, String(S.steps[0].bpm), 'the written tempo is shown');
assert.equal(tempoIn.value, '');
tempoIn.value = String(S.steps[0].bpm / 2); tempoIn.dispatchEvent(new w.Event('change'));
assert.equal(S.tempo, S.steps[0].bpm / 2);
statsEl.hidden = true;
play(60, 48); now += 2000 * beat; play(62); now += 2000 * beat; play(64, 43); now += 2000 * beat; play(60, 64, 67);
assert.equal(stats.querySelector('.details').textContent.split(' · ').at(-1), '100% of tempo');
assert.equal(stats.querySelector('.score').textContent, '🔁 Score 100');
assert.equal(S.best[`both bars 1-1 ♩${S.tempo}`].score, 100, 'kept apart from bests at the written tempo');
assert.equal(S.best['both bars 1-1'].score, expectScore);
await new Promise((r) => setTimeout(r, 700));
await t.openScore(S.scoreId);
assert.equal(S.tempo, S.steps[0].bpm / 2, 'saved per piece'); assert.equal(tempoIn.value, String(S.tempo));
tempoIn.value = String(S.steps[0].bpm); tempoIn.dispatchEvent(new w.Event('change'));
assert.equal(S.tempo, null, 'the written tempo means no override'); assert.equal(tempoIn.value, '');
statsEl.hidden = true;
console.log('tempo: ok');

// prev/next buttons and cursor sync
w.document.querySelector('#btn-next').click(); w.document.querySelector('#btn-next').click();
assert.equal(S.step, 2);
w.document.querySelector('#btn-prev').click(); assert.equal(S.step, 1);
const iter = t.osmd.cursor.iterator;
assert.equal(iter.CurrentVoiceEntries[0].Notes[0].halfTone + 12, 62, 'cursor sits on D4');
console.log('prev/next + cursor: ok');

// target highlighting on the on-screen keyboard
const kb = w.document.querySelector('#keyboard');
assert.ok(kb.querySelector('[data-midi="62"]').classList.contains('target-R'));
console.log('keyboard keys:', kb.children.length);

// progress persisted, reopening restores position
await new Promise((r) => setTimeout(r, 700));
await t.openScore(S.scoreId);
assert.equal(S.step, 1); assert.equal(S.loop.on, true);
assert.equal(S.best['both bars 1-1'].score, expectScore, 'best kept');
console.log('persistence: ok');
const mxl = fs.readFileSync(`${ROOT}/samples/test-two-hands.mxl`);
const f2 = new w.File([mxl], 'test.mxl'); f2.arrayBuffer = async () => mxl.buffer.slice(mxl.byteOffset, mxl.byteOffset + mxl.length);
await t.addFile(f2);
assert.equal(S.steps.length, 7); assert.equal(w.document.querySelector('#title').textContent, 'Wait Mode Test');
console.log('mxl: ok');
// repeats, 1st/2nd endings and D.C. al Fine are followed in playing order
const loadSample = async (name) => {
  const buf = fs.readFileSync(`${ROOT}/samples/${name}`);
  const f = new w.File([buf], name);
  f.arrayBuffer = async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length);
  await t.addFile(f);
};
for (const [name, order] of [
  ['test-repeat.musicxml', [1, 2, 3, 2, 3, 4]],
  ['test-volta.musicxml', [1, 2, 3, 2, 4, 5]],
  ['test-repeat-from-start.musicxml', [1, 2, 1, 2, 3]],
  ['test-dc.musicxml', [1, 2, 3, 1, 2]],
]) {
  await loadSample(name);
  assert.deepEqual([...S.steps.map((s) => s.bar)], order, name);
  for (const st of [...S.steps]) for (const n of st.notes) play(n.midi);
  startedOver(name);
  assert.equal(t.osmd.cursor.iterator.CurrentMeasureIndex, 0, `${name} restart goes to bar 1`);
}
// a loop ending where the score's repeat ends doesn't play the repeat too
await loadSample('test-repeat.musicxml'); // bars 1 2 3 2 3 4
const loopTo = (a, b) => {
  w.document.querySelector('#loop-from').value = a; w.document.querySelector('#loop-to').value = b;
  w.document.querySelector('#loop-to').dispatchEvent(new w.Event('change'));
  lo.checked = true; lo.dispatchEvent(new w.Event('change'));
};
loopTo(2, 3);
assert.equal(S.step, 1);
statsEl.hidden = true;
for (const k of [1, 2]) for (const n of S.steps[k].notes) play(n.midi);
assert.equal(S.step, 1, 'back to bar 2 after one pass'); assert.equal(statsEl.hidden, false);
// a repeat inside the loop is still played
loopTo(1, 4);
statsEl.hidden = true;
for (const k of [0, 1, 2, 3]) for (const n of S.steps[k].notes) play(n.midi);
assert.equal(S.step, 4, 'the repeat inside the loop'); assert.equal(statsEl.hidden, true);
lo.checked = false; lo.dispatchEvent(new w.Event('change'));
console.log('repeats: ok');

// held wrong notes are marked on the score at the right pitch and staff, and vanish on release
await loadSample('test-two-hands.musicxml');
const layer = () => w.document.querySelector('.marks');
const dots = () => [...layer().querySelectorAll('.mark-dot')];
const centreY = (el) => parseFloat(el.style.top) + parseFloat(el.style.height) / 2;
const staffTop = (i) => t.osmd.GraphicSheet.MeasureList[0][i].ParentStaffLine.PositionAndShape.AbsolutePosition.y * 10;
// step 0 wants C4 (treble) + C3 (bass)
t.noteOn(62); // D4: one staff step above C4 on the treble staff (top line F5)
assert.equal(dots().length, 1);
assert.equal(centreY(dots()[0]), staffTop(0) + (38 - 29) * 5);
t.noteOn(50); // D3: nearest target is C3, so it goes on the bass staff (top line A3)
assert.equal(centreY(dots()[1]), staffTop(1) + (26 - 22) * 5);
t.noteOff(62);
assert.equal(dots().length, 1, 'released key loses its dot');
assert.equal(centreY(dots()[0]), staffTop(1) + (26 - 22) * 5, 'held key keeps its dot');
t.noteOff(50);
assert.equal(layer().children.length, 0);
t.noteOn(61); // C#4 is drawn on the C line with a sharp and a ledger line
assert.equal(centreY(dots()[0]), staffTop(0) + (38 - 28) * 5);
assert.equal(layer().querySelectorAll('.mark-sharp').length, 1);
assert.equal(layer().querySelectorAll('.mark-ledger').length, 1);
t.noteOff(61);
assert.equal(layer().children.length, 0, 'sharp and ledger line go too');
t.noteOn(84); // C6 needs two ledger lines above the treble staff
assert.equal(layer().querySelectorAll('.mark-ledger').length, 2);
t.noteOff(84);
assert.equal(S.wrong, 4);
t.noteOn(62);
w.document.querySelector('#btn-restart').click();
assert.equal(layer().children.length, 0, 'restart clears marks');
t.noteOff(62);
// correct keys held while the step is incomplete are marked in blue, the same way as wrong ones
const blues = () => [...layer().querySelectorAll('.mark-dot.correct')];
assert.equal(S.step, 0); // wants C4 + C3
t.noteOn(60);
assert.equal(blues().length, 1, 'blue while C3 is still missing, even with no wrong key');
assert.equal(centreY(blues()[0]), staffTop(0) + (38 - 28) * 5, 'C4 in blue');
t.noteOn(62); // plus D4 wrong
assert.equal(blues().length, 1);
assert.equal(parseFloat(blues()[0].style.left), parseFloat(dots().find((d) => !d.classList.contains('correct')).style.left), 'same column as the red dot');
assert.equal(layer().querySelectorAll('.mark-ledger.correct').length, 1, "C4's ledger line in blue");
t.noteOff(60);
assert.equal(blues().length, 0, 'released correct key loses its blue dot');
t.noteOn(60);
assert.equal(blues().length, 1);
t.noteOff(62);
assert.equal(blues().length, 1, 'blue stays after the wrong key is released');
t.noteOn(62); t.noteOn(48); // completing the step moves on and clears the blue
assert.equal(S.step, 1); assert.equal(blues().length, 0);
assert.equal(layer().querySelectorAll('.correct').length, 0);
t.noteOff(62); t.noteOff(60); t.noteOff(48);
// written spelling: F#4 in bar 2 is drawn on the F line with a sharp
while (S.step < 4) w.document.querySelector('#btn-next').click();
t.noteOn(66); t.noteOn(70);
const top1 = t.osmd.GraphicSheet.MeasureList[1][0].ParentStaffLine.PositionAndShape.AbsolutePosition.y * 10;
assert.equal(centreY(blues()[0]), top1 + (38 - 31) * 5);
assert.equal(layer().querySelector('.mark-sharp.correct')?.textContent, '♯');
t.noteOff(66); t.noteOff(70);
const { spelledDiatonic } = await import(`${ROOT}/marks.js`);
assert.equal(spelledDiatonic(70, 11, -1), 34, 'Bb4 is written on the B line');
assert.equal(spelledDiatonic(72, 11, 1), 34, 'B#4 is the same key as C5 but on the B line');
console.log('wrong-note marks: ok');
// the on-screen keyboard can be hidden, and that is remembered
const keysBtn = w.document.querySelector('#btn-keys');
assert.equal(w.document.querySelector('#keyboard').hidden, false);
keysBtn.click();
assert.equal(w.document.querySelector('#keyboard').hidden, true);
assert.ok(!keysBtn.classList.contains('on'));
assert.equal(w.localStorage.getItem('showKeyboard'), 'false');
t.noteOn(60); t.noteOff(60); // playing still works while hidden
keysBtn.click();
assert.equal(w.document.querySelector('#keyboard').hidden, false);
assert.ok(keysBtn.classList.contains('on'));
console.log('hide keyboard: ok');
// transposition: the score and the notes to play move together, and it is saved per piece
await loadSample('test-two-hands.musicxml');
const tr = w.document.querySelector('#transpose');
const setTr = (n) => { tr.value = String(n); tr.dispatchEvent(new w.Event('change')); };
const midis = () => [...S.steps.map((st) => st.notes.map((n) => n.midi).join(' '))];
const { spelledDiatonic: sd } = await import(`${ROOT}/marks.js`);
const spelled = (i) => [...S.steps[i].notes.map((n) => `${sd(n.midi, n.fund, n.alter)}/${n.alter}`)];
assert.equal(tr.value, '0');
w.document.querySelector('#btn-next').click(); // stay on the same step through transposing
setTr(2);
assert.deepEqual(midis(), ['62 50', '64', '66 45', '62 66 69', '68 50', '', '']);
assert.equal(S.step, 1, 'cursor stays put');
play(62); assert.equal(S.step, 1, 'the untransposed note is now wrong'); assert.equal(S.wrong, 1);
play(64); assert.equal(S.step, 2);
assert.deepEqual(spelled(0), ['29/0', '22/0'], 'C becomes D on the staff');
assert.deepEqual(spelled(2), ['31/1', '19/0'], 'E becomes F#, G2 becomes A2');
setTr(-1);
assert.deepEqual(midis(), ['59 47', '61', '63 42', '59 63 66', '65 47', '', '']);
assert.deepEqual(spelled(4), ['31/0', '20/0'], 'F# becomes F natural, C3 becomes B2');
setTr(0);
assert.deepEqual(midis(), ['60 48', '62', '64 43', '60 64 67', '66 48', '', '']);
assert.deepEqual(spelled(0), ['28/0', '21/0'], 'back to the written spelling');
setTr(2);
await new Promise((r) => setTimeout(r, 700));
await t.openScore(S.scoreId);
assert.equal(tr.value, '2', 'transpose restored on reopening');
assert.equal(S.steps[0].notes[0].midi, 62);
console.log('transpose: ok');

// notes under an 8va line: the keys are the sounding pitches (also when transposed), and the dots
// are drawn where the notes are written, an octave lower
await loadSample('test-8va.musicxml');
assert.deepEqual(midis(), ['83 88', '79']);
const top8 = t.osmd.GraphicSheet.MeasureList[0][0].ParentStaffLine.PositionAndShape.AbsolutePosition.y * 10;
t.noteOn(83); // B5 held, E6 missing: blue dot on the B4 line (4 half-spaces below the top line)
assert.equal(centreY(blues()[0]), top8 + 4 * 5);
t.noteOn(84); // wrong C6: red dot on the C5 space
assert.equal(centreY(dots().find((d) => !d.classList.contains('correct'))), top8 + 3 * 5);
t.noteOff(84); t.noteOff(83);
setTr(3);
assert.deepEqual(midis(), ['86 91', '82'], 'transposing keeps the 8va');
setTr(-12);
assert.deepEqual(midis(), ['71 76', '67']);
console.log('8va: ok');

// a chord with only one note tied: the whole chord is held, only the other hand plays
setTr(0);
await loadSample('test-chord-tie.musicxml');
assert.deepEqual(midis(), ['65 74 50', '57', '76 50']);
console.log('chord tie: ok');

// a vocal part printed above the piano is not played
await loadSample('test-voice-and-piano.musicxml');
assert.deepEqual([...S.steps.map(fmt)], ['R64 L48', '-', 'R67'], 'the B4 sung alone is skipped');
assert.deepEqual(midis().filter(Boolean), ['64 48', '67']);
console.log('voice part: ok');
console.log('ALL OK');
process.exit(0);
