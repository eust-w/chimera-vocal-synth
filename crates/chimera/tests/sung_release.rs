//! Sung release: a sung phrase that ends on a vowel or sonorant is let go by the folds (they part
//! slowly, from before the end, with the breath still on), a short final note with a shorter lead;
//! speech, an open-ended note and a phrase ending in an obstruent end as they did before.
use chimera::anatomy::human::BODY_MALE;
use chimera::control::score::{ControlKey, Gesture};
use chimera::phonetics::planner::{EXHALE_LABEL, PlanOptions, plan_utterance};
use chimera::phonetics::sing::{SongOptions, SungNote, plan_song};
use chimera::phonetics::{Intonation, Plan, Segment, Syllable};
use chimera::voice::human_voice::{HumanVoice, SourcePatch};

const FS: f64 = 48000.0;

fn syl(onset: &str, vowel: &str, coda: &[&str]) -> Syllable {
    Syllable { text: "la".into(), onset: vec![Segment::new(onset)], nucleus: Segment::new(vowel), coda: coda.iter().map(|c| Segment::new(c)).collect(), word_end: true, ..Default::default() }
}

/// a phrase of quarter notes at `bpm`, the last one `last_beats` long, sung to `last`
fn sing(bpm: f64, last_beats: f64, last: Syllable) -> Plan {
    let mut notes: Vec<SungNote> = (0..3).map(|i| SungNote { midi: 57.0 + i as f64, beats: 1.0, syl: syl("l", "a", &[]) }).collect();
    notes.push(SungNote { midi: 62.0, beats: last_beats, syl: Syllable { phrase_end: true, ..last } });
    plan_song(&notes, &SongOptions { body: "male".into(), bpm, t0: 0.5, vibrato: 0.0, ..Default::default() })
}

fn labelled<'a>(p: &'a Plan, label: &str) -> Vec<&'a Gesture> {
    p.gestures.iter().filter(|g| g.label.as_ref().is_some_and(|l| l.as_str() == label)).collect()
}

/// the gesture that parts the folds at the end of the plan, and the end of the last breath
fn ending(p: &Plan) -> (&Gesture, f64) {
    let exhale = labelled(p, EXHALE_LABEL);
    let breath = labelled(p, "breath").iter().map(|g| g.t1).fold(f64::MIN, f64::max);
    (exhale.last().copied().expect("the plan parts the folds at its end"), breath)
}

fn last_sound_end(p: &Plan) -> f64 {
    p.segments.last().unwrap().t1
}

/// how the phrase ended before: a quick parting of the folds after the breath has stopped
fn ends_as_before(p: &Plan, after: f64) {
    let (g, breath) = ending(p);
    let end = last_sound_end(p);
    assert_eq!((g.ramp_in, g.strength), (0.03, 6.0), "the old, quick parting");
    assert!((g.t0 - (end + after)).abs() < 1e-9, "the folds part {after} s after the end, not before it: {} against {}", g.t0, end);
    assert!((breath - end).abs() < 1e-9, "the breath stops with the last sound");
}

#[test]
fn a_sung_phrase_ending_on_a_vowel_is_let_go_gradually() {
    let p = sing(60.0, 1.0, syl("l", "a", &[]));
    let (g, breath) = ending(&p);
    let end = last_sound_end(&p);
    assert_eq!(g.targets.get(ControlKey::ABDUCTION), Some(0.22));
    // the folds part over 150 ms, and the parting starts 90 ms before the note's end
    assert_eq!((g.ramp_in, g.strength), (0.15, 2.0));
    assert!((g.t0 - g.ramp_in - (end - 0.09)).abs() < 1e-9, "the opening starts 90 ms before the end");
    // the breath is still on as they part
    assert!(breath > end, "the breath outlasts the last sound: {breath} against {end}");
    // a sonorant after the vowel is part of the same note
    let moon = sing(60.0, 1.0, syl("m", "u", &["n"]));
    let (g, _) = ending(&moon);
    assert_eq!((g.ramp_in, g.strength), (0.15, 2.0));
}

/// the level (dB) of a plan's sound between two times
fn level(x: &[f32], a: f64, b: f64) -> f64 {
    let (i, j) = ((a * FS) as usize, (b * FS) as usize);
    10.0 * (x[i..j].iter().map(|v| (*v as f64).powi(2)).sum::<f64>() / (j - i) as f64 + 1e-12).log10()
}

