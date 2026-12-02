//! Devanagari lyrics → sung syllables, read as Hindi by spelling rules, with no dictionary.
//!
//! - **Letters:** a consonant carries the inherent vowel अ unless a matra or a halant (्) follows.
//!   Nukta letters (क़ ख़ ग़ ज़ फ़ ड़ ढ़) are read precomposed or as a letter and its nukta.
//! - **Schwa deletion:** the inherent vowel is dropped at the end of a word (कमल is ka-mal) unless
//!   the word has no other vowel (न) or ends in a cluster that can't close a syllable (मित्र,
//!   सत्य), and inside a word between single consonants with a vowel on each side, scanning from
//!   the end (लड़का is laṛ-kā, समझना sa-majh-nā).
//! - **ऽ (avagraha) is the singer's mark:** after a consonant it keeps the vowel the rule above
//!   would drop (प्यारऽ is pyā-ra, as a song often needs), and after a vowel it holds that vowel
//!   on one more note.
//! - **The four stops:** voiceless unaspirated (प) says `aspirated: false`, aspirated (फ) says
//!   `aspirated: true` with a long `vot`, voiced (ब) says nothing, and breathy-voiced (भ) says
//!   `breathy: true`. त थ द ध are dental and ट ठ ड ढ retroflex.
//! - **Nasals:** chandrabindu (ँ) nasalises its vowel. Anusvara (ं) is the nasal of the stop after
//!   it (अंग has ŋ, हिंदी n); after a long vowel it nasalises the vowel, and the nasal consonant is
//!   only said before a voiced stop (चांदी; साँप and आंख have none); at the end of a word or before
//!   any other sound it nasalises the vowel (मैं, हंस).
//! - **व is two sounds:** at the start of a word a long [v] (200 ms), elsewhere a short, close
//!   approximant [ʋ̝] (70 ms). A Hindi speaker's recording had 160-240 ms, 15-20 dB under the vowel,
//!   at the start of वन वार वीर, and 60-80 ms with a 4-5 dB dip inside सावन जीवन; with the plain [ʋ]
//!   (30 ms, 3 dB under) the listener heard no व before अ at all.
//! - **च छ ज झ are [tɕ] [dʑ]**, made further forward than English's [tʃ] [dʒ] with the lips flat,
//!   and short.
//! - **र is a short roll**, two strikes about 33 ms apart (two trill segments, `RA`), in every
//!   position: the engine's single tap was too heavy, and its trill too slow to land after आ.
//! - **यह and वह** are "ye" and "vo", as they are said.
//! - **अ before ह** is [ɛ] when ह closes the syllable or the next vowel is also अ (कहना, शहर).
//!
//! Syllables: a single consonant between vowels starts the next syllable; of two, the first closes
//! the syllable before; of three or more, a stop or fricative with य र ल व after it starts the
//! next one together (मंत्री is man-trī).

use super::syllables::FrontEnd;
use super::{Segment, Syllable};

const HALANT: char = '\u{94D}';
const NUKTA: char = '\u{93C}';
const ANUSVARA: char = '\u{902}';
const CHANDRABINDU: char = '\u{901}';
const VISARGA: char = '\u{903}';
const AVAGRAHA: char = '\u{93D}';

/// Aspiration time of ख छ ठ थ फ (s): a Hindi listener chose it over 50 and 80 ms.
const VOT: f64 = 0.115;

/// How long व is held at the start of a word (s), where it is [v].
const INITIAL_V: f64 = 0.2;

/// How long व is held anywhere else (s), where it is [ʋ̝].
const MEDIAL_V: f64 = 0.07;

/// How long ज and झ are (s): the alveolo-palatal [dʑ], lips flat, with a short release. A Hindi
/// listener chose it over English's rounded [dʒ] and over [dʑ] at its own 120 ms.
const JA: f64 = 0.075;

/// र as two trills (s each): strikes about 33 ms apart, two of them landing after any vowel. The
/// engine's tap [ɾ] stopped the voice for ~80 ms (a Hindi speaker's र dips it 3-6 dB for 20-40
/// ms), and one trill strikes every 50 ms and lands none after आ: the tongue is still rising.
/// A Hindi listener chose this over three and four strikes, and over a single soft tap.
const RA: [f64; 2] = [0.033, 0.066];

