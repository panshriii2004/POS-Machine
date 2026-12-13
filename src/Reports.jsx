import React, { useState, useMemo } from 'react';

const isMultiBill = (bill) =>
  bill?.paymentMethod === 'Multi' || bill?.paymentMethod === 'Multi Payment';

export default function Reports({ billHistory, isSidebarHidden, showSidebar }) {
  const [timeFilter, setTimeFilter] = useState('Daily');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');

  const parseDateSafely = (dateStr) => {
    if (!dateStr) return new Date();
    
    const datePart = dateStr.split(',')[0].trim();
    const parts = datePart.split(/[\/\-]/);
    
    if (parts.length === 3) {
      const p1 = parseInt(parts[0], 10);
      const p2 = parseInt(parts[1], 10);
      const p3 = parseInt(parts[2], 10);
      
      if (p3 > 2000) {
        if (p1 > 12) {
          return new Date(p3, p2 - 1, p1);
        }
        if (p2 > 12) {
          return new Date(p3, p1 - 1, p2);
        }
        const testDate = new Date(2023, 10, 25); 
        if (testDate.toLocaleDateString().startsWith('25')) {
          return new Date(p3, p2 - 1, p1); 
        } else {
          return new Date(p3, p1 - 1, p2); 
        }
      }
    }
    return new Date(dateStr); 
  };

  const filteredData = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0); 
    
    return billHistory.filter(bill => {
      const billDate = parseDateSafely(bill.date);
      const billDateMidnight = new Date(billDate);
      billDateMidnight.setHours(0, 0, 0, 0); 

      if (timeFilter === 'Daily') {
        return billDateMidnight.getTime() === today.getTime();
      }
      
      if (timeFilter === 'Weekly') {
        const oneWeekAgo = new Date(today);
        oneWeekAgo.setDate(today.getDate() - 7);
        return billDateMidnight >= oneWeekAgo;
      }
      
      if (timeFilter === 'Monthly') {
        return billDate.getMonth() === today.getMonth() && billDate.getFullYear() === today.getFullYear();
      }
      
      if (timeFilter === 'Yearly') {
        return billDate.getFullYear() === today.getFullYear();
      }
      
      if (timeFilter === 'Custom Range') {
        if (!startDate || !endDate) return true; 
        
        const start = new Date(startDate);
        start.setHours(0, 0, 0, 0);
        
        const end = new Date(endDate);
        end.setHours(23, 59, 59, 999);
        
        return billDate >= start && billDate <= end;
      }
      
      return true; 
    });
  }, [billHistory, timeFilter, startDate, endDate]);

  const {
    totalSales,
    totalGST,
    totalDiscounts,
    totalRefunds,
    netRevenue,
    grossCash,
    netCash,
    cashCount,
    grossOnline,
    netOnline,
    onlineCount,
    grossCredit,
    netCredit,
    creditCount,
  } = useMemo(() => {
    let sales = 0;
    let gst = 0;
    let discounts = 0;
    let refunds = 0;

    let gCash = 0;
    let nCash = 0;
    let cCount = 0;

    let gOnline = 0;
    let nOnline = 0;
    let oCount = 0;

    let gCredit = 0;
    let nCredit = 0;
    let crCount = 0;

    filteredData.forEach((bill) => {
      const billTotal = Number(bill.total) || 0;
      const billRefund = Number(bill.refundTotal) || 0;

      sales += billTotal;
      gst += Number(bill.gstAmount) || 0;
      discounts += Number(bill.discountAmount) || 0;
      refunds += billRefund;

      if (isMultiBill(bill) && bill.paymentSplit) {
        const splitCash = Number(bill.paymentSplit.cash) || 0;
        const splitOnline = Number(bill.paymentSplit.online) || 0;
        const splitCredit = Number(bill.paymentSplit.credit) || 0;

        if (splitCash > 0) {
          gCash += splitCash;
          cCount += 1;
        }
        if (splitOnline > 0) {
          gOnline += splitOnline;
          oCount += 1;
        }
        if (splitCredit > 0) {
          gCredit += splitCredit;
          crCount += 1;
        }

        // Deduct any refund from Cash first, then Online, then Credit
        let remainingRefund = billRefund;
        const cashRefund = Math.min(splitCash, remainingRefund);
        remainingRefund -= cashRefund;

        const onlineRefund = Math.min(splitOnline, remainingRefund);
        remainingRefund -= onlineRefund;

        const creditRefund = Math.min(splitCredit, remainingRefund);

        nCash += Math.max(0, splitCash - cashRefund);
        nOnline += Math.max(0, splitOnline - onlineRefund);
        nCredit += Math.max(0, splitCredit - creditRefund);
      } else {
        const method = bill.paymentMethod || 'Cash';
        const netBillAmt = Math.max(0, billTotal - billRefund);

        if (method === 'Online') {
          gOnline += billTotal;
          nOnline += netBillAmt;
          oCount += 1;
        } else if (method === 'Credit') {
          gCredit += billTotal;
          nCredit += netBillAmt;
          crCount += 1;
        } else {
          gCash += billTotal;
          nCash += netBillAmt;
          cCount += 1;
        }
      }
    });

    return {
      totalSales: sales,
      totalGST: gst,
      totalDiscounts: discounts,
      totalRefunds: refunds,
      netRevenue: sales - refunds,
      grossCash: gCash,
      netCash: nCash,
      cashCount: cCount,
      grossOnline: gOnline,
      netOnline: nOnline,
      onlineCount: oCount,
      grossCredit: gCredit,
      netCredit: nCredit,
      creditCount: crCount,
    };
  }, [filteredData]);

  const periodLabel =
    timeFilter === 'Custom Range' && startDate && endDate
      ? `${startDate} to ${endDate}`
      : timeFilter;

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
        
        <div className="flex flex-col xl:flex-row justify-between items-start xl:items-center mb-8 gap-4 border-b border-slate-100 pb-4">
          <h2 className="text-2xl font-bold text-slate-800">📊 Business Reports</h2>
          
          <div className="flex flex-col sm:flex-row gap-4 items-start sm:items-center">
            <div className="flex flex-wrap gap-2 bg-slate-100 p-1 rounded-lg">
              {['Daily', 'Weekly', 'Monthly', 'Yearly', 'All Time', 'Custom Range'].map(f => (
                <button 
                  key={f} 
                  onClick={() => setTimeFilter(f)} 
                  className={`px-4 py-2 rounded-md font-bold text-sm transition-all ${timeFilter === f ? 'bg-blue-600 text-white shadow' : 'text-slate-600 hover:bg-slate-200'}`}
                >
                  {f}
                </button>
              ))}
            </div>

            {timeFilter === 'Custom Range' && (
              <div className="flex items-center gap-2 bg-blue-50 border border-blue-200 p-2 rounded-lg shadow-sm">
                <input 
                  type="date" 
                  value={startDate} 
                  onChange={(e) => setStartDate(e.target.value)}
                  className="p-1.5 text-sm border border-blue-300 rounded outline-none focus:ring-2 focus:ring-blue-500 text-blue-800 font-semibold"
                />
                <span className="text-blue-500 font-bold">to</span>
                <input 
                  type="date" 
                  value={endDate} 
                  onChange={(e) => setEndDate(e.target.value)}
                  className="p-1.5 text-sm border border-blue-300 rounded outline-none focus:ring-2 focus:ring-blue-500 text-blue-800 font-semibold"
                />
              </div>
            )}
          </div>
        </div>

        {/* PRIMARY REVENUE & TAX METRICS */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 mb-4">
          <div className="p-4 bg-emerald-50 border border-emerald-100 rounded-xl">
            <p className="text-sm font-bold text-emerald-600 uppercase tracking-wider mb-1">Net Revenue</p>
            <h3 className="text-3xl font-bold text-emerald-800">₹{netRevenue.toFixed(2)}</h3>
            <p className="text-xs text-emerald-600 mt-2">After refunds</p>
          </div>
          <div className="p-4 bg-blue-50 border border-blue-100 rounded-xl">
            <p className="text-sm font-bold text-blue-600 uppercase tracking-wider mb-1">Gross Sales</p>
            <h3 className="text-2xl font-bold text-blue-800">₹{totalSales.toFixed(2)}</h3>
            <p className="text-xs text-blue-600 mt-2">{filteredData.length} Invoices generated</p>
          </div>
          <div className="p-4 bg-red-50 border border-red-100 rounded-xl">
            <p className="text-sm font-bold text-red-600 uppercase tracking-wider mb-1">Total Refunds</p>
            <h3 className="text-2xl font-bold text-red-800">-₹{totalRefunds.toFixed(2)}</h3>
            <p className="text-xs text-red-600 mt-2">Money returned</p>
          </div>
          <div className="p-4 bg-purple-50 border border-purple-100 rounded-xl">
            <p className="text-sm font-bold text-purple-600 uppercase tracking-wider mb-1">Taxes Collected (GST)</p>
            <h3 className="text-2xl font-bold text-purple-800">₹{totalGST.toFixed(2)}</h3>
            <p className="text-xs text-purple-600 mt-2">Discounts given: ₹{totalDiscounts.toFixed(2)}</p>
          </div>
        </div>

        {/* PAYMENT MODE BREAKDOWN (CASH, ONLINE, CREDIT) */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-8">
          <div className="p-4 bg-green-50 border border-green-200 rounded-xl">
            <div className="flex items-center justify-between mb-1">
              <p className="text-sm font-bold text-green-700 uppercase tracking-wider">💵 Cash Payments</p>
              <span className="text-xs font-bold text-green-700 bg-green-100 px-2 py-0.5 rounded-full">
                {cashCount} {cashCount === 1 ? 'bill' : 'bills'}
              </span>
            </div>
            <h3 className="text-2xl font-bold text-green-900">₹{netCash.toFixed(2)}</h3>
            <p className="text-xs text-green-700 mt-2">
              {grossCash !== netCash
                ? `Gross: ₹${grossCash.toFixed(2)} • After refunds (${periodLabel})`
                : `Total Cash collected (${periodLabel})`}
            </p>
          </div>

          <div className="p-4 bg-sky-50 border border-sky-200 rounded-xl">
            <div className="flex items-center justify-between mb-1">
              <p className="text-sm font-bold text-sky-700 uppercase tracking-wider">📱 Online Payments</p>
              <span className="text-xs font-bold text-sky-700 bg-sky-100 px-2 py-0.5 rounded-full">
                {onlineCount} {onlineCount === 1 ? 'bill' : 'bills'}
              </span>
            </div>
            <h3 className="text-2xl font-bold text-sky-900">₹{netOnline.toFixed(2)}</h3>
            <p className="text-xs text-sky-700 mt-2">
              {grossOnline !== netOnline
                ? `Gross: ₹${grossOnline.toFixed(2)} • After refunds (${periodLabel})`
                : `Total Online / UPI collected (${periodLabel})`}
            </p>
          </div>

          <div className="p-4 bg-orange-50 border border-orange-200 rounded-xl">
            <div className="flex items-center justify-between mb-1">
              <p className="text-sm font-bold text-orange-700 uppercase tracking-wider">📒 Total Credit</p>
              <span className="text-xs font-bold text-orange-700 bg-orange-100 px-2 py-0.5 rounded-full">
                {creditCount} {creditCount === 1 ? 'bill' : 'bills'}
              </span>
            </div>
            <h3 className="text-2xl font-bold text-orange-900">₹{netCredit.toFixed(2)}</h3>
            <p className="text-xs text-orange-700 mt-2">
              {grossCredit !== netCredit
                ? `Gross: ₹${grossCredit.toFixed(2)} • After refunds (${periodLabel})`
                : `Total Credit sales (${periodLabel})`}
            </p>
          </div>
        </div>

        <h3 className="text-lg font-bold text-slate-700 mb-4">
          Transactions for {periodLabel}
        </h3>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead className="bg-slate-100 border-y border-slate-200">
              <tr className="text-slate-500 uppercase text-xs tracking-wider">
                <th className="p-3">Date</th>
                <th className="p-3">Invoice</th>
                <th className="p-3">Method</th>
                <th className="p-3 text-right">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredData.length === 0 ? (
                <tr><td colSpan="4" className="p-4 text-center text-slate-500 font-medium">No sales found for this period.</td></tr>
              ) : (
                filteredData.map(bill => {
                  const multi = isMultiBill(bill);
                  const splitCash = Number(bill.paymentSplit?.cash) || 0;
                  const splitOnline = Number(bill.paymentSplit?.online) || 0;
                  const splitCredit = Number(bill.paymentSplit?.credit) || 0;

                  return (
                    <tr key={bill.id} className="hover:bg-slate-50">
                      <td className="p-3 text-sm text-slate-600">{bill.date}</td>
                      <td className="p-3 text-sm font-mono text-blue-600">#{bill.id}</td>
                      <td className="p-3 text-sm font-bold text-slate-600">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span>{multi ? 'Multi' : (bill.paymentMethod || 'Cash')}</span>
                          {multi && bill.paymentSplit && (
                            <span className="text-[11px] font-semibold text-slate-500">
                              ({[
                                splitCash > 0 && `Cash: ₹${splitCash}`,
                                splitOnline > 0 && `Online: ₹${splitOnline}`,
                                splitCredit > 0 && `Credit: ₹${splitCredit}`,
                              ].filter(Boolean).join(' • ')})
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="p-3 text-right font-bold text-slate-800">₹{bill.total.toFixed(2)}</td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

      </div>
    </div>
  );
}