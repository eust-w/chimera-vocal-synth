/**
 * Sing mode's live path end to end, without a browser: the key handling in src/ui/singing.ts
 * talks to a stand-in for the audio engine that does what the worklet does with each message
 * (schedule at clock + lead, release by tag, cancel), on the real engine (the wasm build, in its
 * own instance as in the worklet). The store's tab switches are tested here too, against the
 * same stand-in: a second file mocking the engine module would replace this one's mid-run.
 */
import { afterEach, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { initEngine, WasmVoice } from "./harness.ts";
import type { Gesture, Plan } from "../src/wasm/types.ts";
const MALE = { female: 0, child: 0 };

await initEngine();
const { activation } = await import("../src/wasm/engine.ts");
const midiToHz = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

const FS = 48000;
let voice = new WasmVoice(FS);
/** a chord's other voices (voice 0 is `voice`); empty while one voice plays */
let others: WasmVoice[] = [];
const voiceAt = (v: number) => (v ? others[v - 1] : voice);
/** what the store sends a chord's voices in Play: [voice, f0, snap] and [voice, gate] */
const voiceSources: [number, number, boolean][] = [];
const gates: [number, number][] = [];
/** the voice the head was told to show, and the counts of voices sent, in order */
const shows: number[] = [];
const counts: number[] = [];
/** what the worklet answers when a scheduled plan starts (singing.ts registers one at import) */
let planned: (m: { type: "planned"; id: number; t0: number; end: number }) => void = () => {};
const fakeEngine = {
  latest: null,
  voiceClock: () => voice.clock,
  onPlanned: (f: typeof planned) => ((planned = f), () => {}),
  scheduleGestures: (gs: Gesture[], lead = 0.006, v = 0) => {
    voiceAt(v).schedule(gs, lead);
  },
  voiceSource: (v: number, values: { f0?: number }, snap = false) => {
    if (values.f0 !== undefined) voiceSources.push([v, values.f0, snap]);
  },
  gate: (level: number, v = 0) => void gates.push([v, level]),
  showVoice: (v: number) => void shows.push(v),
  setVoices: (n: number) => void counts.push(n),
  schedule: (plan: { gestures: Gesture[] }) => {
    voice.schedule(plan.gestures, 0.03, true);
    return 1;
  },
  // a tag is one note's, on whichever voice sings it (as the worklet does)
  release: (tag: number) => [voice, ...others].forEach((w) => w.release(tag)),
  stopSpeech: () => [voice, ...others].forEach((w) => w.stop()),
};
let startAudio: () => void = () => {};
/** what the store does after the audio was rebuilt at the lighter rate (it registers at import) */
let rebuilt: () => void = () => {};
const engineStub = new Proxy(
  {
    ...fakeEngine,
    start: () => new Promise<void>((r) => (startAudio = r)),
    onRebuilt: (f: () => void) => ((rebuilt = f), () => {}),
  } as Record<string, unknown>,
  // every other engine call the store makes (volume, body, gate…) does nothing here
  { get: (t, k) => (k in t ? t[k as string] : () => {}), set: (t, k, v) => ((t[k as string] = v), true) },
);
mock.module("../src/audio/AudioEngine.ts", () => ({ engine: engineStub }));
/** the device's storage (bun has none): Sing keeps its settings here */
const stored = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v) };
const { useSing, singNoteOn, singNoteOff, playTune, stopSinging, tickSinging, setVoiceCount, roll, alloc, LIVE_TUNE, onSingNoteOn } = await import("../src/ui/singing.ts");
const gesturesOf = () => voice.score();
/** breath the score is giving now (strength-weighted activation of breath gestures) */
const breathNow = () => {
  const t = voice.clock;
  let breath = 0;
  for (const g of voice.score()) if (g.targets.breath !== undefined) breath += activation(g, t) * g.strength;
  return breath;
};

/** Render `sec` seconds; per 2.7 ms block: f0, voicing, output RMS, narrowest oral area. */
function run(sec: number) {
  const n = Math.round(sec * FS);
  const f0: number[] = [], voicing: number[] = [], rms: number[] = [], minOral: number[] = [];
  for (let i = 0; i < n; i += 128) {
    const m = Math.min(128, n - i);
    const out = voice.render(m);
    let e = 0;
    for (let j = 0; j < m; j++) e += out[j] * out[j];
    rms.push(Math.sqrt(e / m));
    const st = voice.state();
    f0.push(st.f0);
    voicing.push(st.voicing);
    let mn = Infinity;
    for (const a of st.orAreas) mn = Math.min(mn, a);
    minOral.push(mn);
  }
  // the last 40 % of the span, where a note has settled
  const late = <T,>(xs: T[]) => xs.slice(Math.floor(xs.length * 0.6));
  return { f0, voicing, rms, minOral, late };
}
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const cents = (f: number, midi: number) => 1200 * Math.log2(f / midiToHz(midi));

