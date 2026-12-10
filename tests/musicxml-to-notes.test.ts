/**
 * tools/musicxml-to-notes.ts, run as a user runs it, on small hand-written scores: the form is
 * sung in play order, words come back together for the dictionary, and words the dictionary
 * can't fit to their notes stop the tool rather than shift every later syllable.
 */
import { fileURLToPath } from "node:url";
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TOOL = fileURLToPath(new URL("../tools/musicxml-to-notes.ts", import.meta.url));
// the tool runs as a subprocess with a 20 s limit of its own; the test limit must be longer than that
setDefaultTimeout(30_000);
const CONTROL_MXL = fileURLToPath(new URL("./fixtures/control-container.mxl", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "musicxml-"));

/** a one-part score in 4/4, one beat per division, at 100 bpm */
function score(measures: string[]): string {
  const body = measures.map((m, i) => `<measure number="${i + 1}">${i ? "" : '<attributes><divisions>1</divisions></attributes><direction><sound tempo="100"/></direction>'}${m}</measure>`).join("");
  return `<?xml version="1.0"?><score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Voice</part-name></score-part></part-list><part id="P1">${body}</part></score-partwise>`;
}

/** a note: step, beats, then lyric lines as [syllabic, text] (line 1, 2, ...), and extra XML */
function note(step: string, beats: number, lyrics: [string, string][] = [], extra = ""): string {
  const ly = lyrics.map(([s, t], i) => `<lyric number="${i + 1}"><syllabic>${s}</syllabic><text>${t}</text></lyric>`).join("");
  return `<note><pitch><step>${step}</step><octave>4</octave></pitch><duration>${beats}</duration>${extra}${ly}</note>`;
}

function run(xml: string, ...args: string[]): { code: number; out: string; err: string } {
  const path = join(dir, `${Math.random().toString(36).slice(2)}.musicxml`);
  writeFileSync(path, xml);
  // a tool that hangs fails here in seconds, not at the test runner's timeout
  const p = Bun.spawnSync(["bun", TOOL, path, "P1", ...args], { timeout: 20_000 });
  return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
}

