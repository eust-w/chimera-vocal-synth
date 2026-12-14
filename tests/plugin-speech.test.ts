/**
 * In the plugin Rust says the lines, and the page follows. Found by review: a reply dropped as stale
 * left the previous line's words showing, although Rust had already replaced that line.
 */
import { afterAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { initEngine } from "./harness.ts";

await initEngine();
// Stub playback so the speech entry points can run without the worklet bundler.
let clock = 0;
mock.module("../src/audio/AudioEngine.ts", () => ({ engine: { onPlanned: () => () => undefined, voiceClock: () => clock, schedule: () => 1 } }));
const { EnglishG2P, MandarinLexicon, finnishPhrases, planPhrases, turkishPhrases } = await import("../src/wasm/engine.ts");
const { followSpoken, spokenWordNow, currentPlan, speakText, transcribe } = await import("../src/ui/speech.ts");
const { wordSpans } = await import("../src/ui/words.ts");

const g2p = new EnglishG2P();
g2p.setDictionaryText(gunzipSync(readFileSync(new URL("../public/data/cmudict.txt.gz", import.meta.url))).toString());
await new MandarinLexicon().load(new URL("../public/data/mandarin.txt.gz", import.meta.url).href);
const phrases = g2p.toPhrases("Hello there.");
const plan = planPhrases(phrases, { body: { female: 0, child: 0 }, t0: 0 });
const T0 = 10;
/** The voice clock in the middle of the first word. */
const first = wordSpans(phrases, plan)[0];
const DURING_FIRST_WORD = T0 + (first.t0 + first.t1) / 2;

// the tests stand in for the plugin's server by replacing fetch: put the real one back for the files
// that run after this one (a later test fetching a file got this stub, which has no arrayBuffer)
const realFetch = globalThis.fetch;
afterAll(() => {
  globalThis.fetch = realFetch;
});

/** What the plugin answers next. */
function replies(body: unknown, ok = true): void {
  globalThis.fetch = (async () => ({ ok, json: async () => body })) as unknown as typeof fetch;
}

test("the words shown are those of the line sounding, and go when it's replaced", async () => {
  clock = DURING_FIRST_WORD;
  replies({ generation: 7, phrases, plan });
  await followSpoken(1, 0, 7, T0);
  expect(currentPlan()?.offset).toBe(T0);
  expect(spokenWordNow()?.text).toBe("hello");

  // a new line started, then the text changed: its plan is from another generation
  replies({ generation: 8, phrases, plan });
  await followSpoken(2, 1, 7, T0);
  expect(currentPlan()?.id).toBe(1);
  expect(spokenWordNow()).toBeNull();

  // a good reply brings words back
  replies({ generation: 8, phrases, plan });
  await followSpoken(3, 0, 8, T0);
  expect(currentPlan()?.id).toBe(3);
  expect(spokenWordNow()?.text).toBe("hello");

  // no such plan any more
  replies(null, false);
  await followSpoken(4, 5, 8, T0);
  expect(spokenWordNow()).toBeNull();

  // and a stop
  replies({ generation: 8, phrases, plan });
  await followSpoken(5, 0, 8, T0);
  expect(spokenWordNow()?.text).toBe("hello");
  await followSpoken(6, -1, 0, 0);
  expect(spokenWordNow()).toBeNull();
});

test("a reply that arrives after the next line started is dropped", async () => {
  let answer: (v: unknown) => void = () => undefined;
  globalThis.fetch = (() => new Promise((res) => (answer = res))) as unknown as typeof fetch;
  const slow = followSpoken(10, 0, 8, T0);
  const reply = { ok: true, json: async () => ({ generation: 8, phrases, plan }) };
  const first = answer;
  replies({ generation: 8, phrases, plan });
  await followSpoken(11, 0, 8, T0 + 1);
  first(reply);
  await slow;
  expect(currentPlan()?.id).toBe(11);
  expect(currentPlan()?.offset).toBe(T0 + 1);
});

test("Speak keeps the weak vowel and unaspirated coda in IPA without a phrase separator", async () => {
  const spoken = await speakText("ˈætʌˌtʰɔn", { ipa: true, body: { female: 1, child: 0 }, rate: 1, f0: 200 });
  expect(spoken).not.toBeNull();
  const { plan } = spoken!;
  expect(plan.segments.map((s) => s.ipa)).toEqual(["æ", "t", "ʌ", "t", "ɔ", "n"]);
  const [, coda, vowel] = plan.segments;
  expect(vowel.t0).toBeCloseTo(coda.t1, 8);
  const aspiration = plan.gestures.filter((g) => g.label === "aspiration").map((g) => g.targets.abduction);
  expect({ vowelMs: Math.round((vowel.t1 - vowel.t0) * 1000), aspiration })
    .toEqual({ vowelMs: 100, aspiration: [0.22, 0.36] });
});

const male = { female: 0, child: 0 };
const say = async (text: string, lang: "en" | "tr" | "fi" = "en") => (await speakText(text, { ipa: false, lang, body: male, rate: 1, f0: 110 }))!;
const words = (s: Awaited<ReturnType<typeof say>>) => s.words.map((w) => w.text);

// Speak splits a line into script runs and gives each its reader (crates/chimera/src/phonetics/
// speak.rs): Han characters are Mandarin, other Latin words stay with the chosen language's reader
// and its timing, and English prose isn't read as pinyin. (The page's own dictionary fetches fail
// here; the files are loaded above.)
describe("Speak's script runs", () => {
  test("Han inside Turkish and Finnish: only the characters are Mandarin", async () => {
    const tr = await say("merhaba 你好 nasılsın", "tr");
    expect(words(tr)).toEqual(["merhaba", "你", "好", "nasılsın"]);
    for (const w of ["merhaba", "nasılsın"]) expect(tr.transcription).toContain(transcribe(turkishPhrases(w)));
    const fi = await say("hyvää 你好 päivää", "fi");
    expect(words(fi)).toEqual(["hyvää", "你", "好", "päivää"]);
    expect(fi.transcription).toContain(transcribe(finnishPhrases("päivää")));
  });

  test("English beside Mandarin keeps English speech's timing and aspiration", async () => {
    for (const text of ["potato.", "a packet of tickets."]) {
      const alone = (await say(text)).plan;
      const mixed = (await say(`你好，${text}`)).plan;
      // the English phrase: its segments from the first after the Mandarin
      const first = mixed.segments.length - alone.segments.length;
      const durs = (segs: typeof alone.segments) => segs.map((s) => Math.round((s.t1 - s.t0) * 1e4));
      expect(durs(mixed.segments.slice(first))).toEqual(durs(alone.segments));
      const start = (p: typeof alone, i: number) => p.segments[i].t0;
      const asp = (p: typeof alone, i: number) => p.gestures.filter((g) => g.label === "aspiration" && g.t0 >= start(p, i) - 0.05).map((g) => [Math.round((g.t0 - start(p, i)) * 1e3), g.targets.abduction]);
      expect(asp(mixed, first)).toEqual(asp(alone, 0));
    }
  });

  test("English prose with toned-looking words stays English", async () => {
    const text = "Māori, élan and He3.";
    const s = await say(text);
    expect(s.transcription).toBe(transcribe(g2p.toPhrases(text)));
    expect(words(s)).toContain("three");
  });

  test("a line of pinyin is Mandarin, read as Sing reads it", async () => {
    expect(words(await say("Xī’ān"))).toEqual(["Xī", "ān"]);
    expect(words(await say("ni3-hao3"))).toEqual(["ni3", "hao3"]);
  });
});