describe("Sing mode, live keys", () => {
  test("each key sings the next syllable at its pitch; legato, melisma and release to silence", () => {
    voice = new WasmVoice(FS);
    useSing.getState().setVibrato(0);
    useSing.getState().setLyrics("la ma -");
    expect(useSing.getState().syllables.map((s) => s.text)).toEqual(["la", "ma", "~"]);
    run(0.1);

    // first key: /la/ on A2
    singNoteOn(45, 96, MALE);
    expect(useSing.getState().cursor).toBe(1);
    const a = run(0.5);
    expect(Math.abs(cents(median(a.late(a.f0)), 45))).toBeLessThan(30);
    expect(Math.min(...a.late(a.voicing))).toBeGreaterThan(0.5);

    // second key pressed while the first is down: legato into /ma/ on C3 (the lips close once)
    singNoteOn(48, 96, MALE);
    const b = run(0.5);
    expect(Math.abs(cents(median(b.late(b.f0)), 48))).toBeLessThan(30);
    expect(Math.min(...b.minOral)).toBeLessThan(0.05); // the /m/ closure
    expect(Math.min(...b.late(b.minOral))).toBeGreaterThan(0.2); // open again on the vowel

    // releasing the first key (no longer sounding) changes nothing
    singNoteOff(45, MALE);
    const c = run(0.2);
    expect(Math.min(...c.voicing)).toBeGreaterThan(0.5);

    // melisma: the vowel carries on to E3 without a consonant
    singNoteOn(52, 96, MALE);
    expect(useSing.getState().cursor).toBe(0); // wrapped round
    const d = run(0.5);
    expect(Math.abs(cents(median(d.late(d.f0)), 52))).toBeLessThan(30);
    expect(Math.min(...d.minOral)).toBeGreaterThan(0.2);
    expect(Math.min(...d.voicing)).toBeGreaterThan(0.5);

    // releasing E3 while C3 is still down glides back to C3 on the same vowel
    singNoteOff(52, MALE);
    const e = run(0.4);
    expect(Math.abs(cents(median(e.late(e.f0)), 48))).toBeLessThan(30);
    expect(Math.min(...e.voicing)).toBeGreaterThan(0.5);

    // last key up: the note ends and the voice falls silent
    singNoteOff(48, MALE);
    const f = run(0.6);
    let peak = 0;
    for (const r of [...a.rms, ...b.rms]) peak = Math.max(peak, r);
    expect(Math.max(...f.rms.slice(Math.floor(0.3 * FS / 128)))).toBeLessThan(peak * 0.003); // < -50 dB
  });

  test("a soft key breathes less than a hard one", () => {
    const level = (velocity: number) => {
      voice = new WasmVoice(FS);
      useSing.getState().setLyrics("ah");
      run(0.05);
      singNoteOn(50, velocity, MALE);
      const r = run(0.5);
      singNoteOff(50, MALE);
      run(0.4);
      return { rms: median(r.late(r.rms)) };
    };
    const soft = level(30), hard = level(127);
    if (process.env.SING_VERBOSE) console.log(`hard vs soft key: ${(20 * Math.log10(hard.rms / soft.rms)).toFixed(1)} dB`);
    expect(hard.rms / soft.rms).toBeGreaterThan(1.6); // > 4 dB
  });

  test("a tune still waiting for audio or the dictionary is cancelled by a stop", async () => {
    voice = new WasmVoice(FS);
    let scheduled = 0;
    const schedule = engineStub.schedule as typeof fakeEngine.schedule;
    engineStub.schedule = (plan: { gestures: Gesture[] }) => (scheduled++, schedule(plan));
    let go!: () => void;
    const waiting = playTune("dreamy", MALE, () => new Promise<void>((r) => (go = r)));
    stopSinging(); // e.g. the mode changed while audio was starting
    go();
    expect(await waiting).toBe(false);
    expect(scheduled).toBe(0);
    expect(useSing.getState().playing).toBeNull();
    expect(await playTune("dreamy", MALE, () => Promise.resolve())).toBe(true);
    expect(scheduled).toBe(1);
    expect(useSing.getState().playing).toBe("dreamy");
    stopSinging();
    engineStub.schedule = schedule;
  });

  test("a tune sings the player's own words and leaves them as they are; the end is reported once", async () => {
    voice = new WasmVoice(FS);
    const sing = useSing.getState;
    sing().setLyrics("my own words to sing");
    sing().setCursor(2);
    let ended = 0;
    await playTune("joyful", MALE, () => Promise.resolve(), { onEnd: () => ended++ });
    expect(sing().playing).toBe("joyful");
    expect(sing().lyrics).toBe("my own words to sing");
    expect(sing().syllables.map((s) => s.text)).toEqual(["my", "own", "words", "to", "sing"]);
    expect(sing().cursor).toBe(2);
    // the syllable being sung, in the player's lyrics: the first, a little after the first beat
    planned({ type: "planned", id: 1, t0: voice.clock - 0.5, end: 0 });
    tickSinging();
    expect(sing().at).toBe(0);
    // sung to the end
    planned({ type: "planned", id: 1, t0: voice.clock - 1000, end: 0 });
    tickSinging();
    tickSinging();
    expect(sing().playing).toBeNull();
    expect(ended).toBe(1);
    // stopped: not reported as ended
    await playTune("joyful", MALE, () => Promise.resolve(), { onEnd: () => ended++ });
    stopSinging();
    expect(ended).toBe(1);
    // words typed during a tune stop it
    await playTune("joyful", MALE, () => Promise.resolve());
    sing().setLyrics("typed during the song");
    expect(sing().playing).toBeNull();
    expect(sing().lyrics).toBe("typed during the song");
  });

  test("a run's hooks: no start for a run stopped while starting; a stop from anywhere is reported", async () => {
    // Video's clip lives in these: it once began recording for a start that had been cancelled
    voice = new WasmVoice(FS);
    const log: string[] = [];
    const hooks = { onStart: () => log.push("start"), onEnd: () => log.push("end"), onStop: () => log.push("stop") };
    let go!: () => void;
    const waiting = playTune("joyful", MALE, () => new Promise<void>((r) => (go = r)), hooks);
    stopSinging(); // the mode or body changed while audio was starting
    go();
    expect(await waiting).toBe(false);
    expect(log).toEqual([]);
    await playTune("joyful", MALE, () => Promise.resolve(), hooks);
    expect(log).toEqual(["start"]);
    stopSinging();
    expect(log).toEqual(["start", "stop"]);
    // a start that throws (the browser can't record): nothing is sung
    let scheduled = 0;
    const schedule = engineStub.schedule as typeof fakeEngine.schedule;
    engineStub.schedule = (plan: { gestures: Gesture[] }) => (scheduled++, schedule(plan));
    const failed = await playTune("joyful", MALE, () => Promise.resolve(), { onStart: () => { throw new Error("no recorder"); } }).catch(() => "threw");
    expect(failed).toBe("threw");
    expect(scheduled).toBe(0);
    expect(useSing.getState().playing).toBeNull();
    engineStub.schedule = schedule;
  });

  test("every demo song can be chosen and sings its own words a syllable to a note; the player's words come back with a mood", async () => {
    // #87's tunes menu left out the contributed demo songs ("Ночной ветер", Daisy Bell)
    const { DEMO_SONGS, MandarinLexicon } = await import("../src/wasm/engine.ts");
    const { TUNES } = await import("../src/song/tunes.ts");
    // 送别 is in Han characters, read with the lexicon the page fetches (/data/mandarin.txt.gz).
    // Bun has no DecompressionStream, so serve the file already inflated as the page would receive
    // it from a server that sends Content-Encoding: gzip. Put fetch back for the files after this one.
    const realFetch = globalThis.fetch;
    try {
      const lexicon = gunzipSync(readFileSync(new URL("../public/data/mandarin.txt.gz", import.meta.url))).toString();
      globalThis.fetch = (async () => new Response(lexicon)) as unknown as typeof fetch;
      await new MandarinLexicon().load(new URL("../public/data/mandarin.txt.gz", import.meta.url).href);
    } finally {
      globalThis.fetch = realFetch;
    }
    const melodies = TUNES.map((t) => JSON.stringify(t.phrases.flat()));
    for (const d of DEMO_SONGS) expect(melodies).toContain(JSON.stringify(d.notes.map(([m, b]) => [m, b])));
    const songs = TUNES.filter((t) => t.lyrics !== undefined);
    expect(songs.map((t) => t.name)).toContain("Ночной ветер");
    voice = new WasmVoice(FS);
    const sing = useSing.getState;
    let sent: { gestures: Gesture[] } | null = null;
    const schedule = engineStub.schedule as typeof fakeEngine.schedule;
    engineStub.schedule = (plan: { gestures: Gesture[] }) => ((sent = plan), schedule(plan));
    sing().setLyrics("my own words");
    for (const song of songs) {
      sing().setTune(song.id);
      expect(sing().lyrics).toBe(song.lyrics!);
      expect(await playTune(song.id, MALE, () => Promise.resolve())).toBe(true);
      expect(sent).not.toBeNull();
      // a syllable to each note: the n-th note is sung while the n-th syllable is lit
      const beat = 60 / song.bpm;
      const n = Math.min(5, song.phrases[0].length - 1);
      const start = song.phrases[0].slice(0, n).reduce((t, [, b]) => t + b * beat, 0.35);
      planned({ type: "planned", id: 1, t0: voice.clock - start - 0.01, end: 0 });
      tickSinging();
      expect(sing().at).toBe(n % sing().syllables.length);
      stopSinging();
    }
    sing().setTune("joyful");
    expect(sing().lyrics).toBe("my own words");
    // edited words are fitted to the song like any tune's
    sing().setTune(songs[0].id);
    sing().setLyrics("new words");
    expect(await playTune(songs[0].id, MALE, () => Promise.resolve())).toBe(true);
    stopSinging();
    engineStub.schedule = schedule;
    sing().setTune("dreamy");
    sing().setLyrics("Hello there");
  });

  test("Turkish lyrics: TR reads them and a tune sings them; a demo song is read as English, and the player's language comes back with a mood", async () => {
    const { TUNES } = await import("../src/song/tunes.ts");
    const { DEFAULT_LYRICS } = await import("../src/ui/singing.ts");
    voice = new WasmVoice(FS);
    const sing = useSing.getState;
    sing().setTune("joyful");
    sing().setLyrics(DEFAULT_LYRICS);
    // the opening words give way to Turkish's, and Turkish letters are read
    sing().setLang("tr");
    expect(sing().lyrics).toBe("Merhaba, ben havadan yapılmış bir sesim.");
    expect(sing().syllables.map((s) => s.text).slice(0, 5)).toEqual(["Mer", "ha", "ba", "ben", "ha"]);
    sing().setLyrics("çok güzel");
    expect(sing().syllables.map((s) => s.text)).toEqual(["çok", "gü", "zel"]);
    expect(await playTune("joyful", MALE, () => Promise.resolve())).toBe(true);
    expect(sing().syllables.map((s) => s.text)).toEqual(["çok", "gü", "zel"]);
    stopSinging();
    // a demo song in English brings its words, read as English
    const song = TUNES.find((t) => t.lyrics !== undefined && /^[ -~\s]*$/.test(t.lyrics))!;
    sing().setTune(song.id);
    expect(sing().lang).toBe("en");
    expect(sing().lyrics).toBe(song.lyrics!);
    sing().setTune("joyful");
    expect(sing().lang).toBe("tr");
    expect(sing().lyrics).toBe("çok güzel");
    sing().setLang("en");
    sing().setTune("dreamy");
    sing().setLyrics("Hello there");
  });

  test("the Tune menu lists the moods, then every song under its language; a Latin-script song sets EN/TR/FI, another script leaves it", async () => {
    const { TUNES, TUNE_MENU, SONG_LANG, isLatin } = await import("../src/song/tunes.ts");
    const { DEMO_SONGS } = await import("../src/wasm/engine.ts");
    const sing = useSing.getState;
    const byName = (n: string) => TUNES.find((t) => t.name === n)!;
    // each demo song's language is declared (a song added to the engine's catalog needs a line in
    // SONG_LANG), and every one the menu lists as a song has one
    for (const t of TUNES.filter((t) => t.lyrics !== undefined)) expect(SONG_LANG[t.name], t.name).toBeDefined();
    expect(Object.keys(SONG_LANG).every((n) => DEMO_SONGS.some((d) => d.name === n))).toBe(true);
    expect([byName("送别"), byName("さくら さくら"), byName("Ночной ветер"), byName("Daisy Bell")].map((t) => t.lang)).toEqual(["zh", "ja", "ru", "en"]);
    // EN, TR and FI are what picking a song can set; the other scripts read themselves
    expect((["en", "tr", "fi", "zh", "ja", "ko", "ru"] as const).filter((l) => isLatin(l))).toEqual(["en", "tr", "fi"]);
    // every tune once: the moods first, then the songs, each language's together under its heading
    expect(TUNE_MENU.map((e) => e.tune.id).sort()).toEqual(TUNES.map((t) => t.id).sort());
    const groups = TUNE_MENU.map((e) => e.group).filter((g, i, a) => a.indexOf(g) === i);
    expect(groups[0]).toBe("Tunes, any words");
    for (const g of groups) {
      const at = TUNE_MENU.map((e, i) => (e.group === g ? i : -1)).filter((i) => i >= 0);
      expect(at[at.length - 1] - at[0] + 1, g).toBe(at.length);
    }
    expect(TUNE_MENU.filter((e) => e.group === "Tunes, any words").every((e) => e.tune.lang === undefined)).toBe(true);
    expect(TUNE_MENU.find((e) => e.tune.name === "送别")!.group).toBe("Songs in Mandarin");
    expect(TUNE_MENU.find((e) => e.tune.name === "Daisy Bell")!.group).toBe("Songs in English");
    // under TR, a song in Han script brings its words and leaves TR lit (Speak's language too)
    sing().setTune("joyful");
    sing().setLyrics("çok güzel");
    sing().setLang("tr");
    sing().setTune(byName("送别").id);
    expect(sing().lyrics).toBe(byName("送别").lyrics!);
    expect(sing().lang).toBe("tr");
    // a Latin-script song sets EN; a mood brings back the player's words and TR
    sing().setTune(byName("Daisy Bell").id);
    expect(sing().lang).toBe("en");
    sing().setTune("joyful");
    expect(sing().lyrics).toBe("çok güzel");
    expect(sing().lang).toBe("tr");
    sing().setLang("en");
    sing().setTune("dreamy");
    sing().setLyrics("Hello there");
  });

  test("empty lyrics sing the tune on la, highlighting nothing", async () => {
    voice = new WasmVoice(FS);
    const sing = useSing.getState;
    sing().setLyrics("");
    expect(await playTune("somber", MALE, () => Promise.resolve())).toBe(true);
    planned({ type: "planned", id: 1, t0: voice.clock - 0.5, end: 0 });
    tickSinging();
    expect(sing().at).toBe(-1);
    stopSinging();
    sing().setLyrics("Hello there");
  });

  test("Breath: off, the tune's plan is the one planned without it; on, each phrase end inside the tune gets a breath of the chosen length", async () => {
    const { planSong, lyricsToSyllables, INHALE_LABEL } = await import("../src/wasm/engine.ts");
    const { TUNES } = await import("../src/song/tunes.ts");
    const { fitSong } = await import("../src/song/fit.ts");
    voice = new WasmVoice(FS);
    const sing = useSing.getState;
    const lyrics = "The morning sun is on the hill,\nand all the birds are singing still,\nthe river runs away to sea.";
    sing().setLyrics(lyrics);
    // slow enough that each phrase's last note can give up the whole breath (it keeps half of itself)
    sing().setTempo(0.5);
    const plans: Plan[] = [];
    const schedule = engineStub.schedule as typeof fakeEngine.schedule;
    engineStub.schedule = (plan: Plan) => (plans.push(plan), schedule(plan));
    const sung = async () => {
      expect(await playTune("joyful", MALE, () => Promise.resolve())).toBe(true);
      stopSinging();
      return plans[plans.length - 1];
    };
    // the longest silence between two sounds, and the gestures of the breath drawn in
    const pause = (p: Plan) => Math.max(...p.segments.slice(1).map((s, i) => s.t0 - p.segments[i].t1));
    const inhales = (p: Plan) => p.gestures.filter((g) => g.label === INHALE_LABEL);

    // off (the default): what planSong gives for the same notes with no `breath` named
    expect(sing().breath).toBe(0);
    const tune = TUNES.find((t) => t.id === "joyful")!;
    const { notes } = fitSong(tune, lyricsToSyllables(lyrics), tune.octave.male * 12 + sing().key);
    expect(notes.filter((n) => n.syl.phraseEnd).length).toBe(3);
    const without = planSong(notes, { body: MALE, bpm: tune.bpm * sing().tempo, t0: 0.35, vibrato: sing().vibrato });
    const off = await sung();
    expect(JSON.stringify(off)).toBe(JSON.stringify(without));
    expect(inhales(off).length).toBe(0);
    expect(pause(off)).toBeLessThan(0.15);

    // on: the length reaches the plan (both phrase ends inside the tune), and nothing is drawn in after the last
    sing().setBreath(0.45);
    const on = await sung();
    expect(pause(on)).toBeCloseTo(0.45, 6);
    expect(on.segments.slice(1).filter((s, i) => Math.abs(s.t0 - on.segments[i].t1 - 0.45) < 1e-6).length).toBe(2);
    expect(inhales(on).length).toBe(4);
    expect(inhales(on).some((g) => (g.targets.breath ?? 0) < 0)).toBe(true);
    // kept on the device with the tune's other settings
    expect(JSON.parse(stored.get("chimera-sing")!).breath).toBe(0.45);

    // its level: only the pressure of the breath drawn in changes, by the factor chosen; at 1 nothing does
    const pressure = (p: Plan) => inhales(p).map((g) => g.targets.breath).filter((x) => x !== undefined);
    expect(pressure(on)).toEqual([-0.8, -0.8]);
    sing().setBreathLevel(2);
    const loud = await sung();
    expect(pressure(loud)).toEqual([-1.6, -1.6]);
    const rest = (p: Plan) => JSON.stringify({ ...p, gestures: p.gestures.filter((g) => !(g.label === INHALE_LABEL && g.targets.breath !== undefined)) });
    expect(rest(loud)).toBe(rest(on));
    expect(JSON.parse(stored.get("chimera-sing")!).breathLevel).toBe(2);

    // off again, the level still at 2: the first plan, to the byte
    sing().setBreath(0);
    expect(JSON.stringify(await sung())).toBe(JSON.stringify(off));
    expect(JSON.parse(stored.get("chimera-sing")!).breath).toBe(0);
    sing().setBreathLevel(1);
    sing().setTempo(1);
    engineStub.schedule = schedule;
    sing().setLyrics("Hello there");
  });

  test("Breath: at the shortest setting every gap of that length has a breath drawn into it, on every tune, slow or at tempo", async () => {
    // a gap of exactly 0.25 s sat on the engine's limit for drawing a breath in (the room it needs is 0.09 + 0.1 +
    // 0.06 s): as the phrase's times rounded, some such gaps got a breath and some stayed silent. The dial starts one
    // step above. (A short last note gives up only half of itself: its gap is shorter than the setting and may have
    // no breath, which is the engine's rule and not looked at here.)
    const { planSong, lyricsToSyllables, INHALE_LABEL } = await import("../src/wasm/engine.ts");
    const { TUNES } = await import("../src/song/tunes.ts");
    const { fitSong } = await import("../src/song/fit.ts");
    const { BREATH_MIN } = await import("../src/ui/singing.ts");
    const lyrics = "The morning sun is on the hill,\nand all the birds are singing still,\nthe river runs away to sea.";
    let full = 0;
    for (const tune of TUNES) {
      for (const tempo of [0.5, 1]) {
        const { notes } = fitSong(tune, lyricsToSyllables(lyrics), tune.octave.male * 12);
        const plan = planSong(notes, { body: MALE, bpm: tune.bpm * tempo, t0: 0.35, vibrato: 0, breath: BREATH_MIN });
        const drawn = plan.gestures.filter((g) => g.label === INHALE_LABEL && (g.targets.breath ?? 0) < 0);
        plan.segments.slice(1).forEach((next, i) => {
          const [a, b] = [plan.segments[i].t1, next.t0];
          if (Math.abs(b - a - BREATH_MIN) > 1e-6) return;
          full++;
          const breaths = drawn.filter((g) => g.t0 >= a - 1e-9 && g.t1 <= b + 1e-9).length;
          expect(`${tune.id} at ${tempo}, the gap at ${a.toFixed(3)} s: ${breaths} breath`).toBe(`${tune.id} at ${tempo}, the gap at ${a.toFixed(3)} s: 1 breath`);
        });
      }
    }
    // not an empty check: most phrase ends leave the whole gap
    expect(full).toBeGreaterThan(TUNES.length);
  });

  test("Breath: the dial's lowest position is Off, and a saved setting comes back only if it is one the dial can show", async () => {
    const { kept, breathAtDial, BREATH_MIN, BREATH_MAX } = await import("../src/ui/singing.ts");
    // the dial: one step under the shortest breath is none; then steps of 0.05 s up to the longest
    expect(breathAtDial(BREATH_MIN - 0.05)).toBe(0);
    expect(breathAtDial(BREATH_MIN - 0.03)).toBe(0);
    expect(breathAtDial(BREATH_MIN)).toBe(BREATH_MIN);
    expect(breathAtDial(0.43)).toBe(0.45);
    expect(breathAtDial(5)).toBe(BREATH_MAX);
    // what the device kept: odd, old or out-of-range values give the defaults (no breath, the engine's own level)
    const before = stored.get("chimera-sing");
    const back = (saved: unknown) => (stored.set("chimera-sing", JSON.stringify(saved)), kept());
    for (const breath of ["0.4", null, 0, -1, 0.25, 0.2, 0.9, Number.NaN]) expect(back({ breath }).breath).toBe(0);
    for (const breathLevel of ["2", null, 0, 0.2, 9]) expect(back({ breathLevel }).breathLevel).toBe(1);
    expect(back({ breath: 0.4, breathLevel: 1.4 })).toMatchObject({ breath: 0.4, breathLevel: 1.4 });
    // a value between two steps is the nearest step, so what is sung is what the dial shows
    expect(back({ breath: 0.37, breathLevel: 1.42 })).toMatchObject({ breath: 0.35, breathLevel: 1.4 });
    if (before === undefined) stored.delete("chimera-sing");
    else stored.set("chimera-sing", before);
  });

  test("a quick next note drops the last one's breath-out; leaving Sing cancels a pending ending", () => {
    voice = new WasmVoice(FS);
    useSing.getState().setVibrato(0);
    useSing.getState().setLyrics("cat dog");
    run(0.05);
    singNoteOn(50, 96, MALE);
    run(0.4);
    singNoteOff(50, MALE); // "cat": its /t/ and the breath-out are scheduled
    expect(gesturesOf().some((g) => g.label === "exhale")).toBe(true);
    run(0.02);
    singNoteOn(52, 96, MALE); // "dog" straight after
    expect(gesturesOf().some((g) => g.label === "exhale")).toBe(false);
    const d = run(0.4);
    expect(Math.min(...d.late(d.voicing))).toBeGreaterThan(0.5);
    singNoteOff(52, MALE); // "dog": its /g/ ending is scheduled...
    run(0.01);
    stopSinging(); // ...and the mode changes at once
    run(0.06);
    // the cancelled ending's breath is gone (the note's own breath is at the end of its 70 ms fade)
    expect(breathNow()).toBeLessThan(0.01);
  });

  test("overlapping endings all stay owned: a stop cancels every one", () => {
    voice = new WasmVoice(FS);
    useSing.getState().setLyrics("cats dogs");
    run(0.05);
    singNoteOn(50, 96, MALE);
    run(0.3);
    singNoteOff(50, MALE); // "cats": /ts/ and breath-out
    run(0.01);
    singNoteOn(52, 96, MALE);
    run(0.03);
    singNoteOff(52, MALE); // "dogs" released quickly, while the /ts/ is still going
    run(0.01);
    stopSinging();
    run(0.08);
    expect(breathNow()).toBeLessThan(0.01);
  });

  test("Live tune never plays a built-in melody, preserves lyrics, and onSingNoteOn only fires on live notes", async () => {
    const { TUNES } = await import("../src/song/tunes.ts");
    voice = new WasmVoice(FS);
    const sing = useSing.getState;
    let scheduled = 0;
    const schedule = engineStub.schedule as typeof fakeEngine.schedule;
    engineStub.schedule = (plan: { gestures: Gesture[] }) => (scheduled++, schedule(plan));

    sing().setTune("joyful");
    sing().setLang("tr");
    sing().setLyrics("kendi sözlerim");
    const song = TUNES.find((t) => t.lyrics !== undefined && /^[ -~\s]*$/.test(t.lyrics))!;
    sing().setTune(song.id);
    expect(sing().lyrics).toBe(song.lyrics!);

    // choosing Live gives back the player's own lyrics and language, and playTune refuses it
    sing().setTune(LIVE_TUNE);
    expect(sing().tune).toBe(LIVE_TUNE);
    expect(sing().lang).toBe("tr");
    expect(sing().lyrics).toBe("kendi sözlerim");
    expect(await playTune(LIVE_TUNE, MALE, () => Promise.resolve())).toBe(false);
    expect(scheduled).toBe(0);
    expect(sing().playing).toBeNull();

    // onSingNoteOn fires synchronously for live notes only, and stops when unsubscribed
    const seen: [number, number][] = [];
    const off = onSingNoteOn((m, v) => seen.push([m, v]));
    await playTune("joyful", MALE, () => Promise.resolve());
    expect(seen).toEqual([]);
    stopSinging();
    singNoteOn(57, 100, MALE);
    expect(seen).toEqual([[57, 100]]);
    singNoteOff(57, MALE);
    off();
    singNoteOn(59, 80, MALE);
    expect(seen).toEqual([[57, 100]]);
    singNoteOff(59, MALE);

    engineStub.schedule = schedule;
    sing().setLang("en");
    sing().setTune("dreamy");
    sing().setLyrics("Hello there");
  });
});

