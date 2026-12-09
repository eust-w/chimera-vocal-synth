/**
 * Sing mode on the main thread. The lyrics become syllables with a cursor; each key sings the
 * next syllable at its pitch. A key pressed while the previous one is still down sings legato
 * (the previous syllable's coda runs straight into the next onset); a "-" in the lyrics holds
 * the vowel onto a new pitch (melisma). Releasing the sounding key while another is still down
 * glides back to that key on the same vowel. Key velocity sets the breath.
 * Sing sings the same words to a tune (src/song): fitted to its phrases, planned whole (planSong)
 * and sent as one score. The words, their language, the tune, tempo, key and breath (length and level) are kept on the device.
 */
import { create } from "zustand";
import { engine } from "../audio/AudioEngine.ts";
import { inPlugin, setParam } from "../audio/pluginBridge.ts";
import { g2p, zh } from "./speech.ts";
import { hasHan, lyricsToSyllables, type DialectPreset, type Lang, type Syllable } from "../wasm/engine.ts";
import { planSong, planNoteOn, planNoteOff, planMelisma } from "../wasm/engine.ts";
import { EXHALE_LABEL } from "../wasm/engine.ts";
import type { Gesture } from "../wasm/types.ts";
import { nearestBody, type BodyMix } from "./body.ts";
import { isLatin, TUNES } from "../song/tunes.ts";
import { fitSong, la } from "../song/fit.ts";
import { liveVoices, type LiveVoice } from "./liveVoices.ts";
import { VoiceAlloc, MAX_VOICES } from "./voiceAlloc.ts";

/** A note on the piano roll, on the voice clock (s); t1 is null while it is held. */
export interface RollNote {
  midi: number;
  t0: number;
  t1: number | null;
  text: string;
  demo: boolean;
}

/** What the piano roll draws, read every frame (mutated in place: no re-render per note). */
export const roll: { notes: RollNote[] } = { notes: [] };

export const DEFAULT_LYRICS = "Hello there, I am a voice made of air.";
/** the opening words in each language (choosing the other language swaps one for the other) */
const DEFAULT_LYRICS_OF: Record<Lang, string> = { en: DEFAULT_LYRICS, tr: "Merhaba, ben havadan yapılmış bir sesim.", es: "Hola, soy una voz hecha de aire.", fi: "Hei, olen ilmasta tehty ääni.", pt: "Olá, sou uma voz feita de ar.", pl: "Dzień dobry, jestem głosem zrobionym z powietrza.", zh: "你好，我是空气做的声音。" };

/**
 * The breath Sing can take at a phrase end inside the tune (s, from the end of one phrase's sound
 * to the next one's first). The engine draws a breath in only where 0.25 s is left for it (0.09 s
 * for the voice to stop, 0.1 s before the next sound, at least 0.06 s between), and a gap of exactly
 * 0.25 s falls on either side of that as the phrase's times round: some phrase ends got a breath
 * and some a silent gap. So the shortest is one step up, 0.3 s, which always gets one. A singer's
 * breath inside a line is rarely longer than 0.6 s. The last note gives up at most half of itself,
 * so on short notes the breath is shorter than the dial says.
 */
export const BREATH_MIN = 0.3;
export const BREATH_MAX = 0.6;
/** a Breath dial position as a breath: steps of 0.05 s, and none (0) below the shortest */
export const breathAtDial = (v: number): number => {
  const s = Math.round(v * 20) / 20;
  return s < BREATH_MIN ? 0 : Math.min(BREATH_MAX, s);
};
/**
 * How hard that breath is drawn in, as a multiple of the engine's own level. Measured (male, the
 * breath's loudest 20 ms against the sung vowel): −36 dB at 0.5, −30 dB at 1, −24.5 dB at 2.
 */
export const BREATH_LEVEL_MIN = 0.5;
export const BREATH_LEVEL_MAX = 2;

