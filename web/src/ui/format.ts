import type { Mode } from '../shared/types';

export const MODE_NAMES: Record<Mode, string> = { usb: 'USB', lsb: 'LSB', cw: 'CW', am: 'AM', sam: 'SAM', nfm: 'FM', data: 'DATA' };

export const MODE_HELP: Record<Mode, { name: string; use: string }> = {
  usb: { name: 'Upper sideband', use: 'Voice above 10 MHz, and most digital modes' },
  lsb: { name: 'Lower sideband', use: 'Amateur voice below 10 MHz' },
  cw: { name: 'Morse code', use: 'Narrow filter, and decoding into text' },
  am: { name: 'Amplitude modulation', use: 'Broadcast stations and aircraft' },
  sam: { name: 'Synchronous AM', use: 'AM with less distortion when the signal fades' },
  nfm: { name: 'Narrow FM', use: 'Repeaters and local voice contacts' },
  data: { name: 'Digital modes', use: 'RTTY and PSK31, decoded into text' },
};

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

export function formatTime(seconds: number): string {
  const t = Math.floor(seconds);
  const two = (v: number) => String(v).padStart(2, '0');
  return `${t >= 3600 ? `${Math.floor(t / 3600)}:` : ''}${two(Math.floor(t / 60) % 60)}:${two(t % 60)}`;
}

export function formatBytes(n: number): string {
  return n < 1e6 ? `${Math.round(n / 1e3)} kB` : n < 1e9 ? `${(n / 1e6).toFixed(1)} MB` : `${(n / 1e9).toFixed(2)} GB`;
}
