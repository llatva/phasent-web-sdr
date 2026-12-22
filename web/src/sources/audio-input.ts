/** Finding and opening the stereo audio input that carries I (left) and Q (right). */

export interface AudioInput {
  /** What to call the radio in messages. */
  name: string;
  matches(label: string): boolean;
  /** Wanted sample rate; the browser may deliver another. 0 leaves it to the browser. */
  rate: number;
  /** Runs of exact zeros mean lost samples. Not so for a quiet 16-bit sound card. */
  zerosAreLoss: boolean;
}

export const PHASENT_INPUT: AudioInput = {
  name: 'PhasentRX',
  matches: (label) => /phasent/i.test(label) && !/monitor/i.test(label),
  rate: 93_750,
  zerosAreLoss: true,
};

const RAW = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2 } as const;

const inputs = async () =>
  (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput' && d.deviceId !== 'default' && d.deviceId !== 'communications');

/** Names of the audio inputs; empty until the user has allowed audio input. */
export async function inputNames(): Promise<string[]> {
  return [...new Set((await inputs()).map((d) => d.label).filter(Boolean))];
}

/** Asks for permission, which reveals the names. */
export async function allowInputs(): Promise<void> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: RAW });
  stream.getTracks().forEach((t) => t.stop());
}

export async function openAudioInput(want: AudioInput): Promise<MediaStream> {
  const find = async () => (await inputs()).find((d) => want.matches(d.label));
  let device = await find();
  if (!device) {
    // Names are hidden until the user allows audio input once.
    await allowInputs();
    device = await find();
  }
  if (!device) throw new Error(`No ${want.name} audio input was found. Check the cable and that the radio is on.`);
  return navigator.mediaDevices.getUserMedia({
    audio: { ...RAW, deviceId: { exact: device.deviceId }, ...(want.rate && { sampleRate: { ideal: want.rate } }) },
  });
}