/** sung when the lyrics are empty */
const AH: Syllable = { text: "ah", onset: [], nucleus: { ipa: "ɑ", stress: 1 }, coda: [], wordEnd: true, phraseEnd: false };

interface SingState {
  lyrics: string;
  /** the language Latin-script words are read in: the lyrics here, and Speak's text (one setting
   *  for both, kept with the words; other scripts are read by their own) */
  lang: Lang;
  dialect: DialectPreset;
  syllables: Syllable[];
  /** the syllable the next key sings */
  cursor: number;
  /** vibrato depth on held vowels (cents) */
  vibrato: number;
  /** the tune Sing sings the words to (a TUNES id) */
  tune: string;
  /** the tune's tempo, as a multiple of its own */
  tempo: number;
  /** semitones up or down from the tune's own key (after the body's octave) */
  key: number;
  /** the breath taken at a phrase end inside the tune (s, BREATH_MIN to BREATH_MAX); 0: none, the short lift */
  breath: number;
  /** how hard the breath is drawn in (BREATH_LEVEL_MIN to BREATH_LEVEL_MAX; 1: the engine's own level) */
  breathLevel: number;
  /** the tune being sung, if any */
  playing: string | null;
  /** index in `syllables` of the one the tune is singing (−1: none, or the tune sings "la") */
  at: number;
  setLyrics: (text: string) => void;
  setLang: (lang: Lang) => void;
  setDialect: (dialect: DialectPreset) => void;
  setCursor: (i: number) => void;
  setVibrato: (cents: number) => void;
  setTune: (id: string) => void;
  setTempo: (x: number) => void;
  setKey: (semitones: number) => void;
  setBreath: (seconds: number) => void;
  setBreathLevel: (x: number) => void;
}

/** Synthetic Tune id for live performance in Sing mode (not in TUNES). */
export const LIVE_TUNE = "live";

const KEPT = "chimera-sing";

/**
 * the last session's words and their language, tune, tempo, key and breath, length and level
 * (anything missing or odd: the defaults). Not in the plugin: the project keeps its words, and every
 * instance shares this storage.
 */
export function kept(): { lyrics: string; lang: Lang; dialect: DialectPreset; tune: string; tempo: number; key: number; breath: number; breathLevel: number } {
  const d = { lyrics: DEFAULT_LYRICS, lang: "en" as Lang, dialect: "neutro" as DialectPreset, tune: TUNES[0].id, tempo: 1, key: 0, breath: 0, breathLevel: 1 };
  if (inPlugin) return d;
  try {
    const k = JSON.parse(localStorage.getItem(KEPT) ?? "null") as Record<string, unknown> | null;
    if (!k) return d;
    return {
      lyrics: typeof k.lyrics === "string" ? k.lyrics : d.lyrics,
      lang: k.lang === "tr" || k.lang === "es" || k.lang === "fi" || k.lang === "pt" || k.lang === "pl" || k.lang === "zh" ? k.lang : d.lang,
      dialect: k.dialect === "rioplatense" || k.dialect === "castellano" ? k.dialect : d.dialect,
      tune: TUNES.some((t) => t.id === k.tune) ? (k.tune as string) : d.tune,
      tempo: typeof k.tempo === "number" && k.tempo >= 0.5 && k.tempo <= 1.5 ? k.tempo : d.tempo,
      key: typeof k.key === "number" && Math.abs(k.key) <= 12 ? Math.round(k.key) : d.key,
      // on the dials' own steps, so what is sung is what the dial shows
      breath: typeof k.breath === "number" && k.breath >= BREATH_MIN && k.breath <= BREATH_MAX ? breathAtDial(k.breath) : d.breath,
      breathLevel: typeof k.breathLevel === "number" && k.breathLevel >= BREATH_LEVEL_MIN && k.breathLevel <= BREATH_LEVEL_MAX ? Math.round(k.breathLevel * 20) / 20 : d.breathLevel,
    };
  } catch {
    return d; // no storage here (a private window): start fresh
  }
}

