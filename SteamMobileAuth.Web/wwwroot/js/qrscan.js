// Camera QR scanner for recovery keys: getUserMedia + jsQR (no BarcodeDetector on iOS Safari).
window.steamQr = {
  _stream: null,
  _video: null,
  _raf: null,
  _active: false,

  async start(video, dotNetRef) {
    this.stop();
    if (!video) throw new Error("找不到视频元素");
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia)
      throw new Error("当前环境不支持摄像头（需要 HTTPS 并允许访问相机）");
    if (!window.jsQR) throw new Error("二维码解码库未加载");

    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: false,
      });
    } catch (e) {
      throw new Error("无法打开摄像头：" + (e && e.message ? e.message : e));
    }
    if (!dotNetRef) { try { stream.getTracks().forEach((t) => t.stop()); } catch { } return; }

    this._stream = stream;
    this._video = video;
    this._active = true;
    video.setAttribute("playsinline", "");
    video.muted = true;
    video.srcObject = stream;
    try { await video.play(); } catch { }

    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    let last = 0;
    const tick = async (ts) => {
      if (!this._active) return;
      if (video.readyState >= 2 && video.videoWidth > 0 && ts - last >= 120) {
        last = ts;
        const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
        const w = Math.max(1, Math.round(video.videoWidth * scale));
        const h = Math.max(1, Math.round(video.videoHeight * scale));
        if (canvas.width !== w) canvas.width = w;
        if (canvas.height !== h) canvas.height = h;
        ctx.drawImage(video, 0, 0, w, h);
        try {
          const img = ctx.getImageData(0, 0, w, h);
          const code = window.jsQR(img.data, w, h, { inversionAttempts: "dontInvert" });
          if (code && code.data) {
            const text = code.data;
            this.stop();
            try { await dotNetRef.invokeMethodAsync("OnQrDecoded", text); } catch { }
            return;
          }
        } catch { }
      }
      this._raf = requestAnimationFrame(tick);
    };
    this._raf = requestAnimationFrame(tick);
  },

  // Decode a QR code from an image chosen in a file input. Returns { ok, text } or { ok: false, error }.
  async decodeImage(input) {
    const file = input && input.files && input.files[0];
    if (!file) return { ok: false, error: "没有选择图片" };
    if (!window.jsQR) return { ok: false, error: "二维码解码库未加载" };
    try { input.value = ""; } catch { }
    let bitmap;
    try {
      bitmap = await createImageBitmap(file);
    } catch (e) {
      return { ok: false, error: "无法读取图片，请选择 PNG/JPG 等图片文件" };
    }
    try {
      const max = 1400;
      const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
      const w = Math.max(1, Math.round(bitmap.width * scale));
      const h = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(bitmap, 0, 0, w, h);
      const img = ctx.getImageData(0, 0, w, h);
      const code = window.jsQR(img.data, w, h, { inversionAttempts: "attemptBoth" });
      if (code && code.data) return { ok: true, text: code.data };
      return { ok: false, error: "图片中没有识别到二维码，请换一张更清晰的图片" };
    } catch (e) {
      return { ok: false, error: "图片解码失败：" + (e && e.message ? e.message : e) };
    } finally {
      if (bitmap && bitmap.close) { try { bitmap.close(); } catch { } }
    }
  },

  stop() {
    this._active = false;
    if (this._raf) {
      try { cancelAnimationFrame(this._raf); } catch { }
      this._raf = null;
    }
    if (this._stream) {
      try { this._stream.getTracks().forEach((t) => t.stop()); } catch { }
      this._stream = null;
    }
    if (this._video) {
      try { this._video.pause(); this._video.srcObject = null; } catch { }
      this._video = null;
    }
  },
};