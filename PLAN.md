# PhasentRX Web SDR: plan

A browser-based SDR receiver for the PhasentRX, which also works with other receivers that deliver I/Q to a sound card. It reads I/Q over USB, shows a large WebGL waterfall, and demodulates in WebAssembly. There is no backend: all processing happens in the user's browser.

## Status (2026-12-23)

| Milestone | State |
|---|---|
| W1 Skeleton, rings, sources | Done. GitHub publishes the site from `main` |
| W2 Waterfall and spectrum | Done, with a 3D view, a UTC time scale, snapping to signals and measuring them. 60 fps at 1400 × 800 on Intel UHD graphics; 2560 × 1440 not measured |
| W3 Radio connection | USB audio and serial control work. Bulk USB is written against [docs/iq-protocol.md](docs/iq-protocol.md) but has no firmware to test with |
| W4 SSB, CW, AM, filters, AGC, audio | Done, except the one-hour on-air test |
| W5 | Done: synchronous AM, narrow FM, EQ, noise blanker, noise reduction, automatic and manual notches, sideband buttons for synchronous AM |
| W6 | Done: settings files, twelve themes with editor, bookmarks, band markers and buttons, I/Q and audio recording |
| Other I/Q receivers | Done: any stereo audio input, tuned by hand or with `FA` CAT commands, and calibrated to a known carrier. Tested with simulated radios only |
| W7 | RTTY and PSK31 done, tested with generated signals and a few public recordings; not yet on the air with this app. The signal view (constellation, phasor, eye) is done. FT8 not started |
| W8 | Offline install, licence notices and the phone layout done; accessibility review not started |
| F1–F3 (firmware) | Not started. F1 blocks useful reception: half of the samples are missing |

## Next features

Ordered by **score = usefulness ÷ work**, so small improvements that are used often come first. With equal scores, the more useful one comes first.

- **Usefulness**, 1 to 5: how much it improves ordinary listening on the amateur and broadcast bands. 5 is a reason to use the app, 3 helps now and then, 1 is rarely noticed.
- **Work**, 1, 2, 3, 5 or 8: relative size including tests and documentation. 1 is a small change in one place, 8 is a new subsystem.

Both are estimates. Update them when something is learnt, and move finished items to the status table.

**Before all of these: the firmware's half-rate stream (F1).** It distorts everything a PhasentRX receives, so no feature here helps its users as much. It has no score because the cause, and so the work, is not known. Other I/Q receivers are not affected.

### Next

| # | Feature | Usefulness | Work | Score | What the user gets | Basis and risks |
|---|---|---|---|---|---|---|
| 1 | **Stay awake** | 2 | 1 | 2.0 | Keeps the screen on while receiving, and shows play and mute on the lock screen | Mostly for phones and tablets |
| 2 | **Radio profiles** | 2 | 1 | 2.0 | Several named custom radios to switch between | One custom radio can be saved today |
| 3 | **Save the picture** | 2 | 1 | 2.0 | The waterfall or 3D view as an image with frequency, time and mode | The renderer must draw and copy in one step |
| 4 | **Move within recordings** | 3 | 2 | 1.5 | Position, pause and repeat for I/Q playback | Filter, AGC and decoder state must be reset after a jump |
| 5 | **Accessibility review** | 3 | 2 | 1.5 | Keyboard and screen reader use of every control, contrast of all themes | Part of W8 |
| 6 | **Listen back** | 4 | 3 | 1.3 | Keeps the last minutes of I/Q in memory: scroll the waterfall back, replay what you missed in any mode, or save it | About 113 MB for 5 minutes at 16 bits, so the length is a setting. The waterfall itself holds 68 s at 30 rows/s |

### Later

| # | Feature | Usefulness | Work | Score | What the user gets | Basis and risks |
|---|---|---|---|---|---|---|
| 7 | **Icom CI-V control** | 3 | 3 | 1.0 | Tunes Icom radios, which do not know the `FA` command | Useful only to Icom owners. Needs a tester with the radio |
| 8 | **Broadcast schedule labels** | 2 | 2 | 1.0 | Station names in the spectrum from a schedule file that the user loads | No server needed. Do not ship a schedule without checking its licence |
| 9 | **Second receiver** | 4 | 5 | 0.8 | Another frequency in the same band, one in each ear, for split operation and pile-ups | The DSP worker runs two receivers, so its load roughly doubles. The controls need a clear idea of which receiver they change |
| 10 | **Scan bookmarks and ranges** | 2 | 3 | 0.7 | Steps through frequencies and stops on activity | Fast inside the received band; outside it the radio must retune |
| 11 | **FT8** | 5 | 8 | 0.6 | List of decoded stations with level and distance | Own worker, loaded on demand. Needs a clock within about a second and a decoder with a compatible licence. Weak-signal results depend on F1 with the PhasentRX |
| 12 | **Morse skimmer** | 3 | 5 | 0.6 | Decodes every CW signal in view and labels it with its callsign | Many copies of the present decoder; measure its load first |

