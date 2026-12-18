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