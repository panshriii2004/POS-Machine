import { buildUpiUri, generateQrDataUrl } from './upiQr';

const roundAmt = (val) => Math.round(Number(val) || 0) || 0;

/**
 * Splits footer text into lines of styled segments so the customer name
 * can be rendered in bold across Canvas, ESC/POS Bytes, and React previews.
 */
export const getReceiptFooterLines = (footerText, customerName) => {
  const baseText = footerText || 'Thank You . Visit again!!';
  const cleanCustomer = String(customerName || '').trim();
  const rawLines = baseText.split('\n');
  let injectedViaThankYou = false;

  return rawLines.map((rawLine) => {
    if (!cleanCustomer) {
      return [{ text: rawLine.replace(/\s*\{customer\}/gi, ''), bold: false }];
    }

    if (/\{customer\}/i.test(rawLine)) {
      return rawLine
        .split(/(\{customer\})/gi)
        .filter((part) => part.length > 0)
        .map((part) =>
          /^\{customer\}$/i.test(part)
            ? { text: cleanCustomer, bold: true }
            : { text: part, bold: false }
        );
    }

    if (!injectedViaThankYou && /(thank\s*you)/i.test(rawLine)) {
      injectedViaThankYou = true;
      const match = rawLine.match(/(thank\s*you)/i);
      const idx = match.index;
      const matchedPhrase = match[0];
      const before = rawLine.slice(0, idx + matchedPhrase.length);
      const after = rawLine.slice(idx + matchedPhrase.length);

      const segments = [];
      if (before) segments.push({ text: `${before} `, bold: false });
      segments.push({ text: cleanCustomer, bold: true });
      if (after) segments.push({ text: after, bold: false });
      return segments;
    }

    return [{ text: rawLine, bold: false }];
  });
};

export const formatReceiptFooter = (footerText, customerName) =>
  getReceiptFooterLines(footerText, customerName)
    .map((segments) => segments.map((s) => s.text).join(''))
    .join('\n');

const buildMultiPaymentSingleLine = (paymentSplit, compact = false) => {
  if (!paymentSplit) return '';
  const parts = [];
  const cash = roundAmt(paymentSplit.cash);
  const online = roundAmt(paymentSplit.online);
  const credit = roundAmt(paymentSplit.credit);

  if (cash > 0) parts.push(compact ? `Cash:${cash}` : `Cash: Rs ${cash}`);
  if (online > 0) parts.push(compact ? `Online:${online}` : `Online: Rs ${online}`);
  if (credit > 0) parts.push(compact ? `Credit:${credit}` : `Credit: Rs ${credit}`);

  return parts.join(compact ? '|' : ' | ');
};

