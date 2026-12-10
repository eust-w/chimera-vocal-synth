"""How much of the gap is the recording channel? Re-judge a fitted voice through a rough room.

    ~/.cache/chimera-voice-fit/.venv/bin/python -I tools/voice-fit/channel.py D8 D11 D31

CHIMERA renders are dry and noiseless; THCHS-30 was read in an office into one microphone. This
adds the target's own noise floor (taken from its quietest frames, at its SNR) and a short
synthetic room (exponentially decaying noise, RT60 0.25 s, 25 % wet), then re-measures the ECAPA
similarity of the fitted voice. A large jump means the channel, not the voice, holds the gap.
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import numpy as np  # noqa: E402
from scipy.signal import fftconvolve  # noqa: E402

import fit  # noqa: E402
import vf  # noqa: E402


def noise_floor(x, hop=160):
    n = len(x) // hop
    fr = x[: n * hop].reshape(n, hop)
    e = (fr ** 2).mean(axis=1)
    q = fr[e <= np.percentile(e, 10)].ravel()
    return q, float(e.mean()), float(np.percentile(e, 10))


def room(x, rng, rt60=0.25, wet=0.25):
    n = int(rt60 * vf.FS)
    t = np.arange(n) / vf.FS
    ir = rng.standard_normal(n) * np.exp(-6.9 * t / rt60)
    ir /= np.sqrt((ir ** 2).sum())
    y = fftconvolve(x, ir)[: len(x)]
    return (1 - wet) * x + wet * y * np.sqrt((x ** 2).mean() / max((y ** 2).mean(), 1e-12))


def main():
    rng = np.random.default_rng(0)
    out = {}
    for spk in sys.argv[1:]:
        r = json.loads((vf.REPO / "out/voice-fit" / spk / "result.json").read_text())
        utts = fit.utterances(spk)[: r["n_target"]]
        tx = fit.recording([p for p, _ in utts])
        te = vf.embed(tx)
        noise, sig_e, noise_e = noise_floor(np.concatenate([vf.load(p) for p, _ in utts]))
        fit.SCRATCH = Path("/tmp/vf/channel") / spk
        fit.SCRATCH.mkdir(parents=True, exist_ok=True)
        row = {}
        for name, params, rate in (("before", {"female": 1.0 if r["sex_preset"] == "female" else 0.0, "child": 0.0}, 1.0),
                                   ("after", r["fitted_params"], r["rate"])):
            ps, _ = fit.render_sets([params], [t for _, t in utts], name, rate)
            x = fit.concat([vf.trim(vf.load(p)) for p in ps[0]])
            for p in ps[0]:
                p.unlink(missing_ok=True)
            x = x * np.sqrt(sig_e / max((x ** 2).mean(), 1e-12))  # the target's level
            nz = np.resize(rng.permutation(noise), len(x))
            dry = vf.cos(vf.embed(x), te)
            noisy = vf.cos(vf.embed(x + nz), te)
            roomy = vf.cos(vf.embed(room(x, rng) + nz), te)
            row[name] = {"dry": dry, "noise": noisy, "noise+room": roomy}
            print(f"{spk} {name:6s}: dry {dry:.3f}  +noise {noisy:.3f}  +noise+room {roomy:.3f}", flush=True)
        out[spk] = row
    (vf.REPO / "out/voice-fit/channel.json").write_text(json.dumps(out, indent=1))


if __name__ == "__main__":
    main()