/// How long च and छ are (s): [tɕ] like ज, lips flat, with a short release. A Hindi listener chose
/// it over English's rounded [tʃ] and over [tɕ] at its own 140 ms.
const CHA: f64 = 0.09;

/// The vowel of अ and of the inherent vowel.
const SCHWA: &str = "ʌ";

pub struct Hindi;

/// A Devanagari letter or sign a Hindi word is written with (not the danda or the digits).
pub fn is_devanagari(c: char) -> bool {
    ('\u{900}'..='\u{963}').contains(&c) || ('\u{971}'..='\u{97F}').contains(&c)
}

/// How a consonant is voiced and released.
#[derive(Clone, Copy, PartialEq)]
enum Kind {
    /// voiceless unaspirated stop or affricate
    Plain,
    /// voiceless aspirated
    Aspirated,
    /// voiced stop or affricate
    Voiced,
    /// breathy-voiced
    Breathy,
    /// anything else (nasals, liquids, glides, fricatives)
    Other,
}

/// A consonant letter's sound. `place` is the nasal an anusvara before it becomes.
fn consonant(c: char, nukta: bool) -> Option<(&'static str, Kind)> {
    use Kind::*;
    Some(match (c, nukta) {
        ('क', true) | ('\u{958}', _) => ("q", Plain),
        ('ख', true) | ('\u{959}', _) => ("x", Other),
        ('ग', true) | ('\u{95A}', _) => ("ɣ", Other),
        ('ज', true) | ('\u{95B}', _) => ("z", Other),
        ('ड', true) | ('\u{95C}', _) => ("ɽ", Other),
        ('ढ', true) | ('\u{95D}', _) => ("ɽ", Breathy),
        ('फ', true) | ('\u{95E}', _) => ("f", Other),
        ('क', _) => ("k", Plain),
        ('ख', _) => ("k", Aspirated),
        ('ग', _) => ("g", Voiced),
        ('घ', _) => ("g", Breathy),
        ('ङ', _) => ("ŋ", Other),
        ('च', _) => ("tɕ", Plain),
        ('छ', _) => ("tɕ", Aspirated),
        ('ज', _) => ("dʑ", Voiced),
        ('झ', _) => ("dʑ", Breathy),
        ('ञ', _) => ("ɲ", Other),
        ('ट', _) => ("ʈ", Plain),
        ('ठ', _) => ("ʈ", Aspirated),
        ('ड', _) => ("ɖ", Voiced),
        ('ढ', _) => ("ɖ", Breathy),
        ('ण', _) => ("ɳ", Other),
        ('त', _) => ("t̪", Plain),
        ('थ', _) => ("t̪", Aspirated),
        ('द', _) => ("d̪", Voiced),
        ('ध', _) => ("d̪", Breathy),
        ('न', _) | ('ऩ', _) => ("n", Other),
        ('प', _) => ("p", Plain),
        ('फ', _) => ("p", Aspirated),
        ('ब', _) => ("b", Voiced),
        ('भ', _) => ("b", Breathy),
        ('म', _) => ("m", Other),
        ('य', _) | ('\u{95F}', _) => ("j", Other),
        ('र', _) | ('ऱ', _) => ("ɾ", Other),
        ('ल', _) | ('ळ', _) => ("l", Other),
        ('व', _) => ("ʋ̝", Other),
        ('श', _) | ('ष', _) => ("ʃ", Other),
        ('स', _) => ("s", Other),
        ('ह', _) => ("ɦ", Other),
        _ => return None,
    })
}