describe("Sing mode, a chord of voices", () => {
  /** n voices, each its own engine, rendered in step as the worklet renders them */
  const chordOf = (n: number) => {
    voice = new WasmVoice(FS);
    others = Array.from({ length: n - 1 }, () => new WasmVoice(FS));
    setVoiceCount(n);
    // fresh voice ages, whatever the tests before left (voice 0 takes the first key)
    alloc.clear();
    useSing.getState().setVibrato(0);
  };
  /** Render `sec` seconds of every voice; each one's f0 and voicing over the last 40 %. */
  const runAll = (sec: number) => {
    const all = [voice, ...others];
    const f0 = all.map(() => [] as number[]), voicing = all.map(() => [] as number[]);
    for (let i = 0; i < Math.round(sec * FS); i += 128) {
      all.forEach((w, v) => {
        w.render(128);
        const st = w.state();
        f0[v].push(st.f0);
        voicing[v].push(st.voicing);
      });
    }
    const late = (xs: number[]) => xs.slice(Math.floor(xs.length * 0.6));
    return { f0: f0.map((x) => median(late(x))), voiced: voicing.map((x) => Math.min(...late(x))) };
  };
  afterEach(() => {
    stopSinging();
    setVoiceCount(1);
    others = [];
  });

  test("keys pressed together sing one syllable, a voice each at its own pitch", () => {
    chordOf(3);
    useSing.getState().setLyrics("la lo");
    runAll(0.05);
    singNoteOn(48, 96, MALE);
    singNoteOn(52, 96, MALE);
    singNoteOn(55, 96, MALE);
    // one syllable for the three
    expect(useSing.getState().cursor).toBe(1);
    expect(roll.notes.filter((n) => n.t1 === null).map((n) => [n.midi, n.text])).toEqual([[48, "la"], [52, "la"], [55, "la"]]);
    const a = runAll(0.5);
    [48, 52, 55].forEach((m, v) => expect(Math.abs(cents(a.f0[v], m))).toBeLessThan(30));
    for (const x of a.voiced) expect(x).toBeGreaterThan(0.5);
  });

  test("the chord's window is 50 ms of voice time: a key just inside it sings the same syllable, one just outside the next", () => {
    chordOf(2);
    useSing.getState().setLyrics("la lo li");
    const sounding = () => roll.notes.filter((n) => n.t1 === null).map((n) => n.text);
    runAll(0.05);
    singNoteOn(48, 96, MALE);
    runAll(0.04);
    singNoteOn(52, 96, MALE);
    expect([useSing.getState().cursor, sounding()]).toEqual([1, ["la", "la"]]);
    singNoteOff(48, MALE);
    singNoteOff(52, MALE);
    runAll(0.3);
    singNoteOn(48, 96, MALE);
    runAll(0.06);
    singNoteOn(52, 96, MALE);
    expect([useSing.getState().cursor, sounding()]).toEqual([0, ["lo", "li"]]);
  });

  test("a key after the chord sings the next syllable on a free voice; a key lifted leaves the others singing", () => {
    chordOf(4);
    useSing.getState().setLyrics("la lo");
    runAll(0.05);
    singNoteOn(48, 96, MALE);
    singNoteOn(52, 96, MALE);
    singNoteOn(55, 96, MALE);
    runAll(0.3);
    // later than 50 ms: the melody moves on through the words, over the held chord
    singNoteOn(59, 96, MALE);
    expect(useSing.getState().cursor).toBe(0);
    expect(roll.notes.filter((n) => n.t1 === null).map((n) => n.text)).toEqual(["la", "la", "la", "lo"]);
    const a = runAll(0.4);
    expect(Math.abs(cents(a.f0[3], 59))).toBeLessThan(30);
    singNoteOff(52, MALE);
    const b = runAll(0.8);
    expect(b.voiced[1]).toBeLessThan(0.2);
    for (const v of [0, 2, 3]) expect(b.voiced[v]).toBeGreaterThan(0.5);
  });

  test("with every voice busy a key takes the voice whose note is oldest, legato, and gives it back", () => {
    chordOf(2);
    useSing.getState().setLyrics("la lo li");
    runAll(0.05);
    singNoteOn(48, 96, MALE);
    runAll(0.3);
    singNoteOn(52, 96, MALE);
    runAll(0.3);
    // voice 0's note is the older: it sings the third key, legato
    singNoteOn(55, 96, MALE);
    const a = runAll(0.4);
    expect(Math.abs(cents(a.f0[0], 55))).toBeLessThan(30);
    expect(Math.abs(cents(a.f0[1], 52))).toBeLessThan(30);
    expect(Math.min(...a.voiced)).toBeGreaterThan(0.5);
    // lifted: back to its older key, still down
    singNoteOff(55, MALE);
    const b = runAll(0.4);
    expect(Math.abs(cents(b.f0[0], 48))).toBeLessThan(30);
    expect(Math.min(...b.voiced)).toBeGreaterThan(0.5);
  });

  test("a melisma to come holds back the coda of its own voice only", () => {
    chordOf(2);
    useSing.getState().setLyrics("cat dog -");
    runAll(0.05);
    singNoteOn(48, 96, MALE); // "cat" on voice 0
    runAll(0.3);
    singNoteOn(52, 96, MALE); // "dog" on voice 1; the melisma to come continues it
    runAll(0.3);
    singNoteOff(48, MALE);
    // voice 0 ends its "cat" with its /t/ and breath-out; voice 1 keeps its vowel for the melisma
    expect(voice.score().some((g) => g.label === "exhale")).toBe(true);
    singNoteOff(52, MALE);
    expect(others[0].score().some((g) => g.label === "exhale")).toBe(false);
  });

  test("a melisma moves the vowel of the note before it, on that note's voice", () => {
    chordOf(3);
    useSing.getState().setLyrics("la -");
    runAll(0.05);
    singNoteOn(48, 96, MALE);
    runAll(0.3);
    // a free voice is there, but the melisma continues voice 0's vowel
    singNoteOn(55, 96, MALE);
    const a = runAll(0.4);
    expect(Math.abs(cents(a.f0[0], 55))).toBeLessThan(30);
    expect(a.voiced[1]).toBeLessThan(0.2);
    expect(a.voiced[2]).toBeLessThan(0.2);
  });

  test("a chord forgets its syllable when the cursor moves or the words change: the next key, though at once, sings from there", () => {
    chordOf(4);
    useSing.getState().setLyrics("la lo li");
    const sounding = () => roll.notes.filter((n) => n.t1 === null).map((n) => n.text);
    runAll(0.05);
    singNoteOn(48, 96, MALE);
    useSing.getState().setCursor(2);
    singNoteOn(52, 96, MALE);
    expect(sounding()).toEqual(["la", "li"]);
    useSing.getState().setLyrics("mi fa");
    singNoteOn(55, 96, MALE);
    // (and this one is its chord)
    singNoteOn(57, 96, MALE);
    expect(sounding()).toEqual(["la", "li", "mi", "mi"]);
  });

  test("a melisma whose voice was taken away goes on the first voice", () => {
    chordOf(3);
    useSing.getState().setLyrics("la lo li -");
    runAll(0.05);
    for (const m of [48, 52, 55]) {
      singNoteOn(m, 96, MALE);
      runAll(0.1);
    }
    // "li" was voice 2's. Voice 1 is free the longest: without the rule the melisma is its own
    for (const m of [52, 48, 55]) singNoteOff(m, MALE);
    setVoiceCount(2);
    singNoteOn(60, 96, MALE);
    expect(alloc.voiceOf(60)).toBe(0);
  });

  test("the head goes back to the first voice when the singing stops: a tune is that voice's", () => {
    chordOf(2);
    useSing.getState().setLyrics("la lo");
    runAll(0.05);
    singNoteOn(48, 96, MALE);
    runAll(0.1);
    singNoteOn(52, 96, MALE);
    expect(shows.at(-1)).toBe(1);
    stopSinging();
    expect(shows.at(-1)).toBe(0);
  });

  test("a melisma's key still down on another voice leaves that voice, as in the plugin", () => {
    // (the computer's key held and the same key clicked, or a second keyboard) It once stayed on
    // its own voice, which "glided" to the pitch it was on: the wrong vowel, and no melisma heard
    chordOf(2);
    useSing.getState().setLyrics("cat dog -");
    runAll(0.05);
    singNoteOn(48, 96, MALE); // "cat" on voice 0
    runAll(0.3);
    singNoteOn(52, 96, MALE); // "dog" on voice 1
    runAll(0.3);
    singNoteOn(48, 96, MALE); // the melisma: "dog" moves down to it
    const a = runAll(0.6);
    expect(Math.abs(cents(a.f0[1], 48))).toBeLessThan(30);
    expect(a.voiced[1]).toBeGreaterThan(0.5);
    expect(a.voiced[0]).toBeLessThan(0.2);
    expect(roll.notes.filter((n) => n.t1 === null).map((n) => n.midi)).toEqual([48]);
    // lifted: back to the key of "dog", still down
    singNoteOff(48, MALE);
    const b = runAll(0.4);
    expect(Math.abs(cents(b.f0[1], 52))).toBeLessThan(30);
  });
});

