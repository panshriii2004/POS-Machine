import React, { useState, useRef, useEffect } from 'react';
import Barcode from 'react-barcode';
import { useReactToPrint } from 'react-to-print';
import * as XLSX from 'xlsx';
import Tesseract from 'tesseract.js';
import { Html5QrcodeScanner } from 'html5-qrcode';

const CATEGORIES = ['Saree', 'Jeans', 'T-Shirt', 'Shirt', 'Kurta', 'Trouser', 'Other'];

const NAME_HEADER_KEYWORDS = [
  'product name', 'item name', 'particulars', 'item description', 'description',
  'article', 'design', 'material', 'product', 'item', 'name', 'title'
];
const NAME_EXCLUDE_KEYWORDS = ['code', 'id', 'no', 'sno', 's.no', 'sr', 'hsn', 'sku', 'category', 'type'];
const QTY_HEADER_KEYWORDS = [
  'quantity', 'qty', 'stock', 'pcs', 'pieces', 'nos', 'units', 'count', 'closing', 'avail'
];
const PURCHASE_HEADER_KEYWORDS = [
  'purchase price', 'purchase rate', 'cost price', 'buying price', 'purchase',
  'cp', 'cost', 'basic rate', 'net rate', 'unit rate', 'rate', 'price', 'amount'
];
const SALE_HEADER_KEYWORDS = [
  'sale price', 'selling price', 'retail price', 'sp', 'sale rate', 'sale'
];
const MRP_HEADER_KEYWORDS = ['mrp', 'max retail'];
const CATEGORY_HEADER_KEYWORDS = ['category', 'type', 'group', 'dept'];
const BARCODE_HEADER_KEYWORDS = ['barcode', 'ean', 'upc', 'sku', 'item code', 'product code'];

const FOOTER_STOP_REGEX = /^(add\s*:|less\s*:|sub\s*total|grand\s*total|total\b|net\s*amount|bill\s*amount|taxable\s*amt|tax\s*rate|bank\s*details|remarks\b|rupees\s+|amount\s+in\s+words|terms\s*&?\s*conditions|e\.?\s*&?\s*o\.?\s*e|receiver'?s?\s+sign|authorized\s+sign|authorised\s+sign|for\s+)/i;

const METADATA_NOISE_REGEX = /(sub\s*total|grand\s*total|\btotal\b|net\s*amount|bill\s*amount|\bremarks\b|\brupees\b|\btax\b|cgst|sgst|igst|\bgst\b|gstin|\buin\b|\bpan\b|\bcin\b|freight|forwarding|rounded\s*off|\bdiscount\b|round\s*off|balance|payable|invoice|bill\s*no|inv\s*no|inv\s*date|invdate|\bdated?\b|\btel\b|\bmob\b|phone|mobile|address|place\s*of\s*supply|reverse\s*charge|gr\/?rr|transport|vehicle\s*no|\bstation\b|party\s*details|description\s*of\s*goods|hsn\/?sac|thank\s*you|terms|debit\s*memo|credit\s*note|bill\s*of\s*supply|tax\s*invoice|cash\s*memo|estimate|challan|\boriginal\b|\bduplicate\b|^to\b|chitranjan\s*cloth)/i;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const unavailableVisionModels = new Set();
const rateLimitedVisionModels = new Map();

const VISION_CANDIDATE_MODELS = [
  'gemini-3.8-flash',
  'gemini-3-flash-preview',
  'gemini-2.5-flash-lite',
];

const getActiveVisionModels = () => {
  const now = Date.now();
  return VISION_CANDIDATE_MODELS.filter((model) => {
    if (unavailableVisionModels.has(model)) return false;
    const cooldownUntil = rateLimitedVisionModels.get(model) || 0;
    return now >= cooldownUntil;
  });
};

const parseNumericCell = (val) => {
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  if (val === null || val === undefined) return 0;
  const cleaned = String(val)
    .replace(/,/g, '')
    .replace(/₹|rs\.?|inr/gi, '')
    .replace(/\/?\s*\b(pc|pcs|pieces|nos|units|mtr|meter|kg|gm|set|pair)s?\.?\b/gi, '')
    .trim();
  const match = cleaned.match(/-?\d+(\.\d+)?/);
  return match ? parseFloat(match[0]) : 0;
};

const inferCategoryFromName = (rawName) => {
  const lower = String(rawName || '').toLowerCase();
  if (/\bsaree\b|\bsari\b/.test(lower)) return 'Saree';
  if (/\bjeans\b|\bdenim\b/.test(lower)) return 'Jeans';
  if (/\bt[\s-]?shirt\b|\btee\b/.test(lower)) return 'T-Shirt';
  if (/\bshirt\b/.test(lower)) return 'Shirt';
  if (/\bkurta\b|\bkurti\b/.test(lower)) return 'Kurta';
  if (/\btrouser\b|\bpant\b|\bpants\b|\bchinos\b/.test(lower)) return 'Trouser';
  return 'Other';
};

const matchCategory = (rawCat, fallbackName = '') => {
  if (!rawCat) return inferCategoryFromName(fallbackName);
  const normalized = String(rawCat).trim().toLowerCase();
  const found = CATEGORIES.find((c) => c.toLowerCase() === normalized);
  return found || inferCategoryFromName(fallbackName);
};

const generateUniqueBarcode = (usedSet, seedOffset = 0) => {
  let code = '';
  let attempts = 0;
  do {
    const rand = Math.floor(1000000000 + Math.random() * 9000000000);
    code = String(((rand + seedOffset + attempts) % 9000000000) + 1000000000);
    attempts += 1;
  } while (usedSet.has(code) && attempts < 50);
  usedSet.add(code);
  return code;
};

const findColumnIndex = (headers, includeList, excludeList = []) => {
  const lowerHeaders = headers.map((h) => String(h || '').toLowerCase().trim());

  for (const kw of includeList) {
    const exactIdx = lowerHeaders.findIndex(
      (h) => h === kw && !excludeList.some((ex) => h.includes(ex))
    );
    if (exactIdx !== -1) return exactIdx;
  }

  for (const kw of includeList) {
    const partialIdx = lowerHeaders.findIndex(
      (h) => h.includes(kw) && !excludeList.some((ex) => h.includes(ex))
    );
    if (partialIdx !== -1) return partialIdx;
  }

  return -1;
};

const parseExcelRowsToItems = (rows2D, existingProducts = []) => {
  const usedBarcodes = new Set(
    existingProducts.map((p) => String(p.barcode || '').trim()).filter(Boolean)
  );

  const nonEmptyRows = rows2D
    .map((r) => (Array.isArray(r) ? r.map((cell) => (cell === null || cell === undefined ? '' : cell)) : []))
    .filter((r) => r.some((cell) => String(cell).trim() !== ''));

  if (nonEmptyRows.length === 0) return [];

  let headerRowIdx = -1;
  let bestScore = 0;

  nonEmptyRows.slice(0, 15).forEach((row, idx) => {
    const cells = row.map((c) => String(c || '').toLowerCase().trim());
    let score = 0;
    if (cells.some((c) => NAME_HEADER_KEYWORDS.some((kw) => c.includes(kw)))) score += 2;
    if (cells.some((c) => QTY_HEADER_KEYWORDS.some((kw) => c.includes(kw)))) score += 2;
    if (cells.some((c) => PURCHASE_HEADER_KEYWORDS.some((kw) => c.includes(kw)))) score += 1;

    if (score > bestScore && score >= 2) {
      bestScore = score;
      headerRowIdx = idx;
    }
  });

  const extracted = [];

  if (headerRowIdx !== -1) {
    const headers = nonEmptyRows[headerRowIdx];
    const nameCol = findColumnIndex(headers, NAME_HEADER_KEYWORDS, NAME_EXCLUDE_KEYWORDS);
    const qtyCol = findColumnIndex(headers, QTY_HEADER_KEYWORDS, ['amount', 'total', 'value']);
    const purchaseCol = findColumnIndex(headers, PURCHASE_HEADER_KEYWORDS, ['sale', 'selling', 'retail', 'mrp']);
    let saleCol = findColumnIndex(headers, SALE_HEADER_KEYWORDS, ['purchase', 'cost']);
    if (saleCol === purchaseCol) saleCol = -1;
    const mrpCol = findColumnIndex(headers, MRP_HEADER_KEYWORDS);
    const categoryCol = findColumnIndex(headers, CATEGORY_HEADER_KEYWORDS);
    const barcodeCol = findColumnIndex(headers, BARCODE_HEADER_KEYWORDS);

    for (let i = headerRowIdx + 1; i < nonEmptyRows.length; i++) {
      const row = nonEmptyRows[i];
      const rawName = nameCol !== -1 ? String(row[nameCol] || '').trim() : '';
      if (!rawName || METADATA_NOISE_REGEX.test(rawName)) continue;
      if (/^\d+(\.\d+)?$/.test(rawName)) continue;

      const qtyVal = qtyCol !== -1 ? Math.max(0, Math.round(parseNumericCell(row[qtyCol]))) : 0;
      const purchaseVal = purchaseCol !== -1 ? Math.max(0, parseNumericCell(row[purchaseCol])) : 0;
      const saleVal = saleCol !== -1 ? Math.max(0, parseNumericCell(row[saleCol])) : 0;
      const mrpVal = mrpCol !== -1 ? Math.max(0, parseNumericCell(row[mrpCol])) : 0;

      let barcodeVal = barcodeCol !== -1 ? String(row[barcodeCol] || '').trim() : '';
      if (!barcodeVal || usedBarcodes.has(barcodeVal)) {
        barcodeVal = generateUniqueBarcode(usedBarcodes, i);
      } else {
        usedBarcodes.add(barcodeVal);
      }

      extracted.push({
        tempId: `${Date.now()}_${i}`,
        name: rawName,
        category: categoryCol !== -1 ? matchCategory(row[categoryCol], rawName) : inferCategoryFromName(rawName),
        stock: qtyVal,
        purchasePrice: purchaseVal,
        price: saleVal,
        mrp: mrpVal,
        barcode: barcodeVal,
      });
    }
  } else {
    nonEmptyRows.forEach((row, i) => {
      const textCells = [];
      const numCells = [];

      row.forEach((cell, colIdx) => {
        const str = String(cell || '').trim();
        if (!str) return;
        if (colIdx === 0 && /^\d{1,3}\.?$/.test(str)) return;
        const num = parseNumericCell(str);
        const hasLetters = /[a-zA-Z\u0900-\u097F]/.test(str);
        const isUnitNumber = /^\d+(\.\d+)?\s*\/?\s*(pc|pcs|pieces|nos|units|mtr|kg|gm|set|pair)s?\.?$/i.test(str);

        if (!hasLetters || isUnitNumber) {
          numCells.push(num);
        } else {
          textCells.push(str);
        }
      });

      const rawName = textCells[0] || '';
      if (!rawName || METADATA_NOISE_REGEX.test(rawName)) return;

      let qtyVal = 0;
      let purchaseVal = 0;

      if (numCells.length === 1) {
        qtyVal = Math.max(0, Math.round(numCells[0]));
      } else if (numCells.length >= 2) {
        qtyVal = Math.max(0, Math.round(numCells[0]));
        purchaseVal = Math.max(0, numCells[1]);
      }

      extracted.push({
        tempId: `${Date.now()}_${i}`,
        name: rawName,
        category: inferCategoryFromName(rawName),
        stock: qtyVal,
        purchasePrice: purchaseVal,
        price: 0,
        mrp: 0,
        barcode: generateUniqueBarcode(usedBarcodes, i),
      });
    });
  }

  return extracted;
};

// --- IMAGE TO EXCEL CONVERSION HELPERS ---

const getExcelColumnLetter = (colIndex) => {
  let label = '';
  let n = colIndex;
  while (n >= 0) {
    label = String.fromCharCode((n % 26) + 65) + label;
    n = Math.floor(n / 26) - 1;
  }
  return label;
};

const preprocessReceiptCanvas = (file) =>
  new Promise((resolve) => {
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);

    img.onload = () => {
      try {
        if (!img.width || !img.height || img.width < 40 || img.height < 40) {
          URL.revokeObjectURL(objectUrl);
          resolve(null);
          return;
        }

        const probeMax = 600;
        const probeScale = Math.min(1, probeMax / Math.max(img.width, img.height));
        const probeW = Math.max(1, Math.round(img.width * probeScale));
        const probeH = Math.max(1, Math.round(img.height * probeScale));

        const probeCanvas = document.createElement('canvas');
        probeCanvas.width = probeW;
        probeCanvas.height = probeH;
        const probeCtx = probeCanvas.getContext('2d');
        probeCtx.drawImage(img, 0, 0, probeW, probeH);
        const probeData = probeCtx.getImageData(0, 0, probeW, probeH).data;

        let minX = probeW;
        let minY = probeH;
        let maxX = 0;
        let maxY = 0;
        let brightPixels = 0;

        for (let y = 0; y < probeH; y++) {
          for (let x = 0; x < probeW; x++) {
            const idx = (y * probeW + x) * 4;
            const lum = 0.299 * probeData[idx] + 0.587 * probeData[idx + 1] + 0.114 * probeData[idx + 2];
            if (lum > 155) {
              brightPixels++;
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
        }

        let cropX = 0;
        let cropY = 0;
        let cropW = img.width;
        let cropH = img.height;

        const brightRatio = brightPixels / (probeW * probeH);
        if (brightRatio > 0.18 && brightRatio < 0.92 && maxX > minX + 60 && maxY > minY + 60) {
          const pad = 12;
          cropX = Math.max(0, Math.floor((minX - pad) / probeScale));
          cropY = Math.max(0, Math.floor((minY - pad) / probeScale));
          cropW = Math.min(img.width - cropX, Math.ceil((maxX - minX + pad * 2) / probeScale));
          cropH = Math.min(img.height - cropY, Math.ceil((maxY - minY + pad * 2) / probeScale));
        }

        if (cropW < 100 || cropH < 100) {
          cropX = 0;
          cropY = 0;
          cropW = img.width;
          cropH = img.height;
        }

        const maxDim = Math.max(cropW, cropH);
        let scale = 1;
        if (maxDim > 1800) {
          scale = 1800 / maxDim;
        } else if (maxDim < 1100) {
          scale = Math.min(2.2, 1500 / Math.max(1, maxDim));
        }

        const canvas = document.createElement('canvas');
        canvas.width = Math.max(600, Math.round(cropW * scale));
        canvas.height = Math.max(400, Math.round(cropH * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          URL.revokeObjectURL(objectUrl);
          resolve(null);
          return;
        }

        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, cropX, cropY, cropW, cropH, 0, 0, canvas.width, canvas.height);

        const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const data = imageData.data;
        const contrast = 1.25;
        const intercept = 128 * (1 - contrast);

        for (let i = 0; i < data.length; i += 4) {
          const gray = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
          const adjusted = Math.min(255, Math.max(0, gray * contrast + intercept));
          data[i] = adjusted;
          data[i + 1] = adjusted;
          data[i + 2] = adjusted;
        }

        ctx.putImageData(imageData, 0, 0);
        URL.revokeObjectURL(objectUrl);
        resolve(canvas);
      } catch (err) {
        URL.revokeObjectURL(objectUrl);
        resolve(null);
      }
    };

    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(null);
    };

    img.src = objectUrl;
  });

const normalizeHeaderToken = (txt) =>
  String(txt || '')
    .replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, '')
    .replace(/\./g, '')
    .toLowerCase();

