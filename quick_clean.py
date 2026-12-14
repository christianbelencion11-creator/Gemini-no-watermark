"""Parallel drag-and-drop CLI cleaner for Gemini images and Veo/Flow videos."""
from concurrent.futures import ThreadPoolExecutor, as_completed
import json
import os
import pathlib
import subprocess
import sys
import threading

import numpy as np
from PIL import Image

IMAGE_EXTS = {'.png', '.jpg', '.jpeg', '.webp', '.bmp'}
VIDEO_EXTS = {'.mp4', '.mov', '.webm', '.mkv', '.avi'}
ALPHA_THRESHOLD = 0.002
MAX_ALPHA = 0.99
ASSETS_DIR = pathlib.Path(__file__).resolve().parent / 'assets'
_PRINT_LOCK = threading.Lock()
_MASK_LOCK = threading.Lock()
_MASK_CACHE = {}


def load_mask(size: int) -> np.ndarray:
    with _MASK_LOCK:
        cached = _MASK_CACHE.get(size)
        if cached is not None:
            return cached
        mask_path = ASSETS_DIR / ('bg_48.png' if size <= 48 else 'bg_96.png')
        im = Image.open(mask_path).convert('RGB').resize((size, size), Image.Resampling.LANCZOS)
        arr = np.asarray(im, dtype=np.float32)
        alpha = np.max(arr, axis=2) / 255.0
        _MASK_CACHE[size] = alpha
        return alpha


def get_image_base(width: int, height: int):
    min_dim = min(width, height)
    ratio = min_dim / 1536.0
    size = max(16, round(96 * ratio))
    margin = max(8, round(64 * ratio))
    return size, max(0, width - margin - size), max(0, height - margin - size)


def get_veo_base(width: int, height: int):
    base = min(width, height)
    size = max(24, min(round(base / 15.0), base))
    margin = round(base / 10.0)
    return size, max(0, width - margin - size), max(0, height - margin - size)


def evaluate_match(rgb: np.ndarray, x: int, y: int, size: int, alphas: np.ndarray, grad_mag: np.ndarray) -> float:
    h, w, _ = rgb.shape
    if x < 0 or y < 0 or x + size > w or y + size > h or size <= 0:
        return -1.0

    step = 2 if size > 80 else 1
    patch = rgb[y:y + size, x:x + size].astype(np.float32)
    lum_full = 0.299 * patch[:, :, 0] + 0.587 * patch[:, :, 1] + 0.114 * patch[:, :, 2]

    lum = lum_full[::step, ::step]
    a = alphas[::step, ::step]
    var_l = float(np.var(lum))
    var_a = float(np.var(a))
    if var_a <= 1e-4:
        return 0.0

    ncc_white = 0.0
    if var_l > 0.5:
        cov = float(np.mean((lum - np.mean(lum)) * (a - np.mean(a))))
        ncc_white = cov / float(np.sqrt(var_l * var_a))

    ncc_dark = 0.0
    inv_lum = 255.0 - lum
    var_inv = float(np.var(inv_lum))
    if var_inv > 0.5 and float(np.mean(lum)) > 160.0:
        cov_inv = float(np.mean((inv_lum - np.mean(inv_lum)) * (a - np.mean(a))))
        ncc_dark = cov_inv / float(np.sqrt(var_inv * var_a))

    ncc_lum = max(ncc_white, ncc_dark)

    ncc_grad = 0.0
    if size > 4:
        gx = lum_full[1:-1, 2:] - lum_full[1:-1, :-2]
        gy = lum_full[2:, 1:-1] - lum_full[:-2, 1:-1]
        img_grad = np.sqrt(gx * gx + gy * gy)[::step, ::step]
        a_grad = grad_mag[1:-1, 1:-1][::step, ::step]
        vg = float(np.var(img_grad))
        va = float(np.var(a_grad))
        if vg > 0.5 and va > 1e-4:
            cov_g = float(np.mean((img_grad - np.mean(img_grad)) * (a_grad - np.mean(a_grad))))
            ncc_grad = max(0.0, cov_g / float(np.sqrt(vg * va)))

    fused = ncc_lum * 0.65 + ncc_grad * 0.35
    if var_l < 20.0:
        fused = max(fused, ncc_lum * 0.40 + ncc_grad * 0.60)
    return max(0.0, fused)


