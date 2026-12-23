use std::collections::VecDeque;
use std::f32::consts::PI;
use std::thread;
use std::time::Duration;
use tauri::AppHandle;

const FFT_SIZE: usize = 1024;
const BANDS: usize = 24;
const POLL_MS: u64 = 33; // ~30 FPS

fn fft_radix2(re: &mut [f32; FFT_SIZE], im: &mut [f32; FFT_SIZE]) {
    let mut j = 0usize;
    for i in 1..FFT_SIZE {
        let mut bit = FFT_SIZE >> 1;
        while j & bit != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j ^= bit;
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }

    let mut len = 2;
    while len <= FFT_SIZE {
        let ang = -2.0 * PI / len as f32;
        let (wlen_re, wlen_im) = (ang.cos(), ang.sin());
        let half = len / 2;
        let mut i = 0;
        while i < FFT_SIZE {
            let (mut w_re, mut w_im) = (1.0f32, 0.0f32);
            for k in 0..half {
                let u_re = re[i + k];
                let u_im = im[i + k];
                let v_re = re[i + k + half] * w_re - im[i + k + half] * w_im;
                let v_im = re[i + k + half] * w_im + im[i + k + half] * w_re;
                re[i + k] = u_re + v_re;
                im[i + k] = u_im + v_im;
                re[i + k + half] = u_re - v_re;
                im[i + k + half] = u_im - v_im;
                let next_re = w_re * wlen_re - w_im * wlen_im;
                w_im = w_re * wlen_im + w_im * wlen_re;
                w_re = next_re;
            }
            i += len;
        }
        len <<= 1;
    }
}

fn compute_bands(
    ring: &[f32; FFT_SIZE],
    write_pos: usize,
    hann: &[f32; FFT_SIZE],
    sample_rate: f32,
) -> ([f32; BANDS], f32) {
    let mut re = [0.0f32; FFT_SIZE];
    let mut im = [0.0f32; FFT_SIZE];

    for i in 0..FFT_SIZE {
        let idx = (write_pos + i) % FFT_SIZE;
        re[i] = ring[idx] * hann[i];
    }

    fft_radix2(&mut re, &mut im);

    let bin_hz = sample_rate / FFT_SIZE as f32;
    let half = FFT_SIZE / 2;
    let f_min = 50.0f32;
    let f_max = 14_000.0f32.min(sample_rate * 0.45);
    let norm = FFT_SIZE as f32 * 0.25; // Bù hệ số Hann + FFT 1 phía

    let mut bands = [0.0f32; BANDS];
    let mut max_val = 0.0f32;

    for b in 0..BANDS {
        let f0 = f_min * (f_max / f_min).powf(b as f32 / BANDS as f32);
        let f1 = f_min * (f_max / f_min).powf((b + 1) as f32 / BANDS as f32);
        let b0 = ((f0 / bin_hz).floor() as usize).clamp(1, half - 1);
        let b1 = ((f1 / bin_hz).ceil() as usize).clamp(b0 + 1, half);

        let mut peak = 0.0f32;
        for k in b0..b1 {
            let mag = (re[k] * re[k] + im[k] * im[k]).sqrt() / norm;
            if mag > peak {
                peak = mag;
            }
        }

        // Quy đổi dB (-52 dB -> -6 dB) để sóng nhảy đẹp theo tai người
        let db = 20.0 * peak.max(1e-6).log10();
        let tilt = 0.85 + 0.35 * (b as f32 / BANDS as f32);
        let v = (((db + 52.0) / 46.0) * tilt).clamp(0.0, 1.0);
        bands[b] = v;
        if v > max_val {
            max_val = v;
        }
    }

    (bands, max_val)
}

#[cfg(windows)]
fn run_loopback(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    use tauri::Emitter;
    use wasapi::{initialize_mta, DeviceEnumerator, Direction, SampleType, StreamMode, WaveFormat};

    let _ = initialize_mta();

    let enumerator = DeviceEnumerator::new()?;
    let device = enumerator.get_default_device(Direction::Render)?;
    let mut audio_client = device.get_iaudioclient()?;
    let mix_fmt = audio_client.get_mixformat()?;

    let sample_rate = mix_fmt.get_samplespersec() as usize;
    let channels = mix_fmt.get_nchannels().clamp(1, 2) as usize;
    let desired = WaveFormat::new(32, 32, SampleType::Float, sample_rate, channels, None);
    let mode = StreamMode::PollingShared {
        autoconvert: true,
        buffer_duration_hns: 200_000, // 20 ms
    };

    audio_client.initialize_client(&desired, Direction::Capture, mode, None)?;
    let capture_client = audio_client.get_audiocaptureclient()?;
    audio_client.start_stream()?;

    let frame_bytes = channels * 4;
    let max_queue_bytes = FFT_SIZE * frame_bytes;
    let mut byte_queue: VecDeque<u8> = VecDeque::with_capacity(max_queue_bytes * 2);
    let mut ring = [0.0f32; FFT_SIZE];
    let mut write_pos = 0usize;

    let mut hann = [0.0f32; FFT_SIZE];
    for i in 0..FFT_SIZE {
        hann[i] = 0.5 * (1.0 - (2.0 * PI * i as f32 / (FFT_SIZE - 1) as f32).cos());
    }

    loop {
        let mut got_audio = false;
        while let Some(frames) = capture_client.get_next_packet_size()? {
            if frames == 0 {
                break;
            }
            let _ = capture_client.read_from_device_to_deque(&mut byte_queue)?;
            got_audio = true;
        }

        // Bỏ dữ liệu cũ nếu bị dồn buffer (tránh trễ nhịp)
        if byte_queue.len() > max_queue_bytes {
            let drop_bytes = ((byte_queue.len() - max_queue_bytes) / frame_bytes) * frame_bytes;
            byte_queue.drain(..drop_bytes);
        }

        if got_audio {
            while byte_queue.len() >= frame_bytes {
                let mut mono = 0.0f32;
                for _ in 0..channels {
                    let b0 = byte_queue.pop_front().unwrap();
                    let b1 = byte_queue.pop_front().unwrap();
                    let b2 = byte_queue.pop_front().unwrap();
                    let b3 = byte_queue.pop_front().unwrap();
                    let s = f32::from_le_bytes([b0, b1, b2, b3]);
                    mono += if s.is_finite() { s.clamp(-1.0, 1.0) } else { 0.0 };
                }
                ring[write_pos] = mono / channels as f32;
                write_pos = (write_pos + 1) % FFT_SIZE;
            }
        } else {
            // Không có packet âm thanh mới thì giảm dần về 0
            for s in ring.iter_mut() {
                *s *= 0.65;
            }
        }

        let (bands, max_val) = compute_bands(&ring, write_pos, &hann, sample_rate as f32);
        if max_val > 0.02 {
            let _ = app.emit("stheno://audio-bands", bands.to_vec());
        }

        thread::sleep(Duration::from_millis(POLL_MS));
    }
}

#[cfg(windows)]
pub fn spawn_monitor(app: AppHandle) {
    thread::spawn(move || loop {
        if let Err(err) = run_loopback(&app) {
            eprintln!("[Stheno Audio] Loopback lỗi, thử lại sau 2s: {err}");
            thread::sleep(Duration::from_secs(2));
        }
    });
}

#[cfg(not(windows))]
pub fn spawn_monitor(_app: AppHandle) {}