//! Mandarin speech (the Speak tab): each syllable's tone drawn as pitch, measured on the voice's
//! own output. The four tones on one syllable (mā má mǎ mà) must be four shapes: 1 high and level,
//! 2 rising, 3 low and dipping (rising again at a phrase's end), 4 falling from high.
use chimera::anatomy::human::BODY_MALE;
use chimera::phonetics::Segment;
use chimera::phonetics::english::Phrase;
use chimera::phonetics::mandarin::{MandarinLexicon, to_phrases};
use chimera::phonetics::planner::{PhraseInput, PlanOptions, plan_phrases};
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

/// Each `a` vowel's pitch (semitones from the base) at 15 %, 50 % and 90 % of it.
fn tone_shapes(text: &str) -> Vec<[f64; 3]> {
    let ph = phrases(text);
    let input: Vec<PhraseInput> = ph.iter().map(|p| PhraseInput { segments: p.segments.clone(), intonation: Some(p.intonation), pause: Some(p.pause) }).collect();
    let plan = plan_phrases(&input, &PlanOptions { body: "male".into(), t0: 0.3, f0: Some(BASE), ..Default::default() });
    let mut v = HumanVoice::new(FS, BODY_MALE, oversample_for(FS));
    v.set_source(&SourcePatch::f0(BASE));
    v.schedule(&plan.gestures);
    let mut out = vec![0f32; (FS * (plan.end + 0.3)) as usize];
    v.render(&mut out);
    plan.segments.iter().filter(|s| s.ipa == "a").map(|s| [0.15, 0.5, 0.9].map(|q| st(f0_at(&out, s.t0 + q * (s.t1 - s.t0))))).collect()
}

#[test]
fn the_four_tones_are_four_shapes() {
    let sh = tone_shapes("mā, má, mǎ, mà.");
    for (t, s) in sh.iter().enumerate() {
        println!("tone {}: {:5.1} {:5.1} {:5.1} st", t + 1, s[0], s[1], s[2]);
    }
    let [t1, t2, t3, t4] = [sh[0], sh[1], sh[2], sh[3]];
    // 1: high and level
    assert!(t1[0] > 5.0 && (t1[2] - t1[0]).abs() < 1.5, "tone 1 {t1:?}");
    // 2: rises by more than 3 semitones
    assert!(t2[2] - t2[0] > 3.0, "tone 2 {t2:?}");
    // 3: its middle is the lowest of all, below tone 1 by more than 6; at a phrase end it rises
    assert!(t1[1] - t3[1] > 6.0 && t3[1] < t2[0] && t3[2] - t3[1] > 3.0, "tone 3 {t3:?}");
    // 4: falls from high by more than 6
    assert!(t4[0] - t4[2] > 6.0 && t4[0] > 4.0, "tone 4 {t4:?}");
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

/// y- and w- are a spoken syllable's onset. Folded into the vowel (as singing keeps them), 叶 月 外
/// 物 一 ran on from the vowel before and SenseVoice heard nothing there, in 50-100 % of their
/// THCHS-30 sentences.
#[test]
fn y_and_w_start_a_spoken_syllable() {
    let ph = phrases("yè yuè wài wù yī yǒu");
    let ipa: Vec<&str> = ph.iter().flat_map(|p| p.segments.iter().map(|s| s.ipa.as_str())).collect();
    assert_eq!(ipa, ["j", "ɛ", "ɥ", "ɛ", "w", "aɪ", "w", "u̠", "j", "i", "j", "əʊ̠"]);
}

/// Spoken Mandarin runs at its own pace, slower than the duration rules give English: at their pace
/// SenseVoice misheard a third of the syllables.
#[test]
fn spoken_mandarin_takes_its_own_pace() {
    let ph = phrases("mā mā mā mā");
    let toned: Vec<Segment> = ph[0].segments.clone();
    let toneless: Vec<Segment> = toned.iter().cloned().map(|s| Segment { tone: None, ..s }).collect();
    let len = |segments: Vec<Segment>| {
        let input = [PhraseInput { segments, intonation: None, pause: None }];
        plan_phrases(&input, &PlanOptions { body: "male".into(), t0: 0.0, f0: Some(BASE), ..Default::default() }).end
    };
    let (a, b) = (len(toned), len(toneless));
    assert!(a / b > 1.08, "toned {a:.3} s, toneless {b:.3} s");
    // sung, the notes set the time
    let sung = |segments: Vec<Segment>| {
        let input = [PhraseInput { segments, intonation: None, pause: None }];
        plan_phrases(&input, &PlanOptions { body: "male".into(), t0: 0.0, f0: Some(BASE), sung: Some(true), ..Default::default() }).end
    };
    assert!((sung(ph[0].segments.clone()) / sung(ph[0].segments.iter().cloned().map(|s| Segment { tone: None, ..s }).collect()) - 1.0).abs() < 1e-9);
}
