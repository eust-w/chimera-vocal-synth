"""Fit CHIMERA's voice settings to one speaker by analysis-by-synthesis (no training).

    ~/.cache/chimera-voice-fit/.venv/bin/python -I tools/voice-fit/fit.py --speaker D8

Takes N of the speaker's THCHS-30 utterances (about 50 s) as "the recording", renders the same
sentences with CHIMERA (tools/voice-fit/driver) and searches the settings with CMA-ES to minimise
a judge: the measured features (vf.feature_distance) plus the ECAPA speaker-embedding distance.
Reports the embedding similarity before (the body preset's defaults) and after, against a ceiling
(the same speaker's other recordings) and a floor (other THCHS-30 speakers).

Writes out/voice-fit/<speaker>/: result.json, before.wav, after.wav, target.wav (one sentence each;
out/ is gitignored: nothing from THCHS-30 is committed).
"""
from __future__ import annotations

import argparse
import glob
import json
import shutil
import sys
import time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import numpy as np  # noqa: E402
import soundfile as sf  # noqa: E402

import vf  # noqa: E402

DATA = Path.home() / "datasets/thchs30/data_thchs30/data"
SCRATCH = Path("/tmp/vf")
GAP = np.zeros(int(0.25 * vf.FS))

# the searched settings: name, low, high (the search runs on 0..1 between them)
SPACE = [
    ("female", 0.0, 1.0),
    ("child", 0.0, 1.0),
    ("scale", 0.85, 1.15),
    ("f0", 60.0, 340.0),
    ("range", 0.4, 2.2),
    ("tension", 0.0, 1.0),
    ("breathiness", 0.0, 0.8),
    ("brightness", 0.0, 1.0),
    ("roughness", 0.0, 0.6),
    ("pressure", 4.0, 14.0),
    ("larynx", -1.0, 1.0),
    ("epilarynx", 0.0, 0.6),
]
LOG = {"f0"}


def to_params(u: np.ndarray) -> dict:
    p = {}
    for (k, lo, hi), v in zip(SPACE, np.clip(u, 0, 1)):
        p[k] = float(lo * (hi / lo) ** v) if k in LOG else float(lo + (hi - lo) * v)
    return p


def to_unit(p: dict) -> np.ndarray:
    u = []
    for k, lo, hi in SPACE:
        v = p[k]
        u.append(np.log(v / lo) / np.log(hi / lo) if k in LOG else (v - lo) / (hi - lo))
    return np.clip(np.array(u), 0, 1)


def utterances(speaker: str) -> list[tuple[Path, str]]:
    out = []
    for w in sorted(glob.glob(str(DATA / f"{speaker}_*.wav")), key=lambda s: int(Path(s).stem.split("_")[1])):
        trn = Path(w + ".trn").read_text(encoding="utf-8").splitlines()[0]
        out.append((Path(w), "".join(trn.split()) + "。"))
    return out


def concat(xs):
    parts = []
    for x in xs:
        parts += [x, GAP]
    return np.concatenate(parts[:-1])


def recording(paths) -> np.ndarray:
    return concat([vf.trim(vf.load(p)) for p in paths])


def _measure_file_list(paths):
    x = concat([vf.trim(vf.load(p)) for p in paths])
    return x, vf.measure(x)


def render_sets(params: list[dict], texts: list[str], tag: str, rate: float):
    """Render each parameter set over all texts; returns per set the wav paths."""
    jobs, paths = [], []
    for i, p in enumerate(params):
        ps = []
        for j, t in enumerate(texts):
            out = SCRATCH / f"{tag}_{i}_{j}.wav"
            jobs.append({"text": t, "out": str(out), "rate": rate, **p})
            ps.append(out)
        paths.append(ps)
    res = vf.render(jobs, workers=8)
    bad = {r["out"] for r in res if not r.get("finite", True)}
    return paths, bad


class Judge:
    def __init__(self, target_x, target_m, w_feat=0.1, w_emb=10.0):
        self.e = vf.embed(target_x)
        self.m = target_m
        self.w_feat, self.w_emb = w_feat, w_emb

    def score(self, x, m):
        d, terms = vf.feature_distance(m, self.m)
        self.last = vf.embed(x)
        c = vf.cos(self.last, self.e)
        return self.w_feat * d + self.w_emb * (1 - c), d, c, terms