describe("Play mode, a chord of voices", () => {
  const hz = (m: number) => midiToHz(m);
  test("each key breathes its own voice at its pitch, from silence with no glide; the Pitch dial moves only the free voices", async () => {
    const { useStore } = await import("../src/ui/store.ts");
    useStore.setState({ mode: "play", started: true, body: MALE, hold: false, heldNotes: [] });
    useStore.getState().setVoices(3);
    voiceSources.length = gates.length = 0;
    const st = useStore.getState;
    st().noteOn(48);
    st().noteOn(52);
    expect(voiceSources).toEqual([
      [0, hz(48), true],
      [1, hz(52), true],
    ]);
    expect(st().voiceNotes).toEqual([48, 52]);
    // the last word for each voice's breath
    const gateOf = (v: number) => gates.filter(([w]) => w === v).at(-1)?.[1];
    expect([gateOf(0), gateOf(1), gateOf(2)]).toEqual([1, 1, 0]);
    // the dial: voice 2 (no key) takes it, the keys keep theirs
    voiceSources.length = 0;
    st().setSource({ f0: 300 });
    expect(voiceSources).toEqual([[2, 300, false]]);
    st().noteOff(48);
    expect(gateOf(0)).toBe(0);
    expect(gateOf(1)).toBe(1);
    expect(st().voiceNotes).toEqual([52]);
    st().noteOff(52);
    expect(gateOf(1)).toBe(0);
    st().setVoices(1);
  });

  test("with every voice busy a key takes the oldest note's voice, legato, and gives it back", async () => {
    const { useStore } = await import("../src/ui/store.ts");
    useStore.setState({ mode: "play", started: true, body: MALE, hold: false, heldNotes: [] });
    useStore.getState().setVoices(2);
    const st = useStore.getState;
    st().noteOn(48);
    st().noteOn(52);
    voiceSources.length = 0;
    st().noteOn(55);
    // voice 0 is busy: no snap, it glides as one voice does to a second key
    expect(voiceSources).toEqual([[0, hz(55), false]]);
    st().noteOff(55);
    expect(voiceSources.at(-1)).toEqual([0, hz(48), false]);
    st().noteOff(48);
    st().noteOff(52);
    st().setVoices(1);
  });

  test("a chord pressed before the audio exists: each voice gets its own pitch once it does", async () => {
    // the first thing a visitor does. The keys' pitches went to an engine that wasn't there, and
    // the start sent every voice the one shared pitch (the newest key's): two voices in unison
    const { useStore } = await import("../src/ui/store.ts");
    useStore.setState({ mode: "play", started: false, body: MALE, hold: false, heldNotes: [] });
    useStore.getState().setVoices(3);
    const st = useStore.getState;
    void st().start();
    st().noteOn(48);
    st().noteOn(52);
    // (the stub records what the real engine drops until it has started)
    voiceSources.length = gates.length = shows.length = 0;
    startAudio();
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(st().started).toBe(true);
    // (which voice has which key is the allocator's business: two voices, a pitch each, from silence)
    const sent = [...voiceSources].sort((a, b) => a[1] - b[1]);
    expect(sent.map(([, f0, snap]) => [f0, snap])).toEqual([
      [hz(48), true],
      [hz(52), true],
    ]);
    const [low, high] = sent.map(([v]) => v);
    expect(low).not.toBe(high);
    // and the head's voice, which it was told of before it existed
    expect(shows.at(-1)).toBe(high);
    const gateOf = (v: number) => gates.filter(([w]) => w === v).at(-1)?.[1];
    expect([0, 1, 2].map(gateOf)).toEqual([0, 1, 2].map((v) => (v === low || v === high ? 1 : 0)));
    st().noteOff(48);
    st().noteOff(52);
    st().setVoices(1);
  });

  test("the head shows the newest note's voice, and the first voice when Hold breathes alone; the dial shows the newest note still down", async () => {
    const { useStore } = await import("../src/ui/store.ts");
    useStore.setState({ mode: "play", started: true, body: MALE, hold: false, heldNotes: [] });
    const st = useStore.getState;
    st().setVoices(2);
    alloc.clear();
    st().noteOn(48);
    st().noteOn(52);
    expect(shows.at(-1)).toBe(1);
    // the Keys header and the dial once kept the lifted key's pitch over the one still down
    st().noteOff(52);
    expect(st().source.f0).toBeCloseTo(hz(48), 6);
    st().noteOn(52);
    st().noteOff(48);
    st().noteOff(52);
    // voice 1's release is on the screen; Hold's breath is voice 0's (the lungs once read zero)
    expect(shows.at(-1)).toBe(1);
    st().setHold(true);
    expect(shows.at(-1)).toBe(0);
    // and a voice that Hold keeps breathing glides to a key: it doesn't start from silence
    voiceSources.length = 0;
    st().noteOn(50);
    expect(voiceSources).toEqual([[0, hz(50), false]]);
    st().noteOff(50);
    st().setHold(false);
    st().setVoices(1);
  });

  test("a new count of voices ends the notes held; the other tabs have one voice, and the count comes back", async () => {
    const { useStore } = await import("../src/ui/store.ts");
    useStore.setState({ mode: "play", started: true, body: MALE, hold: false, heldNotes: [] });
    const st = useStore.getState;
    const gateOf = (v: number) => gates.filter(([w]) => w === v).at(-1)?.[1];
    st().setVoices(2);
    st().noteOn(48);
    st().noteOn(52);
    st().setVoices(3);
    expect([st().heldNotes, st().voiceNotes, gateOf(0), gateOf(1)]).toEqual([[], [], 0, 0]);
    st().setMode("speak");
    expect(counts.at(-1)).toBe(1);
    st().setMode("play");
    expect(counts.at(-1)).toBe(3);
    st().setVoices(1);
  });

  test("the Pitch dial, moved under a held key, is that voice's pitch once the key lifts", async () => {
    // as in the plugin. It was dropped: with Hold on, the voice went on at the key's pitch while
    // the dial read another
    const { useStore } = await import("../src/ui/store.ts");
    useStore.setState({ mode: "play", started: true, body: MALE, hold: false, heldNotes: [] });
    useStore.getState().setVoices(2);
    const st = useStore.getState;
    voiceSources.length = 0;
    st().noteOn(48);
    const keyed = voiceSources[0][0];
    voiceSources.length = 0;
    st().setSource({ f0: 300 });
    expect(voiceSources).toEqual([[1 - keyed, 300, false]]);
    st().noteOff(48);
    expect(voiceSources.at(-1)).toEqual([keyed, 300, false]);
    // a key pressed since takes the voice for itself: nothing waits for its lift
    st().noteOn(50);
    st().setSource({ f0: 310 });
    st().noteOn(50);
    voiceSources.length = 0;
    st().noteOff(50);
    expect(voiceSources).toEqual([]);
    st().setVoices(1);
  });

  test("a new body, and an engine rebuilt, end a chord: no key stays lit over a voice that left its pitch", async () => {
    const { useStore } = await import("../src/ui/store.ts");
    const gateOf = (v: number) => gates.filter(([w]) => w === v).at(-1)?.[1];
    const st = useStore.getState;
    for (const end of [() => st().setBody({ female: 1, child: 0 }), () => rebuilt()]) {
      useStore.setState({ mode: "play", started: true, body: MALE, hold: false, heldNotes: [] });
      st().setVoices(2);
      st().noteOn(48);
      st().noteOn(52);
      expect([...st().voiceNotes].sort()).toEqual([48, 52]);
      voiceSources.length = gates.length = 0;
      end();
      expect([st().heldNotes, st().voiceNotes]).toEqual([[], []]);
      expect([gateOf(0), gateOf(1)]).toEqual([0, 0]);
      // and no voice is sent a key's pitch again
      expect(voiceSources).toEqual([]);
      st().setVoices(1);
    }
    st().setBody(MALE);
  });

  test("one voice plays as before: a second key moves the one voice's pitch", async () => {
    const { useStore } = await import("../src/ui/store.ts");
    useStore.setState({ mode: "play", started: true, body: MALE, hold: false, heldNotes: [] });
    useStore.getState().setVoices(1);
    voiceSources.length = 0;
    const st = useStore.getState;
    st().noteOn(48);
    st().noteOn(52);
    expect(voiceSources).toEqual([]);
    expect(st().source.f0).toBeCloseTo(hz(52), 6);
    st().noteOff(52);
    expect(st().source.f0).toBeCloseTo(hz(48), 6);
    st().noteOff(48);
  });
});