const atLoad = kept();
/** Sing's vibrato depth on held vowels until the player (or a voice preset) changes it (cents) */
export const DEFAULT_VIBRATO = 35;

/** the player's words and their language while a demo song's are in the lyrics */
let ownWords: { lyrics: string; lang: Lang } | null = null;
/** last non-Live tune chosen, persisted if the user leaves on Live */
let lastTune = atLoad.tune;

export const useSing = create<SingState>((set, get) => ({
  lyrics: atLoad.lyrics,
  lang: atLoad.lang,
  dialect: atLoad.dialect,
  syllables: lyricsToSyllables(atLoad.lyrics, atLoad.lang, atLoad.dialect),
  cursor: 0,
  vibrato: DEFAULT_VIBRATO,
  tune: atLoad.tune,
  tempo: atLoad.tempo,
  key: atLoad.key,
  breath: atLoad.breath,
  breathLevel: atLoad.breathLevel,
  playing: null,
  at: -1,
  setLyrics: (text) => {
    if (inPlugin) {
      // Rust reads the lyrics: the syllables and the cursor come back with the next polls
      set({ lyrics: text });
      engine.pluginLyrics(text);
      return;
    }
    stopDemo();
    forgetChord();
    set({ lyrics: text, syllables: lyricsToSyllables(text, get().lang, get().dialect), cursor: 0 });
    if (hasHan(text) && !zh.loaded) ensureDictionary();
  },
  setLang: (lang) => {
    const s = get();
    if (lang === s.lang) return;
    stopDemo();
    forgetChord();
    // the other language's opening words give way to this one's
    const lyrics = s.lyrics === DEFAULT_LYRICS_OF[s.lang] ? DEFAULT_LYRICS_OF[lang] : s.lyrics;
    set({ lang, lyrics, syllables: lyricsToSyllables(lyrics, lang, get().dialect), cursor: 0 });
    // ZH swaps in Han lyrics: read without the lexicon they're no syllables until it loads
    if (hasHan(lyrics) && !zh.loaded) ensureDictionary();
  },
  setDialect: (dialect) => {
    const s = get();
    set({ dialect, syllables: lyricsToSyllables(s.lyrics, s.lang, dialect), cursor: 0 });
  },
  setCursor: (i) => {
    const index = Math.max(0, Math.min(i, Math.max(0, get().syllables.length - 1)));
    if (inPlugin) engine.pluginCursor(index);
    else {
      forgetChord();
      set({ cursor: index });
    }
  },
  setVibrato: (cents) => {
    set({ vibrato: cents });
    if (inPlugin) setParam("vibrato", cents);
    else engine.setSungVibrato(cents);
  },
  setTune: (id) => {
    const song = TUNES.find((t) => t.id === id);
    const words = song?.lyrics;
    const { lyrics, lang } = get();
    const asWritten = TUNES.some((t) => t.lyrics === lyrics);
    if (words !== undefined) {
      // a demo song brings its words; one in a Latin-script language sets EN/TR/FI to it (another
      // script is read by its own front end, so the language stays as chosen). The player's own
      // words and language come back with a mood
      const read: Lang = isLatin(song!.lang) ? song!.lang : lang;
      if (!asWritten) ownWords = { lyrics, lang };
      if (lyrics !== words || lang !== read) {
        set({ lang: read });
        get().setLyrics(words);
      }
    } else if (asWritten && ownWords !== null) {
      set({ lang: ownWords.lang });
      get().setLyrics(ownWords.lyrics);
      ownWords = null;
    }
    if (id !== LIVE_TUNE) lastTune = id;
    set({ tune: id });
  },
  setTempo: (x) => set({ tempo: x }),
  setKey: (semitones) => set({ key: semitones }),
  setBreath: (seconds) => set({ breath: seconds }),
  setBreathLevel: (x) => set({ breathLevel: x }),
}));

