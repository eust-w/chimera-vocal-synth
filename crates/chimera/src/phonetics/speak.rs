//! Speak's text reader: a line split into script runs, each run read by its own reader, as Sing's
//! router (`syllables::lyrics_in`) gives each lyric word its front end.
//!
//! - Han characters are Mandarin, always.
//! - Latin words are the chosen language's (the chip: English, Turkish or Finnish), and so are
//!   numbers. A phrase whose every Latin word parses as toned pinyin is a line of pinyin
//!   ("nǐ hǎo", "Xī’ān", "ni3-hao3"), and those words are Mandarin; one other word ("Māori is
//!   spoken", "He3 is light") keeps them all with the chip, so English prose stays English.
//! - Text with no Mandarin is read by the chip's own reader, whole, as it always was.
//!
//! In a line with Mandarin, the phrases are Mandarin's (split at Chinese and Latin punctuation),
//! the Mandarin runs read by its front end with their tones (`mandarin::SpokenPhrase`), and the
//! other runs by the chip's word reader; English words keep English speech's timing and stop
//! aspiration (`Segment::english`). A new script plugs in as another kind of run.

use super::english::{EnglishG2P, Phrase, normalize_apostrophes};
use super::mandarin::{MandarinLexicon, Pinyin, SpokenPhrase, is_han, is_phrase_punct};
use super::syllables::{FrontEnd, Lang};
use super::{Intonation, Segment, finnish, turkish};

/// A stretch of a phrase and the reader it goes to.
#[derive(Debug, PartialEq)]
enum Run {
    /// Han characters, the pinyin of a line of pinyin, and the other scripts Sing's router reads
    Mandarin(String),
    /// Latin words and numbers, for the chip's reader
    Latin(String),
}

/// A letter of the Latin script, as typed (with its accents and tone marks, precomposed or
/// combining).
fn is_latin(c: char) -> bool {
    (c.is_alphabetic() && matches!(c as u32, 0x41..=0x24F | 0x1E00..=0x1EFF)) || matches!(c as u32, 0x300..=0x36F)
}

/// Whether a word of a line of pinyin is Mandarin: each hyphenated part (`ni3-hao3`) is toned pinyin,
/// as Sing's router splits and claims it.
fn is_pinyin(word: &str) -> bool {
    let mut parts = word.split('-').filter(|p| !p.is_empty()).peekable();
    parts.peek().is_some() && parts.all(|p| Pinyin.claims(p))
}

/// A text's Latin tokens, as char ranges: words (letters, with digits, apostrophes and hyphens
/// inside) and numbers.
fn latin_tokens(cs: &[char]) -> Vec<(usize, usize)> {
    let mut tokens = Vec::new();
    let mut i = 0;
    while i < cs.len() {
        if is_latin(cs[i]) || cs[i].is_ascii_digit() {
            let mut j = i + 1;
            while j < cs.len() && (is_latin(cs[j]) || cs[j].is_ascii_digit() || (matches!(cs[j], '\'' | '-') && cs.get(j + 1).is_some_and(|&c| is_latin(c) || c.is_ascii_digit()))) {
                j += 1;
            }
            tokens.push((i, j));
            i = j;
        } else {
            i += 1;
        }
    }
    tokens
}

fn is_number(cs: &[char], (a, b): (usize, usize)) -> bool {
    cs[a..b].iter().all(char::is_ascii_digit)
}

/// Whether a sentence is a line of pinyin: it has Latin words, and every one is toned pinyin.
fn is_pinyin_line(text: &str) -> bool {
    let cs: Vec<char> = text.chars().collect();
    let mut words = latin_tokens(&cs).into_iter().filter(|&t| !is_number(&cs, t)).peekable();
    words.peek().is_some() && words.all(|(a, b)| is_pinyin(&cs[a..b].iter().collect::<String>()))
}

/// A phrase's text split into runs (its curly apostrophes already straight); `pinyin_line`: its
/// sentence is a line of pinyin, so its words are Mandarin.
fn runs(text: &str, pinyin_line: bool) -> Vec<Run> {
    fn push(out: &mut Vec<Run>, latin: bool, piece: &str) {
        match (out.last_mut(), latin) {
            (Some(Run::Latin(t)), true) | (Some(Run::Mandarin(t)), false) => t.push_str(piece),
            _ => out.push(if latin { Run::Latin(piece.into()) } else { Run::Mandarin(piece.into()) }),
        }
    }
    let cs: Vec<char> = text.chars().collect();
    let tokens = latin_tokens(&cs);
    let mut out: Vec<Run> = Vec::new();
    let mut k = 0;
    let mut i = 0;
    while i < cs.len() {
        if let Some(&t) = tokens.get(k).filter(|t| t.0 == i) {
            push(&mut out, is_number(&cs, t) || !pinyin_line, &cs[t.0..t.1].iter().collect::<String>());
            i = t.1;
            k += 1;
        } else if cs[i].is_whitespace() {
            // a space belongs to the run it's in (it parts words; the readers skip it)
            let latin = matches!(out.last(), Some(Run::Latin(_)));
            push(&mut out, latin, &cs[i].to_string());
            i += 1;
        } else {
            push(&mut out, false, &cs[i].to_string());
            i += 1;
        }
    }
    out
}