describe("keys pressed before the audio has started", () => {
  test("only the press still down sings, once, and not after the body changed", async () => {
    const { useStore } = await import("../src/ui/store.ts");
    voice = new WasmVoice(FS);
    useStore.setState({ started: false, mode: "play" });
    useStore.getState().setMode("sing");
    useSing.getState().setLyrics("one two three");
    let scheduled = 0;
    const sg = engineStub.scheduleGestures as typeof fakeEngine.scheduleGestures;
    engineStub.scheduleGestures = (gs: Gesture[], lead?: number) => (scheduled++, sg(gs, lead));
    const st = useStore.getState();
    // press, release and press again while audio starts: one note, one syllable
    st.noteOn(50);
    st.noteOff(50);
    st.noteOn(50);
    startAudio();
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(useStore.getState().started).toBe(true);
    expect(scheduled).toBe(1);
    expect(useSing.getState().cursor).toBe(1);
    useStore.getState().noteOff(50);

    // a press waiting for audio is dropped by a body change
    useStore.setState({ started: false });
    scheduled = 0;
    const before = useSing.getState().cursor;
    useStore.getState().noteOn(52);
    useStore.getState().setBody({ female: 1, child: 0 });
    startAudio();
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(scheduled).toBe(0);
    expect(useSing.getState().cursor).toBe(before);

    // nor does one outlive a new count of voices, which ends the notes held (it once sang, and
    // moved the words on, with no key lit)
    useStore.setState({ started: false, heldNotes: [] });
    useStore.getState().noteOn(52);
    useStore.getState().noteOn(55);
    useStore.getState().setVoices(2);
    startAudio();
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(useStore.getState().started).toBe(true);
    expect(scheduled).toBe(0);
    expect(useSing.getState().cursor).toBe(before);
    useStore.getState().setVoices(1);
    engineStub.scheduleGestures = sg;
  });
});