/// An independent vowel letter or a matra: its vowel and whether it is long. ऋ and its matra are
/// [ɾɪ], handled where they are read.
fn vowel(c: char) -> Option<(&'static str, bool)> {
    Some(match c {
        'अ' => (SCHWA, false),
        // the back open vowel calibrated for Finnish: a Hindi listener chose it over ɑ, and ɑ over a
        'आ' | 'ा' => ("ɑ̠", true),
        'इ' | 'ि' => ("ɪ", false),
        'ई' | 'ी' => ("i", true),
        'उ' | 'ु' => ("ʊ", false),
        'ऊ' | 'ू' => ("u", true),
        'ए' | 'े' => ("e", true),
        'ऐ' | 'ै' => ("ɛ", true),
        'ओ' | 'ो' => ("o", true),
        'औ' | 'ौ' => ("ɔ", true),
        'ऍ' | 'ॅ' => ("æ", true),
        'ऑ' | 'ॉ' => ("ɔ", true),
        _ => return None,
    })
}

/// One sound of a word, with the letters it was written with.
#[derive(Clone)]
struct Ph {
    ipa: &'static str,
    kind: Kind,
    vowel: bool,
    long: bool,
    nasal: bool,
    /// an inherent vowel, which schwa deletion may drop
    inherent: bool,
    /// kept by an avagraha, or by the rules
    keep: bool,
    /// a note that holds the vowel before it (an avagraha after a vowel)
    hold: bool,
    text: String,
}

impl Ph {
    fn c(ipa: &'static str, kind: Kind, text: String) -> Ph {
        Ph { ipa, kind, vowel: false, long: false, nasal: false, inherent: false, keep: false, hold: false, text }
    }
    fn v(ipa: &'static str, long: bool, text: String) -> Ph {
        Ph { ipa, kind: Kind::Other, vowel: true, long, nasal: false, inherent: false, keep: false, hold: false, text }
    }
    fn stop(&self) -> bool {
        !self.vowel && self.kind != Kind::Other
    }
}

/// The nasal an anusvara is before this consonant (None: it nasalises the vowel instead).
fn homorganic(next: &Ph) -> Option<&'static str> {
    if next.vowel {
        return None;
    }
    Some(match next.ipa {
        "k" | "g" | "q" => "ŋ",
        "tɕ" | "dʑ" => "ɲ",
        "ʈ" | "ɖ" => "ɳ",
        "t̪" | "d̪" => "n",
        "p" | "b" | "m" => "m",
        "n" => "n",
        _ => return None,
    })
}

/// A word's letters as sounds, every inherent vowel still in place.
fn letters(word: &str) -> Vec<Ph> {
    let s: Vec<char> = word.chars().filter(|c| !matches!(c, '\u{200C}' | '\u{200D}')).collect();
    let mut out: Vec<Ph> = Vec::new();
    // anusvaras, by the index of the vowel they follow, resolved once the next sound is known
    let mut anusvara: Vec<usize> = Vec::new();
    let mut i = 0;
    while i < s.len() {
        let c = s[i];
        let nukta = s.get(i + 1) == Some(&NUKTA);
        if let Some((ipa, kind)) = consonant(c, nukta) {
            let mut text = String::from(c);
            i += 1;
            if nukta {
                text.push(NUKTA);
                i += 1;
            }
            // ज्ञ is [gj] in Hindi
            if c == 'ज' && !nukta && s.get(i) == Some(&HALANT) && s.get(i + 1) == Some(&'ञ') {
                out.push(Ph::c("g", Kind::Voiced, format!("ज{HALANT}")));
                out.push(Ph::c("j", Kind::Other, "ञ".into()));
                i += 2;
            } else {
                out.push(Ph::c(ipa, kind, text));
            }
            match s.get(i) {
                Some(&HALANT) => {
                    out.last_mut().unwrap().text.push(HALANT);
                    i += 1;
                }
                Some(&'ृ') => {
                    out.push(Ph::c("ɾ", Kind::Other, "ृ".into()));
                    out.push(Ph::v("ɪ", false, String::new()));
                    i += 1;
                }
                Some(&m) if vowel(m).is_some() && ('\u{93E}'..='\u{94C}').contains(&m) => {
                    let (ipa, long) = vowel(m).unwrap();
                    out.push(Ph::v(ipa, long, m.into()));
                    i += 1;
                }
                _ => {
                    let mut v = Ph::v(SCHWA, false, String::new());
                    v.inherent = true;
                    out.push(v);
                }
            }
            continue;
        }
        i += 1;
        match c {
            'ऋ' => {
                out.push(Ph::c("ɾ", Kind::Other, c.into()));
                out.push(Ph::v("ɪ", false, String::new()));
            }
            CHANDRABINDU => {
                if let Some(v) = out.last_mut().filter(|p| p.vowel) {
                    v.nasal = true;
                    v.text.push(c);
                }
            }
            ANUSVARA => {
                if let Some(v) = out.last_mut().filter(|p| p.vowel) {
                    v.text.push(c);
                    anusvara.push(out.len() - 1);
                }
            }
            AVAGRAHA => match out.last_mut() {
                // after a consonant's inherent vowel: keep it
                Some(v) if v.inherent && !v.keep => {
                    v.keep = true;
                    v.text.push(c);
                }
                // after a vowel: one more note on it
                Some(v) if v.vowel => {
                    let mut h = v.clone();
                    h.hold = true;
                    h.text = c.into();
                    out.push(h);
                }
                _ => {}
            },
            // a visarga is silent in Hindi words (दुःख), and so is a sign with nothing to sit on
            VISARGA => {
                if let Some(p) = out.last_mut() {
                    p.text.push(c);
                }
            }
            _ => {
                if let Some((ipa, long)) = vowel(c) {
                    out.push(Ph::v(ipa, long, c.into()));
                }
            }
        }
    }
    // anusvaras, last first so the indexes before an inserted nasal stay right
    for &k in anusvara.iter().rev() {
        let nasal = out.get(k + 1).and_then(homorganic);
        let voiced = out.get(k + 1).is_some_and(|n| matches!(n.kind, Kind::Voiced | Kind::Breathy) || n.ipa == "m" || n.ipa == "n");
        match nasal {
            Some(n) if !out[k].long => out.insert(k + 1, Ph::c(n, Kind::Other, String::new())),
            Some(n) if voiced => {
                out[k].nasal = true;
                out.insert(k + 1, Ph::c(n, Kind::Other, String::new()));
            }
            _ => out[k].nasal = true,
        }
    }
    out
}

