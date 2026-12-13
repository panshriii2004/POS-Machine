import React, { useState, useRef } from 'react';
import { useReactToPrint } from 'react-to-print';
import { printReceipt, getReceiptFooterLines } from './utils/printer';

const roundAmt = (val) => Math.round(Number(val) || 0) || 0;

const findTargetProductIndex = (productList, item) => {
  if (!Array.isArray(productList) || !item) return -1;

  if (item.id !== undefined && item.id !== null) {
    const byId = productList.findIndex(
      (p) => p.id !== undefined && p.id !== null && String(p.id) === String(item.id)
    );
    if (byId !== -1) return byId;
  }

  if (item.barcode) {
    const byBarcode = productList.findIndex(
      (p) => p.barcode && String(p.barcode).trim() === String(item.barcode).trim()
    );
    if (byBarcode !== -1) return byBarcode;
  }

  if (item.name) {
    const byName = productList.findIndex(
      (p) => p.name && p.name.trim().toLowerCase() === item.name.trim().toLowerCase()
    );
    if (byName !== -1) return byName;
  }

  return -1;
};

const isMultiBill = (bill) =>
  bill?.paymentMethod === 'Multi' || bill?.paymentMethod === 'Multi Payment';

const getMultiSplitEntries = (bill) => {
  if (!isMultiBill(bill) || !bill?.paymentSplit) return [];
  const cash = roundAmt(bill.paymentSplit.cash);
  const online = roundAmt(bill.paymentSplit.online);
  const credit = roundAmt(bill.paymentSplit.credit);

  return [
    cash > 0 && { label: 'Cash', amount: cash, badgeClass: 'bg-green-50 text-green-700 border-green-200' },
    online > 0 && { label: 'Online', amount: online, badgeClass: 'bg-blue-50 text-blue-700 border-blue-200' },
    credit > 0 && { label: 'Credit', amount: credit, badgeClass: 'bg-orange-50 text-orange-700 border-orange-200' },
  ].filter(Boolean);
};

const recalculateSessionTotals = (session, nextItems) => {
  if (!nextItems || nextItems.length === 0) return null;
  const rawCombinedSubTotal = nextItems.reduce((sum, i) => sum + i.rate * i.qty, 0);
  const combinedDiscount = rawCombinedSubTotal * ((session.discountPercent || 0) / 100);
  const combinedAfterDiscount = rawCombinedSubTotal - combinedDiscount;
  const combinedGst = combinedAfterDiscount * ((session.gstPercent || 0) / 100);
  const combinedRefundTotal = combinedAfterDiscount + combinedGst;
  const combinedTotalQty = nextItems.reduce((sum, i) => sum + i.qty, 0);

  return {
    ...session,
    items: nextItems,
    totalQty: combinedTotalQty,
    subTotal: roundAmt(rawCombinedSubTotal),
    discountAmount: roundAmt(combinedDiscount),
    gstAmount: roundAmt(combinedGst),
    refundTotal: roundAmt(combinedRefundTotal),
  };
};

