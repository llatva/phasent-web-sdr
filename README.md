# phasent-web-sdr

Operate the PhasentRX SDR in the browser: waterfall, demodulation and radio control, with no server-side processing. See [PLAN.md](PLAN.md) for the design and status.

## Run it

Needs Node.js 22 or newer and Rust with the `wasm32-unknown-unknown` target (installed automatically if you use [rustup](https://rustup.rs)).

```bash
make dev         # then open http://localhost:5173 in Chrome, Edge or Chromium
```

**Demo signals** works without a radio. **Connect PhasentRX** asks for the radio's serial port, then for audio input.

On Linux, your user needs access to the serial port (usually the `dialout` group). The Chromium snap also needs `sudo snap connect chromium:serial-port`, and `chromium:raw-usb` for bulk USB.

## Use it

| Action | How |
|---|---|
| Tune | Click the waterfall, Shift + scroll, or arrow keys (Shift for 10 steps) |
| Set the frequency | Scroll or click a digit; double-click or type to enter kHz |
| Zoom and pan | Scroll; drag |
| Change the filter | Drag the passband edges in the spectrum |
| Mode, mute | `1`–`6`, `M` |
| Show or hide the panels | `R` receiver (left), `V` view (right), `P` both |
| Resize the panels or the spectrum | Drag the border; all the way to the edge hides it, double-click resets it |
| Bookmark | `B`, or **Bookmarks** on the left; click its label in the spectrum to return |
| Reduce noise | **Noise** on the left: noise reduction for hiss, blanker for clicks, notch for whistles |
| Read Morse | Choose CW and tune to a signal; the text appears at the bottom of the waterfall. Turn it off with **Decode Morse** under **Filter** |
| Record | **Record** on the left, I/Q or audio, into a folder you choose |
| Make a theme | **Theme** on the right, then **Customise** |

The bottom row shows whether reception works. **IQ** is the sample stream and **CTRL** the serial control: a filled circle is good, a square needs attention, a hollow circle is not in use. Lost samples and audio dropouts are highlighted for 10 seconds after a new one. More measurements are under **Diagnostics**.

I/Q recordings are stereo WAV files, I left and Q right. A name containing the frequency, such as `band_7050000Hz.wav`, sets the scale; the app's own recordings also carry it inside the file. Recordings are only saved when they are stopped, so do not close the tab first.

The band markers are for orientation; national rules differ.

## Develop

```bash
make test           # DSP and app logic
make test-browser   # real browser, includes a simulated radio
make build          # release build in web/dist
```

Run `make` for all targets. Playwright needs its browser once: `cd web && npx playwright install chromium`. Or set `CHROME` to the path of an installed one.

Deploy `web/dist` to any static host that sends the headers in [web/public/_headers](web/public/_headers). Cloudflare Pages and Netlify read that file directly.

The proposed firmware interface for full-bandwidth I/Q is in [docs/iq-protocol.md](docs/iq-protocol.md).
