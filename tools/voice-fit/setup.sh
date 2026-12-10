#!/usr/bin/env bash
# One-time setup for the voice-fit prototype, in ~/.cache/chimera-voice-fit (outside the repo):
# a Python env with the measurements (numpy, scipy, Praat through parselmouth), the optimiser
# (cma) and the speaker-embedding judge (SpeechBrain's ECAPA-TDNN trained on VoxCeleb, ~80 MB,
# downloaded on first use). Offline only: nothing here is in the engine's render path.
set -euo pipefail
dir="$HOME/.cache/chimera-voice-fit"
mkdir -p "$dir"
[ -x "$dir/.venv/bin/python" ] || uv venv -q --python 3.12 "$dir/.venv"
uv pip install -q --python "$dir/.venv/bin/python" numpy==2.2.6 scipy==1.15.3 soundfile==0.13.1 \
  praat-parselmouth==0.4.6 cma==4.2.0 torch==2.7.1 torchaudio==2.7.1 speechbrain==1.0.3 huggingface_hub==0.33.0