fn render(p: &Plan) -> Vec<f32> {
    let mut v = HumanVoice::new(FS, BODY_MALE, 2);
    v.set_source(&SourcePatch::f0(220.0));
    v.schedule(&p.gestures);
    let mut x = vec![0.0f32; (FS * (p.end + 0.3)) as usize];
    for chunk in x.chunks_mut(128) {
        v.render(chunk);
    }
    x
}

#[test]
fn comma_separated_sixteenths_keep_their_level() {
    let options = SongOptions { body: "male".into(), bpm: 120.0, t0: 0.3, vibrato: 35.0, ..Default::default() };
    let mut notes: Vec<_> = [57.0, 59.0, 60.0, 62.0, 64.0, 62.0, 60.0, 57.0].into_iter()
        .map(|midi| SungNote { midi, beats: 0.25, syl: syl("l", "ɑ", &[]) }).collect();
    let plain = render(&plan_song(&notes, &options));
    for note in &mut notes[..7] {
        note.syl.phrase_end = true;
    }
    let separated = render(&plan_song(&notes, &options));
    for i in 1..notes.len() {
        let start = options.t0 + i as f64 * 0.125;
        let drop = level(&plain, start, start + 0.125) - level(&separated, start, start + 0.125);
        assert!(drop < 6.0, "note {} loses {drop:.1} dB after a comma", i + 1);
    }
}

#[test]
fn an_internal_release_uses_the_gap_before_the_next_sound() {
    let first = SungNote { midi: 57.0, beats: 2.0, syl: Syllable { phrase_end: true, ..syl("l", "ɑ", &[]) } };
    let mut next = SungNote { midi: 60.0, beats: 1.0, syl: Syllable { onset: vec![], ..syl("l", "ɑ", &[]) } };
    let options = SongOptions { bpm: 120.0, t0: 0.3, ..Default::default() };
    let gap = plan_song(&[first.clone(), next.clone()], &options);
    let releases = labelled(&gap, EXHALE_LABEL);
    assert_eq!(releases.len(), 2, "a bare vowel leaves room for a release at the comma");
    assert!(releases[0].ramp_out > 0.0 && releases[0].end() <= gap.segments[2].t0 + 1e-9);

    // The vowel is on the same beat, but its long consonant starts before the folds can part.
    next.syl.onset = vec![Segment { dur: Some(0.15), ..Segment::new("m") }];
    let joined = plan_song(&[first, next], &options);
    assert_eq!(labelled(&joined, EXHALE_LABEL).len(), 1, "only the song's final release fits");
    let (a, b) = (ending(&joined).0, ending(&gap).0);
    assert!((a.t0 - b.t0).abs() < 1e-9 && (a.t1 - b.t1).abs() < 1e-9);
    assert_eq!((a.ramp_in, a.ramp_out, a.strength), (b.ramp_in, b.ramp_out, b.strength));
}

#[test]
fn internal_release_accounts_for_the_next_phrases_voice_lag() {
    let first = SungNote { midi: 57.0, beats: 2.0, syl: Syllable { phrase_end: true, ..syl("l", "ɑ", &[]) } };
    let mut next = SungNote { midi: 60.0, beats: 1.0, syl: syl("m", "ɑ", &[]) };
    next.syl.onset[0].dur = Some(0.035);
    let options = SongOptions { bpm: 120.0, t0: 0.3, ..Default::default() };
    let unshifted = plan_song(&[first.clone(), next.clone()], &options);
    assert_eq!(labelled(&unshifted, EXHALE_LABEL).len(), 2);

    next.syl.voice_lag = Some(0.13);
    let shifted = plan_song(&[first, next], &options);
    assert!((unshifted.segments[2].t0 - shifted.segments[2].t0 - 0.13).abs() < 1e-9);
    assert_eq!(labelled(&shifted, EXHALE_LABEL).len(), 1, "only the final release fits before the advanced onset");
}

#[test]
fn a_barely_fitting_release_does_not_dip_the_preceding_vowel() {
    // The 30% reserve just covers the 60 ms opening offset and the next sung /l/.
    let boundary = (0.06 + 0.065 * 0.8) / 0.3;
    let options = SongOptions { body: "male".into(), bpm: 60.0, t0: 0.3, ..Default::default() };
    let preceding_level = |beats| {
        let first = Syllable { onset: vec![], phrase_end: true, ..syl("l", "a", &[]) };
        let notes = [SungNote { midi: 57.0, beats, syl: first }, SungNote { midi: 60.0, beats: 0.5, syl: syl("l", "a", &[]) }];
        let x = render(&plan_song(&notes, &options));
        let next_beat = options.t0 + beats;
        level(&x, next_beat - 0.120, next_beat - 0.055)
    };
    let drop = preceding_level(boundary - 0.0002) - preceding_level(boundary + 0.0002);
    assert!(drop.abs() < 3.0, "adding 0.4 ms to the note changes its vowel by {drop:.1} dB");
}