### Order of work

1. **Next** starts with the three small items, which fit in one release. The accessibility review belongs before 1.0, whatever its score. Moving within recordings comes before listening back, because both must restart the filter, AGC and decoders after a jump in time.
2. **Later** items are started one at a time. FT8 is the most useful feature of all but also the largest, so it comes after 1.0 unless question 2 below is decided otherwise.

### Not planned

| Idea | Reason |
|---|---|
| Live DX cluster spots | Needs a server between the browser and the cluster; the app has none |
| Transmitting | The app is a receiver, and the I/Q stream goes one way |
| Broadcast FM | Its channel is wider than the received band |

## 1. Fix first: half of the I/Q stream is missing

Measured on 2026-12-22 with a connected PhasentRX (Linux, PipeWire 1.6.2, Chromium 156, Firefox 158):

| Test | Result |
|---|---|
| Rate advertised by the device | 93,750 frames/s, 16-bit stereo |
| Rate delivered, ALSA `hw:` device, 8 s | **46,860 frames/s** |
| Rate delivered, through PipeWire, 8 s | **46,716 frames/s** |
| Exact-zero samples seen in Chromium and Firefox | 47–50 % (none in the direct capture) |
| Chromium capture rate, with 93.75, 96 or 48 kHz requested | always 48,000 Hz, 16-bit |
| Chromium signal beyond ±24 kHz | none (about −165 dB or lower) |
| Firefox signal beyond ±25 kHz | almost none (at least 27 dB below the passband) |

**Problem A: the device delivers half of its samples.** The loss is present at the ALSA level, so no browser code can repair it. Half the rate would fit an isochronous IN packet going out only every second 1 ms frame, but that cause is not confirmed. Start with isochronous IN scheduling in TinyUSB's DWC2 driver and with finding I1 in the firmware's `IQ-REVIEW.md`.

**Problem B: browser audio capture loses bandwidth.** On this system, Chromium reduces the receiver's ±46.9 kHz to ±24 kHz. Windows and macOS have not been tested. This is why the main I/Q path below does not use browser audio.

## 2. Decisions

| Topic | Decision |
|---|---|
| I/Q transport | New bulk USB endpoint read with WebUSB; USB audio as a reduced-bandwidth fallback |
| I/Q format | Rate and bit depth reported by the device. 16-bit / 93.75 kHz first, 24-bit later |
| Browsers | Desktop Chromium family: Chrome, Edge, Chromium |
| Radio control | Frequency, I/Q mode and ADC gain over Web Serial; follows changes made on the radio |
| Demodulators in 1.0 | USB, LSB, CW, AM, synchronous AM, narrow FM, digital modes |
| Extras in 1.0 | Spectrum trace, I/Q record and playback, noise reduction, bookmarks and band plan |
| Hosting | GitHub Pages, installable and usable offline |
| Audio output | System default, with a device picker |

24-bit / 96 kHz was the original target. The codec's 12 MHz clock divided by 128 gives 93.75 kHz, so 96 kHz would need a different clock. It would add only 2.4 % bandwidth, so the plan keeps 93.75 kHz.

## 3. Stack

| Layer | Choice | Reason |
|---|---|---|
| DSP | Rust compiled to WebAssembly with SIMD | Predictable speed, no garbage collection, testable natively |
| FFT | RustFFT with its WASM SIMD support | Mature; no custom FFT to maintain |
| Graphics | WebGL2 on an `OffscreenCanvas` in a worker | UI work cannot stall the waterfall |
| Audio | `AudioWorklet` | Runs on the real-time audio thread |
| Data between threads | `SharedArrayBuffer` ring buffers | No per-block messages or allocations |
| UI | TypeScript, SolidJS, Vite | Small runtime and fine-grained updates |
| Tests | `cargo test`, Vitest, Playwright | DSP, app logic and browser |

Rules for the hot path:

- No memory allocation after start-up in DSP, rendering or audio code.
- The UI framework never handles samples or spectrum rows.
- Each worker has its own WASM instance. This avoids shared WASM memory, which needs nightly Rust.

## 4. Architecture

