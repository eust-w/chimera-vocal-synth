//! Mandarin speech (the Speak tab): each syllable's tone drawn as pitch, measured on the voice's
//! own output against the THCHS-30 speakers' contours (`planner::tone_contour`): the four tones on
//! one syllable (mā má mǎ mà) are four shapes, and a tone starts where the one before it left off.
use chimera::anatomy::human::BODY_MALE;
use chimera::phonetics::Segment;
use chimera::phonetics::english::Phrase;
use chimera::phonetics::mandarin::{MandarinLexicon, to_phrases};
use chimera::phonetics::planner::{PhraseInput, PlanOptions, plan_phrases, tone_contour};
use chimera::voice::human_voice::{HumanVoice, SourcePatch, oversample_for};

const FS: f64 = 48000.0;
const BASE: f64 = 110.0;

fn phrases(text: &str) -> Vec<Phrase> {
    to_phrases(text, &|_: &str, _: bool| Vec::<Segment>::new(), &MandarinLexicon::new())
}

/// F0 (Hz) of 30 ms of `x` around `t`, by autocorrelation (70-400 Hz)
fn f0_at(x: &[f32], t: f64) -> f64 {
    let n = (0.03 * FS) as usize;
    let a = (t * FS) as usize - n / 2;
    let w: Vec<f64> = x[a..a + n].iter().map(|v| *v as f64).collect();
    let ac = |lag: usize| (0..n - lag).map(|i| w[i] * w[i + lag]).sum::<f64>();
    let (lo, hi) = ((FS / 400.0) as usize, (FS / 70.0) as usize);
    let best = (lo..hi).max_by(|&p, &q| ac(p).partial_cmp(&ac(q)).unwrap()).unwrap();
    FS / best as f64
}

fn st(hz: f64) -> f64 {
    12.0 * (hz / BASE).log2()
}

/// where each `a` vowel's pitch is read: 15 %, 50 % and 90 % of it
const AT: [f64; 3] = [0.15, 0.5, 0.9];

/// Each `a` vowel's pitch (semitones from the base) at [`AT`].
fn tone_shapes(text: &str) -> Vec<[f64; 3]> {
    let ph = phrases(text);
    let input: Vec<PhraseInput> = ph.iter().map(|p| PhraseInput { segments: p.segments.clone(), intonation: Some(p.intonation), pause: Some(p.pause) }).collect();
    let plan = plan_phrases(&input, &PlanOptions { body: "male".into(), t0: 0.3, f0: Some(BASE), ..Default::default() });
    let mut v = HumanVoice::new(FS, BODY_MALE, oversample_for(FS));
    v.set_source(&SourcePatch::f0(BASE));
    v.schedule(&plan.gestures);
    let mut out = vec![0f32; (FS * (plan.end + 0.3)) as usize];
    v.render(&mut out);
    plan.segments.iter().filter(|s| s.ipa == "a").map(|s| AT.map(|q| st(f0_at(&out, s.t0 + q * (s.t1 - s.t0))))).collect()
}

/// the contour's semitones at a share `q` of the rhyme
fn table_at(c: &[f64; 5], q: f64) -> f64 {
    let x = q * 4.0;
    let k = (x as usize).min(3);
    c[k] + (c[k + 1] - c[k]) * (x - k as f64)
}

/// the voice's pitch against the speakers' contour at [`AT`]: the largest miss (semitones)
fn miss(shape: &[f64; 3], c: &[f64; 5]) -> f64 {
    (0..3).map(|k| (shape[k] - table_at(c, AT[k])).abs()).fold(0.0, f64::max)
}

#[test]
fn the_four_tones_are_four_shapes() {
    // each its own phrase, so each a phrase's last syllable
    let sh = tone_shapes("mā, má, mǎ, mà.");
    for (t, s) in sh.iter().enumerate() {
        println!("tone {}: {:5.1} {:5.1} {:5.1} st", t + 1, s[0], s[1], s[2]);
    }
    let [t1, t2, t3, t4] = [sh[0], sh[1], sh[2], sh[3]];
    // the speakers' phrase-final tones, within 1.5 semitones (the pitch glides, a little behind)
    for (t, s) in sh.iter().enumerate() {
        let m = miss(s, &tone_contour(t as u8 + 1, None, true));
        assert!(m < 1.5, "tone {} misses the speakers' by {m:.1} st: {s:?}", t + 1);
    }
    // and four shapes: 1 high and level, 2 rising, 3 the lowest, 4 falling
    assert!((t1[2] - t1[0]).abs() < 1.0 && t1[1] > t2[1] + 3.0 && t1[1] > t3[1] + 3.0, "tone 1 {t1:?}");
    assert!(t2[2] - t2[1] > 1.0, "tone 2 {t2:?}");
    assert!(t3[2] < t1[2] - 3.0 && t3[2] < t4[2] - 1.0, "tone 3 {t3:?}");
    assert!(t4[0] - t4[2] > 2.0, "tone 4 {t4:?}");
}

#[test]
fn a_tone_starts_where_the_one_before_left_it() {
    // in one phrase: tone 1 after a pause, after tone 3 and after tone 1; the last syllable ends it
    let sh = tone_shapes("māmǎmāmāmà");
    for (k, s) in sh.iter().enumerate() {
        println!("syllable {}: {:5.1} {:5.1} {:5.1} st", k + 1, s[0], s[1], s[2]);
    }
    let tones = [1u8, 3, 1, 1, 4];
    for (k, s) in sh.iter().enumerate() {
        let prev = if k == 0 { None } else { Some(tones[k - 1]) };
        let m = miss(s, &tone_contour(tones[k], prev, k == tones.len() - 1));
        assert!(m < 1.5, "syllable {} misses the speakers' by {m:.1} st: {s:?}", k + 1);
    }
    // tone 1 after a pause sits highest, after a tone 3 about 2 semitones lower (3.5 vs 1.3)
    assert!(sh[0][1] - sh[2][1] > 1.5, "{:?} vs {:?}", sh[0], sh[2]);
}

#[test]
fn sandhi_and_neutral_tones_reach_the_vowels() {
    // a third tone before a third is said as a second (nǐhǎo: ni2 hao3); xièxie's second is neutral
    let tones = |text: &str| -> Vec<u8> { phrases(text).iter().flat_map(|p| p.segments.iter().filter_map(|s| s.tone)).collect() };
    assert_eq!(tones("nǐhǎo"), [2, 3]);
    assert_eq!(tones("xièxie"), [4, 5]);
    // full tones are stressed, the neutral one is not (it is shorter)
    let stress: Vec<Option<u8>> = phrases("xièxie").iter().flat_map(|p| p.segments.iter().filter(|s| s.tone.is_some()).map(|s| s.stress)).collect();
    assert_eq!(stress, [Some(1), Some(0)]);
    // a syllable is a word: one word per syllable, and ？ makes a question
    let p = phrases("nǐhǎo ma5？");
    assert_eq!(p[0].words, ["nǐ", "hǎo", "ma5"]);
    assert_eq!(p[0].intonation, chimera::phonetics::Intonation::Question);
}