/// Drop the inherent vowels Hindi doesn't say.
fn delete_schwas(ph: &mut Vec<Ph>) {
    let vowels = ph.iter().filter(|p| p.vowel && !p.hold).count();
    // the end of the word
    if let Some(last) = ph.last()
        && last.inherent
        && !last.keep
        && vowels > 1
    {
        let n = ph.len();
        // a final cluster ending in य र ल व can't close a syllable: its vowel stays (मित्र, सत्य)
        let cluster = n >= 3 && !ph[n - 3].vowel && matches!(ph[n - 2].ipa, "j" | "ɾ" | "l" | "ʋ̝");
        if cluster {
            ph[n - 1].keep = true;
        } else {
            ph.pop();
        }
    }
    // inside the word, from the end: V C _ C V
    let mut i = ph.len();
    while i > 0 {
        i -= 1;
        if !(ph[i].inherent && !ph[i].keep) {
            continue;
        }
        let before = i >= 2 && !ph[i - 1].vowel && ph[i - 2].vowel;
        let after = i + 2 < ph.len() && !ph[i + 1].vowel && ph[i + 2].vowel;
        if before && after {
            let text = std::mem::take(&mut ph[i].text);
            ph[i - 1].text.push_str(&text);
            ph.remove(i);
        }
    }
}

/// अ before ह is [ɛ] when ह closes the syllable (कहना, यह) or the vowel after it is अ too (शहर).
fn schwa_before_h(ph: &mut [Ph]) {
    for i in 0..ph.len() {
        if !(ph[i].vowel && ph[i].ipa == SCHWA && !ph[i].hold) || ph.get(i + 1).is_none_or(|h| h.ipa != "ɦ") {
            continue;
        }
        match ph.get(i + 2) {
            Some(v) if v.vowel && v.ipa == SCHWA && i + 3 < ph.len() => {
                ph[i].ipa = "ɛ";
                ph[i + 2].ipa = "ɛ";
            }
            Some(v) if v.vowel => {}
            _ => ph[i].ipa = "ɛ",
        }
    }
}