```mermaid
flowchart LR
  RX[PhasentRX] -->|WebUSB bulk| SRC[I/Q source worker]
  RX -.->|USB audio fallback| CAP[Capture worklet]
  FILE[I/Q file or test signal] --> SRC
  SRC --> RING[(I/Q ring)]
  CAP -.-> RING
  RING --> DSP[DSP worker: demodulation]
  RING --> FFT[Render worker: FFT + WebGL2]
  DSP --> AR[(Audio ring)] --> AW[Audio worklet] --> OUT[Speakers]
  DSP -.-> DIG[FT8 worker, later]
  UI[Main thread: UI] <-->|Web Serial| RX
  UI -->|parameters| DSP
  UI -->|view, theme| FFT
```

- **One source interface.** Bulk USB, USB audio, file playback and a signal generator all provide samples plus rate, bit depth and centre frequency. The rest of the app does not know which one is active.
- **The ring has independent readers.** A slow display drops spectrum frames; it never delays the audio.
- **Two clocks.** The radio and the sound card drift apart. A fractional resampler, controlled by the audio ring's fill level, keeps latency constant.
- **User actions.** Browsers require a click to select the USB and serial devices, and to start audio. One **Connect** button starts the sequence; approved devices reconnect automatically later.

## 5. Firmware work (phasentRX-fw)

### Bulk I/Q interface

- Add a vendor-class interface with one bulk IN endpoint, `0x85`. This is the only IN endpoint left on the STM32L475.
- By the firmware's own FIFO formula, 256 of 320 words are used. The remaining 64 words can hold up to four 64-byte packets.
- Data rate is 375 kB/s at 16-bit and 562.5 kB/s at 24-bit. Full-speed bulk tops out at 1,216 kB/s in theory, shared with audio. **Measure the real rate early.**
- Add Microsoft OS 2.0 descriptors so Windows loads WinUSB without a manual driver install.

Each block starts with a fixed header:

| Field | Purpose |
|---|---|
| Magic, version, header length | Find block boundaries; allow later changes |
| Sequence number, first-sample counter | Detect and measure lost data |
| Sample rate, bits, frame count | Self-describing format |
| LO frequency in Hz | Align the waterfall exactly when tuning |
| Flags | Overrun, clipping, retune in progress |

### Other firmware changes

- Stop reconfiguring the ADC when only unrelated settings change (finding I5).
- Make serial output non-blocking (I4). By the firmware review's estimate, 1 KB of `radio status` output stalls the stream for about 90 ms.
- Later: 24-bit samples through the codec, SAI, DMA and ring buffers. Check RAM, CPU load and whether the analogue noise floor benefits.
- Before public release: replace USB vendor ID `0xCAFE`, which is TinyUSB's example ID.

## 6. Radio control

- Set and read frequency with the CAT command `FA`. The firmware runs it only after a carriage return: send `FA;` + CR. Use the CLI for `mode iq` and `codec micgain`.
- Follow the radio's encoder and menus by reading its `CLI: event=...` lines.
- Do not poll `radio status` while streaming, because of the stall above.
- The hardware LO is 10 kHz below the displayed frequency. The spectrum centre is therefore **dial − 10 kHz**, and the DC spike sits there.
- Tuning inside the visible band moves only the software oscillator, so it is instant and gap-free. The app retunes the LO when the passband nears the band edge.
- The bulk and serial connections are separate browser permissions. Compare the serial number from `status` with the USB serial number to confirm they are the same radio.

## 7. DSP chain

1. Convert to 32-bit float, remove DC, correct I/Q gain and phase (automatic or manual).
2. Noise blanker, before any narrow filter.
3. Software oscillator shifts the wanted signal to 0 Hz.
4. Decimate: 23.4 kHz for AM and narrow FM, 11.7 kHz for SSB, CW and digital modes.
5. Channel filter: linear-phase FIR with draggable low and high edges. Changes cross-fade to avoid clicks. Notches set by hand follow it: they stay at their radio frequency when the dial moves, work in every mode, and also act on the decoders and the S-meter.
6. S-meter and squelch, measured before AGC.
7. Demodulator: SSB, CW with adjustable pitch, AM, synchronous AM (both sidebands, or only the lower or upper one), or narrow FM with de-emphasis.
8. Automatic notch (not in CW, digital modes or FM), then spectral noise reduction. Both come before the AGC, so a whistle cannot hold the gain down and gain changes do not disturb the noise estimate. Noise reduction adds about 44 ms of delay.
9. AGC with fast, medium, slow and manual settings. Not used for FM.
10. Audio: high-pass and low-pass, 5-band parametric EQ, volume, limiter.
11. Resample to the output device's rate.

