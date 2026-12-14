/**
 * Pure JavaScript ISO/IEC 18004 QR Code Generator (Byte Mode, ECC Level M, Versions 1-10)
 * Generates crisp data URLs for UPI payment QR codes without external dependencies.
 */

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);

(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(ecLen) {
  let poly = [1];
  for (let i = 0; i < ecLen; i++) {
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

function rsComputeEc(data, ecLen) {
  const gen = rsGeneratorPoly(ecLen);
  const res = new Array(ecLen).fill(0);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ res[0];
    res.shift();
    res.push(0);
    if (factor !== 0) {
      for (let j = 0; j < ecLen; j++) {
        res[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return res;
}

// Version 1-10 capacities & RS block specs for Error Correction Level M
const VERSION_SPEC_M = {
  1: [16, [[1, 16, 10]]],
  2: [28, [[1, 28, 16]]],
  3: [44, [[1, 44, 26]]],
  4: [64, [[2, 32, 18]]],
  5: [86, [[2, 43, 24]]],
  6: [108, [[4, 27, 16]]],
  7: [124, [[4, 31, 18]]],
  8: [154, [[2, 38, 22], [2, 39, 22]]],
  9: [182, [[3, 36, 22], [2, 37, 22]]],
  10: [216, [[4, 43, 26], [1, 44, 26]]],
};

const ALIGNMENT_POS = {
  1: [],
  2: [6, 18],
  3: [6, 22],
  4: [6, 26],
  5: [6, 30],
  6: [6, 34],
  7: [6, 22, 38],
  8: [6, 24, 42],
  9: [6, 26, 46],
  10: [6, 28, 50],
};

const REMAINDER_BITS = {
  1: 0, 2: 7, 3: 7, 4: 7, 5: 7, 6: 7, 7: 0, 8: 0, 9: 0, 10: 0,
};

// Format info bits for ECC Level M (00) + Mask (0..7), XORed with 0x5412 (MSB = bit 14)
const FORMAT_INFO_M = [
  0x5412, 0x5125, 0x5e7c, 0x5b4b, 0x45f9, 0x40ce, 0x4f97, 0x4aa0,
];

const VERSION_INFO = {
  7: 0x07c94,
  8: 0x085bc,
  9: 0x09a99,
  10: 0x0a4d3,
};

const MASK_FNS = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

function createQrMatrix(text) {
  const bytes = new TextEncoder().encode(text);
  let version = 1;
  while (version <= 10 && VERSION_SPEC_M[version][0] < bytes.length) {
    version++;
  }
  if (version > 10) {
    throw new Error('QR payload exceeds max supported length');
  }

  const [totalDataBytes, blocksSpec] = VERSION_SPEC_M[version];
  const bitBuf = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) {
      bitBuf.push((val >>> i) & 1);
    }
  };

  // Byte mode (0100) + 8-bit character count (versions 1-9) or 16-bit (version 10)
  pushBits(0b0100, 4);
  pushBits(bytes.length, version <= 9 ? 8 : 16);
  for (const b of bytes) pushBits(b, 8);

  const capacityBits = totalDataBytes * 8;
  const termLen = Math.min(4, capacityBits - bitBuf.length);
  pushBits(0, termLen);
  while (bitBuf.length % 8 !== 0) bitBuf.push(0);

  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (bitBuf.length < capacityBits) {
    pushBits(padBytes[padIdx % 2], 8);
    padIdx++;
  }

  const dataCodewords = new Uint8Array(totalDataBytes);
  for (let i = 0; i < totalDataBytes; i++) {
    let val = 0;
    for (let b = 0; b < 8; b++) {
      val = (val << 1) | bitBuf[i * 8 + b];
    }
    dataCodewords[i] = val;
  }

  // Split into RS blocks & compute EC
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (const [count, dataLen, ecLen] of blocksSpec) {
    for (let b = 0; b < count; b++) {
      const slice = Array.from(dataCodewords.slice(offset, offset + dataLen));
      offset += dataLen;
      dataBlocks.push(slice);
      ecBlocks.push(rsComputeEc(slice, ecLen));
    }
  }

  // Interleave data and EC codewords
  const finalBytes = [];
  const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) finalBytes.push(blk[i]);
    }
  }
  const maxEcLen = Math.max(...ecBlocks.map((b) => b.length));
  for (let i = 0; i < maxEcLen; i++) {
    for (const blk of ecBlocks) {
      if (i < blk.length) finalBytes.push(blk[i]);
    }
  }

  const finalBits = [];
  for (const byte of finalBytes) {
    for (let i = 7; i >= 0; i--) finalBits.push((byte >>> i) & 1);
  }
  for (let i = 0; i < REMAINDER_BITS[version]; i++) finalBits.push(0);

  const size = 17 + version * 4;
  const modules = Array.from({ length: size }, () => new Int8Array(size));
  const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

  const setFunc = (r, c, val) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      modules[r][c] = val ? 1 : 0;
      isFunc[r][c] = 1;
    }
  };

  // Finder patterns + 1-module white separator
  const placeFinder = (row, col) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const inOuter = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        const onBorder = r === 0 || r === 6 || c === 0 || c === 6;
        const inInner = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        setFunc(row + r, col + c, inOuter && (onBorder || inInner));
      }
    }
  };
  placeFinder(0, 0);
  placeFinder(0, size - 7);
  placeFinder(size - 7, 0);

  // Alignment patterns
  const alignCoords = ALIGNMENT_POS[version];
  for (const r of alignCoords) {
    for (const c of alignCoords) {
      if ((r <= 8 && c <= 8) || (r <= 8 && c >= size - 9) || (r >= size - 9 && c <= 8)) {
        continue;
      }
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const isDark = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
          setFunc(r + dr, c + dc, isDark);
        }
      }
    }
  }

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // Dark module
  setFunc(size - 8, 8, 1);

  // Reserve format info areas
  for (let i = 0; i <= 8; i++) {
    isFunc[8][i] = 1;
    isFunc[i][8] = 1;
  }
  for (let i = 0; i < 8; i++) {
    isFunc[size - 1 - i][8] = 1;
    isFunc[8][size - 1 - i] = 1;
  }

  // Version info (versions 7+)
  if (version >= 7) {
    const vBits = VERSION_INFO[version];
    for (let i = 0; i < 18; i++) {
      const bit = (vBits >>> i) & 1;
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      setFunc(a, b, bit);
      setFunc(b, a, bit);
    }
  }

  // Place data bits in zigzag
  let bitIdx = 0;
  let dir = -1;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    for (let i = 0; i < size; i++) {
      const row = dir === -1 ? size - 1 - i : i;
      for (let dc = 0; dc < 2; dc++) {
        const c = col - dc;
        if (!isFunc[row][c]) {
          modules[row][c] = bitIdx < finalBits.length ? finalBits[bitIdx++] : 0;
        }
      }
    }
    dir = -dir;
  }

  // Write format info MSB-first (bit 14 at (8,0)/(size-1,8) down to bit 0 at (0,8)/(8,size-1))
  const writeFormat = (grid, maskIdx) => {
    const fmt = FORMAT_INFO_M[maskIdx];
    for (let i = 0; i <= 5; i++) grid[8][i] = (fmt >>> (14 - i)) & 1;
    grid[8][7] = (fmt >>> 8) & 1;
    grid[8][8] = (fmt >>> 7) & 1;
    grid[7][8] = (fmt >>> 6) & 1;
    for (let i = 9; i < 15; i++) grid[14 - i][8] = (fmt >>> (14 - i)) & 1;

    for (let i = 0; i < 7; i++) grid[size - 1 - i][8] = (fmt >>> (14 - i)) & 1;
    for (let i = 7; i < 15; i++) grid[8][size - 15 + i] = (fmt >>> (14 - i)) & 1;
  };

  // Pick optimal mask (lowest penalty)
  let bestGrid = null;
  let bestPenalty = Infinity;

  for (let m = 0; m < 8; m++) {
    const candidate = modules.map((row) => Int8Array.from(row));
    const maskFn = MASK_FNS[m];
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (!isFunc[r][c] && maskFn(r, c)) {
          candidate[r][c] ^= 1;
        }
      }
    }
    writeFormat(candidate, m);
    const penalty = evaluatePenalty(candidate, size);
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestGrid = candidate;
    }
  }

  return bestGrid;
}

