/**
 * Gemini & Veo Watermark Unblending Engine (100% local, zero external requests)
 * Mathematical reverse alpha-blending: Original = (Watermarked - alpha * 255) / (1 - alpha)
 */
(function (global) {
  'use strict';

  const ALPHA_THRESHOLD = 0.002;
  const MAX_ALPHA = 0.99;
  const LOGO_VALUE = 255;

  const IMAGE_PRESETS = {
    new: { label: 'Gemini / Nano Banana (Adaptive)', gain: 0.6 },
    classic: { label: 'Classic Corner (Fixed)', gain: 1.0 },
  };

  const VIDEO_PRESETS = {
    veo: { label: 'Gemini Omni / Flow (Adaptive)', gain: 0.6 },
    corner: { label: 'Veo (Corner)', gain: 0.6 },
    sparkle: { label: 'Standard Sparkle (Video)', gain: 0.6 },
  };

  function calculateAlphaMap(bgCaptureImageData) {
    const { width, height, data } = bgCaptureImageData;
    const alphaMap = new Float32Array(width * height);
    for (let i = 0; i < alphaMap.length; i++) {
      const idx = i * 4;
      alphaMap[i] = Math.max(data[idx], data[idx + 1], data[idx + 2]) / 255.0;
    }
    return alphaMap;
  }

  function removeWatermark(imageData, alphaMap, position, options = {}) {
    const { x, y, width, height } = position;
    const gain = Number.isFinite(options.alphaGain) && options.alphaGain > 0 ? options.alphaGain : 1;

    for (let row = 0; row < height; row++) {
      for (let col = 0; col < width; col++) {
        const imgIdx = ((y + row) * imageData.width + (x + col)) * 4;
        const alphaIdx = row * width + col;

        let alpha = alphaMap[alphaIdx] * gain;
        if (alpha < ALPHA_THRESHOLD) continue;
        alpha = Math.min(alpha, MAX_ALPHA);

        const invAlpha = 1.0 - alpha;
        const subtract = alpha * LOGO_VALUE;
        for (let c = 0; c < 3; c++) {
          const watermarked = imageData.data[imgIdx + c];
          const original = (watermarked - subtract) / invAlpha;
          imageData.data[imgIdx + c] = Math.max(0, Math.min(255, Math.round(original)));
        }
      }
    }
  }

  function getWatermarkInfo(width, height) {
    const minDim = Math.min(width, height);
    const ratio = minDim / 1536;
    const size = Math.max(16, Math.round(96 * ratio));
    const margin = Math.max(8, Math.round(64 * ratio));
    return {
      size,
      x: Math.max(0, width - margin - size),
      y: Math.max(0, height - margin - size),
      width: size,
      height: size,
    };
  }

  function getVeoWatermark(width, height) {
    const base = Math.min(width, height);
    const size = Math.max(24, Math.min(Math.round(base / 15), base));
    const margin = Math.round(base / 10);
    return {
      size,
      x: Math.max(0, width - margin - size),
      y: Math.max(0, height - margin - size),
      width: size,
      height: size,
    };
  }

  function getRoi(width, height, wm) {
    const pad = Math.round(wm.size * 0.6);
    const rx = Math.max(0, Math.min(width - 1, wm.x - pad));
    const ry = Math.max(0, Math.min(height - 1, wm.y - pad));
    const rw = Math.max(1, Math.min(width - rx, wm.width + pad * 2));
    const rh = Math.max(1, Math.min(height - ry, wm.height + pad * 2));
    return { x: rx, y: ry, width: rw, height: rh };
  }

  function resolveBox(base, width, height, opts = {}) {
    const sizeScale = opts.sizeScale || 1;
    const size = Math.max(8, Math.min(Math.round(base.size * sizeScale), Math.min(width, height)));
    const x = Math.max(0, Math.min(base.x + Math.round(opts.offsetX || 0), width - size));
    const y = Math.max(0, Math.min(base.y + Math.round(opts.offsetY || 0), height - size));
    return { size, x, y, width: size, height: size };
  }

  function buildAlpha(bgImg, roi, wm, gain, bg48 = null) {
    const count = roi.width * roi.height;
    const alphaMap = new Float32Array(count);
    const offX = wm.x - roi.x;
    const offY = wm.y - roi.y;

    const srcImg = wm.size <= 48 && bg48 ? bg48 : bgImg;
    const c = document.createElement('canvas');
    c.width = wm.size;
    c.height = wm.size;
    const cx = c.getContext('2d', { willReadFrequently: true });
    cx.imageSmoothingEnabled = true;
    cx.imageSmoothingQuality = 'high';
    cx.drawImage(srcImg, 0, 0, wm.size, wm.size);
    const data = cx.getImageData(0, 0, wm.size, wm.size).data;

    for (let row = 0; row < wm.size; row++) {
      for (let col = 0; col < wm.size; col++) {
        const ri = (offY + row) * roi.width + (offX + col);
        if (ri < 0 || ri >= count) continue;
        const o = (row * wm.size + col) * 4;
        const a = (Math.max(data[o], data[o + 1], data[o + 2]) / 255) * gain;
        alphaMap[ri] = a > 0 ? Math.min(a, MAX_ALPHA) : 0;
      }
    }
    return alphaMap;
  }

  function cleanFrame(bgImg, imageData, width, height, base, opts = {}, bg48 = null) {
    const wm = resolveBox(base, width, height, opts);
    const roi = getRoi(width, height, wm);
    const alpha = buildAlpha(bgImg, roi, wm, opts.gain ?? 1, bg48);
    removeWatermark(imageData, alpha, {
      x: roi.x,
      y: roi.y,
      width: roi.width,
      height: roi.height,
    });
    return { wm, roi };
  }

  function getAdaptiveImagePreset(presetKey, width = 1536, height = 1536) {
    if (presetKey === 'classic') {
      return { gain: 1.0, offsetX: 0, offsetY: 0, sizeScale: 1.0 };
    }
    const minDim = Math.min(width, height || width);
    const scaleRatio = Math.max(0.25, Math.min(1.5, minDim / 1536));
    const adaptiveOffset = Math.round(-128 * scaleRatio);
    return {
      gain: 0.6,
      offsetX: adaptiveOffset,
      offsetY: adaptiveOffset,
      sizeScale: 1.0,
    };
  }

  function getAdaptiveVideoPreset(presetKey, width = 720, height = 720) {
    if (presetKey === 'corner') {
      return { gain: 0.6, offsetX: 0, offsetY: 0, sizeScale: 1.0 };
    }
    if (presetKey === 'sparkle') {
      const minDim = Math.min(width, height || width);
      const m = Math.max(16, Math.round(192 * (minDim / 1536)));
      const s = Math.max(24, Math.round(96 * (minDim / 1536)));
      const basePos = getVeoWatermark(width, height);
      return {
        gain: 0.6,
        offsetX: Math.max(0, width - m - s) - basePos.x,
        offsetY: Math.max(0, height - m - s) - basePos.y,
        sizeScale: 1.0,
      };
    }
    const minDim = Math.min(width, height || width);
    const scaleRatio = Math.max(0.3, Math.min(1.5, minDim / 720));
    const adaptiveOffset = Math.round(-24 * scaleRatio);
    return {
      gain: 0.6,
      offsetX: adaptiveOffset,
      offsetY: adaptiveOffset,
      sizeScale: 1.0,
    };
  }

  // ── Multi-Scale Gradient + Dual-Polarity NCC Auto-Detection ──
  const alphaTemplateCache = new Map();

  function getAlphaTemplateData(bgImg, size) {
    if (alphaTemplateCache.has(size)) return alphaTemplateCache.get(size);

    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const cx = c.getContext('2d', { willReadFrequently: true });
    cx.imageSmoothingEnabled = true;
    cx.imageSmoothingQuality = 'high';
    cx.drawImage(bgImg, 0, 0, size, size);
    const raw = cx.getImageData(0, 0, size, size).data;

    const alphas = new Float32Array(size * size);
    for (let i = 0; i < alphas.length; i++) {
      const o = i * 4;
      alphas[i] = Math.max(raw[o], raw[o + 1], raw[o + 2]) / 255.0;
    }

    const gradMag = new Float32Array(size * size);
    for (let r = 1; r < size - 1; r++) {
      for (let col = 1; col < size - 1; col++) {
        const idx = r * size + col;
        const gx = alphas[idx + 1] - alphas[idx - 1];
        const gy = alphas[(r + 1) * size + col] - alphas[(r - 1) * size + col];
        gradMag[idx] = Math.sqrt(gx * gx + gy * gy);
      }
    }

    const template = { raw, alphas, gradMag, size };
    alphaTemplateCache.set(size, template);
    return template;
  }

  function evaluateCandidateMatch(imageData, width, height, bgImg, box, stepOverride = null) {
    const { x, y, size } = box;
    if (x < 0 || y < 0 || x + size > width || y + size > height || size <= 0) {
      return { score: -1, variance: 0 };
    }

    const { alphas, gradMag } = getAlphaTemplateData(bgImg, size);
    let sumL = 0, sumA = 0, sumL2 = 0, sumA2 = 0, sumLA = 0;
    let sumInvL = 0, sumInvL2 = 0, sumInvLA = 0;
    let sumG = 0, sumGA = 0, sumG2 = 0, sumGA2 = 0, sumGGA = 0;
    let n = 0, nGrad = 0;

    const step = stepOverride || (size > 80 ? 2 : 1);

    for (let r = 0; r < size; r += step) {
      const imgRow = y + r;
      for (let col = 0; col < size; col += step) {
        const imgCol = x + col;
        const imgIdx = (imgRow * width + imgCol) * 4;
        const alphaIdx = r * size + col;

        const lum =
          0.299 * imageData.data[imgIdx] +
          0.587 * imageData.data[imgIdx + 1] +
          0.114 * imageData.data[imgIdx + 2];
        const invLum = 255.0 - lum;
        const alpha = alphas[alphaIdx];

        sumL += lum;
        sumA += alpha;
        sumL2 += lum * lum;
        sumA2 += alpha * alpha;
        sumLA += lum * alpha;

        sumInvL += invLum;
        sumInvL2 += invLum * invLum;
        sumInvLA += invLum * alpha;
        n++;

        if (
          r > 0 && r < size - 1 &&
          col > 0 && col < size - 1 &&
          imgRow > 0 && imgRow < height - 1 &&
          imgCol > 0 && imgCol < width - 1
        ) {
          const leftIdx = (imgRow * width + (imgCol - 1)) * 4;
          const rightIdx = (imgRow * width + (imgCol + 1)) * 4;
          const upIdx = ((imgRow - 1) * width + imgCol) * 4;
          const downIdx = ((imgRow + 1) * width + imgCol) * 4;

          const lumLeft = 0.299 * imageData.data[leftIdx] + 0.587 * imageData.data[leftIdx + 1] + 0.114 * imageData.data[leftIdx + 2];
          const lumRight = 0.299 * imageData.data[rightIdx] + 0.587 * imageData.data[rightIdx + 1] + 0.114 * imageData.data[rightIdx + 2];
          const lumUp = 0.299 * imageData.data[upIdx] + 0.587 * imageData.data[upIdx + 1] + 0.114 * imageData.data[upIdx + 2];
          const lumDown = 0.299 * imageData.data[downIdx] + 0.587 * imageData.data[downIdx + 1] + 0.114 * imageData.data[downIdx + 2];

          const gx = lumRight - lumLeft;
          const gy = lumDown - lumUp;
          const imgGrad = Math.sqrt(gx * gx + gy * gy);
          const aGrad = gradMag[alphaIdx];

          sumG += imgGrad;
          sumGA += aGrad;
          sumG2 += imgGrad * imgGrad;
          sumGA2 += aGrad * aGrad;
          sumGGA += imgGrad * aGrad;
          nGrad++;
        }
      }
    }

    if (n === 0) return { score: -1, variance: 0 };

    const meanL = sumL / n;
    const meanA = sumA / n;
    const varL = Math.max(0, sumL2 / n - meanL * meanL);
    const varA = Math.max(0, sumA2 / n - meanA * meanA);

    if (varA <= 0.0001) return { score: 0, variance: varL };

    let nccWhite = 0;
    if (varL > 0.5) {
      const covLA = sumLA / n - meanL * meanA;
      nccWhite = covLA / Math.sqrt(varL * varA);
    }

    let nccDark = 0;
    const meanInvL = sumInvL / n;
    const varInvL = Math.max(0, sumInvL2 / n - meanInvL * meanInvL);
    if (varInvL > 0.5 && meanL > 160) {
      const covInvLA = sumInvLA / n - meanInvL * meanA;
      nccDark = covInvLA / Math.sqrt(varInvL * varA);
    }

    const nccLum = Math.max(nccWhite, nccDark);

    let nccGrad = 0;
    if (nGrad > 10) {
      const meanG = sumG / nGrad;
      const meanGA = sumGA / nGrad;
      const varG = Math.max(0, sumG2 / nGrad - meanG * meanG);
      const varGA = Math.max(0, sumGA2 / nGrad - meanGA * meanGA);
      if (varG > 0.5 && varGA > 0.0001) {
        const covGGA = sumGGA / nGrad - meanG * meanGA;
        nccGrad = Math.max(0, covGGA / Math.sqrt(varG * varGA));
      }
    }

    let fusedScore = nccLum * 0.65 + nccGrad * 0.35;
    if (varL < 20) {
      fusedScore = Math.max(fusedScore, nccLum * 0.4 + nccGrad * 0.6);
    }

    return { score: Math.max(0, fusedScore), variance: varL };
  }

  function searchCornerGrid(imageData, width, height, bgImg, baseSize, scalePyramid) {
    const minDim = Math.min(width, height);
    const searchSpan = Math.round(minDim * 0.42);
    const startXBase = Math.max(0, width - searchSpan);
    const startYBase = Math.max(0, height - searchSpan);
    const gridStep = Math.max(6, Math.round(baseSize * 0.16));
    const evalStep = baseSize >= 48 ? 3 : 2;
    const peaks = [];

    for (const scale of scalePyramid) {
      const s = Math.max(16, Math.min(Math.round(baseSize * scale), minDim - 8));
      const maxX = width - s;
      const maxY = height - s;
      for (let y = startYBase; y <= maxY; y += gridStep) {
        for (let x = startXBase; x <= maxX; x += gridStep) {
          const { score } = evaluateCandidateMatch(imageData, width, height, bgImg, { x, y, size: s }, evalStep);
          if (score > 0.15) {
            peaks.push({ x, y, size: s, score });
          }
        }
      }
    }

    peaks.sort((a, b) => b.score - a.score);
    // Keep top 4 spatially distinct peaks
    const top = [];
    for (const p of peaks) {
      if (top.every((t) => Math.abs(t.x - p.x) > gridStep || Math.abs(t.y - p.y) > gridStep)) {
        top.push(p);
        if (top.length >= 4) break;
      }
    }
    return top;
  }

  function refineAround(imageData, width, height, bgImg, seed, prior, fineRatios) {
    let refinedX = seed.x;
    let refinedY = seed.y;
    let refinedSize = seed.size;
    let refinedScore = -1;

    const maxAllowed = Math.min(width, height) - 8;
    const fineSizes = [...new Set(
      fineRatios.map((r) => Math.max(16, Math.min(maxAllowed, Math.round(seed.size * r))))
    )];

    for (const testSize of fineSizes) {
      for (let dy = -16; dy <= 16; dy += 4) {
        for (let dx = -16; dx <= 16; dx += 4) {
          const testX = Math.max(0, Math.min(width - testSize, seed.x + dx));
          const testY = Math.max(0, Math.min(height - testSize, seed.y + dy));
          const { score } = evaluateCandidateMatch(imageData, width, height, bgImg, { x: testX, y: testY, size: testSize });
          const weightedScore = score * prior;

          if (weightedScore > refinedScore) {
            refinedScore = weightedScore;
            refinedX = testX;
            refinedY = testY;
            refinedSize = testSize;
          }
        }
      }
    }

    // 1px precision pass around best 4px candidate
    const baseX = refinedX;
    const baseY = refinedY;
    for (let dy = -3; dy <= 3; dy++) {
      for (let dx = -3; dx <= 3; dx++) {
        const testX = Math.max(0, Math.min(width - refinedSize, baseX + dx));
        const testY = Math.max(0, Math.min(height - refinedSize, baseY + dy));
        const { score } = evaluateCandidateMatch(imageData, width, height, bgImg, { x: testX, y: testY, size: refinedSize });
        const weightedScore = score * prior;
        if (weightedScore > refinedScore) {
          refinedScore = weightedScore;
          refinedX = testX;
          refinedY = testY;
        }
      }
    }

    return { x: refinedX, y: refinedY, size: refinedSize, score: refinedScore };
  }

  function searchAndRefineLayouts(imageData, width, height, bgImg, layoutFamilies, scalePyramid, baseBox, fineRatios, minMatchScore) {
    let bestMatch = null;
    let bestScore = -1;

    for (const layout of layoutFamilies) {
      for (const scale of scalePyramid) {
        const s = Math.max(16, Math.min(Math.round(layout.baseSize * scale), Math.min(width, height) - 8));
        const pos = layout.calcPos(s);
        const { score } = evaluateCandidateMatch(imageData, width, height, bgImg, { x: pos.x, y: pos.y, size: s });
        const weightedScore = score * (layout.prior || 1.0);

        if (weightedScore > bestScore) {
          bestScore = weightedScore;
          bestMatch = { layout, size: s, scale, x: pos.x, y: pos.y, score: weightedScore };
        }
      }
    }

    let bestRefined = null;
    let chosenLayout = bestMatch?.layout || layoutFamilies[0];
    if (bestMatch && bestMatch.score > 0.05) {
      bestRefined = refineAround(imageData, width, height, bgImg, bestMatch, chosenLayout.prior || 1.0, fineRatios);
    }

    // If anchor match is weak (< 0.55), scan the whole bottom-right corner region to avoid edge false positives
    if (!bestRefined || bestRefined.score < 0.55) {
      const peaks = searchCornerGrid(imageData, width, height, bgImg, baseBox.size, scalePyramid);
      for (const peak of peaks) {
        const candidate = refineAround(imageData, width, height, bgImg, peak, 1.0, fineRatios);
        if (!bestRefined || candidate.score > bestRefined.score) {
          bestRefined = candidate;
          chosenLayout = layoutFamilies[0];
        }
      }
    }

    if (bestRefined && bestRefined.score > 0.05) {
      const calculatedScale = Math.round((bestRefined.size / baseBox.size) * 100) / 100;
      return {
        matchFound: bestRefined.score >= minMatchScore,
        score: Math.min(1.0, bestRefined.score),
        presetKey: chosenLayout.presetKey,
        name: `${chosenLayout.name} (${bestRefined.size}px)`,
        offsetX: bestRefined.x - baseBox.x,
        offsetY: bestRefined.y - baseBox.y,
        sizeScale: Math.max(0.5, Math.min(2.5, calculatedScale)),
        gain: chosenLayout.gain || 0.6,
      };
    }

    return null;
  }

  function detectWatermarkCandidate(imageData, width, height, bgImg) {
    const minDim = Math.min(width, height);
    const baseRatio = minDim / 1536;
    const base = getWatermarkInfo(width, height);

    const layoutFamilies = [
      {
        presetKey: 'new',
        name: 'Gemini & Nano Banana (Adaptive)',
        baseSize: base.size,
        calcPos: (s) => {
          const m = Math.max(8, Math.round(192 * baseRatio));
          return { x: Math.max(0, width - m - s), y: Math.max(0, height - m - s) };
        },
        gain: 0.6,
        prior: 1.08,
      },
      {
        presetKey: 'classic',
        name: 'Classic Corner (Adaptive)',
        baseSize: base.size,
        calcPos: (s) => {
          const m = Math.max(8, Math.round(64 * baseRatio));
          return { x: Math.max(0, width - m - s), y: Math.max(0, height - m - s) };
        },
        gain: 1.0,
        prior: 1.04,
      },
      {
        presetKey: 'new',
        name: 'Gemini & Nano Banana (Fixed 96px Inset)',
        baseSize: 96,
        calcPos: (s) => {
          const m = minDim >= 1400 ? 192 : Math.round(128 * Math.max(0.5, minDim / 1024));
          return { x: Math.max(0, width - m - s), y: Math.max(0, height - m - s) };
        },
        gain: 0.6,
        prior: 1.02,
      },
      {
        presetKey: 'classic',
        name: 'Classic Corner (Fixed 96px)',
        baseSize: 96,
        calcPos: (s) => {
          const m = minDim >= 1024 ? 64 : 32;
          return { x: Math.max(0, width - m - s), y: Math.max(0, height - m - s) };
        },
        gain: 1.0,
        prior: 1.01,
      },
    ];

    const refined = searchAndRefineLayouts(
      imageData, width, height, bgImg,
      layoutFamilies,
      [0.55, 0.70, 0.85, 1.00, 1.15, 1.30, 1.50, 1.70],
      base,
      [0.90, 0.95, 1.0, 1.05, 1.10],
      0.10
    );
    if (refined) return refined;

    const fallbackOffset = Math.round(-128 * baseRatio);
    return {
      matchFound: false,
      score: 0,
      presetKey: 'new',
      name: 'Gemini & Nano Banana (Adaptive)',
      offsetX: fallbackOffset,
      offsetY: fallbackOffset,
      sizeScale: 1.0,
      gain: 0.6,
    };
  }

  function detectVideoWatermarkCandidate(imageData, width, height, bgImg) {
    const baseDim = Math.min(width, height);
    const veoBase = getVeoWatermark(width, height);

    const layoutFamilies = [
      {
        presetKey: 'veo',
        name: 'Gemini Omni & Flow (Adaptive)',
        baseSize: veoBase.size,
        calcPos: (s) => {
          const adaptiveOffset = Math.round(-24 * (baseDim / 720));
          return {
            x: Math.max(0, Math.min(width - s, veoBase.x + adaptiveOffset)),
            y: Math.max(0, Math.min(height - s, veoBase.y + adaptiveOffset)),
          };
        },
        gain: 0.6,
        prior: 1.06,
      },
      {
        presetKey: 'corner',
        name: 'Veo & Flow (Corner)',
        baseSize: veoBase.size,
        calcPos: (s) => ({
          x: Math.max(0, Math.min(width - s, veoBase.x)),
          y: Math.max(0, Math.min(height - s, veoBase.y)),
        }),
        gain: 0.6,
        prior: 1.02,
      },
      {
        presetKey: 'sparkle',
        name: 'Gemini Sparkle (Video)',
        baseSize: Math.max(24, Math.round(96 * (baseDim / 1536))),
        calcPos: (s) => {
          const m = Math.max(16, Math.round(192 * (baseDim / 1536)));
          return { x: Math.max(0, width - m - s), y: Math.max(0, height - m - s) };
        },
        gain: 0.6,
        prior: 1.01,
      },
    ];

    const refined = searchAndRefineLayouts(
      imageData, width, height, bgImg,
      layoutFamilies,
      [0.65, 0.85, 1.00, 1.20, 1.45],
      veoBase,
      [0.92, 1.0, 1.08],
      0.08
    );
    if (refined) return refined;

    const fallbackOffset = Math.round(-24 * (baseDim / 720));
    return {
      matchFound: false,
      score: 0,
      presetKey: 'veo',
      name: 'Gemini Omni & Flow (Adaptive)',
      offsetX: fallbackOffset,
      offsetY: fallbackOffset,
      sizeScale: 1.0,
      gain: 0.6,
    };
  }

  class WatermarkEngine {
    constructor(bg48, bg96) {
      this.bg48 = bg48;
      this.bg96 = bg96;
      this.alphaMaps = {};
    }

    static async create() {
      const loadImage = (src) =>
        new Promise((resolve, reject) => {
          const img = new Image();
          img.onload = () => resolve(img);
          img.onerror = (e) => reject(e);
          img.src = src;
        });

      const [bg48, bg96] = await Promise.all([
        loadImage(global.GEMINI_BG_48),
        loadImage(global.GEMINI_BG_96),
      ]);
      return new WatermarkEngine(bg48, bg96);
    }

    getWatermarkInfo(width, height) {
      return getWatermarkInfo(width, height);
    }

    cleanImageData(imageData, base, settings) {
      return cleanFrame(this.bg96, imageData, imageData.width, imageData.height, base, settings, this.bg48);
    }
  }

  class VideoWatermarkEngine {
    constructor(engine) {
      this.engine = engine;
      this._mb = null;
    }

    static async create(existingEngine = null) {
      const engine = existingEngine || (await WatermarkEngine.create());
      return new VideoWatermarkEngine(engine);
    }

    static isWebCodecsSupported() {
      return typeof VideoEncoder !== 'undefined' && typeof VideoDecoder !== 'undefined';
    }

    async _lib() {
      if (this._mb) return this._mb;
      if (window.location.protocol === 'file:') {
        throw new Error(
          'Video encoding requires running via Start Studio.bat (local http://127.0.0.1 server), or drag your video onto Drop_File_Here_To_Clean.bat!'
        );
      }
      this._mb = await import('./vendor/mediabunny.min.mjs');
      return this._mb;
    }

    getVeoWatermark(width, height) {
      return getVeoWatermark(width, height);
    }

    async process(file, opts = {}) {
      const onProgress = opts.onProgress || (() => {});
      const signal = opts.signal || null;
      const gain = opts.gain ?? 0.6;

      if (!VideoWatermarkEngine.isWebCodecsSupported()) {
        throw new Error('Your browser does not support WebCodecs VideoEncoder/VideoDecoder. Try Chrome or Edge.');
      }

      const mb = await this._lib();
      const {
        ALL_FORMATS,
        BlobSource,
        BufferTarget,
        CanvasSource,
        EncodedAudioPacketSource,
        EncodedPacketSink,
        Input,
        Mp4OutputFormat,
        Output,
        QUALITY_HIGH,
        VideoSampleSink,
        canEncodeVideo,
      } = mb;

      if (canEncodeVideo && !(await canEncodeVideo('avc'))) {
        throw new Error('H.264 local video encoding is unavailable in this browser.');
      }

      const originalUrl = URL.createObjectURL(file);
      const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });

      try {
        const videoTrack = await input.getPrimaryVideoTrack();
        if (!videoTrack) throw new Error('No decodable video track found.');

        const width = videoTrack.displayWidth ?? videoTrack.codedWidth;
        const height = videoTrack.displayHeight ?? videoTrack.codedHeight;
        const duration = await input.computeDuration().catch(() => 0);

        let frameRate = 30;
        try {
          const stats = await videoTrack.computePacketStats(120);
          if (stats?.averagePacketRate) frameRate = Math.round(stats.averagePacketRate);
        } catch {}

        const base = opts.mode === 'gemini' ? getWatermarkInfo(width, height) : this.getVeoWatermark(width, height);
        const wm = resolveBox(base, width, height, opts);
        const roi = getRoi(width, height, wm);
        const alpha = buildAlpha(this.engine.bg96, roi, wm, gain, this.engine.bg48);
        const region = { x: 0, y: 0, width: roi.width, height: roi.height };

        const canvas = Object.assign(document.createElement('canvas'), { width, height });
        const ctx = canvas.getContext('2d', { willReadFrequently: true });

        const target = new BufferTarget();
        const output = new Output({ format: new Mp4OutputFormat(), target });
        const videoSource = new CanvasSource(canvas, {
          codec: 'avc',
          bitrate: QUALITY_HIGH,
          keyFrameInterval: 2,
          sizeChangeBehavior: 'passThrough',
        });
        output.addVideoTrack(videoSource, { frameRate });

        let audioSource = null;
        let audioTrack = null;
        let audioDecoderConfig = null;
        try {
          audioTrack = await input.getPrimaryAudioTrack();
          if (audioTrack) {
            const audioCodec = await audioTrack.getCodec();
            audioDecoderConfig = await audioTrack.getDecoderConfig().catch(() => null);
            if (audioCodec && audioDecoderConfig) {
              audioSource = new EncodedAudioPacketSource(audioCodec);
              output.addAudioTrack(audioSource);
            }
          }
        } catch {
          audioSource = null;
        }

        await output.start();

        const fallbackDur = frameRate > 0 ? 1 / frameRate : 1 / 30;
        const sink = new VideoSampleSink(videoTrack);
        let firstTimestamp = null;
        let lastTimestamp = -1;

        for await (const sample of sink.samples()) {
          if (signal?.aborted) {
            sample.close();
            throw new DOMException('Cancelled', 'AbortError');
          }

          if (firstTimestamp === null) firstTimestamp = sample.timestamp;
          let timestamp = sample.timestamp - firstTimestamp;
          if (!(timestamp >= 0)) timestamp = 0;
          if (timestamp <= lastTimestamp) timestamp = lastTimestamp + fallbackDur;
          const dur = Number.isFinite(sample.duration) && sample.duration > 0 ? sample.duration : fallbackDur;
          lastTimestamp = timestamp;

          sample.draw(ctx, 0, 0, width, height);
          sample.close();

          const px = ctx.getImageData(roi.x, roi.y, roi.width, roi.height);
          removeWatermark(px, alpha, region);

          const bmp = await createImageBitmap(px);
          ctx.drawImage(bmp, roi.x, roi.y);
          bmp.close();

          await videoSource.add(timestamp, dur);
          if (duration) onProgress({ progress: Math.min(0.98, timestamp / duration) });
        }
        videoSource.close();

        if (audioSource) {
          try {
            const offset = firstTimestamp ?? 0;
            const aSink = new EncodedPacketSink(audioTrack);
            let isFirstAudio = true;
            let lastAudioTs = -1;
            for await (const packet of aSink.packets()) {
              if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
              let newTs = packet.timestamp - offset;
              if (newTs < 0) continue;
              if (newTs <= lastAudioTs) newTs = lastAudioTs + 1e-6;
              lastAudioTs = newTs;
              let outPacket = packet;
              if (newTs !== packet.timestamp && typeof packet.clone === 'function') {
                outPacket = packet.clone({ timestamp: newTs });
              }
              await audioSource.add(
                outPacket,
                isFirstAudio && audioDecoderConfig ? { decoderConfig: audioDecoderConfig } : undefined
              );
              isFirstAudio = false;
            }
          } catch (e) {
            if (e.name === 'AbortError') throw e;
            console.warn('Audio passthrough skipped:', e);
          } finally {
            audioSource.close();
          }
        }

        await output.finalize();

        if (!target.buffer) throw new Error('Video export produced no output.');

        const blob = new Blob([target.buffer], { type: 'video/mp4' });
        onProgress({ progress: 1 });

        return {
          blob,
          url: URL.createObjectURL(blob),
          originalUrl,
          ext: 'mp4',
          mime: 'video/mp4',
          width,
          height,
        };
      } catch (err) {
        URL.revokeObjectURL(originalUrl);
        throw err;
      } finally {
        input.dispose?.();
      }
    }
  }

  global.GeminiEngine = {
    IMAGE_PRESETS,
    VIDEO_PRESETS,
    getWatermarkInfo,
    getVeoWatermark,
    resolveBox,
    getRoi,
    cleanFrame,
    getAdaptiveImagePreset,
    getAdaptiveVideoPreset,
    detectWatermarkCandidate,
    detectVideoWatermarkCandidate,
    WatermarkEngine,
    VideoWatermarkEngine,
  };
})(window);
