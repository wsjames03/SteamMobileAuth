window.steamVault = {
  _b64: (bytes) => {
    let s = "";
    bytes.forEach((b) => (s += String.fromCharCode(b)));
    return btoa(s);
  },
  _unb64: (str) => Uint8Array.from(atob(str), (c) => c.charCodeAt(0)),

  _state: null,

  _text: (s) => new TextEncoder().encode(s),

  async _passwordKek(passphrase, salt) {
    const material = await crypto.subtle.importKey(
      "raw", this._text(passphrase), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
      { name: "PBKDF2", salt, iterations: 210000, hash: "SHA-256" },
      material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  },

  // PRF output is stable per credential + salt; HKDF splits it into a key-encryption key.
  async _passkeyKek(prfOutput, salt) {
    const base = await crypto.subtle.importKey("raw", prfOutput, "HKDF", false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt, info: this._text("steamvault-passkey-kek-v1") },
      base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  },

  async _importDek(raw) {
    return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
  },

  async _wrapDek(dekRaw, kek) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, kek, dekRaw));
    return { iv: this._b64(iv), dek: this._b64(ct) };
  },

  async _unwrapDek(wrap, kek) {
    const raw = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: this._unb64(wrap.iv) }, kek, this._unb64(wrap.dek));
    return new Uint8Array(raw);
  },

  async _encryptData(json) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt(
      { name: "AES-GCM", iv }, this._state.dek, this._text(json)));
    this._state.iv = this._b64(iv);
    this._state.ct = this._b64(ct);
  },

  _persist() {
    const s = this._state;
    const blob = { v: 2, pw: s.pw };
    if (s.pk) blob.pk = s.pk;
    blob.iv = s.iv;
    blob.ct = s.ct;
    const text = JSON.stringify(blob);
    localStorage.setItem("steamVault.v1", text);
    return text;
  },

  // v2: random DEK encrypts the data; password and (optional) passkey PRF each wrap the DEK.
  async createVault(passphrase) {
    const dekRaw = crypto.getRandomValues(new Uint8Array(32));
    const dek = await this._importDek(dekRaw);
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const kek = await this._passwordKek(passphrase, salt);
    this._state = {
      dekRaw, dek,
      pw: { salt: this._b64(salt), ...(await this._wrapDek(dekRaw, kek)) },
      pk: null, iv: null, ct: null,
    };
    await this._encryptData("[]");
    return this._persist();
  },

  async unlockWithPassword(passphrase, blob) {
    const data = JSON.parse(blob);
    if (data.v === 1) {
      // Legacy v1 vault (key derived directly from password): decrypt, then migrate to v2.
      const material = await crypto.subtle.importKey(
        "raw", this._text(passphrase), "PBKDF2", false, ["deriveKey"]);
      const oldKey = await crypto.subtle.deriveKey(
        { name: "PBKDF2", salt: this._unb64(data.salt), iterations: 210000, hash: "SHA-256" },
        material, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
      let pt;
      try {
        pt = await crypto.subtle.decrypt(
          { name: "AES-GCM", iv: this._unb64(data.iv) }, oldKey, this._unb64(data.ct));
      } catch {
        throw new Error("密码错误");
      }
      const json = new TextDecoder().decode(pt);
      const dekRaw = crypto.getRandomValues(new Uint8Array(32));
      const dek = await this._importDek(dekRaw);
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const kek = await this._passwordKek(passphrase, salt);
      this._state = {
        dekRaw, dek,
        pw: { salt: this._b64(salt), ...(await this._wrapDek(dekRaw, kek)) },
        pk: null, iv: null, ct: null,
      };
      await this._encryptData(json);
      this._persist();
      return json;
    }
    if (data.v !== 2) throw new Error("不支持的保险库版本");
    const kek = await this._passwordKek(passphrase, this._unb64(data.pw.salt));
    let dekRaw;
    try {
      dekRaw = await this._unwrapDek(data.pw, kek);
    } catch {
      throw new Error("密码错误");
    }
    await this._activate(data, dekRaw);
    return this._decryptData(data);
  },

  async _activate(data, dekRaw) {
    const dek = await this._importDek(dekRaw);
    this._state = { dekRaw, dek, pw: data.pw, pk: data.pk || null, iv: data.iv, ct: data.ct };
  },

  async _decryptData(data) {
    let pt;
    try {
      pt = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: this._unb64(data.iv) }, this._state.dek, this._unb64(data.ct));
    } catch {
      throw new Error("保险库数据解密失败");
    }
    return new TextDecoder().decode(pt);
  },

  async save(json) {
    if (!this._state) throw new Error("保险库未解锁");
    await this._encryptData(json);
    return this._persist();
  },

  lock() {
    this._state = null;
  },

  async _prfOutput(credential) {
    if (!credential || !credential.getClientExtensionResults) return null;
    const ext = credential.getClientExtensionResults();
    const first = ext && ext.prf && ext.prf.results && ext.prf.results.first;
    // Some browsers expose results.first as a Promise; await handles both.
    const out = first ? await first : null;
    return out ? new Uint8Array(out) : null;
  },

  _passkeyError(e, fallback) {
    if (e && e.name === "NotAllowedError") return new Error("Passkey 验证已取消或超时");
    if (e && e.name === "SecurityError") return new Error("当前环境不允许使用 Passkey（需要 HTTPS 域名）：" + (e.message || ""));
    return new Error(fallback + (e && e.message ? "：" + e.message : ""));
  },

  async getPasskeyState() {
    let enabled = false;
    try {
      const raw = this.load();
      if (raw) {
        const data = JSON.parse(raw);
        enabled = data.v === 2 && !!data.pk;
      }
    } catch { }
    let supported = false;
    try {
      supported = !!window.PublicKeyCredential && !!navigator.credentials &&
        window.isSecureContext &&
        (await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable());
    } catch { }
    return { enabled, supported };
  },

  async enablePasskey() {
    if (!this._state) throw new Error("保险库未解锁");
    if (!window.PublicKeyCredential || !navigator.credentials || !window.isSecureContext)
      throw new Error("当前浏览器不支持 Passkey");
    const prfSalt = crypto.getRandomValues(new Uint8Array(32));
    let cred;
    try {
      cred = await navigator.credentials.create({
        publicKey: {
          challenge: crypto.getRandomValues(new Uint8Array(32)),
          rp: { name: "Steam 令牌" },
          user: {
            id: crypto.getRandomValues(new Uint8Array(16)),
            name: "steam-vault",
            displayName: "Steam 令牌保险库",
          },
          pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
          authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
          timeout: 60000,
          attestation: "none",
          extensions: { prf: { eval: { first: prfSalt } } },
        },
      });
    } catch (e) {
      throw this._passkeyError(e, "创建 Passkey 失败");
    }
    if (!cred) throw new Error("Passkey 验证已取消或超时");
    const credId = new Uint8Array(cred.rawId);
    let prfOut = await this._prfOutput(cred);
    if (!prfOut) {
      // Some authenticators only evaluate PRF during an assertion.
      let assertion;
      try {
        assertion = await navigator.credentials.get({
          publicKey: {
            challenge: crypto.getRandomValues(new Uint8Array(32)),
            allowCredentials: [{ type: "public-key", id: credId }],
            userVerification: "required",
            timeout: 60000,
            extensions: { prf: { eval: { first: prfSalt } } },
          },
        });
      } catch (e) {
        throw this._passkeyError(e, "Passkey 验证失败");
      }
      prfOut = assertion ? await this._prfOutput(assertion) : null;
    }
    if (!prfOut) throw new Error("此 Passkey 提供方不支持 PRF 扩展，无法用于解锁");
    const kek = await this._passkeyKek(prfOut, prfSalt);
    this._state.pk = {
      credId: this._b64(credId),
      prfSalt: this._b64(prfSalt),
      ...(await this._wrapDek(this._state.dekRaw, kek)),
    };
    return this._persist();
  },

  async unlockWithPasskey() {
    const raw = this.load();
    if (!raw) throw new Error("尚未创建保险库");
    const data = JSON.parse(raw);
    if (data.v !== 2 || !data.pk) throw new Error("未启用 Passkey 解锁");
    if (!window.PublicKeyCredential || !navigator.credentials)
      throw new Error("当前浏览器不支持 Passkey");
    const prfSalt = this._unb64(data.pk.prfSalt);
    let assertion;
    try {
      assertion = await navigator.credentials.get({
        publicKey: {
          challenge: crypto.getRandomValues(new Uint8Array(32)),
          allowCredentials: [{ type: "public-key", id: this._unb64(data.pk.credId) }],
          userVerification: "required",
          timeout: 60000,
          extensions: { prf: { eval: { first: prfSalt } } },
        },
      });
    } catch (e) {
      throw this._passkeyError(e, "Passkey 验证失败");
    }
    if (!assertion) throw new Error("Passkey 验证已取消或超时");
    const prfOut = await this._prfOutput(assertion);
    if (!prfOut) throw new Error("此设备不支持 Passkey PRF 扩展，请用密码解锁");
    const kek = await this._passkeyKek(prfOut, prfSalt);
    let dekRaw;
    try {
      dekRaw = await this._unwrapDek(data.pk, kek);
    } catch {
      throw new Error("该 Passkey 无法解锁此保险库");
    }
    await this._activate(data, dekRaw);
    return this._decryptData(data);
  },

  async disablePasskey() {
    if (!this._state) throw new Error("保险库未解锁");
    this._state.pk = null;
    return this._persist();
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

  // ---------- SDA lock.json unlock envelope (maFiles/lock.json written by SDA desktop) ----------

  _b32decode(str) {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let buffer = 0, bits = 0;
    const out = [];
    for (const c of str) {
      const v = alphabet.indexOf(c);
      if (v < 0) throw new Error("invalid base32");
      buffer = ((buffer << 5) | v) & 0x1fff;
      bits += 5;
      if (bits >= 8) { out.push((buffer >> (bits - 8)) & 0xff); bits -= 8; }
    }
    return new Uint8Array(out);
  },

  // Accepts the formatted key (SDA-RECOVERY-1-xxxx-...), the text of a saved recovery key file,
  // or a bare Base32 key. Returns 32 key bytes or null.
  _recoveryKeyBytes(text) {
    if (!text) return null;
    const prefix = "SDA-RECOVERY-1-";
    const idx = text.toUpperCase().indexOf(prefix);
    let candidate;
    if (idx >= 0) {
      // Take the 52 Base32 characters following the prefix (ignoring groups/separators), so
      // pasting a whole recovery-key file still works even if a single-line input strips newlines.
      const rest = text.slice(idx + prefix.length);
      let chars = "";
      for (let i = 0; i < rest.length && chars.length < 52; i++) {
        const c = rest[i];
        if (/[A-Za-z0-9]/.test(c)) chars += c;
        else if (c === "-" || c === " ") continue;
        else break;
      }
      candidate = chars;
    } else {
      candidate = text;
    }
    const cleaned = candidate.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
    if (!cleaned) return null;
    try {
      const bytes = this._b32decode(cleaned);
      return bytes.length === 32 ? bytes : null;
    } catch {
      return null;
    }
  },

  async _lockAesGcmDecrypt(kek, method) {
    const pt = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: this._unb64(method.iv), tagLength: 128 },
      kek, this._unb64(method.wrapped));
    return new TextDecoder().decode(pt);
  },

  async _unwrapLockRecovery(method, keyBytes, staticPassword) {
    const ikm = await crypto.subtle.importKey("raw", keyBytes, "HKDF", false, ["deriveBits"]);
    const k0 = new Uint8Array(await crypto.subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt: this._unb64(method.salt), info: this._text("sda-recovery-kek-v1") },
      ikm, 256));
    let kek;
    if (method.pwSalt) {
      if (!staticPassword) throw new Error("缺少静态密码");
      const material = await crypto.subtle.importKey(
        "raw", this._text(staticPassword), "PBKDF2", false, ["deriveBits"]);
      const p = new Uint8Array(await crypto.subtle.deriveBits(
        { name: "PBKDF2", salt: this._unb64(method.pwSalt), iterations: method.pwIterations || 210000, hash: "SHA-256" },
        material, 256));
      const pKey = await crypto.subtle.importKey("raw", p, "HKDF", false, ["deriveKey"]);
      kek = await crypto.subtle.deriveKey(
        { name: "HKDF", hash: "SHA-256", salt: k0, info: this._text("sda-recovery-pw-kek-v1") },
        pKey, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
    } else {
      kek = await crypto.subtle.importKey("raw", k0, { name: "AES-GCM" }, false, ["decrypt"]);
    }
    return this._lockAesGcmDecrypt(kek, method);
  },

  async _unwrapLockPassword(method, password) {
    const material = await crypto.subtle.importKey(
      "raw", this._text(password), "PBKDF2", false, ["deriveKey"]);
    const kek = await crypto.subtle.deriveKey(
      { name: "PBKDF2", salt: this._unb64(method.salt), iterations: method.iterations || 210000, hash: "SHA-256" },
      material, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
    return this._lockAesGcmDecrypt(kek, method);
  },

  // Returns the SDA file passkey wrapped in lock.json. `secret` is a recovery key or a legacy
// portable password; recovery methods that carry `pwSalt` also require `staticPassword`.
  async unlockLock(lockJson, secret, staticPassword) {
    let lock;
    try { lock = JSON.parse(lockJson); } catch { throw new Error("lock.json 格式无效"); }
    if (!lock || lock.v !== 1 || !Array.isArray(lock.methods))
      throw new Error("不支持的 lock.json 格式");
    if (!secret) throw new Error("请输入解锁密钥或密码");
    const valid = (m) => m && typeof m === "object" && m.salt && m.iv && m.wrapped;
    const recovery = lock.methods.filter((m) => valid(m) && m.type === "recovery");
    const passwords = lock.methods.filter((m) => valid(m) && m.type === "password");
    const keyBytes = this._recoveryKeyBytes(secret);
    if (keyBytes && recovery.length > 0) {
      let missingPw = false;
      for (const m of recovery) {
        if (m.pwSalt && !staticPassword) { missingPw = true; continue; }
        try { return await this._unwrapLockRecovery(m, keyBytes, staticPassword); } catch { }
      }
      if (missingPw) throw new Error("请输入恢复密钥的静态密码");
      throw new Error(staticPassword ? "恢复密钥或静态密码不正确" : "恢复密钥不正确");
    }
    if (passwords.length > 0) {
      for (const m of passwords) {
        try { return await this._unwrapLockPassword(m, secret); } catch { }
      }
      throw new Error("解锁密码不正确");
    }
    if (recovery.length > 0) {
      const protectedOnly = recovery.every((m) => !!m.pwSalt);
      throw new Error(protectedOnly
        ? "请输入 SDA-RECOVERY-1- 开头的恢复密钥和静态密码"
        : "请输入 SDA-RECOVERY-1- 开头的恢复密钥");
    }
    throw new Error("lock.json 中没有可用的解锁方式（Windows Hello / YubiKey 仅桌面端可用）");
  },

  load() {
    return localStorage.getItem("steamVault.v1");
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

  loadLang() {
    const saved = localStorage.getItem("steamVault.lang");
    if (["zh", "en", "ja", "ko"].includes(saved)) return saved;
    const nav = (navigator.language || "en").toLowerCase();
    if (nav.startsWith("zh")) return "zh";
    if (nav.startsWith("ja")) return "ja";
    if (nav.startsWith("ko")) return "ko";
    return "en";
  },
  saveLang(lang) {
    const v = ["zh", "en", "ja", "ko"].includes(lang) ? lang : "zh";
    localStorage.setItem("steamVault.lang", v);
    document.documentElement.lang = v === "zh" ? "zh-CN" : v;
  },
  applyLang(lang) {
    document.documentElement.lang = lang === "zh" ? "zh-CN" : lang;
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