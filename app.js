(function () {
  'use strict';

  const {
    IMAGE_PRESETS,
    VIDEO_PRESETS,
    getWatermarkInfo,
    getVeoWatermark,
    cleanFrame,
    getAdaptiveImagePreset,
    getAdaptiveVideoPreset,
    detectWatermarkCandidate,
    detectVideoWatermarkCandidate,
    WatermarkEngine,
    VideoWatermarkEngine,
  } = window.GeminiEngine;

  const IMAGE_CONCURRENCY = 4;
  const VIDEO_CONCURRENCY = 2;

  // DOM Elements
  const fileBanner = document.getElementById('file-protocol-banner');
  const importErrorBanner = document.getElementById('import-error-banner');
  const dropzone = document.getElementById('dropzone');
  const fileInput = document.getElementById('file-input');
  const folderInput = document.getElementById('folder-input');
  const toggleAutoSave = document.getElementById('toggle-auto-save');
  const imageFormatSelect = document.getElementById('image-format-select');

  const queueSection = document.getElementById('queue-section');
  const queueCount = document.getElementById('queue-count');
  const queueSummary = document.getElementById('queue-summary');
  const queueList = document.getElementById('queue-list');
  const batchProgressBox = document.getElementById('batch-progress-box');
  const batchProgressFill = document.getElementById('batch-progress-fill');
  const btnAddMore = document.getElementById('btn-add-more');
  const btnAddFolder = document.getElementById('btn-add-folder');
  const btnCleanAll = document.getElementById('btn-clean-all');
  const btnDownloadSelected = document.getElementById('btn-download-selected');
  const btnRemoveSelected = document.getElementById('btn-remove-selected');
  const chkSelectAll = document.getElementById('chk-select-all');
  const selCount = document.getElementById('sel-count');
  const btnOpenFolder = document.getElementById('btn-open-folder');
  const btnClearAll = document.getElementById('btn-clear-all');

  const workspace = document.getElementById('workspace');
  const activeTypeBadge = document.getElementById('active-type-badge');
  const activeFilename = document.getElementById('active-filename');
  const activeDims = document.getElementById('active-dims');
  const detectBadge = document.getElementById('detect-badge');

  const mainCanvas = document.getElementById('main-canvas');
  const zoomOrigCanvas = document.getElementById('zoom-orig-canvas');
  const zoomCleanCanvas = document.getElementById('zoom-clean-canvas');
  const toggleBoxOverlay = document.getElementById('toggle-box-overlay');

  const videoScrubberBar = document.getElementById('video-scrubber-bar');
  const videoScrubSlider = document.getElementById('video-scrub-slider');
  const videoScrubTime = document.getElementById('video-scrub-time');

  const presetButtonsEl = document.getElementById('preset-buttons');
  const sliderGain = document.getElementById('slider-gain');
  const sliderScale = document.getElementById('slider-scale');
  const sliderOffsetX = document.getElementById('slider-offset-x');
  const sliderOffsetY = document.getElementById('slider-offset-y');
  const lblGain = document.getElementById('lbl-gain');
  const lblScale = document.getElementById('lbl-scale');
  const lblOffsetX = document.getElementById('lbl-offset-x');
  const lblOffsetY = document.getElementById('lbl-offset-y');

  const btnReset = document.getElementById('btn-reset');
  const btnExportCurrent = document.getElementById('btn-export-current');
  const btnExportLabel = document.getElementById('btn-export-label');
  const progressBox = document.getElementById('progress-box');
  const progressStatus = document.getElementById('progress-status');
  const progressPct = document.getElementById('progress-pct');
  const progressFill = document.getElementById('progress-fill');
  const btnCancelJob = document.getElementById('btn-cancel-job');
  const resultBox = document.getElementById('result-box');

  if (window.location.protocol === 'file:') {
    fileBanner.classList.remove('hidden');
  }

  let watermarkEngine = null;
  let videoEngine = null;
  let serverCanSave = false;
  let items = [];
  let activeId = null;
  let nextId = 1;
  let activeAbortController = null;
  let lastRenderMeta = null;
  let isBatchRunning = false;

  async function detectServerCapabilities() {
    if (window.location.protocol === 'file:') return;
    const host = window.location.hostname;
    if (host !== '127.0.0.1' && host !== 'localhost') return;
    try {
      const res = await fetch('/api/info');
      if (res.ok) {
        const info = await res.json();
        serverCanSave = Boolean(info.canSaveToFolder);
        if (serverCanSave) {
          btnOpenFolder.classList.remove('hidden');
        }
      }
    } catch {}
  }
  detectServerCapabilities();

  async function ensureEngines() {
    if (!watermarkEngine) {
      watermarkEngine = await WatermarkEngine.create();
    }
    if (!videoEngine) {
      videoEngine = await VideoWatermarkEngine.create(watermarkEngine);
    }
  }

  function getActiveItem() {
    return items.find((it) => it.id === activeId) || null;
  }

  function triggerDownload(url, filename) {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function buildOutputName(originalName, isVideo) {
    const dot = originalName.lastIndexOf('.');
    const stem = dot > 0 ? originalName.slice(0, dot) : originalName;
    if (isVideo) return `${stem} no watermark.mp4`;
    const fmt = imageFormatSelect.value;
    const ext = fmt === 'image/webp' ? 'webp' : fmt === 'image/jpeg' ? 'jpg' : 'png';
    return `${stem} no watermark.${ext}`;
  }

  async function saveBlobToServerFolder(blob, filename) {
    if (!serverCanSave) return false;
    try {
      const res = await fetch(`/api/save-file?name=${encodeURIComponent(filename)}`, {
        method: 'POST',
        body: blob,
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  // ── Parallel Pool Runner ──
  async function runPool(list, concurrency, worker) {
    let idx = 0;
    const workers = Array.from({ length: Math.min(concurrency, list.length) }, async () => {
      while (idx < list.length) {
        const current = list[idx++];
        await worker(current);
      }
    });
    await Promise.all(workers);
  }

  // ── Media Frame Extraction ──
  async function grabImageFrame(file) {
    if (typeof createImageBitmap === 'function') {
      try {
        const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
        const width = bmp.width;
        const height = bmp.height;
        const c = document.createElement('canvas');
        c.width = width;
        c.height = height;
        const cx = c.getContext('2d', { willReadFrequently: true });
        cx.drawImage(bmp, 0, 0, width, height);
        const imageData = cx.getImageData(0, 0, width, height);
        bmp.close();
        return { width, height, imageData };
      } catch {}
    }

    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const width = img.naturalWidth || img.width;
        const height = img.naturalHeight || img.height;
        const c = document.createElement('canvas');
        c.width = width;
        c.height = height;
        const cx = c.getContext('2d', { willReadFrequently: true });
        cx.drawImage(img, 0, 0, width, height);
        const imageData = cx.getImageData(0, 0, width, height);
        URL.revokeObjectURL(url);
        resolve({ width, height, imageData });
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error(`Could not decode image: ${file.name}`));
      };
      img.src = url;
    });
  }

  function isFrameMeaningful(imageData) {
    const data = imageData.data;
    const len = data.length;
    const step = Math.max(4, Math.floor(len / 2000) * 4);
    let sum = 0, sumSq = 0, samples = 0;
    for (let i = 0; i < len; i += step) {
      const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      sum += lum;
      sumSq += lum * lum;
      samples++;
    }
    if (!samples) return false;
    const mean = sum / samples;
    const variance = sumSq / samples - mean * mean;
    return mean > 12 && mean < 245 && variance > 10;
  }

  function grabVideoFrameAtRatio(file, ratioOverride = null) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const v = document.createElement('video');
      v.preload = 'auto';
      v.muted = true;
      v.playsInline = true;
      v.src = url;

      let cleaned = false;
      const cleanup = () => {
        if (!cleaned) {
          cleaned = true;
          URL.revokeObjectURL(url);
          v.removeAttribute('src');
          v.load();
        }
      };

      const globalTimeout = setTimeout(() => {
        cleanup();
        reject(new Error(`Timed out reading video: ${file.name}`));
      }, 12000);

      v.onerror = () => {
        clearTimeout(globalTimeout);
        cleanup();
        reject(new Error(`Could not read video file: ${file.name}`));
      };

      const onReady = async () => {
        v.onloadedmetadata = null;
        v.onloadeddata = null;

        const duration = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 1;
        const w = v.videoWidth || 720;
        const h = v.videoHeight || 1280;
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const cx = c.getContext('2d', { willReadFrequently: true });

        const seekAndCapture = (time) =>
          new Promise((res) => {
            let done = false;
            const finish = () => {
              if (done) return;
              done = true;
              clearTimeout(timer);
              v.removeEventListener('seeked', onSeeked);
              try {
                cx.drawImage(v, 0, 0, w, h);
                res(cx.getImageData(0, 0, w, h));
              } catch {
                res(null);
              }
            };
            const onSeeked = () => setTimeout(finish, 20);
            const timer = setTimeout(finish, 1200);
            v.addEventListener('seeked', onSeeked, { once: true });
            try {
              if (Math.abs(v.currentTime - time) < 0.01) finish();
              else v.currentTime = time;
            } catch {
              finish();
            }
          });

        if (ratioOverride !== null) {
          const targetT = Math.min(Math.max(duration * ratioOverride, 0.02), Math.max(0.02, duration - 0.02));
          const frame = await seekAndCapture(targetT);
          clearTimeout(globalTimeout);
          cleanup();
          if (frame) resolve({ width: w, height: h, imageData: frame, duration, time: targetT });
          else reject(new Error('Could not capture frame at selected time.'));
          return;
        }

        const ratios = [0.35, 0.5, 0.2, 0.65, 0.1];
        let bestFrame = null;
        let bestTime = 0;
        let highestVar = -1;

        for (const r of ratios) {
          const t = Math.min(Math.max(duration * r, 0.05), Math.max(0.05, duration - 0.05));
          const frame = await seekAndCapture(t);
          if (!frame) continue;

          if (isFrameMeaningful(frame)) {
            clearTimeout(globalTimeout);
            cleanup();
            resolve({ width: w, height: h, imageData: frame, duration, time: t });
            return;
          }

          const data = frame.data;
          const step = Math.max(4, Math.floor(data.length / 1000) * 4);
          let sum = 0, sumSq = 0, samples = 0;
          for (let i = 0; i < data.length; i += step) {
            const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
            sum += lum;
            sumSq += lum * lum;
            samples++;
          }
          const mean = sum / (samples || 1);
          const vScore = sumSq / (samples || 1) - mean * mean;
          if (vScore > highestVar) {
            highestVar = vScore;
            bestFrame = frame;
            bestTime = t;
          }
        }

        clearTimeout(globalTimeout);
        cleanup();
        if (bestFrame) resolve({ width: w, height: h, imageData: bestFrame, duration, time: bestTime });
        else reject(new Error('Could not extract a readable frame from video.'));
      };

      if (v.readyState >= 1) onReady();
      else {
        v.onloadedmetadata = onReady;
        v.onloadeddata = onReady;
      }
    });
  }

  // Recursive folder drag-and-drop traversal
  async function collectDroppedFiles(dataTransfer) {
    const dtItems = dataTransfer.items ? [...dataTransfer.items] : [];
    const hasEntries = dtItems.some((it) => typeof it.webkitGetAsEntry === 'function');
    if (!hasEntries) return [...(dataTransfer.files || [])];

    const collected = [];
    async function walkEntry(entry) {
      if (!entry) return;
      if (entry.isFile) {
        const file = await new Promise((res) => entry.file(res, () => res(null)));
        if (file) collected.push(file);
      } else if (entry.isDirectory) {
        if (entry.name.toLowerCase() === 'no watermark') return;
        const reader = entry.createReader();
        while (true) {
          const batch = await new Promise((res) => reader.readEntries(res, () => res([])));
          if (!batch.length) break;
          for (const child of batch) await walkEntry(child);
        }
      }
    }

    for (const dtItem of dtItems) {
      const entry = dtItem.webkitGetAsEntry();
      if (entry) await walkEntry(entry);
    }
    return collected;
  }

  function isSupportedMedia(file) {
    if (file.type.startsWith('image/') || file.type.startsWith('video/')) return true;
    return /\.(png|jpe?g|jfif|webp|bmp|avif|gif|mp4|mov|webm|mkv)$/i.test(file.name);
  }

  function inferKind(file) {
    if (file.type.startsWith('video/') || /\.(mp4|mov|webm|mkv)$/i.test(file.name)) return 'video';
    return 'image';
  }

  function showImportNotice(msg) {
    if (!importErrorBanner) return;
    if (!msg) {
      importErrorBanner.classList.add('hidden');
      importErrorBanner.textContent = '';
      return;
    }
    importErrorBanner.textContent = msg;
    importErrorBanner.classList.remove('hidden');
  }

  // ── Queue & Ingestion ──
  async function ingestFiles(fileList) {
    showImportNotice('');
    const allFiles = [...fileList];
    const valid = allFiles.filter(
      (f) => isSupportedMedia(f) && !/ no watermark\.[^.]+$/i.test(f.name)
    );
    if (!valid.length) {
      if (allFiles.length) {
        showImportNotice('Unsupported file or already cleaned ("no watermark"). Supported: PNG, JPG, WebP, MP4, MOV, WebM.');
      }
      return;
    }

    try {
      await ensureEngines();
    } catch (err) {
      showImportNotice(`Failed to initialize cleaner engine: ${err?.message || err}`);
      return;
    }

    const newItems = valid.map((file) => {
      const kind = inferKind(file);
      const item = {
        id: nextId++,
        file,
        kind,
        status: 'ready',
        selected: true,
        progress: 0,
        frame: null,
        originalBitmap: null,
        base: null,
        detected: null,
        presetKey: kind === 'video' ? 'veo' : 'new',
        settings: { gain: 0.6, offsetX: 0, offsetY: 0, sizeScale: 1.0 },
        result: null,
        savedToFolder: false,
        error: null,
      };
      items.push(item);
      return item;
    });

    if (activeId === null && newItems.length) {
      activeId = newItems[0].id;
    } else if (newItems.length === 1) {
      activeId = newItems[0].id;
    }

    dropzone.classList.add('compact');
    renderQueue();

    // Auto-detect files in parallel!
    await runPool(newItems, 4, async (item) => {
      try {
        if (item.kind === 'image') {
          item.frame = await grabImageFrame(item.file);
          item.base = getWatermarkInfo(item.frame.width, item.frame.height);
          item.detected = detectWatermarkCandidate(
            item.frame.imageData,
            item.frame.width,
            item.frame.height,
            watermarkEngine.bg96
          );
        } else {
          item.frame = await grabVideoFrameAtRatio(item.file);
          item.base = getVeoWatermark(item.frame.width, item.frame.height);
          item.detected = detectVideoWatermarkCandidate(
            item.frame.imageData,
            item.frame.width,
            item.frame.height,
            watermarkEngine.bg96
          );
        }

        item.originalBitmap = await createImageBitmap(item.frame.imageData);
        item.presetKey = item.detected.presetKey;
        item.settings = {
          gain: item.detected.gain,
          offsetX: item.detected.offsetX,
          offsetY: item.detected.offsetY,
          sizeScale: item.detected.sizeScale,
        };

        if (item.kind === 'image' && toggleAutoSave.checked) {
          await cleanSingleItem(item, { autoDownload: true, saveFolder: serverCanSave });
        }
      } catch (err) {
        item.status = 'error';
        item.error = err.message || String(err);
      }
      renderQueue();
      if (item.id === activeId) renderWorkspace();
    });

    renderWorkspace();
  }

  function renderQueue() {
    if (!items.length) {
      queueSection.classList.add('hidden');
      dropzone.classList.remove('compact');
      return;
    }
    queueSection.classList.remove('hidden');
    queueCount.textContent = String(items.length);

    const doneItems = items.filter((i) => i.status === 'done');
    const workingCount = items.filter((i) => i.status === 'working').length;
    if (isBatchRunning || workingCount > 0) {
      queueSummary.textContent = `${doneItems.length}/${items.length} done · ${workingCount} running`;
      batchProgressBox.classList.remove('hidden');
      const totalProg = items.reduce(
        (acc, it) => acc + (it.status === 'done' ? 1 : it.status === 'working' ? it.progress : 0),
        0
      );
      batchProgressFill.style.width = `${Math.round((totalProg / items.length) * 100)}%`;
    } else {
      batchProgressBox.classList.add('hidden');
      queueSummary.textContent = doneItems.length
        ? `${doneItems.length}/${items.length} cleaned`
        : 'Ready to clean';
    }

    const selected = items.filter((i) => i.selected);
    const selDone = selected.filter((i) => i.status === 'done' && i.result);
    selCount.textContent = String(selected.length);
    chkSelectAll.checked = selected.length === items.length;
    chkSelectAll.indeterminate = selected.length > 0 && selected.length < items.length;
    btnDownloadSelected.disabled = selDone.length < 1;
    btnDownloadSelected.textContent = selDone.length ? `Download selected (${selDone.length})` : 'Download selected';
    if (!isBatchRunning) {
      const toClean = selected.filter((i) => i.status !== 'done' && i.frame).length;
      btnCleanAll.disabled = toClean < 1;
      btnCleanAll.textContent = toClean ? `Clean selected (${toClean})` : 'Clean selected';
    }
    btnRemoveSelected.disabled = selected.length < 1;

    queueList.innerHTML = '';
    for (const item of items) {
      const card = document.createElement('div');
      card.className = `queue-item ${item.id === activeId ? 'active' : ''} ${item.selected ? 'selected' : ''}`;
      card.onclick = (ev) => {
        if (ev.target.closest('.queue-check, .queue-dl')) return;
        activeId = item.id;
        renderQueue();
        renderWorkspace();
      };

      const pillText =
        item.status === 'done'
          ? 'Cleaned'
          : item.status === 'working'
          ? `${Math.round(item.progress * 100)}%`
          : item.status === 'error'
          ? 'Error'
          : 'Ready';

      const dimsText = item.frame ? `${item.frame.width}×${item.frame.height}` : item.kind.toUpperCase();

      const safeName = item.file.name.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
      card.innerHTML = `
        <input type="checkbox" class="queue-check" ${item.selected ? 'checked' : ''} aria-label="Select ${safeName}" />
        <div class="queue-item-body">
          <div class="queue-item-top">
            <span class="queue-item-name" title="${safeName}">${safeName}</span>
            <span class="status-pill ${item.status}">${pillText}</span>
          </div>
          <div class="queue-item-status">
            <span>${item.kind === 'video' ? 'Video' : 'Image'} · ${dimsText}</span>
            ${item.result ? `<button type="button" class="queue-dl">Download</button>` : ''}
          </div>
          ${item.status === 'working' ? `<div class="mini-track"><div style="width:${Math.round(item.progress * 100)}%"></div></div>` : ''}
        </div>
      `;
      card.querySelector('.queue-check').onchange = (ev) => {
        item.selected = ev.target.checked;
        renderQueue();
      };
      const dl = card.querySelector('.queue-dl');
      if (dl) dl.onclick = () => triggerDownload(item.result.url, item.result.filename);
      queueList.appendChild(card);
    }
  }

  function renderPresetButtons(item) {
    const map = item.kind === 'video' ? VIDEO_PRESETS : IMAGE_PRESETS;
    presetButtonsEl.innerHTML = '';
    for (const [key, info] of Object.entries(map)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `btn-preset ${item.presetKey === key ? 'active' : ''}`;
      btn.textContent = info.label;
      btn.onclick = () => {
        item.presetKey = key;
        const p =
          item.kind === 'video'
            ? getAdaptiveVideoPreset(key, item.frame.width, item.frame.height)
            : getAdaptiveImagePreset(key, item.frame.width, item.frame.height);
        Object.assign(item.settings, p);
        syncSlidersFromItem(item);
        renderPresetButtons(item);
        renderPreviews(item);
      };
      presetButtonsEl.appendChild(btn);
    }
  }

  function syncSlidersFromItem(item) {
    const w = item.frame?.width || 1536;
    const h = item.frame?.height || 1536;

    sliderOffsetX.min = String(-Math.round(w * 0.75));
    sliderOffsetX.max = String(Math.round(w * 0.35));
    sliderOffsetY.min = String(-Math.round(h * 0.75));
    sliderOffsetY.max = String(Math.round(h * 0.35));

    sliderGain.value = String(item.settings.gain);
    sliderScale.value = String(item.settings.sizeScale);
    sliderOffsetX.value = String(item.settings.offsetX);
    sliderOffsetY.value = String(item.settings.offsetY);

    lblGain.textContent = `${item.settings.gain.toFixed(2)}x`;
    lblScale.textContent = `${item.settings.sizeScale.toFixed(2)}x`;
    lblOffsetX.textContent = `${item.settings.offsetX}px`;
    lblOffsetY.textContent = `${item.settings.offsetY}px`;
  }

  function renderWorkspace() {
    const item = getActiveItem();
    if (!item) {
      workspace.classList.add('hidden');
      return;
    }

    workspace.classList.remove('hidden');
    activeTypeBadge.textContent = item.kind.toUpperCase();
    activeTypeBadge.className = `type-badge ${item.kind === 'video' ? 'video' : ''}`;
    activeFilename.textContent = item.file.name;

    if (item.error) {
      activeDims.textContent = item.error;
      detectBadge.className = 'detect-badge warning';
      detectBadge.textContent = 'Load failed';
      resultBox.classList.add('hidden');
      return;
    }

    if (!item.frame) {
      activeDims.textContent = 'Analyzing...';
      detectBadge.className = 'detect-badge';
      detectBadge.textContent = 'Detecting...';
      return;
    }

    const { width, height, duration, time } = item.frame;
    activeDims.textContent =
      item.kind === 'video' && duration
        ? `${width} × ${height} px • ${duration.toFixed(1)}s`
        : `${width} × ${height} px`;

    if (item.detected?.matchFound) {
      detectBadge.className = 'detect-badge';
      detectBadge.textContent = `Auto-Detected: ${item.detected.name} (${Math.round(item.detected.score * 100)}%)`;
    } else {
      detectBadge.className = 'detect-badge warning';
      detectBadge.textContent = `Preset Applied: ${item.detected?.name || 'Default'}`;
    }

    if (item.kind === 'video') {
      videoScrubberBar.classList.remove('hidden');
      const pct = duration ? Math.round((time / duration) * 100) : 35;
      videoScrubSlider.value = String(pct);
      videoScrubTime.textContent = `${(time || 0).toFixed(1)}s`;
      btnExportLabel.textContent = 'Clean & Download MP4';
    } else {
      videoScrubberBar.classList.add('hidden');
      btnExportLabel.textContent = 'Clean & Download';
    }

    renderPresetButtons(item);
    syncSlidersFromItem(item);
    renderPreviews(item);
    renderItemResult(item);
  }

  function renderPreviews(item) {
    if (!item?.frame || !watermarkEngine) return;
    const { width, height, imageData } = item.frame;

    const offscreen = document.createElement('canvas');
    offscreen.width = width;
    offscreen.height = height;

    const copy = new ImageData(new Uint8ClampedArray(imageData.data), width, height);
    const { wm, roi } = cleanFrame(
      watermarkEngine.bg96,
      copy,
      width,
      height,
      item.base,
      item.settings,
      watermarkEngine.bg48
    );
    offscreen.getContext('2d').putImageData(copy, 0, 0);

    const maxW = 560;
    const scale = Math.min(1, maxW / width);
    mainCanvas.width = Math.round(width * scale);
    mainCanvas.height = Math.round(height * scale);
    const mctx = mainCanvas.getContext('2d');
    mctx.drawImage(offscreen, 0, 0, mainCanvas.width, mainCanvas.height);

    if (toggleBoxOverlay.checked) {
      mctx.strokeStyle = '#6366f1';
      mctx.lineWidth = 2;
      mctx.strokeRect(wm.x * scale, wm.y * scale, wm.width * scale, wm.height * scale);
    }

    lastRenderMeta = { scale, wm, width, height };

    if (item.originalBitmap) {
      const zctx = zoomOrigCanvas.getContext('2d');
      zctx.imageSmoothingEnabled = false;
      zctx.clearRect(0, 0, zoomOrigCanvas.width, zoomOrigCanvas.height);
      zctx.drawImage(
        item.originalBitmap,
        roi.x, roi.y, roi.width, roi.height,
        0, 0, zoomOrigCanvas.width, zoomOrigCanvas.height
      );
      if (toggleBoxOverlay.checked) {
        const sx = zoomOrigCanvas.width / roi.width;
        const sy = zoomOrigCanvas.height / roi.height;
        zctx.strokeStyle = '#60a5fa';
        zctx.lineWidth = 2;
        zctx.strokeRect((wm.x - roi.x) * sx, (wm.y - roi.y) * sy, wm.width * sx, wm.height * sy);
      }
    }

    const cctx = zoomCleanCanvas.getContext('2d');
    cctx.imageSmoothingEnabled = false;
    cctx.clearRect(0, 0, zoomCleanCanvas.width, zoomCleanCanvas.height);
    cctx.drawImage(
      offscreen,
      roi.x, roi.y, roi.width, roi.height,
      0, 0, zoomCleanCanvas.width, zoomCleanCanvas.height
    );
    if (toggleBoxOverlay.checked) {
      const sx = zoomCleanCanvas.width / roi.width;
      const sy = zoomCleanCanvas.height / roi.height;
      cctx.strokeStyle = '#34d399';
      cctx.lineWidth = 2;
      cctx.strokeRect((wm.x - roi.x) * sx, (wm.y - roi.y) * sy, wm.width * sx, wm.height * sy);
    }
  }

  function renderItemResult(item) {
    if (!item.result) {
      resultBox.classList.add('hidden');
      resultBox.innerHTML = '';
      return;
    }

    resultBox.classList.remove('hidden');
    const folderNote = item.savedToFolder
      ? `<span class="muted-text">Saved to <code>no watermark/${item.result.filename}</code></span>`
      : '';

    if (item.kind === 'image') {
      resultBox.innerHTML = `
        <div class="result-grid">
          <div class="result-card checker">
            <p class="tag-orig">Original</p>
            <img src="${item.result.originalUrl}" alt="Original image" />
          </div>
          <div class="result-card checker">
            <p class="tag-clean">Cleaned</p>
            <img src="${item.result.url}" alt="Cleaned image" />
          </div>
        </div>
        <div class="result-actions">
          <a href="${item.result.url}" download="${item.result.filename}" class="btn btn-success">Download again</a>
          ${folderNote}
        </div>
      `;
    } else {
      resultBox.innerHTML = `
        <div class="result-grid">
          <div class="result-card">
            <p class="tag-orig">Original Video</p>
            <video src="${item.result.originalUrl}" controls playsinline></video>
          </div>
          <div class="result-card">
            <p class="tag-clean">Cleaned Video</p>
            <video src="${item.result.url}" controls playsinline></video>
          </div>
        </div>
        <div class="result-actions">
          <a href="${item.result.url}" download="${item.result.filename}" class="btn btn-success">Download again</a>
          ${folderNote}
        </div>
      `;
    }
  }

  // ── Cleaning & Exporting ──
  async function cleanSingleItem(item, { autoDownload = true, saveFolder = false, showSingleBar = false } = {}) {
    if (!item || !item.frame || item.status === 'working') return;
    await ensureEngines();

    item.status = 'working';
    item.progress = 0;
    renderQueue();

    try {
      if (item.kind === 'image') {
        const { width, height, imageData } = item.frame;
        const copy = new ImageData(new Uint8ClampedArray(imageData.data), width, height);
        cleanFrame(
          watermarkEngine.bg96,
          copy,
          width,
          height,
          item.base,
          item.settings,
          watermarkEngine.bg48
        );

        const c = document.createElement('canvas');
        c.width = width;
        c.height = height;
        c.getContext('2d').putImageData(copy, 0, 0);

        const mime = imageFormatSelect.value;
        const quality = mime === 'image/png' ? undefined : 0.95;
        const blob = await new Promise((r) => c.toBlob(r, mime, quality));

        if (item.result?.url) URL.revokeObjectURL(item.result.url);
        if (item.result?.originalUrl) URL.revokeObjectURL(item.result.originalUrl);

        const filename = buildOutputName(item.file.name, false);
        const url = URL.createObjectURL(blob);
        const originalUrl = URL.createObjectURL(item.file);

        item.result = { blob, url, originalUrl, filename };
        item.progress = 1;
        item.status = 'done';

        if (saveFolder) item.savedToFolder = await saveBlobToServerFolder(blob, filename);
        if (autoDownload) triggerDownload(url, filename);
      } else {
        if (showSingleBar) {
          activeAbortController = new AbortController();
          progressBox.classList.remove('hidden');
          progressStatus.textContent = `Cleaning ${item.file.name}...`;
          progressPct.textContent = '0%';
          progressFill.style.width = '0%';
          btnExportCurrent.disabled = true;
        }

        const res = await videoEngine.process(item.file, {
          ...item.settings,
          signal: showSingleBar ? activeAbortController?.signal : null,
          onProgress: ({ progress }) => {
            item.progress = progress;
            if (showSingleBar) {
              const pct = Math.round(progress * 100);
              progressPct.textContent = `${pct}%`;
              progressFill.style.width = `${pct}%`;
            }
            renderQueue();
          },
        });

        if (item.result?.url) URL.revokeObjectURL(item.result.url);
        if (item.result?.originalUrl) URL.revokeObjectURL(item.result.originalUrl);

        const filename = buildOutputName(item.file.name, true);
        item.result = { ...res, filename };
        item.progress = 1;
        item.status = 'done';

        if (saveFolder) item.savedToFolder = await saveBlobToServerFolder(res.blob, filename);
        if (autoDownload) triggerDownload(res.url, filename);
      }
    } catch (err) {
      if (err.name === 'AbortError') {
        item.status = 'ready';
        item.progress = 0;
      } else {
        item.status = 'error';
        item.error = err.message || String(err);
      }
    } finally {
      if (showSingleBar) {
        activeAbortController = null;
        progressBox.classList.add('hidden');
        btnExportCurrent.disabled = false;
      }
      renderQueue();
      if (item.id === activeId) renderWorkspace();
    }
  }

  // Download each selected cleaned file individually (no ZIP)
  async function downloadSelected() {
    const done = items.filter((it) => it.selected && it.status === 'done' && it.result?.url);
    if (!done.length) return;
    btnDownloadSelected.disabled = true;
    for (const it of done) {
      triggerDownload(it.result.url, it.result.filename);
      await new Promise((r) => setTimeout(r, 350));
    }
    renderQueue();
  }

  // ── Event Bindings ──
  dropzone.addEventListener('click', () => fileInput.click());
  dropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fileInput.click();
    }
  });
  btnAddMore.addEventListener('click', () => fileInput.click());
  btnAddFolder.addEventListener('click', () => folderInput.click());

  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('drag-over');
  });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('drag-over'));
  dropzone.addEventListener('drop', async (e) => {
    e.preventDefault();
    e.stopPropagation();
    dropzone.classList.remove('drag-over');
    const files = await collectDroppedFiles(e.dataTransfer);
    if (files.length) ingestFiles(files);
  });

  // Allow dropping files anywhere on the page
  document.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types?.includes('Files')) {
      e.preventDefault();
    }
  });
  document.addEventListener('drop', async (e) => {
    if (!e.dataTransfer?.files?.length && !e.dataTransfer?.items?.length) return;
    e.preventDefault();
    dropzone.classList.remove('drag-over');
    const files = await collectDroppedFiles(e.dataTransfer);
    if (files.length) ingestFiles(files);
  });

  fileInput.addEventListener('change', (e) => {
    if (e.target.files?.length) ingestFiles(e.target.files);
    fileInput.value = '';
  });

  folderInput.addEventListener('change', (e) => {
    if (e.target.files?.length) ingestFiles(e.target.files);
    folderInput.value = '';
  });

  document.addEventListener('paste', (e) => {
    const clipItems = e.clipboardData?.items;
    if (!clipItems) return;
    const files = [];
    for (const ci of clipItems) {
      if (ci.kind === 'file') {
        const f = ci.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length) {
      e.preventDefault();
      ingestFiles(files);
    }
  });

  function bindSlider(el, key, isFloat) {
    el.addEventListener('input', (e) => {
      const item = getActiveItem();
      if (!item) return;
      item.settings[key] = isFloat ? parseFloat(e.target.value) : parseInt(e.target.value, 10);
      syncSlidersFromItem(item);
      renderPreviews(item);
    });
  }

  bindSlider(sliderGain, 'gain', true);
  bindSlider(sliderScale, 'sizeScale', true);
  bindSlider(sliderOffsetX, 'offsetX', false);
  bindSlider(sliderOffsetY, 'offsetY', false);

  toggleBoxOverlay.addEventListener('change', () => {
    const item = getActiveItem();
    if (item) renderPreviews(item);
  });

  mainCanvas.addEventListener('click', (e) => {
    const item = getActiveItem();
    if (!item || !lastRenderMeta) return;
    const rect = mainCanvas.getBoundingClientRect();
    const clickX = ((e.clientX - rect.left) * (mainCanvas.width / rect.width)) / lastRenderMeta.scale;
    const clickY = ((e.clientY - rect.top) * (mainCanvas.height / rect.height)) / lastRenderMeta.scale;

    const targetSize = Math.round(item.base.size * item.settings.sizeScale);
    item.settings.offsetX = Math.round(clickX - targetSize / 2 - item.base.x);
    item.settings.offsetY = Math.round(clickY - targetSize / 2 - item.base.y);
    syncSlidersFromItem(item);
    renderPreviews(item);
  });

  document.addEventListener('keydown', (e) => {
    const item = getActiveItem();
    if (!item || !item.frame) return;
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;

    const step = e.shiftKey ? 5 : 1;
    let changed = false;
    if (e.key === 'ArrowLeft') { item.settings.offsetX -= step; changed = true; }
    else if (e.key === 'ArrowRight') { item.settings.offsetX += step; changed = true; }
    else if (e.key === 'ArrowUp') { item.settings.offsetY -= step; changed = true; }
    else if (e.key === 'ArrowDown') { item.settings.offsetY += step; changed = true; }

    if (changed) {
      e.preventDefault();
      syncSlidersFromItem(item);
      renderPreviews(item);
    }
  });

  let scrubTimeout = null;
  videoScrubSlider.addEventListener('input', () => {
    const item = getActiveItem();
    if (!item || item.kind !== 'video') return;
    const ratio = parseInt(videoScrubSlider.value, 10) / 100;
    const dur = item.frame?.duration || 1;
    videoScrubTime.textContent = `${(dur * ratio).toFixed(1)}s`;

    clearTimeout(scrubTimeout);
    scrubTimeout = setTimeout(async () => {
      try {
        const frame = await grabVideoFrameAtRatio(item.file, ratio);
        if (item.originalBitmap) item.originalBitmap.close();
        item.frame = frame;
        item.originalBitmap = await createImageBitmap(frame.imageData);
        renderPreviews(item);
      } catch (err) {
        console.warn('Scrub error:', err);
      }
    }, 120);
  });

  btnReset.addEventListener('click', () => {
    const item = getActiveItem();
    if (!item || !item.detected) return;
    item.presetKey = item.detected.presetKey;
    item.settings = {
      gain: item.detected.gain,
      offsetX: item.detected.offsetX,
      offsetY: item.detected.offsetY,
      sizeScale: item.detected.sizeScale,
    };
    renderPresetButtons(item);
    syncSlidersFromItem(item);
    renderPreviews(item);
  });

  btnExportCurrent.addEventListener('click', () => {
    const item = getActiveItem();
    if (item) cleanSingleItem(item, { autoDownload: true, saveFolder: serverCanSave, showSingleBar: true });
  });

  btnCancelJob.addEventListener('click', () => {
    if (activeAbortController) activeAbortController.abort();
  });

  btnCleanAll.addEventListener('click', async () => {
    const pending = items.filter((it) => it.selected && it.status !== 'done' && it.frame);
    if (!pending.length) return;

    isBatchRunning = true;
    btnCleanAll.disabled = true;
    btnCleanAll.textContent = 'Cleaning...';
    renderQueue();

    try {
      const pendingImages = pending.filter((it) => it.kind === 'image');
      const pendingVideos = pending.filter((it) => it.kind === 'video');

      // Run images and videos concurrently in parallel pools!
      await Promise.all([
        runPool(pendingImages, IMAGE_CONCURRENCY, (it) =>
          cleanSingleItem(it, { autoDownload: true, saveFolder: serverCanSave })
        ),
        runPool(pendingVideos, VIDEO_CONCURRENCY, (it) =>
          cleanSingleItem(it, { autoDownload: true, saveFolder: serverCanSave })
        ),
      ]);

    } finally {
      isBatchRunning = false;
      renderQueue();
      renderWorkspace();
    }
  });

  btnDownloadSelected.addEventListener('click', downloadSelected);

  chkSelectAll.addEventListener('change', () => {
    for (const it of items) it.selected = chkSelectAll.checked;
    renderQueue();
  });

  btnRemoveSelected.addEventListener('click', () => {
    const keep = [];
    for (const it of items) {
      if (it.selected && it.status !== 'working') {
        if (it.originalBitmap) it.originalBitmap.close();
        if (it.result?.url) URL.revokeObjectURL(it.result.url);
        if (it.result?.originalUrl) URL.revokeObjectURL(it.result.originalUrl);
      } else keep.push(it);
    }
    items = keep;
    if (!items.some((it) => it.id === activeId)) activeId = items[0]?.id ?? null;
    renderQueue();
    renderWorkspace();
  });

  btnOpenFolder.addEventListener('click', async () => {
    try {
      await fetch('/api/open-output', { method: 'POST' });
    } catch {}
  });

  btnClearAll.addEventListener('click', () => {
    if (activeAbortController) activeAbortController.abort();
    for (const item of items) {
      if (item.originalBitmap) item.originalBitmap.close();
      if (item.result?.url) URL.revokeObjectURL(item.result.url);
      if (item.result?.originalUrl) URL.revokeObjectURL(item.result.originalUrl);
    }
    items = [];
    activeId = null;
    renderQueue();
    renderWorkspace();
  });
})();