/// A consonant's segments: र is two short trills back to back, one segment otherwise.
fn segments(p: &Ph) -> Vec<Segment> {
    if p.ipa == "ɾ" {
        return RA.iter().map(|&d| Segment { ipa: "r".into(), dur: Some(d), ..Default::default() }).collect();
    }
    vec![segment(p)]
}

fn segment(p: &Ph) -> Segment {
    let mut s = Segment { ipa: p.ipa.into(), ..Default::default() };
    match p.kind {
        Kind::Plain => s.aspirated = Some(false),
        Kind::Aspirated => {
            s.aspirated = Some(true);
            s.vot = Some(VOT);
        }
        Kind::Breathy => s.breathy = Some(true),
        Kind::Voiced | Kind::Other => {}
    }
    if p.ipa == "ʋ̝" {
        // sung at its full length, not the 0.8 of it a sung consonant gets unsaid
        s.dur = Some(MEDIAL_V);
    }
    if p.ipa == "dʑ" {
        s.dur = Some(JA);
    }
    if p.ipa == "tɕ" {
        s.dur = Some(CHA);
    }
    if p.vowel && p.nasal {
        s.nasalized = Some(true);
    }
    s
}

/// How many of the `n` consonants between two vowels start the second syllable.
fn onset_len(cluster: &[Ph]) -> usize {
    let n = cluster.len();
    match n {
        0 | 1 => n,
        2 => 1,
        _ => {
            let glide = matches!(cluster[n - 1].ipa, "j" | "ɾ" | "l" | "ʋ̝");
            let obstruent = cluster[n - 2].stop() || matches!(cluster[n - 2].ipa, "s" | "ʃ" | "f" | "x" | "z");
            if glide && obstruent { 2 } else { 1 }
        }
    }
}

impl FrontEnd for Hindi {
    fn starts(&self, c: char) -> bool {
        is_devanagari(c)
    }
    fn continues(&self, c: char) -> bool {
        is_devanagari(c) || matches!(c, '\u{200C}' | '\u{200D}')
    }
    fn word(&self, word: &str) -> Vec<Syllable> {
        // यह and वह are said "ye" and "vo", not as they are written: a Hindi listener's choice
        // over [jɛɦ] and [vɛɦ]
        let said = |onset: &str, dur: Option<f64>, vowel: &str| {
            vec![Syllable { text: word.into(), onset: vec![Segment { ipa: onset.into(), dur, ..Default::default() }], nucleus: Segment { ipa: vowel.into(), ..Default::default() }, ..Default::default() }]
        };
        match word {
            "यह" => return said("j", None, "e"),
            "वह" => return said("v", Some(INITIAL_V), "o"),
            _ => {}
        }
        let mut ph = letters(word);
        delete_schwas(&mut ph);
        schwa_before_h(&mut ph);
        let initial_v = ph.first().is_some_and(|p| p.ipa == "ʋ̝");
        let nuclei: Vec<usize> = (0..ph.len()).filter(|&i| ph[i].vowel).collect();
        let mut out: Vec<Syllable> = Vec::new();
        for (k, &v) in nuclei.iter().enumerate() {
            // this syllable's consonants: from where the one before stopped to where the next starts
            let from = if k == 0 { 0 } else { nuclei[k - 1] + 1 + (v - nuclei[k - 1] - 1 - onset_len(&ph[nuclei[k - 1] + 1..v])) };
            let to = match nuclei.get(k + 1) {
                Some(&next) => next - onset_len(&ph[v + 1..next]),
                None => ph.len(),
            };
            let text: String = ph[from..to].iter().map(|p| p.text.as_str()).collect();
            out.push(Syllable {
                text,
                onset: ph[from..v].iter().flat_map(segments).collect(),
                nucleus: segment(&ph[v]),
                coda: ph[v + 1..to].iter().flat_map(segments).collect(),
                // an avagraha after a vowel: the vowel goes on at this note's pitch
                melisma: ph[v].hold.then_some(true),
                ..Default::default()
            });
        }
        if initial_v && let Some(v) = out.first_mut().and_then(|s| s.onset.first_mut()) {
            v.ipa = "v".into();
            v.dur = Some(INITIAL_V);
        }
        out
    }
}
