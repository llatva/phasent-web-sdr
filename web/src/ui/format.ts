/** 14074000 -> "14.074.000". */
export function formatHz(hz: number): string {
  return String(Math.round(hz)).padStart(4, '0').replace(/\B(?=(\d{3})+$)/g, '.');
}

/** Dial entry in kHz, or in MHz if the number is too small for kHz. */
export function parseKhz(text: string): number | undefined {
  const v = Number(text.trim().replace(',', '.'));
  if (!text.trim() || !Number.isFinite(v) || v <= 0) return undefined;
  return Math.round(v * (v < 120 ? 1e6 : 1e3));
}

/** Input level as S-units: S9 is -73 dBm and each unit is 6 dB. */
export function sUnits(dbm: number): string {
  if (dbm >= -73) {
    const over = Math.round((dbm + 73) / 5) * 5;
    return over ? `S9+${over}` : 'S9';
  }
  return `S${Math.max(0, Math.floor((dbm + 127) / 6))}`;
}

/** Tick spacing that leaves at least `minPx` between labels. */
export function tickStep(hzPerPx: number, minPx: number): number {
  const raw = hzPerPx * minPx;
  const p = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 5, 10].map((m) => m * p).find((s) => s >= raw)!;
}