const groupWordsIntoRows = (words) => {
  const validWords = (words || [])
    .filter((w) => w && String(w.text || '').trim() !== '' && w.bbox)
    .map((w) => ({
      text: String(w.text).trim(),
      norm: normalizeHeaderToken(w.text),
      x0: w.bbox.x0,
      x1: w.bbox.x1,
      xMid: (w.bbox.x0 + w.bbox.x1) / 2,
      yMid: (w.bbox.y0 + w.bbox.y1) / 2,
      height: Math.max(8, w.bbox.y1 - w.bbox.y0),
    }))
    .sort((a, b) => a.yMid - b.yMid);

  const rowBuckets = [];
  validWords.forEach((word) => {
    const tolerance = Math.max(14, word.height * 0.75);
    const bucket = rowBuckets.find((b) => Math.abs(b.yAvg - word.yMid) <= tolerance);
    if (bucket) {
      bucket.words.push(word);
      bucket.yAvg =
        bucket.words.reduce((sum, item) => sum + item.yMid, 0) / bucket.words.length;
    } else {
      rowBuckets.push({ yAvg: word.yMid, words: [word] });
    }
  });

  return rowBuckets
    .sort((a, b) => a.yAvg - b.yAvg)
    .map((b) => ({
      yAvg: b.yAvg,
      words: b.words.sort((a, b) => a.x0 - b.x0),
      text: b.words
        .sort((a, b) => a.x0 - b.x0)
        .map((w) => w.text)
        .join(' '),
    }));
};

const cleanCellProductName = (raw) => {
  let cleaned = String(raw || '')
    .replace(/[|¦_]+/g, ' ')
    .replace(/^\d{1,3}\s*[.):\-]\s+/, '')
    .replace(/^\d{1,3}\s+(?=[a-zA-Z\u0900-\u097F]{2,})/, '')
    .replace(/\/?\s*\b(pc|pcs|pieces|nos|units|mtr|meter|kg|gm|set|pair)s?\.?\b/gi, ' ')
    .replace(/[^a-zA-Z0-9\u0900-\u097F\s&/()-]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-–—:./]+|[\s\-–—:./]+$/g, '')
    .trim();

  const parts = cleaned.split(/\s+/);
  if (parts.length >= 3) {
    const last = parts[parts.length - 1];
    if (/^[a-zA-Z]{1,2}$/.test(last) && !/^(xl|xs|sm|md|lg|pc|no)$/i.test(last)) {
      parts.pop();
      cleaned = parts.join(' ');
    }
  }
  return cleaned;
};

const isValidTableProductName = (name, storeName = '') => {
  const clean = String(name || '').trim();
  if (clean.length < 3) return false;
  if (METADATA_NOISE_REGEX.test(clean)) return false;

  if (storeName) {
    const storePrefix = String(storeName).trim().toLowerCase().slice(0, 12);
    if (storePrefix.length >= 5 && clean.toLowerCase().includes(storePrefix)) {
      return false;
    }
  }

  const realWords = clean.match(/[a-zA-Z\u0900-\u097F]{3,}/g) || [];
  if (realWords.length === 0) return false;

  const tokens = clean.split(/\s+/);
  const tinyTokens = tokens.filter((t) => t.length <= 2);
  if (tokens.length >= 2 && tinyTokens.length / tokens.length > 0.5) return false;

  return true;
};

const scoreTableHeaderRow = (row) => {
  const norms = row.words.map((w) => w.norm).filter(Boolean);
  let score = 0;
  if (norms.some((t) => /^(partic|descrip|goods|product|item|items|name)/.test(t))) score += 3;
  if (norms.some((t) => /^(qty|oty|quant|pcs|nos)$/.test(t))) score += 3;
  if (norms.some((t) => /^(rate|price|cost)$/.test(t))) score += 2;
  if (norms.some((t) => /^(amount|amt|total)$/.test(t))) score += 2;
  if (norms.some((t) => /^(hsn|sac|hsnsac)/.test(t))) score += 2;
  if (norms.some((t) => /^(sr|sn|sno|sl)$/.test(t))) score += 1;
  return score;
};

const resolveNumbersToQtyAndPrice = (nums, explicitQty = null) => {
  let cleanNums = nums.filter((n) => !(Number.isInteger(n) && n >= 1000 && n <= 99999999 && n % 10 !== 0));
  if (cleanNums.length === 0) cleanNums = [...nums];

  if (cleanNums.length >= 3) {
    for (let qIdx = 0; qIdx < cleanNums.length - 2; qIdx++) {
      const qCand = cleanNums[qIdx];
      if (!Number.isInteger(qCand) || qCand <= 0 || qCand >= 10000) continue;
      for (let rIdx = qIdx + 1; rIdx < cleanNums.length - 1; rIdx++) {
        const rCand = cleanNums[rIdx];
        const aCand = cleanNums[cleanNums.length - 1];
        if (rCand > 0 && aCand > 0 && Math.abs(qCand * rCand - aCand) <= Math.max(2, aCand * 0.03)) {
          return { qty: qCand, purchasePrice: rCand, amount: aCand };
        }
      }
    }
  }

  let qty = explicitQty !== null ? explicitQty : 0;
  let purchasePrice = 0;
  let amount = 0;

  if (explicitQty !== null) {
    qty = explicitQty;
    if (cleanNums.length >= 2) {
      const totalCand = cleanNums[cleanNums.length - 1];
      const rateCand = cleanNums[cleanNums.length - 2];
      amount = totalCand;
      if (qty > 0 && Math.abs(qty * rateCand - totalCand) <= Math.max(2, totalCand * 0.03)) {
        purchasePrice = rateCand;
      } else if (qty > 0 && totalCand > rateCand * 2 && Math.abs(Math.round(totalCand / qty) - totalCand / qty) < 0.05) {
        purchasePrice = Math.round((totalCand / qty) * 100) / 100;
      } else {
        purchasePrice = rateCand;
      }
    } else if (cleanNums.length === 1) {
      purchasePrice = cleanNums[0];
      amount = qty * purchasePrice;
    }
    return { qty, purchasePrice, amount };
  }

  if (cleanNums.length >= 3) {
    const totalCand = cleanNums[cleanNums.length - 1];
    const rateCand = cleanNums[cleanNums.length - 2];
    const qtyCand = cleanNums[cleanNums.length - 3];
    amount = totalCand;

    if (Number.isInteger(qtyCand) && qtyCand > 0 && qtyCand < 10000) {
      qty = qtyCand;
      if (Math.abs(qty * rateCand - totalCand) <= Math.max(2, totalCand * 0.03)) {
        purchasePrice = rateCand;
      } else if (totalCand > 0 && Math.abs(Math.round(totalCand / qty) - totalCand / qty) < 0.05) {
        purchasePrice = Math.round((totalCand / qty) * 100) / 100;
      } else {
        purchasePrice = rateCand;
      }
    } else {
      qty = Math.max(0, Math.round(cleanNums[0]));
      purchasePrice = Math.max(0, cleanNums[1]);
    }
  } else if (cleanNums.length === 2) {
    const first = cleanNums[0];
    const second = cleanNums[1];
    qty = Math.max(0, Math.round(first));
    if (qty > 1 && second >= qty * 10 && Math.abs(Math.round(second / qty) - second / qty) < 0.01) {
      purchasePrice = Math.round((second / qty) * 100) / 100;
      amount = second;
    } else {
      purchasePrice = Math.max(0, second);
      amount = qty * purchasePrice;
    }
  } else if (cleanNums.length === 1) {
    qty = Math.max(0, Math.round(cleanNums[0]));
  }

  return { qty, purchasePrice, amount };
};

