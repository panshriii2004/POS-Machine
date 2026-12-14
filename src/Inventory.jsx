import React, { useState, useRef, useEffect, useMemo } from 'react';
import Barcode from 'react-barcode';
import { useReactToPrint } from 'react-to-print';
import * as XLSX from 'xlsx';
import { Html5QrcodeScanner } from 'html5-qrcode';

const PRESET_CATEGORIES = ['Saree', 'Jeans', 'T-Shirt', 'Shirt', 'Kurta', 'Trouser'];
const CATEGORIES = [...PRESET_CATEGORIES, 'Other'];

const BASE_MEASURE_OPTIONS = [
  { value: 'pcs', label: 'pcs' },
  { value: 'meters', label: 'meters' },
  { value: 'weights', label: 'weights' },
  { value: 'packets', label: 'packets' },
  { value: 'box', label: 'box' },
];
const BUILTIN_NORMALIZED_UNITS = new Set(['pcs', 'met', 'pkt', 'box', 'kg', 'gram']);

const CUSTOM_CATEGORIES_KEY = 'pos_custom_categories';
const CUSTOM_MEASURES_KEY = 'pos_custom_measures';
const HIDDEN_CATEGORIES_KEY = 'pos_hidden_categories';
const HIDDEN_MEASURES_KEY = 'pos_hidden_measures';

const loadStoredList = (storageKey) => {
  try {
    const raw = localStorage.getItem(storageKey);
    const parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed)
      ? parsed.map((item) => String(item || '').trim()).filter(Boolean)
      : [];
  } catch {
    return [];
  }
};

const saveStoredList = (storageKey, list) => {
  try {
    localStorage.setItem(storageKey, JSON.stringify(list));
  } catch {}
};

const roundQty = (val) => Math.round((Number(val) || 0) * 1000) / 1000;

const formatStockQty = (val) => {
  const num = roundQty(val);
  return String(num);
};

const formatMeasureUnit = (rawMeasure) => {
  const trimmed = String(rawMeasure || '').trim();
  if (!trimmed) return 'pcs';
  const lower = trimmed.toLowerCase();
  if (lower === 'pcs' || lower === 'pc' || lower === 'piece' || lower === 'pieces') return 'pcs';
  if (lower === 'meters' || lower === 'meter' || lower === 'met' || lower === 'mtr' || lower === 'm') return 'met';
  if (lower === 'packets' || lower === 'packet' || lower === 'pkt' || lower === 'pkts') return 'pkt';
  if (lower === 'box' || lower === 'boxes') return 'box';
  if (lower === 'weights' || lower === 'weight') return 'kg';
  return trimmed;
};

const getMeasureFormState = (storedMeasure, knownCustomMeasures = [], availableOptionValues = null) => {
  const unit = formatMeasureUnit(storedMeasure);
  const lower = unit.toLowerCase();
  const isAllowed = (val) => !availableOptionValues || availableOptionValues.has(val);

  if (lower === 'pcs' && isAllowed('pcs')) return { type: 'pcs', weightUnit: 'kg', custom: '' };
  if (lower === 'met' && isAllowed('meters')) return { type: 'meters', weightUnit: 'kg', custom: '' };
  if (lower === 'pkt' && isAllowed('packets')) return { type: 'packets', weightUnit: 'kg', custom: '' };
  if (lower === 'box' && isAllowed('box')) return { type: 'box', weightUnit: 'kg', custom: '' };
  if ((lower === 'kg' || lower === 'gram' || lower === 'grams' || lower === 'gm') && isAllowed('weights')) {
    return { type: 'weights', weightUnit: lower === 'gm' || lower === 'grams' ? 'gram' : lower, custom: '' };
  }
  const matchedCustom = knownCustomMeasures.find((m) => m.toLowerCase() === lower);
  if (matchedCustom && isAllowed(matchedCustom)) {
    return { type: matchedCustom, weightUnit: 'kg', custom: '' };
  }
  return { type: 'other', weightUnit: 'kg', custom: unit };
};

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
const MEASURE_HEADER_KEYWORDS = ['measure', 'unit', 'uom'];
const BARCODE_HEADER_KEYWORDS = ['barcode', 'ean', 'upc', 'sku', 'item code', 'product code'];

const METADATA_NOISE_REGEX = /(sub\s*total|grand\s*total|\btotal\b|net\s*amount|bill\s*amount|\bremarks\b|\brupees\b|\btax\b|cgst|sgst|igst|\bgst\b|gstin|\buin\b|\bpan\b|\bcin\b|freight|forwarding|rounded\s*off|\bdiscount\b|round\s*off|balance|payable|invoice|bill\s*no|inv\s*no|inv\s*date|invdate|\bdated?\b|\btel\b|\bmob\b|phone|mobile|address|place\s*of\s*supply|reverse\s*charge|gr\/?rr|transport|vehicle\s*no|\bstation\b|party\s*details|description\s*of\s*goods|hsn\/?sac|thank\s*you|terms|debit\s*memo|credit\s*note|bill\s*of\s*supply|tax\s*invoice|cash\s*memo|estimate|challan|\boriginal\b|\bduplicate\b|^to\b|chitranjan\s*cloth)/i;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const unavailableVisionModels = new Set();
const rateLimitedVisionModels = new Map();

const VISION_CANDIDATE_MODELS = [
  'gemini-2.5-flash',
  'gemini-3-flash-preview',
  'gemini-2.5-flash-lite',
  'gemini-3.8-flash',
];

const getActiveVisionModels = () => {
  const now = Date.now();
  return VISION_CANDIDATE_MODELS.filter((model) => {
    if (unavailableVisionModels.has(model)) return false;
    const cooldownUntil = rateLimitedVisionModels.get(model) || 0;
    return now >= cooldownUntil;
  });
};

const getSoonestCooldownMs = () => {
  const now = Date.now();
  let minWait = Infinity;
  for (const model of VISION_CANDIDATE_MODELS) {
    if (unavailableVisionModels.has(model)) continue;
    const until = rateLimitedVisionModels.get(model) || 0;
    if (until > now) {
      minWait = Math.min(minWait, until - now);
    }
  }
  return Number.isFinite(minWait) ? minWait : 0;
};

const parseNumericCell = (val) => {
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  if (val === null || val === undefined) return 0;
  const cleaned = String(val)
    .replace(/,/g, '')
    .replace(/₹|rs\.?|inr/gi, '')
    .replace(/\/?\s*\b(pc|pcs|pieces|nos|units|mtr|meter|met|kg|gm|gram|set|pair|pkt|box)s?\.?\b/gi, '')
    .trim();
  const match = cleaned.match(/-?\d+(\.\d+)?/);
  return match ? parseFloat(match[0]) : 0;
};

