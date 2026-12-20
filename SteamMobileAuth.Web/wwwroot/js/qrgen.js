// Minimal QR Code encoder (byte mode, ECC level M, versions 1-6) used to display recovery keys.
// No external dependencies; renders an inline SVG.
window.steamQrGen = (function () {
  // ECC level M block structure: [count, dataCodewordsPerBlock, ecCodewordsPerBlock]
  const SPEC = {
    1: { data: 16, blocks: [[1, 16, 10]] },
    2: { data: 28, blocks: [[1, 28, 16]] },
    3: { data: 44, blocks: [[1, 44, 26]] },
    4: { data: 64, blocks: [[2, 32, 18]] },
    5: { data: 86, blocks: [[2, 43, 24]] },
    6: { data: 108, blocks: [[4, 27, 16]] },
  };
  const MAX_VERSION = 6;

  const EXP = new Uint8Array(512);
  const LOG = new Uint8Array(256);
  (function () {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      EXP[i] = x;
      LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
  })();

  function gmul(a, b) {
    return a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]];
  }

  function rsGenerator(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i++) {
      const next = new Array(poly.length + 1).fill(0);
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gmul(poly[j], EXP[i]);
      }
      poly = next;
    }
    return poly;
  }

  function rsRemainder(data, degree) {
    const gen = rsGenerator(degree);
    const rem = new Array(degree).fill(0);
    for (let k = 0; k < data.length; k++) {
      const factor = data[k] ^ rem[0];
      rem.shift();
      rem.push(0);
      for (let i = 0; i < degree; i++) rem[i] ^= gmul(gen[i + 1], factor);
    }
    return rem;
  }

  function pickVersion(byteLen) {
    for (let v = 1; v <= MAX_VERSION; v++) {
      // 4-bit mode + 8-bit length + payload + up to 4-bit terminator <= capacity
      if (4 + 8 + byteLen * 8 <= SPEC[v].data * 8) return v;
    }
    throw new Error("QR data too long");
  }

  function encodeDataCodewords(bytes, version) {
    const capBits = SPEC[version].data * 8;
    const bits = [];
    const push = (val, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
    };
    push(4, 4);
    push(bytes.length, 8);
    for (let i = 0; i < bytes.length; i++) push(bytes[i], 8);
    for (let i = 0; i < 4 && bits.length < capBits; i++) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);
    const out = [];
    for (let i = 0; i < bits.length; i += 8) {
      let v = 0;
      for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
      out.push(v);
    }
    const pads = [0xec, 0x11];
    for (let i = 0; out.length < SPEC[version].data; i++) out.push(pads[i % 2]);
    return out;
  }

  function buildCodewords(bytes) {
    const version = pickVersion(bytes.length);
    const data = encodeDataCodewords(bytes, version);
    const dataBlocks = [];
    const ecBlocks = [];
    let off = 0;
    for (const [count, dLen, ecLen] of SPEC[version].blocks) {
      for (let i = 0; i < count; i++) {
        const block = data.slice(off, off + dLen);
        off += dLen;
        dataBlocks.push(block);
        ecBlocks.push(rsRemainder(block, ecLen));
      }
    }
    const out = [];
    const maxD = Math.max(...dataBlocks.map((b) => b.length));
    for (let i = 0; i < maxD; i++)
      for (const b of dataBlocks) if (i < b.length) out.push(b[i]);
    const maxE = Math.max(...ecBlocks.map((b) => b.length));
    for (let i = 0; i < maxE; i++)
      for (const b of ecBlocks) if (i < b.length) out.push(b[i]);
    return { version, codewords: out };
  }

  function maskBit(mask, y, x) {
    switch (mask) {
      case 0: return (y + x) % 2 === 0;
      case 1: return y % 2 === 0;
      case 2: return x % 3 === 0;
      case 3: return (y + x) % 3 === 0;
      case 4: return (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0;
      case 5: return ((y * x) % 2) + ((y * x) % 3) === 0;
      case 6: return (((y * x) % 2) + ((y * x) % 3)) % 2 === 0;
      case 7: return (((y + x) % 2) + ((y * x) % 3)) % 2 === 0;
      default: return false;
    }
  }

  function drawFormatBits(modules, size, mask) {
    let data = mask; // ECC level M has format bits 00
    let rem = data;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const bits = ((data << 10) | rem) ^ 0x5412;
    const set = (x, y, bit) => { modules[y][x] = bit; };
    for (let i = 0; i <= 5; i++) set(8, i, (bits >> i) & 1);
    set(8, 7, (bits >> 6) & 1);
    set(8, 8, (bits >> 7) & 1);
    set(7, 8, (bits >> 8) & 1);
    for (let i = 9; i < 15; i++) set(14 - i, 8, (bits >> i) & 1);
    for (let i = 0; i <= 7; i++) set(size - 1 - i, 8, (bits >> i) & 1);
    for (let i = 8; i < 15; i++) set(8, size - 15 + i, (bits >> i) & 1);
    set(8, size - 8, 1); // dark module
  }

  function buildMatrix(version, codewords, mask) {
    const size = 17 + 4 * version;
    const modules = Array.from({ length: size }, () => new Uint8Array(size));
    const isFunc = Array.from({ length: size }, () => new Uint8Array(size));
    const setFunc = (x, y, dark) => {
      if (x < 0 || y < 0 || x >= size || y >= size) return;
      modules[y][x] = dark ? 1 : 0;
      isFunc[y][x] = 1;
    };

    // Timing patterns (overwritten by finders where they overlap).
    for (let i = 0; i < size; i++) {
      setFunc(6, i, i % 2 === 0);
      setFunc(i, 6, i % 2 === 0);
    }
    // Finder patterns + separators.
    const drawFinder = (cx, cy) => {
      for (let dy = -4; dy <= 4; dy++) {
        for (let dx = -4; dx <= 4; dx++) {
          const d = Math.max(Math.abs(dx), Math.abs(dy));
          setFunc(cx + dx, cy + dy, d !== 2 && d !== 4);
        }
      }
    };
    drawFinder(3, 3);
    drawFinder(size - 4, 3);
    drawFinder(3, size - 4);

    // Alignment pattern (versions 2-6 only have one at bottom-right).
    if (version >= 2) {
      const c = size - 7;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const d = Math.max(Math.abs(dx), Math.abs(dy));
          setFunc(c + dx, c + dy, d !== 1);
        }
      }
    }

    // Reserve format information areas (values written after masking).
    for (let i = 0; i <= 8; i++) {
      if (i !== 6) {
        setFunc(8, i, false);
        setFunc(i, 8, false);
      }
    }
    for (let i = 0; i <= 7; i++) setFunc(size - 1 - i, 8, false);
    for (let i = 0; i <= 6; i++) setFunc(8, size - 1 - i, false);

    // Place data bits in the zigzag pattern.
    let bitIndex = 0;
    const totalBits = codewords.length * 8;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < size; vert++) {
        for (let j = 0; j < 2; j++) {
          const x = right - j;
          const upward = ((right + 1) & 2) === 0;
          const y = upward ? size - 1 - vert : vert;
          if (!isFunc[y][x]) {
            let bit = 0;
            if (bitIndex < totalBits) {
              bit = (codewords[bitIndex >> 3] >> (7 - (bitIndex & 7))) & 1;
              bitIndex++;
            }
            modules[y][x] = bit ^ (maskBit(mask, y, x) ? 1 : 0);
          }
        }
      }
    }
    drawFormatBits(modules, size, mask);
    return modules;
  }

  function penalty(modules) {
    const size = modules.length;
    let score = 0;
    const run = (get) => {
      for (let a = 0; a < size; a++) {
        let last = -1;
        let len = 0;
        for (let b = 0; b < size; b++) {
          const v = get(a, b);
          if (v === last) {
            len++;
            if (len === 5) score += 3;
            else if (len > 5) score += 1;
          } else {
            last = v;
            len = 1;
          }
        }
      }
    };
    run((a, b) => modules[a][b]);
    run((a, b) => modules[b][a]);
    for (let y = 0; y + 1 < size; y++) {
      for (let x = 0; x + 1 < size; x++) {
        const v = modules[y][x];
        if (v === modules[y][x + 1] && v === modules[y + 1][x] && v === modules[y + 1][x + 1]) score += 3;
      }
    }
    const p1 = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
    const p2 = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
    const checkLine = (get) => {
      for (let a = 0; a < size; a++) {
        for (let b = 0; b + 11 <= size; b++) {
          let m1 = true;
          let m2 = true;
          for (let k = 0; k < 11; k++) {
            const v = get(a, b + k);
            if (v !== p1[k]) m1 = false;
            if (v !== p2[k]) m2 = false;
          }
          if (m1) score += 40;
          if (m2) score += 40;
        }
      }
    };
    checkLine((a, b) => modules[a][b]);
    checkLine((a, b) => modules[b][a]);
    let dark = 0;
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) dark += modules[y][x];
    const total = size * size;
    const k = Math.floor(Math.abs(dark * 20 - total * 10) / total);
    score += k * 10;
    return score;
  }

  function encode(text) {
    const bytes = Array.from(new TextEncoder().encode(text));
    const { version, codewords } = buildCodewords(bytes);
    let best = null;
    let bestScore = Infinity;
    for (let mask = 0; mask < 8; mask++) {
      const m = buildMatrix(version, codewords, mask);
      const s = penalty(m);
      if (s < bestScore) {
        bestScore = s;
        best = m;
      }
    }
    return best;
  }

  function toSvg(modules, border) {
    const size = modules.length;
    const b = border == null ? 4 : border;
    const dim = size + b * 2;
    let path = "";
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (modules[y][x]) path += `M${x + b},${y + b}h1v1h-1z`;
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" shape-rendering="crispEdges" role="img" aria-label="QR code">` +
      `<rect width="${dim}" height="${dim}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`;
  }

  return {
    matrix(text) { return encode(text); },
    svg(text) { return toSvg(encode(text), 4); },
    render(element, text) {
      if (!element) return false;
      element.innerHTML = toSvg(encode(text), 4);
      return true;
    },
  };
})();