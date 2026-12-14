import React, { useState, useRef } from 'react';
import { printReceipt, getReceiptFooterLines } from './utils/printer';
import { buildUpiUri, generateQrDataUrl } from './utils/upiQr';

export default function Hardware({
  storeDetails,
  printerSize,
  setPrinterSize,
  isSidebarHidden,
  showSidebar,
  printCharacteristic,
  setPrintCharacteristic,
  bluetoothPrinterName,
  setBluetoothPrinterName,
  receiptConfig,
  setReceiptConfig,
}) {
  const [view, setView] = useState('main');
  const [activeAccordion, setActiveAccordion] = useState('header');

  const [printerStatus, setPrinterStatus] = useState(
    printCharacteristic ? 'Connected' : 'Disconnected'
  );
  const [isUploadingLogo, setIsUploadingLogo] = useState(false);
  const [testScan, setTestScan] = useState('');
  const [lastScanSuccess, setLastScanSuccess] = useState(null);
  const scannerInputRef = useRef(null);

  const currentPrintMethod = receiptConfig?.printMethod || 'graphics';

  const setPrintMethod = (method) => {
    setReceiptConfig((prev) => ({
      ...prev,
      printMethod: method,
    }));
  };

  const connectBluetoothPrinter = async () => {
    try {
      setPrinterStatus('Searching...');
      const commonServices = [
        '000018f0-0000-1000-8000-00805f9b34fb',
        'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
        '49535343-fe7d-4ae5-8fa9-9fafd205e455',
        '0000fee7-0000-1000-8000-00805f9b34fb',
      ];

      const device = await navigator.bluetooth.requestDevice({
        acceptAllDevices: true,
        optionalServices: commonServices,
      });

      setBluetoothPrinterName(device.name || 'Unnamed Thermal Printer');
      setPrinterStatus('Connecting to device...');

      const server = await device.gatt.connect();

      let validService = null;
      let writeCharacteristic = null;

      for (const uuid of commonServices) {
        try {
          validService = await server.getPrimaryService(uuid);
          if (validService) {
            const characteristics = await validService.getCharacteristics();
            writeCharacteristic =
              characteristics.find((c) => c.properties.writeWithoutResponse) ||
              characteristics.find((c) => c.properties.write);
            if (writeCharacteristic) break;
          }
        } catch (e) {}
      }

      if (!writeCharacteristic) {
        throw new Error('Could not find a compatible printing service on this device.');
      }

      setPrintCharacteristic(writeCharacteristic);
      setPrinterStatus('Connected');

      device.addEventListener('gattserverdisconnected', () => {
        setPrinterStatus('Disconnected');
        setBluetoothPrinterName('');
        setPrintCharacteristic(null);
      });
    } catch (error) {
      console.error('Bluetooth Error:', error);
      setPrinterStatus('Disconnected');
      if (error.name === 'NotFoundError')
        alert('Bluetooth pairing cancelled or no devices found.');
      else if (error.name === 'SecurityError')
        alert('Security Error: Check HTTPS.');
      else alert(`Connection Failed: ${error.message}`);
    }
  };

  const printTestReceipt = async () => {
    if (!printCharacteristic) {
      alert('No printer connected! Please pair a printer first.');
      return;
    }

    try {
      setPrinterStatus('Printing...');

      const dateStr = new Date().toLocaleString('en-GB', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: true,
      });

      await printReceipt({
        printCharacteristic,
        storeDetails,
        printerSize,
        receiptConfig,
        invoiceData: {
          dateTime: dateStr,
          invoiceNo: '00022',
          customer: {
            name: 'Kanvya Sala School',
            contact: '9993749215',
          },
          items: [
            {
              name: 'Apron',
              unit: 'pc',
              qty: 3,
              mrp: 30,
              rate: 21,
              total: 63,
            },
          ],
          totalItems: 1,
          totalQty: 3,
          subTotal: 63,
          discountAmount: 0,
          gstAmount: 0,
          grandTotal: 63,
          savedAmount: 27,
          paymentMode: 'Cash',
          upiId: receiptConfig?.showUpiQr ? receiptConfig?.upiId?.trim() : '',
        },
      });
    } catch (error) {
      console.error('Printing failed:', error);
      alert(`Printing failed: ${error.message}`);
    } finally {
      setPrinterStatus('Connected');
    }
  };

  const handleTestScan = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      setLastScanSuccess(`Success! Read barcode: ${testScan}`);
      setTestScan('');
      try {
        new Audio('https://www.soundjay.com/buttons/beep-07a.mp3').play();
      } catch (err) {}
    }
  };

  const handleLogoUpload = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsUploadingLogo(true);
    const reader = new FileReader();

    reader.onload = (event) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const MAX_WIDTH = 300;
        const scale = Math.min(1, MAX_WIDTH / img.width);

        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);

        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

        const compressedDataUrl = canvas.toDataURL('image/png');

        setReceiptConfig((prev) => ({
          ...prev,
          logoUrl: compressedDataUrl,
        }));
        setIsUploadingLogo(false);
      };

      img.onerror = () => {
        setIsUploadingLogo(false);
        alert('Could not read this image file. Please try a PNG or JPG.');
      };

      img.src = event.target.result;
    };

    reader.onerror = () => {
      setIsUploadingLogo(false);
      alert('Failed to load file.');
    };

    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const removeLogo = () => {
    setReceiptConfig((prev) => {
      const newConfig = { ...prev };
      delete newConfig.logoUrl;
      return newConfig;
    });
  };

  const SettingToggle = ({ label, settingKey, isPremium }) => (
    <div className="flex justify-between items-center py-3 border-b border-white/5 last:border-0">
      <span className="text-slate-200 text-sm font-medium">{label}</span>
      {isPremium ? (
        <span className="text-xl" title="Premium Feature">
          👑
        </span>
      ) : (
        <div
          onClick={() =>
            setReceiptConfig({
              ...receiptConfig,
              [settingKey]: !receiptConfig[settingKey],
            })
          }
          className={`w-11 h-6 flex items-center rounded-full p-1 cursor-pointer transition-colors ${
            receiptConfig[settingKey] ? 'bg-emerald-500' : 'bg-slate-600'
          }`}
        >
          <div
            className={`bg-white w-4 h-4 rounded-full shadow-md transform transition-transform ${
              receiptConfig[settingKey] ? 'translate-x-5' : ''
            }`}
          ></div>
        </div>
      )}
    </div>
  );

  const previewUpiQrUrl =
    receiptConfig?.showUpiQr && receiptConfig?.upiId?.trim()
      ? generateQrDataUrl(
          buildUpiUri({
            upiId: receiptConfig.upiId,
            payeeName:
              receiptConfig?.headerText ||
              storeDetails?.name ||
              'CHITRANJAN CLOTH STORE',
            amount: 63,
          }),
          printerSize === '58mm' ? 120 : 145
        )
      : '';

  return (
    <div className="p-4 md:p-6 h-full flex flex-col gap-6 overflow-y-auto bg-slate-50 font-sans relative">
      {isSidebarHidden && (
        <button
          onClick={showSidebar}
          className="absolute top-4 left-4 z-50 p-2 md:p-3 bg-slate-900 text-white rounded-xl shadow-2xl hover:bg-slate-800 transition-all hover:scale-105"
          title="Show Menu"
        >
          <svg
            className="w-5 h-5 md:w-6 md:h-6"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2.5}
              d="M4 6h16M4 12h16M4 18h16"
            />
          </svg>
        </button>
      )}

      <div className="max-w-5xl mx-auto w-full space-y-6 mt-12 md:mt-0">
        <h2 className="text-2xl font-bold text-slate-800 pl-12 md:pl-0 mb-2">
          🖨️ Hardware & Devices
        </h2>
        <p className="text-slate-500 mb-6 pl-12 md:pl-0">
          Manage your Bluetooth thermal printers, formats, and barcode scanners.
        </p>

        <div className="flex flex-col lg:flex-row gap-8">
          <div className="flex-1 space-y-6">
            {view === 'main' && (
              <div className="bg-[#0a0a0a] rounded-3xl overflow-hidden shadow-2xl border border-slate-800 flex flex-col">
                <div className="bg-[#111] p-4 flex items-center border-b border-white/10">
                  <h2 className="text-xl font-medium text-white ml-2">
                    Thermal Printer
                  </h2>
                </div>

                <div className="p-4 flex-1 space-y-4">
                  <div className="bg-[#1a1a1a] rounded-xl border border-white/5 overflow-hidden">
                    <div className="p-4 flex justify-between items-start">
                      <div className="flex gap-4">
                        <span className="text-3xl text-white">🖨️</span>
                        <div>
                          <h4 className="text-white font-bold text-lg leading-tight">
                            {bluetoothPrinterName || 'No Printer Paired'}
                          </h4>
                          <p className="text-slate-400 text-xs mt-1 uppercase">
                            {printerSize} •{' '}
                            {currentPrintMethod === 'bytes'
                              ? 'Text / ESC-POS Bytes'
                              : 'Graphics / Canvas HD'}{' '}
                            (Font {receiptConfig?.printerFont || 'A'})
                          </p>
                        </div>
                      </div>
                      <div className="flex flex-col items-end gap-3">
                        <div
                          className={`w-3 h-3 rounded-full ${
                            printerStatus === 'Connected'
                              ? 'bg-emerald-500'
                              : printerStatus === 'Searching...' ||
                                printerStatus === 'Printing...'
                              ? 'bg-yellow-400 animate-pulse'
                              : 'bg-red-500'
                          }`}
                        ></div>
                      </div>
                    </div>
                    <div
                      onClick={connectBluetoothPrinter}
                      className={`w-full py-3 text-center text-sm font-bold cursor-pointer transition-colors ${
                        printerStatus === 'Connected'
                          ? 'bg-emerald-800 text-emerald-200 hover:bg-emerald-700'
                          : 'bg-emerald-600 hover:bg-emerald-500 text-white'
                      }`}
                    >
                      {printerStatus === 'Connected'
                        ? 'Reconnect Device'
                        : 'Tap To Connect'}
                    </div>
                  </div>

                  {/* Quick Print Method Switcher */}
                  <div className="bg-[#1a1a1a] p-3 rounded-xl border border-white/10">
                    <span className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider mb-2">
                      Active Print Engine
                    </span>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setPrintMethod('graphics')}
                        className={`py-2.5 px-3 rounded-lg text-xs font-bold transition-all border ${
                          currentPrintMethod === 'graphics'
                            ? 'bg-blue-600 text-white border-blue-500 shadow'
                            : 'bg-[#111] text-slate-400 border-white/10 hover:text-white'
                        }`}
                      >
                        🖼️ Graphics (Canvas)
                      </button>
                      <button
                        type="button"
                        onClick={() => setPrintMethod('bytes')}
                        className={`py-2.5 px-3 rounded-lg text-xs font-bold transition-all border ${
                          currentPrintMethod === 'bytes'
                            ? 'bg-emerald-600 text-white border-emerald-500 shadow'
                            : 'bg-[#111] text-slate-400 border-white/10 hover:text-white'
                        }`}
                      >
                        ⚡ Text / ESC-POS Bytes
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3 pt-1">
                    <button
                      onClick={printTestReceipt}
                      disabled={!printCharacteristic || printerStatus === 'Printing...'}
                      className="bg-[#1a1a1a] border border-white/10 hover:bg-[#222] disabled:opacity-50 text-white font-bold py-3 rounded-xl transition-colors"
                    >
                      {printerStatus === 'Printing...' ? 'Printing...' : 'Test Print'}
                    </button>
                    <button
                      onClick={() => setView('setup')}
                      className="bg-[#1a1a1a] border border-white/10 hover:bg-[#222] text-white font-bold py-3 rounded-xl transition-colors"
                    >
                      Printer Config
                    </button>
                  </div>

                  <button
                    onClick={() => setView('receipt')}
                    className="w-full mt-2 bg-blue-600/20 border border-blue-500/30 hover:bg-blue-600/40 text-blue-400 font-bold py-4 rounded-xl flex justify-between items-center px-5 transition-colors"
                  >
                    <span className="flex items-center gap-3">
                      <span className="text-xl">🧾</span> Customize Receipt Format
                    </span>
                    <span>➔</span>
                  </button>
                </div>
              </div>
            )}

            {view === 'setup' && (
              <div className="bg-[#0a0a0a] rounded-3xl overflow-hidden shadow-2xl border border-slate-800 flex flex-col">
                <div className="bg-[#111] p-4 flex items-center border-b border-white/10">
                  <button
                    onClick={() => setView('main')}
                    className="text-white mr-4 text-xl"
                  >
                    ←
                  </button>
                  <h2 className="text-xl font-medium text-white">
                    Printer Configuration
                  </h2>
                </div>
                <div className="p-6 space-y-6">
                  <div className="flex justify-between items-center gap-3">
                    <span className="text-white text-base">Print Method :</span>
                    <select
                      value={currentPrintMethod}
                      onChange={(e) => setPrintMethod(e.target.value)}
                      className="bg-[#111] border border-white/20 text-white rounded-lg px-4 py-3 outline-none focus:border-blue-500 min-w-[180px]"
                    >
                      <option value="graphics">Graphics / Canvas (HD)</option>
                      <option value="bytes">Text / ESC-POS Bytes</option>
                    </select>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="text-white text-base">Printer Size :</span>
                    <select
                      value={printerSize}
                      onChange={(e) => setPrinterSize(e.target.value)}
                      className="bg-[#111] border border-white/20 text-white rounded-lg px-4 py-3 outline-none focus:border-blue-500 min-w-[180px]"
                    >
                      <option value="58mm">58MM (2 inch)</option>
                      <option value="80mm">80MM (3 inch)</option>
                    </select>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="text-white text-base">Print Darkness :</span>
                    <select
                      value={receiptConfig?.printDarkness || 'dark'}
                      onChange={(e) =>
                        setReceiptConfig({
                          ...receiptConfig,
                          printDarkness: e.target.value,
                        })
                      }
                      className="bg-[#111] border border-white/20 text-white rounded-lg px-4 py-3 outline-none focus:border-blue-500 min-w-[180px]"
                    >
                      <option value="normal">Normal</option>
                      <option value="dark">Dark (Recommended)</option>
                      <option value="extra">Extra Dark</option>
                    </select>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="text-white text-base">Auto-Cut Paper :</span>
                    <div className="w-11 h-6 flex items-center rounded-full p-1 bg-emerald-500 cursor-not-allowed">
                      <div className="bg-white w-4 h-4 rounded-full shadow-md transform translate-x-5"></div>
                    </div>
                  </div>
                </div>
                <div className="p-4 bg-[#111] border-t border-white/10 shrink-0">
                  <button
                    onClick={() => setView('main')}
                    className="w-full bg-slate-300 hover:bg-white text-black font-bold text-lg py-4 rounded-xl transition-colors"
                  >
                    Done
                  </button>
                </div>
              </div>
            )}

            {view === 'receipt' && (
              <div className="bg-[#0a0a0a] rounded-3xl overflow-hidden shadow-2xl border border-slate-800 flex flex-col max-h-[800px]">
                <div className="bg-[#111] p-4 flex items-center border-b border-white/10 shrink-0">
                  <button
                    onClick={() => setView('main')}
                    className="text-white mr-4 text-xl"
                  >
                    ←
                  </button>
                  <h2 className="text-xl font-medium text-white">Thermal Printer</h2>
                </div>

                <div className="flex-1 overflow-y-auto custom-scrollbar">
                  <div>
                    <button
                      onClick={() =>
                        setActiveAccordion(
                          activeAccordion === 'header' ? '' : 'header'
                        )
                      }
                      className="w-full p-4 flex justify-between items-center bg-[#0a0a0a] hover:bg-[#111] transition-colors"
                    >
                      <span className="text-white font-bold text-base">
                        Header Info
                      </span>
                      <span
                        className={`text-orange-400 transform transition-transform ${
                          activeAccordion === 'header' ? 'rotate-180' : ''
                        }`}
                      >
                        ▼
                      </span>
                    </button>

                    {activeAccordion === 'header' && (
                      <div className="px-5 pb-4 space-y-4 animate-fade-in-down">
                        <div className="flex justify-between items-center py-3 border-b border-white/5 mt-2">
                          <span className="text-slate-200 text-sm font-medium flex items-center gap-2">
                            🔤 Text Density / Scale
                          </span>
                          <select
                            value={receiptConfig.printerFont || 'A'}
                            onChange={(e) =>
                              setReceiptConfig({
                                ...receiptConfig,
                                printerFont: e.target.value,
                              })
                            }
                            className="bg-[#111] border border-white/20 text-white rounded-lg px-2 py-1.5 outline-none focus:border-blue-500 text-sm"
                          >
                            <option value="A">Font A (Standard)</option>
                            <option value="B">Font B (Compact)</option>
                            <option value="C">Font C (Small)</option>
                          </select>
                        </div>

                        <div className="flex flex-col gap-2 py-3 border-b border-white/5">
                          <span className="text-slate-200 text-sm font-medium flex items-center gap-2">
                            🖼️ Store Logo
                          </span>
                          {receiptConfig?.logoUrl ? (
                            <div className="flex items-center justify-between bg-[#111] p-3 rounded-lg border border-white/10">
                              <img
                                src={receiptConfig.logoUrl}
                                alt="Store Logo"
                                className="h-12 w-auto object-contain bg-white rounded p-1"
                              />
                              <button
                                onClick={removeLogo}
                                className="text-red-400 hover:text-red-500 text-sm font-bold bg-white/5 px-3 py-1.5 rounded-md"
                              >
                                Remove
                              </button>
                            </div>
                          ) : (
                            <div>
                              <input
                                type="file"
                                accept="image/*"
                                disabled={isUploadingLogo}
                                onChange={handleLogoUpload}
                                className="text-sm text-slate-400 file:mr-4 file:py-2 file:px-4 file:rounded-md file:border-0 file:text-sm file:font-semibold file:bg-blue-600 file:text-white hover:file:bg-blue-700 w-full disabled:opacity-50"
                              />
                              {isUploadingLogo && (
                                <p className="text-xs text-blue-400 mt-1">
                                  Optimizing logo...
                                </p>
                              )}
                            </div>
                          )}
                        </div>

                        <div className="relative mt-2">
                          <label className="absolute -top-2 left-3 bg-[#0a0a0a] px-1 text-[10px] font-bold text-slate-500">
                            Receipt Header
                          </label>
                          <input
                            type="text"
                            value={receiptConfig.headerText}
                            onChange={(e) =>
                              setReceiptConfig({
                                ...receiptConfig,
                                headerText: e.target.value,
                              })
                            }
                            className="w-full bg-transparent border border-white/20 rounded-lg p-3 pt-4 text-white outline-none focus:border-blue-500"
                          />
                        </div>
                        <SettingToggle label="Email" settingKey="showEmail" />
                        <SettingToggle
                          label="Phone Number"
                          settingKey="showPhone"
                        />
                        <SettingToggle
                          label="GST Number"
                          settingKey="showGst"
                        />
                      </div>
                    )}
                  </div>

                  <div className="border-t border-white/5">
                    <button
                      onClick={() =>
                        setActiveAccordion(
                          activeAccordion === 'items' ? '' : 'items'
                        )
                      }
                      className="w-full p-4 flex justify-between items-center bg-[#0a0a0a] hover:bg-[#111] transition-colors"
                    >
                      <span className="text-white font-bold text-base">
                        Item Table
                      </span>
                      <span
                        className={`text-orange-400 transform transition-transform ${
                          activeAccordion === 'items' ? 'rotate-180' : ''
                        }`}
                      >
                        ▼
                      </span>
                    </button>

                    {activeAccordion === 'items' && (
                      <div className="px-5 pb-4 animate-fade-in-down">
                        <SettingToggle
                          label="Customer Details"
                          settingKey="showCustomerDetails"
                        />
                        <SettingToggle
                          label="Customer credit details"
                          isPremium={true}
                        />
                        <SettingToggle
                          label="Measuring Unit"
                          settingKey="showMeasuringUnit"
                        />
                        <SettingToggle label="MRP" settingKey="showMrp" />
                        <SettingToggle
                          label="Payment Mode"
                          settingKey="showPaymentMode"
                        />

                        {/* UPI ID & Payment QR Section */}
                        <div className="py-3 border-b border-white/5">
                          <div className="flex justify-between items-center">
                            <div>
                              <span className="text-slate-200 text-sm font-medium block">
                                📲 UPI ID (Payment QR Code)
                              </span>
                              <span className="text-[11px] text-slate-400">
                                Show scannable UPI QR above footer
                              </span>
                            </div>
                            <div
                              onClick={() =>
                                setReceiptConfig({
                                  ...receiptConfig,
                                  showUpiQr: !receiptConfig?.showUpiQr,
                                })
                              }
                              className={`w-11 h-6 flex items-center rounded-full p-1 cursor-pointer transition-colors ${
                                receiptConfig?.showUpiQr
                                  ? 'bg-emerald-500'
                                  : 'bg-slate-600'
                              }`}
                            >
                              <div
                                className={`bg-white w-4 h-4 rounded-full shadow-md transform transition-transform ${
                                  receiptConfig?.showUpiQr ? 'translate-x-5' : ''
                                }`}
                              ></div>
                            </div>
                          </div>

                          {receiptConfig?.showUpiQr && (
                            <div className="mt-3 space-y-1.5">
                              <label className="block text-[10px] font-bold text-slate-400 uppercase tracking-wider">
                                Enter UPI ID
                              </label>
                              <input
                                type="text"
                                value={receiptConfig?.upiId || ''}
                                onChange={(e) =>
                                  setReceiptConfig({
                                    ...receiptConfig,
                                    upiId: e.target.value,
                                  })
                                }
                                placeholder="e.g. yourname@okicici or 7566229521@ybl"
                                className="w-full bg-[#111] border border-white/20 rounded-lg px-3 py-2.5 text-sm text-white placeholder-slate-500 outline-none focus:border-emerald-500"
                              />
                              {!receiptConfig?.upiId?.trim() && (
                                <p className="text-[11px] text-amber-400">
                                  Enter your UPI ID above to generate the payment QR code on receipts.
                                </p>
                              )}
                            </div>
                          )}
                        </div>

                        <SettingToggle
                          label="Total items"
                          settingKey="showTotalItems"
                        />
                        <SettingToggle
                          label="Total Qty"
                          settingKey="showTotalQty"
                        />
                        <SettingToggle
                          label="Customer save amount message"
                          settingKey="showSaveAmount"
                        />
                        <SettingToggle label="Custom Note" isPremium={true} />
                        <SettingToggle
                          label="Delivery Address"
                          isPremium={true}
                        />
                      </div>
                    )}
                  </div>

                  <div className="border-t border-white/5 mb-4">
                    <button
                      onClick={() =>
                        setActiveAccordion(
                          activeAccordion === 'footer' ? '' : 'footer'
                        )
                      }
                      className="w-full p-4 flex justify-between items-center bg-[#0a0a0a] hover:bg-[#111] transition-colors"
                    >
                      <span className="text-white font-bold text-base">
                        Invoice footer
                      </span>
                      <span
                        className={`text-orange-400 transform transition-transform ${
                          activeAccordion === 'footer' ? 'rotate-180' : ''
                        }`}
                      >
                        ▼
                      </span>
                    </button>

                    {activeAccordion === 'footer' && (
                      <div className="px-5 pb-4 animate-fade-in-down">
                        <span className="text-white text-sm block mb-3">
                          Footer Description :
                        </span>
                        <div className="relative">
                          <label className="absolute -top-2 left-3 bg-[#0a0a0a] px-1 text-[10px] font-bold text-slate-500">
                            bill description
                          </label>
                          <textarea
                            value={receiptConfig.footerText}
                            onChange={(e) =>
                              setReceiptConfig({
                                ...receiptConfig,
                                footerText: e.target.value,
                              })
                            }
                            rows="4"
                            className="w-full bg-transparent border border-white/20 rounded-lg p-3 pt-4 text-white outline-none focus:border-blue-500 resize-none"
                          />
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                <div className="p-4 bg-[#111] border-t border-white/10 shrink-0">
                  <button
                    onClick={() => setView('main')}
                    className="w-full bg-slate-300 hover:bg-white text-black font-bold text-lg py-4 rounded-xl transition-colors"
                  >
                    Update Settings
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="flex-1 flex flex-col items-center bg-slate-100 p-6 rounded-3xl border border-slate-200">
            <h4 className="font-bold text-slate-500 mb-4 uppercase text-xs tracking-wider">
              Live Preview ({currentPrintMethod === 'bytes' ? 'Text / Bytes' : 'Graphics'})
            </h4>

            <div
              className="p-4 bg-white text-black font-sans shadow-sm mx-auto mt-4"
              style={{
                width: printerSize === '58mm' ? '260px' : '320px',
                fontFamily:
                  currentPrintMethod === 'bytes'
                    ? '"Courier New", Courier, monospace'
                    : 'Arial, Helvetica, sans-serif',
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
                className="text-center font-bold mb-1 uppercase leading-tight"
                style={{ fontSize: printerSize === '58mm' ? '18px' : '22px' }}
              >
                {receiptConfig?.headerText ||
                  storeDetails?.name ||
                  'STOREFRONT POS'}
              </h2>

              <div
                className="text-center text-slate-800 mb-2 leading-tight"
                style={{ fontSize: printerSize === '58mm' ? '10px' : '12px' }}
              >
                {storeDetails?.address && <div>{storeDetails.address}</div>}
                {receiptConfig?.showPhone && storeDetails?.phone && (
                  <div>Tel: +91 {storeDetails.phone}</div>
                )}
                {receiptConfig?.showEmail && storeDetails?.email && (
                  <div>Email: {storeDetails.email}</div>
                )}
                {receiptConfig?.showGst && storeDetails?.gstNo && (
                  <div>
                    GSTIN:{' '}
                    <span className="uppercase">{storeDetails.gstNo}</span>
                  </div>
                )}
              </div>

              <div
                className="text-center font-bold mb-2 mt-3 tracking-widest"
                style={{ fontSize: printerSize === '58mm' ? '14px' : '16px' }}
              >
                INVOICE
              </div>

              <div
                className="flex justify-between text-slate-800 mb-1"
                style={{ fontSize: printerSize === '58mm' ? '10px' : '12px' }}
              >
                <span>
                  {new Date().toLocaleString('en-GB', {
                    day: '2-digit',
                    month: '2-digit',
                    year: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                    hour12: true,
                  })}
                </span>
                <span>Invoice : 00022</span>
              </div>

              <div className="border-b border-dashed border-black mb-2"></div>

              {receiptConfig?.showCustomerDetails && (
                <>
                  <div
                    className="text-slate-800 mb-2"
                    style={{
                      fontSize: printerSize === '58mm' ? '10px' : '12px',
                    }}
                  >
                    <div className="font-semibold">Customer Details :</div>
                    <div>Name : Kanvya Sala School</div>
                    <div>Contact : 9993749215</div>
                  </div>
                  <div className="border-b border-dashed border-black mb-2"></div>
                </>
              )}

              <div
                className="flex justify-between font-bold text-black mb-1 uppercase"
                style={{ fontSize: printerSize === '58mm' ? '10px' : '12px' }}
              >
                <span className="w-[35%]">ITEM</span>
                <span className="w-[15%] text-center">QTY</span>
                <span className="w-[15%] text-center">MRP</span>
                <span className="w-[15%] text-center">RATE</span>
                <span className="w-[20%] text-right">TOTAL</span>
              </div>
              <div className="border-b border-dashed border-black mb-2"></div>

              <div
                className="space-y-2 mb-2 text-slate-800"
                style={{ fontSize: printerSize === '58mm' ? '10px' : '12px' }}
              >
                <div className="flex justify-between items-start">
                  <span className="w-[35%] pr-1 break-words">
                    Apron{receiptConfig?.showMeasuringUnit ? ' (pc)' : ''}
                  </span>
                  <span className="w-[15%] text-center">3</span>
                  <span className="w-[15%] text-center">
                    {receiptConfig?.showMrp ? '30' : '-'}
                  </span>
                  <span className="w-[15%] text-center">21</span>
                  <span className="w-[20%] text-right">63</span>
                </div>
              </div>
              <div className="border-b border-dashed border-black mb-1"></div>

              <div
                className="flex justify-end text-black font-semibold mb-1"
                style={{ fontSize: printerSize === '58mm' ? '10px' : '12px' }}
              >
                <span>Rs 63</span>
              </div>
              <div className="border-b border-dashed border-black mb-2"></div>

              <div
                className="flex justify-between items-start text-slate-800 mb-2"
                style={{ fontSize: printerSize === '58mm' ? '10px' : '12px' }}
              >
                <div className="flex flex-col">
                  {receiptConfig?.showTotalItems && <span>Items : 1</span>}
                  {receiptConfig?.showTotalQty && <span>Total Qty : 3</span>}
                </div>
                <div className="flex flex-col items-end">
                  <div className="flex justify-between w-[120px]">
                    <span>Sub Total</span>
                    <span>Rs 63</span>
                  </div>
                </div>
              </div>
              <div className="border-b border-dashed border-black mb-3"></div>

              <div
                className="flex justify-center items-center font-black text-black mb-1 leading-tight text-center"
                style={{
                  fontSize: printerSize === '58mm' ? '30px' : '38px',
                  WebkitTextStroke: '0.6px black',
                }}
              >
                <span>Total : Rs 63.00</span>
              </div>

              {receiptConfig?.showSaveAmount && (
                <div
                  className="text-center text-slate-800 mb-3"
                  style={{ fontSize: printerSize === '58mm' ? '9px' : '11px' }}
                >
                  You saved Rs 27 on this purchase
                </div>
              )}
              <div className="border-b border-dashed border-black mb-2"></div>

              {receiptConfig?.showPaymentMode && (
                <>
                  <div
                    className="text-center text-slate-800"
                    style={{
                      fontSize: printerSize === '58mm' ? '10px' : '12px',
                    }}
                  >
                    <div className="mb-0.5">Payment Mode</div>
                    <div>Cash : Rs 63</div>
                  </div>
                  <div className="border-b border-dashed border-black mt-2 mb-3"></div>
                </>
              )}

              {previewUpiQrUrl && (
                <>
                  <div className="flex flex-col items-center text-center my-2">
                    <div
                      className="font-bold text-black uppercase tracking-wider mb-1"
                      style={{
                        fontSize: printerSize === '58mm' ? '9px' : '11px',
                      }}
                    >
                      Scan &amp; Pay via UPI
                    </div>
                    <img
                      src={previewUpiQrUrl}
                      alt="UPI Payment QR"
                      className="bg-white p-1 border border-slate-300"
                      style={{
                        width: printerSize === '58mm' ? '110px' : '130px',
                        height: printerSize === '58mm' ? '110px' : '130px',
                        imageRendering: 'pixelated',
                      }}
                    />
                    <div
                      className="font-semibold text-slate-800 mt-1 break-all"
                      style={{
                        fontSize: printerSize === '58mm' ? '9px' : '10px',
                      }}
                    >
                      UPI ID: {receiptConfig.upiId.trim()}
                    </div>
                  </div>
                  <div className="border-b border-dashed border-black mt-2 mb-3"></div>
                </>
              )}

              <div
                className="text-center text-slate-800 leading-snug"
                style={{ fontSize: printerSize === '58mm' ? '9px' : '11px' }}
              >
                {getReceiptFooterLines(
                  receiptConfig?.footerText,
                  receiptConfig?.showCustomerDetails ? 'Kanvya Sala School' : ''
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
          </div>
        </div>

        <div className="bg-white p-6 rounded-3xl shadow-sm border border-slate-200">
          <div className="flex items-center gap-4 mb-4 border-b border-slate-100 pb-4">
            <div className="text-4xl">🔫</div>
            <div>
              <h3 className="text-lg font-bold text-slate-800">
                Barcode Scanner
              </h3>
              <p className="text-sm text-slate-500">
                Verify your USB or Bluetooth scanner is working correctly.
              </p>
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
            <div className="space-y-4">
              <h4 className="font-bold text-slate-700">How to setup:</h4>
              <ol className="list-decimal list-inside text-sm text-slate-600 space-y-2">
                <li>
                  Plug in your USB scanner or pair it via System Bluetooth.
                </li>
                <li>
                  Ensure your computer treats the scanner as a "Keyboard".
                </li>
                <li>Click the test box on the right and scan an item!</li>
              </ol>
            </div>
            <div className="bg-blue-50 p-6 rounded-2xl border border-blue-100 flex flex-col items-center justify-center text-center">
              <label className="font-bold text-blue-800 mb-2">
                Scanner Test Area
              </label>
              <input
                ref={scannerInputRef}
                type="text"
                value={testScan}
                onChange={(e) => setTestScan(e.target.value)}
                onKeyDown={handleTestScan}
                placeholder="Click here & pull trigger..."
                className="w-full max-w-xs p-3 text-center border-2 border-blue-300 rounded-xl outline-none focus:ring-4 focus:ring-blue-200 focus:border-blue-500 transition-all font-mono"
              />
              <div className="mt-4 h-6">
                {lastScanSuccess ? (
                  <span className="text-emerald-600 font-bold bg-emerald-100 px-3 py-1 rounded-full text-sm animate-pulse">
                    ✅ {lastScanSuccess}
                  </span>
                ) : (
                  <span className="text-slate-400 text-sm italic">
                    Waiting for scan...
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      <style
        dangerouslySetInnerHTML={{
          __html: `
        .custom-scrollbar::-webkit-scrollbar { width: 6px; }
        .custom-scrollbar::-webkit-scrollbar-track { background: #0a0a0a; }
        .custom-scrollbar::-webkit-scrollbar-thumb { background: #333; border-radius: 10px; }
        .custom-scrollbar::-webkit-scrollbar-thumb:hover { background: #555; }
      `,
        }}
      />
    </div>
  );
}