useSing.subscribe((s, p) => {
  if (inPlugin) return;
  if (s.lyrics === p.lyrics && s.lang === p.lang && s.dialect === p.dialect && s.tune === p.tune && s.tempo === p.tempo && s.key === p.key && s.breath === p.breath && s.breathLevel === p.breathLevel) return;
  try {
    localStorage.setItem(KEPT, JSON.stringify({ lyrics: s.lyrics, lang: s.lang, dialect: s.dialect, tune: s.tune === LIVE_TUNE ? lastTune : s.tune, tempo: s.tempo, key: s.key, breath: s.breath, breathLevel: s.breathLevel }));
  } catch {
    // not kept: the session still works
  }
});

/**
 * Load what the lyrics' front ends need (the pronouncing dictionary; the Mandarin lexicon when there
 * are Han characters), then re-read the lyrics with it (the cursor stays).
 */
export function ensureDictionary(): void {
  // in the plugin Rust reads the lyrics, with its own copy of the dictionary
  if (inPlugin) return;
  const needs: Promise<void>[] = [];
  if (!g2p.loaded) needs.push(g2p.load());
  if (!zh.loaded && hasHan(useSing.getState().lyrics)) needs.push(zh.load());
  if (!needs.length) return;
  // a failed load leaves the rest working (letter-to-sound rules for English)
  void Promise.allSettled(needs).then(() => {
    const s = useSing.getState();
    const syllables = lyricsToSyllables(s.lyrics, s.lang, s.dialect);
    useSing.setState({ syllables, cursor: Math.min(s.cursor, Math.max(0, syllables.length - 1)) });
  });
}

// ---- live notes

interface Sounding {
  midi: number;
  /** the syllable whose vowel is sounding (a melisma keeps its parent's, for the coda) */
  syl: Syllable;
  tag: number;
  note: RollNote;
}

/** the note the head shows (the shown voice's): the words at the mouth follow it */
let sounding: Sounding | null = null;

/** One of the web app's voices, as Sing plays it. */
interface SungVoice {
  sounding: Sounding | null;
  /** endings (glide, coda) that may still be playing: tag, and tag + 1 for the breath-out */
  tails: number[];
  /** endings whose breath-out has not been dropped by a following note */
  exhalesLive: boolean;
}

const singers: SungVoice[] = Array.from({ length: MAX_VOICES }, () => ({ sounding: null, tails: [], exhalesLive: false }));
/** which voice takes a key: Sing's and Play's (the store's) */
export const alloc = new VoiceAlloc();
/** the voice that sang the last syllable: a melisma continues there */
let lyricVoice = 0;
/** a chord sings one syllable: a note on a voice of its own this soon (s, voice time) after another sings that one's */
const CHORD_WINDOW = 0.05;
let chord: { syl: Syllable; text: string; at: number } | null = null;
/** the voice the head shows: the one with the newest note still down, and after that its release */
let shown = 0;

/** The lyrics or the cursor moved: the next note sings from the cursor, not with the last one. */
export function forgetChord(): void {
  chord = null;
}

/** How a syllable is written at the mouth: a hyphen when its word goes on. */
const written = (s: Syllable) => s.text + (s.wordEnd ? "" : "-");

/**
 * The syllable being sung now, for the words at the mouth: the demo's note under the clock, or
 * the held key's. A melisma keeps its syllable's key, so the word stays while the pitch moves.
 */
export function sungNow(): { key: unknown; text: string } | null {
  const d = demoRun;
  if (d) {
    if (d.offset === null) return null;
    const t = now() - d.offset;
    // notes follow one another without a gap, so a melisma's syllable stays put
    const k = d.times.findIndex(([a, b]) => t >= a && t < b);
    return k < 0 ? null : { key: `${d.id}:${d.parent[k]}`, text: d.shown[k] };
  }
  return sounding ? { key: sounding, text: written(sounding.syl) } : null;
}