const loadImage = (url) =>
  new Promise((resolve) => {
    if (!url) return resolve(null);
    const img = new Image();
    img.crossOrigin = 'Anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });

const wrapCanvasText = (ctx, text, maxWidth) => {
  const words = String(text || '').split(' ');
  const lines = [];
  let currentLine = '';

  for (const word of words) {
    const testLine = currentLine ? `${currentLine} ${word}` : word;
    if (ctx.measureText(testLine).width <= maxWidth) {
      currentLine = testLine;
    } else {
      if (currentLine) lines.push(currentLine);
      currentLine = word;
    }
  }
  if (currentLine) lines.push(currentLine);
  return lines.length ? lines : [''];
};

/**
 * Generates an ESC/POS GS v 0 bitmap buffer for logos or QR codes (used in Text / Bytes mode)
 */
const generateEscPosBitmap = async (imageUrl, targetWidth = 200, crisp = false) => {
  const img = await loadImage(imageUrl);
  if (!img) return new Uint8Array(0);

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');

  const scale = targetWidth / img.width;
  const targetHeight = Math.floor(img.height * scale);

  canvas.width = targetWidth;
  canvas.height = targetHeight;

  ctx.imageSmoothingEnabled = !crisp;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, targetWidth, targetHeight);
  ctx.drawImage(img, 0, 0, targetWidth, targetHeight);

  const pixels = ctx.getImageData(0, 0, targetWidth, targetHeight).data;
  const widthBytes = Math.ceil(targetWidth / 8);
  const buffer = new Uint8Array(8 + widthBytes * targetHeight);

  buffer[0] = 29;
  buffer[1] = 118;
  buffer[2] = 48;
  buffer[3] = 0;
  buffer[4] = widthBytes % 256;
  buffer[5] = Math.floor(widthBytes / 256);
  buffer[6] = targetHeight % 256;
  buffer[7] = Math.floor(targetHeight / 256);

  let offset = 8;
  for (let y = 0; y < targetHeight; y++) {
    for (let x = 0; x < widthBytes; x++) {
      let byte = 0;
      for (let b = 0; b < 8; b++) {
        const px = x * 8 + b;
        if (px < targetWidth) {
          const idx = (y * targetWidth + px) * 4;
          const luminance =
            0.299 * pixels[idx] +
            0.587 * pixels[idx + 1] +
            0.114 * pixels[idx + 2];
          if (pixels[idx + 3] > 128 && luminance < 128) {
            byte |= 1 << (7 - b);
          }
        }
      }
      buffer[offset++] = byte;
    }
  }
  return buffer;
};

/**
 * Shared BLE packet sender with automatic MTU step-down
 */
const sendBlePayload = async (printCharacteristic, payload) => {
  if (!printCharacteristic) {
    throw new Error('No printer connected! Please pair a printer first.');
  }

  const useNoResponse = Boolean(printCharacteristic.properties?.writeWithoutResponse);
  let chunkSize = useNoResponse ? 512 : 100;
  let i = 0;

  while (i < payload.length) {
    const chunk = payload.slice(i, i + chunkSize);
    try {
      if (useNoResponse) {
        await printCharacteristic.writeValueWithoutResponse(chunk);
      } else {
        await printCharacteristic.writeValue(chunk);
      }
      i += chunk.length;
    } catch (err) {
      if (chunkSize > 180) {
        chunkSize = 180;
      } else if (chunkSize > 100) {
        chunkSize = 100;
      } else {
        throw err;
      }
    }
  }
};

/**
 * METHOD 1: GRAPHICS / CANVAS MODE
 */
const buildRasterReceiptPackets = async ({
  storeDetails,
  printerSize = '58mm',
  receiptConfig = {},
  invoiceData,
}) => {
  const is80mm = printerSize === '80mm';
  const width = is80mm ? 576 : 384;
  const padding = is80mm ? 24 : 14;
  const contentWidth = width - padding * 2;

  const baseScale = is80mm ? 1.42 : 1.0;
  const fontScale =
    receiptConfig?.printerFont === 'C'
      ? 0.9
      : receiptConfig?.printerFont === 'B'
      ? 0.95
      : 1.0;
  const s = baseScale * fontScale;

  const fontFamily = '"Roboto", "Inter", Arial, Helvetica, sans-serif';
  const logoImg = await loadImage(receiptConfig?.logoUrl);

  const activeUpiId = (
    invoiceData?.upiId ||
    (receiptConfig?.showUpiQr ? receiptConfig?.upiId : '') ||
    ''
  ).trim();

  let upiQrImg = null;
  if (activeUpiId && !invoiceData?.isReturn) {
    const upiUri = buildUpiUri({
      upiId: activeUpiId,
      payeeName:
        receiptConfig?.headerText ||
        storeDetails?.name ||
        'CHITRANJAN CLOTH STORE',
      amount: roundAmt(invoiceData.grandTotal),
    });
    const qrTargetPx = is80mm ? 210 : 155;
    const qrDataUrl = generateQrDataUrl(upiUri, qrTargetPx);
    upiQrImg = await loadImage(qrDataUrl);
  }

  const tempHeight = 2450 + (invoiceData?.items?.length || 1) * 90;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = tempHeight;

  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, width, tempHeight);
  ctx.fillStyle = '#000000';
  ctx.textBaseline = 'top';

  let y = Math.round(12 * baseScale);

  const drawCenteredLines = (text, fontSize, weight = '600', lineGap = 4) => {
    const px = Math.round(fontSize * s);
    ctx.font = `${weight} ${px}px ${fontFamily}`;
    ctx.textAlign = 'center';
    const lines = wrapCanvasText(ctx, text, contentWidth);
    for (const line of lines) {
      ctx.fillText(line, width / 2, y);
      y += px + Math.round(lineGap * baseScale);
    }
  };

  const drawCenteredSingleLine = (text, fontSize, weight = '700', lineGap = 4) => {
    let px = Math.round(fontSize * s);
    ctx.font = `${weight} ${px}px ${fontFamily}`;
    const measuredW = ctx.measureText(text).width;
    if (measuredW > contentWidth && measuredW > 0) {
      px = Math.max(9, Math.floor(px * (contentWidth / measuredW)));
      ctx.font = `${weight} ${px}px ${fontFamily}`;
    }
    ctx.textAlign = 'center';
    ctx.fillText(text, width / 2, y, contentWidth);
    y += px + Math.round(lineGap * baseScale);
  };

  const drawCenteredRichLine = (segments, fontSize, lineGap = 4) => {
    const px = Math.round(fontSize * s);
    const plainJoined = segments.map((seg) => seg.text).join('');
    if (plainJoined.trim() === '') {
      y += px + Math.round(lineGap * baseScale);
      return;
    }

    const measureToken = (tok) => {
      ctx.font = `${tok.bold ? '900' : '500'} ${px}px ${fontFamily}`;
      return ctx.measureText(tok.text).width;
    };

    const tokens = [];
    for (const seg of segments) {
      const parts = seg.text.split(/(\s+)/);
      for (const part of parts) {
        if (part.length > 0) {
          tokens.push({ text: part, bold: Boolean(seg.bold) });
        }
      }
    }

    const wrappedLines = [];
    let currentLine = [];
    let currentWidth = 0;

    for (const tok of tokens) {
      const isSpace = /^\s+$/.test(tok.text);
      if (currentLine.length === 0 && isSpace) continue;

      const tokW = measureToken(tok);
      if (currentWidth + tokW <= contentWidth || currentLine.length === 0) {
        currentLine.push(tok);
        currentWidth += tokW;
      } else {
        while (
          currentLine.length > 0 &&
          /^\s+$/.test(currentLine[currentLine.length - 1].text)
        ) {
          currentLine.pop();
        }
        wrappedLines.push(currentLine);
        currentLine = isSpace ? [] : [tok];
        currentWidth = isSpace ? 0 : tokW;
      }
    }

    if (currentLine.length > 0) {
      while (
        currentLine.length > 0 &&
        /^\s+$/.test(currentLine[currentLine.length - 1].text)
      ) {
        currentLine.pop();
      }
      if (currentLine.length > 0) wrappedLines.push(currentLine);
    }

    ctx.textAlign = 'left';
    for (const lineTokens of wrappedLines) {
      const totalLineW = lineTokens.reduce((sum, tok) => sum + measureToken(tok), 0);
      let drawX = Math.max(padding, (width - totalLineW) / 2);

      for (const tok of lineTokens) {
        ctx.font = `${tok.bold ? '900' : '500'} ${px}px ${fontFamily}`;
        ctx.fillText(tok.text, drawX, y);
        drawX += ctx.measureText(tok.text).width;
      }
      y += px + Math.round(lineGap * baseScale);
    }
  };

  const drawDashedDivider = (topGap = 6, bottomGap = 10) => {
    y += Math.round(topGap * baseScale);
    ctx.save();
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = Math.max(2, Math.round(2 * baseScale));
    ctx.setLineDash([Math.round(6 * baseScale), Math.round(4 * baseScale)]);
    ctx.beginPath();
    ctx.moveTo(padding, y);
    ctx.lineTo(width - padding, y);
    ctx.stroke();
    ctx.restore();
    y += Math.round(bottomGap * baseScale);
  };

  // 1. Store Logo
  if (logoImg) {
    const maxLogoW = Math.round(width * 0.45);
    const maxLogoH = Math.round(92 * baseScale);
    const ratio = Math.min(maxLogoW / logoImg.width, maxLogoH / logoImg.height, 1);
    const drawW = Math.round(logoImg.width * ratio);
    const drawH = Math.round(logoImg.height * ratio);
    const drawX = Math.round((width - drawW) / 2);

    ctx.drawImage(logoImg, drawX, y, drawW, drawH);
    y += drawH + Math.round(10 * baseScale);
  }

  // 2. Store Header
  const headerTitle = (
    receiptConfig?.headerText ||
    storeDetails?.name ||
    'STOREFRONT POS'
  ).toUpperCase();
  drawCenteredLines(headerTitle, 28.5, '700', 6);

  // 3. Sub-header
  if (storeDetails?.address) {
    drawCenteredLines(storeDetails.address, 14, '600', 4);
  }
  if (receiptConfig?.showPhone && storeDetails?.phone) {
    drawCenteredLines(`Tel: +91 ${storeDetails.phone}`, 14, '600', 4);
  }
  if (receiptConfig?.showEmail && storeDetails?.email) {
    drawCenteredLines(`Email: ${storeDetails.email}`, 13.5, '600', 4);
  }
  if (receiptConfig?.showGst && storeDetails?.gstNo) {
    drawCenteredLines(`GSTIN: ${storeDetails.gstNo.toUpperCase()}`, 14, '700', 4);
  }

  // 4. INVOICE / RETURN INVOICE Title
  y += Math.round(8 * baseScale);
  drawCenteredLines((invoiceData.receiptTitle || 'INVOICE').toUpperCase(), 18, '700', 8);

  // 5. Date/Time & Invoice Number
  const metaPx = Math.round(13.5 * s);
  ctx.font = `600 ${metaPx}px ${fontFamily}`;
  ctx.textAlign = 'left';
  ctx.fillText(invoiceData.dateTime, padding, y);
  ctx.textAlign = 'right';
  ctx.fillText(`Invoice : ${invoiceData.invoiceNo}`, width - padding, y);
  y += metaPx + Math.round(4 * baseScale);

  drawDashedDivider(4, 10);

  // 6. Customer Details
  if (receiptConfig?.showCustomerDetails && invoiceData.customer) {
    const custPx = Math.round(13.5 * s);
    ctx.textAlign = 'left';
    ctx.font = `700 ${custPx}px ${fontFamily}`;
    ctx.fillText('Customer Details :', padding, y);
    y += custPx + Math.round(4 * baseScale);

    ctx.font = `600 ${custPx}px ${fontFamily}`;
    ctx.fillText(`Name : ${invoiceData.customer.name}`, padding, y, contentWidth);
    y += custPx + Math.round(4 * baseScale);

    if (invoiceData.customer.contact) {
      ctx.fillText(`Contact : ${invoiceData.customer.contact}`, padding, y, contentWidth);
      y += custPx + Math.round(4 * baseScale);
    }

    drawDashedDivider(4, 10);
  }

  // 7. Table Headers
  const colItemX = padding;
  const colItemMaxW = contentWidth * 0.34;
  const colQtyCenter = padding + contentWidth * 0.425;
  const colMrpCenter = padding + contentWidth * 0.575;
  const colRateCenter = padding + contentWidth * 0.725;
  const colTotalRight = width - padding;

  const tblPx = Math.round(13.5 * s);
  ctx.font = `700 ${tblPx}px ${fontFamily}`;
  ctx.textAlign = 'left';
  ctx.fillText('ITEM', colItemX, y);
  ctx.textAlign = 'center';
  ctx.fillText('QTY', colQtyCenter, y);
  ctx.fillText('MRP', colMrpCenter, y);
  ctx.fillText('RATE', colRateCenter, y);
  ctx.textAlign = 'right';
  ctx.fillText('TOTAL', colTotalRight, y);
  y += tblPx + Math.round(4 * baseScale);

  drawDashedDivider(4, 10);

  // 8. Item Rows (with horizontal strikethrough line overlapping MRP price)
  ctx.font = `600 ${tblPx}px ${fontFamily}`;
  for (const item of invoiceData.items) {
    const itemLabel = `${item.name}${
      receiptConfig?.showMeasuringUnit && item.unit ? ` (${item.unit})` : ''
    }`;
    const itemLines = wrapCanvasText(ctx, itemLabel, colItemMaxW);

    ctx.textAlign = 'left';
    itemLines.forEach((line, idx) => {
      ctx.fillText(line, colItemX, y + idx * (tblPx + Math.round(3 * baseScale)));
    });

    ctx.textAlign = 'center';
    ctx.fillText(String(item.qty), colQtyCenter, y);

    if (receiptConfig?.showMrp) {
      const mrpStr = String(roundAmt(item.mrp));
      ctx.fillText(mrpStr, colMrpCenter, y);

      const mrpWidth = ctx.measureText(mrpStr).width;
      const strikeThickness = Math.max(2, Math.round(2 * baseScale));
      const strikeY = Math.round(y + tblPx * 0.5 - strikeThickness / 2);
      const padX = Math.round(3 * baseScale);

      ctx.fillRect(
        Math.round(colMrpCenter - mrpWidth / 2 - padX),
        strikeY,
        Math.round(mrpWidth + padX * 2),
        strikeThickness
      );
    } else {
      ctx.fillText('-', colMrpCenter, y);
    }

    ctx.fillText(String(roundAmt(item.rate)), colRateCenter, y);

    ctx.textAlign = 'right';
    ctx.fillText(String(roundAmt(item.total)), colTotalRight, y);

    y += itemLines.length * (tblPx + Math.round(3 * baseScale)) + Math.round(6 * baseScale);
  }

  const subTotalRounded = roundAmt(invoiceData.subTotal);
  const discountRounded = roundAmt(invoiceData.discountAmount);
  const gstRounded = roundAmt(invoiceData.gstAmount);
  const grandTotalRounded = roundAmt(invoiceData.grandTotal);
  const savedRounded = roundAmt(invoiceData.savedAmount);

  drawDashedDivider(2, 8);

  // 9. Right-aligned Amount Line
  ctx.font = `700 ${tblPx}px ${fontFamily}`;
  ctx.textAlign = 'right';
  ctx.fillText(`Rs ${subTotalRounded}`, width - padding, y);
  y += tblPx + Math.round(4 * baseScale);

  drawDashedDivider(4, 10);

  // 10. Summary, Discount, GST & Sub Total
  const startSummaryY = y;
  let leftY = startSummaryY;
  ctx.font = `600 ${tblPx}px ${fontFamily}`;
  ctx.textAlign = 'left';

  if (receiptConfig?.showTotalItems) {
    ctx.fillText(`Items : ${invoiceData.totalItems}`, padding, leftY);
    leftY += tblPx + Math.round(4 * baseScale);
  }
  if (receiptConfig?.showTotalQty) {
    ctx.fillText(`Total Qty : ${invoiceData.totalQty}`, padding, leftY);
    leftY += tblPx + Math.round(4 * baseScale);
  }

  let rightY = startSummaryY;
  ctx.textAlign = 'right';
  ctx.fillText(`Sub Total   Rs ${subTotalRounded}`, width - padding, rightY);
  rightY += tblPx + Math.round(4 * baseScale);

  if (discountRounded > 0) {
    ctx.fillText(`Discount   -Rs ${discountRounded}`, width - padding, rightY);
    rightY += tblPx + Math.round(4 * baseScale);
  }

  if (gstRounded > 0) {
    ctx.fillText(`GST   +Rs ${gstRounded}`, width - padding, rightY);
    rightY += tblPx + Math.round(4 * baseScale);
  }

  y = Math.max(leftY, rightY);
  drawDashedDivider(4, 12);

  // 11. Grand Total / Refund Total
  const totalPx = Math.round(48 * s);
  const totalLabel = invoiceData.totalLabel || 'Total';
  const totalText = `${totalLabel} : Rs ${grandTotalRounded.toFixed(2)}`;
  ctx.font = `900 ${totalPx}px ${fontFamily}`;
  ctx.textAlign = 'center';
  ctx.fillText(totalText, width / 2, y, contentWidth);
  ctx.lineWidth = Math.max(1, Math.round(1.1 * s));
  ctx.strokeStyle = '#000000';
  ctx.strokeText(totalText, width / 2, y, contentWidth);
  y += totalPx + Math.round(10 * baseScale);

  // 12. Savings Line
  if (receiptConfig?.showSaveAmount && savedRounded > 0 && !invoiceData.isReturn) {
    drawCenteredLines(`You saved Rs ${savedRounded} on this purchase`, 13, '600', 6);
  }

  drawDashedDivider(4, 10);

  // 13. Payment / Refund Mode
  if (receiptConfig?.showPaymentMode) {
    if (invoiceData.paymentSplit) {
      drawCenteredLines('Payment Mode : Multi', 13.5, '700', 4);
      const splitLine = buildMultiPaymentSingleLine(invoiceData.paymentSplit, false);
      if (splitLine) {
        drawCenteredSingleLine(splitLine, 12.5, '600', 4);
      }
    } else {
      drawCenteredLines(invoiceData.isReturn ? 'Refund Mode' : 'Payment Mode', 13.5, '600', 4);
      drawCenteredLines(
        `${invoiceData.paymentMode || 'Cash'} : Rs ${grandTotalRounded}`,
        13.5,
        '700',
        4
      );
    }
    drawDashedDivider(6, 12);
  }

  // 13B. Scannable UPI Payment QR Code (Directly below Payment Mode & above Footer)
  if (upiQrImg) {
    drawCenteredLines('SCAN & PAY VIA UPI', 12, '700', 6);

    const qrDrawSize = upiQrImg.width;
    const qrX = Math.round((width - qrDrawSize) / 2);

    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(upiQrImg, qrX, y, qrDrawSize, qrDrawSize);
    ctx.restore();

    y += qrDrawSize + Math.round(8 * baseScale);
    drawCenteredLines(`UPI ID: ${activeUpiId}`, 11.5, '600', 4);
    drawDashedDivider(6, 12);
  }

  // 14. Footer Text (Customer Name in Bold)
  const activeCustomerName =
    receiptConfig?.showCustomerDetails && invoiceData?.customer?.name
      ? invoiceData.customer.name
      : '';
  const footerLineSegments = getReceiptFooterLines(
    receiptConfig?.footerText || "Thank You ! Visit Again\n.\n*!! Exchange within 7 day's !!*",
    activeCustomerName
  );
  for (const segments of footerLineSegments) {
    drawCenteredRichLine(segments, 13, 4);
  }

  y += Math.round(36 * baseScale);

  const croppedCanvas = document.createElement('canvas');
  croppedCanvas.width = width;
  croppedCanvas.height = y;
  croppedCanvas.getContext('2d').drawImage(canvas, 0, 0);

  const finalCtx = croppedCanvas.getContext('2d');
  const pixels = finalCtx.getImageData(0, 0, width, y).data;
  const bytesPerRow = Math.ceil(width / 8);

  const threshold =
    receiptConfig?.printDarkness === 'extra'
      ? 215
      : receiptConfig?.printDarkness === 'normal'
      ? 175
      : 195;

  const heatTime =
    receiptConfig?.printDarkness === 'extra'
      ? 165
      : receiptConfig?.printDarkness === 'normal'
      ? 100
      : 135;

  const initAndDensityCmd = new Uint8Array([27, 64, 27, 55, 7, heatTime, 2]);

  const rasterHeader = [
    29, 118, 48, 0,
    bytesPerRow & 0xff,
    (bytesPerRow >> 8) & 0xff,
    y & 0xff,
    (y >> 8) & 0xff,
  ];

  const footerCutCmd = new Uint8Array([27, 100, 3, 29, 86, 66, 0]);

  const fullBuffer = new Uint8Array(
    initAndDensityCmd.length + rasterHeader.length + bytesPerRow * y + footerCutCmd.length
  );

  let offset = 0;
  fullBuffer.set(initAndDensityCmd, offset);
  offset += initAndDensityCmd.length;

  fullBuffer.set(rasterHeader, offset);
  offset += rasterHeader.length;

  for (let row = 0; row < y; row++) {
    for (let byteX = 0; byteX < bytesPerRow; byteX++) {
      let byte = 0;
      for (let bit = 0; bit < 8; bit++) {
        const px = byteX * 8 + bit;
        if (px < width) {
          const idx = (row * width + px) * 4;
          const lum =
            0.299 * pixels[idx] +
            0.587 * pixels[idx + 1] +
            0.114 * pixels[idx + 2];
          if (pixels[idx + 3] > 128 && lum < threshold) {
            byte |= 1 << (7 - bit);
          }
        }
      }
      fullBuffer[offset++] = byte;
    }
  }

  fullBuffer.set(footerCutCmd, offset);
  return fullBuffer;
};

