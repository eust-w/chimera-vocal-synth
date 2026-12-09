//! Mandarin's retroflex sibilants (沙 书 说: ʂ, and Russian ш ж) are apical postalveolars, the tip
//! raised behind the ridge at ʃ's place, not curled back to the palate (Ladefoged & Wu 1984).
use chimera::anatomy::human::BODY_MALE;
use chimera::phonetics::mandarin::pinyin_syllable;
use chimera::phonetics::sing::{SongOptions, SungNote, plan_song};
use chimera::voice::human_voice::{HumanVoice, SourcePatch, oversample_for};

const FS: f64 = 48000.0;

/// RMS level (dB) of the middle 60 % of the onset `cons` against the same of its vowel, in the
/// pinyin syllable `py` sung by the male voice for one beat at 90 bpm
fn level_re_vowel(py: &str, cons: &str) -> f64 {
    let syl = pinyin_syllable(py, py).unwrap();
    let plan = plan_song(&[SungNote { midi: 50.0, beats: 1.0, syl }], &SongOptions { body: "male".into(), bpm: 90.0, t0: 0.5, vibrato: 0.0, ..Default::default() });
    let mut v = HumanVoice::new(FS, BODY_MALE, oversample_for(FS));
    v.set_source(&SourcePatch::f0(110.0));
    v.schedule(&plan.gestures);
    let mut out = vec![0f32; (FS * 1.4) as usize];
    v.render(&mut out);
    let db = |t0: f64, t1: f64| {
        let (a, b) = (((t0 + 0.2 * (t1 - t0)) * FS) as usize, ((t1 - 0.2 * (t1 - t0)) * FS) as usize);
        10.0 * (out[a..b].iter().map(|x| (*x as f64).powi(2)).sum::<f64>() / (b - a) as f64).log10()
    };
    let i = plan.segments.iter().position(|s| s.ipa == cons).unwrap();
    let (c, vw) = (&plan.segments[i], &plan.segments[i + 1]);
    db(c.t0, c.t1) - db(vw.t0, vw.t1)
}

/// 沙 and 书 were heard as 发 and 夫: the retroflex fricative's tip sat 3.5 cm behind the teeth,
/// where the teeth (obstacle) source fades, and before u the lips closed to its own channel's
/// area. Real speakers' [ʂ] is at least as loud as [s]; the test allows ours 2 dB less (male, sung).
#[test]
fn sh_is_as_loud_as_s() {
    for (sh, s) in [("sha1", "sa1"), ("shu1", "su1")] {
        let (a, b) = (level_re_vowel(sh, "ʂ"), level_re_vowel(s, "s"));
        eprintln!("{sh} ʂ {a:.1} dB, {s} s {b:.1} dB");
        assert!(a > b - 2.0, "{sh} ʂ {a:.1} dB against {s} s {b:.1} dB (re the vowel)");
    }
}
