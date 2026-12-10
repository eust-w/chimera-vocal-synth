"""Voice-fit library: measure a voice, embed it, render CHIMERA through the driver.

Offline analysis only: none of this is in the engine's render path. Run with
~/.cache/chimera-voice-fit/.venv/bin/python -I (tools/voice-fit/setup.sh makes that env).
"""
from __future__ import annotations

import json
import os
import subprocess
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import parselmouth
import soundfile as sf
from scipy.signal import resample_poly

FS = 16000
REPO = Path(__file__).resolve().parents[2]
DRIVER = Path(os.environ.get("CARGO_TARGET_DIR", "/tmp/voice-fit-target")) / "release" / "voice-fit-driver"
CACHE = Path.home() / ".cache" / "chimera-voice-fit"
C_CM = 35000.0  # speed of sound in warm air, cm/s
BANDS = np.array([125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500,
                  3150, 4000, 5000, 6300], dtype=float)  # 1/3-octave centres for the LTAS


def load(path: str | Path) -> np.ndarray:
    x, fs = sf.read(str(path), dtype="float64", always_2d=False)
    if x.ndim > 1:
        x = x.mean(axis=1)
    if fs != FS:
        g = np.gcd(int(fs), FS)
        x = resample_poly(x, FS // g, int(fs) // g)
    return x


def trim(x: np.ndarray, top_db: float = 40.0, pad: float = 0.1) -> np.ndarray:
    """Cut leading/trailing silence (frames 40 dB under the loudest)."""
    hop = 160
    n = len(x) // hop
    if n < 3:
        return x
    e = 10 * np.log10(np.array([np.mean(x[i * hop:(i + 1) * hop] ** 2) for i in range(n)]) + 1e-12)
    on = np.nonzero(e > e.max() - top_db)[0]
    a = max(0, on[0] * hop - int(pad * FS))
    b = min(len(x), (on[-1] + 1) * hop + int(pad * FS))
    return x[a:b]


# ---------------------------------------------------------------- measurement

def _frames(snd: parselmouth.Sound, f0_floor: float, f0_ceil: float):
    pitch = snd.to_pitch_ac(time_step=0.01, pitch_floor=f0_floor, pitch_ceiling=f0_ceil)
    inten = snd.to_intensity(minimum_pitch=f0_floor, time_step=0.01)
    t = pitch.xs()
    f0 = pitch.selected_array["frequency"]
    db = np.array([inten.get_value(ti) or -200.0 for ti in t], dtype=float)
    db = np.nan_to_num(db, nan=-200.0)
    return t, f0, db


def _harmonic_db(x: np.ndarray, t: float, f0: float) -> tuple[float, float]:
    """H1 and H2 (dB) from a 3-period-plus Hann window's spectrum around time t."""
    n = int(max(0.04, 4.0 / f0) * FS)
    i = int(t * FS) - n // 2
    if i < 0 or i + n > len(x):
        return np.nan, np.nan
    seg = x[i:i + n] * np.hanning(n)
    nfft = 1 << 14
    spec = 20 * np.log10(np.abs(np.fft.rfft(seg, nfft)) + 1e-12)
    hz = np.arange(len(spec)) * FS / nfft

    def peak(f):
        m = (hz > f * 0.85) & (hz < f * 1.15)
        return spec[m].max() if m.any() else np.nan

    return peak(f0), peak(2 * f0)


def _cpp(x: np.ndarray, t: float) -> float:
    """Cepstral peak prominence (dB) of a 40 ms frame, quefrency 2.5-16.7 ms (60-400 Hz)."""
    n = int(0.04 * FS)
    i = int(t * FS) - n // 2
    if i < 0 or i + n > len(x):
        return np.nan
    seg = x[i:i + n] * np.hanning(n)
    nfft = 2048
    logspec = 20 * np.log10(np.abs(np.fft.rfft(seg, nfft)) + 1e-12)
    ceps = np.fft.irfft(logspec)
    q = np.arange(len(ceps)) / FS
    m = (q >= 1 / 400) & (q <= 1 / 60)
    qq, cc = q[m], ceps[m]
    k = np.argmax(cc)
    a, b = np.polyfit(qq, cc, 1)
    return float(cc[k] - (a * qq[k] + b))


def measure(x: np.ndarray, max_formant: float | None = None) -> dict:
    """The voice's features: pitch, formants and tract length, source (H1-H2, CPP, HNR), LTAS."""
    snd = parselmouth.Sound(x, sampling_frequency=FS)
    t, f0, db = _frames(snd, 60, 500)
    voiced = f0 > 0
    if voiced.sum() < 20:
        return {"ok": False}
    med = np.median(f0[voiced])
    # strong voiced frames: the vowels, mostly
    strong = voiced & (db > np.percentile(db[voiced], 40))
    # Praat's rule of thumb: formant ceiling 5000 Hz for a man, 5500 for a woman; between by pitch
    if max_formant is None:
        max_formant = float(np.clip(5000 + (med - 120) * 5, 5000, 5500))
    fm = snd.to_formant_burg(time_step=0.01, max_number_of_formants=5, maximum_formant=max_formant)
    F = np.full((len(t), 4), np.nan)
    for k, ti in enumerate(t):
        if strong[k]:
            for j in range(4):
                v = fm.get_value_at_time(j + 1, ti)
                F[k, j] = v if v and v > 0 else np.nan
    Fm = np.nanmedian(F[strong], axis=0)
    # tract length from formant dispersion: F_i = (2i-1) c / 4L, least squares over F1-F4
    odd = np.array([1, 3, 5, 7], dtype=float)
    ok = np.isfinite(Fm)
    slope = np.sum(Fm[ok] * odd[ok]) / np.sum(odd[ok] ** 2)  # F_i ≈ slope · (2i-1)
    vtl = C_CM / (4 * slope)
    idx = np.nonzero(strong)[0][::3]
    h = np.array([_harmonic_db(x, t[k], f0[k]) for k in idx])
    h1h2 = np.nanmedian(h[:, 0] - h[:, 1])
    cpp = np.nanmedian([_cpp(x, t[k]) for k in idx])
    hnr_obj = snd.to_harmonicity_cc(time_step=0.01, minimum_pitch=60)
    hv = hnr_obj.values[0]
    hnr = float(np.median(hv[hv > -100])) if np.any(hv > -100) else np.nan
    # long-term average spectrum over voiced frames, 1/3-octave bands, mean removed
    n = 512
    acc = np.zeros(n // 2 + 1)
    cnt = 0
    for k in np.nonzero(voiced)[0]:
        i = int(t[k] * FS) - n // 2
        if 0 <= i and i + n <= len(x):
            acc += np.abs(np.fft.rfft(x[i:i + n] * np.hanning(n))) ** 2
            cnt += 1
    hz = np.arange(n // 2 + 1) * FS / n
    ltas = np.array([10 * np.log10(acc[(hz >= c / 2 ** (1 / 6)) & (hz < c * 2 ** (1 / 6))].mean() / cnt + 1e-20)
                     for c in BANDS])
    ltas -= ltas.mean()
    tilt = float(np.polyfit(np.log2(BANDS[BANDS >= 500]), ltas[BANDS >= 500], 1)[0])  # dB/octave above 500 Hz
    st = 12 * np.log2(f0[voiced] / 100.0)
    return {
        "ok": True,
        "f0_median": float(med),
        "f0_st_p10": float(np.percentile(st, 10)),
        "f0_st_p90": float(np.percentile(st, 90)),
        "f0_range_st": float(np.percentile(st, 90) - np.percentile(st, 10)),
        "formants": [float(v) for v in Fm],
        "vtl_cm": float(vtl),
        "h1h2_db": float(h1h2),
        "cpp_db": float(cpp),
        "hnr_db": hnr,
        "tilt_db_oct": tilt,
        "ltas": [float(v) for v in ltas],
        "voiced_s": float(voiced.sum() * 0.01),
    }


def feature_distance(a: dict, b: dict) -> tuple[float, dict]:
    """A weighted distance between two measurements, each term ~1 at a just-clear difference."""
    if not (a.get("ok") and b.get("ok")):
        return 1e3, {}
    st = lambda u, v: 12 * np.log2(u / v)
    terms = {
        "f0": (st(a["f0_median"], b["f0_median"]) / 1.0) ** 2,  # 1 semitone
        "range": ((a["f0_range_st"] - b["f0_range_st"]) / 2.0) ** 2,
        "vtl": ((a["vtl_cm"] - b["vtl_cm"]) / 0.5) ** 2,
        "formants": float(np.nanmean([(st(p, q) / 1.0) ** 2 for p, q in zip(a["formants"], b["formants"])])),
        "h1h2": ((a["h1h2_db"] - b["h1h2_db"]) / 3.0) ** 2,
        "cpp": ((a["cpp_db"] - b["cpp_db"]) / 2.0) ** 2,
        "tilt": ((a["tilt_db_oct"] - b["tilt_db_oct"]) / 1.5) ** 2,
        "ltas": float(np.mean(((np.array(a["ltas"]) - np.array(b["ltas"])) / 3.0) ** 2)),
    }
    return float(sum(terms.values())), terms


# ---------------------------------------------------------------- speaker embedding

_ENC = None


def encoder():
    global _ENC
    if _ENC is None:
        # once downloaded, load offline: speechbrain re-checks the hub on every load, and a flaky
        # network then fails the whole fit
        if (CACHE / "spkrec-ecapa-voxceleb" / "embedding_model.ckpt").exists():
            os.environ["HF_HUB_OFFLINE"] = "1"
        import torch
        from speechbrain.inference.speaker import EncoderClassifier
        torch.set_num_threads(4)
        _ENC = EncoderClassifier.from_hparams(source="speechbrain/spkrec-ecapa-voxceleb",
                                              savedir=str(CACHE / "spkrec-ecapa-voxceleb"),
                                              run_opts={"device": "cpu"})
    return _ENC


def embed(x: np.ndarray) -> np.ndarray:
    import torch
    with torch.no_grad():
        e = encoder().encode_batch(torch.tensor(x, dtype=torch.float32)[None, :])
    e = e.squeeze().numpy()
    return e / np.linalg.norm(e)


def cos(a: np.ndarray, b: np.ndarray) -> float:
    return float(np.dot(a, b))


# ---------------------------------------------------------------- rendering

def render(jobs: list[dict], workers: int = 6) -> list[dict]:
    """Render jobs through the driver, split across `workers` processes."""
    if not DRIVER.exists():
        raise SystemExit(f"{DRIVER} missing: CARGO_TARGET_DIR=/tmp/voice-fit-target cargo build --release "
                         "--manifest-path tools/voice-fit/driver/Cargo.toml")
    chunks = [jobs[i::workers] for i in range(workers) if jobs[i::workers]]

    def run(chunk):
        p = subprocess.run([str(DRIVER)], input="\n".join(json.dumps(j, ensure_ascii=False) for j in chunk),
                           capture_output=True, text=True, check=True)
        return [json.loads(l) for l in p.stdout.splitlines() if l.strip()]

    with ThreadPoolExecutor(len(chunks)) as ex:
        res = [r for rs in ex.map(run, chunks) for r in rs]
    return res