The Morse decoder branches off after the channel filter, so AGC, squelch and noise reduction do not affect it. It finds the tone nearest the dial, filters it to suit the sending speed, estimates that speed (5–60 WPM) from the timing and decides about 0.8 s behind the signal. `cargo test -p phasent-dsp cw::tests::table -- --ignored --nocapture` prints its error rates against noise and speed.

RTTY and PSK31 branch off at the same place, in the mode `data`. Like CW, it has the dial in the middle of the signal.

- **PSK31 and PSK63:** 8 samples per symbol. The spectrum of the squared signal gives the frequency, and the rhythm of the envelope gives the timing.
- **RTTY:** one filter per tone, each with its own threshold, so fading of one tone does less harm. The two tones are searched near the dial.
- Both print only while the signal passes a quality check, so noise gives little text. Simulated character errors, with noise in 2.5 kHz: PSK31 2 % at −9 dB, RTTY 4 % at −5 dB. `cargo test -p phasent-dsp digi::tests::table -- --ignored --nocapture` prints the table.

FT8 comes much later; see [Next features](#next-features). It runs in its own worker, needs an accurate computer clock, and any existing decoder used must be compatible with this project's licence, GPL-3.0-or-later.

Broadcast FM is out of scope: its roughly 200 kHz channel is wider than the receiver's 93.75 kHz.

## 8. Waterfall and spectrum

- FFT sizes from 1,024 to 65,536, default 8,192 (11.4 Hz per bin). 10–60 rows per second, default 30.
- Each row is written once into a ring-shaped texture. Scrolling changes only an offset, so its cost does not grow with history length.
- The texture stores signal level, not colour. Changing theme, contrast or range recolours the whole history instantly.
- Each row stores its centre frequency, so old signals stay at the right frequency after retuning.
- When zoomed out, each pixel shows the strongest bin it covers, so narrow signals do not vanish.
- Controls: click to tune, drag to pan, wheel, buttons, keys or Shift + drag to zoom, drag filter edges, automatic or manual level range.
- The spectrum trace above has averaging and peak hold. Bookmarks and band edges are drawn as overlays.
- The 3D view draws the newest 320 rows of the same texture as a surface over the whole area. The vertex shader reads the levels, so it needs no other data. The page and the renderer share one camera matrix, which also places the labels and finds the frequency under the pointer.
- One signal finder in the render worker serves snapping, zero beat, calibration, notches and measuring. It works on a slow average of the spectrum, takes the noise from the bins near the median, and finds the peak between bins by a parabola in dB.
- The renderer marks the first row of every second with its time: the clock when receiving, the file's own time when playing. A canvas of its own draws the times, so the labels move with the rows at little cost.
- Handle a lost WebGL context by rebuilding the textures and continuing.

Layout: the spectrum and the waterfall fill the window, half each on a desktop. A slim top bar has frequency, mode and S-meter; two collapsible side panels hold everything else: receiving on the left (filter, audio, noise, radio, bookmarks, recording), look and feel plus the app itself on the right (display, theme, settings file, diagnostics). The panels and the spectrum are resized by dragging their borders, and snap closed at the edge. A status row at the bottom shows the two radio links (IQ, CTRL), lost samples, audio dropouts and DSP load. Main functions have keyboard shortcuts, listed with `?`. On phones and in narrow windows the panels open over the waterfall one at a time, and band and mode are drop-downs.

## 9. Settings, themes and recordings

**Settings**
- One versioned object, saved to `localStorage` shortly after each change.
- Export downloads it as JSON. Import validates the whole file, upgrades older versions and shows errors before replacing anything. A bad file never changes current settings.
- Includes per-mode filters, EQ, display, themes, bookmarks and shortcuts.

**Themes**
- A theme sets both the UI colours and the waterfall gradient.
- Predefined: Phasent Dark, Purple, Light, Classic Blue, Viridis, Night Red, and three high contrast themes: Contrast Yellow, Orange and Green, and Retro Terminal, Retro Color (classic waterfall colours, slightly yellowed) and Retro Black (black and white), which also change the font. Light uses the classic waterfall colours.
- Users can copy a theme, edit it and share it as JSON.

**Recordings**
- Raw I/Q is written straight to disk as WAV, with rate, centre frequency and start time in the `auxi` chunk and the file name.
- An hour takes about 1.35 GB at 16-bit and 2.0 GB at 24-bit. Files split at 2 GB, because some programs cannot read larger WAV files, and after a retune, because a file holds one centre frequency.

## 10. Performance targets

Test on a mid-range laptop with integrated graphics. These are targets, not measurements.

| Item | Target |
|---|---|
| Waterfall | 60 fps at 2560 × 1440, no visible stutter |
| DSP worker | Under 10 % of one CPU core, all filters on |
| Render worker | Under 4 ms per frame |
| Latency, USB to speaker | Under 100 ms, noise reduction off |
| Lost samples | 0 in one hour with bulk USB |
| Audio dropouts | 0 in one hour, including window resizing |
| Initial download | Under 500 kB compressed, FT8 loaded on demand |

A diagnostics panel shows actual sample rate, lost blocks, ring levels, CPU time per stage and dropouts.

## 11. Repository layout

```text
crates/dsp/          DSP library, no browser dependencies
crates/dsp-wasm/     Thin WebAssembly interface
web/src/sources/     WebUSB, USB audio, file, generator
web/src/workers/     I/Q source, DSP, render, digital modes
web/src/worklets/    Audio input and output
web/src/render/      WebGL2 code and shaders
web/src/radio/       Web Serial and CAT/CLI
web/src/settings/    Schema, storage, import/export, themes
web/src/ui/          SolidJS components
web/tests/           Browser tests and short I/Q samples
```

## 12. Milestones

F milestones are firmware work, W milestones are web work. They can run in parallel until W3.

| # | Deliverable | Done when |
|---|---|---|
| F1 | Fix the half-rate stream | ALSA capture delivers 93,750 frames/s ±0.1 % for 10 minutes |
| F2 | Bulk I/Q endpoint, 16-bit | One hour in Chromium with no sequence gaps, on Linux and Windows |
| W1 | Project skeleton, rings, generator and file source | A test tone passes through every thread; CI is green |
| W2 | Waterfall and spectrum | Performance targets met with generated I/Q |
| W3 | WebUSB source, radio control, audio fallback | Live waterfall at full bandwidth; tuning works in both directions |
| W4 | SSB, CW and AM with filters, AGC and audio output | On-air listening for one hour without dropouts |
| W5 | Synchronous AM, narrow FM, EQ, noise reduction, notch | Filter and demodulator tests pass |
| W6 | Settings, themes, bookmarks, recording | Export and import round trip is lossless; recordings replay correctly |
| W7 | RTTY, PSK31, FT8 | Decodes reference recordings |
| W8 | Offline install, accessibility, documentation | Version 1.0 released |
| F3 | 24-bit I/Q | Works without app changes; noise-floor benefit measured |

W1, W2 and most of W4 can be built with generated or recorded I/Q, so they do not wait for the firmware.

## 13. Testing

- **DSP:** native tests for filter response, image rejection, AGC behaviour and demodulator distortion.
- **Reference signals:** use the same cases as the firmware's demodulator tests where they apply, so results can be compared.
- **I/Q orientation:** a signal above the LO must appear on the right. If not, swap I and Q in one place only.
- **Browser:** Playwright runs the app with file playback, without a radio.
- **Hardware:** one-hour runs for F1, F2, W3 and W4, with lost samples counted.

## 14. Setup and deployment

- **Rust:** the installed Rust has no `wasm32-unknown-unknown` target, and `rustup` is not installed. Installing `rustup` is the simplest fix.
- **Linux USB access:** needs a udev rule for the PhasentRX and access to its serial port.
- **Chromium snap:** its USB and serial interfaces are currently not connected. Run `sudo snap connect chromium:raw-usb` and `sudo snap connect chromium:serial-port`, or use a non-snap Chrome.
- **HTTPS** is required, except on `localhost`.
- **Headers:** `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`. Without them there is no `SharedArrayBuffer`. GitHub Pages cannot send them, so the service worker adds them, which takes one automatic reload on the first visit. If that fails, the app shows an explanation instead of starting.
- **Privacy:** no analytics or uploads; I/Q and settings stay on the user's computer.

## 15. Main risks

| Risk | Response |
|---|---|
| The firmware cannot sustain bulk I/Q alongside audio and serial | Measure in F2 before building on it; allow only one I/Q stream at a time |
| Windows does not load WinUSB for the composite device | Test in F2, not at release |
| USB audio fallback looks broken because of its lower bandwidth | Show the actual bandwidth and why it is reduced |
| 24-bit brings no audible benefit | Measure the noise floor before the firmware change |
| Digital modes delay 1.0 | They come last and can ship in 1.1 |

## 16. Open questions

1. Should the app update the radio's firmware? The plan assumes not.
2. Does version 1.0 need FT8? Milestone W7 includes it. The feature order assumes that 1.0 ships without it and FT8 follows in 1.1.
3. Which radios do the users have? It decides how useful Icom control and radio profiles are.