function evaluatePenalty(grid, size) {
  let penalty = 0;

  for (let r = 0; r < size; r++) {
    let runColor = grid[r][0];
    let runLen = 1;
    for (let c = 1; c < size; c++) {
      if (grid[r][c] === runColor) {
        runLen++;
        if (runLen === 5) penalty += 3;
        else if (runLen > 5) penalty += 1;
      } else {
        runColor = grid[r][c];
        runLen = 1;
      }
    }
  }

  for (let c = 0; c < size; c++) {
    let runColor = grid[0][c];
    let runLen = 1;
    for (let r = 1; r < size; r++) {
      if (grid[r][c] === runColor) {
        runLen++;
        if (runLen === 5) penalty += 3;
        else if (runLen > 5) penalty += 1;
      } else {
        runColor = grid[r][c];
        runLen = 1;
      }
    }
  }

  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = grid[r][c];
      if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) {
        penalty += 3;
      }
    }
  }

  return penalty;
}

/**
 * Builds a standard NPCI UPI deep-link URI.
 */
export function buildUpiUri({ upiId, payeeName, amount, note }) {
  const cleanUpiId = String(upiId || '').trim();
  const cleanName = String(payeeName || 'Store').trim();
  const params = new URLSearchParams();
  params.set('pa', cleanUpiId);
  params.set('pn', cleanName);
  const numericAmount = Number(amount);
  if (Number.isFinite(numericAmount) && numericAmount > 0) {
    params.set('am', numericAmount.toFixed(2));
  }
  params.set('cu', 'INR');
  if (note && String(note).trim()) {
    params.set('tn', String(note).trim());
  }
  return `upi://pay?${params.toString().replace(/\+/g, '%20')}`;
}

/**
 * Renders a QR code matrix to a high-DPI PNG data URL with a 4-module quiet zone.
 */
export function generateQrDataUrl(text, pixelSize = 270) {
  if (!text) return '';
  const matrix = createQrMatrix(text);
  const quietZone = 4;
  const totalModules = matrix.length + quietZone * 2;
  const scale = Math.max(6, Math.ceil(pixelSize / totalModules));
  const canvasSize = totalModules * scale;

  const canvas = document.createElement('canvas');
  canvas.width = canvasSize;
  canvas.height = canvasSize;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvasSize, canvasSize);

  ctx.fillStyle = '#000000';
  for (let r = 0; r < matrix.length; r++) {
    for (let c = 0; c < matrix.length; c++) {
      if (matrix[r][c]) {
        ctx.fillRect((c + quietZone) * scale, (r + quietZone) * scale, scale, scale);
      }
    }
  }

  return canvas.toDataURL('image/png');
}