/** The syllable whose vowel is sounding from the keys now (null when no key sings). */
export function soundingSyllable(): string | null {
  return sounding?.syl.text ?? null;
}
/** gesture tags: a note uses tag (articulation, breath) and tag + 1 (pitch, vibrato) */
let nextTag = 2;

/** breath level for a key velocity (1 at the on-screen keys' default of 96) */
const breathFor = (velocity: number) => 0.62 + 0.4 * Math.min(1, Math.max(0, velocity / 96)) + 0.12 * Math.max(0, (velocity - 96) / 31);

const now = () => engine.voiceClock() ?? 0;

function addNote(midi: number, t0: number, text: string, demo = false, t1: number | null = null): RollNote {
  const n: RollNote = { midi, t0, t1, text, demo };
  roll.notes.push(n);
  // keep a minute of history
  const cut = t0 - 60;
  if (roll.notes.length > 400 || (roll.notes[0] && (roll.notes[0].t1 ?? t0) < cut)) {
    const recent = roll.notes.filter((x) => (x.t1 ?? t0) >= cut);
    // a note still held stays, however many came after it (in the plugin, a drone under a melody)
    roll.notes = recent.filter((x, i) => x.t1 === null || i >= recent.length - 400);
  }
  return n;
}

/** The syllable a melisma at index i continues. */
function parentOf(syls: Syllable[], i: number): Syllable {
  for (let k = i; k >= 0; k--) if (!syls[k].melisma) return syls[k];
  return AH;
}

function startNote(v: number, syl: Syllable, midi: number, velocity: number, body: BodyMix, text: string): void {
  const t = now();
  const tag = nextTag;
  nextTag += 2;
  const voice = singers[v];
  // earlier codas may finish, but their breath-out must not open the folds on this onset
  if (voice.exhalesLive) for (const t of voice.tails) engine.release(t + 1);
  voice.exhalesLive = false;
  const from = voice.sounding;
  if (from) {
    engine.release(from.tag);
    engine.release(from.tag + 1);
    from.note.t1 = t;
  }
  const gs: Gesture[] = planNoteOn(syl, midi, { body, vibrato: useSing.getState().vibrato, tag, legatoFrom: from ? { syl: from.syl, midi: from.midi } : undefined });
  const breath = breathFor(velocity);
  for (const g of gs) if (g.targets.breath !== undefined) g.targets = { ...g.targets, breath: g.targets.breath * breath };
  engine.scheduleGestures(gs, undefined, v);
  voice.sounding = { midi, syl, tag, note: addNote(midi, t, text) };
}

/** The held vowel of voice v moves to a new pitch (melisma, or back to a key still down). */
function glide(v: number, midi: number, text: string): void {
  const s = singers[v].sounding!;
  const t = now();
  engine.release(s.tag + 1);
  engine.scheduleGestures(planMelisma(midi, { vibrato: useSing.getState().vibrato, tag: s.tag }), undefined, v);
  s.note.t1 = t;
  s.midi = midi;
  s.note = addNote(midi, t, text);
}

/**
 * After a key: the head shows the voice with the newest note still down (with one voice, voice 0),
 * and the pitch lines and the keys know what each voice sounds.
 */
function follow(): void {
  showNewestVoice();
  sounding = singers[shown].sounding;
  liveVoices.notes = alloc.count > 1 ? singers.slice(0, alloc.count).map((v) => v.sounding?.midi ?? -1) : [];
}

/** The head shows the voice with the newest note still down; after that, that voice's release. */
export function showNewestVoice(): void {
  const newest = alloc.newest();
  if (newest !== null && newest !== shown) {
    shown = newest;
    engine.showVoice(shown);
  }
}

/**
 * The head shows voice 0: what plays next is its own (a tune, Hold's breath, speech, a beat), and
 * the voice of the last chord's newest note is silent.
 */
export function showFirstVoice(): void {
  if (shown === 0) return;
  shown = 0;
  engine.showVoice(0);
}