export default function History({ 
  currentUser, 
  billHistory, setBillHistory, products, setProducts, 
  setActiveTab, carts, setCarts, setActiveCartId,
  isSidebarHidden, showSidebar,
  printCharacteristic, printerSize = '58mm', receiptConfig = {}, storeDetails = {}
}) {
  const [selectedBillId, setSelectedBillId] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [paymentFilter, setPaymentFilter] = useState('All');
  const [isPrinting, setIsPrinting] = useState(false);

  // Combined Return Invoice state (accumulates multiple returned items for the same bill)
  const [activeReturnSession, setActiveReturnSession] = useState(null);
  const [showReturnPreview, setShowReturnPreview] = useState(false);
  const [isPrintingReturn, setIsPrintingReturn] = useState(false);
  const returnReceiptRef = useRef(null);

  const selectedBill = selectedBillId
    ? billHistory.find((b) => String(b.id) === String(selectedBillId)) || null
    : null;

  const receiptScreenWidth = printerSize === '58mm' ? '260px' : '320px';
  const receiptPaperWidth = printerSize === '58mm' ? '58mm' : '80mm';
  const receiptFontFamily = '"Segoe UI", Arial, Helvetica, sans-serif';
  const receiptTextSize = printerSize === '58mm' ? '10px' : '12px';
  const receiptSmallTextSize = printerSize === '58mm' ? '9px' : '11px';
  const receiptHeaderSize = printerSize === '58mm' ? '18px' : '22px';
  const receiptTitleSize = printerSize === '58mm' ? '14px' : '16px';
  const receiptTotalSize = printerSize === '58mm' ? '20px' : '26px';

  const handleCloseBillDetails = () => {
    setSelectedBillId(null);
    setActiveReturnSession(null);
    setShowReturnPreview(false);
  };

  const handlePrintReturnDialog = useReactToPrint({
    contentRef: returnReceiptRef,
    documentTitle: `Return_Receipt_${activeReturnSession?.invoiceId || '000000'}`,
    pageStyle: `@page { size: ${receiptPaperWidth} 297mm; margin: 0; }`,
    onAfterPrint: () => {
      setShowReturnPreview(false);
      setActiveReturnSession(null);
    },
  });

  const handleDirectPrintReturn = async () => {
    if (!activeReturnSession) return;
    const isBtConnected =
      printCharacteristic &&
      printCharacteristic.service?.device?.gatt?.connected !== false;

    if (!isBtConnected) {
      handlePrintReturnDialog();
      return;
    }

    setIsPrintingReturn(true);
    try {
      await printReceipt({
        printCharacteristic,
        storeDetails,
        printerSize,
        receiptConfig,
        invoiceData: {
          receiptTitle: 'RETURN INVOICE',
          isReturn: true,
          totalLabel: 'Refund',
          dateTime: activeReturnSession.returnDateTime,
          invoiceNo: `#${activeReturnSession.invoiceId}`,
          customer: activeReturnSession.customerName
            ? {
                name: activeReturnSession.customerName,
                contact: activeReturnSession.customerPhone || '',
              }
            : null,
          items: activeReturnSession.items.map((item) => ({
            name: item.name,
            unit: item.unit || 'pc',
            qty: item.qty,
            mrp: roundAmt(item.mrp),
            rate: roundAmt(item.rate),
            total: roundAmt(item.total),
          })),
          totalItems: activeReturnSession.items.length,
          totalQty: activeReturnSession.totalQty,
          subTotal: activeReturnSession.subTotal,
          discountAmount: activeReturnSession.discountAmount,
          gstAmount: activeReturnSession.gstAmount,
          grandTotal: activeReturnSession.refundTotal,
          savedAmount: 0,
          paymentMode: activeReturnSession.refundMode,
          paymentSplit: null,
        },
      });
      setShowReturnPreview(false);
      setActiveReturnSession(null);
    } catch (error) {
      console.error('Return direct printing failed, falling back to system dialog:', error);
      handlePrintReturnDialog();
    } finally {
      setIsPrintingReturn(false);
    }
  };

  const printViaDeviceDialog = (bill) => {
    const storeName = receiptConfig?.headerText || storeDetails?.name || 'CHITRANJAN CLOTH STORE';
    const storeAddress = storeDetails?.address || '';
    const storePhone = receiptConfig?.showPhone && storeDetails?.phone ? storeDetails.phone : '';
    const storeGstin = receiptConfig?.showGst && storeDetails?.gstNo ? storeDetails.gstNo : '';
    const splitEntries = getMultiSplitEntries(bill);

    const itemsRows = bill.items.map(item => {
      const returnedText = item.returnedQty > 0 ? ` <span style="color:#dc2626;font-size:11px;">(Returned: ${item.returnedQty})</span>` : '';
      return `
        <tr>
          <td style="padding:6px 0;border-bottom:1px dashed #ccc;">
            ${item.name}${returnedText}<br/>
            <span style="font-size:11px;color:#555;">@ ₹${item.price.toFixed(2)}</span>
          </td>
          <td style="padding:6px 4px;text-align:center;border-bottom:1px dashed #ccc;">${item.quantity}</td>
          <td style="padding:6px 0;text-align:right;border-bottom:1px dashed #ccc;font-weight:bold;">₹${(item.price * item.quantity).toFixed(2)}</td>
        </tr>
      `;
    }).join('');

    const netTotal = bill.total - (bill.refundTotal || 0);
    const paymentDisplay = splitEntries.length > 0
      ? `Multi (${splitEntries.map(s => `${s.label}: ₹${s.amount}`).join(' | ')})`
      : (bill.paymentMethod || 'Cash');

    const receiptHtml = `
      <!DOCTYPE html>
      <html>
        <head>
          <title>Invoice #${bill.id}</title>
          <style>
            body {
              font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif;
              width: 300px;
              margin: 0 auto;
              padding: 12px;
              color: #111;
              font-size: 12px;
            }
            .center { text-align: center; }
            .divider { border-top: 1px dashed #333; margin: 8px 0; }
            table { width: 100%; border-collapse: collapse; }
            .totals td { padding: 3px 0; }
            @media print {
              body { width: 100%; max-width: ${printerSize}; margin: 0; padding: 4px; }
            }
          </style>
        </head>
        <body>
          <div class="center">
            <div style="font-size:16px;font-weight:800;letter-spacing:0.5px;">${storeName}</div>
            ${storeAddress ? `<div style="font-size:11px;margin-top:2px;">${storeAddress}</div>` : ''}
            ${storePhone ? `<div style="font-size:11px;">Tel: +91 ${storePhone}</div>` : ''}
            ${storeGstin ? `<div style="font-size:11px;">GSTIN: ${storeGstin}</div>` : ''}
            <div style="font-size:11px;font-weight:bold;margin-top:4px;text-transform:uppercase;">Invoice (Reprint)</div>
          </div>
          <div class="divider"></div>
          <div>
            <div><strong>Invoice:</strong> #${bill.id}</div>
            <div><strong>Date:</strong> ${bill.date}</div>
            ${bill.cashierName ? `<div><strong>Cashier:</strong> ${bill.cashierName}</div>` : ''}
            <div><strong>Payment:</strong> ${paymentDisplay}</div>
            <div><strong>Customer:</strong> ${bill.customerName || 'Walk-in Customer'}</div>
            ${bill.customerPhone && bill.customerPhone !== 'N/A' ? `<div><strong>Phone:</strong> ${bill.customerPhone}</div>` : ''}
          </div>
          <div class="divider"></div>
          <table>
            <thead>
              <tr style="border-bottom:1px solid #333;font-size:11px;text-transform:uppercase;">
                <th style="text-align:left;padding-bottom:4px;">Item</th>
                <th style="text-align:center;padding-bottom:4px;">Qty</th>
                <th style="text-align:right;padding-bottom:4px;">Total</th>
              </tr>
            </thead>
            <tbody>${itemsRows}</tbody>
          </table>
          <div class="divider"></div>
          <table class="totals">
            <tr>
              <td>Subtotal:</td>
              <td style="text-align:right;">₹${(bill.subtotal ?? bill.total).toFixed(2)}</td>
            </tr>
            ${bill.discountAmount > 0 ? `<tr><td>Discount (${bill.discountPercent}%):</td><td style="text-align:right;">-₹${bill.discountAmount.toFixed(2)}</td></tr>` : ''}
            ${bill.gstAmount > 0 ? `<tr><td>GST (${bill.gstPercent}%):</td><td style="text-align:right;">+₹${bill.gstAmount.toFixed(2)}</td></tr>` : ''}
            <tr style="font-size:14px;font-weight:bold;border-top:1px solid #333;">
              <td style="padding-top:6px;">Original Total:</td>
              <td style="text-align:right;padding-top:6px;">₹${bill.total.toFixed(2)}</td>
            </tr>
            ${bill.refundTotal > 0 ? `
              <tr style="color:#dc2626;font-weight:bold;"><td>Total Refunded:</td><td style="text-align:right;">-₹${bill.refundTotal.toFixed(2)}</td></tr>
              <tr style="font-size:14px;font-weight:bold;"><td>Net Paid:</td><td style="text-align:right;">₹${netTotal.toFixed(2)}</td></tr>
            ` : ''}
          </table>
          <div class="divider"></div>
          <div class="center" style="font-size:11px;margin-top:6px;white-space:pre-wrap;">${receiptConfig?.footerText || 'Thank you for shopping with us!'}</div>
        </body>
      </html>
    `;

    const printWindow = window.open('', '_blank', 'width=400,height=650');
    if (printWindow) {
      printWindow.document.open();
      printWindow.document.write(receiptHtml);
      printWindow.document.close();
      printWindow.focus();
      setTimeout(() => {
        printWindow.print();
        printWindow.close();
      }, 250);
    } else {
      window.print();
    }
  };

  const handlePrintBill = async (bill) => {
    const isBtConnected =
      printCharacteristic &&
      printCharacteristic.service?.device?.gatt?.connected !== false;

    if (isBtConnected) {
      setIsPrinting(true);
      try {
        const totalQty = bill.items.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0);
        const rawTotalMrp = bill.items.reduce(
          (sum, item) => sum + roundAmt(item.basePrice || item.mrp || item.price) * (Number(item.quantity) || 0),
          0
        );
        const subTotalRounded = roundAmt(bill.subtotal ?? bill.total);
        const discountRounded = roundAmt(bill.discountAmount);
        const gstRounded = roundAmt(bill.gstAmount);
        const grandTotalRounded = roundAmt(bill.total);
        const totalSavings = roundAmt(Math.max(0, rawTotalMrp - subTotalRounded) + discountRounded);

        const splitEntries = getMultiSplitEntries(bill);
        const formattedPaymentMode = splitEntries.length > 0
          ? `Multi (${splitEntries.map(s => `${s.label}: Rs ${s.amount}`).join(' | ')})`
          : (bill.paymentMethod || 'Cash');

        const hasCustomer =
          bill.customerName &&
          bill.customerName.trim() !== '' &&
          bill.customerName !== 'Walk-in Customer';

        await printReceipt({
          printCharacteristic,
          storeDetails,
          printerSize,
          receiptConfig,
          invoiceData: {
            receiptTitle: 'INVOICE',
            dateTime: bill.date,
            invoiceNo: `#${bill.id}`,
            customer: hasCustomer
              ? {
                  name: bill.customerName.trim(),
                  contact: bill.customerPhone && bill.customerPhone !== 'N/A' ? bill.customerPhone : '',
                }
              : null,
            items: bill.items.map((item) => ({
              name: `${item.name}${item.returnedQty > 0 ? ` [R:${item.returnedQty}]` : ''}`,
              unit: item.unit || 'pc',
              qty: item.quantity,
              mrp: roundAmt(item.basePrice || item.mrp || item.price),
              rate: roundAmt(item.price),
              total: roundAmt(item.price * item.quantity),
            })),
            totalItems: bill.items.length,
            totalQty,
            subTotal: subTotalRounded,
            discountAmount: discountRounded,
            gstAmount: gstRounded,
            grandTotal: grandTotalRounded,
            savedAmount: totalSavings,
            paymentMode: formattedPaymentMode,
            paymentSplit: isMultiBill(bill) && bill.paymentSplit
              ? {
                  cash: roundAmt(bill.paymentSplit.cash),
                  online: roundAmt(bill.paymentSplit.online),
                  credit: roundAmt(bill.paymentSplit.credit),
                }
              : null,
          },
        });
        return;
      } catch (error) {
        console.error('Bluetooth reprint failed, falling back to system dialog:', error);
      } finally {
        setIsPrinting(false);
      }
    }

    printViaDeviceDialog(bill);
  };

  const handleReturnItem = (billId, item) => {
    const maxToReturn = (Number(item.quantity) || 0) - (Number(item.returnedQty) || 0);
    if (maxToReturn <= 0) return alert("All quantities of this item have already been returned.");

    const input = window.prompt(`How many '${item.name}' would you like to return? (Max: ${maxToReturn})`, String(maxToReturn));
    if (!input) return;

    const qtyToReturn = parseInt(input, 10);
    if (isNaN(qtyToReturn) || qtyToReturn <= 0 || qtyToReturn > maxToReturn) {
      return alert("Invalid quantity entered.");
    }

    const bill = billHistory.find(b => String(b.id) === String(billId));
    if (!bill) return;

    const rawRefundSubtotal = item.price * qtyToReturn;
    const discountAmount = rawRefundSubtotal * ((bill?.discountPercent || 0) / 100);
    const discountedRefund = rawRefundSubtotal - discountAmount;
    const gstAmount = discountedRefund * ((bill?.gstPercent || 0) / 100);
    const finalRefund = discountedRefund + gstAmount;

    setBillHistory((prevHistory) =>
      prevHistory.map((b) => {
        if (String(b.id) !== String(billId)) return b;
        const updatedItems = b.items.map((i) => {
          if (String(i.id) !== String(item.id)) return i;
          const newReturnedQty = (Number(i.returnedQty) || 0) + qtyToReturn;
          return {
            ...i,
            returnedQty: newReturnedQty,
            returned: newReturnedQty >= (Number(i.quantity) || 0),
            returnDate: new Date().toLocaleDateString(),
          };
        });

        const newRefundTotal = (Number(b.refundTotal) || 0) + finalRefund;
        return { ...b, items: updatedItems, refundTotal: newRefundTotal };
      })
    );

    setProducts((prevProducts) => {
      const targetIdx = findTargetProductIndex(prevProducts, item);
      if (targetIdx === -1) return prevProducts;
      return prevProducts.map((p, idx) => {
        if (idx !== targetIdx) return p;
        const currentStock = Number(p.stock) || 0;
        return { ...p, stock: currentStock + qtyToReturn };
      });
    });

    // Merge this returned item into the single combined Return Invoice for this bill
    const returnDateTime = new Date().toLocaleString('en-GB', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });

    const hasCustomer =
      bill.customerName &&
      bill.customerName.trim() !== '' &&
      bill.customerName !== 'Walk-in Customer';

    setActiveReturnSession((prev) => {
      const baseSession =
        prev && String(prev.invoiceId) === String(bill.id)
          ? prev
          : {
              invoiceId: bill.id,
              returnDateTime,
              customerName: hasCustomer ? bill.customerName.trim() : '',
              customerPhone: bill.customerPhone && bill.customerPhone !== 'N/A' ? bill.customerPhone : '',
              items: [],
              discountPercent: Number(bill.discountPercent) || 0,
              gstPercent: Number(bill.gstPercent) || 0,
              refundMode: isMultiBill(bill) ? 'Multi / Cash' : (bill.paymentMethod || 'Cash'),
            };

      const existingIdx = baseSession.items.findIndex((i) => String(i.id) === String(item.id));
      let nextItems;
      if (existingIdx !== -1) {
        nextItems = baseSession.items.map((existing, idx) => {
          if (idx !== existingIdx) return existing;
          const combinedQty = existing.qty + qtyToReturn;
          return {
            ...existing,
            qty: combinedQty,
            total: roundAmt(existing.rate * combinedQty),
          };
        });
      } else {
        nextItems = [
          ...baseSession.items,
          {
            id: item.id,
            barcode: item.barcode || '',
            name: item.name,
            unit: item.unit || 'pc',
            qty: qtyToReturn,
            mrp: roundAmt(item.basePrice || item.mrp || item.price),
            rate: roundAmt(item.price),
            total: roundAmt(rawRefundSubtotal),
          },
        ];
      }

      return recalculateSessionTotals(
        { ...baseSession, returnDateTime },
        nextItems
      );
    });

    setShowReturnPreview(true);
  };

  // Undo a single item return (all or partial returned qty)
  const handleUndoReturnItem = (billId, item) => {
    const currentReturned = Number(item.returnedQty) || 0;
    if (currentReturned <= 0) return;

    let qtyToUndo = currentReturned;
    if (currentReturned > 1) {
      const input = window.prompt(
        `How many returned '${item.name}' would you like to undo? (Returned: ${currentReturned})`,
        String(currentReturned)
      );
      if (!input) return;
      qtyToUndo = parseInt(input, 10);
      if (isNaN(qtyToUndo) || qtyToUndo <= 0 || qtyToUndo > currentReturned) {
        return alert("Invalid quantity entered.");
      }
    } else {
      if (!window.confirm(`Undo return of 1 '${item.name}'?`)) return;
    }

    const bill = billHistory.find((b) => String(b.id) === String(billId));
    if (!bill) return;

    const rawUndoSubtotal = item.price * qtyToUndo;
    const discountAmount = rawUndoSubtotal * ((bill?.discountPercent || 0) / 100);
    const discountedUndo = rawUndoSubtotal - discountAmount;
    const gstAmount = discountedUndo * ((bill?.gstPercent || 0) / 100);
    const refundToRevert = discountedUndo + gstAmount;

    setBillHistory((prevHistory) =>
      prevHistory.map((b) => {
        if (String(b.id) !== String(billId)) return b;
        const updatedItems = b.items.map((i) => {
          if (String(i.id) !== String(item.id)) return i;
          const remainingReturnedQty = Math.max(0, (Number(i.returnedQty) || 0) - qtyToUndo);
          const { returnDate, ...restItem } = i;
          return {
            ...restItem,
            returnedQty: remainingReturnedQty,
            returned: remainingReturnedQty > 0 && remainingReturnedQty >= (Number(i.quantity) || 0),
            ...(remainingReturnedQty > 0 && returnDate ? { returnDate } : {}),
          };
        });

        const hasAnyRemainingReturns = updatedItems.some((i) => (Number(i.returnedQty) || 0) > 0);
        const updatedRefundTotal = hasAnyRemainingReturns
          ? Math.max(0, (Number(b.refundTotal) || 0) - refundToRevert)
          : 0;

        return {
          ...b,
          items: updatedItems,
          refundTotal: updatedRefundTotal,
        };
      })
    );

    setProducts((prevProducts) => {
      const targetIdx = findTargetProductIndex(prevProducts, item);
      if (targetIdx === -1) return prevProducts;
      return prevProducts.map((p, idx) => {
        if (idx !== targetIdx) return p;
        const currentStock = Number(p.stock) || 0;
        return { ...p, stock: Math.max(0, currentStock - qtyToUndo) };
      });
    });

    // Also remove/adjust the undone quantity from the active return session if present
    setActiveReturnSession((prev) => {
      if (!prev || String(prev.invoiceId) !== String(billId)) return prev;
      const nextItems = prev.items
        .map((existing) => {
          if (String(existing.id) !== String(item.id)) return existing;
          const remainingQty = existing.qty - qtyToUndo;
          if (remainingQty <= 0) return null;
          return {
            ...existing,
            qty: remainingQty,
            total: roundAmt(existing.rate * remainingQty),
          };
        })
        .filter(Boolean);

      const recalculated = recalculateSessionTotals(prev, nextItems);
      if (!recalculated) setShowReturnPreview(false);
      return recalculated;
    });
  };

  // Undo the entire current return session batch in one action
  const handleUndoCurrentReturnSession = () => {
    if (!activeReturnSession || activeReturnSession.items.length === 0) return;
    if (
      !window.confirm(
        `Undo all ${activeReturnSession.items.length} returned item(s) in this return batch?`
      )
    ) {
      return;
    }

    const billId = activeReturnSession.invoiceId;
    const bill = billHistory.find((b) => String(b.id) === String(billId));
    if (!bill) {
      setActiveReturnSession(null);
      setShowReturnPreview(false);
      return;
    }

    const sessionEntries = activeReturnSession.items.map((sessionItem) => {
      const billItem = bill.items.find((bi) => String(bi.id) === String(sessionItem.id));
      return {
        id: sessionItem.id,
        barcode: billItem?.barcode || sessionItem.barcode || '',
        name: billItem?.name || sessionItem.name || '',
        qty: Number(sessionItem.qty) || 0,
      };
    });

    const undoMap = new Map(sessionEntries.map((entry) => [String(entry.id), entry.qty]));

    const rawUndoSubtotal = activeReturnSession.items.reduce(
      (sum, i) => sum + i.rate * i.qty,
      0
    );
    const discountAmount = rawUndoSubtotal * ((bill?.discountPercent || 0) / 100);
    const discountedUndo = rawUndoSubtotal - discountAmount;
    const gstAmount = discountedUndo * ((bill?.gstPercent || 0) / 100);
    const refundToRevert = discountedUndo + gstAmount;

    setBillHistory((prevHistory) =>
      prevHistory.map((b) => {
        if (String(b.id) !== String(billId)) return b;
        const updatedItems = b.items.map((i) => {
          const qtyToUndo = undoMap.get(String(i.id)) || 0;
          if (qtyToUndo <= 0) return i;
          const remainingReturnedQty = Math.max(0, (Number(i.returnedQty) || 0) - qtyToUndo);
          const { returnDate, ...restItem } = i;
          return {
            ...restItem,
            returnedQty: remainingReturnedQty,
            returned: remainingReturnedQty > 0 && remainingReturnedQty >= (Number(i.quantity) || 0),
            ...(remainingReturnedQty > 0 && returnDate ? { returnDate } : {}),
          };
        });

        const hasAnyRemainingReturns = updatedItems.some((i) => (Number(i.returnedQty) || 0) > 0);
        const updatedRefundTotal = hasAnyRemainingReturns
          ? Math.max(0, (Number(b.refundTotal) || 0) - refundToRevert)
          : 0;

        return {
          ...b,
          items: updatedItems,
          refundTotal: updatedRefundTotal,
        };
      })
    );

    setProducts((prevProducts) => {
      const updated = [...prevProducts];
      sessionEntries.forEach((entry) => {
        if (entry.qty <= 0) return;
        const targetIdx = findTargetProductIndex(updated, entry);
        if (targetIdx !== -1) {
          const currentStock = Number(updated[targetIdx].stock) || 0;
          updated[targetIdx] = {
            ...updated[targetIdx],
            stock: Math.max(0, currentStock - entry.qty),
          };
        }
      });
      return updated;
    });

    setActiveReturnSession(null);
    setShowReturnPreview(false);
  };

  const handleReopenInPOS = (bill) => {
    if (!window.confirm("This will void this bill and open the items in the Register so you can edit the sale. Proceed?")) return;

    setBillHistory((prevHistory) => prevHistory.filter((b) => String(b.id) !== String(bill.id)));

    const itemsForCart = bill.items
      .filter(i => (i.quantity - (i.returnedQty || 0)) > 0)
      .map(i => ({ ...i, quantity: i.quantity - (i.returnedQty || 0), returnedQty: 0, returned: false }));
    
    const multi = isMultiBill(bill);
    const reopenedCart = {
      id: Date.now(),
      invoiceId: bill.id,
      title: `Reopened #${bill.id}`,
      invoice: itemsForCart,
      customerName: bill.customerName === 'Walk-in Customer' ? '' : bill.customerName,
      customerPhone: bill.customerPhone === 'N/A' ? '' : bill.customerPhone,
      discountPercent: bill.discountPercent === 0 ? '' : bill.discountPercent,
      gstPercent: bill.gstPercent === 0 ? '' : bill.gstPercent,
      paymentMethod: multi ? 'Multi' : (bill.paymentMethod || 'Cash'),
      splitCash: multi && bill.paymentSplit?.cash ? String(roundAmt(bill.paymentSplit.cash)) : '',
      splitOnline: multi && bill.paymentSplit?.online ? String(roundAmt(bill.paymentSplit.online)) : '',
      splitCredit: multi && bill.paymentSplit?.credit ? String(roundAmt(bill.paymentSplit.credit)) : '',
    };

    setCarts((prevCarts) => [...prevCarts, reopenedCart]);
    setActiveCartId(reopenedCart.id);

    handleCloseBillDetails();
    setActiveTab('POS'); 
  };

  const filteredHistory = billHistory.filter(bill => {
    if (currentUser?.role === 'operator' && bill.cashierId !== currentUser.id) {
      return false; 
    }

    const matchesPayment =
      paymentFilter === 'All' ||
      (paymentFilter === 'Multi' ? isMultiBill(bill) : bill.paymentMethod === paymentFilter);
    
    const query = searchQuery.toLowerCase().trim();
    const cleanBillId = bill.id.toLowerCase().replace('#', '');
    const cleanQuery = query.replace('#', '');

    const matchesSearch = 
      cleanBillId.includes(cleanQuery) ||
      (bill.customerName && bill.customerName.toLowerCase().includes(query)) ||
      (bill.customerPhone && bill.customerPhone.includes(query));

    return matchesPayment && matchesSearch;
  });

  if (selectedBill) {
    const selectedSplitEntries = getMultiSplitEntries(selectedBill);
    const isBtReady =
      printCharacteristic &&
      printCharacteristic.service?.device?.gatt?.connected !== false;
    const hasActiveSessionForBill =
      activeReturnSession &&
      String(activeReturnSession.invoiceId) === String(selectedBill.id) &&
      activeReturnSession.items.length > 0;

    return (
      <div className="p-6 h-full flex flex-col gap-6 overflow-y-auto bg-slate-50 font-sans relative">
        {isSidebarHidden && (
          <button 
            onClick={showSidebar}
            className="absolute top-4 left-4 z-50 p-2 md:p-3 bg-slate-900 text-white rounded-xl shadow-2xl hover:bg-slate-800 transition-all hover:scale-105 print:hidden"
            title="Show Menu"
          >
            <svg className="w-5 h-5 md:w-6 md:h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M4 6h16M4 12h16M4 18h16" /></svg>
          </button>
        )}

        {/* COMBINED RETURN INVOICE PREVIEW MODAL */}
        {showReturnPreview && hasActiveSessionForBill && (
          <div className="fixed inset-0 bg-black/60 z-50 flex flex-col items-center justify-center p-4 backdrop-blur-sm">
            <div className="bg-slate-100 p-4 md:p-6 rounded-2xl shadow-2xl flex flex-col items-center max-h-[90vh] overflow-y-auto w-full max-w-sm relative">
              <button
                onClick={() => setShowReturnPreview(false)}
                className="absolute top-3 right-3 w-8 h-8 flex items-center justify-center bg-slate-200 hover:bg-red-500 hover:text-white rounded-full text-slate-600 font-bold transition-colors shadow-sm"
                title="Minimize Preview to Add More Items"
              >
                ✕
              </button>

              <div className="text-xs font-bold uppercase tracking-wider text-red-600 bg-red-100 border border-red-200 px-3 py-1 rounded-full">
                Return Invoice Preview ({activeReturnSession.items.length}{' '}
                {activeReturnSession.items.length === 1 ? 'Item' : 'Items'})
              </div>

              <div
                ref={returnReceiptRef}
                className="thermal-receipt p-4 bg-white text-black shadow-sm mx-auto mt-3"
                style={{
                  width: receiptScreenWidth,
                  fontFamily: receiptFontFamily,
                  WebkitFontSmoothing: 'antialiased',
                  textRendering: 'geometricPrecision',
                }}
              >
                {receiptConfig?.logoUrl && (
                  <div className="flex justify-center mb-2">
                    <img
                      src={receiptConfig.logoUrl}
                      alt="Store Logo"
                      className="max-h-16 w-auto object-contain filter grayscale"
                    />
                  </div>
                )}

                <h2
                  className="text-center font-bold uppercase mb-1 leading-tight"
                  style={{ fontSize: receiptHeaderSize }}
                >
                  {receiptConfig?.headerText || storeDetails?.name || 'CHITRANJAN CLOTH STORE'}
                </h2>

                <div
                  className="text-center text-slate-800 mb-2 leading-tight"
                  style={{ fontSize: receiptTextSize }}
                >
                  <div>
                    {(storeDetails?.address || 'RAHOUD')
                      .replace(/shop no\.?\s*\d*,?\s*/gi, '')
                      .trim()}
                  </div>
                  {receiptConfig?.showPhone !== false && (
                    <div>Tel: +91 {storeDetails?.phone || '7566229521'}</div>
                  )}
                  {receiptConfig?.showEmail !== false && (
                    <div>Email: {storeDetails?.email || 'chitranjanclothstore121@gmail.com'}</div>
                  )}
                  {receiptConfig?.showGst && storeDetails?.gstNo && (
                    <div className="font-bold">GSTIN: {storeDetails.gstNo.toUpperCase()}</div>
                  )}
                </div>

                <div
                  className="text-center font-bold mb-2 mt-3 tracking-widest uppercase"
                  style={{ fontSize: receiptTitleSize }}
                >
                  RETURN INVOICE
                </div>

                <div
                  className="flex justify-between text-slate-800 mb-1"
                  style={{ fontSize: receiptTextSize }}
                >
                  <span>{activeReturnSession.returnDateTime}</span>
                  <span>Invoice : #{activeReturnSession.invoiceId}</span>
                </div>

                <div className="border-b border-dashed border-black mb-2"></div>

                {receiptConfig?.showCustomerDetails && activeReturnSession.customerName && (
                  <>
                    <div className="text-slate-800 mb-2" style={{ fontSize: receiptTextSize }}>
                      <div className="font-semibold">Customer Details :</div>
                      <div>Name : {activeReturnSession.customerName}</div>
                      {activeReturnSession.customerPhone && (
                        <div>Contact : {activeReturnSession.customerPhone}</div>
                      )}
                    </div>
                    <div className="border-b border-dashed border-black mb-2"></div>
                  </>
                )}

                <div
                  className="flex justify-between font-bold text-black mb-1 uppercase"
                  style={{ fontSize: receiptTextSize }}
                >
                  <span className="w-[35%]">ITEM</span>
                  <span className="w-[15%] text-center">QTY</span>
                  <span className="w-[15%] text-center">MRP</span>
                  <span className="w-[15%] text-center">RATE</span>
                  <span className="w-[20%] text-right">TOTAL</span>
                </div>
                <div className="border-b border-dashed border-black mb-2"></div>

                <div className="space-y-2 mb-2 text-slate-800" style={{ fontSize: receiptTextSize }}>
                  {activeReturnSession.items.map((item) => {
                    const itemName = `${item.name}${
                      receiptConfig?.showMeasuringUnit ? ` (${item.unit || 'pc'})` : ''
                    }`;
                    return (
                      <div key={item.id} className="flex justify-between items-start">
                        <span className="w-[35%] pr-1 break-words">{itemName}</span>
                        <span className="w-[15%] text-center">{item.qty}</span>
                        <span className="w-[15%] text-center">
                          {receiptConfig?.showMrp ? (
                            <span className="relative inline-block px-0.5 text-slate-700">
                              {item.mrp}
                              <span
                                aria-hidden="true"
                                style={{
                                  position: 'absolute',
                                  left: '-1px',
                                  right: '-1px',
                                  top: '50%',
                                  transform: 'translateY(-50%)',
                                  borderTop: '1.5px solid #000000',
                                  WebkitPrintColorAdjust: 'exact',
                                  printColorAdjust: 'exact',
                                }}
                              />
                            </span>
                          ) : (
                            '-'
                          )}
                        </span>
                        <span className="w-[15%] text-center">{item.rate}</span>
                        <span className="w-[20%] text-right">{item.total}</span>
                      </div>
                    );
                  })}
                </div>
                <div className="border-b border-dashed border-black mb-1"></div>

                <div
                  className="flex justify-end text-black font-semibold mb-1"
                  style={{ fontSize: receiptTextSize }}
                >
                  <span>Rs {activeReturnSession.subTotal}</span>
                </div>
                <div className="border-b border-dashed border-black mb-2"></div>

                <div
                  className="flex justify-between items-start text-slate-800 mb-2"
                  style={{ fontSize: receiptTextSize }}
                >
                  <div className="flex flex-col">
                    {receiptConfig?.showTotalItems && (
                      <span>Items : {activeReturnSession.items.length}</span>
                    )}
                    {receiptConfig?.showTotalQty && (
                      <span>Total Qty : {activeReturnSession.totalQty}</span>
                    )}
                  </div>
                  <div className="flex flex-col items-end">
                    <div className="flex justify-between w-[125px]">
                      <span>Sub Total</span>
                      <span>Rs {activeReturnSession.subTotal}</span>
                    </div>
                    {activeReturnSession.discountAmount > 0 && (
                      <div className="flex justify-between w-[125px] mt-1">
                        <span>Discount</span>
                        <span>-Rs {activeReturnSession.discountAmount}</span>
                      </div>
                    )}
                    {activeReturnSession.gstAmount > 0 && (
                      <div className="flex justify-between w-[125px] mt-1">
                        <span>GST</span>
                        <span>+Rs {activeReturnSession.gstAmount}</span>
                      </div>
                    )}
                  </div>
                </div>
                <div className="border-b border-dashed border-black mb-3"></div>

                <div
                  className="flex justify-center items-center gap-3 font-bold text-black mb-2"
                  style={{ fontSize: receiptTotalSize }}
                >
                  <span>Refund : Rs</span>
                  <span>{activeReturnSession.refundTotal.toFixed(2)}</span>
                </div>
                <div className="border-b border-dashed border-black mb-2"></div>

                {receiptConfig?.showPaymentMode && (
                  <>
                    <div className="text-center text-slate-800" style={{ fontSize: receiptTextSize }}>
                      <div className="mb-0.5">Refund Mode</div>
                      <div>
                        {activeReturnSession.refundMode} : Rs {activeReturnSession.refundTotal}
                      </div>
                    </div>
                    <div className="border-b border-dashed border-black mt-2 mb-3"></div>
                  </>
                )}

                <div
                  className="text-center text-slate-800 leading-snug"
                  style={{ fontSize: receiptSmallTextSize }}
                >
                  {getReceiptFooterLines(
                    receiptConfig?.footerText,
                    receiptConfig?.showCustomerDetails ? activeReturnSession.customerName : ''
                  ).map((segments, lineIdx) => (
                    <div key={lineIdx} className="min-h-[1.2em]">
                      {segments.map((seg, segIdx) =>
                        seg.bold ? (
                          <strong key={segIdx} className="font-extrabold text-black">
                            {seg.text}
                          </strong>
                        ) : (
                          <React.Fragment key={segIdx}>{seg.text}</React.Fragment>
                        )
                      )}
                    </div>
                  ))}
                </div>
              </div>

              <div className="flex gap-2 mt-5 w-full">
                <button
                  onClick={() => setShowReturnPreview(false)}
                  className="flex-1 bg-amber-100 hover:bg-amber-200 text-amber-900 border border-amber-300 font-bold py-3 px-2 rounded-xl transition shadow-sm text-xs sm:text-sm"
                >
                  + Add More Items
                </button>
                <button
                  onClick={handleDirectPrintReturn}
                  disabled={isPrintingReturn}
                  className="flex-1 bg-blue-600 disabled:bg-blue-400 text-white font-bold py-3 px-2 rounded-xl hover:bg-blue-700 transition shadow-sm text-xs sm:text-sm"
                >
                  {isPrintingReturn
                    ? 'Printing...'
                    : isBtReady
                    ? `🖨️ Direct Print (${receiptConfig?.printMethod === 'bytes' ? 'Text' : 'HD'})`
                    : '🖨️ Print Return'}
                </button>
              </div>
              <div className="flex gap-2 mt-2 w-full">
                <button
                  onClick={handleUndoCurrentReturnSession}
                  className="flex-1 bg-red-100 hover:bg-red-200 text-red-700 border border-red-200 font-bold py-2 rounded-xl transition text-xs"
                >
                  🔄 Undo Return
                </button>
                <button
                  onClick={() => {
                    setShowReturnPreview(false);
                    setActiveReturnSession(null);
                  }}
                  className="flex-1 bg-slate-200 hover:bg-slate-300 text-slate-700 font-bold py-2 rounded-xl transition text-xs"
                >
                  Done Without Printing
                </button>
              </div>
            </div>
          </div>
        )}

        <div className="bg-white p-6 rounded-2xl shadow-sm border border-slate-200 max-w-4xl mx-auto w-full mt-12 md:mt-0">
          <div className="flex justify-between items-center mb-6 border-b border-slate-200 pb-4">
            <div>
              <h2 className="text-2xl font-bold text-slate-800">Bill Details</h2>
              <p className="text-slate-500">Invoice #{selectedBill.id} • {selectedBill.date}</p>
              {selectedBill.cashierName && (
                <p className="text-xs font-bold text-slate-400 mt-1 uppercase tracking-wider">
                  Cashier: {selectedBill.cashierName}
                </p>
              )}
              <div className="text-sm font-bold text-blue-600 mt-1.5 flex flex-wrap items-center gap-2">
                <span>Paid via: {isMultiBill(selectedBill) ? 'Multi Payment' : (selectedBill.paymentMethod || 'Cash')}</span>
                {selectedBill.paymentMethod === 'Credit' && (
                  <span className="bg-orange-100 text-orange-700 px-2 py-0.5 rounded text-[10px] tracking-wider uppercase border border-orange-200">
                    Credit Account
                  </span>
                )}
                {selectedSplitEntries.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {selectedSplitEntries.map((entry) => (
                      <span
                        key={entry.label}
                        className={`px-2 py-0.5 rounded text-xs font-bold border ${entry.badgeClass}`}
                      >
                        {entry.label}: ₹{entry.amount}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>
            <button onClick={handleCloseBillDetails} className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded-lg transition print:hidden">
              ← Back to List
            </button>
          </div>

          <div className="mb-6 p-4 bg-slate-50 rounded-xl border border-slate-200 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
            <div>
              <h3 className="font-bold text-slate-700 mb-2 uppercase text-xs tracking-wider">Customer Information</h3>
              <p className="text-slate-800"><strong>Name:</strong> {selectedBill.customerName}</p>
              <p className="text-slate-800"><strong>Phone:</strong> {selectedBill.customerPhone}</p>
            </div>
            
            <div className="flex flex-col gap-2 w-full sm:w-auto print:hidden">
              <button 
                onClick={() => handleReopenInPOS(selectedBill)} 
                className="bg-blue-600 hover:bg-blue-700 text-white font-bold py-2 px-4 rounded-xl shadow-md transition-colors text-center"
              >
                ✏️ Reopen & Edit in Register
              </button>
              <button 
                onClick={() => handlePrintBill(selectedBill)} 
                disabled={isPrinting}
                className="bg-slate-800 hover:bg-slate-900 disabled:opacity-60 text-white font-bold py-2 px-4 rounded-xl shadow-md transition-colors text-center"
              >
                {isPrinting
                  ? '⏳ Printing...'
                  : isBtReady
                  ? `🖨️ Direct Print (${receiptConfig?.printMethod === 'bytes' ? 'Text' : 'HD'})`
                  : '🖨️ Print Bill'}
              </button>
            </div>
          </div>

          {/* ACTIVE MULTI-ITEM RETURN SESSION BAR */}
          {hasActiveSessionForBill && (
            <div className="mb-6 p-4 bg-red-50 border border-red-200 rounded-xl flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 print:hidden">
              <div>
                <div className="text-xs font-bold uppercase tracking-wider text-red-600">
                  Current Return Invoice Ready ({activeReturnSession.items.length}{' '}
                  {activeReturnSession.items.length === 1 ? 'Item' : 'Items'} • Qty:{' '}
                  {activeReturnSession.totalQty})
                </div>
                <div className="text-sm text-slate-700 mt-1">
                  {activeReturnSession.items
                    .map((i) => `${i.name} × ${i.qty}`)
                    .join(', ')}{' '}
                  — <strong>Refund: ₹{activeReturnSession.refundTotal.toFixed(2)}</strong>
                </div>
              </div>
              <div className="flex flex-wrap gap-2 w-full sm:w-auto">
                <button
                  onClick={() => setShowReturnPreview(true)}
                  className="flex-1 sm:flex-initial bg-red-600 hover:bg-red-700 text-white font-bold py-2 px-4 rounded-xl shadow-sm transition-colors text-sm"
                >
                  🧾 Preview & Print Return Invoice
                </button>
                <button
                  onClick={handleUndoCurrentReturnSession}
                  className="bg-amber-100 hover:bg-amber-200 text-amber-900 border border-amber-300 font-bold py-2 px-3 rounded-xl text-xs transition-colors"
                  title="Undo all items in this return batch"
                >
                  🔄 Undo All
                </button>
              </div>
            </div>
          )}

          <h3 className="font-bold text-slate-700 mb-3 uppercase text-xs tracking-wider">Purchased Items</h3>
          <table className="w-full text-left mb-6">
            <thead>
              <tr className="bg-slate-100 text-slate-500 text-sm">
                <th className="p-3 rounded-tl-lg">Item</th>
                <th className="p-3 text-center">Purchased</th>
                <th className="p-3 text-center text-red-500">Returned</th>
                <th className="p-3 text-right">Total</th>
                <th className="p-3 text-center rounded-tr-lg print:hidden">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {selectedBill.items.map((item) => {
                const returnedQty = Number(item.returnedQty) || 0;
                const isFullyReturned = item.returned || returnedQty >= item.quantity;

                return (
                  <tr key={item.id} className={isFullyReturned ? "bg-red-50/50" : ""}>
                    <td className="p-3 font-medium text-slate-800">
                      <span className={isFullyReturned ? "line-through text-slate-500" : ""}>{item.name}</span> <br/>
                      <span className="text-xs text-slate-500 font-normal">@ ₹{item.price.toFixed(2)}/ea</span>
                    </td>
                    <td className="p-3 text-center font-bold text-slate-800">{item.quantity}</td>
                    <td className="p-3 text-center font-bold text-red-500">{returnedQty > 0 ? returnedQty : "-"}</td>
                    <td className="p-3 text-right font-bold text-slate-800">
                      <span className={isFullyReturned ? "line-through text-slate-400" : ""}>
                        ₹{(item.price * item.quantity).toFixed(2)}
                      </span>
                    </td>
                    <td className="p-3 text-center print:hidden">
                      <div className="flex items-center justify-center gap-1.5 flex-wrap">
                        {isFullyReturned ? (
                          <span className="text-xs font-bold text-red-600 bg-red-100 py-1 px-2 rounded-md">Fully Returned</span>
                        ) : (
                          <button
                            onClick={() => handleReturnItem(selectedBill.id, item)}
                            className="text-xs font-bold bg-slate-200 hover:bg-red-500 hover:text-white text-slate-700 py-1.5 px-3 rounded-md transition-colors"
                          >
                            ↩️ Return
                          </button>
                        )}
                        {returnedQty > 0 && (
                          <button
                            onClick={() => handleUndoReturnItem(selectedBill.id, item)}
                            className="text-xs font-bold bg-amber-100 hover:bg-amber-500 hover:text-white text-amber-800 border border-amber-300 py-1.5 px-2.5 rounded-md transition-colors"
                            title="Undo accidental return"
                          >
                            🔄 Undo
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          <div className="border-t-2 border-slate-200 pt-4 w-72 ml-auto">
            <div className="flex justify-between text-slate-500 mb-2"><span>Original Subtotal:</span><span>₹{selectedBill.subtotal?.toFixed(2) || "0.00"}</span></div>
            {selectedBill.discountAmount > 0 && <div className="flex justify-between text-slate-500 mb-2"><span>Discount ({selectedBill.discountPercent}%):</span><span className="text-red-400">-₹{selectedBill.discountAmount.toFixed(2)}</span></div>}
            {selectedBill.gstAmount > 0 && <div className="flex justify-between text-slate-500 mb-2"><span>GST ({selectedBill.gstPercent}%):</span><span className="text-emerald-500">+₹{selectedBill.gstAmount.toFixed(2)}</span></div>}
            <div className="flex justify-between text-lg font-bold text-slate-900 border-t border-slate-200 pt-2 mt-2"><span>Original Total:</span><span>₹{selectedBill.total.toFixed(2)}</span></div>
            {selectedBill.refundTotal > 0 && <div className="flex justify-between text-lg font-bold text-red-500 mt-2 p-2 bg-red-50 rounded-lg border border-red-100"><span>Total Refunded:</span><span>-₹{selectedBill.refundTotal.toFixed(2)}</span></div>}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="p-6 h-full flex flex-col gap-6 overflow-y-auto bg-slate-50 font-sans relative">
      {isSidebarHidden && (
        <button 
          onClick={showSidebar}
          className="absolute top-4 left-4 z-50 p-2 md:p-3 bg-slate-900 text-white rounded-xl shadow-2xl hover:bg-slate-800 transition-all hover:scale-105"
          title="Show Menu"
        >
          <svg className="w-5 h-5 md:w-6 md:h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M4 6h16M4 12h16M4 18h16" /></svg>
        </button>
      )}

      <div className="bg-white p-6 rounded-2xl shadow-sm border border-slate-200 mt-12 md:mt-0">
        <div className="flex flex-col md:flex-row justify-between items-start md:items-center mb-6 gap-4 border-b border-slate-100 pb-4">
          <h2 className="text-2xl font-bold text-slate-800">📜 Bill History</h2>
          <div className="flex flex-col sm:flex-row gap-3 w-full md:w-auto">
            <div className="relative">
              <span className="absolute left-3 top-2.5 text-slate-400">🔍</span>
              <input type="text" placeholder="Search Invoice No, Name, or Phone..." value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} className="pl-9 pr-4 py-2 border border-slate-300 rounded-lg outline-none focus:ring-2 focus:ring-blue-500 w-full sm:w-64" />
            </div>
            
            <select value={paymentFilter} onChange={(e) => setPaymentFilter(e.target.value)} className="py-2 px-4 border border-slate-300 rounded-lg outline-none focus:ring-2 focus:ring-blue-500 bg-white font-semibold text-slate-700">
              <option value="All">All Payments</option>
              <option value="Cash">Cash Only</option>
              <option value="Online">Online Only</option>
              <option value="Credit">Credit Only</option>
              <option value="Multi">Multi Payment Only</option>
            </select>
          </div>
        </div>
        
        {filteredHistory.length === 0 ? (
          <div className="text-center text-slate-400 py-10 font-medium text-lg">
            {billHistory.length === 0 ? "No bills generated yet. Complete a sale to see it here!" : "No bills match your search/filter criteria."}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead className="bg-slate-100 border-b border-slate-200">
                <tr className="text-slate-500 uppercase text-xs tracking-wider">
                  <th className="p-4 font-bold">Invoice ID</th>
                  <th className="p-4 font-bold">Date & Time</th>
                  <th className="p-4 font-bold">Customer</th>
                  <th className="p-4 font-bold text-center">Payment</th>
                  <th className="p-4 font-bold text-center">Status</th>
                  <th className="p-4 font-bold text-right">Total Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredHistory.map((bill) => {
                  const hasReturns = bill.items.some(item => item.returnedQty > 0);
                  const multi = isMultiBill(bill);
                  const splitEntries = getMultiSplitEntries(bill);

                  return (
                    <tr key={bill.id} onClick={() => setSelectedBillId(bill.id)} className="hover:bg-blue-50 transition-colors cursor-pointer group">
                      <td className="p-4 font-mono font-bold text-blue-600 group-hover:underline">
                        #{bill.id}
                        {currentUser?.role === 'admin' && bill.cashierName && (
                          <div className="text-[10px] text-slate-400 uppercase tracking-wide mt-1">By: {bill.cashierName}</div>
                        )}
                      </td>
                      <td className="p-4 text-slate-600 text-sm">{bill.date}</td>
                      <td className="p-4">
                        <div className="font-semibold text-slate-800">
                          {bill.customerName}
                          {(bill.paymentMethod === 'Credit' || roundAmt(bill.paymentSplit?.credit) > 0) && (
                            <span className="ml-2 text-[10px] text-orange-500 font-bold border border-orange-500 px-1 rounded">CREDIT</span>
                          )}
                        </div>
                        {bill.customerPhone !== 'N/A' && <div className="text-xs text-slate-500">{bill.customerPhone}</div>}
                      </td>
                      
                      <td className="p-4 text-center">
                        <div className="flex flex-col items-center gap-1">
                          <span className={`px-2 py-1 rounded text-xs font-bold border ${
                            bill.paymentMethod === 'Cash' ? 'bg-green-50 text-green-700 border-green-200' :
                            bill.paymentMethod === 'Online' ? 'bg-blue-50 text-blue-700 border-blue-200' :
                            multi ? 'bg-indigo-50 text-indigo-700 border-indigo-200' :
                            'bg-orange-50 text-orange-700 border-orange-200'
                          }`}>
                            {multi ? 'Multi' : (bill.paymentMethod || 'Cash')}
                          </span>
                          {splitEntries.length > 0 && (
                            <div className="flex flex-wrap justify-center gap-1 text-[10px] font-semibold">
                              {splitEntries.map((entry) => (
                                <span
                                  key={entry.label}
                                  className={`px-1.5 py-0.5 rounded border ${entry.badgeClass}`}
                                >
                                  {entry.label}: ₹{entry.amount}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      </td>

                      <td className="p-4 text-center">
                        {hasReturns ? (
                          <span className="bg-red-100 text-red-700 font-bold px-3 py-1 rounded-full text-xs">Refund Processed</span>
                        ) : (
                          <span className="bg-emerald-100 text-emerald-700 font-bold px-3 py-1 rounded-full text-xs">Completed</span>
                        )}
                      </td>
                      <td className="p-4 text-right font-bold text-slate-800 text-lg">₹{bill.total.toFixed(2)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}