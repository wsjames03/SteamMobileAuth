window.steamVault = {
  _b64: (bytes) => {
    let s = "";
    bytes.forEach((b) => (s += String.fromCharCode(b)));
    return btoa(s);
  },
  _unb64: (str) => Uint8Array.from(atob(str), (c) => c.charCodeAt(0)),

  _state: null,

  _text: (s) => new TextEncoder().encode(s),

  // ---------- v3 vault format constants ----------

  // PBKDF2-SHA256 iterations for newly created/upgraded vaults and backups.
  V3_ITERATIONS: 600000,
  MIN_ITERATIONS: 10000,
  MAX_ITERATIONS: 5000000,
  RECOVERY_PREFIX: "SVA-RECOVERY-1-",
  BACKUP_FORMAT: "steam-vault-backup",

  _randomBytes(n) {
    return crypto.getRandomValues(new Uint8Array(n));
  },

  _randomId() {
    // 16 random bytes as base64url (22 chars).
    const bytes = this._randomBytes(16);
    return this._b64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  },

  _aadData(id, rev) {
    return this._text("steamvault:v3:data:" + id + ":" + rev);
  },
  _aadSlot(slot, id) {
    return this._text("steamvault:v3:" + slot + ":" + id);
  },

  _bytesEqual(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
    return diff === 0;
  },

  async _passwordKek(passphrase, salt, iterations) {
    const material = await crypto.subtle.importKey(
      "raw", this._text(passphrase), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
      { name: "PBKDF2", salt, iterations: iterations || 210000, hash: "SHA-256" },
      material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  },

  // PRF output is stable per credential + salt; HKDF splits it into a key-encryption key.
  async _passkeyKek(prfOutput, salt) {
    const base = await crypto.subtle.importKey("raw", prfOutput, "HKDF", false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt, info: this._text("steamvault-passkey-kek-v1") },
      base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  },

  async _recoveryKek(keyBytes, salt) {
    const base = await crypto.subtle.importKey("raw", keyBytes, "HKDF", false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt, info: this._text("steamvault-recovery-kek-v1") },
      base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  },

  async _importDek(raw) {
    return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
  },

  async _wrapDek(dekRaw, kek, aad) {
    const iv = this._randomBytes(12);
    const params = { name: "AES-GCM", iv };
    if (aad) params.additionalData = aad;
    const ct = new Uint8Array(await crypto.subtle.encrypt(params, kek, dekRaw));
    return { iv: this._b64(iv), dek: this._b64(ct) };
  },

  async _unwrapDek(wrap, kek, aad) {
    const params = { name: "AES-GCM", iv: this._unb64(wrap.iv) };
    if (aad) params.additionalData = aad;
    const raw = await crypto.subtle.decrypt(params, kek, this._unb64(wrap.dek));
    return new Uint8Array(raw);
  },

  async _encryptData(json) {
    const s = this._state;
    const iv = this._randomBytes(12);
    const params = { name: "AES-GCM", iv };
    if (s.v === 3) params.additionalData = this._aadData(s.id, s.rev);
    const ct = new Uint8Array(await crypto.subtle.encrypt(params, s.dek, this._text(json)));
    s.iv = this._b64(iv);
    s.ct = this._b64(ct);
  },

  _serialize() {
    const s = this._state;
    if (s.v === 3) {
      const blob = { v: 3, id: s.id, rev: s.rev, pw: s.pw };
      if (s.pk) blob.pk = s.pk;
      if (s.rk) blob.rk = s.rk;
      blob.iv = s.iv;
      blob.ct = s.ct;
      return JSON.stringify(blob);
    }
    const blob = { v: 2, pw: s.pw };
    if (s.pk) blob.pk = s.pk;
    blob.iv = s.iv;
    blob.ct = s.ct;
    return JSON.stringify(blob);
  },

  _writeMeta(id, rev) {
    try { localStorage.setItem("steamVault.meta", JSON.stringify({ id, rev })); } catch { }
  },
  _readMeta() {
    try {
      const raw = localStorage.getItem("steamVault.meta");
      if (!raw) return null;
      const m = JSON.parse(raw);
      if (m && typeof m.id === "string" && Number.isInteger(m.rev)) return m;
    } catch { }
    return null;
  },
  _checkRollback(data) {
    const meta = this._readMeta();
    if (meta && meta.id === data.id && meta.rev > data.rev)
      throw new Error("检测到保险库版本回退（可能被回滚），已拒绝解锁");
  },

  _persist() {
    const text = this._serialize();
    localStorage.setItem("steamVault.v1", text);
    if (this._state && this._state.v === 3) this._writeMeta(this._state.id, this._state.rev);
    return text;
  },

  // ---------- strict validation ----------

  _isPlainObject(o) {
    return !!o && typeof o === "object" && !Array.isArray(o);
  },
  _onlyKeys(o, allowed) {
    for (const k of Object.keys(o)) if (!allowed.includes(k)) return false;
    return true;
  },
  _b64Bytes(str, minLen, maxLen) {
    if (typeof str !== "string" || str.length === 0 || str.length > 8 * 1024 * 1024) return null;
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(str)) return null;
    let bytes;
    try { bytes = this._unb64(str); } catch { return null; }
    if (bytes.length < minLen || bytes.length > maxLen) return null;
    return bytes;
  },
  _isInt(v, min, max) {
    return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
  },

  _validateV3(data) {
    const bad = () => { throw new Error("保险库文件格式无效"); };
    if (!this._isPlainObject(data) || !this._onlyKeys(data, ["v", "id", "rev", "pw", "pk", "rk", "iv", "ct"])) bad();
    if (data.v !== 3) throw new Error("不支持的保险库版本");
    if (typeof data.id !== "string" || !/^[A-Za-z0-9_-]{16,64}$/.test(data.id)) bad();
    if (!this._isInt(data.rev, 1, 2147483647)) bad();
    const checkWrap = (w, allowedKeys, saltMin, saltMax) => {
      if (!this._isPlainObject(w) || !this._onlyKeys(w, allowedKeys)) bad();
      if (!this._b64Bytes(w.iv, 12, 12)) bad();
      if (!this._b64Bytes(w.dek, 48, 48)) bad();
      if (allowedKeys.includes("salt") && !this._b64Bytes(w.salt, saltMin, saltMax)) bad();
    };
    if (!this._isPlainObject(data.pw)) bad();
    checkWrap(data.pw, ["salt", "iterations", "iv", "dek"], 16, 64);
    if (!this._isInt(data.pw.iterations, this.MIN_ITERATIONS, this.MAX_ITERATIONS)) bad();
    if (data.pk !== undefined) {
      if (!this._isPlainObject(data.pk) || !this._onlyKeys(data.pk, ["credId", "prfSalt", "iv", "dek"])) bad();
      if (typeof data.pk.credId !== "string" || data.pk.credId.length < 1 || data.pk.credId.length > 1024) bad();
      if (!this._b64Bytes(data.pk.prfSalt, 16, 64)) bad();
      if (!this._b64Bytes(data.pk.iv, 12, 12)) bad();
      if (!this._b64Bytes(data.pk.dek, 48, 48)) bad();
    }
    if (data.rk !== undefined) checkWrap(data.rk, ["salt", "iv", "dek"], 16, 64);
    if (!this._b64Bytes(data.iv, 12, 12)) bad();
    if (!this._b64Bytes(data.ct, 16, 4 * 1024 * 1024)) bad();
    return data;
  },

  // v2: random DEK encrypts the data; password and (optional) passkey PRF each wrap the DEK.
  // v3: same, plus vault id/rev, AAD binding, configurable KDF iterations and optional recovery key wrap.
  async createVault(passphrase, withRecovery) {
    const dekRaw = this._randomBytes(32);
    const dek = await this._importDek(dekRaw);
    const id = this._randomId();
    const rev = 1;
    const salt = this._randomBytes(16);
    const iterations = this.V3_ITERATIONS;
    const kek = await this._passwordKek(passphrase, salt, iterations);
    const pw = {
      salt: this._b64(salt),
      iterations,
      ...(await this._wrapDek(dekRaw, kek, this._aadSlot("pw", id))),
    };
    let rk = null;
    let recoveryKey = null;
    if (withRecovery) {
      recoveryKey = this._generateRecoveryKey();
      rk = await this._recoveryWrap(this._recoveryKeyInputBytes(recoveryKey), dekRaw, id);
    }
    this._state = { v: 3, id, rev, dekRaw, dek, pw, pk: null, rk, iv: null, ct: null };
    await this._encryptData("[]");
    return { blob: this._persist(), recoveryKey };
  },

  // Migrate a v1/v2 vault (decrypted with password) into the v3 format.
  async _upgradeToV3(passphrase, dekRaw, plaintextJson, legacyPk) {
    const id = this._randomId();
    const rev = 1;
    const salt = this._randomBytes(16);
    const iterations = this.V3_ITERATIONS;
    const kek = await this._passwordKek(passphrase, salt, iterations);
    const pw = {
      salt: this._b64(salt),
      iterations,
      ...(await this._wrapDek(dekRaw, kek, this._aadSlot("pw", id))),
    };
    let pk = null;
    if (legacyPk && typeof legacyPk === "object" && legacyPk.credId && legacyPk.prfSalt && legacyPk.iv && legacyPk.dek) {
      // Old passkey wrap has no AAD; unlockWithPasskey tries AAD first and falls back to legacy.
      pk = { credId: legacyPk.credId, prfSalt: legacyPk.prfSalt, iv: legacyPk.iv, dek: legacyPk.dek };
    }
    this._state = { v: 3, id, rev, dekRaw, dek: await this._importDek(dekRaw), pw, pk, rk: null, iv: null, ct: null };
    await this._encryptData(plaintextJson);
    this._persist();
  },

  async unlockWithPassword(passphrase, blob) {
    let data;
    try { data = JSON.parse(blob); } catch { throw new Error("保险库文件格式无效"); }
    if (!this._isPlainObject(data)) throw new Error("保险库文件格式无效");
    if (data.v === 1) {
      // Legacy v1 vault (key derived directly from password): decrypt, then migrate to v3.
      let oldKey, pt;
      try {
        const material = await crypto.subtle.importKey(
          "raw", this._text(passphrase), "PBKDF2", false, ["deriveKey"]);
        oldKey = await crypto.subtle.deriveKey(
          { name: "PBKDF2", salt: this._unb64(data.salt), iterations: 210000, hash: "SHA-256" },
          material, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
      } catch { throw new Error("保险库文件格式无效"); }
      try {
        pt = await crypto.subtle.decrypt(
          { name: "AES-GCM", iv: this._unb64(data.iv) }, oldKey, this._unb64(data.ct));
      } catch {
        throw new Error("密码错误");
      }
      const json = new TextDecoder().decode(pt);
      const dekRaw = this._randomBytes(32);
      await this._upgradeToV3(passphrase, dekRaw, json, null);
      return json;
    }
    if (data.v === 2) {
      if (!this._isPlainObject(data.pw)) throw new Error("保险库文件格式无效");
      const salt = this._b64Bytes(data.pw.salt, 8, 64);
      if (!salt || !this._b64Bytes(data.pw.iv, 12, 12) || !this._b64Bytes(data.pw.dek, 48, 48))
        throw new Error("保险库文件格式无效");
      const kek = await this._passwordKek(passphrase, salt, 210000);
      let dekRaw;
      try { dekRaw = await this._unwrapDek(data.pw, kek); } catch { throw new Error("密码错误"); }
      const dek = await this._importDek(dekRaw);
      this._state = { v: 2, dekRaw, dek, pw: data.pw, pk: data.pk || null, iv: data.iv, ct: data.ct };
      let json;
      try { json = await this._decryptData(data); } catch { throw new Error("保险库数据解密失败"); }
      await this._upgradeToV3(passphrase, dekRaw, json, data.pk || null);
      return json;
    }
    if (data.v !== 3) throw new Error("不支持的保险库版本");
    this._validateV3(data);
    const salt = this._b64Bytes(data.pw.salt, 16, 64);
    const kek = await this._passwordKek(passphrase, salt, data.pw.iterations);
    let dekRaw;
    try { dekRaw = await this._unwrapDek(data.pw, kek, this._aadSlot("pw", data.id)); }
    catch { throw new Error("密码错误"); }
    this._checkRollback(data);
    this._state = {
      v: 3, id: data.id, rev: data.rev, dekRaw, dek: await this._importDek(dekRaw),
      pw: data.pw, pk: data.pk || null, rk: data.rk || null, iv: data.iv, ct: data.ct,
    };
    return this._decryptData(data);
  },

  async _decryptData(data) {
    const s = this._state;
    let pt;
    try {
      const params = { name: "AES-GCM", iv: this._unb64(data.iv) };
      if (s.v === 3) params.additionalData = this._aadData(s.id, s.rev);
      pt = await crypto.subtle.decrypt(params, s.dek, this._unb64(data.ct));
    } catch {
      throw new Error("保险库数据解密失败");
    }
    return new TextDecoder().decode(pt);
  },

  async _bumpRev() {
    if (!this._state || this._state.v !== 3) return;
    if (this._state.rev >= 2147483647) throw new Error("保险库版本号已达上限");
    const plain = await this._decryptData(this._state);
    this._state.rev += 1;
    await this._encryptData(plain);
  },

  async save(json) {
    if (!this._state) throw new Error("保险库未解锁");
    if (this._state.v === 3) {
      if (this._state.rev >= 2147483647) throw new Error("保险库版本号已达上限");
      this._state.rev += 1;
    }
    await this._encryptData(json);
    return this._persist();
  },

  lock() {
    this._state = null;
  },

  // ---------- recovery key ----------

  _b32encode(bytes) {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let bits = 0, value = 0, out = "";
    for (const b of bytes) {
      value = (value << 8) | b;
      bits += 8;
      while (bits >= 5) {
        out += alphabet[(value >>> (bits - 5)) & 31];
        bits -= 5;
      }
    }
    if (bits > 0) out += alphabet[(value << (5 - bits)) & 31];
    return out;
  },

  _generateRecoveryKey() {
    const bytes = this._randomBytes(32);
    const s = this._b32encode(bytes);
    const groups = s.match(/.{1,4}/g).join("-");
    return this.RECOVERY_PREFIX + groups;
  },

  // Accepts the formatted key (SVA-RECOVERY-1-xxxx-...), a full saved text, or a bare Base32 key.
  // Returns 32 key bytes or null.
  _recoveryKeyInputBytes(text) {
    if (typeof text !== "string") return null;
    const up = text.toUpperCase();
    const idx = up.indexOf(this.RECOVERY_PREFIX);
    let candidate;
    if (idx >= 0) {
      candidate = up.slice(idx + this.RECOVERY_PREFIX.length);
    } else {
      // Tolerate separators swapped/missing in the prefix itself (e.g. "SVA RECOVERY 1 ...").
      const compact = up.replace(/[\s-]/g, "");
      const compactPrefix = this.RECOVERY_PREFIX.replace(/-/g, "");
      const cidx = compact.indexOf(compactPrefix);
      candidate = cidx >= 0 ? compact.slice(cidx + compactPrefix.length) : up;
    }
    let cleaned = "";
    for (const c of candidate) {
      if (/[A-Z2-7]/.test(c)) cleaned += c;
      else if (c === "-" || c === " " || c === "\n" || c === "\r" || c === "\t") continue;
      else break;
    }
    if (!cleaned) return null;
    try {
      const bytes = this._b32decode(cleaned);
      return bytes.length === 32 ? bytes : null;
    } catch {
      return null;
    }
  },

  async _recoveryWrap(keyBytes, dekRaw, id) {
    const salt = this._randomBytes(32);
    const kek = await this._recoveryKek(keyBytes, salt);
    const wrap = await this._wrapDek(dekRaw, kek, this._aadSlot("rk", id));
    return { salt: this._b64(salt), ...wrap };
  },

  hasRecoveryKey(blob) {
    try {
      const d = JSON.parse(blob);
      return !!d && d.v === 3 && !!d.rk;
    } catch {
      return false;
    }
  },

  // Generate or replace the recovery key for the currently unlocked vault. Returns the new key (shown once).
  async setRecoveryKey() {
    if (!this._state) throw new Error("保险库未解锁");
    if (this._state.v !== 3) throw new Error("请先用保险库密码解锁一次以升级保险库格式");
    const keyStr = this._generateRecoveryKey();
    const keyBytes = this._recoveryKeyInputBytes(keyStr);
    await this._bumpRev();
    this._state.rk = await this._recoveryWrap(keyBytes, this._state.dekRaw, this._state.id);
    return { blob: this._persist(), recoveryKey: keyStr };
  },

  async removeRecoveryKey() {
    if (!this._state) throw new Error("保险库未解锁");
    if (this._state.v !== 3) throw new Error("请先用保险库密码解锁一次以升级保险库格式");
    await this._bumpRev();
    this._state.rk = null;
    return this._persist();
  },

  // Reset the vault password with the recovery key. Rotates the DEK, drops the Passkey wrap
  // (it must be re-enrolled after unlocking) and generates a fresh recovery key.
  async resetWithRecoveryKey(blobText, recoveryKeyText, newPassword) {
    let data;
    try { data = JSON.parse(blobText); } catch { throw new Error("保险库文件格式无效"); }
    if (!this._isPlainObject(data)) throw new Error("保险库文件格式无效");
    if (data.v !== 3) throw new Error("不支持的保险库版本");
    this._validateV3(data);
    if (!data.rk) throw new Error("此保险库未启用恢复密钥");
    if (typeof newPassword !== "string" || newPassword.length < 6) throw new Error("密码至少 6 位");
    const keyBytes = this._recoveryKeyInputBytes(recoveryKeyText);
    if (!keyBytes) throw new Error("恢复密钥格式无效");
    const rkSalt = this._b64Bytes(data.rk.salt, 16, 64);
    const rkKek = await this._recoveryKek(keyBytes, rkSalt);
    let dekRaw;
    try { dekRaw = await this._unwrapDek(data.rk, rkKek, this._aadSlot("rk", data.id)); }
    catch { throw new Error("恢复密钥不正确"); }
    const oldDek = await this._importDek(dekRaw);
    let plaintext;
    try {
      const pt = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: this._unb64(data.iv), additionalData: this._aadData(data.id, data.rev) },
        oldDek, this._unb64(data.ct));
      plaintext = new TextDecoder().decode(pt);
    } catch {
      throw new Error("保险库数据解密失败");
    }

    // Rotate DEK so the old recovery key / old backups cannot decrypt future data.
    const newDekRaw = this._randomBytes(32);
    const newDek = await this._importDek(newDekRaw);
    const meta = this._readMeta();
    let rev = data.rev + 1;
    if (meta && meta.id === data.id && meta.rev >= rev) rev = meta.rev + 1;
    if (rev > 2147483647) throw new Error("保险库版本号已达上限");
    const salt = this._randomBytes(16);
    const iterations = this.V3_ITERATIONS;
    const pwKek = await this._passwordKek(newPassword, salt, iterations);
    const pw = {
      salt: this._b64(salt),
      iterations,
      ...(await this._wrapDek(newDekRaw, pwKek, this._aadSlot("pw", data.id))),
    };
    const newKeyStr = this._generateRecoveryKey();
    const rk = await this._recoveryWrap(this._recoveryKeyInputBytes(newKeyStr), newDekRaw, data.id);

    this._state = {
      v: 3, id: data.id, rev, dekRaw: newDekRaw, dek: newDek, pw, pk: null, rk, iv: null, ct: null,
    };
    await this._encryptData(plaintext);
    const blob = this._persist();
    this._state = null;
    return { blob, recoveryKey: newKeyStr };
  },

  // ---------- offline encrypted backup export / import ----------

  _backupAad(iterations, saltB64) {
    return this._text("steam-vault-backup:v1:PBKDF2-SHA256:" + iterations + ":" + saltB64);
  },

  _backupKey(passphrase, salt, iterations) {
    return this._passwordKek(passphrase, salt, iterations);
  },

  _parseBackupHeader(text) {
    if (typeof text !== "string") throw new Error("备份文件格式无效");
    if (text.length > 2 * 1024 * 1024) throw new Error("备份文件过大");
    let obj;
    try { obj = JSON.parse(text); } catch { throw new Error("备份文件格式无效"); }
    const bad = () => { throw new Error("备份文件格式无效"); };
    if (!this._isPlainObject(obj) || !this._onlyKeys(obj, ["format", "v", "kdf", "iv", "ct"])) bad();
    if (obj.format !== this.BACKUP_FORMAT) bad();
    if (obj.v !== 1) bad();
    if (!this._isPlainObject(obj.kdf) || !this._onlyKeys(obj.kdf, ["alg", "iterations", "salt"])) bad();
    if (obj.kdf.alg !== "PBKDF2-SHA256") bad();
    if (!this._isInt(obj.kdf.iterations, this.MIN_ITERATIONS, this.MAX_ITERATIONS)) bad();
    const salt = this._b64Bytes(obj.kdf.salt, 16, 64);
    if (!salt) bad();
    const iv = this._b64Bytes(obj.iv, 12, 12);
    if (!iv) bad();
    const ct = this._b64Bytes(obj.ct, 16, 1024 * 1024);
    if (!ct) bad();
    return { iterations: obj.kdf.iterations, salt, saltB64: obj.kdf.salt, iv, ct };
  },

  // Non-throwing header check for the UI (called right after a file is selected).
  inspectBackup(text) {
    try {
      this._parseBackupHeader(text);
      return { ok: true, error: null };
    } catch (e) {
      return { ok: false, error: (e && e.message) || "备份文件格式无效" };
    }
  },

  async _verifyCurrentPassword(vaultPassword) {
    const s = this._state;
    const salt = this._b64Bytes(s.pw.salt, 16, 64);
    const kek = await this._passwordKek(vaultPassword, salt, s.pw.iterations);
    let raw;
    try { raw = await this._unwrapDek(s.pw, kek, this._aadSlot("pw", s.id)); }
    catch { throw new Error("密码错误"); }
    if (!this._bytesEqual(raw, s.dekRaw)) throw new Error("密码错误");
  },

  // Returns the backup file JSON text. Requires the current vault password (step-up) and an
  // independent backup passphrase.
  async createBackup(vaultPassword, backupPassphrase) {
    if (!this._state) throw new Error("保险库未解锁");
    if (typeof backupPassphrase !== "string" || backupPassphrase.length < 8) throw new Error("备份口令至少 8 位");
    if (backupPassphrase === vaultPassword) throw new Error("备份口令不能与保险库密码相同");
    if (this._state.v === 2) {
      // Unlocked via Passkey from a legacy v2 vault: use the step-up password to migrate to v3 now.
      const s = this._state;
      const salt = this._b64Bytes(s.pw.salt, 8, 64);
      if (!salt) throw new Error("保险库文件格式无效");
      const kek = await this._passwordKek(vaultPassword, salt, 210000);
      let raw;
      try { raw = await this._unwrapDek(s.pw, kek); } catch { throw new Error("密码错误"); }
      if (!this._bytesEqual(raw, s.dekRaw)) throw new Error("密码错误");
      const json = await this._decryptData(s);
      await this._upgradeToV3(vaultPassword, raw, json, s.pk);
    }
    if (this._state.v !== 3) throw new Error("请先用保险库密码解锁一次以升级保险库格式");
    await this._verifyCurrentPassword(vaultPassword);
    const blobText = this._serialize();
    const salt = this._randomBytes(16);
    const iterations = this.V3_ITERATIONS;
    const saltB64 = this._b64(salt);
    const key = await this._backupKey(backupPassphrase, salt, iterations);
    const iv = this._randomBytes(12);
    const ct = new Uint8Array(await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: this._backupAad(iterations, saltB64) },
      key, this._text(blobText)));
    return JSON.stringify({
      format: this.BACKUP_FORMAT,
      v: 1,
      kdf: { alg: "PBKDF2-SHA256", iterations, salt: saltB64 },
      iv: this._b64(iv),
      ct: this._b64(ct),
    });
  },

  // Decrypt and strictly validate a backup file. Returns the inner vault blob and its metadata.
  async openBackup(text, backupPassphrase) {
    const h = this._parseBackupHeader(text);
    if (typeof backupPassphrase !== "string" || backupPassphrase.length === 0) throw new Error("请输入备份口令");
    const key = await this._backupKey(backupPassphrase, h.salt, h.iterations);
    let pt;
    try {
      pt = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: h.iv, additionalData: this._backupAad(h.iterations, h.saltB64) },
        key, h.ct);
    } catch {
      throw new Error("备份口令错误或备份文件已损坏");
    }
    const innerText = new TextDecoder().decode(pt);
    let inner;
    try { inner = JSON.parse(innerText); } catch { throw new Error("备份文件格式无效"); }
    this._validateV3(inner);
    return {
      blob: innerText,
      id: inner.id,
      rev: inner.rev,
      hasRecoveryKey: !!inner.rk,
      hasPasskey: !!inner.pk,
    };
  },

  // Summary of a local vault blob (used to warn about older/different backups before replacing).
  summarize(blobText) {
    if (!blobText) return { exists: false, v: 0, id: "", rev: 0 };
    try {
      const d = JSON.parse(blobText);
      if (!this._isPlainObject(d)) return { exists: false, v: 0, id: "", rev: 0 };
      return {
        exists: true,
        v: typeof d.v === "number" ? d.v : 0,
        id: typeof d.id === "string" ? d.id : "",
        rev: Number.isInteger(d.rev) ? d.rev : 0,
      };
    } catch {
      return { exists: false, v: 0, id: "", rev: 0 };
    }
  },

  // Replace the local vault with an imported (already validated) blob, keeping the previous blob as a snapshot.
  replaceVault(blobText) {
    let parsed;
    try { parsed = JSON.parse(blobText); } catch { throw new Error("备份文件格式无效"); }
    this._validateV3(parsed);
    const canonical = JSON.stringify(parsed);
    const old = localStorage.getItem("steamVault.v1");
    if (old) localStorage.setItem("steamVault.v1.prev", old);
    else localStorage.removeItem("steamVault.v1.prev");
    localStorage.setItem("steamVault.v1", canonical);
    this._writeMeta(parsed.id, parsed.rev);
    this._state = null;
    return canonical;
  },

  hasPrev() {
    return !!localStorage.getItem("steamVault.v1.prev");
  },

  // Swap the local vault with the snapshot saved before the last import (can be undone again).
  restorePrev() {
    const prev = localStorage.getItem("steamVault.v1.prev");
    if (!prev) throw new Error("没有可恢复的上一份保险库");
    let parsed;
    try { parsed = JSON.parse(prev); } catch { throw new Error("保险库文件格式无效"); }
    if (!this._isPlainObject(parsed)) throw new Error("保险库文件格式无效");
    if (parsed.v === 3) this._validateV3(parsed);
    else if (parsed.v === 2) {
      if (!this._isPlainObject(parsed.pw) || !this._b64Bytes(parsed.pw.salt, 8, 64) ||
          !this._b64Bytes(parsed.pw.iv, 12, 12) || !this._b64Bytes(parsed.pw.dek, 48, 48) ||
          !this._b64Bytes(parsed.iv, 12, 12) || !this._b64Bytes(parsed.ct, 16, 4 * 1024 * 1024))
        throw new Error("保险库文件格式无效");
    } else throw new Error("不支持的保险库版本");
    const cur = localStorage.getItem("steamVault.v1");
    if (cur) localStorage.setItem("steamVault.v1.prev", cur);
    else localStorage.removeItem("steamVault.v1.prev");
    localStorage.setItem("steamVault.v1", prev);
    if (parsed.v === 3) this._writeMeta(parsed.id, parsed.rev);
    else { try { localStorage.removeItem("steamVault.meta"); } catch { } }
    this._state = null;
    return prev;
  },

  downloadText(filename, text) {
    const blob = new Blob([text], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  },

  // ---------- Passkey ----------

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
        enabled = (data.v === 2 || data.v === 3) && !!data.pk;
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
    const prfSalt = this._randomBytes(32);
    let cred;
    try {
      cred = await navigator.credentials.create({
        publicKey: {
          challenge: this._randomBytes(32),
          rp: { name: "Steam 令牌" },
          user: {
            id: this._randomBytes(16),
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
            challenge: this._randomBytes(32),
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
    const aad = this._state.v === 3 ? this._aadSlot("pk", this._state.id) : undefined;
    const wrap = await this._wrapDek(this._state.dekRaw, kek, aad);
    if (this._state.v === 3) await this._bumpRev();
    this._state.pk = {
      credId: this._b64(credId),
      prfSalt: this._b64(prfSalt),
      ...wrap,
    };
    return this._persist();
  },

  async unlockWithPasskey() {
    const raw = this.load();
    if (!raw) throw new Error("尚未创建保险库");
    let data;
    try { data = JSON.parse(raw); } catch { throw new Error("保险库文件格式无效"); }
    if (!this._isPlainObject(data)) throw new Error("保险库文件格式无效");
    if (data.v === 3) this._validateV3(data);
    else if (data.v !== 2) throw new Error("不支持的保险库版本");
    if (!data.pk) throw new Error("未启用 Passkey 解锁");
    if (!window.PublicKeyCredential || !navigator.credentials)
      throw new Error("当前浏览器不支持 Passkey");
    const prfSalt = this._unb64(data.pk.prfSalt);
    let assertion;
    try {
      assertion = await navigator.credentials.get({
        publicKey: {
          challenge: this._randomBytes(32),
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
    let WrappedDek;
    if (data.v === 3) {
      try { WrappedDek = await this._unwrapDek(data.pk, kek, this._aadSlot("pk", data.id)); }
      catch {
        try { WrappedDek = await this._unwrapDek(data.pk, kek); } catch { WrappedDek = null; }
      }
    } else {
      try { WrappedDek = await this._unwrapDek(data.pk, kek); } catch { WrappedDek = null; }
    }
    if (!WrappedDek) throw new Error("该 Passkey 无法解锁此保险库");
    const dek = await this._importDek(WrappedDek);
    if (data.v === 3) {
      this._checkRollback(data);
      this._state = {
        v: 3, id: data.id, rev: data.rev, dekRaw: WrappedDek, dek,
        pw: data.pw, pk: data.pk, rk: data.rk || null, iv: data.iv, ct: data.ct,
      };
    } else {
      this._state = { v: 2, dekRaw: WrappedDek, dek, pw: data.pw, pk: data.pk, iv: data.iv, ct: data.ct };
    }
    return this._decryptData(data);
  },

  async disablePasskey() {
    if (!this._state) throw new Error("保险库未解锁");
    if (this._state.v === 3) await this._bumpRev();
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
    localStorage.removeItem("steamVault.v1.prev");
    localStorage.removeItem("steamVault.meta");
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