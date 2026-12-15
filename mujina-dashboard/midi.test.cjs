const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, 'dashboard.html'), 'utf8');
const source = html.slice(html.indexOf('const readMidi ='), html.indexOf('// MIDI controls'));
const {readMidi, midiNotes, midiCatalog} = new Function(source + '\nreturn {readMidi, midiNotes, midiCatalog}')();
const on = (deltaTime, noteNumber, channel = 0) => ({type:'noteOn', deltaTime, noteNumber, channel, velocity:80});
const off = (deltaTime, noteNumber, channel = 0) => ({type:'noteOff', deltaTime, noteNumber, channel});
const song = (...tracks) => ({header:{format:1, ticksPerBeat:100}, tracks});
function convert(data, mode = 'highest', speed = 1, octave = 0) {
  return midiNotes(data, data.tracks.length - 1, mode, speed, octave).map(n => [n.freq_hz, n.duration_ms]);
}

test('both dashboards ship identical, syntactically valid scripts', () => {
  assert.equal(html, fs.readFileSync(path.join(__dirname, '../mujina-miner/assets/dashboard.html'), 'utf8'));
  for (const [, script] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) new Function(script);
});

test('bundled parser, A4, octave, speed and velocity-zero release', () => {
  const midi = readMidi(Uint8Array.from(Buffer.from('4d546864000000060000000100644d54726b0000000c009045406490450032ff2f00','hex')));
  assert.deepEqual(convert(midi), [[440,425],[0,75],[0,250]]);
  assert.deepEqual(convert(midi,'highest',2,1), [[880,213],[0,37],[0,125]]);
});

test('conductor tempo across held notes, leading rest and repeated attacks', () => {
  const midi = song([{type:'setTempo',deltaTime:100,microsecondsPerBeat:1000000}],
    [on(50,60),off(100,60),on(0,60),off(50,60)]);
  assert.deepEqual(convert(midi), [[0,250],[262,638],[0,112],[262,425],[0,75]]);
});

test('overlap priority and return to held voice', () => {
  const midi = song([on(0,69),on(10,60),off(30,60),off(10,69)]);
  assert.deepEqual(convert(midi), [[440,213],[0,37]]);
  assert.deepEqual(convert(midi,'last'), [[440,43],[0,7],[262,128],[0,22],[440,43],[0,7]]);
  assert.deepEqual(convert(song([on(0,60),on(10,69),off(10,69),off(10,60)])),
    [[262,43],[0,7],[440,43],[0,7],[262,43],[0,7]]);
});

test('same pitch on different channels retains the correct voice', () => {
  assert.deepEqual(convert(song([on(0,69),on(10,69,1),off(10,69),off(10,69,1)])), [[440,43],[0,7],[440,85],[0,15]]);
});

test('long sequences round boundaries without drift or truncation', () => {
  const midi = song(Array.from({length:4800}, () => [on(0,69), off(1,69)]).flat());
  midi.header.ticksPerBeat = 480;
  const notes = convert(midi);
  assert.equal(notes.length,4800);
  assert.equal(notes.reduce((sum, [,ms]) => sum + ms, 0),5000);
});

test('dashboard plays only MIDI sequences and retains Nano stop', async () => {
  const controls = {};
  const get = id => controls[id] ??= {};
  for (const id of ['midiTrack', 'midiSong']) Object.assign(get(id), {
    length:0,
    replaceChildren() { this.length = 0; },
    add(option) { if (!this.length++) this.value = option.value; }
  });
  get('midiSpeed').value = '1';
  get('midiOctave').value = '0';
  get('midiMode').value = 'highest';
  get('paDigits').setAttribute = () => {};
  assert.doesNotMatch(html, /midiPreview|paPause|AudioContext|createOscillator|<audio\b/i);
  const requests = [];
  const fetch = async (url, options) => {
    requests.push([url, options.body && JSON.parse(options.body)]);
    return {ok:true, json:async () => ({ok:true})};
  };
  const init = new Function('$','document','Option','fetch','setMsg','pollSoundStatus',
    html.slice(html.indexOf('const readMidi ='), html.indexOf('const sStop =')));
  const noop = () => {};
  init(get, {querySelectorAll:() => []}, function(text,value){this.value = value;},
    fetch, noop, noop);
  assert.equal(get('midiSong').length, 15);
  assert.doesNotMatch(html, /midiGate/);
  assert.equal(get('midiOctave').value, '+1');
  assert.equal(get('midiTrack').length, 4);
  assert.equal(get('midiPlay').disabled, false);
  await get('midiPlay').onclick();
  const picked = requests[0][1].notes;
  assert.deepEqual(picked.slice(0,2), [{freq_hz:311,duration_ms:136},{freq_hz:0,duration_ms:24}]);
  assert.equal(picked.reduce((sum,n) => sum+n.duration_ms,0),183351);
  get('midiSong').value = 'mario';
  get('midiSong').onchange();
  assert.equal(get('midiOctave').value, '0');
  await get('midiPlay').onclick();
  const mario = readMidi(fs.readFileSync(path.join(__dirname, 'midi/mario.mid')));
  await get('paStop').onclick();
  assert.deepEqual(requests, [
    ['/api/v0/sound/play',{notes:picked}],
    ['/api/v0/sound/play',{notes:midiNotes(mario,0,'highest',1,0)}],
    ['/api/v0/sound/stop',undefined]
  ]);
});

