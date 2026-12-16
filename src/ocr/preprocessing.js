import { OCR_LIMITS } from './limits.js';

export const DEFAULT_PREPROCESSING_OPTIONS = Object.freeze({
  grayscale: false,
  brightness: 0, // -100..100
  contrast: 0, // -100..100
  threshold: 'none', // 'none' | 'global' | 'adaptive'
  thresholdValue: 128, // 0..255
  denoise: false,
  invert: false,
  upscale: 1, // 1..3
  rotateDeg: 0, // 0, 90, 180, 270
  deskewDeg: 0, // -15..15
});

function clampByte(v) {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

/**
 * Crops an RGBA pixel buffer to a bounded integer rectangle.
 */
export function cropRgbaRegion(rgba, width, height, region) {
  if (!region) {
    return { data: new Uint8ClampedArray(rgba), width, height, offsetX: 0, offsetY: 0 };
  }
  const x = Math.max(0, Math.min(width - 1, Math.floor(region.x || 0)));
  const y = Math.max(0, Math.min(height - 1, Math.floor(region.y || 0)));
  const w = Math.max(1, Math.min(width - x, Math.floor(region.width || width)));
  const h = Math.max(1, Math.min(height - y, Math.floor(region.height || height)));
  const out = new Uint8ClampedArray(w * h * 4);
  for (let row = 0; row < h; row++) {
    const srcStart = ((y + row) * width + x) * 4;
    out.set(rgba.subarray(srcStart, srcStart + w * 4), row * w * 4);
  }
  return { data: out, width: w, height: h, offsetX: x, offsetY: y };
}

/**
 * Deterministic non-destructive RGBA preprocessing pipeline.
 * Does not mutate input buffers.
 */
export function preprocessRgbaImage(rgba, width, height, options = {}) {
  const opts = { ...DEFAULT_PREPROCESSING_OPTIONS, ...options };
  const scale = Math.max(
    1,
    Math.min(OCR_LIMITS.maxUpscaleFactor, Number(opts.upscale) || 1),
  );
  const outW = Math.round(width * scale);
  const outH = Math.round(height * scale);
  if (outW * outH > OCR_LIMITS.maxPreprocessPixels) {
    throw new Error('Preprocessed image exceeds OCR pixel limit.');
  }

  let buf = new Uint8ClampedArray(rgba);
  let curW = width;
  let curH = height;

  // 1. Optional bilinear upscaling first
  if (scale > 1) {
    const scaled = new Uint8ClampedArray(outW * outH * 4);
    for (let y = 0; y < outH; y++) {
      const sy = Math.min(curH - 1, y / scale);
      const y0 = Math.floor(sy);
      const y1 = Math.min(curH - 1, y0 + 1);
      const fy = sy - y0;
      for (let x = 0; x < outW; x++) {
        const sx = Math.min(curW - 1, x / scale);
        const x0 = Math.floor(sx);
        const x1 = Math.min(curW - 1, x0 + 1);
        const fx = sx - x0;
        const dst = (y * outW + x) * 4;
        const i00 = (y0 * curW + x0) * 4;
        const i10 = (y0 * curW + x1) * 4;
        const i01 = (y1 * curW + x0) * 4;
        const i11 = (y1 * curW + x1) * 4;
        for (let c = 0; c < 4; c++) {
          const top = buf[i00 + c] * (1 - fx) + buf[i10 + c] * fx;
          const bot = buf[i01 + c] * (1 - fx) + buf[i11 + c] * fx;
          scaled[dst + c] = clampByte(top * (1 - fy) + bot * fy);
        }
      }
    }
    buf = scaled;
    curW = outW;
    curH = outH;
  }

  // 2. Composite transparency over white & apply brightness/contrast/grayscale/invert
  const brightnessOffset =
    Math.max(-100, Math.min(100, Number(opts.brightness) || 0)) * 2.55;
  const cVal = Math.max(-100, Math.min(100, Number(opts.contrast) || 0));
  const cFactor = (259 * (cVal + 255)) / (255 * (259 - cVal));
  const useGray = Boolean(opts.grayscale) || opts.threshold !== 'none';

  for (let i = 0; i < buf.length; i += 4) {
    const alpha = buf[i + 3] / 255;
    let r = buf[i] * alpha + 255 * (1 - alpha);
    let g = buf[i + 1] * alpha + 255 * (1 - alpha);
    let b = buf[i + 2] * alpha + 255 * (1 - alpha);

    if (brightnessOffset !== 0) {
      r += brightnessOffset;
      g += brightnessOffset;
      b += brightnessOffset;
    }
    if (cVal !== 0) {
      r = cFactor * (r - 128) + 128;
      g = cFactor * (g - 128) + 128;
      b = cFactor * (b - 128) + 128;
    }
    if (useGray) {
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      r = g = b = lum;
    }
    if (opts.invert) {
      r = 255 - r;
      g = 255 - g;
      b = 255 - b;
    }
    buf[i] = clampByte(r);
    buf[i + 1] = clampByte(g);
    buf[i + 2] = clampByte(b);
    buf[i + 3] = 255;
  }

  // 3. Optional 3x3 box noise reduction
  if (opts.denoise && curW >= 3 && curH >= 3) {
    const denoised = new Uint8ClampedArray(buf.length);
    denoised.set(buf);
    for (let y = 1; y < curH - 1; y++) {
      for (let x = 1; x < curW - 1; x++) {
        let sr = 0;
        let sg = 0;
        let sb = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const idx = ((y + dy) * curW + (x + dx)) * 4;
            sr += buf[idx];
            sg += buf[idx + 1];
            sb += buf[idx + 2];
          }
        }
        const dst = (y * curW + x) * 4;
        denoised[dst] = Math.round(sr / 9);
        denoised[dst + 1] = Math.round(sg / 9);
        denoised[dst + 2] = Math.round(sb / 9);
      }
    }
    buf = denoised;
  }

  // 4. Optional thresholding (global or local adaptive)
  if (opts.threshold === 'global') {
    const t = Math.max(0, Math.min(255, Number(opts.thresholdValue) || 128));
    for (let i = 0; i < buf.length; i += 4) {
      const v = buf[i] >= t ? 255 : 0;
      buf[i] = buf[i + 1] = buf[i + 2] = v;
    }
  } else if (opts.threshold === 'adaptive') {
    const gray = new Uint8Array(curW * curH);
    for (let i = 0, p = 0; i < buf.length; i += 4, p++) {
      gray[p] = buf[i];
    }
    const radius = 5;
    for (let y = 0; y < curH; y++) {
      for (let x = 0; x < curW; x++) {
        let sum = 0;
        let cnt = 0;
        const y0 = Math.max(0, y - radius);
        const y1 = Math.min(curH - 1, y + radius);
        const x0 = Math.max(0, x - radius);
        const x1 = Math.min(curW - 1, x + radius);
        for (let yy = y0; yy <= y1; yy++) {
          for (let xx = x0; xx <= x1; xx++) {
            sum += gray[yy * curW + xx];
            cnt++;
          }
        }
        const mean = sum / Math.max(1, cnt);
        const v = gray[y * curW + x] >= mean - 8 ? 255 : 0;
        const dst = (y * curW + x) * 4;
        buf[dst] = buf[dst + 1] = buf[dst + 2] = v;
      }
    }
  }

  // 5. Optional 90/180/270 rotation
  const rot = (((Number(opts.rotateDeg) || 0) % 360) + 360) % 360;
  if (rot === 90 || rot === 180 || rot === 270) {
    const nextW = rot === 180 ? curW : curH;
    const nextH = rot === 180 ? curH : curW;
    const rotated = new Uint8ClampedArray(nextW * nextH * 4);
    for (let y = 0; y < curH; y++) {
      for (let x = 0; x < curW; x++) {
        const src = (y * curW + x) * 4;
        const nx = rot === 90 ? curH - 1 - y : rot === 180 ? curW - 1 - x : y;
        const ny = rot === 90 ? x : rot === 180 ? curH - 1 - y : curW - 1 - x;
        const dst = (ny * nextW + nx) * 4;
        rotated[dst] = buf[src];
        rotated[dst + 1] = buf[src + 1];
        rotated[dst + 2] = buf[src + 2];
        rotated[dst + 3] = buf[src + 3];
      }
    }
    buf = rotated;
    curW = nextW;
    curH = nextH;
  }

  // 6. Optional bounded deskew (-15..15 deg) around center with white background
  const deskewDeg = Math.max(-15, Math.min(15, Number(opts.deskewDeg) || 0));
  const preDeskewWidth = curW;
  const preDeskewHeight = curH;
  if (Math.abs(deskewDeg) >= 0.05) {
    const rad = (deskewDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const cx = curW / 2;
    const cy = curH / 2;
    const deskewed = new Uint8ClampedArray(curW * curH * 4);
    for (let y = 0; y < curH; y++) {
      for (let x = 0; x < curW; x++) {
        const dx = x - cx;
        const dy = y - cy;
        const sx = cos * dx + sin * dy + cx;
        const sy = -sin * dx + cos * dy + cy;
        const dst = (y * curW + x) * 4;
        if (sx < 0 || sx >= curW - 1 || sy < 0 || sy >= curH - 1) {
          deskewed[dst] = 255;
          deskewed[dst + 1] = 255;
          deskewed[dst + 2] = 255;
          deskewed[dst + 3] = 255;
          continue;
        }
        const x0 = Math.floor(sx);
        const y0 = Math.floor(sy);
        const fx = sx - x0;
        const fy = sy - y0;
        const i00 = (y0 * curW + x0) * 4;
        const i10 = (y0 * curW + x0 + 1) * 4;
        const i01 = ((y0 + 1) * curW + x0) * 4;
        const i11 = ((y0 + 1) * curW + x0 + 1) * 4;
        for (let c = 0; c < 3; c++) {
          const top = buf[i00 + c] * (1 - fx) + buf[i10 + c] * fx;
          const bot = buf[i01 + c] * (1 - fx) + buf[i11 + c] * fx;
          deskewed[dst + c] = clampByte(top * (1 - fy) + bot * fy);
        }
        deskewed[dst + 3] = 255;
      }
    }
    buf = deskewed;
  }

  return {
    data: buf,
    width: curW,
    height: curH,
    scale,
    rotateDeg: rot,
    deskewDeg,
    preDeskewWidth,
    preDeskewHeight,
  };
}