/// A text's phrases, the punctuation ending each (a run of punctuation ends its phrase as one: 你好！？
/// and 你好？！ are both questions), and whether its sentence is a line of pinyin. A sentence ends
/// at 。！？.!? or a new line; its commas only part its phrases ("Māori, élan and He3." is English).
fn phrases_of(text: &str) -> Vec<(String, String, bool)> {
    let mut parts: Vec<(String, String)> = Vec::new();
    let mut part = String::new();
    let mut delim = String::new();
    for c in text.chars() {
        if is_phrase_punct(c) {
            delim.push(c);
        } else {
            if !delim.is_empty() {
                parts.push((std::mem::take(&mut part), std::mem::take(&mut delim)));
            }
            part.push(c);
        }
    }
    parts.push((part, delim));
    let mut out = Vec::new();
    let mut sentence: Vec<(String, String)> = Vec::new();
    let n = parts.len();
    for (k, (part, delim)) in parts.into_iter().enumerate() {
        let ends = k + 1 == n || delim.contains(['。', '！', '？', '.', '!', '?', '\n']);
        sentence.push((part, delim));
        if ends {
            let line = is_pinyin_line(&sentence.iter().map(|(p, _)| p.as_str()).collect::<Vec<_>>().join(" "));
            out.extend(sentence.drain(..).map(|(p, d)| (p, d, line)));
        }
    }
    out
}

/// Whether Speak reads Mandarin in `text`: Han characters, or a line of pinyin.
pub fn is_mandarin_text(text: &str) -> bool {
    text.chars().any(is_han) || phrases_of(&normalize_apostrophes(text)).iter().any(|(_, _, line)| *line)
}

/// Latin words and numbers inside a line with Mandarin, read by the chip's reader.
fn latin_words(text: &str, lang: Lang, g2p: &EnglishG2P) -> (Vec<Segment>, Vec<String>) {
    match lang {
        Lang::Tr => turkish::speak_words(text),
        Lang::Fi => finnish::speak_words(text),
        Lang::En => {
            let (mut segs, said) = g2p.speak_words(text);
            for s in &mut segs {
                s.english = true;
            }
            (segs, said)
        }
    }
}

/// Text → phrases of speech segments, each run by its reader (see the module doc). `lang` is the
/// chip, the reader of Latin words; `zh` is Mandarin's lexicon (empty: Han characters are skipped,
/// pinyin still read).
pub fn to_phrases(text: &str, lang: Lang, g2p: &EnglishG2P, zh: &MandarinLexicon) -> Vec<Phrase> {
    if !is_mandarin_text(text) {
        return match lang {
            Lang::En => g2p.to_phrases(text),
            Lang::Tr => turkish::to_phrases(text),
            Lang::Fi => finnish::to_phrases(text),
        };
    }
    let mut phrases = Vec::new();
    for (part, delim, pinyin_line) in phrases_of(&normalize_apostrophes(text)) {
        let mut phrase = SpokenPhrase::default();
        for run in runs(&part, pinyin_line) {
            match run {
                Run::Latin(t) => {
                    let (segs, said) = latin_words(&t, lang, g2p);
                    phrase.other(segs, said);
                }
                Run::Mandarin(t) => phrase.mandarin(&t, g2p, zh),
            }
        }
        let Some((segments, words)) = phrase.finish() else { continue };
        let question = delim.contains(['？', '?']);
        let pause = if delim.is_empty() || delim.contains(['。', '！', '？', '.', '!', '?', '\n']) { 0.35 } else { 0.18 };
        let intonation = if question { Intonation::Question } else { Intonation::Statement };
        phrases.push(Phrase { segments, intonation, pause, words });
    }
    phrases
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kinds(text: &str) -> Vec<String> {
        runs(text, is_pinyin_line(text))
            .into_iter()
            .map(|r| match r {
                Run::Mandarin(t) => format!("zh:{}", t.trim()),
                Run::Latin(t) => format!("la:{}", t.trim()),
            })
            .collect()
    }

    #[test]
    fn a_line_of_pinyin_is_mandarin() {
        assert_eq!(kinds("nǐ hǎo"), ["zh:nǐ hǎo"]);
        assert_eq!(kinds("Xī'ān"), ["zh:Xī'ān"]);
        assert_eq!(kinds("ni3-hao3 42"), ["zh:ni3-hao3", "la:42"]);
    }

    #[test]
    fn english_prose_keeps_its_toned_looking_words() {
        assert_eq!(kinds("Māori is spoken"), ["la:Māori is spoken"]);
        assert_eq!(kinds("He3 is light"), ["la:He3 is light"]);
        assert_eq!(kinds("with élan"), ["la:with élan"]);
        assert!(!is_mandarin_text("Māori, élan and He3."));
    }

    #[test]
    fn han_routes_and_other_latin_words_stay_with_the_chip() {
        assert_eq!(kinds("merhaba 你好 nasılsın"), ["la:merhaba", "zh:你好", "la:nasılsın"]);
        assert_eq!(kinds("hyvää 你好 päivää"), ["la:hyvää", "zh:你好", "la:päivää"]);
        assert!(is_mandarin_text("hyvää 你好 päivää"));
    }
}