describe("settings that belong to one tab stay in it", () => {
  const sent: { source: Record<string, unknown>[]; artic: Record<string, unknown>[] } = { source: [], artic: [] };
  const recording = async () => {
    const { useStore } = await import("../src/ui/store.ts");
    const { beatReady } = await import("../src/wasm/engine.ts");
    engineStub.setSource = (v: Record<string, unknown>) => void sent.source.push(v);
    engineStub.setArtic = (v: Record<string, unknown>) => void sent.artic.push(v);
    useStore.setState({ mode: "play", started: true, body: MALE });
    useStore.getState().setSource({ voiced: true });
    sent.source.length = sent.artic.length = 0;
    return { st: useStore.getState, beatReady };
  };
  const done = () => {
    delete engineStub.setSource;
    delete engineStub.setArtic;
  };

  test("Play's Whisper doesn't make Speak or Sing voiceless, and Play whispers again on return", async () => {
    const { st } = await recording();
    st().setSource({ voiced: false });
    st().setMode("speak");
    expect(st().source.voiced).toBe(true);
    expect(sent.source.at(-1)).toEqual({ voiced: true });
    st().setMode("sing");
    expect(st().source.voiced).toBe(true);
    st().setMode("play");
    expect(st().source.voiced).toBe(false);
    expect(sent.source.at(-1)).toEqual({ voiced: false });
    done();
  });

  test("Whisper is kept through Bestiary and Beatbox too, and left alone when off", async () => {
    const { st } = await recording();
    st().setSource({ voiced: false });
    st().setMode("bestiary");
    st().setMode("beatbox");
    expect(st().source.voiced).toBe(true);
    st().setMode("play");
    expect(st().source.voiced).toBe(false);
    st().setSource({ voiced: true });
    sent.source.length = 0;
    st().setMode("speak");
    st().setMode("play");
    expect(st().source.voiced).toBe(true);
    expect(sent.source.filter((v) => "voiced" in v)).toEqual([]);
    done();
  });

  test("leaving Beatbox puts back the pose from before it", async () => {
    const { st, beatReady } = await recording();
    st().setArtic({ jaw: 0.9, lipAp: 1.2, lipProt: 0.3 }, false);
    const before = { ...st().artic };
    st().setMode("beatbox");
    const ready = beatReady(MALE);
    expect(st().artic.jaw).toBeCloseTo(ready.jaw!, 6);
    expect(st().artic.lipAp).toBeCloseTo(ready.lipAp!, 6);
    st().setMode("play");
    expect(st().artic).toEqual(before);
    expect(st().tipFree).toBe(false);
    expect(sent.artic.at(-1)).toEqual(before);
    done();
  });

  test("a pose dragged inside Beatbox doesn't follow the player out either", async () => {
    const { st } = await recording();
    st().setArtic({ jaw: 0.7, lipAp: 0.8 }, true);
    const before = { ...st().artic };
    st().setMode("beatbox");
    st().setArtic({ jaw: 0.2, tbY: 2 });
    st().setMode("speak");
    expect(st().artic).toEqual(before);
    done();
  });
});