/** How many voices play in the web app (their notes were released first): Sing's and Play's. */
export function setVoiceCount(n: number): void {
  alloc.count = n;
  if (shown >= n) shown = 0;
  if (lyricVoice >= n) lyricVoice = 0;
  engine.setVoices(n);
  // also to an engine that knows nothing yet (the start, a rebuild): it shows voice 0 till told
  engine.showVoice(shown);
}

/** each voice of the plugin as last seen, and what it sings on the roll */
let seenVoices: { note: number; serial: number; sounding: Sounding | null }[] = [];

/**
 * In the plugin Rust plays the notes, so the piano roll and the words at the mouth follow what it
 * reports: each voice's notes on the roll, and the words of `shown`, the voice the head shows. For
 * each voice, a new press is a new syllable, unless it's a melisma on a vowel still sounding; a new
 * pitch with no press is the glide back to a key still down.
 */
export function followPluginVoices(shown: number, voices: LiveVoice[], clock: number): void {
  Object.assign(liveVoices, { voices, shown, clock, polls: liveVoices.polls + 1 });
  const syls = useSing.getState().syllables;
  voices.forEach(({ note, sung, serial }, v) => {
    const was = (seenVoices[v] ??= { note: -1, serial: -1, sounding: null });
    const pressed = serial !== was.serial;
    if (!pressed && note === was.note) return;
    was.serial = serial;
    was.note = note;
    const s = was.sounding;
    if (s) s.note.t1 = clock;
    if (note < 0) {
      was.sounding = null;
      return;
    }
    const syl = syls[sung] ?? AH;
    if (s && (!pressed || syl.melisma)) {
      s.midi = note;
      s.note = addNote(note, clock, pressed ? syl.text : "~");
    } else {
      was.sounding = { midi: note, syl: syl.melisma ? parentOf(syls, sung) : syl, tag: 0, note: addNote(note, clock, syl.text) };
    }
  });
  sounding = seenVoices[shown]?.sounding ?? null;
}

/** The voice clock started again (a new voice or a restore): the roll's times no longer mean anything. */
export function clearPluginNotes(): void {
  roll.notes = [];
  sounding = null;
  seenVoices = [];
}

const liveNoteListeners = new Set<(midi: number, velocity: number) => void>();

/** Called synchronously right before a live sung note (MIDI or keys) starts sounding. */
export function onSingNoteOn(l: (midi: number, velocity: number) => void): () => void {
  liveNoteListeners.add(l);
  return () => liveNoteListeners.delete(l);
}

/**
 * A key: the next syllable at its pitch, on the voice the rules give it (`VoiceAlloc`). With more
 * than one voice, a note on a free voice within 50 ms of the note before sings that note's
 * syllable (a chord sings one syllable), and a melisma goes to the voice that sang the syllable
 * before it, as in the plugin (docs/plugin.md, "Voices").
 */
export function singNoteOn(midi: number, velocity: number, body: BodyMix): void {
  stopDemo();
  for (const l of [...liveNoteListeners]) l(midi, velocity);
  const at = now();
  let v = alloc.pick(midi);
  const together = chord && alloc.count > 1 && !alloc.busy(v) && at - chord.at < CHORD_WINDOW ? chord : null;
  if (together) {
    alloc.press(midi, v);
    startNote(v, together.syl, midi, velocity, body, together.text);
    together.at = at;
    lyricVoice = v;
    follow();
    return;
  }
  const st = useSing.getState();
  const syls = st.syllables.length ? st.syllables : [AH];
  const i = st.cursor % syls.length;
  const syl = syls[i];
  // a melisma moves the vowel of the note before it, on that note's voice
  if (syl.melisma && lyricVoice < alloc.count) {
    // a key pressed again while it is still down on another voice leaves that voice, as in the plugin
    const held = alloc.voiceOf(midi);
    if (held !== undefined && held !== lyricVoice) singNoteOff(midi, body);
    v = lyricVoice;
  }
  alloc.press(midi, v);
  // a melisma with nothing held: sing its vowel again, without the onset
  const vowel = syl.melisma ? { ...parentOf(syls, i), onset: [] } : syl;
  if (syl.melisma && singers[v].sounding) glide(v, midi, syl.text);
  else startNote(v, vowel, midi, velocity, body, syl.text);
  lyricVoice = v;
  chord = { syl: vowel, text: syl.text, at };
  useSing.setState({ cursor: (i + 1) % syls.length });
  follow();
}

