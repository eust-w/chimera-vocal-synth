/**
 * Mandarin in Speak, through the page's path: Han characters read with the lexicon the page fetches,
 * each syllable's tone (after sandhi) as a pitch contour on its vowel, one word per character.
 * Mandarin is chosen by script: Han characters and toned pinyin, whatever the language chips say.
 */
import { describe, expect, test } from "bun:test";
import { initEngine } from "./harness.ts";

await initEngine();
const { MandarinLexicon, isMandarinText, speakPhrases, planPhrases } = await import("../src/wasm/engine.ts");
const mandarinPhrases = (text: string) => speakPhrases(text);
const { wordSpans } = await import("../src/ui/words.ts");
await new MandarinLexicon().load(new URL("../public/data/mandarin.txt.gz", import.meta.url).href);
const male = { female: 0, child: 0 };
// each toned syllable's tone, read back from the pitch contour on its vowel (Chao levels in
// semitones: 1 level high, 2 rising, 3 dipping to the lowest, 4 falling, 5 the neutral tone)
const toneOf = (p: [number, number][]): number => {
  const st = p.map((x) => x[1]);
  if (p.length === 3 && st[1] === Math.min(...st) && st[0] === 0.5) return 3;
  if (p.length === 3 && st[2] > st[0]) return 2;
  if (p.length === 3) return 4;
  return st[0] === 8 && st[1] === 8 ? 1 : 5;
};
const tones = (text: string) => mandarinPhrases(text).map((p) => p.segments.flatMap((s) => (s.pitch ? [toneOf(s.pitch)] : [])));

describe("Mandarin speech", () => {
  test("characters become toned syllables, phrases at punctuation, a question at ？", () => {
    // 你好: a third tone before a third is said as a second
    expect(tones("你好，我是中国人。")).toEqual([[2, 3], [3, 4, 1, 2, 2]]);
    expect(tones("我的")).toEqual([[3, 5]]);
    const p = mandarinPhrases("你会说中文吗？");
    expect(p.map((x) => x.intonation)).toEqual(["question"]);
    expect(p[0].words).toEqual(["你", "会", "说", "中", "文", "吗"]);
  });

  test("tones are drawn as pitch, and each character gets its span in the plan", () => {
    const phrases = mandarinPhrases("妈，麻，马，骂。");
    const plan = planPhrases(phrases, { body: male, t0: 0, f0: 110 });
    const tone = plan.gestures.filter((g) => g.label === "tone").map((g) => g.targets.f0 as number);
    // 妈 level, 麻 rising, 马 dipping, 骂 falling: 2 + 3 + 3 + 3 points
    expect(tone.length).toBe(11);
    expect(tone[0]).toBeCloseTo(tone[1]);
    expect(tone[4]).toBeGreaterThan(tone[2]);
    expect(tone[6]).toBeLessThan(tone[5]);
    expect(tone[10]).toBeLessThan(tone[8] / 1.5);
    expect(wordSpans(phrases, plan).map((w) => w.text)).toEqual(["妈", "麻", "马", "骂"]);
  });

  test("Speak routes by script: Han and lines of toned pinyin are Mandarin, English prose is not", () => {
    expect(isMandarinText("你好")).toBe(true);
    expect(isMandarinText("nǐhǎo")).toBe(true);
    expect(isMandarinText("ni3 hao3")).toBe(true);
    expect(isMandarinText("Hello there, mp3 player 42.")).toBe(false);
    expect(isMandarinText("Māori, élan and He3.")).toBe(false);
    // with another chip, Latin text is that language: "Sí, tú." is Spanish, not toned pinyin
    expect(isMandarinText("Sí, tú.", "es")).toBe(false);
    expect(isMandarinText("Sí, tú.", "en")).toBe(true);
    expect(isMandarinText("nǐ hǎo 你好", "es")).toBe(true);
  });

  test("English and numbers inside a Mandarin line are English speech", () => {
    const p = mandarinPhrases("你好，Better world 42.");
    expect(p[1].words).toEqual(["better", "world", "forty", "two"]);
    expect(p[1].segments.some((s) => s.pitch)).toBe(false);
  });
});
