window.steamVault = {
  _b64: (bytes) => {
    let s = "";
    bytes.forEach((b) => (s += String.fromCharCode(b)));
    return btoa(s);
  },
  _unb64: (str) => Uint8Array.from(atob(str), (c) => c.charCodeAt(0)),

  async _deriveKey(passphrase, salt, iterations) {
    const enc = new TextEncoder();
    const material = await crypto.subtle.importKey(
      "raw", enc.encode(passphrase), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
      { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
      material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  },

  async encrypt(passphrase, plaintext) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await this._deriveKey(passphrase, salt, 210000);
    const ct = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv }, key, new TextEncoder().encode(plaintext));
    return JSON.stringify({
      v: 1,
      salt: this._b64(salt),
      iv: this._b64(iv),
      ct: this._b64(new Uint8Array(ct)),
    });
  },

  async decrypt(passphrase, blob) {
    const data = JSON.parse(blob);
    if (data.v !== 1) throw new Error("不支持的保险库版本");
    const salt = this._unb64(data.salt);
    const iv = this._unb64(data.iv);
    const ct = this._unb64(data.ct);
    const key = await this._deriveKey(passphrase, salt, 210000);
    try {
      const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ct);
      return new TextDecoder().decode(pt);
    } catch {
      throw new Error("密码错误");
    }
  },

  // Decrypt an SDA-encrypted maFile: PBKDF2-SHA1(50000) + AES-256-CBC/PKCS7, same as SDA's FileEncryptor.
  // Done in WebCrypto because .NET WASM does not support Aes.Create().
  async decryptMaFile(password, saltB64, ivB64, cipherB64) {
    let pt;
    try {
      const material = await crypto.subtle.importKey(
        "raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveKey"]);
      const key = await crypto.subtle.deriveKey(
        { name: "PBKDF2", salt: this._unb64(saltB64), iterations: 50000, hash: "SHA-1" },
        material, { name: "AES-CBC", length: 256 }, false, ["decrypt"]);
      pt = await crypto.subtle.decrypt(
        { name: "AES-CBC", iv: this._unb64(ivB64) }, key, this._unb64(cipherB64.trim()));
    } catch {
      throw new Error("密码错误，无法解密该 maFile。");
    }
    return new TextDecoder().decode(pt);
  },

  load() {
    return localStorage.getItem("steamVault.v1");
  },
  save(blob) {
    localStorage.setItem("steamVault.v1", blob);
  },
  clear() {
    localStorage.removeItem("steamVault.v1");
  },

  loadProxy() {
    return localStorage.getItem("steamProxyUrl.v1") || "";
  },
  saveProxy(url) {
    if (url) localStorage.setItem("steamProxyUrl.v1", url);
    else localStorage.removeItem("steamProxyUrl.v1");
  },

  // WinZip AES (AE-1/AE-2) encrypted zip entry: PBKDF2-HMAC-SHA1(1000) + AES-CTR (little-endian counter) + HMAC-SHA1.
  // SharpZipLib's AES path needs Aes.Create(), which is unavailable in browser WASM, so it runs in WebCrypto here.
  // rawB64 is [salt][2-byte verifier][ciphertext][10-byte auth code]; returns base64 of decrypted (still compressed) bytes.
  async decryptZipAes(password, rawB64, keySizeBits) {
    const raw = this._unb64(rawB64);
    const keyLen = keySizeBits / 8;
    const saltLen = keyLen / 2;
    if (raw.length < saltLen + 12) throw new Error("压缩包数据无效");
    const salt = raw.slice(0, saltLen);
    const verifier = raw.slice(saltLen, saltLen + 2);
    const authCode = raw.slice(raw.length - 10);
    const cipher = raw.slice(saltLen + 2, raw.length - 10);
    const material = await crypto.subtle.importKey(
      "raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits(
      { name: "PBKDF2", salt, iterations: 1000, hash: "SHA-1" }, material, (2 * keyLen + 2) * 8);
    const derived = new Uint8Array(bits);
    const encKey = derived.slice(0, keyLen);
    const authKey = derived.slice(keyLen, 2 * keyLen);
    if (derived[2 * keyLen] !== verifier[0] || derived[2 * keyLen + 1] !== verifier[1])
      throw new Error("密码错误");
    const hmacKey = await crypto.subtle.importKey("raw", authKey, { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
    const mac = new Uint8Array(await crypto.subtle.sign("HMAC", hmacKey, cipher));
    for (let i = 0; i < 10; i++) if (mac[i] !== authCode[i]) throw new Error("密码错误");
    const aesKey = await crypto.subtle.importKey("raw", encKey, "AES-CTR", false, ["encrypt"]);
    const out = new Uint8Array(cipher.length);
    for (let block = 0, off = 0; off < cipher.length; block++, off += 16) {
      const counter = new Uint8Array(16);
      let n = block + 1;
      for (let j = 0; j < 16 && n > 0; j++) { counter[j] = n & 0xff; n = Math.floor(n / 256); }
      const chunk = cipher.subarray(off, Math.min(off + 16, cipher.length));
      const ks = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-CTR", counter, length: 128 }, aesKey, chunk));
      out.set(ks, off);
    }
    return this._b64(out);
  },

  // Clipboard API needs a secure context (HTTPS/localhost); fall back to execCommand otherwise.
  async copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch { }
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "-1000px";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, text.length);
    let ok = false;
    try { ok = document.execCommand("copy"); } catch { }
    document.body.removeChild(ta);
    return ok;
  },
};