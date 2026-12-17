# Gemini Watermark Remover

By **Christian Belencion** — live: https://christianbelencion11-creator.github.io/Gemini-no-watermark/

100% offline, ad-free.
Uses mathematical reverse alpha-blending (`Original = (Watermarked - alpha * 255) / (1 - alpha)`) — zero AI blurring, zero uploads, zero ads.

## Two Easy Ways to Use on Your PC

### 1. Visual Studio Web App (`Start Studio.bat`)
1. Double-click **`Start Studio.bat`** — opens the studio in your browser at `http://127.0.0.1:8765`.
2. **Drag & drop** Gemini images (`PNG`, `JPG`, `WebP`) or Veo/Flow videos (`MP4`, `WebM`, `MOV`), or press **`Ctrl+V`** to paste an image directly.
3. Watermark position is **auto-detected immediately** with live zoomed Before/After preview.
   - Turn on **Auto-download images** in the top bar to auto-clean & download images the moment you drop or paste them.
   - Drop multiple files at once for **Batch Cleaning**, or click on the preview / use Arrow keys to fine-tune.

*(Note: Double-clicking `index.html` directly also works for images; `Start Studio.bat` is needed for browser video encoding.)*

### 2. Zero-Browser Drag & Drop (`Drop_File_Here_To_Clean.bat`)
1. In Windows Explorer, **drag any image, video, or an entire folder** onto **`Drop_File_Here_To_Clean.bat`**.
2. It automatically detects the Gemini/Veo watermark, cleans it (preserving original audio on videos via FFmpeg), and saves **`<filename> no watermark.<ext>`** right beside the original file.


## Batch
Drop many files, tick the ones you want, click **Clean selected** — each file downloads separately (no ZIP). Use **Download selected** to re-download.

