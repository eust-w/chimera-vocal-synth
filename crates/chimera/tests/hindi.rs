//! Hindi: Devanagari read by spelling rules. Schwa deletion, the avagraha as the singer's mark,
//! the four stops, anusvara and chandrabindu, अ before ह, syllable splits, and a line sung through
//! the planner and the voice.
use chimera::anatomy::human::BODY_MALE;
use chimera::phonetics::sing::{SongOptions, SungNote, plan_song};
use chimera::phonetics::syllables::lyrics_to_syllables;
use chimera::phonetics::{Segment, Syllable};
use chimera::voice::human_voice::{HumanVoice, SourcePatch};

fn word(_: &str, _reduce: bool) -> Vec<Segment> {
    Vec::new()
}

fn syls(text: &str) -> Vec<Syllable> {
    lyrics_to_syllables(text, &word)
}

/// Each syllable as its sounds (ʰ aspirated, ʱ breathy, a tilde nasalised, ~ a held note), joined
/// by dots
fn sung(text: &str) -> String {
    let seg = |s: &Segment| format!("{}{}{}{}", s.ipa, if s.aspirated == Some(true) { "ʰ" } else { "" }, if s.breathy == Some(true) { "ʱ" } else { "" }, if s.nasalized == Some(true) { "\u{303}" } else { "" });
    let all = |v: &[Segment]| v.iter().map(seg).collect::<String>();
    syls(text).iter().map(|s| format!("{}{}{}{}", if s.melisma == Some(true) { "~" } else { "" }, all(&s.onset), seg(&s.nucleus), all(&s.coda))).collect::<Vec<_>>().join(".")
}

#[test]
fn the_inherent_vowel_is_dropped_where_hindi_drops_it() {
    assert_eq!(sung("कमल"), "kʌ.mʌl");
    assert_eq!(sung("लड़का"), "lʌɽ.kɑ̠");
    assert_eq!(sung("समझना"), "sʌ.mʌdʑʱ.nɑ̠");
    assert_eq!(sung("नमकीन"), "nʌm.kin");
    assert_eq!(sung("हरकत"), "ɦʌrr.kʌt̪");
    assert_eq!(sung("आदमी"), "ɑ̠d̪.mi");
    assert_eq!(sung("जानवर"), "dʑɑ̠n.ʋ̝ʌrr");
    // a word of one consonant keeps its vowel, and so does a final cluster that can't close
    assert_eq!(sung("न"), "nʌ");
    assert_eq!(sung("मित्र"), "mɪt̪.rrʌ");
    assert_eq!(sung("सत्य"), "sʌt̪.jʌ");
}

#[test]
fn an_avagraha_keeps_a_vowel_or_holds_one() {
    assert_eq!(sung("प्यार"), "pjɑ̠rr");
    assert_eq!(sung("प्यारऽ"), "pjɑ̠.rrʌ");
    assert_eq!(sung("आऽऽ"), "ɑ̠.~ɑ̠.~ɑ̠");
    // the held note takes the coda
    let s = syls("रातऽ");
    assert_eq!(sung("रातऽ"), "rrɑ̠.t̪ʌ");
    assert_eq!(s.len(), 2);
    let s = syls("दूऽर");
    // र is two trill strikes, both on the held note
    assert_eq!((s[0].coda.len(), s[1].coda.len(), s[1].melisma), (0, 2, Some(true)));
}

#[test]
fn the_four_stops_say_their_release() {
    assert_eq!(sung("पल फल बल भल"), "pʌl.pʰʌl.bʌl.bʱʌl");
    let s = syls("पल फल बल भल");
    let on = |i: usize| &s[i].onset[0];
    assert_eq!((on(0).aspirated, on(1).aspirated, on(2).aspirated, on(3).breathy), (Some(false), Some(true), None, Some(true)));
    assert!(on(1).vot.unwrap() > 0.05);
    // dental and retroflex are different sounds
    assert_eq!(sung("दाल डाल ताल टाल"), "d̪ɑ̠l.ɖɑ̠l.t̪ɑ̠l.ʈɑ̠l");
    assert_eq!(sung("ज़रा पढ़ना फ़िल्म"), "zʌ.rrɑ̠.pʌɽʱ.nɑ̠.fɪlm");
}

