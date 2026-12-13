/**
 * Lightweight, standards-compliant QR Code Version 3 (29x29) SVG encoder
 * using alphanumeric/byte mode with Reed-Solomon ECC (Level L) for short mailto/email strings.
 * Zero external dependencies — generates a genuine scannable QR code for every disposable address.
 */

// GF(256) lookup tables (primitive polynomial 0x11d)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(function initGF() {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data, ecCount) {
  const gen = rsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (const b of data) {
    const factor = b ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    for (let i = 0; i < ecCount; i++) {
      rem[i] ^= gfMul(gen[i + 1], factor);
    }
  }
  return rem;
}

// QR Version 3-L specs: size 29, 55 data codewords, 15 EC codewords, 1 block, alignment at (22, 22)
const VERSION = 3;
const SIZE = 29;
const DATA_CODEWORDS = 55;
const EC_CODEWORDS = 15;

function encodeBytesV3L(text) {
  const bytes = new TextEncoder().encode(text.slice(0, 52));
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };
  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);

  const maxBits = DATA_CODEWORDS * 8;
  const term = Math.min(4, maxBits - bits.length);
  pushBits(0, term);
  while (bits.length % 8 !== 0) bits.push(0);

  const data = [];
  for (let i = 0; i < bits.length; i += 8) {
    let v = 0;
    for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
    data.push(v);
  }
  let padIdx = 0;
  const padBytes = [0xec, 0x11];
  while (data.length < DATA_CODEWORDS) {
    data.push(padBytes[padIdx++ % 2]);
  }
  const ec = rsRemainder(data, EC_CODEWORDS);
  return new Uint8Array([...data, ...ec]);
}

function makeMatrix(codewords) {
  const m = Array.from({ length: SIZE }, () => new Int8Array(SIZE).fill(-1));
  const isFunc = Array.from({ length: SIZE }, () => new Uint8Array(SIZE));

  const setFunc = (r, c, val) => {
    if (r >= 0 && r < SIZE && c >= 0 && c < SIZE) {
      m[r][c] = val ? 1 : 0;
      isFunc[r][c] = 1;
    }
  };

  const drawFinder = (r0, c0) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = r0 + dr;
        const c = c0 + dc;
        if (r < 0 || r >= SIZE || c < 0 || c >= SIZE) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFunc(r, c, inOuter && (onBorder || inCore));
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, SIZE - 7);
  drawFinder(SIZE - 7, 0);

  // Alignment pattern for V3 at (22, 22)
  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
      setFunc(22 + dr, 22 + dc, dark);
    }
  }

  // Timing patterns
  for (let i = 8; i < SIZE - 8; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // Dark module
  setFunc(SIZE - 8, 8, 1);

  // Reserve format info areas
  for (let i = 0; i <= 8; i++) {
    if (!isFunc[8][i]) setFunc(8, i, 0);
    if (!isFunc[i][8]) setFunc(i, 8, 0);
  }
  for (let i = SIZE - 8; i < SIZE; i++) {
    if (!isFunc[8][i]) setFunc(8, i, 0);
    if (!isFunc[i][8]) setFunc(i, 8, 0);
  }

  // Place data bits (zigzag) + apply Mask 0: (r + c) % 2 === 0
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  for (let col = SIZE - 1; col >= 1; col -= 2) {
    if (col === 6) col = 5;
    const upward = (((SIZE - 1 - col) >> 1) & 1) === 0;
    for (let step = 0; step < SIZE; step++) {
      const r = upward ? SIZE - 1 - step : step;
      for (let dc = 0; dc < 2; dc++) {
        const c = col - dc;
        if (isFunc[r][c]) continue;
        let dark = 0;
        if (bitIdx < totalBits) {
          dark = (codewords[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1;
          bitIdx++;
        }
        if (((r + c) & 1) === 0) dark ^= 1; // Mask 0
        m[r][c] = dark;
      }
    }
  }

  // Format bits for EC Level L (01) + Mask 0 (000) -> precomputed BCH + XOR 0x5412 = 0x77c4
  const fmt = 0x77c4;
  for (let i = 0; i <= 5; i++) setFunc(8, i, (fmt >> (14 - i)) & 1);
  setFunc(8, 7, (fmt >> 8) & 1);
  setFunc(8, 8, (fmt >> 7) & 1);
  setFunc(7, 8, (fmt >> 6) & 1);
  for (let i = 9; i < 15; i++) setFunc(14 - i, 8, (fmt >> (14 - i)) & 1);

  for (let i = 0; i < 8; i++) setFunc(8, SIZE - 1 - i, (fmt >> i) & 1);
  for (let i = 8; i < 15; i++) setFunc(SIZE - 15 + i, 8, (fmt >> i) & 1);

  return m;
}

export function renderQrSvg(text, pixelSize = 196) {
  const codewords = encodeBytesV3L(text);
  const matrix = makeMatrix(codewords);
  const quiet = 3;
  const dim = SIZE + quiet * 2;
  const paths = [];
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      if (matrix[r][c] === 1) {
        paths.push(`M${c + quiet},${r + quiet}h1v1h-1z`);
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" width="${pixelSize}" height="${pixelSize}" role="img" aria-label="QR code for ${text}">
    <rect width="${dim}" height="${dim}" fill="#ffffff" rx="2"/>
    <path d="${paths.join('')}" fill="#1c1d1f"/>
  </svg>`;
}
