/**
 * Radio control over Web Serial: the PhasentRX with its CAT and CLI, or any
 * radio that knows the `FA` frequency command (Kenwood, Elecraft, newer Yaesu).
 */

export const PHASENT_USB = { vendorId: 0xcafe, productId: 0x400b } as const;
/** The hardware oscillator runs this far below the dial frequency. */
export const LO_OFFSET_HZ = 10_000;
export const TUNING_RANGE = { min: 4_770_000, max: 90_000_000 } as const;

export type Protocol = 'phasent' | 'cat';
/** Other radios do not announce their dial, so they are asked this often. */
const POLL_MS = 500;

export type RadioEvent = { type: 'frequency'; hz: number; reply?: boolean } | { type: 'gain'; db: number } | { type: 'route'; mode: string };

/**
 * Extracts events from the serial text. The port carries CAT replies, menu
 * reports, prompts and echoed input in one stream, split anywhere.
 */
export class RadioParser {
  private text = '';
  /** Digits in the radio's own frequency replies: 11, or 9 for Yaesu. */
  digits = 11;

  constructor(private readonly protocol: Protocol = 'phasent') {}

  push(chunk: string): RadioEvent[] {
    this.text += chunk;
    const events: RadioEvent[] = [];
    let used = 0;
    // A menu report counts once its line is complete. The reply to FA has
    // exactly 11 digits; an echoed command is never padded like that.
    const pattern = this.protocol === 'phasent' ? /FA(\d{11});|CLI: event=([^\r\n]*)[\r\n]/g : /FA(\d{11}|\d{9});/g;
    for (let m; (m = pattern.exec(this.text)); used = pattern.lastIndex) {
      if (m[1]) {
        this.digits = m[1].length;
        events.push({ type: 'frequency', hz: Number(m[1]), reply: true });
        continue;
      }
      const field = (name: string) => new RegExp(`(?:^| )${name}=(\\S+)`).exec(m[2])?.[1];
      const event = m[2].split(' ', 1)[0];
      if (event === 'radio' && field('freq_hz')) events.push({ type: 'frequency', hz: Number(field('freq_hz')) });
      if (event === 'iq_gain' && field('adc_pga_db')) events.push({ type: 'gain', db: Number(field('adc_pga_db')) });
      if (event === 'audio_route' && field('mode')) events.push({ type: 'route', mode: field('mode')! });
    }
    this.text = this.text.slice(used).slice(-1024);
    return events;
  }
}

export class Radio {
  private writer: WritableStreamDefaultWriter<Uint8Array> | undefined;
  private reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  private wanted: number | undefined;
  private sent: number | undefined;
  private answered: (() => void) | undefined;
  private busy = false;
  private readonly parser: RadioParser;
  private poll: ReturnType<typeof setInterval> | undefined;
  private closed = false;

  private constructor(
    private readonly port: SerialPort,
    private readonly onEvent: (e: RadioEvent) => void,
    private readonly onLost: () => void,
    private readonly protocol: Protocol,
  ) {
    this.parser = new RadioParser(protocol);
  }

  static async open(port: SerialPort, onEvent: (e: RadioEvent) => void, onLost: () => void, protocol: Protocol = 'phasent', baudRate = 115200): Promise<Radio> {
    await port.open({ baudRate });
    const r = new Radio(port, onEvent, onLost, protocol);
    r.writer = port.writable!.getWriter();
    void r.readLoop();
    return r;
  }

  /** Selects raw I/Q output, where needed, and asks for the current frequency. */
  async initialise(): Promise<void> {
    if (this.protocol === 'cat') {
      // Not while tuning: the reply could be older than the command.
      this.poll = setInterval(() => !this.busy && void this.send('FA;'), POLL_MS);
      return this.send('FA;');
    }
    await this.send('\rmode iq\r');
    await this.send('FA;\r');
  }

  /** Tunes the dial. While dragging, only the newest request is sent. */
  setFrequency(hz: number): void {
    this.wanted = Math.round(hz);
    if (!this.busy) void this.flush();
  }

  setGain(db: number): Promise<void> {
    return this.send(`codec micgain ${db}\r`);
  }

  private async flush(): Promise<void> {
    this.busy = true;
    while (this.wanted !== undefined && !this.closed) {
      const hz = this.wanted;
      this.wanted = undefined;
      this.sent = hz;
      // The firmware runs CAT commands when the line ends, not at the `;`.
      // It answers once it has retuned; do not wait forever for that.
      const answer = new Promise<void>((r) => (this.answered = r));
      // Other radios do not confirm the command, so ask right after it.
      await this.send(this.protocol === 'cat' ? `FA${String(hz).padStart(this.parser.digits, '0')};FA;` : `FA${hz};\r`);
      await Promise.race([answer, new Promise((r) => setTimeout(r, 300))]);
    }
    this.busy = false;
  }

  private async send(text: string): Promise<void> {
    try {
      await this.writer?.write(new TextEncoder().encode(text));
    } catch {
      this.lost();
    }
  }

  private async readLoop(): Promise<void> {
    const decoder = new TextDecoder();
    try {
      this.reader = this.port.readable!.getReader();
      for (;;) {
        const { value, done } = await this.reader.read();
        if (done) break;
        for (const e of this.parser.push(decoder.decode(value, { stream: true }))) this.handle(e);
      }
    } catch {
      // Unplugged; handled below.
    }
    this.lost();
  }

  private handle(e: RadioEvent): void {
    if (e.type === 'frequency' && e.reply) {
      this.answered?.();
      // A reply to our own command is not news, and may already be outdated.
      if (this.wanted !== undefined || e.hz === this.sent) return;
      if (this.protocol === 'cat') {
        if (this.busy) return;
        // Turned by hand. Going back to the previous frequency is news again.
        this.sent = e.hz;
      }
    }
    this.onEvent(e);
  }

  private lost(): void {
    if (this.closed) return;
    void this.close();
    this.onLost();
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.poll);
    await this.reader?.cancel().catch(() => {});
    this.reader?.releaseLock();
    this.writer?.releaseLock();
    await this.port.close().catch(() => {});
  }
}