const detectUnitFromCell = (val) => {
  const str = String(val || '').toLowerCase();
  if (/\b(mtr|meter|meters|met)\b/.test(str)) return 'met';
  if (/\b(gram|grams|gm)\b/.test(str)) return 'gram';
  if (/\b(kg|kgs)\b/.test(str)) return 'kg';
  if (/\b(pkt|pkts|packet|packets)\b/.test(str)) return 'pkt';
  if (/\b(box|boxes)\b/.test(str)) return 'box';
  return 'pcs';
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

const matchCategory = (rawCat, fallbackName = '', availablePresets = PRESET_CATEGORIES) => {
  if (!rawCat) return inferCategoryFromName(fallbackName);
  const trimmed = String(rawCat).trim();
  if (!trimmed) return inferCategoryFromName(fallbackName);
  const normalized = trimmed.toLowerCase();
  const found = availablePresets.find((c) => c.toLowerCase() === normalized);
  return found || trimmed;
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

const parseExcelRowsToItems = (rows2D, existingProducts = [], availablePresets = PRESET_CATEGORIES) => {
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
    const measureCol = findColumnIndex(headers, MEASURE_HEADER_KEYWORDS);
    const barcodeCol = findColumnIndex(headers, BARCODE_HEADER_KEYWORDS);

    for (let i = headerRowIdx + 1; i < nonEmptyRows.length; i++) {
      const row = nonEmptyRows[i];
      const rawName = nameCol !== -1 ? String(row[nameCol] || '').trim() : '';
      if (!rawName || METADATA_NOISE_REGEX.test(rawName)) continue;
      if (/^\d+(\.\d+)?$/.test(rawName)) continue;

      const qtyVal = qtyCol !== -1 ? Math.max(0, roundQty(parseNumericCell(row[qtyCol]))) : 0;
      const purchaseVal = purchaseCol !== -1 ? Math.max(0, parseNumericCell(row[purchaseCol])) : 0;
      const saleVal = saleCol !== -1 ? Math.max(0, parseNumericCell(row[saleCol])) : 0;
      const mrpVal = mrpCol !== -1 ? Math.max(0, parseNumericCell(row[mrpCol])) : 0;
      const measureVal =
        measureCol !== -1 && String(row[measureCol] || '').trim()
          ? formatMeasureUnit(row[measureCol])
          : qtyCol !== -1
          ? detectUnitFromCell(row[qtyCol])
          : 'pcs';

      let barcodeVal = barcodeCol !== -1 ? String(row[barcodeCol] || '').trim() : '';
      if (!barcodeVal || usedBarcodes.has(barcodeVal)) {
        barcodeVal = generateUniqueBarcode(usedBarcodes, i);
      } else {
        usedBarcodes.add(barcodeVal);
      }

      extracted.push({
        tempId: `${Date.now()}_${i}`,
        name: rawName,
        category:
          categoryCol !== -1
            ? matchCategory(row[categoryCol], rawName, availablePresets)
            : inferCategoryFromName(rawName),
        measure: measureVal,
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
      let detectedMeasure = 'pcs';

      row.forEach((cell, colIdx) => {
        const str = String(cell || '').trim();
        if (!str) return;
        if (colIdx === 0 && /^\d{1,3}\.?$/.test(str)) return;
        const num = parseNumericCell(str);
        const hasLetters = /[a-zA-Z\u0900-\u097F]/.test(str);
        const isUnitNumber = /^\d+(\.\d+)?\s*\/?\s*(pc|pcs|pieces|nos|units|mtr|meter|met|kg|gm|gram|set|pair|pkt|box)s?\.?$/i.test(str);

        if (!hasLetters || isUnitNumber) {
          if (numCells.length === 0 && isUnitNumber) {
            detectedMeasure = detectUnitFromCell(str);
          }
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
        qtyVal = Math.max(0, roundQty(numCells[0]));
      } else if (numCells.length >= 2) {
        qtyVal = Math.max(0, roundQty(numCells[0]));
        purchaseVal = Math.max(0, numCells[1]);
      }

      extracted.push({
        tempId: `${Date.now()}_${i}`,
        name: rawName,
        category: inferCategoryFromName(rawName),
        measure: detectedMeasure,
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

// --- AI VISION IMAGE TO EXCEL CONVERSION HELPERS ---

const getExcelColumnLetter = (colIndex) => {
  let label = '';
  let n = colIndex;
  while (n >= 0) {
    label = String.fromCharCode((n % 26) + 65) + label;
    n = Math.floor(n / 26) - 1;
  }
  return label;
};

const prepareVisionImagePayload = (file) =>
  new Promise((resolve, reject) => {
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);

    img.onload = () => {
      try {
        const maxDim = 1600;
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

        const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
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
      reject(new Error(`Failed to load image: ${file.name}`));
    };

    img.src = objectUrl;
  });

const convertBatchViaGeminiVision = async (imagePayloads, apiKey, onStatusUpdate) => {
  let activeModels = getActiveVisionModels();
  if (activeModels.length === 0) {
    const waitMs = Math.min(getSoonestCooldownMs(), 20000);
    if (waitMs > 0) {
      if (onStatusUpdate) {
        onStatusUpdate(`AI rate limit reached — waiting ${Math.ceil(waitMs / 1000)}s before retrying...`);
      }
      await sleep(waitMs + 500);
      activeModels = getActiveVisionModels();
    }
  }

  if (activeModels.length === 0) {
    throw new Error('Gemini API rate limit reached (429). Please wait 30 seconds and try again.');
  }

  const prompt =
    `Convert the product line-item tables across ${imagePayloads.length > 1 ? `all ${imagePayloads.length} attached purchase bill/invoice images` : 'this purchase bill/invoice image'} into a single combined JSON array. ` +
    'Extract ONLY the purchased product rows in order (exclude shop headers, party details, invoice numbers, dates, HSN codes, tax/CGST/SGST/freight lines, and grand totals). ' +
    'Return a JSON array of objects with exact keys: "name" (string, clean product name without serial number or unit), "qty" (number, quantity), "unit" (string, unit like "pcs", "met", "kg", "gram", "pkt", or "box"), "purchasePrice" (number, per-unit purchase rate/price), "amount" (number, row total amount).';

  const parts = [
    { text: prompt },
    ...imagePayloads.map((p) => ({
      inline_data: { mime_type: p.mimeType, data: p.base64Data },
    })),
  ];

  let payload = null;
  let lastErrorMsg = 'Gemini AI Vision request failed.';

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
      lastErrorMsg = `Model ${modelName} unavailable.`;
      continue;
    }

    if (response.status === 429) {
      rateLimitedVisionModels.set(modelName, Date.now() + 60000);
      lastErrorMsg = 'Gemini API quota/rate limit reached (429).';
      continue;
    }

    if (response.status === 400 || response.status === 401 || response.status === 403) {
      VISION_CANDIDATE_MODELS.forEach((m) => rateLimitedVisionModels.set(m, Date.now() + 300000));
      throw new Error('Invalid or unauthorized Gemini API Key. Click the 🔑 button to update your key.');
    }

    if (response.status === 503) {
      lastErrorMsg = 'Gemini Vision service temporarily busy (503).';
      await sleep(1500);
      continue;
    }

    lastErrorMsg = `Gemini Vision error (${response.status}).`;
  }

  if (!payload) {
    throw new Error(lastErrorMsg);
  }

  const rawText = payload?.candidates?.[0]?.content?.parts?.[0]?.text || '[]';
  const parsed = JSON.parse(rawText);
  if (!Array.isArray(parsed) || parsed.length === 0) return null;

  const excelRows = [['Product Name', 'Quantity', 'Measure', 'Purchase Price', 'Sale Price', 'MRP', 'Amount']];
  parsed.forEach((row) => {
    const pName = String(row?.name || '').trim();
    const pQty = Math.max(0, roundQty(Number(row?.qty) || 0));
    const pUnit = formatMeasureUnit(row?.unit || 'pcs');
    const pRate = Math.max(0, Number(row?.purchasePrice) || 0);
    const pAmt = Number(row?.amount) > 0 ? Number(row.amount) : Math.round(pQty * pRate * 100) / 100;
    if (pName && (pQty > 0 || pRate > 0)) {
      excelRows.push([pName, pQty, pUnit, pRate, '', '', pAmt]);
    }
  });

  return excelRows.length > 1 ? excelRows : null;
};

export default function Inventory({ products = [], setProducts, storeDetails, isSidebarHidden, showSidebar }) {
  const [search, setSearch] = useState('');
  
  const [stockFilter, setStockFilter] = useState('all'); 
  const [categoryFilter, setCategoryFilter] = useState('all');

  // Persisted custom & deleted dropdown items
  const [savedCustomCategories, setSavedCustomCategories] = useState(() => loadStoredList(CUSTOM_CATEGORIES_KEY));
  const [savedCustomMeasures, setSavedCustomMeasures] = useState(() => loadStoredList(CUSTOM_MEASURES_KEY));
  const [hiddenCategories, setHiddenCategories] = useState(() => loadStoredList(HIDDEN_CATEGORIES_KEY));
  const [hiddenMeasures, setHiddenMeasures] = useState(() => loadStoredList(HIDDEN_MEASURES_KEY));

  // Dropdown open states for custom Category & Measure selectors (with ✕ delete buttons)
  const [isCategoryDropdownOpen, setIsCategoryDropdownOpen] = useState(false);
  const [isMeasureDropdownOpen, setIsMeasureDropdownOpen] = useState(false);

  const hiddenCategorySet = useMemo(
    () => new Set(hiddenCategories.map((c) => c.toLowerCase())),
    [hiddenCategories]
  );

  const hiddenMeasureSet = useMemo(
    () => new Set(hiddenMeasures.map((m) => m.toLowerCase())),
    [hiddenMeasures]
  );

  // Merge preset + saved + existing product categories (excluding deleted ones)
  const namedCategories = useMemo(() => {
    const seen = new Set();
    const result = [];
    const addUnique = (val) => {
      const clean = String(val || '').trim();
      if (!clean || clean.toLowerCase() === 'other') return;
      const key = clean.toLowerCase();
      if (hiddenCategorySet.has(key)) return;
      if (!seen.has(key)) {
        seen.add(key);
        result.push(clean);
      }
    };
    PRESET_CATEGORIES.forEach(addUnique);
    savedCustomCategories.forEach(addUnique);
    products.forEach((p) => addUnique(p.category));
    return result;
  }, [savedCustomCategories, products, hiddenCategorySet]);

  // Dropdown list for Add/Edit Form & Import Modal (always ends with 'Other')
  const categories = useMemo(() => [...namedCategories, 'Other'], [namedCategories]);

  // Merge saved custom measures + any non-builtin units already on products (excluding deleted ones)
  const customMeasureList = useMemo(() => {
    const seen = new Set();
    const result = [];
    const addUnique = (val) => {
      const clean = formatMeasureUnit(val);
      if (!clean) return;
      const key = clean.toLowerCase();
      if (BUILTIN_NORMALIZED_UNITS.has(key) || key === 'other' || hiddenMeasureSet.has(key)) return;
      if (!seen.has(key)) {
        seen.add(key);
        result.push(clean);
      }
    };
    savedCustomMeasures.forEach(addUnique);
    products.forEach((p) => addUnique(p.measure));
    return result;
  }, [savedCustomMeasures, products, hiddenMeasureSet]);

  // Dropdown options for Measure (built-ins + saved custom measures + 'other (custom)')
  const measureOptions = useMemo(() => {
    const visibleBase = BASE_MEASURE_OPTIONS.filter(
      (opt) => !hiddenMeasureSet.has(opt.value.toLowerCase())
    );
    return [
      ...visibleBase,
      ...customMeasureList.map((u) => ({ value: u, label: u })),
      { value: 'other', label: 'other (custom)' },
    ];
  }, [customMeasureList, hiddenMeasureSet]);

  const registerCustomCategory = (rawCat) => {
    const clean = String(rawCat || '').trim();
    if (!clean || clean.toLowerCase() === 'other') return clean;
    const lower = clean.toLowerCase();

    if (hiddenCategorySet.has(lower)) {
      setHiddenCategories((prev) => {
        const updated = prev.filter((c) => c.toLowerCase() !== lower);
        saveStoredList(HIDDEN_CATEGORIES_KEY, updated);
        return updated;
      });
    }

    const existing = namedCategories.find((c) => c.toLowerCase() === lower);
    if (existing) return existing;

    if (!PRESET_CATEGORIES.some((c) => c.toLowerCase() === lower)) {
      setSavedCustomCategories((prev) => {
        if (prev.some((c) => c.toLowerCase() === lower)) return prev;
        const updated = [...prev, clean];
        saveStoredList(CUSTOM_CATEGORIES_KEY, updated);
        return updated;
      });
    }
    return clean;
  };

  const registerCustomMeasure = (rawMeasure) => {
    const clean = formatMeasureUnit(rawMeasure);
    const lower = clean.toLowerCase();
    if (!clean || lower === 'other') return clean;

    // Un-hide if a built-in option was previously deleted
    const matchingBase = BASE_MEASURE_OPTIONS.find(
      (opt) =>
        opt.value.toLowerCase() === lower ||
        formatMeasureUnit(opt.value).toLowerCase() === lower
    );
    if (matchingBase) {
      const baseLower = matchingBase.value.toLowerCase();
      if (hiddenMeasureSet.has(baseLower)) {
        setHiddenMeasures((prev) => {
          const updated = prev.filter((m) => m.toLowerCase() !== baseLower);
          saveStoredList(HIDDEN_MEASURES_KEY, updated);
          return updated;
        });
      }
      return clean;
    }

    if (BUILTIN_NORMALIZED_UNITS.has(lower)) return clean;

    if (hiddenMeasureSet.has(lower)) {
      setHiddenMeasures((prev) => {
        const updated = prev.filter((m) => m.toLowerCase() !== lower);
        saveStoredList(HIDDEN_MEASURES_KEY, updated);
        return updated;
      });
    }

    const existing = customMeasureList.find((m) => m.toLowerCase() === lower);
    if (existing) return existing;

    setSavedCustomMeasures((prev) => {
      if (prev.some((m) => m.toLowerCase() === lower)) return prev;
      const updated = [...prev, clean];
      saveStoredList(CUSTOM_MEASURES_KEY, updated);
      return updated;
    });
    return clean;
  };

  const handleDeleteCategoryOption = (e, catToDelete) => {
    e.preventDefault();
    e.stopPropagation();
    const lower = String(catToDelete || '').trim().toLowerCase();
    if (!lower || lower === 'other') return;

    setSavedCustomCategories((prev) => {
      const updated = prev.filter((c) => c.toLowerCase() !== lower);
      saveStoredList(CUSTOM_CATEGORIES_KEY, updated);
      return updated;
    });

    setHiddenCategories((prev) => {
      if (prev.some((c) => c.toLowerCase() === lower)) return prev;
      const updated = [...prev, catToDelete];
      saveStoredList(HIDDEN_CATEGORIES_KEY, updated);
      return updated;
    });

    if (category.toLowerCase() === lower) {
      const remaining = namedCategories.filter((c) => c.toLowerCase() !== lower);
      setCategory(remaining[0] || 'Other');
      setCustomCategory('');
    }
    if (categoryFilter.toLowerCase() === lower) {
      setCategoryFilter('all');
    }
  };

  const handleDeleteMeasureOption = (e, measureValueToDelete) => {
    e.preventDefault();
    e.stopPropagation();
    const lower = String(measureValueToDelete || '').trim().toLowerCase();
    if (!lower || lower === 'other') return;

    setSavedCustomMeasures((prev) => {
      const updated = prev.filter((m) => m.toLowerCase() !== lower);
      saveStoredList(CUSTOM_MEASURES_KEY, updated);
      return updated;
    });

    setHiddenMeasures((prev) => {
      if (prev.some((m) => m.toLowerCase() === lower)) return prev;
      const updated = [...prev, measureValueToDelete];
      saveStoredList(HIDDEN_MEASURES_KEY, updated);
      return updated;
    });

    if (measureType.toLowerCase() === lower) {
      const remaining = measureOptions.filter(
        (opt) => opt.value !== 'other' && opt.value.toLowerCase() !== lower
      );
      setMeasureType(remaining[0]?.value || 'other');
      setCustomMeasure('');
    }
  };
  
  const [isEditing, setIsEditing] = useState(false);
  const [editId, setEditId] = useState(null);
  const [name, setName] = useState('');
  const [category, setCategory] = useState('Saree'); 
  const [customCategory, setCustomCategory] = useState('');
  const [measureType, setMeasureType] = useState('pcs');
  const [weightUnit, setWeightUnit] = useState('kg');
  const [customMeasure, setCustomMeasure] = useState('');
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
  const categoryDropdownRef = useRef(null);
  const measureDropdownRef = useRef(null);
  const customCategoryRef = useRef(null);
  const customMeasureRef = useRef(null);
  const mrpRef = useRef(null);
  const purchaseRef = useRef(null);
  const priceRef = useRef(null);
  const stockRef = useRef(null);
  const barcodeInputRef = useRef(null);
  const submitBtnRef = useRef(null);
  const fileImportRef = useRef(null); 
  const imageToExcelRef = useRef(null); 

  // Close Category / Measure dropdowns when clicking outside or pressing Escape
  useEffect(() => {
    const handleOutsideClick = (event) => {
      if (
        categoryDropdownRef.current &&
        !categoryDropdownRef.current.contains(event.target)
      ) {
        setIsCategoryDropdownOpen(false);
      }
      if (
        measureDropdownRef.current &&
        !measureDropdownRef.current.contains(event.target)
      ) {
        setIsMeasureDropdownOpen(false);
      }
    };

    const handleEscKey = (event) => {
      if (event.key === 'Escape') {
        setIsCategoryDropdownOpen(false);
        setIsMeasureDropdownOpen(false);
      }
    };

    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleEscKey);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleEscKey);
    };
  }, []);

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

  const resolveFormMeasure = () => {
    if (measureType === 'pcs') return 'pcs';
    if (measureType === 'meters') return 'met';
    if (measureType === 'packets') return 'pkt';
    if (measureType === 'box') return 'box';
    if (measureType === 'weights') return formatMeasureUnit(weightUnit || 'kg');
    if (measureType === 'other') return formatMeasureUnit(customMeasure || 'pcs');
    return formatMeasureUnit(measureType);
  };

  const activeMeasureUnit = resolveFormMeasure();
  const hasMeasureSubInput = measureType === 'weights' || measureType === 'other';
  const activeMeasureLabel =
    measureOptions.find((opt) => opt.value === measureType)?.label || measureType;

  const filteredProducts = products.filter(p => {
    const currentStock = roundQty(p.stock);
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
        parsedItems = parseExcelRowsToItems(rows2D, products, namedCategories);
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
      'Enter your Gemini API Key for AI Image-to-Excel bill conversion:',
      currentKey
    );
    if (entered === null) return;
    const trimmed = entered.trim();
    if (trimmed) {
      localStorage.setItem('gemini_api_key', trimmed);
      rateLimitedVisionModels.clear();
      unavailableVisionModels.clear();
      alert('✅ Gemini AI API key saved!');
      return trimmed;
    } else {
      localStorage.removeItem('gemini_api_key');
      alert('Gemini API key removed.');
      return '';
    }
  };

  const handleImageToExcel = async (e) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;

    let visionKey =
      (typeof import.meta !== 'undefined' && import.meta.env?.VITE_GEMINI_API_KEY) ||
      localStorage.getItem('gemini_api_key') ||
      '';

    if (!visionKey) {
      const enteredKey = handleConfigureVisionKey();
      if (!enteredKey) {
        e.target.value = null;
        return;
      }
      visionKey = enteredKey;
    }

    setIsConvertingImage(true);
    const combinedRows = [['Product Name', 'Quantity', 'Measure', 'Purchase Price', 'Sale Price', 'MRP', 'Amount']];
    let processedCount = 0;
    const failedFiles = [];

    try {
      const BATCH_SIZE = 4;
      for (let start = 0; start < files.length; start += BATCH_SIZE) {
        const batch = files.slice(start, start + BATCH_SIZE);
        if (start > 0) await sleep(2000);

        setConversionStage(
          files.length > 1
            ? `AI scanning images ${start + 1}–${start + batch.length} of ${files.length}...`
            : `AI converting ${batch[0].name} to Excel...`
        );

        const payloads = await Promise.all(batch.map((f) => prepareVisionImagePayload(f)));
        const batchRows = await convertBatchViaGeminiVision(payloads, visionKey, setConversionStage);

        if (batchRows && batchRows.length > 1) {
          combinedRows.push(...batchRows.slice(1));
          processedCount += batch.length;
        } else {
          failedFiles.push(...batch.map((f) => f.name));
        }
      }

      if (combinedRows.length <= 1) {
        alert('❌ AI could not detect any product rows from the selected bill image(s). Try a clearer photo.');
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
      console.error('AI Image to Excel conversion failed:', error);
      alert(`❌ AI Conversion failed: ${error?.message || 'Please check your Gemini API key and try again.'}`);
    } finally {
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
      const colCount = prev.rows[0]?.length || 7;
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

    const parsedItems = parseExcelRowsToItems(excelPreviewData.rows, products, namedCategories);
    const validRows = parsedItems.filter((item) => String(item.name || '').trim() !== '');

    if (validRows.length === 0) {
      alert('Please keep at least one row with a valid Product Name before adding to inventory.');
      return;
    }

    const usedBarcodes = new Set(
      (products || []).map((p) => String(p.barcode || '').trim()).filter(Boolean)
    );

    const readyProducts = validRows.map((item, idx) => {
      const parsedStock = Math.max(0, roundQty(item.stock));
      const parsedPurchase = Math.max(0, parseFloat(item.purchasePrice) || 0);
      const parsedSale = Math.max(0, parseFloat(item.price) || 0);
      const parsedMrp = Math.max(0, parseFloat(item.mrp) || parsedSale);
      const finalCategory = registerCustomCategory(item.category || inferCategoryFromName(item.name)) || 'Other';
      const finalMeasure = registerCustomMeasure(item.measure || 'pcs');

      let finalBarcode = String(item.barcode || '').trim();
      if (!finalBarcode || usedBarcodes.has(finalBarcode)) {
        finalBarcode = generateUniqueBarcode(usedBarcodes, idx + 1);
      } else {
        usedBarcodes.add(finalBarcode);
      }

      return {
        id: Date.now() + idx,
        name: String(item.name).trim(),
        category: finalCategory,
        measure: finalMeasure,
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
        measure: 'pcs',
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
      const parsedStock = Math.max(0, roundQty(item.stock));
      const parsedPurchase = Math.max(0, parseFloat(item.purchasePrice) || 0);
      const parsedSale = Math.max(0, parseFloat(item.price) || 0);
      const parsedMrp = Math.max(0, parseFloat(item.mrp) || parsedSale);
      const finalCategory = registerCustomCategory(item.category) || 'Other';
      const finalMeasure = registerCustomMeasure(item.measure || 'pcs');

      let finalBarcode = String(item.barcode || '').trim();
      if (!finalBarcode || usedBarcodes.has(finalBarcode)) {
        finalBarcode = generateUniqueBarcode(usedBarcodes, idx + 1);
      } else {
        usedBarcodes.add(finalBarcode);
      }

      return {
        id: Date.now() + idx,
        name: String(item.name).trim(),
        category: finalCategory,
        measure: finalMeasure,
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
    if (category === 'Other' && !customCategory.trim()) {
      alert("Please enter your custom category.");
      customCategoryRef.current?.focus();
      return;
    }
    if (measureType === 'other' && !customMeasure.trim()) {
      alert("Please enter your custom measure unit.");
      customMeasureRef.current?.focus();
      return;
    }

    const parsedPrice = parseFloat(price) || 0;
    const parsedMrp = parseFloat(mrp) || parsedPrice;
    const parsedPurchase = parseFloat(purchasePrice) || 0;
    const parsedStock = Math.max(0, roundQty(stock));
    const trimmedBarcode = barcodeStr.trim();

    const resolvedCategory =
      category === 'Other' ? registerCustomCategory(customCategory) : category;
    const resolvedMeasure =
      measureType === 'other' ? registerCustomMeasure(customMeasure) : resolveFormMeasure();

    const productData = {
      id: editId || Date.now(),
      name: name.trim(),
      category: resolvedCategory,
      measure: resolvedMeasure,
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
    const allowedMeasureSet = new Set(measureOptions.map((opt) => opt.value));
    const mState = getMeasureFormState(p.measure, customMeasureList, allowedMeasureSet);
    const storedCat = String(p.category || '').trim();
    const matchedCategory = namedCategories.find(
      (cat) => cat.toLowerCase() === storedCat.toLowerCase()
    );

    setIsEditing(true);
    setEditId(p.id);
    setName(p.name); 

    if (matchedCategory) {
      setCategory(matchedCategory);
      setCustomCategory('');
    } else if (storedCat && storedCat.toLowerCase() !== 'other') {
      setCategory('Other');
      setCustomCategory(storedCat);
    } else {
      setCategory('Other');
      setCustomCategory('');
    }

    setMeasureType(mState.type);
    setWeightUnit(mState.weightUnit);
    setCustomMeasure(mState.custom);
    setPrice(p.price);
    setMrp(p.mrp || p.price);
    setPurchasePrice(p.purchasePrice || '');
    setStock(roundQty(p.stock));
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
    const firstMeasure = measureOptions.find((opt) => opt.value !== 'other')?.value || 'other';
    setIsEditing(false);
    setEditId(null);
    setName('');
    setCategory(namedCategories[0] || 'Other');
    setCustomCategory('');
    setMeasureType(firstMeasure);
    setWeightUnit('kg');
    setCustomMeasure('');
    setPrice('');
    setMrp('');
    setPurchasePrice('');
    setStock('');
    setBarcodeStr('');
    setIsCategoryDropdownOpen(false);
    setIsMeasureDropdownOpen(false);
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

  const getExcelColumnWidthClass = (colIdx) => {
    if (colIdx === 0) return 'min-w-[190px] sm:min-w-[240px]';
    if (colIdx === 1 || colIdx === 2) return 'min-w-[85px]';
    return 'min-w-[115px]';
  };

  return (
    <div className="p-4 pt-16 md:p-6 min-h-screen flex flex-col gap-6 overflow-y-auto bg-slate-50 font-sans w-full relative">
      
      {/* SINGLE / MULTI-IMAGE -> COMBINED EXCEL PREVIEW MODAL */}
      {excelPreviewData && (
        <div className="fixed inset-0 bg-slate-900/75 z-[60] flex items-center justify-center p-2 sm:p-4 md:p-6 backdrop-blur-sm">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-5xl max-h-[92dvh] flex flex-col overflow-hidden min-w-0">
            <div className="flex flex-wrap justify-between items-center gap-2 p-3 sm:p-4 md:p-5 border-b border-slate-200 bg-emerald-50/70 shrink-0">
              <div className="flex-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="bg-emerald-600 text-white text-[10px] font-bold px-2 py-0.5 rounded uppercase tracking-wider shrink-0">
                    XLSX Preview
                  </span>
                  <input
                    type="text"
                    value={excelPreviewData.fileName}
                    onChange={(e) =>
                      setExcelPreviewData((prev) => (prev ? { ...prev, fileName: e.target.value } : prev))
                    }
                    className="text-sm sm:text-base md:text-lg font-bold text-slate-800 bg-white border border-emerald-300 rounded-lg px-2.5 py-0.5 outline-none focus:ring-2 focus:ring-emerald-500 min-w-0 max-w-full"
                    title="Edit Excel file name before downloading"
                  />
                </div>
                <p className="text-xs md:text-sm text-slate-600 mt-1">
                  {excelPreviewData.totalSelected > 1
                    ? `Merged ${excelPreviewData.sourceCount} of ${excelPreviewData.totalSelected} images`
                    : 'Converted from 1 image'}{' '}
                  • <span className="font-semibold">{Math.max(0, excelPreviewData.rows.length - 1)} rows</span>. Fill <span className="font-semibold text-emerald-700">Sale Price</span> &amp; <span className="font-semibold text-blue-700">MRP</span>, then download or add to stock.
                  {excelPreviewData.failedFiles?.length > 0 && (
                    <span className="text-amber-700 font-semibold ml-1">
                      (Skipped: {excelPreviewData.failedFiles.join(', ')})
                    </span>
                  )}
                </p>
                <p className="sm:hidden text-[11px] font-semibold text-emerald-700 mt-1">
                  ← Swipe table sideways to edit Sale Price &amp; MRP →
                </p>
              </div>
              <button
                type="button"
                onClick={() => setExcelPreviewData(null)}
                className="w-8 h-8 flex items-center justify-center bg-white hover:bg-red-500 hover:text-white rounded-full text-slate-600 font-bold border border-slate-200 transition-colors shrink-0"
                title="Close Preview"
              >
                ✕
              </button>
            </div>

            <div
              className="flex-1 min-h-0 min-w-0 w-full overflow-x-auto overflow-y-auto overscroll-contain touch-pan-x touch-pan-y p-2 sm:p-4 bg-slate-100/70"
              style={{ WebkitOverflowScrolling: 'touch' }}
            >
              <table className="w-max min-w-full text-left border-collapse bg-white border border-slate-300 shadow-xs">
                <thead className="sticky top-0 z-20">
                  <tr className="bg-slate-200 text-slate-600 text-[11px] font-bold border-b border-slate-300">
                    <th className="sticky left-0 z-30 w-10 min-w-[40px] p-2 text-center border-r border-slate-300 bg-slate-200">#</th>
                    {(excelPreviewData.rows[0] || []).map((_, colIdx) => (
                      <th
                        key={colIdx}
                        className={`p-2 text-center border-r border-slate-300 font-mono bg-slate-200 ${getExcelColumnWidthClass(colIdx)}`}
                      >
                        {getExcelColumnLetter(colIdx)}
                      </th>
                    ))}
                    <th className="w-10 min-w-[40px] p-2 text-center bg-slate-200"></th>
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
                        <td className="sticky left-0 z-10 p-2 text-center text-xs font-mono text-slate-500 bg-slate-100 border-r border-slate-300 select-none">
                          {rowIdx + 1}
                        </td>
                        {row.map((cellVal, colIdx) => {
                          const headerLabel = String(excelPreviewData.rows[0]?.[colIdx] || '').toLowerCase();
                          const isSaleCol = !isHeaderRow && headerLabel.includes('sale');
                          const isMrpCol = !isHeaderRow && headerLabel.includes('mrp');
                          const isMeasureCol = !isHeaderRow && headerLabel.includes('measure');
                          const isNumericCol = !isHeaderRow && colIdx > 0 && !isMeasureCol;

                          return (
                            <td
                              key={colIdx}
                              className={`p-0 border-r border-slate-200 ${getExcelColumnWidthClass(colIdx)} ${
                                isSaleCol
                                  ? 'bg-emerald-50/60'
                                  : isMrpCol
                                  ? 'bg-blue-50/60'
                                  : ''
                              }`}
                            >
                              <input
                                type="text"
                                inputMode={isNumericCol ? 'decimal' : 'text'}
                                data-excel-cell={`${rowIdx}-${colIdx}`}
                                value={cellVal}
                                placeholder={isSaleCol || isMrpCol ? '0' : ''}
                                onKeyDown={(e) => handleExcelCellKeyDown(e, rowIdx, colIdx)}
                                onChange={(e) => updateExcelPreviewCell(rowIdx, colIdx, e.target.value)}
                                className={`w-full px-2.5 py-2.5 bg-transparent outline-none focus:bg-blue-50/70 focus:ring-2 focus:ring-inset focus:ring-emerald-500 text-sm ${
                                  isHeaderRow
                                    ? 'font-bold text-emerald-900'
                                    : isSaleCol
                                    ? 'text-right font-mono font-bold text-emerald-700'
                                    : isMrpCol
                                    ? 'text-right font-mono font-semibold text-blue-700'
                                    : isMeasureCol
                                    ? 'text-center font-semibold text-slate-700'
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
                              className="w-7 h-7 inline-flex items-center justify-center rounded hover:bg-red-100 text-slate-400 hover:text-red-600 text-xs font-bold transition-colors"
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

            <div className="p-3 sm:p-4 border-t border-slate-200 bg-slate-50 flex flex-wrap justify-between items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={addExcelPreviewRow}
                className="px-3.5 py-2 bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 font-bold rounded-xl text-xs sm:text-sm"
              >
                + Add Row
              </button>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setExcelPreviewData(null)}
                  className="px-3.5 py-2 bg-slate-200 hover:bg-slate-300 text-slate-700 font-bold rounded-xl text-xs sm:text-sm"
                >
                  Close
                </button>
                <button
                  type="button"
                  onClick={handleDownloadPreviewedExcel}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl text-xs sm:text-sm shadow-sm flex items-center gap-1.5"
                >
                  📥 Download (.xlsx)
                </button>
                <button
                  type="button"
                  onClick={handleAddPreviewedExcelToInventory}
                  className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-xl text-xs sm:text-sm shadow-sm flex items-center gap-1.5"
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
        <div className="fixed inset-0 bg-slate-900/75 z-[60] flex items-center justify-center p-2 sm:p-4 md:p-6 backdrop-blur-sm">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-4xl max-h-[92dvh] flex flex-col overflow-hidden min-w-0">
            <div className="flex flex-wrap justify-between items-center gap-2 p-3 sm:p-4 md:p-5 border-b border-slate-200 bg-slate-50 shrink-0">
              <div className="flex-1 min-w-0">
                <h2 className="text-base sm:text-lg md:text-xl font-bold text-slate-800">
                  Review Extracted Items ({importPreviewItems.length})
                </h2>
                <p className="text-xs md:text-sm text-slate-500 mt-0.5">
                  Source: <span className="font-semibold text-slate-700">{importSourceLabel}</span> — Enter Sale Price &amp; MRP before importing.
                </p>
                <p className="sm:hidden text-[11px] font-semibold text-blue-700 mt-1">
                  ← Swipe table sideways to fill Sale Price &amp; MRP →
                </p>
              </div>
              <button
                type="button"
                onClick={() => setImportPreviewItems([])}
                className="w-8 h-8 flex items-center justify-center bg-slate-200 hover:bg-red-500 hover:text-white rounded-full text-slate-600 font-bold transition-colors shrink-0"
              >
                ✕
              </button>
            </div>

            <div
              className="flex-1 min-h-0 min-w-0 w-full overflow-x-auto overflow-y-auto overscroll-contain touch-pan-x touch-pan-y p-2 sm:p-4"
              style={{ WebkitOverflowScrolling: 'touch' }}
            >
              <datalist id="inventory-measure-suggestions">
                <option value="pcs" />
                <option value="met" />
                <option value="kg" />
                <option value="gram" />
                <option value="pkt" />
                <option value="box" />
                {customMeasureList.map((u) => (
                  <option key={u} value={u} />
                ))}
              </datalist>

              <table className="w-max min-w-full text-left border-collapse">
                <thead className="bg-slate-100 text-slate-600 uppercase text-[10px] tracking-wider sticky top-0 z-10">
                  <tr>
                    <th className="p-2.5 font-bold min-w-[180px]">Product Name *</th>
                    <th className="p-2.5 font-bold min-w-[85px] text-center">Qty (Stock)</th>
                    <th className="p-2.5 font-bold min-w-[95px] text-center">Measure</th>
                    <th className="p-2.5 font-bold min-w-[110px] text-right text-amber-700">Purchase (₹)</th>
                    <th className="p-2.5 font-bold min-w-[115px] text-right text-emerald-700">Sale Price (₹)</th>
                    <th className="p-2.5 font-bold min-w-[105px] text-right">MRP (₹)</th>
                    <th className="p-2.5 font-bold min-w-[140px]">Category</th>
                    <th className="p-2.5 font-bold w-12 text-center">Remove</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {importPreviewItems.map((item) => {
                    const matchedCat = namedCategories.find(
                      (c) => c.toLowerCase() === String(item.category || '').trim().toLowerCase()
                    );
                    const selectVal = matchedCat || 'Other';
                    return (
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
                            inputMode="decimal"
                            min="0"
                            step="any"
                            value={item.stock}
                            onChange={(e) => updatePreviewItem(item.tempId, 'stock', e.target.value)}
                            className="w-full p-1.5 border border-blue-300 bg-blue-50/60 rounded-lg text-sm font-bold text-center text-blue-800 outline-none focus:ring-2 focus:ring-blue-500"
                          />
                        </td>
                        <td className="p-2">
                          <input
                            type="text"
                            list="inventory-measure-suggestions"
                            value={item.measure || 'pcs'}
                            onChange={(e) => updatePreviewItem(item.tempId, 'measure', e.target.value)}
                            placeholder="pcs"
                            className="w-full p-1.5 border border-slate-300 rounded-lg text-xs font-bold text-center text-slate-700 outline-none focus:ring-2 focus:ring-blue-500"
                          />
                        </td>
                        <td className="p-2">
                          <input
                            type="number"
                            inputMode="decimal"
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
                            inputMode="decimal"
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
                            inputMode="decimal"
                            min="0"
                            step="0.01"
                            value={item.mrp}
                            onChange={(e) => updatePreviewItem(item.tempId, 'mrp', e.target.value)}
                            placeholder="0"
                            className="w-full p-1.5 border border-slate-300 rounded-lg text-sm text-right text-slate-600 outline-none focus:ring-2 focus:ring-blue-500"
                          />
                        </td>
                        <td className="p-2">
                          <div className="flex flex-col gap-1">
                            <select
                              value={selectVal}
                              onChange={(e) => {
                                const val = e.target.value;
                                updatePreviewItem(item.tempId, 'category', val === 'Other' ? '' : val);
                              }}
                              className="w-full p-1.5 border border-slate-300 rounded-lg text-xs font-semibold bg-white outline-none"
                            >
                              {categories.map((cat) => (
                                <option key={cat} value={cat}>{cat}</option>
                              ))}
                            </select>
                            {selectVal === 'Other' && (
                              <input
                                type="text"
                                value={item.category === 'Other' ? '' : item.category}
                                onChange={(e) => updatePreviewItem(item.tempId, 'category', e.target.value)}
                                placeholder="Write category..."
                                className="w-full p-1.5 border border-blue-300 rounded-lg text-xs font-semibold bg-blue-50/40 text-slate-800 outline-none focus:ring-2 focus:ring-blue-500"
                              />
                            )}
                          </div>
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
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="p-3 sm:p-4 border-t border-slate-200 bg-slate-50 flex flex-wrap justify-between items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={addBlankPreviewRow}
                className="px-3.5 py-2 bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 font-bold rounded-xl text-xs sm:text-sm"
              >
                + Add Row
              </button>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setImportPreviewItems([])}
                  className="px-3.5 py-2 bg-slate-200 hover:bg-slate-300 text-slate-700 font-bold rounded-xl text-xs sm:text-sm"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={confirmImportItems}
                  className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl text-xs sm:text-sm shadow-sm"
                >
                  ✅ Import {importPreviewItems.length} Products
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* OVERLAYS (Scanner and AI Image-to-Excel Converter Loader) */}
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
          <h2 className="text-2xl font-bold text-white tracking-wider uppercase text-center">AI Extracting Bill Items...</h2>
          <p className="text-slate-300 mt-2 text-center text-sm md:text-base">{conversionStage || 'Reading bill table with Gemini AI Vision...'}</p>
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
              title="Select one or multiple bill images to extract into a combined Excel sheet using AI"
            >
              📊 Image to Excel
            </button>
            <button
              type="button"
              onClick={handleConfigureVisionKey}
              className="bg-purple-100 hover:bg-purple-200 border border-l-0 border-purple-200 text-purple-800 font-bold px-2.5 rounded-r-xl transition-colors shadow-sm text-xs md:text-sm"
              title="Configure Gemini AI API Key for Image-to-Excel"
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
        
        <form onSubmit={handleSaveProduct} className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-12 gap-3 md:gap-4 items-end">
          
          <div className="lg:col-span-2">
            <label className="block text-[10px] md:text-xs font-bold text-slate-500 uppercase mb-1">Product Name *</label>
            <input ref={nameRef} onKeyDown={e => handleKeyDown(e, mrpRef)} required type="text" value={name} onChange={e => setName(e.target.value)} className="w-full p-2 md:p-2.5 text-sm md:text-base border border-slate-300 rounded-lg outline-none focus:ring-2 focus:ring-blue-500 bg-slate-50" />
          </div>

          <div className={category === 'Other' ? 'lg:col-span-2' : 'lg:col-span-1'}>
            <label className="block text-[10px] md:text-xs font-bold text-slate-500 uppercase mb-1">Category</label>
            <div className="flex gap-1.5">
              <div ref={categoryDropdownRef} className="relative flex-1 min-w-0">
                <button
                  type="button"
                  onClick={() => {
                    setIsCategoryDropdownOpen((prev) => !prev);
                    setIsMeasureDropdownOpen(false);
                  }}
                  className="w-full p-2 md:p-2.5 text-sm md:text-base border border-slate-300 rounded-lg outline-none focus:ring-2 focus:ring-blue-500 bg-slate-50 text-slate-800 flex items-center justify-between gap-1 text-left"
                >
                  <span className="truncate">{category}</span>
                  <svg className="w-4 h-4 text-slate-500 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                  </svg>
                </button>

                {isCategoryDropdownOpen && (
                  <div className="absolute left-0 top-full mt-1 z-40 min-w-[175px] w-full max-h-60 overflow-y-auto bg-white border border-slate-300 rounded-xl shadow-lg py-1">
                    {categories.map((cat) => {
                      const isSelected = category === cat;
                      const isOther = cat === 'Other';
                      return (
                        <div
                          key={cat}
                          onClick={() => {
                            setCategory(cat);
                            setIsCategoryDropdownOpen(false);
                            if (isOther) {
                              setTimeout(() => customCategoryRef.current?.focus(), 30);
                            }
                          }}
                          className={`flex items-center justify-between gap-2 px-3 py-2 text-sm cursor-pointer transition-colors ${
                            isSelected
                              ? 'bg-blue-50 text-blue-700 font-bold'
                              : 'text-slate-700 hover:bg-slate-100'
                          }`}
                        >
                          <span className="truncate">{cat}</span>
                          {!isOther && (
                            <button
                              type="button"
                              onClick={(e) => handleDeleteCategoryOption(e, cat)}
                              className="w-5 h-5 flex items-center justify-center rounded text-slate-400 hover:text-red-600 hover:bg-red-50 text-xs font-bold shrink-0 transition-colors"
                              title={`Remove "${cat}" from dropdown`}
                            >
                              ✕
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {category === 'Other' && (
                <input
                  ref={customCategoryRef}
                  type="text"
                  required
                  placeholder="Write category..."
                  value={customCategory}
                  onChange={(e) => setCustomCategory(e.target.value)}
                  onKeyDown={(e) => handleKeyDown(e, mrpRef)}
                  className="w-28 sm:w-32 p-2 md:p-2.5 text-sm md:text-base border border-blue-300 rounded-lg outline-none focus:ring-2 focus:ring-blue-500 bg-white font-semibold text-slate-800"
                />
              )}
            </div>
          </div>

          <div className={category === 'Other' && !hasMeasureSubInput ? 'lg:col-span-1' : 'lg:col-span-2'}>
            <label className="block text-[10px] md:text-xs font-bold text-indigo-700 uppercase mb-1">Measure</label>
            <div className="flex gap-1.5">
              <div ref={measureDropdownRef} className="relative flex-1 min-w-0">
                <button
                  type="button"
                  onClick={() => {
                    setIsMeasureDropdownOpen((prev) => !prev);
                    setIsCategoryDropdownOpen(false);
                  }}
                  className="w-full p-2 md:p-2.5 text-sm md:text-base border border-indigo-300 rounded-lg outline-none focus:ring-2 focus:ring-indigo-500 bg-indigo-50/60 text-indigo-900 font-semibold flex items-center justify-between gap-1 text-left"
                >
                  <span className="truncate">{activeMeasureLabel}</span>
                  <svg className="w-4 h-4 text-indigo-600 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                  </svg>
                </button>

                {isMeasureDropdownOpen && (
                  <div className="absolute left-0 top-full mt-1 z-40 min-w-[175px] w-full max-h-60 overflow-y-auto bg-white border border-indigo-200 rounded-xl shadow-lg py-1">
                    {measureOptions.map((opt) => {
                      const isSelected = measureType === opt.value;
                      const isOther = opt.value === 'other';
                      return (
                        <div
                          key={opt.value}
                          onClick={() => {
                            setMeasureType(opt.value);
                            setIsMeasureDropdownOpen(false);
                            if (isOther) {
                              setTimeout(() => customMeasureRef.current?.focus(), 30);
                            }
                          }}
                          className={`flex items-center justify-between gap-2 px-3 py-2 text-sm cursor-pointer transition-colors ${
                            isSelected
                              ? 'bg-indigo-50 text-indigo-800 font-bold'
                              : 'text-slate-700 hover:bg-slate-100 font-medium'
                          }`}
                        >
                          <span className="truncate">{opt.label}</span>
                          {!isOther && (
                            <button
                              type="button"
                              onClick={(e) => handleDeleteMeasureOption(e, opt.value)}
                              className="w-5 h-5 flex items-center justify-center rounded text-slate-400 hover:text-red-600 hover:bg-red-50 text-xs font-bold shrink-0 transition-colors"
                              title={`Remove "${opt.label}" from dropdown`}
                            >
                              ✕
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {measureType === 'weights' && (
                <select
                  value={weightUnit}
                  onChange={(e) => setWeightUnit(e.target.value)}
                  className="w-20 p-2 md:p-2.5 text-sm md:text-base border border-indigo-300 rounded-lg outline-none focus:ring-2 focus:ring-indigo-500 bg-white text-indigo-900 font-bold"
                  title="Select weight unit"
                >
                  <option value="kg">kg</option>
                  <option value="gram">gram</option>
                </select>
              )}

              {measureType === 'other' && (
                <input
                  ref={customMeasureRef}
                  type="text"
                  placeholder="e.g. roll"
                  value={customMeasure}
                  onChange={(e) => setCustomMeasure(e.target.value)}
                  onKeyDown={(e) => handleKeyDown(e, mrpRef)}
                  className="w-24 p-2 md:p-2.5 text-sm md:text-base border border-indigo-300 rounded-lg outline-none focus:ring-2 focus:ring-indigo-500 bg-white font-semibold"
                />
              )}
            </div>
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
            <label className="block text-[10px] md:text-xs font-bold text-slate-500 uppercase mb-1">
              Sale {activeMeasureUnit !== 'pcs' ? `/${activeMeasureUnit}` : 'Price'} *
            </label>
            <input ref={priceRef} onKeyDown={e => handleKeyDown(e, stockRef)} required type="number" step="0.01" value={price} onChange={e => setPrice(e.target.value)} className="w-full p-2 md:p-2.5 text-sm md:text-base border border-emerald-300 rounded-lg outline-none focus:ring-2 focus:ring-emerald-500 bg-emerald-50 text-emerald-700 font-bold" />
          </div>

          <div className="lg:col-span-1">
            <label className="block text-[10px] md:text-xs font-bold text-slate-500 uppercase mb-1">
              Stock ({activeMeasureUnit})
            </label>
            <input
              ref={stockRef}
              onKeyDown={e => handleKeyDown(e, barcodeInputRef)}
              type="number"
              inputMode="decimal"
              step="any"
              min="0"
              placeholder={activeMeasureUnit === 'pcs' ? '20' : '18.5'}
              value={stock}
              onChange={e => setStock(e.target.value)}
              className="w-full p-2 md:p-2.5 text-sm md:text-base border border-slate-300 rounded-lg outline-none focus:ring-2 focus:ring-blue-500 bg-slate-50"
            />
          </div>

          <div className="lg:col-span-2">
            <label className="block text-[10px] md:text-xs font-bold text-slate-500 uppercase mb-1">Barcode *</label>
            <div className="flex gap-1">
              <input ref={barcodeInputRef} onKeyDown={e => handleKeyDown(e, submitBtnRef)} required type="text" value={barcodeStr} onChange={e => setBarcodeStr(e.target.value)} className="w-full p-2 md:p-2.5 text-sm md:text-base border border-slate-300 rounded-lg outline-none focus:ring-2 focus:ring-blue-500 bg-slate-50 font-mono" />
              <button type="button" onClick={() => setShowBarcodeScanner(true)} className="bg-slate-200 hover:bg-slate-300 px-3 rounded-lg font-bold text-lg" title="Scan Physical Barcode">📷</button>
              <button type="button" onClick={() => { setBarcodeStr(Math.floor(1000000000 + Math.random() * 9000000000).toString()); if(barcodeInputRef.current) barcodeInputRef.current.focus(); }} className="bg-slate-200 hover:bg-slate-300 px-3 rounded-lg font-bold text-lg" title="Generate Random Barcode">↻</button>
            </div>
          </div>

          <div className="lg:col-span-1 flex flex-col justify-end">
            <button ref={submitBtnRef} type="submit" className={`w-full ${isEditing ? 'bg-orange-500' : 'bg-blue-600'} text-white font-bold py-2 md:py-2.5 px-2 text-sm md:text-base rounded-lg transition-colors h-[38px] md:h-[46px] shadow-sm whitespace-nowrap`}>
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
              {namedCategories.map(cat => <option key={cat} value={cat}>{cat}</option>)}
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
                const currentStock = roundQty(p.stock);
                const unitLabel = formatMeasureUnit(p.measure);
                let rowBg = "hover:bg-slate-50";
                if (currentStock <= 0) rowBg = "bg-red-50 hover:bg-red-100";
                else if (currentStock <= 5) rowBg = "bg-yellow-50 hover:bg-yellow-100";

                return (
                  <tr key={p.id} className={`${rowBg} transition-colors text-sm md:text-base`}>
                    <td className="p-3 md:p-4">
                      <div className="font-bold text-slate-800 truncate max-w-[150px] md:max-w-xs">{p.name}</div>
                      <div className="flex flex-wrap items-center gap-2 mt-1">
                        <span className="bg-blue-100 text-blue-600 text-[9px] font-bold px-1.5 py-0.5 rounded uppercase">{p.category || 'Other'}</span>
                        <span className="bg-indigo-100 text-indigo-700 text-[9px] font-bold px-1.5 py-0.5 rounded">{unitLabel}</span>
                        <span className="text-[9px] md:text-[10px] text-slate-400 font-mono">#{p.barcode}</span>
                        {Number(p.purchasePrice) > 0 && (
                          <span className="text-[9px] md:text-[10px] bg-amber-100 text-amber-800 font-semibold px-1.5 py-0.5 rounded">
                            Purchase: ₹{Number(p.purchasePrice).toFixed(2)}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="p-3 md:p-4 text-center">
                      <span className={`px-2.5 md:px-3 py-1 rounded-full text-[10px] md:text-xs font-bold whitespace-nowrap ${
                        currentStock <= 0 ? 'bg-red-600 text-white' : 
                        currentStock <= 5 ? 'bg-yellow-500 text-white' : 
                        'bg-slate-200 text-slate-700'
                      }`}>
                        {formatStockQty(currentStock)}/{unitLabel}
                      </span>
                    </td>
                    <td className="p-3 md:p-4 text-right font-semibold text-slate-400 line-through text-xs md:text-sm">₹{p.mrp || p.price}</td>
                    <td className="p-3 md:p-4 text-right font-bold text-emerald-600">
                      ₹{Number(p.price).toFixed(2)}
                      {unitLabel !== 'pcs' && (
                        <span className="text-[10px] font-semibold text-slate-500 ml-0.5">/{unitLabel}</span>
                      )}
                    </td>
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