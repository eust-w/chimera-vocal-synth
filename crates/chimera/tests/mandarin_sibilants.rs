//! Mandarin's three sibilants by where their hiss is: s (撒) highest, x (虾, and the release of j
//! q) in the middle, sh (沙) lowest. Svantesson (1986), averaged in Chang et al., "A Tale of Five
//! Fricatives" (UC Berkeley PhonLab Annual Report, 2013): spectral centroids s 6.0, ɕ 5.4, ʂ 3.6
//! kHz. With its tongue tip at TtX 5.85, between sh's and s's, ɕ's narrowest point sat too far back
//! and the cavity in front of it was too long: its centroid was 3.5 kHz (male) and 4.0 (female),
//! next to sh's 2.9-3.1, so x hissed like sh, a thick-tongued Mandarin. At 6.4 it is 5.1 and 5.3.
//! j and q release into ɕ, so their frication moves with it.
use chimera::anatomy::human::{BODY_FEMALE, BODY_MALE, HumanBody};
use chimera::phonetics::mandarin::pinyin_syllable;
use chimera::phonetics::sing::{SongOptions, SungNote, plan_song};
use chimera::voice::human_voice::{HumanVoice, SourcePatch, oversample_for};

const FS: f64 = 48000.0;

/// the spectral centroid (1-11 kHz) of 40 ms of the syllable's sibilant, sung at one beat: its
/// middle, or for an affricate (`release`) the last 40 ms, its frication
fn centroid_at(py: &str, ipa: &str, name: &str, body: HumanBody, release: bool) -> f64 {
    let syl = pinyin_syllable(py, py).unwrap();
    let plan = plan_song(&[SungNote { midi: if name == "male" { 50.0 } else { 62.0 }, beats: 1.0, syl }], &SongOptions { body: name.into(), bpm: 90.0, t0: 0.5, vibrato: 0.0, ..Default::default() });
    let seg = plan.segments.iter().find(|s| s.ipa == ipa).unwrap_or_else(|| panic!("{py}: no {ipa}"));
    let mut v = HumanVoice::new(FS, body, oversample_for(FS));
    v.set_source(&SourcePatch::f0(if name == "male" { 110.0 } else { 220.0 }));
    v.schedule(&plan.gestures);
    let mut out = vec![0f32; (FS * (plan.end + 0.2)) as usize];
    v.render(&mut out);
    let mid = if release { seg.t1 - 0.02 } else { 0.5 * (seg.t0 + seg.t1) };
    let (a, n) = (((mid - 0.02) * FS) as usize, (0.04 * FS) as usize);
    let x: Vec<f64> = (0..n).map(|i| out[a + i] as f64 * (0.5 - 0.5 * (2.0 * std::f64::consts::PI * i as f64 / n as f64).cos())).collect();
    let (mut num, mut den) = (0.0, 0.0);
    let mut f = 1000.0;
    while f <= 11000.0 {
        let w = 2.0 * std::f64::consts::PI * f / FS;
        let (re, im) = x.iter().enumerate().fold((0.0, 0.0), |(re, im), (i, v)| (re + v * (w * i as f64).cos(), im - v * (w * i as f64).sin()));
        let p = re * re + im * im;
        num += f * p;
        den += p;
        f += 25.0;
    }
    num / den
}

fn centroid(py: &str, ipa: &str, name: &str, body: HumanBody) -> f64 {
    centroid_at(py, ipa, name, body, false)
}

#[test]
fn x_is_between_s_and_sh_where_beijing_speakers_have_it() {
    for (name, body) in [("male", BODY_MALE), ("female", BODY_FEMALE)] {
        let s = centroid("sa1", "s", name, body);
        let x = centroid("xia1", "ɕ", name, body);
        let sh = centroid("sha1", "ʂ", name, body);
        println!("{name}: s {s:.0}  ɕ {x:.0}  ʂ {sh:.0} Hz");
        // 5.4 kHz, men a little lower and women a little higher; it was 3.7 and 4.0
        assert!((4800.0..=6300.0).contains(&x), "{name}: x's centroid is {x:.0} Hz");
        assert!(x - sh > 1500.0, "{name}: x {x:.0} Hz is too close to sh {sh:.0} Hz");
        assert!(s - x > 500.0, "{name}: x {x:.0} Hz is too close to s {s:.0} Hz");
    }
}

#[test]
fn j_and_q_release_into_x_not_into_sh() {
    for (name, body) in [("male", BODY_MALE), ("female", BODY_FEMALE)] {
        let q = centroid_at("qi1", "tɕ", name, body, true);
        let j = centroid_at("ji1", "tɕ", name, body, true);
        let ch = centroid_at("chi1", "tʂ", name, body, true);
        println!("{name}: q {q:.0}  j {j:.0}  ch {ch:.0} Hz");
        for (c, v) in [("q", q), ("j", j)] {
            assert!(v > 4500.0 && v - ch > 1000.0, "{name}: {c}'s release {v:.0} Hz, ch's {ch:.0} Hz");
        }
    }
}
