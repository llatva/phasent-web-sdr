//! PhasentRX receiver DSP. No browser dependencies, so everything here can be
//! tested natively. Levels are relative to full scale: a complex tone of
//! amplitude 1.0 is 0 dBFS.

pub mod agc;
pub mod blanker;
pub mod cw;
pub mod denoise;
pub mod digi;
pub mod eq;
pub mod fir;
pub mod frontend;
pub mod notch;
pub mod osc;
pub mod receiver;
pub mod resample;
pub mod scope;
pub mod spectrum;