for (const [file, format, durations] of [
  ['foggy-mountain-breakdown.mid', 0, [145665]],
  ['slayer-raining-blood.mid', 1, [183351, 183351, 183351, 135638]]
]) {
  test(file + ' preserves each track duration under both priorities', () => {
    const midi = readMidi(fs.readFileSync(path.join(__dirname, 'fixtures', file)));
    assert.equal(midi.header.format, format);
    assert.equal(midi.tracks.length, durations.length);
    let differs = false;
    durations.forEach((expected, index) => {
      const highest = midiNotes(midi, index, 'highest', 1, 0);
      const last = midiNotes(midi, index, 'last', 1, 0);
      if (highest.length !== last.length) differs = true;
      for (const notes of [highest, last]) {
        assert.ok(notes.every(n => Number.isInteger(n.duration_ms) && n.duration_ms > 0));
        assert.equal(notes.reduce((sum, n) => sum + n.duration_ms, 0), expected);
      }
    });
    assert.ok(differs, 'priority should affect at least one polyphonic track');
  });
}

test('PizzAndy uses accepted shares, raw record difficulty and live status', () => {
  const elements = {};
  const get = id => elements[id] ??= {
    classList: {toggle() {}, remove() {}, add() {}, contains() { return false; }},
    replaceChildren(...digits) { this.textContent = digits.join(''); }
  };
  const update = new Function('$', 'mk', 'isTheme', 'setTimeout',
    html.slice(html.indexOf('let paPreviousBest'), html.indexOf('async function tick()')) +
    'return updatePizzaConsole;')(get, (_, cls, digit) => digit, () => true, () => {});
  const data = {shares:99, pools:[{accepted:7, connected:true},{accepted:5}],
    fleet:{hashrate_ghs:5000}, boards:[{best_share_diff:4000001}], best_diff:'4M'};
  update(data);
  assert.equal(get('paCount').textContent, '0000012');
  assert.equal(get('paMining').textContent, 'Mining');
  assert.equal(get('paPool').textContent, 'Pool online');
  assert.equal(get('paBest').textContent, 'BEST SHARE 4M');
  update({...data, boards:[]});
  update(data);
  assert.equal(get('paBest').textContent, 'BEST SHARE 4M');
  update({...data, paused:true, boards:[{best_share_diff:4000002}]});
  assert.match(get('paBest').textContent, /NEW BEST/);
  assert.equal(get('paMining').textContent, 'Paused');
  update(null);
  assert.equal(get('paMining').textContent, 'Offline');
  assert.equal(get('paCount').textContent, '-------');
});

test('catalog contains only shipped MIDI assets, with no file input', () => {
  assert.doesNotMatch(html, /midiFile|voodoo_people|accept="[^"]*\.mid/);
  assert.doesNotMatch(html, /data-tune=|sound-play-btn|playSoundTune/);
  const builtins = fs.readdirSync(path.join(__dirname,'midi')).filter(f => f.endsWith('.mid')).map(f => f.slice(0,-4));
  assert.deepEqual(midiCatalog.map(s => s.id).sort(), ['raining','foggy',...builtins].sort());
  for (const song of midiCatalog) {
    const file = {raining:'fixtures/slayer-raining-blood.mid', foggy:'fixtures/foggy-mountain-breakdown.mid'}[song.id]
      || 'midi/' + song.id + '.mid';
    assert.equal(song.base64, fs.readFileSync(path.join(__dirname, file)).toString('base64'));
  }
});

test('all firmware melodies use 85% picked notes without moving rests', () => {
  const rust = fs.readFileSync(path.join(__dirname,'../mujina-miner/src/peripheral/buzzer.rs'),'utf8');
  const ids = [...rust.split('pub const AVAILABLE_TUNES')[1].split('];')[0].matchAll(/"([a-z_]+)"/g)];
  assert.equal(ids.length,13);
  for (const [,id] of ids) {
    const song = midiCatalog.find(s => s.id === id);
    const notes = convert(readMidi(Buffer.from(song.base64,'base64')));
    const body = rust.slice(rust.indexOf('"' + id + '"',rust.indexOf('pub fn get_tune_notes'))).split('])')[0];
    const expected = [...body.matchAll(/freq_hz:\s*(\d+),\s*duration_ms:\s*(\d+)/g)];
    let i = 0;
    for (const [,freq,duration] of expected) {
      const [hz,ms] = notes[i++];
      assert.ok(Math.abs(hz - freq) <= 1, id + ' pitch ' + hz);
      assert.equal(ms, +freq ? Math.round(+duration * 85 / 100) : +duration, id);
      if (+freq) assert.deepEqual(notes[i++], [0, +duration - ms], id);
    }
    assert.equal(i, notes.length, id);
  }
});