/// where the folds start to part, against the end of the last sound (s; negative = before it)
fn parting_starts(p: &Plan) -> f64 {
    let g = ending(p).0;
    g.t0 - g.ramp_in - last_sound_end(p)
}

/// the last note's own sound: its vowel (both halves of a diphthong) and what closes it
fn last_note_length(p: &Plan) -> f64 {
    let v = p.segments.iter().rposition(|s| s.kind == "vowel").unwrap();
    last_sound_end(p) - p.segments[v].t0
}

/// the gradual release with its lead bounded by the last note: the opening starts two thirds of
/// the note before the end where that is under 90 ms, and the folds are apart 60 ms after the end
fn let_go_with_bounded_lead(p: &Plan) {
    let (g, breath) = ending(p);
    let end = last_sound_end(p);
    let lead = (last_note_length(p) * 2.0 / 3.0).min(0.09);
    assert_eq!(g.strength, 2.0, "the slow parting");
    assert!((g.t0 - (end + 0.06)).abs() < 1e-9, "the folds are apart 60 ms after the end");
    assert!((parting_starts(p) + lead).abs() < 1e-9, "the opening starts {lead:.3} s before the end: {:+.3}", parting_starts(p));
    assert!(breath > end, "the breath outlasts the last sound");
}

#[test]
fn a_short_final_note_is_let_go_and_keeps_its_level() {
    // at 200 bpm a quarter of a beat is 75 ms: the full 90 ms lead started before the note had
    // sounded and the whole note came out about 7 dB quiet and breathy. Its lead is 50 ms.
    let short = sing(200.0, 0.25, syl("l", "a", &[]));
    let_go_with_bounded_lead(&short);
    assert!(parting_starts(&short) > -last_note_length(&short), "the opening starts inside the note");
    // in sound: the short last note is within a few dB of the note before it (the lost 7 dB put it 11.6 dB under)
    let (x, n) = (render(&short), &short.segments);
    let vowels: Vec<_> = n.iter().filter(|s| s.kind == "vowel").collect();
    let (before, last) = (vowels[vowels.len() - 2], vowels[vowels.len() - 1]);
    let drop = level(&x, before.t0, before.t1) - level(&x, last.t0, last.t1);
    println!("75 ms final note: {drop:.1} dB under the note before it");
    assert!(drop < 8.0, "the short final note is {drop:.1} dB under the note before it");
}

#[test]
fn a_final_sonorant_consonant_fades_and_does_not_open_into_a_vowel() {
    // "a-men": the [n] was released at its end with the voice still sounding, and the mouth
    // opened into a short vowel ("a-men-uh"); on a sixteenth at 100 bpm that burst was 8 dB
    // louder than the [n] itself. The mouth now keeps the consonant's shape, and a nasal its
    // open port, until the folds are apart. The same for every sonorant consonant, at any length.
    for (coda, beats) in [("n", 0.25), ("n", 1.0), ("m", 0.5), ("ŋ", 0.5), ("l", 0.5), ("ɹ", 0.5)] {
        let notes = [SungNote { midi: 64.0, beats: 1.0, syl: Syllable { onset: vec![], ..syl("l", "ɑ", &[]) } }, SungNote { midi: 67.0, beats, syl: Syllable { phrase_end: true, ..syl("m", "ɛ", &[coda]) } }];
        let p = plan_song(&notes, &SongOptions { body: "male".into(), bpm: 100.0, t0: 0.3, vibrato: 0.0, ..Default::default() });
        let_go_with_bounded_lead(&p);
        let n = p.segments.last().unwrap();
        // in the plan: the consonant's own gesture outlasts it (by 60 ms less the lead its
        // release has at that place), and a nasal's port by 60 ms
        let held = labelled(&p, coda).iter().map(|g| g.t1).fold(f64::MIN, f64::max);
        assert!(held > n.t1 + 0.03, "[{coda}] is held while the folds part: {held} against {}", n.t1);
        if ["n", "m", "ŋ"].contains(&coda) {
            let velum = labelled(&p, "velum").iter().map(|g| g.t1).fold(f64::MIN, f64::max);
            assert!((velum - (n.t1 + 0.06)).abs() < 1e-9, "the port stays open until the folds are apart: {velum} against {}", n.t1);
        }
        // in sound: from the end of the consonant the level only falls. Each 10 ms step after it
        // is under the consonant's own level, and 40 ms after it the sound is 12 dB down
        let x = render(&p);
        let body = level(&x, n.t0, n.t1 - 0.01);
        for k in 0..6 {
            let after = level(&x, n.t1 + 0.01 * k as f64, n.t1 + 0.01 * (k + 1) as f64);
            println!("[{coda}] {beats} beats: {} ms after it {:+.1} dB against it", 10 * k, after - body);
            assert!(after < body + 1.0, "{} ms after [{coda}] the sound is {:+.1} dB against it", 10 * k, after - body);
        }
        assert!(level(&x, n.t1 + 0.04, n.t1 + 0.07) < body - 12.0, "the sound has not faded 40 ms after [{coda}]");
    }
}

