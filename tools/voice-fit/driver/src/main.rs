//! Render Mandarin sentences with CHIMERA under settings a voice fit proposes.
//!
//! Reads one JSON job per stdin line, writes a 16-bit mono WAV per job and prints one JSON line
//! per job (`{"out":…,"seconds":…,"peak":…}`). The engine is used as it is: everything a job sets
//! is either a public input (the body mix, the source baseline, the base articulation) or a
//! rewrite of the plan's gestures before they are scheduled (pitch range, larynx offset).
//!
//! Job fields (all but `text` and `out` optional; defaults are what `chimera render mandarin`
//! does for the body):
//!   text, out, fs (16000), female 0..1, child 0..1, scale (multiplies the body's size, 1),
//!   f0 (Hz, the body's speaking f0), range (exponent on each pitch target's ratio to f0, 1),
//!   rate (speaking-rate multiplier, 1), tension, breathiness, brightness, roughness, pressure,
//!   fry (the source baseline, the engine's defaults), larynx (cm added to every larynx target
//!   and the rest position, 0), epilarynx (0..1 ring narrowing added likewise, 0).
use chimera::anatomy::human::{ArticKey, ArticPatch, BodyMix};
use chimera::control::score::ControlKey;
use chimera::math::js_round;
use chimera::phonetics::english::EnglishG2P;
use chimera::phonetics::mandarin::{MandarinLexicon, to_phrases};
use chimera::phonetics::planner::{PhraseInput, PlanOptions, plan_phrases};
use chimera::phonetics::syllables::Lang;
use chimera::voice::human_voice::{HumanVoice, SourcePatch, oversample_for};
use serde::Deserialize;
use std::io::{BufRead, Read, Write};

#[derive(Deserialize)]
struct Job {
    text: String,
    out: String,
    fs: Option<f64>,
    female: Option<f64>,
    child: Option<f64>,
    scale: Option<f64>,
    f0: Option<f64>,
    range: Option<f64>,
    rate: Option<f64>,
    tension: Option<f64>,
    breathiness: Option<f64>,
    brightness: Option<f64>,
    roughness: Option<f64>,
    pressure: Option<f64>,
    fry: Option<f64>,
    larynx: Option<f64>,
    epilarynx: Option<f64>,
}

fn gz_text(path: &str) -> String {
    let gz = std::fs::read(path).unwrap_or_else(|e| panic!("{path}: {e}"));
    let mut s = String::new();
    flate2::read::GzDecoder::new(&gz[..]).read_to_string(&mut s).unwrap();
    s
}

fn write_wav(path: &str, x: &[f32], fs: u32) -> std::io::Result<()> {
    let mut b: Vec<u8> = Vec::with_capacity(44 + 2 * x.len());
    let n = (2 * x.len()) as u32;
    b.extend_from_slice(b"RIFF");
    b.extend_from_slice(&(36 + n).to_le_bytes());
    b.extend_from_slice(b"WAVEfmt ");
    b.extend_from_slice(&16u32.to_le_bytes());
    b.extend_from_slice(&1u16.to_le_bytes());
    b.extend_from_slice(&1u16.to_le_bytes());
    b.extend_from_slice(&fs.to_le_bytes());
    b.extend_from_slice(&(fs * 2).to_le_bytes());
    b.extend_from_slice(&2u16.to_le_bytes());
    b.extend_from_slice(&16u16.to_le_bytes());
    b.extend_from_slice(b"data");
    b.extend_from_slice(&n.to_le_bytes());
    for &v in x {
        let s = (v.clamp(-1.0, 1.0) * 32767.0).round() as i16;
        b.extend_from_slice(&s.to_le_bytes());
    }
    std::fs::write(path, b)
}