def grad_magnitude(alphas: np.ndarray) -> np.ndarray:
    g = np.zeros_like(alphas)
    gx = alphas[1:-1, 2:] - alphas[1:-1, :-2]
    gy = alphas[2:, 1:-1] - alphas[:-2, 1:-1]
    g[1:-1, 1:-1] = np.sqrt(gx * gx + gy * gy)
    return g


def detect_box(rgb: np.ndarray, is_video: bool):
    h, w, _ = rgb.shape
    min_dim = min(w, h)
    templates = {}

    def get_tpl(sz: int):
        if sz not in templates:
            a = load_mask(sz)
            templates[sz] = (a, grad_magnitude(a))
        return templates[sz]

    if is_video:
        base_size, base_x, base_y = get_veo_base(w, h)
        families = [
            ('Omni/Flow Adaptive', base_size,
             lambda s: (max(0, min(w - s, base_x + round(-24 * (min_dim / 720.0)))),
                        max(0, min(h - s, base_y + round(-24 * (min_dim / 720.0))))),
             0.6, 1.06),
            ('Veo Corner', base_size,
             lambda s: (max(0, min(w - s, base_x)), max(0, min(h - s, base_y))),
             0.6, 1.02),
            ('Sparkle Video', max(24, round(96 * (min_dim / 1536.0))),
             lambda s: (max(0, w - max(16, round(192 * (min_dim / 1536.0))) - s),
                        max(0, h - max(16, round(192 * (min_dim / 1536.0))) - s)),
             0.6, 1.01),
        ]
        scales = [0.65, 0.85, 1.0, 1.2, 1.45]
        fine_ratios = [0.92, 1.0, 1.08]
    else:
        base_ratio = min_dim / 1536.0
        base_size, _, _ = get_image_base(w, h)
        families = [
            ('Gemini/Nano Banana Adaptive', base_size,
             lambda s: (max(0, w - max(8, round(192 * base_ratio)) - s),
                        max(0, h - max(8, round(192 * base_ratio)) - s)),
             0.6, 1.08),
            ('Classic Corner Adaptive', base_size,
             lambda s: (max(0, w - max(8, round(64 * base_ratio)) - s),
                        max(0, h - max(8, round(64 * base_ratio)) - s)),
             1.0, 1.04),
            ('Gemini/Nano Banana 96px', 96,
             lambda s: (max(0, w - (192 if min_dim >= 1400 else round(128 * max(0.5, min_dim / 1024.0))) - s),
                        max(0, h - (192 if min_dim >= 1400 else round(128 * max(0.5, min_dim / 1024.0))) - s)),
             0.6, 1.02),
            ('Classic Corner 96px', 96,
             lambda s: (max(0, w - (64 if min_dim >= 1024 else 32) - s),
                        max(0, h - (64 if min_dim >= 1024 else 32) - s)),
             1.0, 1.01),
        ]
        scales = [0.55, 0.70, 0.85, 1.0, 1.15, 1.30, 1.50, 1.70]
        fine_ratios = [0.90, 0.95, 1.0, 1.05, 1.10]

    best = None
    best_score = -1.0
    max_s = min_dim - 8
    for name, b_sz, pos_fn, gain, prior in families:
        for sc in scales:
            s = max(16, min(round(b_sz * sc), max_s))
            px, py = pos_fn(s)
            a, gm = get_tpl(s)
            score = evaluate_match(rgb, px, py, s, a, gm) * prior
            if score > best_score:
                best_score = score
                best = (name, px, py, s, gain, prior)

    if best and best_score > 0.05:
        name, bx, by, bs, gain, prior = best
        rx, ry, rs, r_score = bx, by, bs, best_score
        for sz in sorted({max(16, min(max_s, round(bs * r))) for r in fine_ratios}):
            a, gm = get_tpl(sz)
            for dy in range(-16, 17, 4):
                for dx in range(-16, 17, 4):
                    tx = max(0, min(w - sz, bx + dx))
                    ty = max(0, min(h - sz, by + dy))
                    sc = evaluate_match(rgb, tx, ty, sz, a, gm) * prior
                    if sc > r_score:
                        r_score, rx, ry, rs = sc, tx, ty, sz
        return name, rx, ry, rs, gain, min(1.0, r_score)

    if is_video:
        s, bx, by = get_veo_base(w, h)
        off = round(-24 * (min_dim / 720.0))
        return 'Omni/Flow Default', max(0, min(w - s, bx + off)), max(0, min(h - s, by + off)), s, 0.6, 0.0
    base_ratio = min_dim / 1536.0
    s, _, _ = get_image_base(w, h)
    m = max(8, round(192 * base_ratio))
    return 'Gemini/Nano Banana Default', max(0, w - m - s), max(0, h - m - s), s, 0.6, 0.0