const buildExcelRowsFromOcrData = (ocrData, storeName = '') => {
  const words = Array.isArray(ocrData?.words) ? ocrData.words : [];
  const rows = groupWordsIntoRows(words);

  let headerRowIdx = -1;
  let bestScore = 0;
  rows.forEach((row, idx) => {
    const score = scoreTableHeaderRow(row);
    if (score > bestScore && score >= 4) {
      bestScore = score;
      headerRowIdx = idx;
    }
  });

  const excelRows = [['Product Name', 'Quantity', 'Purchase Price', 'Sale Price', 'MRP', 'Amount']];

  if (headerRowIdx !== -1) {
    let headerWords = [...rows[headerRowIdx].words];
    let dataStartIdx = headerRowIdx + 1;
    if (
      rows[headerRowIdx + 1] &&
      Math.abs(rows[headerRowIdx + 1].yAvg - rows[headerRowIdx].yAvg) <= 28 &&
      scoreTableHeaderRow(rows[headerRowIdx + 1]) >= 2
    ) {
      headerWords = [...headerWords, ...rows[headerRowIdx + 1].words].sort((a, b) => a.x0 - b.x0);
      dataStartIdx = headerRowIdx + 2;
    }

    const findHeaderWord = (regex) => headerWords.find((w) => regex.test(w.norm));
    const srWord = findHeaderWord(/^(sr|sn|sno|sl)$/);
    const nameWord = findHeaderWord(/^(partic|descrip|goods|product|item|items|name)/);
    const hsnWord = findHeaderWord(/^(hsn|sac|hsnsac)/);
    const qtyWord = findHeaderWord(/^(qty|oty|quant|pcs|nos)$/);
    const unitWord = findHeaderWord(/^(unit|units|uom)$/);
    const rateWord = findHeaderWord(/^(rate|price|cost)$/);
    const discWord = findHeaderWord(/^(disc|discount)/);
    const amountWord = findHeaderWord(/^(amount|amt|total)$/);

    if (nameWord && (qtyWord || rateWord || amountWord)) {
      const srMaxX = srWord ? Math.min(srWord.x1 + 18, (srWord.xMid + nameWord.x0) / 2) : -1;
      const rightCols = [
        hsnWord && { key: 'hsn', word: hsnWord },
        qtyWord && { key: 'qty', word: qtyWord },
        unitWord && { key: 'unit', word: unitWord },
        rateWord && { key: 'rate', word: rateWord },
        discWord && { key: 'disc', word: discWord },
        amountWord && { key: 'amount', word: amountWord },
      ]
        .filter(Boolean)
        .sort((a, b) => a.word.xMid - b.word.xMid);

      const firstRightColStart = rightCols[0].word.x0 - 30;
      const colBounds = rightCols.map((col, idx) => {
        const left = idx === 0 ? firstRightColStart : (rightCols[idx - 1].word.x1 + col.word.x0) / 2;
        const right =
          idx === rightCols.length - 1
            ? Infinity
            : (col.word.x1 + rightCols[idx + 1].word.x0) / 2;
        return { key: col.key, left, right };
      });

      for (let i = dataStartIdx; i < rows.length; i++) {
        const row = rows[i];
        const trimmedRowText = row.text.replace(/^[|¦\s]+/, '').trim();
        if (FOOTER_STOP_REGEX.test(trimmedRowText)) break;
        if (
          /\btotal\b/i.test(trimmedRowText) &&
          !/[a-zA-Z]{3,}/.test(trimmedRowText.replace(/\b(grand|sub)?\s*total\b/gi, ''))
        ) {
          break;
        }

        const nameTokens = [];
        const colTexts = { hsn: [], qty: [], unit: [], rate: [], disc: [], amount: [] };

        row.words.forEach((w) => {
          if (srMaxX > 0 && w.xMid <= srMaxX) return;
          if (w.xMid < firstRightColStart) {
            if (w.x1 >= firstRightColStart - 22 && w.text.length <= 2) return;
            nameTokens.push(w.text);
            return;
          }
          const matchedCol = colBounds.find((b) => w.xMid >= b.left && w.xMid < b.right);
          if (matchedCol) {
            colTexts[matchedCol.key].push(w.text);
          }
        });

        const productName = cleanCellProductName(nameTokens.join(' '));
        if (!isValidTableProductName(productName, storeName)) continue;

        const qtyVal = Math.max(0, Math.round(parseNumericCell(colTexts.qty.join(' '))));
        let rateVal = Math.max(0, parseNumericCell(colTexts.rate.join(' ')));
        const amountVal = Math.max(0, parseNumericCell(colTexts.amount.join(' ')));

        if (rateVal <= 0 && amountVal > 0) {
          rateVal = qtyVal > 0 ? Math.round((amountVal / qtyVal) * 100) / 100 : amountVal;
        } else if (
          qtyVal > 0 &&
          rateVal > 0 &&
          amountVal > 0 &&
          Math.abs(qtyVal * rateVal - amountVal) > Math.max(2, amountVal * 0.05)
        ) {
          const derived = amountVal / qtyVal;
          if (Number.isFinite(derived) && derived > 0 && Math.abs(Math.round(derived) - derived) < 0.05) {
            rateVal = Math.round(derived * 100) / 100;
          }
        }

        if ((qtyVal <= 0 && rateVal <= 0) || qtyVal >= 10000) continue;

        excelRows.push([productName, qtyVal, rateVal, '', '', amountVal || qtyVal * rateVal]);
      }

      if (excelRows.length > 1) return excelRows;
    }
  }

  const fallbackLines = rows.length > 0 ? rows.map((r) => r.text) : String(ocrData?.text || '').split('\n');
  const startIdx = headerRowIdx !== -1 ? headerRowIdx + 1 : 0;

  for (let i = startIdx; i < fallbackLines.length; i++) {
    let line = String(fallbackLines[i] || '').replace(/[|¦_]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (FOOTER_STOP_REGEX.test(line)) break;
    if (line.length < 3 || METADATA_NOISE_REGEX.test(line)) continue;
    if (/\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/.test(line)) continue;

    line = line
      .replace(/^\d{1,3}\s*[.):\-]\s+/, '')
      .replace(/^\d{1,3}\s+(?=[a-zA-Z\u0900-\u097F]{2,})/, '')
      .trim();

    let explicitQty = null;
    const unitQtyMatch = line.match(
      /\b(\d+(?:\.\d+)?)\s*\/?\s*(?:pc|pcs|pieces|nos|units|mtr|meter|kg|gm|set|pair)s?\.?\b/i
    );
    if (unitQtyMatch) {
      explicitQty = Math.round(parseFloat(unitQtyMatch[1]));
      line = line.replace(unitQtyMatch[0], ' ');
    }

    const normalized = line
      .replace(/\b\d+(?:\.\d+)?\s*%/g, ' ')
      .replace(/(?:₹|rs\.?|inr)\s*/gi, ' ')
      .replace(/(\d),(\d)/g, '$1$2');

    const rawNums = [];
    const numRegex = /\b\d+(?:\.\d{1,2})?\b/g;
    let m;
    while ((m = numRegex.exec(normalized)) !== null) {
      rawNums.push(parseFloat(m[0]));
    }

    const productName = cleanCellProductName(normalized.replace(/\b\d+(?:\.\d{1,2})?\b/g, ' '));
    if (!isValidTableProductName(productName, storeName)) continue;

    const { qty, purchasePrice, amount } = resolveNumbersToQtyAndPrice(rawNums, explicitQty);
    if ((qty <= 0 && purchasePrice <= 0) || qty >= 10000) continue;

    excelRows.push([productName, qty, purchasePrice, '', '', amount]);
  }

  return excelRows;
};

const prepareVisionImagePayload = (file) =>
  new Promise((resolve, reject) => {
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);

    img.onload = () => {
      try {
        const maxDim = 1400;
        const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
        const targetW = Math.max(1, Math.round(img.width * scale));
        const targetH = Math.max(1, Math.round(img.height * scale));

        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          URL.revokeObjectURL(objectUrl);
          reject(new Error('Canvas context unavailable'));
          return;
        }

        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, targetW, targetH);
        ctx.drawImage(img, 0, 0, targetW, targetH);

        const dataUrl = canvas.toDataURL('image/jpeg', 0.80);
        URL.revokeObjectURL(objectUrl);

        const commaIdx = dataUrl.indexOf(',');
        if (commaIdx === -1) return reject(new Error('Failed to encode JPEG'));
        resolve({
          mimeType: 'image/jpeg',
          base64Data: dataUrl.slice(commaIdx + 1),
        });
      } catch (err) {
        URL.revokeObjectURL(objectUrl);
        reject(err);
      }
    };

    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Failed to load image for Vision API'));
    };

    img.src = objectUrl;
  });

const convertBatchViaGeminiVision = async (imagePayloads, apiKey) => {
  const activeModels = getActiveVisionModels();
  if (activeModels.length === 0) {
    throw new Error('All Vision models rate-limited');
  }

  const prompt =
    `Convert the product line-item tables across ${imagePayloads.length > 1 ? `all ${imagePayloads.length} attached purchase bill/invoice images` : 'this purchase bill/invoice image'} into a single combined JSON array. ` +
    'Extract ONLY the purchased product rows in order (exclude shop headers, party details, invoice numbers, dates, HSN codes, tax/CGST/SGST/freight lines, and grand totals). ' +
    'Return a JSON array of objects with exact keys: "name" (string, clean product name without serial number or unit), "qty" (number, integer quantity), "purchasePrice" (number, per-unit purchase rate/price), "amount" (number, row total amount).';

  const parts = [
    { text: prompt },
    ...imagePayloads.map((p) => ({
      inline_data: { mime_type: p.mimeType, data: p.base64Data },
    })),
  ];

  let payload = null;

  for (const modelName of activeModels) {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts }],
          generationConfig: {
            temperature: 0,
            responseMimeType: 'application/json',
          },
        }),
      }
    );

    if (response.ok) {
      payload = await response.json();
      break;
    }

    if (response.status === 404) {
      unavailableVisionModels.add(modelName);
      continue;
    }

    if (response.status === 429) {
      rateLimitedVisionModels.set(modelName, Date.now() + 60000);
      continue;
    }

    if (response.status === 400 || response.status === 401 || response.status === 403) {
      VISION_CANDIDATE_MODELS.forEach((m) => rateLimitedVisionModels.set(m, Date.now() + 300000));
      break;
    }

    if (response.status === 503) {
      await sleep(1500);
      continue;
    }
  }

  if (!payload) {
    throw new Error('Vision API rate-limited or unavailable');
  }

  const rawText = payload?.candidates?.[0]?.content?.parts?.[0]?.text || '[]';
  const parsed = JSON.parse(rawText);
  if (!Array.isArray(parsed) || parsed.length === 0) return null;

  const excelRows = [['Product Name', 'Quantity', 'Purchase Price', 'Sale Price', 'MRP', 'Amount']];
  parsed.forEach((row) => {
    const pName = String(row?.name || '').trim();
    const pQty = Math.max(0, Math.round(Number(row?.qty) || 0));
    const pRate = Math.max(0, Number(row?.purchasePrice) || 0);
    const pAmt = Number(row?.amount) > 0 ? Number(row.amount) : Math.round(pQty * pRate * 100) / 100;
    if (pName && (pQty > 0 || pRate > 0)) {
      excelRows.push([pName, pQty, pRate, '', '', pAmt]);
    }
  });

  return excelRows.length > 1 ? excelRows : null;
};