fn main() {
    let repo = concat!(env!("CARGO_MANIFEST_DIR"), "/../../..");
    let mut g = EnglishG2P::new();
    g.load_dict(&gz_text(&format!("{repo}/public/data/cmudict.txt.gz")));
    let mut lex = MandarinLexicon::new();
    lex.load(&gz_text(&format!("{repo}/public/data/mandarin.txt.gz")));

    let stdout = std::io::stdout();
    for line in std::io::stdin().lock().lines() {
        let line = line.unwrap();
        if line.trim().is_empty() {
            continue;
        }
        let j: Job = match serde_json::from_str(&line) {
            Ok(j) => j,
            Err(e) => {
                writeln!(stdout.lock(), "{{\"error\":{:?}}}", e.to_string()).unwrap();
                continue;
            }
        };
        let fs = j.fs.unwrap_or(16000.0);
        let mix = BodyMix::new(j.female.unwrap_or(0.0), j.child.unwrap_or(0.0));
        // the speaking f0 `render text|mandarin` uses for each preset, blended like the body
        let f0 = j.f0.unwrap_or_else(|| mix.blend(|b| match b.as_str() { "female" => 205.0, "child" => 250.0, _ => 112.0 }));
        let mut body = mix.body();
        body.scale *= j.scale.unwrap_or(1.0);

        let phrases = to_phrases(&j.text, &g, &lex);
        let inputs: Vec<PhraseInput> = phrases
            .iter()
            .map(|p| PhraseInput { segments: p.segments.clone(), intonation: Some(p.intonation), pause: Some(p.pause) })
            .collect();
        let mut plan = plan_phrases(
            &inputs,
            &PlanOptions { body: mix, t0: 0.05, f0: Some(f0), rate: j.rate, lang: Lang::Zh, ..Default::default() },
        );
        let range = j.range.unwrap_or(1.0);
        let dl = j.larynx.unwrap_or(0.0);
        let de = j.epilarynx.unwrap_or(0.0);
        for gst in plan.gestures.iter_mut() {
            if let Some(p) = gst.targets.get(ControlKey::F0) {
                if p > 0.0 && range != 1.0 {
                    gst.targets.set(ControlKey::F0, f0 * (p / f0).powf(range));
                }
            }
            if dl != 0.0 {
                if let Some(x) = gst.targets.get(ControlKey::Artic(ArticKey::Larynx)) {
                    gst.targets.set(ControlKey::Artic(ArticKey::Larynx), x + dl);
                }
            }
            if de != 0.0 {
                if let Some(x) = gst.targets.get(ControlKey::Artic(ArticKey::Epilarynx)) {
                    gst.targets.set(ControlKey::Artic(ArticKey::Epilarynx), (x + de).clamp(0.0, 1.0));
                }
            }
        }

        let mut voice = HumanVoice::new(fs, body, oversample_for(fs));
        let mut base = ArticPatch::default();
        if dl != 0.0 {
            base.set(ArticKey::Larynx, dl);
        }
        if de != 0.0 {
            base.set(ArticKey::Epilarynx, de.clamp(0.0, 1.0));
        }
        if !base.is_empty() {
            voice.set_articulation(&base, None);
        }
        voice.set_source(&SourcePatch {
            f0: Some(f0),
            tension: j.tension,
            breathiness: j.breathiness,
            brightness: j.brightness,
            roughness: j.roughness,
            pressure: j.pressure,
            fry: j.fry,
            ..Default::default()
        });
        voice.schedule(&plan.gestures);
        let total = js_round(fs * (plan.end + 0.3)) as usize;
        let mut out = vec![0f32; total];
        for block in out.chunks_mut(128) {
            voice.render(block);
        }
        let peak = out.iter().fold(0f32, |p, v| p.max(v.abs()));
        let ok = out.iter().all(|v| v.is_finite());
        if !ok {
            out.iter_mut().for_each(|v| *v = 0.0);
        }
        write_wav(&j.out, &out, fs as u32).unwrap_or_else(|e| panic!("{}: {e}", j.out));
        writeln!(stdout.lock(), "{{\"out\":{:?},\"seconds\":{},\"peak\":{},\"finite\":{}}}", j.out, total as f64 / fs, peak, ok).unwrap();
    }
}
