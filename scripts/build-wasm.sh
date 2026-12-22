#!/usr/bin/env bash
# Builds the DSP module and puts it where Vite picks it up.
set -euo pipefail
cd "$(dirname "$0")/.."
# Prefer rustup's cargo: distribution packages usually lack the wasm32 target.
[ -x "$HOME/.cargo/bin/cargo" ] && export PATH="$HOME/.cargo/bin:$PATH"
cargo build --quiet --release --target wasm32-unknown-unknown -p phasent-dsp-wasm
mkdir -p web/src/wasm
cp target/wasm32-unknown-unknown/release/phasent_dsp_wasm.wasm web/src/wasm/dsp.wasm