def evaluate(judge, pool, params, texts, tag, rate):
    paths, bad = render_sets(params, texts, tag, rate)
    measured = list(pool.map(_measure_file_list, paths))
    out = []
    for ps, (x, m) in zip(paths, measured):
        if any(str(p) in bad for p in ps) or not m.get("ok"):
            out.append((1e3, 1e3, 0.0, {}, m))
        else:
            out.append((*judge.score(x, m), m))
        for p in ps:
            p.unlink(missing_ok=True)
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--speaker", required=True)
    ap.add_argument("--n", type=int, default=6, help="target utterances (THCHS-30's run 7-10 s each)")
    ap.add_argument("--gens", type=int, default=30)
    ap.add_argument("--pop", type=int, default=12)
    ap.add_argument("--seed", type=int, default=1)
    a = ap.parse_args()
    import cma

    global SCRATCH
    SCRATCH = SCRATCH / a.speaker
    SCRATCH.mkdir(parents=True, exist_ok=True)
    outdir = vf.REPO / "out/voice-fit" / a.speaker
    outdir.mkdir(parents=True, exist_ok=True)
    utts = utterances(a.speaker)
    target, rest = utts[: a.n], utts[a.n:]
    texts = [t for _, t in target]
    t0 = time.time()
    tx = recording([p for p, _ in target])
    tm = vf.measure(tx)
    judge = Judge(tx, tm)
    print(f"{a.speaker}: target {len(tx) / vf.FS:.1f} s, f0 {tm['f0_median']:.0f} Hz, "
          f"vtl {tm['vtl_cm']:.1f} cm, H1-H2 {tm['h1h2_db']:.1f} dB, CPP {tm['cpp_db']:.1f}", flush=True)

    # ceiling: three disjoint groups of the speaker's other sentences, same count
    ceil = []
    for g in range(3):
        grp = rest[g * a.n:(g + 1) * a.n]
        if len(grp) == a.n:
            ceil.append(vf.cos(vf.embed(recording([p for p, _ in grp])), judge.e))
    # floor: the other aligned THCHS-30 test speakers, same count of sentences
    floor, embs = {}, {a.speaker: judge.e}
    for s in ["D11", "D12", "D13", "D21", "D31", "D32", "D4", "D6", "D7", "D8"]:
        if s != a.speaker:
            embs[s] = vf.embed(recording([p for p, _ in utterances(s)[: a.n]]))
            floor[s] = vf.cos(embs[s], judge.e)
    print(f"ceiling (same speaker, other sentences) {np.mean(ceil):.3f} {np.round(ceil, 3).tolist()}; "
          f"floor (other speakers) mean {np.mean(list(floor.values())):.3f} max {max(floor.values()):.3f}", flush=True)

    pool = ProcessPoolExecutor(8)
    # before: the body presets with the engine's defaults, as `chimera render mandarin` says them
    presets = {"male": {"female": 0.0, "child": 0.0}, "female": {"female": 1.0, "child": 0.0},
               "child": {"female": 0.0, "child": 1.0}}
    pre = evaluate(judge, pool, list(presets.values()), texts, "pre", 1.0)
    before = {k: {"loss": r[0], "feat": r[1], "cos": r[2], "measure": r[4]} for k, r in zip(presets, pre)}
    for k, b in before.items():
        print(f"before {k:6s}: cos {b['cos']:.3f}  feat {b['feat']:.1f}", flush=True)
    sexed = "female" if tm["f0_median"] > 170 else "male"
    # speaking rate: match the trimmed speech time of the sex-matched preset to the target's
    pre_s = before[sexed]["measure"]["voiced_s"]
    rate = float(np.clip(pre_s / tm["voiced_s"], 0.6, 1.6))
    print(f"rate {rate:.2f} (voiced {pre_s:.1f} s rendered vs {tm['voiced_s']:.1f} s target)", flush=True)

    init = {**presets[sexed], "scale": 1.0, "f0": float(np.clip(tm["f0_median"], 61, 339)), "range": 1.0,
            "tension": 0.5, "breathiness": 0.15, "brightness": 0.25, "roughness": 0.1, "pressure": 7.2,
            "larynx": 0.0, "epilarynx": 0.0}
    es = cma.CMAEvolutionStrategy(to_unit(init), 0.2, {"bounds": [0, 1], "popsize": a.pop, "seed": a.seed,
                                                       "maxiter": a.gens, "verbose": -9})
    best = (np.inf, None, None)
    history = []
    gen = 0
    while not es.stop():
        U = es.ask()
        P = [to_params(u) for u in U]
        R = evaluate(judge, pool, P, texts, f"g{gen}", rate)
        es.tell(U, [r[0] for r in R])
        k = int(np.argmin([r[0] for r in R]))
        if R[k][0] < best[0]:
            best = (R[k][0], P[k], R[k])
        history.append({"gen": gen, "best_loss": best[0], "gen_best_cos": R[k][2], "gen_best_feat": R[k][1]})
        print(f"gen {gen:2d}: loss {R[k][0]:.3f} cos {R[k][2]:.3f} feat {R[k][1]:.1f} | best {best[0]:.3f} "
              f"({time.time() - t0:.0f} s)", flush=True)
        gen += 1

    loss, bp, br = best
    after = {"loss": br[0], "feat": br[1], "cos": br[2], "terms": br[3], "measure": br[4]}
    print("fitted:", json.dumps({k: round(v, 3) for k, v in bp.items()}), flush=True)
    print(f"after: cos {after['cos']:.3f}  feat {after['feat']:.1f}  terms "
          + " ".join(f"{k} {v:.2f}" for k, v in after["terms"].items()), flush=True)

    # identification: which of the ten speakers does each render sound most like?
    def rank(params, r):
        ps, _ = render_sets([params], texts, "rank", r)
        x = concat([vf.trim(vf.load(p)) for p in ps[0]])
        for p in ps[0]:
            p.unlink(missing_ok=True)
        e = vf.embed(x)
        sims = sorted(((vf.cos(e, v), k) for k, v in embs.items()), reverse=True)
        return 1 + [k for _, k in sims].index(a.speaker), [(k, round(c, 3)) for c, k in sims]
    rank_before, sims_before = rank(presets[sexed], 1.0)
    rank_after, sims_after = rank(bp, rate)
    print(f"target's rank among {len(embs)} speakers: before {rank_before}, after {rank_after}; after: {sims_after}", flush=True)

    # listening files: the first sentence, target / before / after
    sf.write(outdir / "target.wav", vf.trim(vf.load(target[0][0])), vf.FS)
    for name, p, r in (("before", presets[sexed], 1.0), ("after", bp, rate)):
        vf.render([{"text": texts[0], "out": str(outdir / f"{name}.wav"), "rate": r, **p}], workers=1)
    # an unseen sentence with the fitted voice: does the fit carry over to new text?
    held = rest[3 * a.n:3 * a.n + a.n]
    hx = recording([p for p, _ in held])
    he = vf.embed(hx)
    hp, _ = render_sets([bp, presets[sexed]], [t for _, t in held], "held", rate)
    hcos = []
    for ps in hp:
        x = concat([vf.trim(vf.load(p)) for p in ps])
        hcos.append(vf.cos(vf.embed(x), he))
        for p in ps:
            p.unlink(missing_ok=True)
    print(f"held-out sentences: fitted cos {hcos[0]:.3f}, preset cos {hcos[1]:.3f}", flush=True)

    res = {
        "speaker": a.speaker, "n_target": a.n, "target_seconds": len(tx) / vf.FS, "target": tm,
        "ceiling_cos": ceil, "floor_cos": floor, "sex_preset": sexed, "rate": rate,
        "before": before, "fitted_params": bp, "after": after, "history": history,
        "rank_before": rank_before, "rank_after": rank_after, "sims_before": sims_before, "sims_after": sims_after,
        "held_out": {"fitted_cos": hcos[0], "preset_cos": hcos[1]},
        "evals": len(history) * a.pop, "seconds": time.time() - t0,
    }
    (outdir / "result.json").write_text(json.dumps(res, indent=1, ensure_ascii=False))
    pool.shutdown()
    shutil.rmtree(SCRATCH, ignore_errors=True)
    print(f"wrote {outdir}  ({time.time() - t0:.0f} s)")


if __name__ == "__main__":
    main()
