/** Times of the waterfall's rows, from the first row of every second. */

interface Mark {
  row: number;
  /** ms since 1970; close to 0 for a recording whose start is not known. */
  time: number;
}

/** Seconds between labels. */
const STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
const PACE_MS = 10_000;

export class Timeline {
  private marks: Mark[] = [];
  private capacity = 0;

  clear(capacity: number): void {
    this.marks = [];
    this.capacity = capacity;
  }

  add(row: number, time: number): void {
    this.marks.push({ row, time });
    // One mark older than the history gives the time of the oldest rows.
    while (this.marks.length > 1 && this.marks[1].row <= row - this.capacity) this.marks.shift();
  }

  /** ms per row: the mean of the last seconds, without jumps, so that a short stutter does not move the labels. */
  private pace(): number | undefined {
    let [time, rows] = [0, 0];
    for (let k = this.marks.length - 1; k > 0 && time < PACE_MS; k--) {
      const [a, b] = [this.marks[k - 1], this.marks[k]];
      if (b.time <= a.time || b.time - a.time >= 3000) continue;
      time += b.time - a.time;
      rows += b.row - a.row;
    }
    return rows ? time / rows : undefined;
  }

  /** Time of a row, or undefined if it is not known. */
  at(row: number): number | undefined {
    const pace = this.pace();
    if (!pace || row < this.marks[0].row) return undefined;
    let k = this.marks.length - 1;
    while (this.marks[k].row > row) k--;
    const [a, b] = [this.marks[k], this.marks[k + 1]];
    const step = b && b.time > a.time && b.time - a.time < 3000 ? (b.time - a.time) / (b.row - a.row) : pace;
    return a.time + (row - a.row) * step;
  }

  /** Rows to label: at whole multiples of a step that leaves at least `gap` rows between them. Newest first. */
  labels(gap: number): Mark[] {
    const pace = this.pace();
    if (!pace) return [];
    const step = STEPS.find((s) => (s * 1000) / pace >= 0.95 * gap) ?? STEPS.at(-1)!;
    const out: Mark[] = [];
    for (let k = this.marks.length - 1; k >= 0; k--) {
      const m = this.marks[k];
      if (Math.floor(m.time / 1000) % step === 0 && (!out.length || out.at(-1)!.row - m.row >= 0.7 * gap)) out.push(m);
    }
    return out;
  }
}

/** Real times are in UTC; a recording without a start time counts from zero. */
export const isClockTime = (ms: number) => ms > 1e11;
export const formatClock = (ms: number) => new Date(ms).toISOString().slice(11, 19);