def unblend_patch(patch_u8: np.ndarray, alpha_2d: np.ndarray, gain: float) -> np.ndarray:
    a = np.clip(alpha_2d * gain, 0.0, MAX_ALPHA)
    mask = a >= ALPHA_THRESHOLD
    if not np.any(mask):
        return patch_u8
    out = patch_u8.astype(np.float32)
    a3 = a[:, :, None]
    inv = np.where(mask[:, :, None], 1.0 - a3, 1.0)
    sub = np.where(mask[:, :, None], a3 * 255.0, 0.0)
    cleaned = (out - sub) / inv
    return np.clip(np.rint(cleaned), 0, 255).astype(np.uint8)


def output_path_for(src: pathlib.Path, ext: str) -> pathlib.Path:
    out_dir = src.parent / 'no watermark'
    out_dir.mkdir(parents=True, exist_ok=True)
    return out_dir / f'{src.stem} no watermark{ext}'


def clean_image_file(path: pathlib.Path) -> pathlib.Path:
    im = Image.open(path)
    has_alpha = im.mode in ('RGBA', 'LA') or ('transparency' in im.info)
    rgba = im.convert('RGBA') if has_alpha else None
    rgb = np.array(im.convert('RGB'), copy=True)

    name, x, y, size, gain, score = detect_box(rgb, is_video=False)
    alpha = load_mask(size)
    rgb[y:y + size, x:x + size] = unblend_patch(rgb[y:y + size, x:x + size], alpha, gain)

    ext = '.png' if path.suffix.lower() == '.png' else path.suffix
    out_path = output_path_for(path, ext)
    if rgba is not None:
        out_arr = np.array(rgba, copy=True)
        out_arr[:, :, :3] = rgb
        Image.fromarray(out_arr, 'RGBA').save(out_path, quality=95)
    else:
        Image.fromarray(rgb, 'RGB').save(out_path, quality=95)

    with _PRINT_LOCK:
        print(f'  [OK] {path.name} -> no watermark/{out_path.name} ({name}, {size}px @ {x},{y}, score={score:.0%})', flush=True)
    return out_path


def probe_video(path: pathlib.Path):
    cmd = [
        'ffprobe', '-v', 'error', '-select_streams', 'v:0',
        '-show_entries', 'stream=width,height,r_frame_rate,nb_frames:format=duration',
        '-of', 'json', str(path),
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, check=True)
    info = json.loads(res.stdout)
    stream = info['streams'][0]
    w, h = int(stream['width']), int(stream['height'])
    fps_str = stream.get('r_frame_rate', '30/1')
    dur = float(info.get('format', {}).get('duration', 0) or 0)
    return w, h, fps_str, dur


def sample_video_frame(path: pathlib.Path, w: int, h: int, seek_sec: float) -> np.ndarray:
    cmd = [
        'ffmpeg', '-v', 'error', '-ss', f'{seek_sec:.3f}', '-i', str(path),
        '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-',
    ]
    raw = subprocess.run(cmd, capture_output=True, check=True).stdout
    return np.frombuffer(raw, dtype=np.uint8).reshape((h, w, 3)).copy()