describe("musicxml-to-notes", () => {
  test("repeats and endings are sung in play order, each pass with its own verse", () => {
    const r = run(
      score([
        `<barline location="left"><repeat direction="forward"/></barline>${note("C", 4, [["single", "one"], ["single", "two"]])}`,
        `<barline location="left"><ending number="1" type="start"/></barline>${note("D", 4, [["single", "go"]])}<barline location="right"><ending number="1" type="stop"/><repeat direction="backward"/></barline>`,
        `<barline location="left"><ending number="2" type="start"/></barline>${note("E", 4, [["single", "end"]])}<barline location="right"><ending number="2" type="discontinue"/></barline>`,
        `${note("F", 2, [["single", "last"]])}<note><rest/><duration>2</duration></note>`,
      ]),
    );
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toEqual({ bpm: 100, lyrics: "one go two end last", notes: [[60, 4], [62, 4], [60, 4], [64, 4], [65, 2], [0, 2]] });
  });

  test("the same form with its attributes in another order and quoting is sung the same", () => {
    // MuseScore 0.9.5 writes `<ending type="start" number="1">`; XML allows either order and quote
    const r = run(
      score([
        `<barline location="left"><repeat direction='forward'/></barline>${note("C", 4, [["single", "one"], ["single", "two"]])}`,
        `<barline location="left"><ending type="start" number="1"/></barline>${note("D", 4, [["single", "go"]])}<barline location="right"><ending type="stop" number="1"/><repeat times="2" direction="backward"/></barline>`,
        `<barline location="left"><ending type='start' number='2'/></barline>${note("E", 4, [["single", "end"]])}<barline location="right"><ending type="discontinue" number="2"/></barline>`,
        `${note("F", 2, [["single", "last"]])}<note><rest/><duration>2</duration></note>`,
      ]),
    );
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toEqual({ bpm: 100, lyrics: "one go two end last", notes: [[60, 4], [62, 4], [60, 4], [64, 4], [65, 2], [0, 2]] });
  });

  test("a skipped third ending stops conversion before it emits a partial melody", () => {
    const r = run(
      score([
        `<barline location="left"><repeat direction="forward"/></barline>${note("C", 4, [["single", "one"]])}`,
        `<barline location="left"><ending number="1" type="start"/></barline>${note("D", 4, [["single", "go"]])}<barline location="right"><ending number="1" type="stop"/><repeat direction="backward"/></barline>`,
        `<barline location="left"><ending number="2" type="start"/></barline>${note("E", 4, [["single", "go"]])}<barline location="right"><ending number="2" type="stop"/><repeat direction="backward"/></barline>`,
        `<barline location="left"><ending number="3" type="start"/></barline>${note("F", 4, [["single", "end"]])}<barline location="right"><ending number="3" type="discontinue"/></barline>`,
        note("G", 4, [["single", "last"]]),
      ]),
    );
    expect(r.code).toBe(1);
    expect(r.out).toBe("");
    expect(r.err).toContain("measure 4: skipped while expanding repeats");
    expect(r.err).toContain("or write out the repeats.");
  });

  test("a word the score splits is joined for the dictionary, and tied notes are one note", () => {
    const r = run(
      score([
        note("C", 1, [["begin", "to"]]) + note("D", 1, [["middle", "ge"]]) + note("E", 1, [["end", "ther"]]) + note("G", 1, [["single", "we"]]),
        note("G", 2, [["single", "sing"]], '<tie type="start"/>') + note("G", 2, [], '<tie type="stop"/>'),
      ]),
    );
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toMatchObject({ lyrics: "together we sing", notes: [[60, 1], [62, 1], [64, 1], [67, 1], [67, 4]] });
  });

  test("a word with more syllables than notes stops the tool, once per word whatever its case, until respelled", () => {
    const xml = score([note("C", 2, [["single", "Ba"]]) + note("D", 2, [["single", "ba"]])]);
    const bad = run(xml);
    expect(bad.code).toBe(1);
    expect(bad.err.match(/"ba": 2 syllable/gi)).toHaveLength(1);
    const good = run(xml, "--spell", "ba=bah");
    expect(good.code).toBe(0);
    expect(JSON.parse(good.out).lyrics).toBe("bah bah");
  });

  test("a D.S. jump is refused, not sung straight through", () => {
    const r = run(score([note("C", 4, [["single", "one"]]), `<direction><sound dalsegno="1"/></direction>${note("D", 4, [["single", "two"]])}`]));
    expect(r.code).toBe(1);
    expect(r.err).toContain("not supported");
  });

  test("jumps written only as text, and segno and coda signs, are refused too", () => {
    const words = (w: string) => `<direction><direction-type><words>${w}</words></direction-type></direction>`;
    const sign = (s: string) => `<direction><direction-type><${s}/></direction-type></direction>`;
    for (const [mark, said] of [
      [words("D.S. al Fine"), '"D.S. al Fine"'],
      [words("D.C."), '"D.C."'],
      [words("Da Capo al Coda"), '"Da Capo al Coda"'],
      [words("To Coda"), '"To Coda"'],
      [words("Fine"), '"Fine"'],
      [words("Fine (2nd time)"), '"Fine (2nd time)"'],
      [words("To&#160;Coda"), '"To Coda"'],
      [words("To&#0160;Coda"), '"To Coda"'],
      [words("DC"), '"DC"'],
      [words("D.C"), '"D.C"'],
      [words("D.S"), '"D.S"'],
      [words("DC al Coda"), '"DC al Coda"'],
      [words("<![CDATA[Fine]]>"), '"Fine"'],
      [words("D&#46;C&#46;"), '"D.C."'],
      [words("To&#32;Coda"), '"To Coda"'],
      [words("CODA"), '"CODA"'],
      [sign("segno"), "a segno sign"],
      [sign("coda"), "a coda sign"],
    ]) {
      const r = run(score([note("C", 4, [["single", "one"]]), `${mark}${note("D", 4, [["single", "two"]])}`]));
      expect(r.code, mark).toBe(1);
      expect(r.out).toBe("");
      expect(r.err).toContain(`measure 2: ${said}: D.C., D.S., To Coda and Fine jumps are not supported`);
    }
    // a direction or sign inside an XML comment is not in the score
    const commented = `<!-- ${words("D.C.")}${sign("segno")}<sound dacapo="yes"/> -->`;
    const c = run(score([`${commented}${note("C", 4, [["single", "one"]])}`]));
    expect(c.code).toBe(0);
    expect(JSON.parse(c.out).lyrics).toBe("one");
    // initials that only look like D.C. / D.S. are sung
    for (const text of ["D. S. Smith arr.", "DC Choir only"]) {
      const i = run(score([`${words(text)}${note("C", 4, [["single", "one"]])}`]));
      expect(i.code, text).toBe(0);
      expect(JSON.parse(i.out).lyrics).toBe("one");
    }
    // a `<!--` inside CDATA is text, not a comment: the measures after it are all sung
    const literal = run(score([`${words("<![CDATA[ literal <!-- ]]>")}${note("C", 4, [["single", "one"]])}`, note("D", 4, [["single", "two"]]), `<!-- a real comment -->${note("E", 4, [["single", "three"]])}`]));
    expect(literal.code).toBe(0);
    expect(JSON.parse(literal.out)).toMatchObject({ lyrics: "one two three" });
    expect(JSON.parse(literal.out).notes.map((n: number[]) => n[0])).toEqual([60, 62, 64]);
    // words that only look like a mark are sung
    const ok = run(score([`${words("fine and slow")}${words("dolce")}${note("C", 4, [["single", "one"]])}`]));
    expect(ok.code).toBe(0);
    expect(JSON.parse(ok.out).lyrics).toBe("one");
  });

  test("markup the reader must not be fooled by: processing instructions, split or quoted direction text, double-decoded references, literal text", () => {
    const words = (...w: string[]) => `<direction><direction-type>${w.map((x) => `<words>${x}</words>`).join("")}</direction-type></direction>`;
    const one = (lyric = "one") => note("C", 4, [["single", lyric]]);
    // a processing instruction is not a comment opener: the measure after it is sung
    const pi = run(score([one(), `<?editor <!-- ?>${note("D", 4, [["single", "two"]])}`, `<!-- a real comment -->${note("E", 4, [["single", "three"]])}`]));
    expect(pi.code).toBe(0);
    expect(JSON.parse(pi.out)).toMatchObject({ lyrics: "one two three" });
    expect(JSON.parse(pi.out).notes.map((n: number[]) => n[0])).toEqual([60, 62, 64]);
    // text jumps the tag scan used to miss
    for (const [mark, said] of [
      [words("Da ", "Capo"), '"Da Capo"'],
      [`<direction><direction-type><words>Fine</words ></direction-type></direction>`, '"Fine"'],
      [`<direction><direction-type><words font-family="A > B">Fine</words></direction-type></direction>`, '"Fine"'],
    ] as const) {
      const r = run(score([one(), `${mark}${note("D", 4, [["single", "two"]])}`]));
      expect(r.code, mark).toBe(1);
      expect(r.err).toContain(`measure 2: ${said}: D.C., D.S., To Coda and Fine jumps are not supported`);
    }
    const sound = run(score([one(), `<direction><sound segno="A > B"/></direction>${note("D", 4, [["single", "two"]])}`]));
    expect(sound.code).toBe(1);
    expect(sound.err).toContain("not supported");
    // a reference is decoded once: `&#38;lt;` is the text `&lt;`, as `&amp;lt;` is
    for (const text of ["we&#38;lt;", "we&amp;lt;"]) {
      const r = run(score([note("C", 4, [["single", text]])]));
      expect(r.code, text).toBe(0);
      expect(JSON.parse(r.out).lyrics).toBe("welt");
    }
    // text that only mentions a jump or a sign is sung
    for (const mark of [words("<![CDATA[Example: <segno/>]]>"), words("Ode to Coda")]) {
      const r = run(score([`${mark}${one()}`]));
      expect(r.code, mark).toBe(0);
      expect(JSON.parse(r.out).lyrics).toBe("one");
    }
  });

  test("a huge repeat count stops the tool instead of growing until memory runs out", () => {
    const r = run(
      score([
        `<barline location="left"><repeat direction="forward"/></barline>${note("C", 4, [["single", "one"]])}<barline location="right"><repeat direction="backward" times="2000000000"/></barline>`,
      ]),
    );
    expect(r.code).toBe(1);
    expect(r.err).toContain("plays more than 10000 measures");
  });

  test("control characters in the score's text never reach the terminal", () => {
    const esc = "\x1b[31m\x1b]0;owned\x07";
    const xml = score([note("C", 4, [["single", "\x1b]0;7\x07!"]])]).replace("<part-name>Voice", `<part-name>Voice${esc}`).replace('measure number="1"', `measure number="1${esc}"`);
    const path = join(dir, "control.musicxml");
    writeFileSync(path, xml);
    const parts = Bun.spawnSync(["bun", TOOL, path], { timeout: 20_000 });
    expect(parts.exitCode).toBe(0);
    const list = parts.stdout.toString();
    expect(list).toContain("P1\tVoice");
    expect(list).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f]/);
    // the lyric has no letters: its error names it, and the measure, without the escapes
    const r = run(xml);
    expect(r.code).toBe(1);
    expect(r.err).toContain("has no letters");
    expect(r.err).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f]/);
  });

  test("an .mxl whose container names a score with control characters doesn't print them", () => {
    // tests/fixtures/control-container.mxl: a container.xml whose rootfile path holds ESC and BEL,
    // and no such file in the archive
    const r = Bun.spawnSync(["bun", TOOL, CONTROL_MXL, "P1"], { timeout: 20_000 });
    expect(r.exitCode).toBe(1);
    expect(r.stderr.toString()).toContain("failed");
    expect(r.stderr.toString()).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f]/);
  });
});