/**
 * METHOD 2: NATIVE TEXT / ESC-POS BYTES MODE
 */
const buildEscPosTextPackets = async ({
  storeDetails,
  printerSize = '58mm',
  receiptConfig = {},
  invoiceData,
}) => {
  let charWidth = printerSize === '80mm' ? 48 : 32;
  if (receiptConfig?.printerFont === 'B' || receiptConfig?.printerFont === 'C') {
    charWidth = printerSize === '80mm' ? 64 : 42;
  }
  const dashedDivider = '-'.repeat(charWidth) + '\n';

  const ESC = 27;
  const GS = 29;
  const CMD_INIT = [ESC, 64];
  const CMD_ALIGN_LEFT = [ESC, 97, 0];
  const CMD_ALIGN_CENTER = [ESC, 97, 1];
  const CMD_BOLD_ON = [ESC, 69, 1];
  const CMD_BOLD_OFF = [ESC, 69, 0];
  const CMD_SIZE_NORMAL = [GS, 33, 0];
  const CMD_SIZE_LARGE = [GS, 33, 17];
  const CMD_PAPER_CUT = [GS, 86, 66, 0];

  const fontCode =
    receiptConfig?.printerFont === 'C'
      ? 2
      : receiptConfig?.printerFont === 'B'
      ? 1
      : 0;
  const CMD_SET_FONT = [ESC, 77, fontCode];

  const payloadChunks = [];
  const encoder = new TextEncoder();
  const pushCmd = (arr) => payloadChunks.push(new Uint8Array(arr));
  const pushText = (str) => payloadChunks.push(encoder.encode(str));

  const formatLineLR = (left, right) => {
    const leftStr = String(left);
    const rightStr = String(right);
    const spaces = Math.max(1, charWidth - leftStr.length - rightStr.length);
    return leftStr + ' '.repeat(spaces) + rightStr + '\n';
  };

  const formatTableRow = (col1, col2, col3, col4, col5) => {
    if (charWidth === 64) {
      return (
        String(col1).substring(0, 29).padEnd(29, ' ') + ' ' +
        String(col2).padStart(6, ' ') + ' ' +
        String(col3).padStart(7, ' ') + ' ' +
        String(col4).padStart(8, ' ') + ' ' +
        String(col5).padStart(10, ' ') + '\n'
      );
    } else if (charWidth === 48) {
      return (
        String(col1).substring(0, 19).padEnd(19, ' ') + ' ' +
        String(col2).padStart(5, ' ') + ' ' +
        String(col3).padStart(5, ' ') + ' ' +
        String(col4).padStart(7, ' ') + ' ' +
        String(col5).padStart(8, ' ') + '\n'
      );
    } else if (charWidth === 42) {
      return (
        String(col1).substring(0, 15).padEnd(15, ' ') + ' ' +
        String(col2).padStart(4, ' ') + ' ' +
        String(col3).padStart(5, ' ') + ' ' +
        String(col4).padStart(6, ' ') + ' ' +
        String(col5).padStart(8, ' ') + '\n'
      );
    } else {
      return (
        String(col1).substring(0, 9).padEnd(9, ' ') + ' ' +
        String(col2).padStart(4, ' ') + ' ' +
        String(col3).padStart(4, ' ') + ' ' +
        String(col4).padStart(5, ' ') + ' ' +
        String(col5).padStart(6, ' ') + '\n'
      );
    }
  };

  pushCmd(CMD_INIT);

  if (receiptConfig?.logoUrl) {
    pushCmd(CMD_ALIGN_CENTER);
    try {
      const imagePayload = await generateEscPosBitmap(receiptConfig.logoUrl, 200, false);
      if (imagePayload.length > 0) {
        pushCmd(imagePayload);
        pushText('\n');
      }
    } catch (err) {}
  }

  pushCmd(CMD_SET_FONT);
  pushCmd(CMD_ALIGN_CENTER);
  pushCmd(CMD_SIZE_LARGE);
  pushCmd(CMD_BOLD_ON);
  const headerTitle = (
    receiptConfig?.headerText ||
    storeDetails?.name ||
    'CHITRANJAN CLOTH STORE'
  ).toUpperCase();
  pushText(headerTitle + '\n');
  pushCmd(CMD_SIZE_NORMAL);
  pushCmd(CMD_BOLD_OFF);

  let subHeaderText = '';
  const formattedAddress = (storeDetails?.address || 'RAHOUD')
    .replace(/shop no\.?\s*\d*,?\s*/gi, '')
    .trim();
  if (formattedAddress) subHeaderText += `${formattedAddress}\n`;
  if (receiptConfig?.showPhone && storeDetails?.phone) {
    subHeaderText += `Tel: +91 ${storeDetails.phone}\n`;
  }
  if (receiptConfig?.showEmail && storeDetails?.email) {
    subHeaderText += `Email: ${storeDetails.email}\n`;
  }
  if (receiptConfig?.showGst && storeDetails?.gstNo) {
    subHeaderText += `GSTIN: ${storeDetails.gstNo.toUpperCase()}\n`;
  }

  const receiptHeading = (invoiceData.receiptTitle || 'INVOICE').toUpperCase();
  pushCmd(CMD_BOLD_ON);
  pushText(`${subHeaderText}\n${receiptHeading}\n\n`);
  pushCmd(CMD_BOLD_OFF);
  pushCmd(CMD_ALIGN_LEFT);

  let bodyText = '';
  bodyText += formatLineLR(invoiceData.dateTime, `Invoice : ${invoiceData.invoiceNo}`);
  bodyText += dashedDivider;

  if (receiptConfig?.showCustomerDetails && invoiceData.customer?.name) {
    bodyText += `Customer Details :\nName : ${invoiceData.customer.name}\n`;
    if (invoiceData.customer.contact) {
      bodyText += `Contact : ${invoiceData.customer.contact}\n`;
    }
    bodyText += dashedDivider;
  }
  pushText(bodyText);

  pushCmd(CMD_BOLD_ON);
  pushText(formatTableRow('ITEM', 'QTY', 'MRP', 'RATE', 'TOTAL'));
  pushCmd(CMD_BOLD_OFF);

  let itemText = dashedDivider;
  for (const item of invoiceData.items) {
    const itemName = `${item.name}${
      receiptConfig?.showMeasuringUnit && item.unit ? ` (${item.unit})` : ''
    }`;
    const mrp = receiptConfig?.showMrp ? roundAmt(item.mrp) : '-';
    const rate = roundAmt(item.rate);
    const itemTotal = roundAmt(item.total);
    itemText += formatTableRow(itemName, item.qty, mrp, rate, itemTotal);
  }

  const subTotalNum = roundAmt(invoiceData.subTotal);
  const discountNum = roundAmt(invoiceData.discountAmount);
  const gstNum = roundAmt(invoiceData.gstAmount);
  const grandTotalNum = roundAmt(invoiceData.grandTotal);
  const savedNum = roundAmt(invoiceData.savedAmount);

  itemText += dashedDivider;
  itemText += formatLineLR('', `Rs ${subTotalNum}`);
  itemText += dashedDivider;

  const leftSummary1 = receiptConfig?.showTotalItems ? `Items : ${invoiceData.totalItems}` : '';
  const leftSummary2 = receiptConfig?.showTotalQty ? `Total Qty : ${invoiceData.totalQty}` : '';
  const rightLines = [`Sub Total  Rs ${subTotalNum}`];
  if (discountNum > 0) rightLines.push(`Discount   Rs ${discountNum}`);
  if (gstNum > 0) rightLines.push(`GST        Rs ${gstNum}`);

  const maxLines = Math.max(leftSummary1 || leftSummary2 ? 2 : 1, rightLines.length);
  const leftLines = [leftSummary1, leftSummary2];

  for (let i = 0; i < maxLines; i++) {
    itemText += formatLineLR(leftLines[i] || '', rightLines[i] || '');
  }
  itemText += dashedDivider;
  pushText(itemText);

  const totalLabel = invoiceData.totalLabel || 'Total';
  pushCmd(CMD_ALIGN_CENTER);
  pushCmd(CMD_SIZE_LARGE);
  pushCmd(CMD_BOLD_ON);
  pushText(`${totalLabel} : Rs ${grandTotalNum.toFixed(2)}\n`);
  pushCmd(CMD_SIZE_NORMAL);
  pushCmd(CMD_BOLD_OFF);

  let footerPrefix = '';
  if (receiptConfig?.showSaveAmount && savedNum > 0 && !invoiceData.isReturn) {
    footerPrefix += `You saved Rs ${savedNum} on this purchase\n`;
  }
  footerPrefix += dashedDivider;

  if (receiptConfig?.showPaymentMode) {
    if (invoiceData.paymentSplit) {
      let singleLine = buildMultiPaymentSingleLine(invoiceData.paymentSplit, false);
      if (singleLine.length > charWidth) {
        singleLine = buildMultiPaymentSingleLine(invoiceData.paymentSplit, true);
      }
      footerPrefix += `Payment Mode : Multi\n${singleLine}\n${dashedDivider}`;
    } else {
      const modeTitle = invoiceData.isReturn ? 'Refund Mode' : 'Payment Mode';
      footerPrefix += `${modeTitle}\n${invoiceData.paymentMode || 'Cash'} : Rs ${grandTotalNum}\n${dashedDivider}`;
    }
  }
  pushText(footerPrefix);

  // Scannable UPI Payment QR Code (Directly below Payment Mode & above Footer)
  const activeUpiId = (
    invoiceData?.upiId ||
    (receiptConfig?.showUpiQr ? receiptConfig?.upiId : '') ||
    ''
  ).trim();

  if (activeUpiId && !invoiceData?.isReturn) {
    try {
      const upiUri = buildUpiUri({
        upiId: activeUpiId,
        payeeName:
          receiptConfig?.headerText ||
          storeDetails?.name ||
          'CHITRANJAN CLOTH STORE',
        amount: grandTotalNum,
      });
      const qrDataUrl = generateQrDataUrl(upiUri, printerSize === '80mm' ? 216 : 168);
      const qrPayload = await generateEscPosBitmap(
        qrDataUrl,
        printerSize === '80mm' ? 216 : 168,
        true
      );
      if (qrPayload.length > 0) {
        pushCmd(CMD_ALIGN_CENTER);
        pushCmd(CMD_BOLD_ON);
        pushText('SCAN & PAY VIA UPI\n');
        pushCmd(CMD_BOLD_OFF);
        pushCmd(qrPayload);
        pushText(`\nUPI ID: ${activeUpiId}\n`);
        pushText(dashedDivider);
      }
    } catch (err) {}
  }

  // Footer lines with native ESC/POS bold on customer name
  const activeCustomerName =
    receiptConfig?.showCustomerDetails && invoiceData?.customer?.name
      ? invoiceData.customer.name
      : '';
  const footerLineSegments = getReceiptFooterLines(
    receiptConfig?.footerText || 'Thank You . Visit again!!',
    activeCustomerName
  );

  for (const segments of footerLineSegments) {
    for (const seg of segments) {
      if (seg.bold) {
        pushCmd(CMD_BOLD_ON);
        pushText(seg.text);
        pushCmd(CMD_BOLD_OFF);
      } else {
        pushText(seg.text);
      }
    }
    pushText('\n');
  }

  pushText('\n\n\n\n');
  pushCmd(CMD_PAPER_CUT);

  const totalLength = payloadChunks.reduce((acc, chunk) => acc + chunk.length, 0);
  const finalPayload = new Uint8Array(totalLength);
  let offset = 0;
  payloadChunks.forEach((chunk) => {
    finalPayload.set(chunk, offset);
    offset += chunk.length;
  });

  return finalPayload;
};

export const printRasterReceipt = async ({
  printCharacteristic,
  storeDetails,
  printerSize,
  receiptConfig,
  invoiceData,
}) => {
  const payload = await buildRasterReceiptPackets({
    storeDetails,
    printerSize,
    receiptConfig,
    invoiceData,
  });
  await sendBlePayload(printCharacteristic, payload);
};

export const printEscPosTextReceipt = async ({
  printCharacteristic,
  storeDetails,
  printerSize,
  receiptConfig,
  invoiceData,
}) => {
  const payload = await buildEscPosTextPackets({
    storeDetails,
    printerSize,
    receiptConfig,
    invoiceData,
  });
  await sendBlePayload(printCharacteristic, payload);
};

/**
 * Unified Receipt Printer: routes to Graphics/Canvas or Text/ESC-POS Bytes
 * based on the selected method in Hardware settings.
 */
export const printReceipt = async (params) => {
  const method = params?.receiptConfig?.printMethod || 'graphics';
  if (method === 'bytes') {
    return printEscPosTextReceipt(params);
  }
  return printRasterReceipt(params);
};