export function singNoteOff(midi: number, body: BodyMix): void {
  const lifted = alloc.lift(midi);
  if (!lifted) return;
  const v = lifted.voice;
  const voice = singers[v];
  const s = voice.sounding;
  if (!s || s.midi !== midi) return follow();
  if (lifted.back !== null) {
    glide(v, lifted.back, "~");
    return follow();
  }
  engine.release(s.tag);
  engine.release(s.tag + 1);
  s.note.t1 = now();
  voice.sounding = null;
  // a melisma comes next on this voice: this vowel carries on there, and the coda waits for the chain's end
  const st = useSing.getState();
  if (v === lyricVoice && st.syllables[st.cursor]?.melisma) return follow();
  const gs = planNoteOff(s.syl, midi, body);
  if (gs.length) {
    const tag = nextTag;
    nextTag += 2;
    engine.scheduleGestures(
      gs.map((g) => ({ ...g, tag: g.label === EXHALE_LABEL ? tag + 1 : tag })),
      undefined,
      v,
    );
    voice.tails.push(tag);
    if (voice.tails.length > 8) voice.tails.shift(); // long finished by now
    voice.exhalesLive = true;
  }
  follow();
}

// ---- tunes

interface TuneRun {
  id: number;
  /** note start/end times in plan time (s) */
  times: [number, number][];
  midi: number[];
  text: string[];
  /** what the mouth shows per note, and the note whose syllable it is (a melisma's parent) */
  shown: string[];
  parent: number[];
  /** each note's syllable in the lyrics (−1: the tune sings "la") */
  from: number[];
  end: number;
  /** voice clock of plan time 0, once the worklet has it */
  offset: number | null;
  hooks: TuneHooks;
}

/** What a caller (Record video) does as a tune's run begins, ends or is stopped. */
export interface TuneHooks {
  /** just before it's sent to the voice, after every wait (a throw: it isn't sung) */
  onStart?: () => void;
  /** sung to the end */
  onEnd?: () => void;
  /** stopped before the end, from anywhere (Stop, another tune, the mode or body changing) */
  onStop?: () => void;
}

let demoRun: TuneRun | null = null;
/** bumped by every stop: a tune still waiting for audio or the dictionary then gives up */
let demoToken = 0;

function endDemo(): void {
  demoRun = null;
  useSing.setState({ playing: null, at: -1 });
}

engine.onPlanned((m) => {
  const d = demoRun;
  if (!d || m.id !== d.id) return;
  d.offset = m.t0;
  d.times.forEach(([a, b], k) => addNote(d.midi[k], m.t0 + a, d.text[k], true, m.t0 + b - 0.02));
});

/**
 * Sing the lyrics to tune `id` (after `ready`, e.g. audio startup, resolves; unless stopped
 * meanwhile), at the chosen tempo and key; empty lyrics sing it on "la". Resolves whether it is
 * singing. `hooks` follow the run: onStart only once nothing can cancel it before it's sent.
 */
