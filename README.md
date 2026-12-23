# Phasent web browser SDR by Lasse OH3HZB

Operate the PhasentRX or any other "soundcard" IQ SDR receiver in the browser. 
All signal processing runs on your computer (inside web browser); the server only delivers the page.

**[Open the web SDR](https://llatva.github.io/phasent-web-sdr/)** in Chrome, Edge or Chromium. No radio is needed to try the demo signals.

![Spectrum and waterfall between the receiver and view panels, with Morse decoded to text at the bottom](docs/screenshot.png)

*The built-in demo signals, with a CW beacon being decoded.*

- Spectrum and waterfall drawn with WebGL, each half of the plot unless you move the border
- 3D view of the spectrum over time, which you can turn and zoom
- USB, LSB, CW, AM, synchronous AM and narrow FM
- Morse, RTTY and PSK31 decoded to text
- Clicks snap to signals, and the level, signal-to-noise ratio and width of the signal at the pointer are shown
- UTC time scale beside the waterfall
- Channel filter with selectable window function, stopband and transition width, and a plot of its response
- Constellation, phasor and eye diagram of the filtered signal, with symbol timing and carrier recovery
- Noise reduction, noise blanker, automatic and hand-placed notches, equaliser and squelch
- Works with the PhasentRX or any receiver that delivers I/Q to a stereo sound card input
- Tuning over USB or CAT, and gain control of the PhasentRX
- I/Q and audio recording, and playback of I/Q recordings
- Bookmarks, amateur band markers, and predefined or custom themes
- Band buttons in MHz, up to 6 m, that return to your last frequency and mode, for radios the app can tune
- Adapts to phones and small windows: panels open over the waterfall, band and mode are drop-downs
- Can be installed, and works without internet
- Settings kept in the browser, with export and import as a file

It needs Chrome, Edge or Chromium on a desktop computer. The current PhasentRX firmware delivers only about half of its samples over USB audio, so its reception is distorted for now; the app shows a notice when this happens. See [PLAN.md](PLAN.md) for the design and status.

## Run it

Needs Node.js 22 or newer and Rust with the `wasm32-unknown-unknown` target (installed automatically if you use [rustup](https://rustup.rs)).

```bash
make dev         # then open http://localhost:5173 in Chrome, Edge or Chromium
```

**Demo signals** works without a radio. With a PhasentRX, **Connect PhasentRX** asks for the radio's serial port, then for audio input.

### Other I/Q receiver

Choose **Custom** under **Radio**, on the start page or in the **Radio** section on the left. The settings are remembered.

| Setting | Meaning |
|---|---|
| I/Q input | The stereo sound card input, I left and Q right. **List audio inputs** asks the browser for permission first |
| Sample rate | How much of the band is visible. The browser may deliver less than you ask for; the app then shows a notice |
| Tuning: Set by hand | For receivers with a fixed or separately tuned oscillator. Enter its frequency under **Centre** |
| Tuning: CAT, serial | For radios with the `FA` frequency command, as used by Kenwood, Elecraft and newer Yaesu models. The app tunes the radio and follows its dial |
| Dial − LO | With CAT: how far the dial is above the middle of the I/Q signal, often 0 |

If signals are not where they should be, correct the oscillator's error:

1. Tune to a station whose carrier frequency you know, such as a time signal or a broadcast station, in AM or CW mode.
2. Choose **Calibrate to a carrier…** in the **Radio** section.
3. Enter the station's true frequency and choose **Set**. This fills in **Correction (ppm)**, which you can also change by hand.

If strong signals leave a weak mirror image on the other side of the centre, turn off the automatic I/Q balance there and adjust **Q level** and **Q phase** until the image disappears.

If signals appear mirrored around the centre, turn on **Swap I and Q** in the **Radio** section.

On Linux, your user needs access to the serial port (usually the `dialout` group). The Chromium snap also needs `sudo snap connect chromium:serial-port`, and `chromium:raw-usb` for bulk USB.

## Use it

| Action | How |
|---|---|
| Tune | Click the waterfall, Shift + scroll, or arrow keys (Shift for 10 steps) |
| Tune exactly to a signal | Click near it: in every mode except USB and LSB the dial goes to the carrier or the middle of the signal. `Z` or **Zero beat** does the same for the signal you hear. To turn it off, clear **Snap clicks to signals** under **Radio** |
| Measure a signal | Rest the pointer on it; see below |
| Set the frequency | Scroll or click a digit; double-click or type to enter kHz |
| Zoom | Scroll, the − and + buttons on the waterfall, or keys `+` and `-`; Shift + drag zooms to a range, **Full** or `0` shows everything |
| Pan | Drag |
| On a touch screen | Tap to tune, drag to pan, pinch to zoom, move two fingers to rotate the 3D view; tap the frequency to type it in kHz |
| Change the filter | Drag the passband edges in the spectrum |
| Choose a filter width | The buttons under **Filter**; `F` steps to the next wider one |
| Design the filter | **Filter design** on the left: window, stopband (Kaiser only) and transition width |
| See the spectrum in 3D | **3D** on the waterfall, or `D`; the button becomes **2D** and takes you back. See below |
| Look at a digital signal | **Signal view** on the waterfall, or `S`; see below |
| Change band | The MHz buttons above the spectrum; greyed out until the app controls a radio |
| Mode, mute | `1`–`7`, `M`; rest the pointer on a mode to see what it is for |
| Show or hide the panels | **« Receiver** and **View »** in the top row, or `R` receiver (left), `V` view (right), `P` both |
| Resize the panels or the spectrum | Drag the border; all the way to the edge hides it, double-click resets it. The spectrum keeps its share when the window changes; on a phone it starts lower than half |
| Bookmark | `B`, or **Bookmarks** on the left; click its label in the spectrum to return |
| Reduce noise | **Noise** on the left: noise reduction for hiss, blanker for clicks, **Automatic notch** for whistles in voice and AM |
| Remove one whistle | `N` or **Add notch**, then click the whistle; or Alt + click. Drag the notch to move it, and set its width or remove it under **Noise**. Works in every mode |
| Avoid interference beside an AM station | Choose SAM, then **Lower** or **Upper** under **Sideband** |
| Read Morse | Choose CW and tune to a signal; the text appears at the bottom of the waterfall. Turn it off with **Decode Morse** under **Filter** |
| Read RTTY or PSK31 | Choose DATA and click the signal; see below |
| Record | **Record** on the left, I/Q or audio, into a folder you choose |
| See all shortcuts | `?`, or **Shortcuts** at the bottom right |
| Make a theme | **Theme** on the right, then **Customise**; colours and font can be changed |

The bottom row shows whether reception works. **IQ** is the sample stream and **CTRL** the serial control: a filled circle is good, a square needs attention, a hollow circle is not in use. Lost samples and audio dropouts are highlighted for 10 seconds after a new one. More measurements are under **Diagnostics**.

I/Q recordings are stereo WAV files, I left and Q right. A name containing the frequency, such as `band_7050000Hz.wav`, sets the scale; the app's own recordings also carry it inside the file. Recordings are only saved when they are stopped, so do not close the tab first.

The band markers are for orientation; national rules differ.

### Time scale and measurements

The times beside the waterfall are in UTC, also in the 3D view. When a recording is played they show when it was made, or the position from its start if the file does not say. The label at the pointer gives the time of the row under it.

Rest the pointer on a signal to see:

- **Peak**: the exact frequency of its strongest part
- **Level** in dBFS, for the whole signal
- **S/N**: signal-to-noise ratio, with the noise in 2.5 kHz. This is the usual reference for digital modes, so narrow signals can be readable below 0 dB
- **Width**, which holds 99 % of the power

To turn these off, clear **Time scale** or **Measure the signal at the pointer** under **Display**.

### RTTY and PSK31

1. Choose **DATA**, or press `7`.
2. Under **Filter**, choose the **Decoder**. Amateur RTTY is nearly always **RTTY 45, shift 170**; some weather and press stations use **RTTY 50, shift 450**.
3. Click the signal. The dial shows the middle of the signal, not one of its tones. The text appears at the bottom of the waterfall, and the word **locked** shows that the decoder follows the signal.

If a strong RTTY signal gives only nonsense, try **Reverse**: some stations send with the two tones swapped.

To try it, start the demo signals and tune to PSK31 at 14,095 kHz or RTTY at 14,081.5 kHz.

### 3D view

![Signals as ridges in a landscape, with frequency along the front edge and time going back](docs/view-3d.png)

The view fills the area of the spectrum and the waterfall. Frequency runs along the front edge, the newest spectrum is in front and older ones move back, and height and colour show the level.

- **Rotate** by dragging with the right mouse button, or with Ctrl + drag. Double-click with the right button to reset the direction.
- **Look closer at an area** by scrolling with the pointer on it, then drag with the left button to pan. **Full** or `0` shows everything again. A short guide in the corner lists the controls until you close it.
- **Tune** with a click. A line on the surface shows the frequency that a click will tune to. It follows the floor below the pointer, so to tune to a tall signal, point at its foot rather than its top.

The view shows the last 320 rows, about 11 seconds at 30 rows per second. A lower **Speed** under **Display** shows a longer time.

### Signal view

![Four clusters of points beside the waterfall, one for each phase of a QPSK signal](docs/signal-view.png)

The view shows the signal after the channel filter, so the filter's edges and shape decide what you see.

1. Tune so that the dashed line, the middle of the passband, is in the middle of the signal, and make the filter a little wider than the signal. CW mode is handy for narrow signals, because its passband is centred on the dial.
2. Enter the symbols per second, for example 31.25 for PSK31 or 45.45 for RTTY.
3. For phase-shift keying choose BPSK, QPSK or 8PSK under **Carrier recovery**. Without it, a small tuning error makes the points turn into a ring. For frequency-shift keying set **Signal** to **Frequency (FSK)** and use the eye diagram.

| Diagram | Shows |
|---|---|
| Constellation | I against Q at the middle of each symbol: tight clusters mean a clean signal |
| Phasor | The signal as an arrow with its length and angle, and the path it has taken |
| Eye | Pairs of symbols on top of each other: the more open the eye, the safer the reading |

The timing follows the changes in level that shaped signals such as PSK31 have. The demo signals include PSK31, which is BPSK, at 14,095 kHz (31.25 symbols/s), QPSK at 14,104 kHz (500) and RTTY, which is FSK, at 14,081.5 kHz (45.45, shift 170 Hz). To read their text, use DATA mode.

### Use it without internet

After the first visit the app starts without a network. **Install app…** on the start page also gives it its own window and icon. When a new version has been downloaded, a notice offers to restart; otherwise it takes over once all of the app's windows have been closed.

## Develop

```bash
make test           # DSP and app logic
make test-browser   # real browser, includes a simulated radio
make build          # release build in web/dist
```

Run `make` for all targets. The version shown in the top row comes from [web/package.json](web/package.json); [AGENTS.md](AGENTS.md) says when to raise it. Playwright needs its browser once: `cd web && npx playwright install chromium`. Or set `CHROME` to the path of an installed one.

Every push to `main` is tested, built and published to [GitHub Pages](https://llatva.github.io/phasent-web-sdr/) by [this workflow](.github/workflows/pages.yml). In a fork, first set **Settings → Pages → Source** to **GitHub Actions**.

`web/dist` also works on any other static host with HTTPS, in any folder. If the host does not send the headers in [web/public/_headers](web/public/_headers), the page reloads itself once on the first visit.

The proposed firmware interface for full-bandwidth I/Q is in [docs/iq-protocol.md](docs/iq-protocol.md).

## Licence

Copyright (C) 2026 Lasse Latva (OH3HZB)

This program is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version.

This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See [LICENSE](LICENSE) for the full text.

The licences of the included software are listed in `THIRD-PARTY-NOTICES.txt`, which the build creates and the start page links to.

The retro themes use a widened version of the font VT323, made with [scripts/widen-retro-font.py](scripts/widen-retro-font.py), under the [SIL Open Font License](web/public/VT323-LICENSE.txt).
