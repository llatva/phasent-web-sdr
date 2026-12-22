# Bulk I/Q stream, version 1

Proposed format for the raw I/Q interface between PhasentRX firmware and the web app. The app side is implemented in [web/src/sources/iq-protocol.ts](../web/src/sources/iq-protocol.ts). The firmware side is not implemented yet.

**USB:** one vendor-class interface (class `0xFF`) with one bulk IN endpoint. The device sends while the interface is claimed and the endpoint is being read. If the host is slow, the device drops whole blocks and keeps counting samples.

**Block:** a header followed by samples. Blocks may start anywhere in a transfer. All fields are little-endian.

| Offset | Type | Field |
|---:|---|---|
| 0 | u32 | Magic `0x31514950` (`PIQ1`) |
| 4 | u8 | Version, 1 |
| 5 | u8 | Header length in bytes, 32 or more; the app skips fields it does not know |
| 6 | u8 | Bits per sample, 16 or 24 |
| 7 | u8 | Flags: 1 = overrun before this block, 2 = ADC clipped, 4 = retuning |
| 8 | u32 | Block sequence number |
| 12 | u32 | Sample rate in Hz |
| 16 | u32 | LO frequency in Hz: the centre of the spectrum, not the dial |
| 20 | u64 | Index of the first frame, counting every frame since the stream started, including dropped ones |
| 28 | u16 | Frames in this block, 1 to 2048 |
| 30 | u16 | Reserved, 0 |

Samples follow as signed integers, I then Q for each frame. 24-bit samples are packed into three bytes.

At 93.75 kHz, blocks of 256 frames (2.7 ms) cost about 3 % overhead at 16-bit.
