# Phasent web browser SDR by Lasse OH3HZB

Operate the PhasentRX or any other "soundcard" IQ SDR receiver in the browser. 
All signal processing runs on your computer (inside web browser); the server only delivers the page.

![Spectrum and waterfall between the receiver and view panels, with Morse decoded to text at the bottom](docs/screenshot.png)

*The built-in demo signals, with a CW beacon being decoded.*

- Spectrum and waterfall drawn with WebGL
- USB, LSB, CW, AM, synchronous AM and narrow FM
- Morse decoder, 5 to 60 words per minute
- Noise reduction, noise blanker, automatic notch, equaliser and squelch
- Works with the PhasentRX or any receiver that delivers I/Q to a stereo sound card input
- Tuning over USB or CAT, and gain control of the PhasentRX
- I/Q and audio recording, and playback of I/Q recordings
- Bookmarks, amateur band markers, and predefined or custom themes
- Settings kept in the browser, with export and import as a file

It needs Chrome, Edge or Chromium on a desktop computer. The current PhasentRX firmware delivers only about half of its samples over USB audio, so its reception is distorted for now; the app shows a notice when this happens. See [PLAN.md](PLAN.md) for the design and status.

## Run it

Needs Node.js 22 or newer and Rust with the `wasm32-unknown-unknown` target (installed automatically if you use [rustup](https://rustup.rs)).

```bash
make dev         # then open http://localhost:5173 in Chrome, Edge or Chromium
```

**Demo signals** works without a radio. With a PhasentRX, **Connect PhasentRX** asks for the radio's serial port, then for audio input.

### Another I/Q receiver

Choose **Custom** under **Radio**, on the start page or in the **Radio** section on the left. The settings are remembered.

| Setting | Meaning |
|---|---|
| I/Q input | The stereo sound card input, I left and Q right. **List audio inputs** asks the browser for permission first |
| Sample rate | How much of the band is visible. The browser may deliver less than you ask for; the app then shows a notice |
| Tuning: Set by hand | For receivers with a fixed or separately tuned oscillator. Enter its frequency under **Centre** |
| Tuning: CAT, serial | For radios with the `FA` frequency command, as used by Kenwood, Elecraft and newer Yaesu models. The app tunes the radio and follows its dial |
| Dial − LO | With CAT: how far the dial is above the middle of the I/Q signal, often 0 |

If signals appear mirrored around the centre, turn on **Swap I and Q** in the **Radio** section.

On Linux, your user needs access to the serial port (usually the `dialout` group). The Chromium snap also needs `sudo snap connect chromium:serial-port`, and `chromium:raw-usb` for bulk USB.

## Use it

| Action | How |
|---|---|
| Tune | Click the waterfall, Shift + scroll, or arrow keys (Shift for 10 steps) |
| Set the frequency | Scroll or click a digit; double-click or type to enter kHz |
| Zoom | Scroll, the − and + buttons on the waterfall, or keys `+` and `-`; Shift + drag zooms to a range, **Full** or `0` shows everything |
| Pan | Drag |
| Change the filter | Drag the passband edges in the spectrum |
| Mode, mute | `1`–`6`, `M` |
| Show or hide the panels | `R` receiver (left), `V` view (right), `P` both |
| Resize the panels or the spectrum | Drag the border; all the way to the edge hides it, double-click resets it |
| Bookmark | `B`, or **Bookmarks** on the left; click its label in the spectrum to return |
| Reduce noise | **Noise** on the left: noise reduction for hiss, blanker for clicks, notch for whistles |
| Read Morse | Choose CW and tune to a signal; the text appears at the bottom of the waterfall. Turn it off with **Decode Morse** under **Filter** |
| Record | **Record** on the left, I/Q or audio, into a folder you choose |
| Make a theme | **Theme** on the right, then **Customise**; colours and font can be changed |

The bottom row shows whether reception works. **IQ** is the sample stream and **CTRL** the serial control: a filled circle is good, a square needs attention, a hollow circle is not in use. Lost samples and audio dropouts are highlighted for 10 seconds after a new one. More measurements are under **Diagnostics**.

I/Q recordings are stereo WAV files, I left and Q right. A name containing the frequency, such as `band_7050000Hz.wav`, sets the scale; the app's own recordings also carry it inside the file. Recordings are only saved when they are stopped, so do not close the tab first.

The band markers are for orientation; national rules differ.

## Develop

```bash
make test           # DSP and app logic
make test-browser   # real browser, includes a simulated radio
make build          # release build in web/dist
```

Run `make` for all targets. The version shown in the top row comes from [web/package.json](web/package.json). Playwright needs its browser once: `cd web && npx playwright install chromium`. Or set `CHROME` to the path of an installed one.

Deploy `web/dist` to any static host that sends the headers in [web/public/_headers](web/public/_headers). Cloudflare Pages and Netlify read that file directly.

The proposed firmware interface for full-bandwidth I/Q is in [docs/iq-protocol.md](docs/iq-protocol.md).

## Licence

Copyright (C) 2026 Lasse Latva (OH3HZB)

This program is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version.

This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See [LICENSE](LICENSE) for the full text.

The retro themes use a widened version of the font VT323, made with [scripts/widen-retro-font.py](scripts/widen-retro-font.py), under the [SIL Open Font License](web/public/VT323-LICENSE.txt).
