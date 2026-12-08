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
    // 妈 level, 麻 rising, 马 dipping, 骂 falling: 2 + 3 + 3 + 3 points
    expect(tone.length).toBe(11);
    expect(tone[0]).toBeCloseTo(tone[1]);
    expect(tone[4]).toBeGreaterThan(tone[2]);
    expect(tone[6]).toBeLessThan(tone[5]);
    expect(tone[10]).toBeLessThan(tone[8] / 1.5);
    expect(wordSpans(phrases, plan).map((w) => w.text)).toEqual(["妈", "麻", "马", "骂"]);
  });
});