def clean_video_file(path: pathlib.Path) -> pathlib.Path:
    w, h, fps_str, dur = probe_video(path)
    seek = min(max(dur * 0.35, 0.1), max(0.1, dur - 0.1)) if dur > 0.2 else 0.0
    sample = sample_video_frame(path, w, h, seek)

    name, x, y, size, gain, score = detect_box(sample, is_video=True)
    alpha = load_mask(size)

    out_path = output_path_for(path, '.mp4')
    dec_cmd = [
        'ffmpeg', '-v', 'error', '-i', str(path),
        '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-',
    ]
    enc_cmd = [
        'ffmpeg', '-y', '-v', 'error',
        '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{w}x{h}', '-r', fps_str, '-i', '-',
        '-i', str(path),
        '-map', '0:v:0', '-map', '1:a?',
        '-c:v', 'libx264', '-crf', '16', '-preset', 'fast', '-pix_fmt', 'yuv420p',
        '-c:a', 'copy', '-movflags', '+faststart',
        str(out_path),
    ]

    frame_bytes = w * h * 3
    dec = subprocess.Popen(dec_cmd, stdout=subprocess.PIPE)
    enc = subprocess.Popen(enc_cmd, stdin=subprocess.PIPE)

    count = 0
    try:
        while True:
            buf = dec.stdout.read(frame_bytes)
            if not buf or len(buf) < frame_bytes:
                break
            frame = np.frombuffer(buf, dtype=np.uint8).reshape((h, w, 3)).copy()
            frame[y:y + size, x:x + size] = unblend_patch(frame[y:y + size, x:x + size], alpha, gain)
            enc.stdin.write(frame.tobytes())
            count += 1
    finally:
        dec.stdout.close()
        enc.stdin.close()
        dec.wait()
        enc_rc = enc.wait()

    if enc_rc != 0:
        raise RuntimeError(f'FFmpeg encoding failed for {path.name} (exit {enc_rc})')

    with _PRINT_LOCK:
        print(f'  [OK] {path.name} -> no watermark/{out_path.name} ({count} frames, {name}, {size}px @ {x},{y}, score={score:.0%})', flush=True)
    return out_path


def gather_inputs(args):
    files = []
    for raw in args:
        p = pathlib.Path(raw)
        if p.is_dir():
            if p.name.lower() == 'no watermark':
                continue
            for child in sorted(p.iterdir()):
                if child.is_file() and not child.stem.endswith(' no watermark') and not child.name.startswith('clean_'):
                    if child.suffix.lower() in IMAGE_EXTS | VIDEO_EXTS:
                        files.append(child)
        elif p.is_file():
            files.append(p)
    return files


def process_one(target: pathlib.Path):
    ext = target.suffix.lower()
    if ext in IMAGE_EXTS:
        return clean_image_file(target)
    if ext in VIDEO_EXTS:
        return clean_video_file(target)
    with _PRINT_LOCK:
        print(f'  [SKIP] Unsupported format: {target.name}', flush=True)
    return None


def main():
    if len(sys.argv) < 2:
        print('Usage: Drag and drop Gemini image(s), Veo video(s), or a folder onto Drop_File_Here_To_Clean.bat')
        sys.exit(1)

    targets = gather_inputs(sys.argv[1:])
    if not targets:
        print('No supported image or video files found.')
        sys.exit(1)

    workers = min(len(targets), max(2, min(4, os.cpu_count() or 2)))
    print(f'Cleaning {len(targets)} file(s) in parallel ({workers} workers)...', flush=True)

    errors = 0
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futures = {pool.submit(process_one, t): t for t in targets}
        for fut in as_completed(futures):
            t = futures[fut]
            try:
                fut.result()
            except Exception as exc:
                errors += 1
                with _PRINT_LOCK:
                    print(f'  [ERR] {t.name}: {exc}', flush=True)

    print('Done! Saved in "no watermark" folder.' if not errors else f'Finished with {errors} error(s).')
    sys.exit(1 if errors else 0)


if __name__ == '__main__':
    main()