#[test]
fn va_is_a_long_v_at_the_start_of_a_word_and_a_short_approximant_inside() {
    assert_eq!(sung("वन सावन हवा स्वर नाव"), "vʌn.sɑ̠.ʋ̝ʌn.ɦʌ.ʋ̝ɑ̠.sʋ̝ʌrr.nɑ̠ʋ̝");
    let s = syls("वन सावन");
    assert_eq!(s[0].onset[0].dur, Some(0.2));
    assert_eq!(s[2].onset[0].dur, Some(0.07));
}

#[test]
fn anusvara_is_a_nasal_before_a_stop_and_a_nasal_vowel_elsewhere() {
    assert_eq!(sung("अंग"), "ʌŋg");
    assert_eq!(sung("हिंदी"), "ɦɪn.d̪i");
    assert_eq!(sung("चांदी"), "tɕɑ̠\u{303}n.d̪i");
    assert_eq!(sung("साँप आंख"), "sɑ̠\u{303}p.ɑ̠\u{303}kʰ");
    assert_eq!(sung("मैं नहीं हंस"), "mɛ\u{303}.nʌ.ɦi\u{303}.ɦʌ\u{303}s");
}

#[test]
fn schwa_before_h_is_open_e() {
    assert_eq!(sung("कहना"), "kɛɦ.nɑ̠");
    assert_eq!(sung("शहर"), "ʃɛ.ɦɛrr");
    assert_eq!(sung("पहला"), "pɛɦ.lɑ̠");
    assert_eq!(sung("महान"), "mʌ.ɦɑ̠n");
    // यह and वह are read as they are said
    assert_eq!(sung("यह वह"), "je.vo");
}

#[test]
fn clusters_split_between_syllables() {
    assert_eq!(sung("अच्छा"), "ʌtɕ.tɕʰɑ̠");
    assert_eq!(sung("मंत्री"), "mʌn.t̪rri");
    assert_eq!(sung("क्या दोस्त स्कूल"), "kjɑ̠.d̪ost̪.skul");
    assert_eq!(sung("ज्ञान कृपा दुःख"), "gjɑ̠n.krrɪ.pɑ̠.d̪ʊkʰ");
}

#[test]
fn a_line_mixes_with_other_scripts_and_ends_phrases_at_a_danda() {
    let s = syls("मछली जल की रानी है। hello");
    assert_eq!(s.iter().map(|x| x.text.as_str()).take(7).collect::<Vec<_>>(), ["मछ", "ली", "जल", "की", "रा", "नी", "है"]);
    assert!(s[6].phrase_end && s[6].word_end && !s[0].word_end);
}

#[test]
fn a_hindi_line_sings() {
    const FS: f64 = 48000.0;
    let notes: Vec<SungNote> = syls("मछली जल की रानी है, फल भल हैं").into_iter().enumerate().map(|(i, syl)| SungNote { midi: [60.0, 62.0, 64.0, 62.0][i % 4], beats: 1.0, syl }).collect();
    let plan = plan_song(&notes, &SongOptions { body: "male".into(), bpm: 100.0, t0: 0.4, vibrato: 0.0, ..Default::default() });
    let mut voice = HumanVoice::new(FS, BODY_MALE, 2);
    voice.set_source(&SourcePatch::f0(110.0));
    voice.schedule(&plan.gestures);
    let mut out = vec![0f32; (FS * (plan.end + 0.3)) as usize];
    for block in out.chunks_mut(128) {
        voice.render(block);
    }
    assert!(out.iter().all(|x| x.is_finite()), "the voice went NaN");
    assert!(out.iter().fold(0.0f32, |m, x| m.max(x.abs())) > 0.05, "silence");
}