export default function Inventory({ products = [], setProducts, storeDetails, isSidebarHidden, showSidebar }) {
  const [search, setSearch] = useState('');
  
  const [stockFilter, setStockFilter] = useState('all'); 
  const [categoryFilter, setCategoryFilter] = useState('all');
  const categories = CATEGORIES;
  
  const [isEditing, setIsEditing] = useState(false);
  const [editId, setEditId] = useState(null);
  const [name, setName] = useState('');
  const [category, setCategory] = useState('Saree'); 
  const [price, setPrice] = useState('');
  const [mrp, setMrp] = useState('');
  const [purchasePrice, setPurchasePrice] = useState('');
  const [stock, setStock] = useState('');
  const [barcodeStr, setBarcodeStr] = useState('');

  const [showPrintStudio, setShowPrintStudio] = useState(false);
  const [printQueue, setPrintQueue] = useState([]);
  const [labelFormat, setLabelFormat] = useState('thermal'); 
  const printRef = useRef(null);

  const [isConvertingImage, setIsConvertingImage] = useState(false);
  const [conversionStage, setConversionStage] = useState('');
  const [showBarcodeScanner, setShowBarcodeScanner] = useState(false);

  // State for Import XLS -> POS Inventory Preview
  const [importPreviewItems, setImportPreviewItems] = useState([]);
  const [importSourceLabel, setImportSourceLabel] = useState('');

  // State for Single/Multi-Image -> Combined Excel Preview before downloading / adding to inventory
  const [excelPreviewData, setExcelPreviewData] = useState(null);

  const nameRef = useRef(null);
  const mrpRef = useRef(null);
  const purchaseRef = useRef(null);
  const priceRef = useRef(null);
  const stockRef = useRef(null);
  const barcodeInputRef = useRef(null);
  const submitBtnRef = useRef(null);
  const fileImportRef = useRef(null); 
  const imageToExcelRef = useRef(null); 

  useEffect(() => {
    let scanner = null;
    if (showBarcodeScanner) {
      scanner = new Html5QrcodeScanner(
        "camera-barcode-reader",
        { fps: 10, qrbox: { width: 250, height: 100 } },
        false
      );
      
      scanner.render(
        (decodedText) => {
          setBarcodeStr(decodedText);
          setShowBarcodeScanner(false);
          if (submitBtnRef.current) submitBtnRef.current.focus();
        },
        () => {}
      );
    }

    return () => {
      if (scanner) {
        scanner.clear().catch(e => console.error("Failed to clear scanner", e));
      }
    };
  }, [showBarcodeScanner]);

  const handleKeyDown = (e, nextRef) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (nextRef && nextRef.current) nextRef.current.focus();
    }
  };

  const filteredProducts = products.filter(p => {
    const currentStock = Number(p.stock) || 0;
    const matchesSearch =
      (p.name || '').toLowerCase().includes(search.toLowerCase()) ||
      (p.barcode && String(p.barcode).includes(search));
    const matchesStock =
      stockFilter === 'all'
        ? true
        : stockFilter === 'low'
        ? currentStock > 0 && currentStock <= 5
        : stockFilter === 'out'
        ? currentStock <= 0
        : true;
    const matchesCategory = categoryFilter === 'all' ? true : p.category === categoryFilter;
    return matchesSearch && matchesStock && matchesCategory;
  });

  const handleImportFile = async (e) => {
    const file = e.target.files[0];
    if (!file) return;

    try {
      const data = await file.arrayBuffer();
      const workbook = XLSX.read(data);
      let parsedItems = [];

      for (const sheetName of workbook.SheetNames) {
        const worksheet = workbook.Sheets[sheetName];
        const rows2D = XLSX.utils.sheet_to_json(worksheet, { header: 1, defval: '' });
        parsedItems = parseExcelRowsToItems(rows2D, products);
        if (parsedItems.length > 0) break;
      }

      if (parsedItems.length > 0) {
        setImportSourceLabel(`Excel (${file.name})`);
        setImportPreviewItems(parsedItems);
      } else {
        alert("❌ Could not detect product rows. Make sure your Excel sheet has Product Name and Quantity columns.");
      }
    } catch (error) {
      console.error("Excel import error:", error);
      alert("❌ Failed to read the Excel file.");
    }
    
    e.target.value = null; 
  };

  const handleConfigureVisionKey = () => {
    const currentKey = localStorage.getItem('gemini_api_key') || '';
    const entered = window.prompt(
      'Optional: Enter your Gemini API Key for AI Vision Image-to-Excel table conversion (leave blank to use built-in offline converter):',
      currentKey
    );
    if (entered === null) return;
    const trimmed = entered.trim();
    if (trimmed) {
      localStorage.setItem('gemini_api_key', trimmed);
      rateLimitedVisionModels.clear();
      alert('✅ Vision API key saved for Image-to-Excel conversion!');
    } else {
      localStorage.removeItem('gemini_api_key');
      alert('Cleared Vision API key. Using built-in offline Image-to-Excel converter.');
    }
  };

  const handleImageToExcel = async (e) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;

    setIsConvertingImage(true);
    const combinedRows = [['Product Name', 'Quantity', 'Purchase Price', 'Sale Price', 'MRP', 'Amount']];
    let processedCount = 0;
    const failedFiles = [];

    const visionKey =
      (typeof import.meta !== 'undefined' && import.meta.env?.VITE_GEMINI_API_KEY) ||
      localStorage.getItem('gemini_api_key') ||
      '';

    let ocrWorker = null;

    const runOfflineOcrOnFiles = async (batchFiles) => {
      if (!ocrWorker && typeof Tesseract.createWorker === 'function') {
        try {
          ocrWorker = await Tesseract.createWorker('eng');
        } catch (workerErr) {
          ocrWorker = null;
        }
      }

      for (const file of batchFiles) {
        setConversionStage(`Scanning ${file.name} (offline OCR)...`);
        let ocrResult = null;
        const croppedCanvas = await preprocessReceiptCanvas(file);

        if (croppedCanvas) {
          try {
            ocrResult = ocrWorker
              ? await ocrWorker.recognize(croppedCanvas)
              : await Tesseract.recognize(croppedCanvas, 'eng');
          } catch (canvasErr) {
            ocrResult = ocrWorker
              ? await ocrWorker.recognize(file)
              : await Tesseract.recognize(file, 'eng');
          }
        } else {
          ocrResult = ocrWorker
            ? await ocrWorker.recognize(file)
            : await Tesseract.recognize(file, 'eng');
        }

        const imageRows = buildExcelRowsFromOcrData(ocrResult?.data, storeDetails?.name);
        if (imageRows && imageRows.length > 1) {
          combinedRows.push(...imageRows.slice(1));
          processedCount += 1;
        } else {
          failedFiles.push(file.name);
        }
      }
    };

    try {
      const BATCH_SIZE = 4;
      for (let start = 0; start < files.length; start += BATCH_SIZE) {
        const batch = files.slice(start, start + BATCH_SIZE);
        let batchHandledByVision = false;

        if (visionKey && getActiveVisionModels().length > 0) {
          if (start > 0) await sleep(1500);
          setConversionStage(
            files.length > 1
              ? `Reading images ${start + 1}–${start + batch.length} of ${files.length}...`
              : `Converting ${batch[0].name} to Excel...`
          );

          try {
            const payloads = await Promise.all(batch.map((f) => prepareVisionImagePayload(f)));
            const batchRows = await convertBatchViaGeminiVision(payloads, visionKey);
            if (batchRows && batchRows.length > 1) {
              combinedRows.push(...batchRows.slice(1));
              processedCount += batch.length;
              batchHandledByVision = true;
            }
          } catch (visionErr) {
            // Rate-limited or unavailable: fall back cleanly to offline OCR below
          }
        }

        if (!batchHandledByVision) {
          await runOfflineOcrOnFiles(batch);
        }
      }

      if (combinedRows.length <= 1) {
        alert('❌ Could not extract any product rows from the selected image(s). Try clearer, well-lit photos of the bill.');
        return;
      }

      const defaultFileName =
        files.length === 1
          ? `${files[0].name.replace(/\.[^/.]+$/, '')}.xlsx`
          : `Combined_Bills_${processedCount}_Images.xlsx`;

      setExcelPreviewData({
        fileName: defaultFileName,
        sheetName: 'Bill_Items',
        sourceCount: processedCount,
        totalSelected: files.length,
        failedFiles,
        rows: combinedRows.map((row) =>
          row.map((cell) => (cell === null || cell === undefined ? '' : String(cell)))
        ),
      });
    } catch (error) {
      console.error('Image to Excel conversion failed:', error);
      alert(`❌ Failed to convert image(s) to Excel: ${error?.message || 'Unreadable image.'}`);
    } finally {
      if (ocrWorker) {
        await ocrWorker.terminate().catch(() => {});
      }
      setIsConvertingImage(false);
      setConversionStage('');
      e.target.value = null;
    }
  };

  const updateExcelPreviewCell = (rowIdx, colIdx, value) => {
    setExcelPreviewData((prev) => {
      if (!prev) return prev;
      const nextRows = prev.rows.map((r, rI) =>
        rI === rowIdx ? r.map((c, cI) => (cI === colIdx ? value : c)) : r
      );
      return { ...prev, rows: nextRows };
    });
  };

  const handleExcelCellKeyDown = (e, rowIdx, colIdx) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const nextInput = document.querySelector(
        `[data-excel-cell="${rowIdx + 1}-${colIdx}"]`
      );
      if (nextInput) {
        nextInput.focus();
        nextInput.select();
      }
    }
  };

  const addExcelPreviewRow = () => {
    setExcelPreviewData((prev) => {
      if (!prev) return prev;
      const colCount = prev.rows[0]?.length || 6;
      return {
        ...prev,
        rows: [...prev.rows, Array(colCount).fill('')],
      };
    });
  };

  const removeExcelPreviewRow = (rowIdx) => {
    if (rowIdx === 0) return;
    setExcelPreviewData((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        rows: prev.rows.filter((_, idx) => idx !== rowIdx),
      };
    });
  };

  const handleDownloadPreviewedExcel = () => {
    if (!excelPreviewData || !excelPreviewData.rows?.length) return;

    const cleanRows = excelPreviewData.rows
      .filter((row, idx) => idx === 0 || row.some((cell) => String(cell).trim() !== ''))
      .map((row, rIdx) =>
        row.map((cell) => {
          if (rIdx === 0) return String(cell).trim();
          const trimmed = String(cell).trim();
          if (trimmed !== '' && /^-?\d+(\.\d+)?$/.test(trimmed)) {
            return parseFloat(trimmed);
          }
          return trimmed;
        })
      );

    let outName = String(excelPreviewData.fileName || 'converted_bill.xlsx').trim();
    if (!outName) outName = 'converted_bill.xlsx';
    if (!/\.xlsx$/i.test(outName)) outName += '.xlsx';

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet(cleanRows);
    ws['!cols'] = (cleanRows[0] || []).map((_, colIdx) => ({
      wch: colIdx === 0 ? 32 : 16,
    }));
    XLSX.utils.book_append_sheet(wb, ws, excelPreviewData.sheetName || 'Sheet1');
    XLSX.writeFile(wb, outName);
  };

  const handleAddPreviewedExcelToInventory = () => {
    if (!excelPreviewData || !excelPreviewData.rows?.length) return;

    const parsedItems = parseExcelRowsToItems(excelPreviewData.rows, products);
    const validRows = parsedItems.filter((item) => String(item.name || '').trim() !== '');

    if (validRows.length === 0) {
      alert('Please keep at least one row with a valid Product Name before adding to inventory.');
      return;
    }

    const usedBarcodes = new Set(
      (products || []).map((p) => String(p.barcode || '').trim()).filter(Boolean)
    );

    const readyProducts = validRows.map((item, idx) => {
      const parsedStock = Math.max(0, parseInt(item.stock, 10) || 0);
      const parsedPurchase = Math.max(0, parseFloat(item.purchasePrice) || 0);
      const parsedSale = Math.max(0, parseFloat(item.price) || 0);
      const parsedMrp = Math.max(0, parseFloat(item.mrp) || parsedSale);

      let finalBarcode = String(item.barcode || '').trim();
      if (!finalBarcode || usedBarcodes.has(finalBarcode)) {
        finalBarcode = generateUniqueBarcode(usedBarcodes, idx + 1);
      } else {
        usedBarcodes.add(finalBarcode);
      }

      return {
        id: Date.now() + idx,
        name: String(item.name).trim(),
        category: item.category || inferCategoryFromName(item.name),
        stock: parsedStock,
        purchasePrice: parsedPurchase,
        price: parsedSale,
        mrp: parsedMrp,
        barcode: finalBarcode,
      };
    });

    setProducts((prev) => [...readyProducts, ...(prev || [])]);
    setExcelPreviewData(null);
    alert(`✅ Added ${readyProducts.length} product(s) to Inventory stock!`);
  };

  const updatePreviewItem = (tempId, field, value) => {
    setImportPreviewItems((prev) =>
      prev.map((item) => (item.tempId === tempId ? { ...item, [field]: value } : item))
    );
  };

  const removePreviewItem = (tempId) => {
    setImportPreviewItems((prev) => prev.filter((item) => item.tempId !== tempId));
  };

  const addBlankPreviewRow = () => {
    const usedBarcodes = new Set([
      ...products.map((p) => String(p.barcode || '').trim()),
      ...importPreviewItems.map((p) => String(p.barcode || '').trim()),
    ]);
    setImportPreviewItems((prev) => [
      ...prev,
      {
        tempId: `${Date.now()}_manual_${prev.length}`,
        name: '',
        category: 'Other',
        stock: 0,
        purchasePrice: 0,
        price: 0,
        mrp: 0,
        barcode: generateUniqueBarcode(usedBarcodes, prev.length + 1),
      },
    ]);
  };

  const confirmImportItems = () => {
    const validRows = importPreviewItems.filter((item) => String(item.name || '').trim() !== '');
    if (validRows.length === 0) {
      alert("Please keep at least one item with a Product Name.");
      return;
    }

    const usedBarcodes = new Set(
      (products || []).map((p) => String(p.barcode || '').trim()).filter(Boolean)
    );

    const readyProducts = validRows.map((item, idx) => {
      const parsedStock = Math.max(0, parseInt(item.stock, 10) || 0);
      const parsedPurchase = Math.max(0, parseFloat(item.purchasePrice) || 0);
      const parsedSale = Math.max(0, parseFloat(item.price) || 0);
      const parsedMrp = Math.max(0, parseFloat(item.mrp) || parsedSale);

      let finalBarcode = String(item.barcode || '').trim();
      if (!finalBarcode || usedBarcodes.has(finalBarcode)) {
        finalBarcode = generateUniqueBarcode(usedBarcodes, idx + 1);
      } else {
        usedBarcodes.add(finalBarcode);
      }

      return {
        id: Date.now() + idx,
        name: String(item.name).trim(),
        category: item.category || 'Other',
        stock: parsedStock,
        purchasePrice: parsedPurchase,
        price: parsedSale,
        mrp: parsedMrp,
        barcode: finalBarcode,
      };
    });

    setProducts((prev) => [...readyProducts, ...(prev || [])]);
    setImportPreviewItems([]);
    setImportSourceLabel('');
    alert(`✅ Added ${readyProducts.length} items to Inventory!`);
  };

  const handleSaveProduct = (e) => {
    e.preventDefault();
    if (!name.trim() || !price || !barcodeStr.trim()) return alert("Name, Price, and Barcode are required!");

    const parsedPrice = parseFloat(price) || 0;
    const parsedMrp = parseFloat(mrp) || parsedPrice;
    const parsedPurchase = parseFloat(purchasePrice) || 0;
    const parsedStock = parseInt(stock, 10) || 0;
    const trimmedBarcode = barcodeStr.trim();

    const productData = {
      id: editId || Date.now(),
      name: name.trim(),
      category, 
      price: parsedPrice,
      mrp: parsedMrp,
      purchasePrice: parsedPurchase,
      stock: parsedStock,
      barcode: trimmedBarcode
    };

    if (isEditing) {
      setProducts(prev =>
        (prev || []).map(p => (String(p.id) === String(editId) ? productData : p))
      );
    } else {
      if (products.find(p => String(p.barcode).trim() === trimmedBarcode)) {
        return alert("Barcode already exists!");
      }
      setProducts(prev => [productData, ...(prev || [])]);
    }
    resetForm();
  };

  const editProduct = (p) => {
    setIsEditing(true);
    setEditId(p.id);
    setName(p.name); 
    setCategory(p.category || 'Saree'); 
    setPrice(p.price);
    setMrp(p.mrp || p.price);
    setPurchasePrice(p.purchasePrice || '');
    setStock(Number(p.stock) || 0);
    setBarcodeStr(p.barcode);
    if (nameRef.current) nameRef.current.focus();
  };

  const deleteProduct = (id) => {
    if (window.confirm("Are you sure you want to delete this product?")) {
      setProducts(prev => (prev || []).filter(p => String(p.id) !== String(id)));
      setPrintQueue(prev => prev.filter(item => String(item.product.id) !== String(id)));
    }
  };

  const resetForm = () => {
    setIsEditing(false); setEditId(null); setName(''); setCategory('Saree'); setPrice(''); setMrp(''); setPurchasePrice(''); setStock(''); setBarcodeStr('');
  };

  // --- Print Settings ---
  const [labelWidth, setLabelWidth] = useState(50); 
  const [labelHeight, setLabelHeight] = useState(25); 
  const [labelColumns, setLabelColumns] = useState(1);
  const [colGap, setColGap] = useState(2); 
  const [rowGap, setRowGap] = useState(2); 
  const [titleFontSize, setTitleFontSize] = useState(12); 
  const [priceFontSize, setPriceFontSize] = useState(10); 
  const [barcodeWidth, setBarcodeWidth] = useState(1.2); 
  const [barcodeHeightPx, setBarcodeHeightPx] = useState(20); 
  const [titleX, setTitleX] = useState(2);
  const [titleY, setTitleY] = useState(2);
  const [barcodeX, setBarcodeX] = useState(2);
  const [barcodeY, setBarcodeY] = useState(8);
  const [priceX, setPriceX] = useState(2);
  const [priceY, setPriceY] = useState(18);

  const addToPrintQueue = (product) => {
    setPrintQueue(prev => {
      const existing = prev.find(item => String(item.product.id) === String(product.id));
      if (existing) {
        return prev.map(item =>
          String(item.product.id) === String(product.id) ? { ...item, qty: item.qty + 1 } : item
        );
      }
      return [...prev, { product, qty: 1 }];
    });
  };

  const updatePrintQty = (productId, delta) => {
    setPrintQueue(prev =>
      prev.map(item => {
        if (String(item.product.id) === String(productId)) {
          const newQty = item.qty + delta;
          return newQty > 0 ? { ...item, qty: newQty } : item;
        }
        return item;
      })
    );
  };

  const removeFromPrintQueue = (productId) => {
    setPrintQueue(prev => prev.filter(item => String(item.product.id) !== String(productId)));
  };

  const handlePrintLabels = useReactToPrint({
    contentRef: printRef,
    documentTitle: 'Barcode_Labels',
    onAfterPrint: () => {
      if(window.confirm("Did the labels print successfully? Click OK to clear the queue.")) {
        setPrintQueue([]);
      }
    }
  });

  return (
    <div className="p-4 pt-16 md:p-6 min-h-screen flex flex-col gap-6 overflow-y-auto bg-slate-50 font-sans w-full relative">
      
      {/* SINGLE / MULTI-IMAGE -> COMBINED EXCEL PREVIEW MODAL */}
      {excelPreviewData && (
        <div className="fixed inset-0 bg-slate-900/75 z-[60] flex items-center justify-center p-3 md:p-6 backdrop-blur-sm">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-5xl max-h-[90vh] flex flex-col overflow-hidden">
            <div className="flex flex-wrap justify-between items-center gap-3 p-4 md:p-5 border-b border-slate-200 bg-emerald-50/70 shrink-0">
              <div className="flex-1 min-w-[240px]">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="bg-emerald-600 text-white text-[10px] font-bold px-2 py-0.5 rounded uppercase tracking-wider">
                    XLSX Preview
                  </span>
                  <input
                    type="text"
                    value={excelPreviewData.fileName}
                    onChange={(e) =>
                      setExcelPreviewData((prev) => (prev ? { ...prev, fileName: e.target.value } : prev))
                    }
                    className="text-base md:text-lg font-bold text-slate-800 bg-white border border-emerald-300 rounded-lg px-2.5 py-0.5 outline-none focus:ring-2 focus:ring-emerald-500"
                    title="Edit Excel file name before downloading"
                  />
                </div>
                <p className="text-xs md:text-sm text-slate-600 mt-1">
                  {excelPreviewData.totalSelected > 1
                    ? `Merged ${excelPreviewData.sourceCount} of ${excelPreviewData.totalSelected} images into one sheet`
                    : 'Converted from 1 image'}{' '}
                  • <span className="font-semibold">{Math.max(0, excelPreviewData.rows.length - 1)} data rows</span>. Enter <span className="font-semibold text-emerald-700">Sale Price</span> &amp; <span className="font-semibold text-blue-700">MRP</span>, then download .xlsx or add to stock.
                  {excelPreviewData.failedFiles?.length > 0 && (
                    <span className="text-amber-700 font-semibold ml-1">
                      (Skipped unreadable: {excelPreviewData.failedFiles.join(', ')})
                    </span>
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setExcelPreviewData(null)}
                className="w-8 h-8 flex items-center justify-center bg-white hover:bg-red-500 hover:text-white rounded-full text-slate-600 font-bold border border-slate-200 transition-colors"
                title="Close Preview"
              >
                ✕
              </button>
            </div>

            <div className="overflow-auto flex-1 p-3 md:p-4 bg-slate-100/70">
              <div className="bg-white border border-slate-300 rounded-lg overflow-hidden shadow-xs">
                <table className="w-full text-left border-collapse min-w-[760px]">
                  <thead>
                    <tr className="bg-slate-200/80 text-slate-600 text-[11px] font-bold border-b border-slate-300">
                      <th className="w-10 p-2 text-center border-r border-slate-300 bg-slate-200">#</th>
                      {(excelPreviewData.rows[0] || []).map((_, colIdx) => (
                        <th
                          key={colIdx}
                          className="p-2 text-center border-r border-slate-300 font-mono"
                        >
                          {getExcelColumnLetter(colIdx)}
                        </th>
                      ))}
                      <th className="w-10 p-2 text-center"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 text-sm">
                    {excelPreviewData.rows.map((row, rowIdx) => {
                      const isHeaderRow = rowIdx === 0;
                      return (
                        <tr
                          key={rowIdx}
                          className={isHeaderRow ? 'bg-emerald-50 font-bold text-emerald-950' : 'bg-white hover:bg-blue-50/40'}
                        >
                          <td className="p-2 text-center text-xs font-mono text-slate-500 bg-slate-100 border-r border-slate-300 select-none">
                            {rowIdx + 1}
                          </td>
                          {row.map((cellVal, colIdx) => {
                            const headerLabel = String(excelPreviewData.rows[0]?.[colIdx] || '').toLowerCase();
                            const isSaleCol = !isHeaderRow && headerLabel.includes('sale');
                            const isMrpCol = !isHeaderRow && headerLabel.includes('mrp');

                            return (
                              <td
                                key={colIdx}
                                className={`p-0 border-r border-slate-200 ${
                                  isSaleCol
                                    ? 'bg-emerald-50/50'
                                    : isMrpCol
                                    ? 'bg-blue-50/50'
                                    : ''
                                }`}
                              >
                                <input
                                  type="text"
                                  data-excel-cell={`${rowIdx}-${colIdx}`}
                                  value={cellVal}
                                  placeholder={isSaleCol || isMrpCol ? '0' : ''}
                                  onKeyDown={(e) => handleExcelCellKeyDown(e, rowIdx, colIdx)}
                                  onChange={(e) => updateExcelPreviewCell(rowIdx, colIdx, e.target.value)}
                                  className={`w-full px-2.5 py-2 bg-transparent outline-none focus:bg-blue-50/70 focus:ring-2 focus:ring-inset focus:ring-emerald-500 text-sm ${
                                    isHeaderRow
                                      ? 'font-bold text-emerald-900'
                                      : isSaleCol
                                      ? 'text-right font-mono font-bold text-emerald-700'
                                      : isMrpCol
                                      ? 'text-right font-mono font-semibold text-blue-700'
                                      : colIdx > 0
                                      ? 'text-right font-mono text-slate-800'
                                      : 'font-medium text-slate-800'
                                  }`}
                                />
                              </td>
                            );
                          })}
                          <td className="p-1 text-center">
                            {!isHeaderRow && (
                              <button
                                type="button"
                                onClick={() => removeExcelPreviewRow(rowIdx)}
                                className="w-6 h-6 inline-flex items-center justify-center rounded hover:bg-red-100 text-slate-400 hover:text-red-600 text-xs font-bold transition-colors"
                                title="Delete Row"
                              >
                                ✕
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="p-4 border-t border-slate-200 bg-slate-50 flex flex-wrap justify-between items-center gap-3 shrink-0">
              <button
                type="button"
                onClick={addExcelPreviewRow}
                className="px-4 py-2 bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 font-bold rounded-xl text-sm"
              >
                + Add Row
              </button>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setExcelPreviewData(null)}
                  className="px-4 py-2 bg-slate-200 hover:bg-slate-300 text-slate-700 font-bold rounded-xl text-sm"
                >
                  Close
                </button>
                <button
                  type="button"
                  onClick={handleDownloadPreviewedExcel}
                  className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl text-sm shadow-sm flex items-center gap-2"
                >
                  📥 Download Excel (.xlsx)
                </button>
                <button
                  type="button"
                  onClick={handleAddPreviewedExcelToInventory}
                  className="px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-xl text-sm shadow-sm flex items-center gap-2"
                >
                  📦 Add to Inventory
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* IMPORT XLS -> POS INVENTORY PREVIEW MODAL */}
      {importPreviewItems.length > 0 && (
        <div className="fixed inset-0 bg-slate-900/75 z-[60] flex items-center justify-center p-3 md:p-6 backdrop-blur-sm">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden">
            <div className="flex flex-wrap justify-between items-center gap-3 p-4 md:p-5 border-b border-slate-200 bg-slate-50 shrink-0">
              <div>
                <h2 className="text-lg md:text-xl font-bold text-slate-800">
                  Review Extracted Items ({importPreviewItems.length})
                </h2>
                <p className="text-xs md:text-sm text-slate-500 mt-0.5">
                  Source: <span className="font-semibold text-slate-700">{importSourceLabel}</span> — Extracted Product Name, Quantity &amp; Purchase Price. Enter Sale Price before importing.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setImportPreviewItems([])}
                className="w-8 h-8 flex items-center justify-center bg-slate-200 hover:bg-red-500 hover:text-white rounded-full text-slate-600 font-bold transition-colors"
              >
                ✕
              </button>
            </div>

            <div className="overflow-auto flex-1 p-3 md:p-4">
              <table className="w-full text-left border-collapse min-w-[650px]">
                <thead className="bg-slate-100 text-slate-600 uppercase text-[10px] tracking-wider sticky top-0">
                  <tr>
                    <th className="p-2.5 font-bold">Product Name *</th>
                    <th className="p-2.5 font-bold w-24 text-center">Qty (Stock)</th>
                    <th className="p-2.5 font-bold w-28 text-right text-amber-700">Purchase (₹)</th>
                    <th className="p-2.5 font-bold w-28 text-right text-emerald-700">Sale Price (₹)</th>
                    <th className="p-2.5 font-bold w-24 text-right">MRP (₹)</th>
                    <th className="p-2.5 font-bold w-28">Category</th>
                    <th className="p-2.5 font-bold w-12 text-center">Remove</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {importPreviewItems.map((item) => (
                    <tr key={item.tempId} className="hover:bg-slate-50">
                      <td className="p-2">
                        <input
                          type="text"
                          value={item.name}
                          onChange={(e) => updatePreviewItem(item.tempId, 'name', e.target.value)}
                          placeholder="Product name"
                          className="w-full p-1.5 border border-slate-300 rounded-lg text-sm font-semibold text-slate-800 outline-none focus:ring-2 focus:ring-blue-500"
                        />
                      </td>
                      <td className="p-2">
                        <input
                          type="number"
                          min="0"
                          value={item.stock}
                          onChange={(e) => updatePreviewItem(item.tempId, 'stock', e.target.value)}
                          className="w-full p-1.5 border border-blue-300 bg-blue-50/60 rounded-lg text-sm font-bold text-center text-blue-800 outline-none focus:ring-2 focus:ring-blue-500"
                        />
                      </td>
                      <td className="p-2">
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={item.purchasePrice}
                          onChange={(e) => updatePreviewItem(item.tempId, 'purchasePrice', e.target.value)}
                          className="w-full p-1.5 border border-amber-300 bg-amber-50/70 rounded-lg text-sm text-right font-bold text-amber-800 outline-none focus:ring-2 focus:ring-amber-500"
                        />
                      </td>
                      <td className="p-2">
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={item.price}
                          onChange={(e) => updatePreviewItem(item.tempId, 'price', e.target.value)}
                          placeholder="0"
                          className="w-full p-1.5 border border-emerald-300 bg-emerald-50/70 rounded-lg text-sm text-right font-bold text-emerald-700 outline-none focus:ring-2 focus:ring-emerald-500"
                        />
                      </td>
                      <td className="p-2">
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={item.mrp}
                          onChange={(e) => updatePreviewItem(item.tempId, 'mrp', e.target.value)}
                          placeholder="0"
                          className="w-full p-1.5 border border-slate-300 rounded-lg text-sm text-right text-slate-600 outline-none focus:ring-2 focus:ring-blue-500"
                        />
                      </td>
                      <td className="p-2">
                        <select
                          value={item.category}
                          onChange={(e) => updatePreviewItem(item.tempId, 'category', e.target.value)}
                          className="w-full p-1.5 border border-slate-300 rounded-lg text-xs font-semibold bg-white outline-none"
                        >
                          {categories.map((cat) => (
                            <option key={cat} value={cat}>{cat}</option>
                          ))}
                        </select>
                      </td>
                      <td className="p-2 text-center">
                        <button
                          type="button"
                          onClick={() => removePreviewItem(item.tempId)}
                          className="p-1.5 bg-red-50 hover:bg-red-100 text-red-600 rounded-lg font-bold text-xs"
                          title="Remove Row"
                        >
                          ✕
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="p-4 border-t border-slate-200 bg-slate-50 flex flex-wrap justify-between items-center gap-3 shrink-0">
              <button
                type="button"
                onClick={addBlankPreviewRow}
                className="px-4 py-2 bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 font-bold rounded-xl text-sm"
              >
                + Add Row
              </button>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setImportPreviewItems([])}
                  className="px-4 py-2 bg-slate-200 hover:bg-slate-300 text-slate-700 font-bold rounded-xl text-sm"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={confirmImportItems}
                  className="px-6 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl text-sm shadow-sm"
                >
                  ✅ Import {importPreviewItems.length} Products
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* OVERLAYS (Scanner and Image-to-Excel Converter Loader) */}
      {showBarcodeScanner && (
        <div className="fixed inset-0 bg-slate-900/95 z-[60] flex flex-col items-center justify-center p-4">
          <div className="bg-white p-4 rounded-2xl shadow-2xl w-full max-w-md relative">
            <button onClick={() => setShowBarcodeScanner(false)} className="absolute -top-4 -right-4 w-10 h-10 flex items-center justify-center bg-red-500 hover:bg-red-600 text-white rounded-full font-bold shadow-lg z-10 transition-colors">✕</button>
            <h2 className="text-xl font-bold text-center text-slate-800 mb-4 tracking-wide uppercase">Scan Barcode</h2>
            <div className="rounded-xl overflow-hidden border-2 border-slate-200">
              <div id="camera-barcode-reader" className="w-full"></div>
            </div>
            <p className="text-center text-slate-500 text-xs mt-4">Point your camera at the product's physical barcode.</p>
          </div>
        </div>
      )}

      {isSidebarHidden && (
        <button 
          onClick={showSidebar}
          className="absolute top-4 left-4 z-50 p-2 md:p-3 bg-slate-900 text-white rounded-xl shadow-2xl hover:bg-slate-800 transition-all hover:scale-105"
          title="Show Menu"
        >
          <svg className="w-5 h-5 md:w-6 md:h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M4 6h16M4 12h16M4 18h16" /></svg>
        </button>
      )}

      {isConvertingImage && (
        <div className="fixed inset-0 bg-slate-900/80 z-50 flex flex-col items-center justify-center p-4 backdrop-blur-sm">
          <div className="w-16 h-16 border-4 border-purple-400 border-t-transparent rounded-full animate-spin mb-6"></div>
          <h2 className="text-2xl font-bold text-white tracking-wider uppercase text-center">Converting Images to Excel...</h2>
          <p className="text-slate-300 mt-2 text-center text-sm md:text-base">{conversionStage || 'Building combined spreadsheet preview before download...'}</p>
        </div>
      )}

      {/* HEADER */}
      <div className="flex flex-col lg:flex-row justify-between items-start lg:items-end shrink-0 gap-4">
        <div>
          <h1 className={`text-2xl md:text-3xl font-bold text-slate-800 ${isSidebarHidden ? 'ml-12 md:ml-16' : ''}`}>Inventory Management</h1>
          <p className={`text-slate-500 mt-1 text-sm md:text-base ${isSidebarHidden ? 'ml-12 md:ml-16' : ''}`}>Total Unique Items: {products.length}</p>
        </div>
        
        <div className="flex flex-wrap gap-2 w-full lg:w-auto">
          <input type="file" accept=".csv, application/vnd.openxmlformats-officedocument.spreadsheetml.sheet, application/vnd.ms-excel" ref={fileImportRef} onChange={handleImportFile} className="hidden" />
          <input type="file" accept="image/*" multiple ref={imageToExcelRef} onChange={handleImageToExcel} className="hidden" />
          
          <div className="flex flex-1 lg:flex-none">
            <button
              onClick={() => imageToExcelRef.current.click()}
              className="flex-1 bg-purple-50 hover:bg-purple-100 border border-purple-200 text-purple-700 font-bold py-2 px-3 md:px-4 rounded-l-xl transition-colors shadow-sm flex items-center justify-center gap-2 text-sm md:text-base whitespace-nowrap"
              title="Select one or multiple bill images to merge into a single Excel sheet"
            >
              📊 Image to Excel
            </button>
            <button
              type="button"
              onClick={handleConfigureVisionKey}
              className="bg-purple-100 hover:bg-purple-200 border border-l-0 border-purple-200 text-purple-800 font-bold px-2.5 rounded-r-xl transition-colors shadow-sm text-xs md:text-sm"
              title="Configure optional AI Vision API Key for Image-to-Excel"
            >
              🔑
            </button>
          </div>
          <button onClick={() => fileImportRef.current.click()} className="flex-1 lg:flex-none bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-700 font-bold py-2 px-3 md:px-5 rounded-xl transition-colors shadow-sm flex items-center justify-center gap-2 text-sm md:text-base whitespace-nowrap">
            📥 Import XLS
          </button>
          <button onClick={() => setShowPrintStudio(true)} className="flex-1 lg:flex-none bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 text-indigo-700 font-bold py-2 px-3 md:px-5 rounded-xl transition-colors shadow-sm flex items-center justify-center gap-2 text-sm md:text-base whitespace-nowrap">
            🖨️ Studio
            {printQueue.length > 0 && <span className="bg-indigo-600 text-white text-[10px] md:text-xs px-2 py-0.5 rounded-full">{printQueue.reduce((sum, item) => sum + item.qty, 0)}</span>}
          </button>
        </div>
      </div>

      {/* FORM */}
      <div className="bg-white p-4 md:p-6 rounded-2xl shadow-sm border border-slate-200 shrink-0">
        <div className="flex justify-between items-center mb-4">
          <h2 className="text-lg md:text-xl font-bold text-slate-800">{isEditing ? '✏️ Edit Product' : '📦 Add New Product'}</h2>
          {isEditing && <button type="button" onClick={resetForm} className="text-xs md:text-sm font-bold text-blue-600 underline">Cancel Edit</button>}
        </div>
        
        <form onSubmit={handleSaveProduct} className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-11 gap-3 md:gap-4 items-end">
          
          <div className="lg:col-span-2">
            <label className="block text-[10px] md:text-xs font-bold text-slate-500 uppercase mb-1">Product Name *</label>
            <input ref={nameRef} onKeyDown={e => handleKeyDown(e, mrpRef)} required type="text" value={name} onChange={e => setName(e.target.value)} className="w-full p-2 md:p-2.5 text-sm md:text-base border border-slate-300 rounded-lg outline-none focus:ring-2 focus:ring-blue-500 bg-slate-50" />
          </div>

          <div className="lg:col-span-1">
            <label className="block text-[10px] md:text-xs font-bold text-slate-500 uppercase mb-1">Category</label>
            <select value={category} onChange={e => setCategory(e.target.value)} className="w-full p-2 md:p-2.5 text-sm md:text-base border border-slate-300 rounded-lg outline-none focus:ring-2 focus:ring-blue-500 bg-slate-50">
              {categories.map(cat => <option key={cat} value={cat}>{cat}</option>)}
            </select>
          </div>
          
          <div className="lg:col-span-1">
            <label className="block text-[10px] md:text-xs font-bold text-slate-500 uppercase mb-1">MRP (₹)</label>
            <input ref={mrpRef} onKeyDown={e => handleKeyDown(e, purchaseRef)} type="number" step="0.01" value={mrp} onChange={e => setMrp(e.target.value)} className="w-full p-2 md:p-2.5 text-sm md:text-base border border-slate-300 rounded-lg outline-none focus:ring-2 focus:ring-blue-500 bg-slate-50" />
          </div>

          <div className="lg:col-span-1">
            <label className="block text-[10px] md:text-xs font-bold text-amber-700 uppercase mb-1">Purchase (₹)</label>
            <input ref={purchaseRef} onKeyDown={e => handleKeyDown(e, priceRef)} type="number" step="0.01" value={purchasePrice} onChange={e => setPurchasePrice(e.target.value)} className="w-full p-2 md:p-2.5 text-sm md:text-base border border-amber-300 rounded-lg outline-none focus:ring-2 focus:ring-amber-500 bg-amber-50 text-amber-800 font-semibold" />
          </div>
          
          <div className="lg:col-span-1">
            <label className="block text-[10px] md:text-xs font-bold text-slate-500 uppercase mb-1">Sale Price *</label>
            <input ref={priceRef} onKeyDown={e => handleKeyDown(e, stockRef)} required type="number" step="0.01" value={price} onChange={e => setPrice(e.target.value)} className="w-full p-2 md:p-2.5 text-sm md:text-base border border-emerald-300 rounded-lg outline-none focus:ring-2 focus:ring-emerald-500 bg-emerald-50 text-emerald-700 font-bold" />
          </div>

          <div className="lg:col-span-1">
            <label className="block text-[10px] md:text-xs font-bold text-slate-500 uppercase mb-1">Stock</label>
            <input ref={stockRef} onKeyDown={e => handleKeyDown(e, barcodeInputRef)} type="number" value={stock} onChange={e => setStock(e.target.value)} className="w-full p-2 md:p-2.5 text-sm md:text-base border border-slate-300 rounded-lg outline-none focus:ring-2 focus:ring-blue-500 bg-slate-50" />
          </div>

          <div className="lg:col-span-2">
            <label className="block text-[10px] md:text-xs font-bold text-slate-500 uppercase mb-1">Barcode *</label>
            <div className="flex gap-1">
              <input ref={barcodeInputRef} onKeyDown={e => handleKeyDown(e, submitBtnRef)} required type="text" value={barcodeStr} onChange={e => setBarcodeStr(e.target.value)} className="w-full p-2 md:p-2.5 text-sm md:text-base border border-slate-300 rounded-lg outline-none focus:ring-2 focus:ring-blue-500 bg-slate-50 font-mono" />
              <button type="button" onClick={() => setShowBarcodeScanner(true)} className="bg-slate-200 hover:bg-slate-300 px-3 rounded-lg font-bold text-lg" title="Scan Physical Barcode">📷</button>
              <button type="button" onClick={() => { setBarcodeStr(Math.floor(1000000000 + Math.random() * 9000000000).toString()); if(barcodeInputRef.current) barcodeInputRef.current.focus(); }} className="bg-slate-200 hover:bg-slate-300 px-3 rounded-lg font-bold text-lg" title="Generate Random Barcode">↻</button>
            </div>
          </div>

          <div className="lg:col-span-2 flex flex-col justify-end">
            <button ref={submitBtnRef} type="submit" className={`w-full ${isEditing ? 'bg-orange-500' : 'bg-blue-600'} text-white font-bold py-2 md:py-2.5 text-sm md:text-base rounded-lg transition-colors h-[38px] md:h-[46px] shadow-sm whitespace-nowrap`}>
              {isEditing ? 'Update' : '+ Add'}
            </button>
          </div>

        </form>
      </div>

      {/* INVENTORY LIST */}
      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 flex flex-col">
        <div className="p-3 md:p-4 border-b border-slate-200 bg-slate-50 flex flex-col md:flex-row gap-3 md:items-center justify-between rounded-t-2xl">
          <h3 className="font-bold text-slate-800 hidden md:block">Product Database</h3>
          
          <div className="flex flex-wrap items-center gap-2 w-full md:w-auto">
            <div className="relative flex-1 min-w-[150px]">
              <span className="absolute left-3 top-2 md:top-2.5 text-slate-400 text-sm">🔍</span>
              <input type="text" placeholder="Search..." value={search} onChange={(e) => setSearch(e.target.value)} className="w-full pl-8 pr-3 py-1.5 md:py-2 border border-slate-300 rounded-lg outline-none focus:ring-2 focus:ring-blue-500 text-sm" />
            </div>
            <select value={stockFilter} onChange={e => setStockFilter(e.target.value)} className="flex-1 min-w-[110px] px-2 py-1.5 md:py-2 border border-slate-300 rounded-lg text-xs md:text-sm font-semibold outline-none bg-white">
              <option value="all">All Stock</option>
              <option value="low">⚠️ Low (1-5)</option>
              <option value="out">🚫 Out (0)</option>
            </select>
            <select value={categoryFilter} onChange={e => setCategoryFilter(e.target.value)} className="flex-1 min-w-[110px] px-2 py-1.5 md:py-2 border border-slate-300 rounded-lg text-xs md:text-sm font-semibold outline-none bg-white">
              <option value="all">All Cats</option>
              {categories.map(cat => <option key={cat} value={cat}>{cat}</option>)}
            </select>
          </div>
        </div>

        <div className="overflow-x-auto w-full">
          <table className="w-full text-left border-collapse min-w-[600px]">
            <thead className="bg-white border-b border-slate-200">
              <tr className="text-slate-500 uppercase text-[10px] tracking-wider">
                <th className="p-3 md:p-4 font-bold">Product & Category</th>
                <th className="p-3 md:p-4 font-bold text-center">Stock</th>
                <th className="p-3 md:p-4 font-bold text-right">MRP</th>
                <th className="p-3 md:p-4 font-bold text-right text-emerald-600">Sale Price</th>
                <th className="p-3 md:p-4 font-bold text-center">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredProducts.map((p) => {
                const currentStock = Number(p.stock) || 0;
                let rowBg = "hover:bg-slate-50";
                if (currentStock <= 0) rowBg = "bg-red-50 hover:bg-red-100";
                else if (currentStock <= 5) rowBg = "bg-yellow-50 hover:bg-yellow-100";

                return (
                  <tr key={p.id} className={`${rowBg} transition-colors text-sm md:text-base`}>
                    <td className="p-3 md:p-4">
                      <div className="font-bold text-slate-800 truncate max-w-[150px] md:max-w-xs">{p.name}</div>
                      <div className="flex flex-wrap items-center gap-2 mt-1">
                        <span className="bg-blue-100 text-blue-600 text-[9px] font-bold px-1.5 py-0.5 rounded uppercase">{p.category || 'Other'}</span>
                        <span className="text-[9px] md:text-[10px] text-slate-400 font-mono">#{p.barcode}</span>
                        {Number(p.purchasePrice) > 0 && (
                          <span className="text-[9px] md:text-[10px] bg-amber-100 text-amber-800 font-semibold px-1.5 py-0.5 rounded">
                            Purchase: ₹{Number(p.purchasePrice).toFixed(2)}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="p-3 md:p-4 text-center">
                      <span className={`px-2 md:px-3 py-1 rounded-full text-[10px] md:text-xs font-bold ${
                        currentStock <= 0 ? 'bg-red-600 text-white' : 
                        currentStock <= 5 ? 'bg-yellow-500 text-white' : 
                        'bg-slate-200 text-slate-600'
                      }`}>
                        {currentStock}
                      </span>
                    </td>
                    <td className="p-3 md:p-4 text-right font-semibold text-slate-400 line-through text-xs md:text-sm">₹{p.mrp || p.price}</td>
                    <td className="p-3 md:p-4 text-right font-bold text-emerald-600">₹{Number(p.price).toFixed(2)}</td>
                    <td className="p-3 md:p-4 text-center space-x-1 md:space-x-2 whitespace-nowrap">
                      <button onClick={() => { addToPrintQueue(p); setShowPrintStudio(true); }} className="p-1 md:p-1.5 bg-indigo-50 text-indigo-600 rounded transition-colors text-xs md:text-base" title="Print Labels">🖨️</button>
                      <button onClick={() => editProduct(p)} className="p-1 md:p-1.5 bg-blue-50 text-blue-600 rounded transition-colors text-xs md:text-base" title="Edit">✏️</button>
                      <button onClick={() => deleteProduct(p.id)} className="p-1 md:p-1.5 bg-red-50 text-red-600 rounded transition-colors text-xs md:text-base" title="Delete">🗑️</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* PRINT STUDIO MODAL */}
      {showPrintStudio && (
        <div className="fixed inset-0 bg-slate-100 z-50 flex flex-col p-2 md:p-8">
          <div className="bg-white flex-1 rounded-2xl shadow-2xl flex flex-col overflow-hidden border border-slate-300 relative animate-fade-in-down">
            
            <div className="flex justify-between items-center p-4 md:p-6 border-b border-slate-200 bg-indigo-50 shrink-0">
              <div>
                <h2 className="text-xl md:text-2xl font-bold text-indigo-900 flex items-center gap-2">🖨️ Label Print Studio</h2>
                <p className="text-indigo-700 text-xs md:text-sm mt-1 hidden sm:block">Design and print barcode stickers.</p>
              </div>
              <button onClick={() => setShowPrintStudio(false)} className="w-8 h-8 md:w-10 md:h-10 flex items-center justify-center bg-white hover:bg-red-500 hover:text-white rounded-full text-slate-600 font-bold shadow-sm">✕</button>
            </div>

            <div className="flex flex-col lg:flex-row flex-1 overflow-hidden">
              
              <div className="w-full lg:w-1/3 border-b lg:border-b-0 lg:border-r border-slate-200 bg-slate-50 flex flex-col overflow-hidden h-[30vh] lg:h-auto shrink-0 lg:shrink">
                <div className="p-3 md:p-4 border-b border-slate-200 shrink-0">
                  <h3 className="font-bold text-slate-700 mb-2 text-xs md:text-sm uppercase tracking-wider">1. Select Products</h3>
                  <div className="relative">
                    <span className="absolute left-3 top-1.5 md:top-2 text-slate-400 text-sm">🔍</span>
                    <input type="text" placeholder="Search to add..." value={search} onChange={(e) => setSearch(e.target.value)} className="w-full pl-8 pr-3 py-1.5 md:py-2 bg-white border border-slate-300 rounded-lg text-sm outline-none focus:ring-2 focus:ring-indigo-500" />
                  </div>
                </div>
                <div className="flex-1 overflow-y-auto p-2 space-y-1">
                  {filteredProducts.map(product => (
                    <div key={product.id} className="flex justify-between items-center p-2 bg-white border border-slate-200 rounded-lg hover:border-indigo-400">
                      <div className="flex-1 min-w-0 pr-2">
                        <p className="font-semibold text-slate-800 text-xs md:text-sm truncate">{product.name}</p>
                        <p className="text-[10px] text-slate-500 font-mono mt-0.5">{product.barcode}</p>
                      </div>
                      <button onClick={() => addToPrintQueue(product)} className="bg-indigo-100 text-indigo-700 w-6 h-6 md:w-8 md:h-8 rounded-md flex items-center justify-center font-bold text-lg leading-none">+</button>
                    </div>
                  ))}
                </div>
              </div>

              <div className="w-full lg:w-2/3 flex flex-col bg-white overflow-hidden">
                <div className="p-3 md:p-4 border-b border-slate-200 bg-slate-50 flex flex-wrap gap-2 items-center justify-between shrink-0">
                  <div className="flex items-center gap-2">
                    <label className="text-xs md:text-sm font-bold text-slate-600 uppercase hidden sm:block">Format:</label>
                    <select value={labelFormat} onChange={(e) => setLabelFormat(e.target.value)} className="bg-white border border-slate-300 text-slate-700 text-xs md:text-sm rounded-lg p-1.5 md:p-2 outline-none">
                      <option value="thermal">Thermal Roll</option>
                      <option value="a4">Standard A4 Sheet</option>
                    </select>
                  </div>
                  <button onClick={handlePrintLabels} disabled={printQueue.length === 0} className="bg-indigo-600 text-white font-bold py-1.5 md:py-2.5 px-4 md:px-6 rounded-lg text-sm md:text-base disabled:opacity-50">
                    🖨️ Print {printQueue.reduce((sum, item) => sum + item.qty, 0)}
                  </button>
                </div>

                <div className="flex flex-col md:flex-row flex-1 overflow-hidden">
                  <div className="w-full md:w-1/2 p-3 md:p-4 overflow-y-auto border-b md:border-b-0 md:border-r border-slate-200 h-[40vh] md:h-auto">
                    <h3 className="font-bold text-slate-700 mb-3 text-xs md:text-sm uppercase tracking-wider">2. Label Design</h3>
                    
                    <div className="space-y-3 mb-4">
                      <div className="flex gap-2">
                        <div className="flex-1"><label className="block text-[10px] font-bold text-slate-500 mb-1">Width (mm)</label><input type="number" value={labelWidth} onChange={e => setLabelWidth(Number(e.target.value))} className="w-full p-1.5 border rounded text-xs" /></div>
                        <div className="flex-1"><label className="block text-[10px] font-bold text-slate-500 mb-1">Height (mm)</label><input type="number" value={labelHeight} onChange={e => setLabelHeight(Number(e.target.value))} className="w-full p-1.5 border rounded text-xs" /></div>
                      </div>
                      <div className="flex gap-2">
                        <div className="flex-1"><label className="block text-[10px] font-bold text-slate-500 mb-1">Grid Columns</label><input type="number" min="1" value={labelColumns} onChange={e => setLabelColumns(Number(e.target.value))} className="w-full p-1.5 border rounded text-xs" /></div>
                        <div className="flex-1"><label className="block text-[10px] font-bold text-slate-500 mb-1">Gap (mm)</label><input type="number" step="0.5" value={colGap} onChange={e => setColGap(Number(e.target.value))} className="w-full p-1.5 border rounded text-xs" /></div>
                      </div>
                    </div>

                    <div className="bg-blue-50 p-3 rounded-xl border border-blue-200 space-y-4">
                      <div>
                        <p className="text-[10px] font-bold text-blue-800 uppercase mb-1 flex justify-between"><span>📝 Title</span><span>{titleFontSize}px</span></p>
                        <input type="range" min="6" max="30" value={titleFontSize} onChange={e => setTitleFontSize(Number(e.target.value))} className="w-full mb-1" />
                        <div className="flex gap-2">
                          <label className="flex-1 text-[9px] text-slate-500">Left: <input type="range" min="0" max={labelWidth} step="0.5" value={titleX} onChange={e => setTitleX(Number(e.target.value))} className="w-full" /></label>
                          <label className="flex-1 text-[9px] text-slate-500">Top: <input type="range" min="0" max={labelHeight} step="0.5" value={titleY} onChange={e => setTitleY(Number(e.target.value))} className="w-full" /></label>
                        </div>
                      </div>
                      <div>
                        <p className="text-[10px] font-bold text-blue-800 uppercase mb-1"><span>🦓 Barcode</span></p>
                        <div className="flex gap-2">
                          <label className="flex-1 text-[9px] text-slate-500">Left: <input type="range" min="0" max={labelWidth} step="0.5" value={barcodeX} onChange={e => setBarcodeX(Number(e.target.value))} className="w-full" /></label>
                          <label className="flex-1 text-[9px] text-slate-500">Top: <input type="range" min="0" max={labelHeight} step="0.5" value={barcodeY} onChange={e => setBarcodeY(Number(e.target.value))} className="w-full" /></label>
                        </div>
                      </div>
                      <div>
                        <p className="text-[10px] font-bold text-blue-800 uppercase mb-1 flex justify-between"><span>💰 Price</span><span>{priceFontSize}px</span></p>
                        <input type="range" min="6" max="30" value={priceFontSize} onChange={e => setPriceFontSize(Number(e.target.value))} className="w-full mb-1" />
                        <div className="flex gap-2">
                          <label className="flex-1 text-[9px] text-slate-500">Left: <input type="range" min="0" max={labelWidth} step="0.5" value={priceX} onChange={e => setPriceX(Number(e.target.value))} className="w-full" /></label>
                          <label className="flex-1 text-[9px] text-slate-500">Top: <input type="range" min="0" max={labelHeight} step="0.5" value={priceY} onChange={e => setPriceY(Number(e.target.value))} className="w-full" /></label>
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="w-full md:w-1/2 flex flex-col bg-slate-100 h-[40vh] md:h-auto">
                    <div className="p-3 border-b border-slate-200 shrink-0">
                       <h3 className="font-bold text-slate-700 text-xs uppercase tracking-wider mb-2">3. Quantities</h3>
                       <div className="max-h-24 overflow-y-auto space-y-1">
                         {printQueue.map(item => (
                           <div key={item.product.id} className="flex justify-between items-center p-1.5 bg-white border rounded text-xs">
                             <span className="font-bold text-slate-800 truncate pr-1">{item.product.name}</span>
                             <div className="flex items-center gap-1 shrink-0">
                               <button onClick={() => updatePrintQty(item.product.id, -1)} className="w-5 h-5 rounded bg-slate-100 font-bold">-</button>
                               <span className="w-4 text-center">{item.qty}</span>
                               <button onClick={() => updatePrintQty(item.product.id, 1)} className="w-5 h-5 rounded bg-slate-100 font-bold">+</button>
                               <button onClick={() => removeFromPrintQueue(item.product.id)} className="ml-1 text-red-500">✕</button>
                             </div>
                           </div>
                         ))}
                       </div>
                    </div>
                    
                    <div className="flex-1 p-2 overflow-y-auto flex justify-center items-start transform scale-75 md:scale-100 origin-top">
                      {printQueue.length > 0 && (
                        <div className="bg-white p-2 shadow-sm" style={{ display: 'grid', gridTemplateColumns: `repeat(${labelColumns}, max-content)`, rowGap: `${rowGap}mm`, columnGap: `${colGap}mm`, justifyContent: 'center' }}>
                          {printQueue.flatMap(item => 
                            Array.from({ length: item.qty }).map((_, i) => (
                              <div key={`${item.product.id}-${i}`} style={{ width: `${labelWidth}mm`, height: `${labelHeight}mm`, position: 'relative', overflow: 'hidden', backgroundColor: 'white', border: '1px dashed #ccc' }}>
                                <div style={{ position: 'absolute', left: `${titleX}mm`, top: `${titleY}mm`, fontSize: `${titleFontSize}px`, fontWeight: 'bold', color: '#000', lineHeight: '1.1', width: `${labelWidth - titleX}mm`, whiteSpace: 'nowrap' }}>{item.product.name}</div>
                                <div style={{ position: 'absolute', left: `${barcodeX}mm`, top: `${barcodeY}mm` }}>
                                  <Barcode value={item.product.barcode} width={barcodeWidth} height={barcodeHeightPx} fontSize={Math.max(6, priceFontSize - 4)} displayValue={true} margin={0} background="transparent" />
                                </div>
                                <div style={{ position: 'absolute', left: `${priceX}mm`, top: `${priceY}mm`, fontSize: `${priceFontSize}px`, fontWeight: 'bold', color: '#000', display: 'flex', gap: '4px' }}>
                                  <span style={{ textDecoration: 'line-through' }}>MRP: ₹{item.product.mrp || item.product.price}</span>
                                  <span>Sale: ₹{item.product.price}</span>
                                </div>
                              </div>
                            ))
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* HIDDEN PRINT */}
      <div className="hidden"><div ref={printRef}><style type="text/css" media="print">{`@page { size: ${labelFormat === 'thermal' ? `${labelWidth}mm ${labelHeight}mm` : 'A4'}; margin: ${labelFormat === 'thermal' ? '0' : '10mm'}; } body { margin: 0; padding: 0; font-family: sans-serif; } * { box-sizing: border-box; }`}</style><div style={labelFormat === 'a4' ? { display: 'grid', gridTemplateColumns: `repeat(${labelColumns}, max-content)`, rowGap: `${rowGap}mm`, columnGap: `${colGap}mm`, justifyContent: 'center' } : {}}>{printQueue.flatMap(item => Array.from({ length: item.qty }).map((_, i) => (<div key={`${item.product.id}-${i}`} style={{ width: `${labelWidth}mm`, height: `${labelHeight}mm`, position: 'relative', overflow: 'hidden', backgroundColor: 'white', pageBreakAfter: labelFormat === 'thermal' ? 'always' : 'auto', border: labelFormat === 'a4' ? '1px dashed #ccc' : 'none' }}><div style={{ position: 'absolute', left: `${titleX}mm`, top: `${titleY}mm`, fontSize: `${titleFontSize}px`, fontWeight: 'bold', color: '#000', lineHeight: '1.1', width: `${labelWidth - titleX}mm`, whiteSpace: 'nowrap' }}>{item.product.name}</div><div style={{ position: 'absolute', left: `${barcodeX}mm`, top: `${barcodeY}mm` }}><Barcode value={item.product.barcode} width={barcodeWidth} height={barcodeHeightPx} fontSize={Math.max(6, priceFontSize - 4)} displayValue={true} margin={0} background="transparent" /></div><div style={{ position: 'absolute', left: `${priceX}mm`, top: `${priceY}mm`, fontSize: `${priceFontSize}px`, fontWeight: 'bold', color: '#000', display: 'flex', gap: '4px' }}><span style={{ textDecoration: 'line-through' }}>MRP: ₹{item.product.mrp || item.product.price}</span><span>Sale: ₹{item.product.price}</span></div></div>)))}</div></div></div>

    </div>
  );
}