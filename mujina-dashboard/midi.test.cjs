const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, 'dashboard.html'), 'utf8');
const source = html.slice(html.indexOf('const readMidi ='), html.indexOf('// MIDI controls'));
const {readMidi, midiNotes} = new Function(source + '\nreturn {readMidi, midiNotes}')();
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
  assert.deepEqual(convert(midi), [[440,500],[0,250]]);
  assert.deepEqual(convert(midi,'highest',2,1), [[880,250],[0,125]]);
});

test('conductor tempo across held notes, leading rest and repeated attacks', () => {
  const midi = song([{type:'setTempo',deltaTime:100,microsecondsPerBeat:1000000}],
    [on(50,60),off(100,60),on(0,60),off(50,60)]);
  assert.deepEqual(convert(midi), [[0,250],[262,750],[262,500]]);
});

test('overlap priority and return to held voice', () => {
  const midi = song([on(0,69),on(10,60),off(30,60),off(10,69)]);
  assert.deepEqual(convert(midi), [[440,250]]);
  assert.deepEqual(convert(midi,'last'), [[440,50],[262,150],[440,50]]);
  assert.deepEqual(convert(song([on(0,60),on(10,69),off(10,69),off(10,60)])),
    [[262,50],[440,50],[262,50]]);
});

test('same pitch on different channels retains the correct voice', () => {
  assert.deepEqual(convert(song([on(0,69),on(10,69,1),off(10,69),off(10,69,1)])), [[440,50],[440,100]]);
});

test('long sequences round boundaries without drift or truncation', () => {
  const midi = song(Array.from({length:4800}, () => [on(0,69), off(1,69)]).flat());
  midi.header.ticksPerBeat = 480;
  const notes = convert(midi);
  assert.equal(notes.length,4800);
  assert.equal(notes.reduce((sum, [,ms]) => sum + ms, 0),5000);
});

test('local file controls submit only notes and retain built-in play and stop', async () => {
  const controls = {};
  const get = id => controls[id] ??= {};
  Object.assign(get('midiTrack'), {
    replaceChildren() { this.length = 0; },
    add(option) { this.value = option.value; this.length++; }
  });
  get('midiSpeed').value = '1';
  get('midiOctave').value = '0';
  get('midiMode').value = 'highest';
  get('paDigits').setAttribute = () => {};
  get('midiPreview').classList = {remove() {}};
  const requests = [];
  const fetch = async (url, options) => {
    requests.push([url, options.body && JSON.parse(options.body)]);
    return {ok:true, json:async () => ({ok:true})};
  };
  const init = new Function('$','document','Option','fetch','setMsg','pollSoundStatus',
    html.slice(html.indexOf('const readMidi ='), html.indexOf('const sStop =')) +
    '\nreturn {playSoundTune, stopSound}');
  const noop = () => {};
  const api = init(get, {querySelectorAll:() => []}, function(text,value){this.value = value;},
    fetch, noop, noop);
  const file = get('midiFile');
  const bytes = Buffer.from('4d546864000000060000000100644d54726b0000000c009045406490450032ff2f00','hex');
  file.files = [{size:bytes.length, arrayBuffer:async () => bytes}];
  await file.onchange();
  assert.equal(get('midiPlay').disabled, false);
  await get('midiPlay').onclick();
  await api.playSoundTune('mario');
  await api.stopSound();
  assert.deepEqual(requests, [
    ['/api/v0/sound/play',{notes:[{freq_hz:440,duration_ms:500},{freq_hz:0,duration_ms:250}]}],
    ['/api/v0/sound/play',{tune:'mario'}],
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