describe("a main button pressed before the audio is up", () => {
  const store = async () => (await import("../src/ui/store.ts")).useStore;
  const failing = () => Promise.reject(new Error("no audio device"));

  test("Breathe breathes once the audio starts, but not in a tab switched to meanwhile", async () => {
    const useStore = await store();
    const st = useStore.getState;
    useStore.setState({ started: false, mode: "play", hold: false });
    let pending = st().toggleBreath();
    startAudio();
    await pending;
    expect(st().hold).toBe(true);
    st().setHold(false);
    // a tab switched to meanwhile (Sing breathes by itself: a held breath would drone), and away
    // and back again: the press belonged to the Play the player left
    for (const away of [["sing"], ["sing", "play"]] as const) {
      useStore.setState({ started: false, mode: "play", hold: false });
      pending = st().toggleBreath();
      for (const m of away) st().setMode(m);
      startAudio();
      await pending;
      expect(st().hold).toBe(false);
    }
  });

  test("a second press of Breathe while the audio starts turns it off again", async () => {
    const useStore = await store();
    const st = useStore.getState;
    useStore.setState({ started: false, mode: "bestiary", hold: false });
    const first = st().toggleBreath();
    const second = st().toggleBreath();
    startAudio();
    await Promise.all([first, second]);
    expect(st().hold).toBe(false);
    useStore.setState({ mode: "play" });
  });

  test("a failed start leaves Breathe off and the beat stopped, so the buttons offer a retry", async () => {
    const useStore = await store();
    const start = engineStub.start;
    engineStub.start = failing;
    useStore.setState({ started: false, mode: "play", hold: false });
    await useStore.getState().toggleBreath();
    expect(useStore.getState().hold).toBe(false);
    expect(useStore.getState().startError).toBe("no audio device");
    useStore.getState().setMode("beatbox");
    useStore.getState().setBeatPlaying(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(useStore.getState().beat.playing).toBe(false);
    engineStub.start = start;
    useStore.setState({ startError: null });
  });
});

describe("voice presets (#184)", () => {
  test("a preset sets its body, tone and vibrato; Default voice puts the tone back and keeps the body; a hand edit is Custom", async () => {
    const { useStore } = await import("../src/ui/store.ts");
    const { chooseVoice, voiceChoiceOf, VOICE_PRESETS, DEFAULT_TONE } = await import("../src/ui/voices.ts");
    const { DEFAULT_VIBRATO } = await import("../src/ui/singing.ts");
    const st = () => useStore.getState();
    const now = () => voiceChoiceOf(st().body, st().source, useSing.getState().vibrato);
    st().setBody(MALE);
    chooseVoice("default");
    expect(now()).toBe("default");

    const child = VOICE_PRESETS.find((p) => p.id === "child1")!;
    chooseVoice("child1");
    expect(st().body).toEqual(child.body);
    for (const [k, v] of Object.entries(child.tone)) expect(st().source[k as keyof typeof child.tone]).toBe(v);
    expect(useSing.getState().vibrato).toBe(child.vibrato);
    expect(now()).toBe("child1");
    // pitch and breath pressure are not the preset's: they stay as the body set them
    expect(st().source.pressure).toBeGreaterThan(0);

    // edited by hand, it is no preset any more
    st().setSource({ breathiness: 0.5 });
    expect(now()).toBeNull();

    // Default voice: the app's tone and vibrato, on the body chosen
    chooseVoice("default");
    expect(st().body).toEqual(child.body);
    expect(st().source.breathiness).toBe(DEFAULT_TONE.breathiness);
    expect(useSing.getState().vibrato).toBe(DEFAULT_VIBRATO);
    expect(now()).toBe("default");

    st().setBody(MALE);
  });
});