export async function playTune(id: string, body: BodyMix, ready?: () => Promise<void>, hooks: TuneHooks = {}): Promise<boolean> {
  const tune = TUNES.find((t) => t.id === id);
  if (!tune) return false;
  stopSinging();
  const token = demoToken;
  await ready?.();
  // Turkish and Polish read by rule: no English dictionary to wait for
  if (useSing.getState().lang === "en" || useSing.getState().lang === "zh")
    try {
      await g2p.load();
    } catch {
      // letter-to-sound rules
    }
  if (hasHan(useSing.getState().lyrics)) await zh.load().catch(() => {});
  if (token !== demoToken) return false;
  const st = useSing.getState();
  // read again: the dictionary may have arrived since the words were typed
  const own = lyricsToSyllables(st.lyrics, st.lang, st.dialect);
  const words = own.length ? own : lyricsToSyllables(la(tune), st.lang, st.dialect);
  const shift = tune.octave[nearestBody(body)] * 12 + st.key;
  // a demo song's own words, unedited: a syllable to each note as written (as `chimera render song`)
  const { notes, from } =
    tune.lyrics !== undefined && st.lyrics === tune.lyrics && own.length
      ? {
          notes: tune.phrases[0].map(([midi, beats], i) => ({ midi: midi + shift, beats, syl: own[i % own.length] })),
          from: tune.phrases[0].map((_, i) => i % own.length),
        }
      : fitSong(tune, words, shift);
  if (!notes.length) return false;
  const bpm = tune.bpm * st.tempo;
  const t0 = 0.35;
  // no breath chosen: no `breath` is sent at all, and the plan is the one sung before the voice could breathe in
  const plan = planSong(notes, { body, bpm, t0, vibrato: st.vibrato, lang: st.lang, ...(st.breath > 0 ? { breath: st.breath, breathLevel: st.breathLevel } : {}) });
  hooks.onStart?.();
  const beat = 60 / bpm;
  let t = t0;
  const times = notes.map((n): [number, number] => {
    const a = t;
    t += n.beats * beat;
    return [a, t];
  });
  const planId = engine.schedule({ gestures: plan.gestures, segments: plan.segments, end: plan.end });
  const parent: number[] = [];
  notes.forEach((n, i) => parent.push(n.syl.melisma && i > 0 ? parent[i - 1] : i));
  const shown = parent.map((p) => written(notes[p].syl));
  demoRun = { id: planId, times, midi: notes.map((n) => n.midi), text: notes.map((n) => n.syl.text), shown, parent, from: own.length ? from : from.map(() => -1), end: plan.end, offset: null, hooks };
  useSing.setState({ syllables: own, cursor: Math.min(st.cursor, Math.max(0, own.length - 1)), playing: tune.id, at: -1 });
  return true;
}

function stopDemo(): void {
  demoToken++;
  const d = demoRun;
  if (!d) return;
  engine.stopSpeech();
  // notes not yet sung leave the roll; the one sounding ends now
  const t = now();
  roll.notes = roll.notes.filter((n) => !(n.demo && n.t0 > t));
  for (const n of roll.notes) if (n.demo && n.t1 !== null && n.t1 > t) n.t1 = t;
  endDemo();
  d.hooks.onStop?.();
}

/** Call every frame while Sing mode is shown: follow the tune's progress. */
export function tickSinging(): void {
  const d = demoRun;
  if (!d || d.offset === null) return;
  const t = now() - d.offset;
  if (t > d.end + 0.4) {
    endDemo();
    d.hooks.onEnd?.();
    return;
  }
  let k = -1;
  while (k + 1 < d.times.length && d.times[k + 1][0] <= t) k++;
  const at = k < 0 ? -1 : d.from[k];
  if (at !== useSing.getState().at) useSing.setState({ at });
}

/** Stop everything sung (leaving Sing mode, changing body): demo, notes and endings. */
export function stopSinging(): void {
  stopDemo();
  for (const voice of singers) {
    const s = voice.sounding;
    if (s) {
      engine.release(s.tag);
      engine.release(s.tag + 1);
      s.note.t1 = now();
      voice.sounding = null;
    }
    for (const t of voice.tails) {
      engine.release(t);
      engine.release(t + 1);
    }
    voice.tails.length = 0;
    voice.exhalesLive = false;
  }
  sounding = null;
  alloc.clear();
  chord = null;
  lyricVoice = 0;
  liveVoices.notes = [];
  showFirstVoice();
}

export { TUNES };