#[test]
fn the_lead_grows_with_the_last_note_without_a_step() {
    // sweeping the last note's length: the lead is two thirds of the note up to 90 ms (a note of
    // 135 ms), and there is no length at which the ending changes character
    let (mut bounded, mut full, mut before) = (0, 0, f64::NAN);
    for step in 0..40 {
        let p = sing(120.0, 0.1 + 0.02 * step as f64, syl("l", "a", &[]));
        let_go_with_bounded_lead(&p);
        let lead = -parting_starts(&p);
        assert!(before.is_nan() || (lead >= before - 1e-9 && lead - before < 0.02), "a last note of {:.0} ms: lead {lead:.3} after {before:.3}", last_note_length(&p) * 1000.0);
        before = lead;
        if lead < 0.09 - 1e-9 { bounded += 1 } else { full += 1 }
    }
    assert!(bounded > 3 && full > 5, "the sweep crosses 135 ms: {bounded} under, {full} over");
}

#[test]
fn the_note_before_gives_a_short_last_note_no_room() {
    let note = |midi: f64, beats: f64, s: Syllable| SungNote { midi, beats, syl: s };
    let song = |notes: &[SungNote]| plan_song(notes, &SongOptions { body: "male".into(), bpm: 200.0, t0: 0.5, vibrato: 0.0, ..Default::default() });
    let end = |s: Syllable| Syllable { phrase_end: true, ..s };
    let short_lead = |p: &Plan| {
        let (g, _) = ending(p);
        assert_eq!(g.strength, 2.0, "the slow parting");
        assert!(g.ramp_in < 0.15 - 1e-9, "the lead is bounded by the short last note: {}", g.ramp_in);
    };
    // a melisma: one syllable held over three notes, the last of them 75 ms
    let held = Syllable { melisma: Some(true), ..syl("l", "a", &[]) };
    let melisma = song(&[note(57.0, 2.0, syl("l", "a", &[])), note(59.0, 2.0, held.clone()), note(60.0, 0.25, end(held))]);
    short_lead(&melisma);
    // a hiatus: the last syllable has no consonant before its vowel ("di-a")
    let bare = Syllable { onset: vec![], ..syl("l", "a", &[]) };
    let hiatus = song(&[note(57.0, 2.0, syl("d", "i", &[])), note(59.0, 0.25, end(bare))]);
    short_lead(&hiatus);
    // a diphthong is one note: both of its halves count, and a long one gets the full lead
    let eye = song(&[note(57.0, 2.0, syl("l", "a", &[])), note(59.0, 2.0, end(syl("m", "aɪ", &[])))]);
    assert_eq!(ending(&eye).0.ramp_in, 0.15);
    // a sonorant after an obstruent ("prism"): the room is the [m] alone, short here
    let prism = song(&[note(57.0, 2.0, end(syl("p", "ɪ", &["z", "m"])))]);
    short_lead(&prism);
}

#[test]
fn speech_open_ended_notes_and_obstruent_endings_plan_as_before() {
    // sung, ending in an obstruent: released into silence 15 ms after the end
    ends_as_before(&sing(60.0, 1.0, syl("k", "a", &["t"])), 0.015);
    // speech ending on a vowel: the quick parting once the pressure has fallen
    let segs = [Segment::new("l"), Segment::new("a")];
    let speech = plan_utterance(&segs, &PlanOptions { body: "male".into(), ..Default::default() });
    ends_as_before(&speech, 0.045);
    // an open-ended note (held until its key is released) is not ended by the plan at all
    let held = plan_utterance(&segs, &PlanOptions { body: "male".into(), f0: Some(220.0), intonation: Some(Intonation::Flat), open_end: Some(true), ..Default::default() });
    assert!(labelled(&held, EXHALE_LABEL).is_empty());
}
