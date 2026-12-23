//! Flat C interface for the web workers. Each worker instantiates its own copy
//! of this module and uses either the `rx_*` or the `spec_*` half, on one
//! thread, so plain statics are safe here.

use phasent_dsp::{
    fir::{response_db, FilterSpec, Window},
    receiver::{channel_rate, Mode, Receiver},
    scope::{ScopeSpec, ROW},
    spectrum::Spectrum,
};
use std::ptr::addr_of_mut;

/// Largest block accepted by one call, in I/Q frames.
const MAX_FRAMES: usize = 4096;
const MAX_AUDIO: usize = 32768;

static mut INPUT: [f32; 2 * MAX_FRAMES] = [0.0; 2 * MAX_FRAMES];
static mut AUDIO: [f32; MAX_AUDIO] = [0.0; MAX_AUDIO];
/// Decoded Morse, UTF-8. A block yields a few characters at most.
static mut TEXT: [u8; 1024] = [0; 1024];
/// Rows for the signal views, see `phasent_dsp::scope`.
static mut SCOPE: [f32; ROW * MAX_FRAMES] = [0.0; ROW * MAX_FRAMES];
static mut RX: Option<Receiver> = None;
static mut SPEC: Option<Spectrum> = None;

fn rx() -> &'static mut Receiver {
    unsafe { (*addr_of_mut!(RX)).as_mut().expect("rx_init not called") }
}

fn spec() -> &'static mut Spectrum {
    unsafe { (*addr_of_mut!(SPEC)).as_mut().expect("spec_init not called") }
}

fn input(frames: usize) -> &'static [f32] {
    unsafe { &(&*addr_of_mut!(INPUT))[..2 * frames.min(MAX_FRAMES)] }
}

#[no_mangle]
pub extern "C" fn max_frames() -> usize {
    MAX_FRAMES
}

#[no_mangle]
pub extern "C" fn input_ptr() -> *mut f32 {
    addr_of_mut!(INPUT) as *mut f32
}

#[no_mangle]
pub extern "C" fn audio_ptr() -> *const f32 {
    addr_of_mut!(AUDIO) as *const f32
}

#[no_mangle]
pub extern "C" fn rx_init(rate: f64, out_rate: f64) {
    unsafe { *addr_of_mut!(RX) = Some(Receiver::new(rate, out_rate)) }
}

#[no_mangle]
pub extern "C" fn rx_process(frames: usize) -> usize {
    rx().process(input(frames), unsafe { &mut *addr_of_mut!(AUDIO) })
}

#[no_mangle]
pub extern "C" fn rx_set_offset(hz: f64) {
    rx().set_offset(hz)
}

#[no_mangle]
pub extern "C" fn rx_set_mode(mode: u32, lo: f64, hi: f64, pitch: f64) {
    rx().set_mode(Mode::from_u32(mode), lo, hi, pitch)
}

#[no_mangle]
pub extern "C" fn rx_set_agc(release_ms: f64, manual_db: f64) {
    rx().set_agc(release_ms, manual_db)
}

#[no_mangle]
pub extern "C" fn rx_set_eq(band: usize, gain_db: f64) {
    rx().set_eq(band, gain_db)
}

#[no_mangle]
pub extern "C" fn rx_set_volume(v: f64) {
    rx().set_volume(v)
}

#[no_mangle]
pub extern "C" fn rx_set_squelch(dbfs: f64) {
    rx().set_squelch(dbfs)
}

#[no_mangle]
pub extern "C" fn rx_set_balance(auto: u32, gain_db: f64, phase_deg: f64) {
    rx().set_balance(auto != 0, gain_db, phase_deg)
}

#[no_mangle]
pub extern "C" fn rx_balance_gain() -> f32 {
    rx().balance().0
}

#[no_mangle]
pub extern "C" fn rx_balance_phase() -> f32 {
    rx().balance().1
}

#[no_mangle]
pub extern "C" fn rx_set_noise(blank: f64, reduction_db: f64, notch: u32) {
    rx().set_noise(blank, reduction_db, notch != 0)
}

#[no_mangle]
pub extern "C" fn rx_set_trim(trim: f64) {
    rx().set_trim(trim)
}

#[no_mangle]
pub extern "C" fn rx_level() -> f32 {
    rx().level_dbfs()
}

