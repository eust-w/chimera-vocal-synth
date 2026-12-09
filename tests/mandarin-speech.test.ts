/**
 * Mandarin in Speak, through the page's path: Han characters read with the lexicon the page fetches,
 * each syllable's tone (after sandhi) on its vowel, drawn as pitch, one word per character.
 */
import { describe, expect, test } from "bun:test";
import { initEngine } from "./harness.ts";

await initEngine();
const { MandarinLexicon, mandarinPhrases, planPhrases } = await import("../src/wasm/engine.ts");
const { wordSpans } = await import("../src/ui/words.ts");
await new MandarinLexicon().load(new URL("../public/data/mandarin.txt.gz", import.meta.url).href);
const male = { female: 0, child: 0 };
const tones = (text: string) => mandarinPhrases(text).map((p) => p.segments.flatMap((s) => (s.tone ? [s.tone] : [])));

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
    // five points through each rhyme, each the end of its phrase (the speakers' sizes, THCHS-30):
    // 妈 level, 麻 rising about 3 semitones, 马 low and falling, 骂 falling about 3
    expect(tone.length).toBe(20);
    expect(Math.abs(Math.log2(tone[4] / tone[0]) * 12)).toBeLessThan(1);
    expect(Math.log2(tone[9] / tone[6]) * 12).toBeGreaterThan(2);
    expect(tone[13]).toBeLessThan(tone[10]);
    expect(Math.max(...tone.slice(10, 15))).toBeLessThan(Math.min(...tone.slice(0, 5)));
    expect(Math.log2(tone[15] / tone[18]) * 12).toBeGreaterThan(2.5);
    expect(wordSpans(phrases, plan).map((w) => w.text)).toEqual(["妈", "麻", "马", "骂"]);
  });
});