/// Bit 0: squelch open. Bit 1: synchronous AM locked.
#[no_mangle]
pub extern "C" fn rx_flags() -> u32 {
    rx().squelch_open() as u32 | (rx().sam_locked() as u32) << 1
}

#[no_mangle]
pub extern "C" fn rx_set_cw_decoder(on: u32) {
    rx().set_cw_decoder(on != 0)
}

/// Moves newly decoded text to `rx_cw_text_ptr` and returns its length in bytes.
#[no_mangle]
pub extern "C" fn rx_cw_text() -> usize {
    let text = rx().take_cw_text();
    let to = unsafe { &mut *addr_of_mut!(TEXT) };
    let mut n = text.len().min(to.len());
    while !text.is_char_boundary(n) {
        n -= 1;
    }
    to[..n].copy_from_slice(&text.as_bytes()[..n]);
    n
}

#[no_mangle]
pub extern "C" fn rx_cw_text_ptr() -> *const u8 {
    addr_of_mut!(TEXT) as *const u8
}

/// Words per minute; 0 without a signal.
#[no_mangle]
pub extern "C" fn rx_cw_wpm() -> f32 {
    rx().cw_wpm()
}

fn filter_spec(window: u32, stop_db: f64, transition: f64) -> FilterSpec {
    FilterSpec { window: Window::from_u32(window), stop_db, transition }
}

#[no_mangle]
pub extern "C" fn rx_set_filter(window: u32, stop_db: f64, transition: f64) {
    rx().set_filter(filter_spec(window, stop_db, transition))
}

/// Designs the filter that the receiver would use, and writes its response to
/// `audio_ptr`: `points` values in dB from the middle of the passband to
/// `span` Hz away, then the channel's sample rate. Returns the filter length.
#[no_mangle]
pub extern "C" fn filter_response(
    rate: f64, mode: u32, width: f64, window: u32, stop_db: f64, transition: f64, span: f64, points: usize,
) -> usize {
    let out = unsafe { &mut *addr_of_mut!(AUDIO) };
    let (_, low) = channel_rate(rate, Mode::from_u32(mode));
    let mut taps = Vec::new();
    filter_spec(window, stop_db, transition).design(&mut taps, width / 2.0, low);
    let points = points.clamp(2, 4096);
    for (k, y) in out[..points].iter_mut().enumerate() {
        *y = response_db(&taps, span * k as f64 / (points - 1) as f64 / low) as f32;
    }
    out[points] = low as f32;
    taps.len()
}

#[no_mangle]
pub extern "C" fn rx_set_scope(on: u32, baud: f64, order: u32, fsk: u32) {
    rx().set_scope((on != 0).then_some(ScopeSpec { baud, order, fsk: fsk != 0 }))
}

/// Moves the newest rows to `rx_scope_ptr` and returns their number.
#[no_mangle]
pub extern "C" fn rx_scope() -> usize {
    rx().scope().map_or(0, |s| s.take(unsafe { &mut *addr_of_mut!(SCOPE) }))
}

#[no_mangle]
pub extern "C" fn rx_scope_ptr() -> *const f32 {
    addr_of_mut!(SCOPE) as *const f32
}

#[no_mangle]
pub extern "C" fn rx_scope_carrier() -> f64 {
    rx().scope().map_or(0.0, |s| s.carrier_hz())
}

#[no_mangle]
pub extern "C" fn rx_scope_lock() -> f64 {
    rx().scope().map_or(0.0, |s| s.lock())
}

#[no_mangle]
pub extern "C" fn spec_init(n: usize) {
    unsafe { *addr_of_mut!(SPEC) = Some(Spectrum::new(n)) }
}

#[no_mangle]
pub extern "C" fn spec_feed(frames: usize, gain: f32, phase: f32) {
    spec().feed(input(frames), gain, phase)
}

#[no_mangle]
pub extern "C" fn spec_compute(avg: f32, decay: f32) {
    spec().compute(avg, decay)
}

/// 2N bytes: the row and its maximum pyramid.
#[no_mangle]
pub extern "C" fn spec_levels() -> *const u8 {
    spec().levels().as_ptr()
}

#[no_mangle]
pub extern "C" fn spec_floor() -> f32 {
    spec().floor()
}

#[no_mangle]
pub extern "C" fn spec_columns(start: f64, end: f64, width: usize) -> *const f32 {
    spec().columns(start, end, width).as_ptr()
}

#[no_mangle]
pub extern "C" fn spec_reset_trace() {
    spec().reset_trace()
}
