import React, { useState, useRef, useEffect, useCallback } from 'react';
import html2canvas from 'html2canvas';

const WA_SERVER_URL = (
  (typeof import.meta !== 'undefined' && import.meta.env?.VITE_WHATSAPP_SERVER_URL) ||
  'https://pos-whatsupp-web-server.onrender.com'
)
  .trim()
  .replace(/\/+$/, '');

const WA_API_KEY =
  (typeof import.meta !== 'undefined' && import.meta.env?.VITE_WHATSAPP_API_KEY) ||
  'ccs-pos-wa-secret-2026';

const waHeaders = {
  'Content-Type': 'application/json',
  'x-api-key': WA_API_KEY,
};

const roundAmt = (val) => Math.round(Number(val) || 0) || 0;

const isMultiBill = (bill) =>
  bill?.paymentMethod === 'Multi' || bill?.paymentMethod === 'Multi Payment';

const getMultiSplitEntries = (bill) => {
  if (!isMultiBill(bill) || !bill?.paymentSplit) return [];
  const cash = roundAmt(bill.paymentSplit.cash);
  const online = roundAmt(bill.paymentSplit.online);
  const credit = roundAmt(bill.paymentSplit.credit);

  return [
    cash > 0 && { label: 'Cash', amount: cash, badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
    online > 0 && { label: 'Online', amount: online, badgeClass: 'bg-blue-50 text-blue-700 border-blue-200' },
    credit > 0 && { label: 'Credit', amount: credit, badgeClass: 'bg-orange-50 text-orange-700 border-orange-200' },
  ].filter(Boolean);
};

const getBillCreditAmount = (bill) => {
  if (isMultiBill(bill)) {
    return roundAmt(bill?.paymentSplit?.credit);
  }
  if (bill?.paymentMethod === 'Credit') {
    return Number(bill.total) || 0;
  }
  return 0;
};

// Calculates the post-discount sale refund amount (excludes GST)
const getDiscountedItemRefund = (item, bill) => {
  const rawAmt = (Number(item.price) || 0) * (Number(item.returnedQty) || 0);
  const discountPct = Number(bill?.discountPercent) || 0;
  return rawAmt * (1 - discountPct / 100);
};

const getTotalEffectiveRefund = (bill) => {
  if (!bill?.items) return 0;
  const discountPct = Number(bill.discountPercent) || 0;
  const rawReturnedSubtotal = bill.items.reduce(
    (sum, item) => sum + (Number(item.price) || 0) * (Number(item.returnedQty) || 0),
    0
  );
  if (rawReturnedSubtotal <= 0) return 0;
  return rawReturnedSubtotal * (1 - discountPct / 100);
};

const getValidWhatsAppPhone = (rawPhone) => {
  if (!rawPhone || rawPhone === 'N/A') return null;
  const digits = String(rawPhone).replace(/\D/g, '');
  if (digits.length === 10) return '91' + digits;
  if (digits.length >= 11 && digits.length <= 15) return digits;
  return null;
};

const buildPersonalizedMessage = (template, customer, shopName) => {
  const dueStr = `₹${(Number(customer?.creditDue) || 0).toFixed(2)}`;
  const rawText = template.trim();

  if (!rawText) {
    return `Hello ${customer.name},\n\nThis is a gentle reminder from ${shopName}. You currently have an outstanding credit balance of ${dueStr}.\n\nPlease arrange a payment at your earliest convenience. Thank you!`;
  }

  return rawText
    .replace(/\{name\}/gi, customer?.name || 'Customer')
    .replace(/\{due\}/gi, dueStr)
    .replace(/\{village\}/gi, customer?.village || '');
};

export default function Customers({ currentUser, customers, setCustomers, billHistory, storeDetails, isSidebarHidden, showSidebar }) {
  const isAdmin = currentUser?.role === 'admin';

  const [search, setSearch] = useState('');
  const [selectedCustomer, setSelectedCustomer] = useState(null);
  const [paymentAmount, setPaymentAmount] = useState('');
  const [paymentNote, setPaymentNote] = useState('');
  const [viewingBill, setViewingBill] = useState(null);
  
  const [editingPayment, setEditingPayment] = useState(null);
  const [editPaymentAmount, setEditPaymentAmount] = useState('');
  const [editPaymentNote, setEditPaymentNote] = useState('');

  // Manual Credit Entry States
  const todayDate = new Date().toISOString().split('T')[0];
  const [manualCreditAmount, setManualCreditAmount] = useState('');
  const [manualCreditDate, setManualCreditDate] = useState(todayDate);
  const [manualCreditNote, setManualCreditNote] = useState('');

  // Edit/Delete Credit Entry States
  const [editingCredit, setEditingCredit] = useState(null);
  const [editCreditAmount, setEditCreditAmount] = useState('');
  const [editCreditNote, setEditCreditNote] = useState('');

  // Customer All Credit Transactions Modal State
  const [showCustomerCreditModal, setShowCustomerCreditModal] = useState(false);
  const [creditModalTab, setCreditModalTab] = useState('all');

  const [showAddCustomerModal, setShowAddCustomerModal] = useState(false);
  const [newCustName, setNewCustName] = useState('');
  const [newCustPhone, setNewCustPhone] = useState('');
  const [newCustAddress, setNewCustAddress] = useState('');
  const [newCustVillage, setNewCustVillage] = useState(''); 

  // Admin Credit & Village Filter States
  const [showCreditOnly, setShowCreditOnly] = useState(false);
  const [creditColorFilter, setCreditColorFilter] = useState('all'); 
  const [villageFilter, setVillageFilter] = useState('all'); 

  // FULL EDIT PROFILE STATE
  const [editingCustomerObj, setEditingCustomerObj] = useState(null);

  // FULL PAGE VIEW & 1-CLICK BROADCAST STATES
  const [isFullPageView, setIsFullPageView] = useState(false);
  const [broadcastText, setBroadcastText] = useState('Hello {name}! New festive arrivals are now available at Chitranjan Cloth Store. Visit us soon! ✨');
  const [selectedBroadcastIds, setSelectedBroadcastIds] = useState([]);
  const [bulkQueueState, setBulkQueueState] = useState(null);

  // SHOP WHATSAPP CONNECTION STATES (Locked Backend URL)
  const [showWaConnectModal, setShowWaConnectModal] = useState(false);
  const [waActionLoading, setWaActionLoading] = useState(false);
  const [sendingSingleId, setSendingSingleId] = useState(null);
  const [waToast, setWaToast] = useState(null);
  const [waStatus, setWaStatus] = useState({
    status: 'checking', // 'checking' | 'initializing' | 'waking' | 'qr' | 'connected' | 'disconnected' | 'offline'
    qrCode: null,
    phone: null,
    name: null,
    error: null,
  });

  const detailsRef = useRef(null);
  const listRef = useRef(null);
  const broadcastInputRef = useRef(null);

  // Clean up any legacy server URL stored in browser localStorage
  useEffect(() => {
    try {
      localStorage.removeItem('pos_wa_server_url');
    } catch {}
  }, []);

  const showToast = useCallback((type, text) => {
    setWaToast({ type, text });
    setTimeout(() => {
      setWaToast((prev) => (prev?.text === text ? null : prev));
    }, 4000);
  }, []);

  // Poll Shop WhatsApp Connection Status from Node Server
  const fetchWhatsAppStatus = useCallback(async () => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setWaStatus((prev) => ({
        ...prev,
        status: 'offline',
        qrCode: null,
        error: 'No internet connection on this PC',
      }));
      return;
    }

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 25000);

      const res = await fetch(`${WA_SERVER_URL}/api/whatsapp/status`, {
        headers: { 'x-api-key': WA_API_KEY },
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      if (!res.ok) throw new Error(`Server returned ${res.status}`);
      const data = await res.json();

      setWaStatus({
        status: data.status || 'disconnected',
        qrCode: data.qrCode || null,
        phone: data.phone || null,
        name: data.name || null,
        error: data.error || null,
      });
    } catch (err) {
      const isCloudHost = WA_SERVER_URL.startsWith('https://');
      setWaStatus((prev) => ({
        ...prev,
        status: isCloudHost ? 'waking' : 'offline',
        qrCode: null,
        error: isCloudHost
          ? 'Waking up server (takes ~20–40 seconds on first visit)...'
          : 'Unable to reach WhatsApp service',
      }));
    }
  }, []);

  useEffect(() => {
    fetchWhatsAppStatus();
    const pollIntervalMs =
      waStatus.status === 'qr' ||
      waStatus.status === 'initializing' ||
      waStatus.status === 'checking' ||
      waStatus.status === 'waking'
        ? 3000
        : 15000;

    const interval = setInterval(() => fetchWhatsAppStatus(), pollIntervalMs);
    return () => clearInterval(interval);
  }, [fetchWhatsAppStatus, waStatus.status]);

  const handleConnectWhatsApp = async () => {
    if (!isAdmin) return;
    setWaActionLoading(true);
    try {
      const res = await fetch(`${WA_SERVER_URL}/api/whatsapp/connect`, {
        method: 'POST',
        headers: waHeaders,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await fetchWhatsAppStatus();
    } catch (err) {
      showToast('error', 'Could not reach WhatsApp service. Try again shortly.');
    } finally {
      setWaActionLoading(false);
    }
  };

  const handleDisconnectWhatsApp = async () => {
    if (!isAdmin) return;
    if (!window.confirm('Disconnect the currently linked shop WhatsApp number?')) return;
    setWaActionLoading(true);
    try {
      const res = await fetch(`${WA_SERVER_URL}/api/whatsapp/disconnect`, {
        method: 'POST',
        headers: waHeaders,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setWaStatus({
        status: 'initializing',
        qrCode: null,
        phone: null,
        name: null,
        error: null,
      });
      showToast('success', 'Shop WhatsApp disconnected. Generating fresh QR code...');
      setTimeout(() => fetchWhatsAppStatus(), 1500);
    } catch (err) {
      showToast('error', 'Failed to disconnect WhatsApp session.');
    } finally {
      setWaActionLoading(false);
    }
  };

  const cashierBilledPhones = new Set();
  const cashierBilledNames = new Set();

  if (currentUser?.role === 'operator') {
    billHistory.forEach(bill => {
      if (bill.cashierId === currentUser.id || bill.cashierName === currentUser.name) {
        if (bill.customerPhone && bill.customerPhone !== 'N/A') {
          cashierBilledPhones.add(bill.customerPhone);
        } else {
          cashierBilledNames.add(bill.customerName);
        }
      }
    });
  }

  // Operator visibility filter
  const accessibleCustomers = currentUser?.role === 'operator' 
    ? customers.filter(c => 
        c.addedBy === currentUser?.id || 
        (c.phone && c.phone !== 'N/A' && cashierBilledPhones.has(c.phone)) || 
        cashierBilledNames.has(c.name)
      )
    : customers;

  // Extract unique villages for the dropdown filter dynamically
  const uniqueVillages = [...new Set(accessibleCustomers.map(c => c.village?.trim()).filter(Boolean))].sort();

  // Search filter
  const searchFiltered = accessibleCustomers.filter(c => 
    c.name.toLowerCase().includes(search.toLowerCase()) || 
    (c.phone && c.phone.includes(search)) ||
    (c.village && c.village.toLowerCase().includes(search.toLowerCase()))
  );

  // Helper function to determine the color status of a customer
  const getCustomerStatus = (customer) => {
    if (customer.creditDue <= 0) return { type: 'none', border: 'border-slate-100', bg: 'bg-white', badgeBg: 'bg-slate-100', text: 'text-slate-600' };

    let statusType = '';

    if (customer.manualColorOverride) {
      statusType = customer.manualColorOverride;
    } else {
      const dateString = customer.creditStartDate || customer.lastVisit;
      
      let startDateObj = new Date();
      if (dateString) {
        const parts = dateString.includes('/') ? dateString.split('/') : [];
        if (parts.length === 3 && parts[2].length === 4) { 
          startDateObj = new Date(`${parts[2]}-${parts[1]}-${parts[0]}`); 
        } else {
          startDateObj = new Date(dateString);
        }
      }
      
      if (isNaN(startDateObj)) startDateObj = new Date(); 

      const diffTime = new Date() - startDateObj;
      const diffDays = Math.floor(diffTime / (1000 * 60 * 60 * 24));

      if (diffDays <= 30) statusType = 'emerald';
      else if (diffDays <= 180) statusType = 'yellow';
      else statusType = 'red';
    }

    if (statusType === 'emerald') return { type: 'emerald', border: 'border-emerald-400', bg: 'bg-emerald-50', badgeBg: 'bg-emerald-100', text: 'text-emerald-700' };
    if (statusType === 'yellow') return { type: 'yellow', border: 'border-yellow-400', bg: 'bg-yellow-50', badgeBg: 'bg-yellow-100', text: 'text-yellow-700' };
    if (statusType === 'red') return { type: 'red', border: 'border-red-400', bg: 'bg-red-50', badgeBg: 'bg-red-100', text: 'text-red-700' };
    
    return { type: 'none', border: 'border-slate-100', bg: 'bg-white', badgeBg: 'bg-slate-100', text: 'text-slate-600' };
  };

  // Filter by Credit, Selected Color, and Village
  const filteredCustomers = searchFiltered.filter(c => {
    if (villageFilter !== 'all' && c.village?.trim() !== villageFilter) return false;
    if (showCreditOnly && c.creditDue <= 0) return false;
    if (showCreditOnly && creditColorFilter !== 'all') {
      const status = getCustomerStatus(c);
      if (status.type !== creditColorFilter) return false;
    }
    return true;
  });

  const reachableFilteredCustomers = filteredCustomers.filter((c) => Boolean(getValidWhatsAppPhone(c.phone)));
  const reachableAllCustomers = accessibleCustomers.filter((c) => Boolean(getValidWhatsAppPhone(c.phone)));

  const totalFilteredCredit = filteredCustomers.reduce((sum, customer) => {
    return sum + (customer.creditDue > 0 ? customer.creditDue : 0);
  }, 0);

  const customerBills = selectedCustomer 
    ? billHistory.filter(b => b.customerPhone === selectedCustomer.phone || (b.customerName === selectedCustomer.name && selectedCustomer.phone === 'N/A'))
    : [];

  const customerCreditBills = customerBills.filter((b) => getBillCreditAmount(b) > 0);
  const customerManualCredits = selectedCustomer?.creditHistory || [];
  const customerPayments = selectedCustomer?.paymentHistory || [];
  const totalCustomerCreditEntries = customerCreditBills.length + customerManualCredits.length;

  // Automatic Background Queue Runner for Connected Node Server
  useEffect(() => {
    if (!bulkQueueState || !bulkQueueState.isAutoRunning) return;

    const nextPendingIdx = bulkQueueState.items.findIndex((item) => item.status === 'pending');
    if (nextPendingIdx === -1) {
      setBulkQueueState((prev) => (prev ? { ...prev, isAutoRunning: false } : prev));
      return;
    }

    let cancelled = false;
    const targetItem = bulkQueueState.items[nextPendingIdx];

    const dispatchToNodeServer = async () => {
      try {
        const res = await fetch(`${WA_SERVER_URL}/api/whatsapp/send`, {
          method: 'POST',
          headers: waHeaders,
          body: JSON.stringify({
            phone: targetItem.phone,
            name: targetItem.name,
            village: targetItem.village,
            creditDue: targetItem.creditDue,
            message: targetItem.message,
            shopName: storeDetails?.name || 'Chitranjan Cloth Store',
          }),
        });

        const data = await res.json().catch(() => ({}));
        if (cancelled) return;

        const newStatus = res.ok ? 'sent' : 'failed';
        const errorMsg = res.ok ? '' : data?.error || `HTTP ${res.status}`;

        setBulkQueueState((prev) => {
          if (!prev) return prev;
          const updatedItems = prev.items.map((item, idx) =>
            idx === nextPendingIdx ? { ...item, status: newStatus, errorMsg } : item
          );
          const upcomingIdx = updatedItems.findIndex((item) => item.status === 'pending');
          return {
            ...prev,
            items: updatedItems,
            currentIndex: upcomingIdx === -1 ? nextPendingIdx : upcomingIdx,
            isAutoRunning: upcomingIdx !== -1,
          };
        });
      } catch (err) {
        if (cancelled) return;
        setBulkQueueState((prev) => {
          if (!prev) return prev;
          const updatedItems = prev.items.map((item, idx) =>
            idx === nextPendingIdx
              ? { ...item, status: 'failed', errorMsg: 'Connection interrupted' }
              : item
          );
          const upcomingIdx = updatedItems.findIndex((item) => item.status === 'pending');
          return {
            ...prev,
            items: updatedItems,
            currentIndex: upcomingIdx === -1 ? nextPendingIdx : upcomingIdx,
            isAutoRunning: upcomingIdx !== -1,
          };
        });
      }
    };

    const timer = setTimeout(dispatchToNodeServer, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [bulkQueueState, storeDetails?.name]);

  const handleSelectCustomer = (customer) => {
    setSelectedCustomer(customer);
    setIsFullPageView(false);
    setShowCustomerCreditModal(false);
    setCreditModalTab('all');
    if (window.innerWidth < 768) {
      setTimeout(() => {
        detailsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 150); 
    }
  };

  const handleAddCustomer = (e) => {
    e.preventDefault();
    if (!newCustName.trim()) return alert("Customer Name is required");

    const newCustomer = {
      id: Date.now().toString(),
      name: newCustName.trim(),
      phone: newCustPhone.trim() || 'N/A',
      address: newCustAddress.trim(),
      village: newCustVillage.trim(), 
      totalSpent: 0,
      creditDue: 0,
      lastVisit: new Date().toLocaleDateString(),
      paymentHistory: [],
      creditHistory: [],
      addedBy: currentUser?.id,
      manualColorOverride: ''
    };

    setCustomers([newCustomer, ...customers]);
    setShowAddCustomerModal(false);
    setNewCustName('');
    setNewCustPhone('');
    setNewCustAddress('');
    setNewCustVillage('');
    handleSelectCustomer(newCustomer);
  };

  const handleSaveProfile = () => {
    if(!editingCustomerObj.name.trim()) return alert("Name is required");
    const updated = customers.map(c => c.id === editingCustomerObj.id ? editingCustomerObj : c);
    setCustomers(updated);
    if (selectedCustomer?.id === editingCustomerObj.id) setSelectedCustomer(editingCustomerObj);
    setEditingCustomerObj(null);
  };

  const handleDeleteCustomer = () => {
    if (selectedCustomer.creditDue > 0) {
      if (!window.confirm(`⚠️ WARNING: ${selectedCustomer.name} still owes you ₹${selectedCustomer.creditDue.toFixed(2)}!\n\nAre you absolutely sure you want to delete their profile and wipe their debt?`)) {
        return;
      }
    } else {
      if (!window.confirm(`Are you sure you want to completely delete ${selectedCustomer.name}'s profile? This cannot be undone.`)) {
        return;
      }
    }

    const updatedCustomers = customers.filter(c => c.id !== selectedCustomer.id);
    setCustomers(updatedCustomers);
    setSelectedBroadcastIds((prev) => prev.filter((id) => id !== selectedCustomer.id));
    setShowCustomerCreditModal(false);
    setSelectedCustomer(null); 

    if (window.innerWidth < 768) {
      setTimeout(() => {
        listRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 100);
    }
  };

  const handleSettleCredit = (e) => {
    e.preventDefault();
    const amount = parseFloat(paymentAmount);
    if (isNaN(amount) || amount <= 0) return alert("Enter a valid amount");
    if (amount > selectedCustomer.creditDue) return alert("Payment cannot be greater than the outstanding credit!");

    const newPaymentRecord = {
      id: Date.now().toString(),
      date: new Date().toLocaleString(),
      amount: amount,
      note: paymentNote.trim() || 'Cash Payment'
    };

    const updatedCustomers = customers.map(c => {
      if (c.id === selectedCustomer.id) {
        return { 
          ...c, 
          creditDue: c.creditDue - amount,
          paymentHistory: [newPaymentRecord, ...(c.paymentHistory || [])] 
        };
      }
      return c;
    });

    setCustomers(updatedCustomers);
    setSelectedCustomer({ 
      ...selectedCustomer, 
      creditDue: selectedCustomer.creditDue - amount,
      paymentHistory: [newPaymentRecord, ...(selectedCustomer.paymentHistory || [])]
    });
    
    setPaymentAmount('');
    setPaymentNote('');
  };

  // Manual Credit Entry Handler
  const handleManualCreditSubmit = (e) => {
    e.preventDefault();
    const amount = parseFloat(manualCreditAmount);
    if (isNaN(amount) || amount <= 0) return alert("Enter a valid credit amount");

    const newCreditRecord = {
      id: Date.now().toString(),
      date: manualCreditDate,
      amount: amount,
      note: manualCreditNote.trim() || 'Manual Credit Entry'
    };

    const updatedCustomers = customers.map(c => {
      if (c.id === selectedCustomer.id) {
        return { 
          ...c, 
          creditDue: (c.creditDue || 0) + amount,
          creditHistory: [newCreditRecord, ...(c.creditHistory || [])],
          lastVisit: manualCreditDate
        };
      }
      return c;
    });

    setCustomers(updatedCustomers);
    setSelectedCustomer({ 
      ...selectedCustomer, 
      creditDue: (selectedCustomer.creditDue || 0) + amount,
      creditHistory: [newCreditRecord, ...(selectedCustomer.creditHistory || [])],
      lastVisit: manualCreditDate
    });

    setManualCreditAmount('');
    setManualCreditNote('');
    setManualCreditDate(todayDate);
  };

  const openEditPayment = (payment) => {
    setEditingPayment(payment);
    setEditPaymentAmount(payment.amount.toString());
    setEditPaymentNote(payment.note || '');
  };

  const handleSaveEditPayment = (e) => {
    e.preventDefault();
    const newAmount = parseFloat(editPaymentAmount);
    if (isNaN(newAmount) || newAmount <= 0) return alert("Enter a valid amount");

    const oldAmount = editingPayment.amount;
    const difference = newAmount - oldAmount; 

    if (selectedCustomer.creditDue - difference < 0) {
      if(!window.confirm("This edit will result in an overpayment (negative credit). Continue?")) return;
    }

    const updatedPaymentHistory = selectedCustomer.paymentHistory.map(p => 
      p.id === editingPayment.id ? { ...p, amount: newAmount, note: editPaymentNote } : p
    );

    const updatedCustomers = customers.map(c => {
      if (c.id === selectedCustomer.id) {
        return { ...c, creditDue: c.creditDue - difference, paymentHistory: updatedPaymentHistory };
      }
      return c;
    });

    setCustomers(updatedCustomers);
    setSelectedCustomer({ ...selectedCustomer, creditDue: selectedCustomer.creditDue - difference, paymentHistory: updatedPaymentHistory });
    setEditingPayment(null);
  };

  const handleDeletePayment = () => {
    if (!window.confirm("Are you sure you want to delete this payment record? This will add the money back to their Credit Due.")) return;

    const updatedPaymentHistory = selectedCustomer.paymentHistory.filter(p => p.id !== editingPayment.id);
    const amountToRestore = editingPayment.amount;

    const updatedCustomers = customers.map(c => {
      if (c.id === selectedCustomer.id) {
        return { ...c, creditDue: c.creditDue + amountToRestore, paymentHistory: updatedPaymentHistory };
      }
      return c;
    });

    setCustomers(updatedCustomers);
    setSelectedCustomer({ ...selectedCustomer, creditDue: selectedCustomer.creditDue + amountToRestore, paymentHistory: updatedPaymentHistory });
    setEditingPayment(null);
  };

  // Edit / Delete Manual Credit Entry Handlers
  const openEditCredit = (credit) => {
    setEditingCredit(credit);
    setEditCreditAmount(credit.amount.toString());
    setEditCreditNote(credit.note || '');
  };

  const handleSaveEditCredit = (e) => {
    e.preventDefault();
    const newAmount = parseFloat(editCreditAmount);
    if (isNaN(newAmount) || newAmount <= 0) return alert("Enter a valid amount");

    const oldAmount = editingCredit.amount;
    const difference = newAmount - oldAmount; 

    if (selectedCustomer.creditDue + difference < 0) {
      if(!window.confirm("This edit will result in negative credit due. Continue?")) return;
    }

    const updatedCreditHistory = (selectedCustomer.creditHistory || []).map(cr => 
      cr.id === editingCredit.id ? { ...cr, amount: newAmount, note: editCreditNote } : cr
    );

    const updatedCustomers = customers.map(c => {
      if (c.id === selectedCustomer.id) {
        return { ...c, creditDue: c.creditDue + difference, creditHistory: updatedCreditHistory };
      }
      return c;
    });

    setCustomers(updatedCustomers);
    setSelectedCustomer({ ...selectedCustomer, creditDue: selectedCustomer.creditDue + difference, creditHistory: updatedCreditHistory });
    setEditingCredit(null);
  };

  const handleDeleteCredit = () => {
    if (!window.confirm("Are you sure you want to delete this credit entry? This will reduce their Credit Due by ₹" + editingCredit.amount)) return;

    const updatedCreditHistory = (selectedCustomer.creditHistory || []).filter(cr => cr.id !== editingCredit.id);
    const amountToSubtract = editingCredit.amount;

    const updatedCustomers = customers.map(c => {
      if (c.id === selectedCustomer.id) {
        return { ...c, creditDue: c.creditDue - amountToSubtract, creditHistory: updatedCreditHistory };
      }
      return c;
    });

    setCustomers(updatedCustomers);
    setSelectedCustomer({ ...selectedCustomer, creditDue: selectedCustomer.creditDue - amountToSubtract, creditHistory: updatedCreditHistory });
    setEditingCredit(null);
  };

  // Send Single Customer WhatsApp (via Connected Shop WhatsApp Server, or prompt Admin to link)
  const handleSendWhatsApp = async (customer, customTemplate = null) => {
    const target = customer || selectedCustomer;
    const phone = getValidWhatsAppPhone(target?.phone);
    if (!target || !phone) {
      return alert("No valid phone number saved for this customer.");
    }

    const shopName = storeDetails?.name || "Chitranjan Cloth Store";
    const templateToUse =
      customTemplate !== null
        ? customTemplate
        : isFullPageView
        ? broadcastText
        : `Hello {name},\n\nThis is a gentle reminder from ${shopName}. You currently have an outstanding credit balance of {due}.\n\nPlease arrange a payment at your earliest convenience. Thank you!`;

    const message = buildPersonalizedMessage(templateToUse, target, shopName);

    if (waStatus.status !== 'connected') {
      if (isAdmin) {
        setShowWaConnectModal(true);
      } else {
        showToast('error', 'Shop WhatsApp is disconnected. Ask an Admin to connect WhatsApp.');
      }
      return;
    }

    setSendingSingleId(target.id);
    try {
      const res = await fetch(`${WA_SERVER_URL}/api/whatsapp/send`, {
        method: 'POST',
        headers: waHeaders,
        body: JSON.stringify({
          phone,
          name: target.name,
          village: target.village || '',
          creditDue: Number(target.creditDue) || 0,
          message,
          shopName,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || `Server error (${res.status})`);
      }
      showToast('success', `✅ WhatsApp message sent to ${target.name}!`);
    } catch (err) {
      showToast('error', `❌ Failed to send to ${target.name}: ${err.message}`);
    } finally {
      setSendingSingleId(null);
    }
  };

  // Multi-Select & 1-Click Bulk Broadcast Handlers
  const toggleBroadcastSelect = (customer) => {
    const phone = getValidWhatsAppPhone(customer?.phone);
    if (!phone) return;
    setSelectedBroadcastIds((prev) =>
      prev.includes(customer.id) ? prev.filter((id) => id !== customer.id) : [...prev, customer.id]
    );
  };

  const handleSelectAllFilteredBroadcast = () => {
    const filteredIds = reachableFilteredCustomers.map((c) => c.id);
    const allSelected =
      filteredIds.length > 0 && filteredIds.every((id) => selectedBroadcastIds.includes(id));

    if (allSelected) {
      setSelectedBroadcastIds((prev) => prev.filter((id) => !filteredIds.includes(id)));
    } else {
      setSelectedBroadcastIds((prev) => Array.from(new Set([...prev, ...filteredIds])));
    }
  };

  const insertBroadcastTag = (tag) => {
    setBroadcastText((prev) => {
      const separator = prev.endsWith(' ') || prev.length === 0 ? '' : ' ';
      return `${prev}${separator}${tag}`;
    });
    broadcastInputRef.current?.focus();
  };

  const launchBulkWhatsApp = (targetCustomers, label) => {
    if (waStatus.status !== 'connected') {
      if (isAdmin) {
        setShowWaConnectModal(true);
      } else {
        showToast('error', 'Shop WhatsApp is disconnected. Ask an Admin to connect WhatsApp.');
      }
      return;
    }

    const shopName = storeDetails?.name || "Chitranjan Cloth Store";
    const validQueue = targetCustomers
      .map((cust) => {
        const phone = getValidWhatsAppPhone(cust.phone);
        if (!phone) return null;
        return {
          id: cust.id,
          name: cust.name,
          rawPhone: cust.phone,
          phone,
          village: cust.village || '',
          creditDue: Number(cust.creditDue) || 0,
          message: buildPersonalizedMessage(broadcastText, cust, shopName),
          status: 'pending',
          errorMsg: '',
        };
      })
      .filter(Boolean);

    if (validQueue.length === 0) {
      return alert("None of the chosen customers have a valid 10-digit phone number.");
    }

    setBulkQueueState({
      label,
      items: validQueue,
      currentIndex: 0,
      isAutoRunning: true,
    });
  };

  const handleSendToSelected = () => {
    const chosen = accessibleCustomers.filter((c) => selectedBroadcastIds.includes(c.id));
    launchBulkWhatsApp(chosen, `Selected Customers (${chosen.length})`);
  };

  const handleSendToAllCustomers = () => {
    launchBulkWhatsApp(accessibleCustomers, `All Customers (${reachableAllCustomers.length})`);
  };

  const handleRetryQueueItem = (targetIdx) => {
    setBulkQueueState((prev) => {
      if (!prev) return prev;
      const updatedItems = prev.items.map((entry, idx) =>
        idx === targetIdx ? { ...entry, status: 'pending', errorMsg: '' } : entry
      );
      return {
        ...prev,
        items: updatedItems,
        currentIndex: targetIdx,
        isAutoRunning: true,
      };
    });
  };

  const handleShareReceipt = async () => {
    const element = document.getElementById('receipt-capture-area');
    if(!element) return;

    const canvas = await html2canvas(element, { scale: 2, useCORS: true, backgroundColor: '#FFFFFF' });
    canvas.toBlob(async (blob) => {
      const file = new File([blob], `Receipt_${viewingBill.id}.png`, { type: 'image/png' });
      let phone = viewingBill.customerPhone;
      
      if (phone && phone !== 'N/A') {
          phone = phone.replace(/\D/g, '');
          if(phone.length === 10) phone = '91' + phone;
      } else {
          phone = null;
      }

      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        try {
          await navigator.share({ title: 'Receipt', files: [file] });
          return;
        } catch(e) {} 
      }
      
      try {
        await navigator.clipboard.write([new ClipboardItem({'image/png': blob})]);
        alert("Receipt image copied to clipboard! Opening WhatsApp... just paste (Ctrl+V) the image directly into the chat.");
        
        if (phone && phone.length >= 10) {
          window.open(`https://api.whatsapp.com/send?phone=${phone}`, '_blank');
        } else {
           window.open(`https://web.whatsapp.com/`, '_blank');
        }
      } catch(e) {
        alert("Failed to copy image to clipboard. Please take a screenshot manually.");
      }
    });
  };

  // Reusable Shop WhatsApp Connection Card (used in Broadcast View & Admin Modal)
  const renderShopWhatsAppConnectionCard = (isModal = false) => {
    const isConnected = waStatus.status === 'connected';
    const isQrReady = waStatus.status === 'qr' && Boolean(waStatus.qrCode);
    const isOffline = waStatus.status === 'offline';
    const isWaking = waStatus.status === 'waking';
    const isDisconnected = waStatus.status === 'disconnected';

    return (
      <div
        className={`rounded-2xl border p-4 md:p-5 shadow-xs transition-all ${
          isConnected
            ? 'bg-emerald-50/70 border-emerald-200'
            : 'bg-white border-slate-200'
        }`}
      >
        <div className="flex flex-wrap justify-between items-center gap-3 pb-3 border-b border-slate-200/80">
          <div className="flex items-center gap-2.5">
            <span className="text-xl">📱</span>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-bold text-slate-800 text-base">Shop WhatsApp Connection</h3>
                <span
                  className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border ${
                    isConnected
                      ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
                      : isQrReady
                      ? 'bg-amber-100 text-amber-800 border-amber-300'
                      : isOffline || isDisconnected
                      ? 'bg-red-100 text-red-700 border-red-300'
                      : 'bg-blue-100 text-blue-700 border-blue-300'
                  }`}
                >
                  {isConnected
                    ? '🟢 Connected'
                    : isQrReady
                    ? '🟡 Scan QR Code'
                    : isOffline
                    ? '🔴 Service Unreachable'
                    : isDisconnected
                    ? '🟠 Disconnected'
                    : isWaking
                    ? '⏳ Waking Service...'
                    : '⏳ Generating QR...'}
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                Link your shop&apos;s WhatsApp number once to send reminders and bulk broadcasts directly from the POS.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => fetchWhatsAppStatus()}
              className="text-xs font-bold bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 px-3 py-1.5 rounded-lg transition-colors"
              title="Refresh connection status"
            >
              🔄 Refresh
            </button>
            {isModal && (
              <button
                type="button"
                onClick={() => setShowWaConnectModal(false)}
                className="w-8 h-8 flex items-center justify-center bg-slate-100 hover:bg-red-500 hover:text-white rounded-full text-slate-600 font-bold transition-colors"
              >
                ✕
              </button>
            )}
          </div>
        </div>

        {/* Body based on Connection State */}
        {isConnected ? (
          <div className="mt-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 bg-white p-4 rounded-xl border border-emerald-200">
            <div className="flex items-center gap-3.5">
              <div className="w-12 h-12 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center text-2xl font-bold shrink-0">
                ✓
              </div>
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-emerald-700">
                  Active Shop WhatsApp Account
                </p>
                <h4 className="text-lg font-bold text-slate-800">
                  {waStatus.name || storeDetails?.name || 'Shop WhatsApp'}
                </h4>
                <p className="text-sm font-mono text-slate-600">{waStatus.phone}</p>
              </div>
            </div>

            {isAdmin && (
              <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto justify-end">
                <button
                  type="button"
                  onClick={handleDisconnectWhatsApp}
                  disabled={waActionLoading}
                  className="px-4 py-2 bg-red-50 hover:bg-red-100 text-red-600 border border-red-200 font-bold text-xs rounded-xl transition-colors disabled:opacity-50"
                >
                  {waActionLoading ? 'Disconnecting...' : '🔌 Disconnect / Switch Number'}
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="mt-4 grid grid-cols-1 md:grid-cols-12 gap-4 items-center">
            {/* QR Code Box (Admin Only) */}
            <div className="md:col-span-5 flex flex-col items-center justify-center bg-slate-50 border border-slate-200 rounded-xl p-4 min-h-[220px]">
              {!isAdmin ? (
                <div className="text-center space-y-2 p-2">
                  <span className="text-3xl block">🔒</span>
                  <p className="text-xs font-bold text-slate-700">Admin Access Required</p>
                  <p className="text-[11px] text-slate-500 max-w-[210px] mx-auto">
                    Ask an Admin to link the shop&apos;s WhatsApp number before sending messages.
                  </p>
                </div>
              ) : isQrReady ? (
                <>
                  <img
                    src={waStatus.qrCode}
                    alt="Scan WhatsApp QR Code"
                    className="w-48 h-48 rounded-lg border border-slate-200 bg-white p-1.5 shadow-xs"
                  />
                  <span className="text-[11px] font-semibold text-slate-500 mt-2">
                    Auto-refreshing QR code...
                  </span>
                </>
              ) : isOffline ? (
                <div className="text-center space-y-2 p-2">
                  <span className="text-3xl block">⚠️</span>
                  <p className="text-xs font-bold text-red-600">WhatsApp Service Unreachable</p>
                  <p className="text-[11px] text-slate-500">
                    {waStatus.error || 'Ensure the WhatsApp bridge service is online and reachable.'}
                  </p>
                  <button
                    type="button"
                    onClick={() => fetchWhatsAppStatus()}
                    className="bg-slate-800 hover:bg-slate-900 text-white text-xs font-bold px-3.5 py-1.5 rounded-lg transition-colors"
                  >
                    Retry Connection
                  </button>
                </div>
              ) : isDisconnected ? (
                <div className="text-center space-y-2.5 p-2">
                  <span className="text-3xl block">🔌</span>
                  <p className="text-xs font-bold text-slate-800">WhatsApp Session Disconnected</p>
                  {waStatus.error && (
                    <p className="text-[11px] text-red-600 bg-red-50 border border-red-200 rounded-lg p-2 max-w-[230px] mx-auto break-words">
                      {waStatus.error}
                    </p>
                  )}
                  <button
                    type="button"
                    onClick={handleConnectWhatsApp}
                    disabled={waActionLoading}
                    className="bg-[#25D366] hover:bg-[#1ebe5d] disabled:opacity-50 text-white text-xs font-bold px-4 py-2 rounded-xl shadow-xs transition-colors"
                  >
                    {waActionLoading ? 'Starting...' : '▶️ Generate QR Code'}
                  </button>
                </div>
              ) : (
                <div className="text-center space-y-2.5 p-2">
                  <div className="w-8 h-8 border-4 border-emerald-500 border-t-transparent rounded-full animate-spin mx-auto" />
                  <p className="text-xs font-bold text-slate-700">
                    {isWaking ? 'Waking Up Server...' : 'Generating QR Code...'}
                  </p>
                  <p className="text-[11px] text-slate-500 max-w-[210px] mx-auto">
                    {waStatus.error || 'Connecting to WhatsApp servers (usually takes 2–5 seconds).'}
                  </p>
                </div>
              )}
            </div>

            {/* Instructions */}
            <div className="md:col-span-7 space-y-2.5 text-sm">
              <h4 className="font-bold text-slate-800">How to Connect Your Shop Number:</h4>
              <ol className="list-decimal list-inside space-y-1.5 text-xs text-slate-600">
                <li>
                  Open <strong>WhatsApp</strong> on your shop mobile phone.
                </li>
                <li>
                  Tap <strong>Menu (⋮)</strong> on Android or <strong>Settings</strong> on iPhone, then select{' '}
                  <strong>Linked Devices</strong>.
                </li>
                <li>
                  Tap <strong>Link a Device</strong> and point your phone camera at the QR code on the left.
                </li>
              </ol>
              <div className="p-2.5 bg-blue-50 border border-blue-100 rounded-lg text-[11px] text-blue-800">
                Once linked, your session stays saved on the server—you can send messages to all customers in 1 click without scanning again.
              </div>
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="flex flex-col md:flex-row h-full bg-slate-50 font-sans p-4 md:p-6 gap-6 overflow-y-auto md:overflow-hidden relative custom-scrollbar">
      
      {isSidebarHidden && (
        <button 
          onClick={showSidebar}
          className="absolute top-4 left-4 z-50 p-2 md:p-3 bg-slate-900 text-white rounded-xl shadow-2xl hover:bg-slate-800 transition-all hover:scale-105"
          title="Show Menu"
        >
          <svg className="w-5 h-5 md:w-6 md:h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M4 6h16M4 12h16M4 18h16" /></svg>
        </button>
      )}

      {/* NON-INTRUSIVE TOAST NOTIFICATION */}
      {waToast && (
        <div
          className={`fixed bottom-5 right-5 z-[70] px-4 py-3 rounded-xl shadow-xl border text-xs sm:text-sm font-bold flex items-center gap-2 transition-all ${
            waToast.type === 'success'
              ? 'bg-emerald-900 text-white border-emerald-700'
              : 'bg-red-900 text-white border-red-700'
          }`}
        >
          <span>{waToast.text}</span>
          <button
            type="button"
            onClick={() => setWaToast(null)}
            className="ml-2 opacity-75 hover:opacity-100"
          >
            ✕
          </button>
        </div>
      )}

      {/* SHOP WHATSAPP CONNECTION MODAL (Admin Only) */}
      {showWaConnectModal && isAdmin && (
        <div className="fixed inset-0 bg-black/60 z-[60] flex flex-col items-center justify-center p-4 backdrop-blur-sm">
          <div className="w-full max-w-2xl">
            {renderShopWhatsAppConnectionCard(true)}
          </div>
        </div>
      )}

      {/* BULK WHATSAPP BROADCAST QUEUE MODAL */}
      {bulkQueueState && (() => {
        const sentCount = bulkQueueState.items.filter((i) => i.status === 'sent').length;
        const failedCount = bulkQueueState.items.filter((i) => i.status === 'failed').length;
        const pendingCount = bulkQueueState.items.filter((i) => i.status === 'pending').length;
        const totalCount = bulkQueueState.items.length;
        const activeItem = bulkQueueState.items[bulkQueueState.currentIndex] || bulkQueueState.items[0];
        const progressPct = totalCount > 0 ? Math.round(((sentCount + failedCount) / totalCount) * 100) : 0;

        return (
          <div className="fixed inset-0 bg-black/65 z-[60] flex flex-col items-center justify-center p-4 backdrop-blur-sm">
            <div className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl relative max-h-[90vh] flex flex-col overflow-hidden border border-slate-200">
              {/* Header */}
              <div className="p-5 border-b border-slate-200 bg-emerald-50 flex justify-between items-start gap-3 shrink-0">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-xl font-bold text-slate-800">
                      📢 Sending via Shop WhatsApp
                    </h2>
                    <span className="text-xs font-bold bg-emerald-600 text-white px-2.5 py-0.5 rounded-full">
                      {bulkQueueState.label}
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 mt-1">
                    Sent: <strong className="text-emerald-700">{sentCount}</strong> • Remaining: <strong className="text-slate-800">{pendingCount}</strong>
                    {failedCount > 0 ? <> • Failed: <strong className="text-red-600">{failedCount}</strong></> : null}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setBulkQueueState(null)}
                  className="w-8 h-8 flex items-center justify-center bg-white hover:bg-red-500 hover:text-white border border-slate-200 rounded-full text-slate-600 font-bold transition-colors shrink-0"
                >
                  ✕
                </button>
              </div>

              {/* Progress Bar */}
              <div className="w-full bg-slate-200 h-2 shrink-0">
                <div
                  className="bg-[#25D366] h-2 transition-all duration-300"
                  style={{ width: `${progressPct}%` }}
                />
              </div>

              {/* Active Customer Preview & Live Controls */}
              <div className="p-4 bg-slate-50 border-b border-slate-200 shrink-0 space-y-3">
                {pendingCount > 0 && activeItem ? (
                  <div className="bg-white p-3.5 rounded-xl border border-emerald-200 shadow-xs">
                    <div className="flex flex-wrap justify-between items-center gap-2 mb-2">
                      <div>
                        <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded">
                          {bulkQueueState.isAutoRunning
                            ? `⚡ Sending (${bulkQueueState.currentIndex + 1} of ${totalCount})...`
                            : `Paused at (${bulkQueueState.currentIndex + 1} of ${totalCount})`}
                        </span>
                        <h3 className="font-bold text-slate-800 text-base mt-1">
                          {activeItem.name}{' '}
                          <span className="text-xs font-mono text-slate-500">({activeItem.rawPhone})</span>
                        </h3>
                      </div>
                    </div>
                    <p className="text-xs text-slate-600 bg-slate-50 p-2.5 rounded-lg border border-slate-100 whitespace-pre-line">
                      {activeItem.message}
                    </p>
                  </div>
                ) : (
                  <div className="bg-emerald-50 border border-emerald-200 p-4 rounded-xl text-center">
                    <p className="font-bold text-emerald-800 text-base">
                      ✅ Broadcast Complete! ({sentCount} of {totalCount} delivered)
                    </p>
                    <p className="text-xs text-emerald-700 mt-1">
                      All messages were sent directly from {waStatus.phone || 'your shop WhatsApp'}.
                    </p>
                  </div>
                )}

                {/* Pause / Resume Control */}
                {pendingCount > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="text-slate-500">
                      Delivering automatically from {waStatus.phone || 'Shop WhatsApp'}...
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setBulkQueueState((prev) =>
                          prev ? { ...prev, isAutoRunning: !prev.isAutoRunning } : prev
                        )
                      }
                      className={`px-3.5 py-1.5 rounded-lg font-bold border transition-colors ${
                        bulkQueueState.isAutoRunning
                          ? 'bg-red-50 text-red-700 border-red-200 hover:bg-red-100'
                          : 'bg-emerald-600 text-white border-emerald-600 hover:bg-emerald-700'
                      }`}
                    >
                      {bulkQueueState.isAutoRunning ? '⏸ Pause Broadcast' : '▶ Resume Broadcast'}
                    </button>
                  </div>
                )}
              </div>

              {/* Recipient List */}
              <div className="p-4 overflow-y-auto space-y-2 flex-1 custom-scrollbar">
                {bulkQueueState.items.map((item, idx) => {
                  const isCurrent = idx === bulkQueueState.currentIndex && item.status === 'pending';
                  return (
                    <div
                      key={item.id}
                      className={`p-3 rounded-xl border flex justify-between items-center gap-3 ${
                        item.status === 'sent'
                          ? 'bg-emerald-50/60 border-emerald-200'
                          : item.status === 'failed'
                          ? 'bg-red-50/70 border-red-200'
                          : isCurrent
                          ? 'bg-blue-50/70 border-blue-300'
                          : 'bg-white border-slate-200'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-mono text-slate-400">#{idx + 1}</span>
                          <span className="font-bold text-slate-800 text-sm truncate">{item.name}</span>
                          {item.village && (
                            <span className="text-[10px] text-slate-500 bg-slate-100 px-2 py-0.5 rounded">
                              {item.village}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-500 font-mono mt-0.5">
                          📞 {item.rawPhone}
                          {item.errorMsg ? <span className="text-red-600 ml-2">({item.errorMsg})</span> : null}
                        </p>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <span
                          className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${
                            item.status === 'sent'
                              ? 'bg-emerald-100 text-emerald-700'
                              : item.status === 'failed'
                              ? 'bg-red-100 text-red-700'
                              : 'bg-amber-100 text-amber-700'
                          }`}
                        >
                          {item.status === 'sent'
                            ? '✅ Sent'
                            : item.status === 'failed'
                            ? '❌ Failed'
                            : 'Queued'}
                        </span>
                        {item.status === 'failed' && (
                          <button
                            type="button"
                            onClick={() => handleRetryQueueItem(idx)}
                            className="bg-slate-800 hover:bg-slate-900 text-white text-xs font-bold px-2.5 py-1 rounded-lg transition-colors"
                          >
                            Retry
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Footer */}
              <div className="p-4 border-t border-slate-200 bg-slate-50 flex justify-end shrink-0">
                <button
                  type="button"
                  onClick={() => setBulkQueueState(null)}
                  className="bg-slate-800 hover:bg-slate-900 text-white font-bold px-5 py-2 rounded-xl text-xs transition-colors"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {showAddCustomerModal && (
        <div className="fixed inset-0 bg-black/60 z-50 flex flex-col items-center justify-center p-4 backdrop-blur-sm">
          <div className="bg-white p-6 rounded-2xl shadow-2xl w-full max-w-sm relative animate-fade-in-down">
            <button onClick={() => setShowAddCustomerModal(false)} className="absolute top-4 right-4 w-8 h-8 flex items-center justify-center bg-slate-100 hover:bg-slate-200 rounded-full text-slate-600 font-bold transition-colors">✕</button>
            <h2 className="text-xl font-bold text-slate-800 mb-6 border-b border-slate-100 pb-2">Add New Customer</h2>
            
            <form onSubmit={handleAddCustomer} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase mb-1">Customer Name *</label>
                <input type="text" value={newCustName} onChange={(e) => setNewCustName(e.target.value)} required className="w-full p-3 border border-slate-300 rounded-xl focus:ring-2 focus:ring-blue-500 outline-none bg-slate-50" />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase mb-1">Phone Number (Optional)</label>
                <input type="text" value={newCustPhone} onChange={(e) => setNewCustPhone(e.target.value)} className="w-full p-3 border border-slate-300 rounded-xl focus:ring-2 focus:ring-blue-500 outline-none bg-slate-50" />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase mb-1">Village / Town (Optional)</label>
                <input type="text" value={newCustVillage} onChange={(e) => setNewCustVillage(e.target.value)} placeholder="e.g. Rahaud" className="w-full p-3 border border-slate-300 rounded-xl focus:ring-2 focus:ring-blue-500 outline-none bg-slate-50" />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase mb-1">Address / Note (Optional)</label>
                <textarea value={newCustAddress} onChange={(e) => setNewCustAddress(e.target.value)} rows="2" className="w-full p-3 border border-slate-300 rounded-xl focus:ring-2 focus:ring-blue-500 outline-none bg-slate-50 resize-none"></textarea>
              </div>
              <div className="pt-4">
                <button type="submit" className="w-full bg-blue-600 hover:bg-blue-700 text-white font-bold py-3 rounded-xl transition-colors shadow-md">
                  Save Customer
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {editingCustomerObj && (
        <div className="fixed inset-0 bg-black/60 z-50 flex flex-col items-center justify-center p-4 backdrop-blur-sm">
          <div className="bg-white p-6 rounded-2xl shadow-2xl w-full max-w-sm relative animate-fade-in-down max-h-[90vh] overflow-y-auto">
            <button onClick={() => setEditingCustomerObj(null)} className="absolute top-4 right-4 w-8 h-8 flex items-center justify-center bg-slate-100 hover:bg-slate-200 rounded-full text-slate-600 font-bold transition-colors">✕</button>
            <h2 className="text-xl font-bold mb-4 text-slate-800 border-b border-slate-100 pb-2">Edit Profile</h2>
            <div className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase mb-1">Name</label>
                <input value={editingCustomerObj.name} onChange={e=>setEditingCustomerObj({...editingCustomerObj, name: e.target.value})} className="w-full p-3 border border-slate-300 rounded-xl focus:ring-2 focus:ring-blue-500 outline-none bg-slate-50" />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase mb-1">Phone</label>
                <input value={editingCustomerObj.phone} onChange={e=>setEditingCustomerObj({...editingCustomerObj, phone: e.target.value})} className="w-full p-3 border border-slate-300 rounded-xl focus:ring-2 focus:ring-blue-500 outline-none bg-slate-50" />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase mb-1">Village / Town</label>
                <input value={editingCustomerObj.village || ''} onChange={e=>setEditingCustomerObj({...editingCustomerObj, village: e.target.value})} className="w-full p-3 border border-slate-300 rounded-xl focus:ring-2 focus:ring-blue-500 outline-none bg-slate-50" />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase mb-1">Address / Note</label>
                <textarea value={editingCustomerObj.address} onChange={e=>setEditingCustomerObj({...editingCustomerObj, address: e.target.value})} className="w-full p-3 border border-slate-300 rounded-xl focus:ring-2 focus:ring-blue-500 outline-none bg-slate-50 resize-none" rows="2" />
              </div>
              
              <div className="border-t border-slate-200 pt-3">
                <label className="block text-xs font-bold text-slate-500 uppercase mb-1">Credit Color Override</label>
                <select 
                  value={editingCustomerObj.manualColorOverride || ''} 
                  onChange={e=>setEditingCustomerObj({...editingCustomerObj, manualColorOverride: e.target.value})}
                  className="w-full p-3 border border-slate-300 rounded-xl focus:ring-2 focus:ring-blue-500 outline-none bg-slate-50"
                >
                  <option value="">🕒 Auto-Calculate by Time</option>
                  <option value="emerald">🟢 Force Green (1st Month)</option>
                  <option value="yellow">🟡 Force Yellow (1 to 6 Months)</option>
                  <option value="red">🔴 Force Red (Over 6 Months)</option>
                </select>
              </div>

              <button onClick={handleSaveProfile} className="w-full bg-blue-600 hover:bg-blue-700 text-white font-bold py-3 rounded-xl mt-2 transition-colors shadow-md">
                Save Changes
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CUSTOMER ALL CREDIT TRANSACTIONS MODAL */}
      {showCustomerCreditModal && selectedCustomer && (() => {
        const totalCreditBillsAmt = customerCreditBills.reduce((sum, b) => sum + getBillCreditAmount(b), 0);
        const totalManualCreditAmt = customerManualCredits.reduce((sum, cr) => sum + (Number(cr.amount) || 0), 0);
        const totalPaymentsAmt = customerPayments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0);

        return (
          <div className="fixed inset-0 bg-black/60 z-50 flex flex-col items-center justify-center p-4 backdrop-blur-sm">
            <div className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl relative max-h-[90vh] flex flex-col overflow-hidden">
              <div className="p-5 border-b border-slate-200 flex justify-between items-start gap-4 bg-orange-50/70 shrink-0">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-xl font-bold text-slate-800">💳 Credit Transactions</h2>
                    <span className="text-xs font-bold bg-orange-100 text-orange-800 border border-orange-200 px-2.5 py-0.5 rounded-full">
                      {selectedCustomer.name}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 mt-1">
                    📞 {selectedCustomer.phone || 'N/A'} {selectedCustomer.village ? `• 🌍 ${selectedCustomer.village}` : ''}
                  </p>
                </div>

                <div className="flex items-center gap-3 shrink-0">
                  <div className="text-right bg-white border border-orange-200 px-3 py-1.5 rounded-xl shadow-xs">
                    <div className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Current Due</div>
                    <div className={`text-lg font-bold ${selectedCustomer.creditDue > 0 ? 'text-orange-600' : 'text-emerald-600'}`}>
                      ₹{selectedCustomer.creditDue.toFixed(2)}
                    </div>
                  </div>
                  <button
                    onClick={() => setShowCustomerCreditModal(false)}
                    className="w-8 h-8 flex items-center justify-center bg-white hover:bg-red-500 hover:text-white border border-slate-200 rounded-full text-slate-600 font-bold transition-colors"
                  >
                    ✕
                  </button>
                </div>
              </div>

              {/* Summary Strip */}
              <div className="grid grid-cols-3 gap-2.5 p-4 bg-slate-50 border-b border-slate-200 shrink-0">
                <div className="bg-white p-3 rounded-xl border border-slate-200">
                  <div className="text-[10px] font-bold text-slate-400 uppercase">Credit Bills ({customerCreditBills.length})</div>
                  <div className="text-base font-bold text-orange-700 mt-0.5">₹{totalCreditBillsAmt.toFixed(2)}</div>
                </div>
                <div className="bg-white p-3 rounded-xl border border-slate-200">
                  <div className="text-[10px] font-bold text-slate-400 uppercase">Manual Udhaar ({customerManualCredits.length})</div>
                  <div className="text-base font-bold text-amber-700 mt-0.5">₹{totalManualCreditAmt.toFixed(2)}</div>
                </div>
                <div className="bg-white p-3 rounded-xl border border-slate-200">
                  <div className="text-[10px] font-bold text-slate-400 uppercase">Paid / Settled ({customerPayments.length})</div>
                  <div className="text-base font-bold text-emerald-700 mt-0.5">₹{totalPaymentsAmt.toFixed(2)}</div>
                </div>
              </div>

              {/* Filter Tabs */}
              <div className="flex gap-2 px-4 py-3 border-b border-slate-100 overflow-x-auto shrink-0 bg-white">
                {[
                  { id: 'all', label: `All Credit (${totalCustomerCreditEntries})` },
                  { id: 'bills', label: `Credit Bills (${customerCreditBills.length})` },
                  { id: 'manual', label: `Manual Udhaar (${customerManualCredits.length})` },
                  { id: 'payments', label: `Payments (${customerPayments.length})` },
                ].map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setCreditModalTab(tab.id)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap transition-colors border ${
                      creditModalTab === tab.id
                        ? 'bg-orange-600 text-white border-orange-600 shadow-xs'
                        : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {/* Transactions Body */}
              <div className="p-4 overflow-y-auto space-y-5 flex-1 custom-scrollbar">
                {(creditModalTab === 'all' || creditModalTab === 'bills') && (
                  <div>
                    <h3 className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-2.5">
                      🧾 POS Credit Bills ({customerCreditBills.length})
                    </h3>
                    {customerCreditBills.length === 0 ? (
                      <p className="text-xs text-slate-400 bg-slate-50 p-3 rounded-xl border border-slate-100">
                        No POS credit bills recorded for this customer.
                      </p>
                    ) : (
                      <div className="space-y-2.5">
                        {customerCreditBills.map((bill) => {
                          const multi = isMultiBill(bill);
                          const creditPortion = getBillCreditAmount(bill);
                          const splitEntries = getMultiSplitEntries(bill);
                          const effectiveRefund = getTotalEffectiveRefund(bill);

                          return (
                            <div
                              key={bill.id}
                              onClick={() => setViewingBill(bill)}
                              className="p-3.5 bg-white border border-orange-200 hover:border-orange-400 rounded-xl shadow-xs hover:shadow-md cursor-pointer transition-all group"
                            >
                              <div className="flex justify-between items-start gap-2">
                                <div>
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="font-mono font-bold text-blue-600 group-hover:underline">
                                      #{bill.id}
                                    </span>
                                    <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded bg-orange-100 text-orange-700">
                                      {multi ? 'Multi (Credit Split)' : 'Credit Bill'}
                                    </span>
                                    {effectiveRefund > 0 && (
                                      <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-red-50 text-red-600 border border-red-200">
                                        ↩️ Returned: ₹{effectiveRefund.toFixed(2)}
                                      </span>
                                    )}
                                  </div>
                                  <p className="text-xs text-slate-500 mt-1">{bill.date}</p>
                                  <p className="text-xs text-slate-600 mt-1 line-clamp-1">
                                    {bill.items.map((i) => `${i.name} ×${i.quantity}`).join(', ')}
                                  </p>
                                </div>

                                <div className="text-right shrink-0">
                                  <div className="text-base font-bold text-orange-700">
                                    ₹{creditPortion.toFixed(2)}
                                  </div>
                                  {multi && (
                                    <div className="text-[10px] text-slate-400">
                                      Bill Total: ₹{bill.total.toFixed(2)}
                                    </div>
                                  )}
                                  <span className="text-[11px] font-bold text-blue-600 inline-block mt-1">
                                    View Receipt ➔
                                  </span>
                                </div>
                              </div>

                              {splitEntries.length > 0 && (
                                <div className="flex flex-wrap gap-1.5 mt-2 pt-2 border-t border-slate-100">
                                  {splitEntries.map((entry) => (
                                    <span
                                      key={entry.label}
                                      className={`text-[10px] font-bold px-2 py-0.5 rounded border ${entry.badgeClass}`}
                                    >
                                      {entry.label}: ₹{entry.amount}
                                    </span>
                                  ))}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {(creditModalTab === 'all' || creditModalTab === 'manual') && (
                  <div>
                    <h3 className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-2.5">
                      📦 Manual Credit / Udhaar Entries ({customerManualCredits.length})
                    </h3>
                    {customerManualCredits.length === 0 ? (
                      <p className="text-xs text-slate-400 bg-slate-50 p-3 rounded-xl border border-slate-100">
                        No manual credit entries recorded for this customer.
                      </p>
                    ) : (
                      <div className="space-y-2.5">
                        {customerManualCredits.map((credit) => (
                          <div
                            key={credit.id}
                            className="p-3.5 bg-orange-50/70 border border-orange-200 rounded-xl flex justify-between items-center gap-3"
                          >
                            <div>
                              <div className="flex items-center gap-2">
                                <span className="font-bold text-xs text-orange-800">Manual Credit</span>
                                <span className="text-[11px] bg-white border border-orange-200 text-orange-800 px-2 py-0.5 rounded font-semibold">
                                  {credit.date}
                                </span>
                              </div>
                              <p className="text-xs text-slate-700 mt-1">
                                {credit.note || 'No description provided'}
                              </p>
                            </div>
                            <div className="flex items-center gap-2.5 shrink-0">
                              <span className="font-bold text-orange-700 text-base">
                                + ₹{Number(credit.amount).toFixed(2)}
                              </span>
                              <button
                                type="button"
                                onClick={() => openEditCredit(credit)}
                                className="bg-white border border-orange-200 text-orange-600 hover:bg-orange-600 hover:text-white px-2.5 py-1.5 rounded-lg text-xs font-bold transition-colors"
                              >
                                ✏️ Edit
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {creditModalTab === 'payments' && (
                  <div>
                    <h3 className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-2.5">
                      💵 Received Credit Payments ({customerPayments.length})
                    </h3>
                    {customerPayments.length === 0 ? (
                      <p className="text-xs text-slate-400 bg-slate-50 p-3 rounded-xl border border-slate-100">
                        No credit payments logged yet.
                      </p>
                    ) : (
                      <div className="space-y-2.5">
                        {customerPayments.map((payment) => (
                          <div
                            key={payment.id}
                            className="p-3.5 bg-emerald-50/70 border border-emerald-200 rounded-xl flex justify-between items-center gap-3"
                          >
                            <div>
                              <div className="flex items-center gap-2">
                                <span className="font-bold text-xs text-emerald-800">Payment Received</span>
                                <span className="text-[11px] bg-white border border-emerald-200 text-emerald-800 px-2 py-0.5 rounded font-semibold">
                                  {payment.date}
                                </span>
                              </div>
                              <p className="text-xs text-slate-700 mt-1">
                                {payment.note || 'Cash Payment'}
                              </p>
                            </div>
                            <div className="flex items-center gap-2.5 shrink-0">
                              <span className="font-bold text-emerald-700 text-base">
                                - ₹{Number(payment.amount).toFixed(2)}
                              </span>
                              <button
                                type="button"
                                onClick={() => openEditPayment(payment)}
                                className="bg-white border border-emerald-200 text-emerald-600 hover:bg-emerald-600 hover:text-white px-2.5 py-1.5 rounded-lg text-xs font-bold transition-colors"
                              >
                                ✏️ Edit
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="p-4 border-t border-slate-200 bg-slate-50 flex justify-between items-center gap-3 shrink-0">
                <button
                  type="button"
                  disabled={sendingSingleId === selectedCustomer.id}
                  onClick={() => handleSendWhatsApp(selectedCustomer)}
                  className="bg-[#25D366] hover:bg-[#1ebe5d] disabled:opacity-50 text-white font-bold px-4 py-2 rounded-xl text-xs transition-colors shadow-xs"
                >
                  {sendingSingleId === selectedCustomer.id ? '⏳ Sending...' : '💬 Send Credit Reminder'}
                </button>
                <button
                  type="button"
                  onClick={() => setShowCustomerCreditModal(false)}
                  className="bg-slate-800 hover:bg-slate-900 text-white font-bold px-5 py-2 rounded-xl text-xs transition-colors"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {editingPayment && (
        <div className="fixed inset-0 bg-black/60 z-[60] flex flex-col items-center justify-center p-4 backdrop-blur-sm">
          <div className="bg-white p-6 rounded-2xl shadow-2xl w-full max-w-sm relative animate-fade-in-down">
            <button onClick={() => setEditingPayment(null)} className="absolute top-4 right-4 w-8 h-8 flex items-center justify-center bg-slate-100 hover:bg-slate-200 rounded-full text-slate-600 font-bold transition-colors">✕</button>
            <h2 className="text-xl font-bold text-slate-800 mb-1">Edit Payment</h2>
            <p className="text-xs text-slate-500 mb-6 border-b border-slate-100 pb-4">Logged: {editingPayment.date}</p>
            
            <form onSubmit={handleSaveEditPayment} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase mb-1">Payment Amount (₹)</label>
                <input 
                  type="number" 
                  step="0.01" 
                  value={editPaymentAmount} 
                  onChange={(e) => setEditPaymentAmount(e.target.value)} 
                  className="w-full p-3 text-lg font-bold border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-500 outline-none bg-emerald-50 text-emerald-700" 
                  required 
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase mb-1">Note / Description</label>
                <input 
                  type="text" 
                  value={editPaymentNote} 
                  onChange={(e) => setEditPaymentNote(e.target.value)} 
                  className="w-full p-3 border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-500 outline-none bg-slate-50" 
                />
              </div>

              <div className="flex gap-3 pt-4">
                <button type="button" onClick={handleDeletePayment} className="flex-1 bg-red-50 text-red-600 hover:bg-red-100 font-bold py-3 rounded-xl transition-colors border border-red-200">
                  🗑️ Delete
                </button>
                <button type="submit" className="flex-[2] bg-emerald-500 hover:bg-emerald-600 text-white font-bold py-3 rounded-xl transition-colors shadow-md">
                  Save Changes
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Manual Credit Modal */}
      {editingCredit && (
        <div className="fixed inset-0 bg-black/60 z-[60] flex flex-col items-center justify-center p-4 backdrop-blur-sm">
          <div className="bg-white p-6 rounded-2xl shadow-2xl w-full max-w-sm relative animate-fade-in-down">
            <button onClick={() => setEditingCredit(null)} className="absolute top-4 right-4 w-8 h-8 flex items-center justify-center bg-slate-100 hover:bg-slate-200 rounded-full text-slate-600 font-bold transition-colors">✕</button>
            <h2 className="text-xl font-bold text-slate-800 mb-1">Edit Credit Entry</h2>
            <p className="text-xs text-slate-500 mb-6 border-b border-slate-100 pb-4">Date: {editingCredit.date}</p>
            
            <form onSubmit={handleSaveEditCredit} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase mb-1">Credit Amount (₹)</label>
                <input 
                  type="number" 
                  step="0.01" 
                  value={editCreditAmount} 
                  onChange={(e) => setEditCreditAmount(e.target.value)} 
                  className="w-full p-3 text-lg font-bold border border-slate-300 rounded-xl focus:ring-2 focus:ring-orange-500 outline-none bg-orange-50 text-orange-700" 
                  required 
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase mb-1">Note / Description</label>
                <input 
                  type="text" 
                  value={editCreditNote} 
                  onChange={(e) => setEditCreditNote(e.target.value)} 
                  className="w-full p-3 border border-slate-300 rounded-xl focus:ring-2 focus:ring-orange-500 outline-none bg-slate-50" 
                />
              </div>

              <div className="flex gap-3 pt-4">
                <button type="button" onClick={handleDeleteCredit} className="flex-1 bg-red-50 text-red-600 hover:bg-red-100 font-bold py-3 rounded-xl transition-colors border border-red-200">
                  🗑️ Delete
                </button>
                <button type="submit" className="flex-[2] bg-orange-500 hover:bg-orange-600 text-white font-bold py-3 rounded-xl transition-colors shadow-md">
                  Save Changes
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {viewingBill && (() => {
        const viewingSplitEntries = getMultiSplitEntries(viewingBill);
        const viewingReturnedItems = viewingBill.items.filter((i) => (i.returnedQty || 0) > 0);
        // Only post-discount sale amount is deducted (GST is NOT deducted)
        const effectiveRefundTotal = getTotalEffectiveRefund(viewingBill);
        const viewingNetTotal = Math.max(0, (viewingBill.total || 0) - effectiveRefundTotal);
        const hasDiscount = (Number(viewingBill.discountPercent) || 0) > 0;

        return (
          <div className="fixed inset-0 bg-black/60 z-[60] flex flex-col items-center justify-center p-4">
            <div className="bg-white p-6 rounded-2xl shadow-2xl w-full max-w-md relative max-h-[90vh] overflow-y-auto">
              <button onClick={() => setViewingBill(null)} className="absolute top-4 right-4 w-8 h-8 flex items-center justify-center bg-slate-100 hover:bg-red-500 hover:text-white rounded-full text-slate-600 font-bold transition-colors">✕</button>
              
              <div id="receipt-capture-area" className="bg-white p-4">
                <div className="flex items-center justify-between gap-2 mb-1">
                  <h2 className="text-2xl font-bold text-slate-800">Receipt #{viewingBill.id}</h2>
                  {(effectiveRefundTotal > 0 || viewingReturnedItems.length > 0) && (
                    <span className="bg-red-100 text-red-700 border border-red-200 text-[10px] font-bold px-2 py-0.5 rounded-full uppercase">
                      Return Logged
                    </span>
                  )}
                </div>
                <p className="text-sm text-slate-500 mb-4">{viewingBill.date}</p>
                
                <div className="bg-slate-50 p-4 rounded-xl border border-slate-200 mb-4 text-sm space-y-1.5">
                  <p><strong>Cashier:</strong> {viewingBill.cashierName}</p>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <strong>Payment Method:</strong>
                    <span className={`px-2 py-0.5 rounded text-xs font-bold border ${
                      viewingBill.paymentMethod === 'Cash' ? 'bg-emerald-50 text-emerald-700 border-emerald-200' :
                      viewingBill.paymentMethod === 'Online' ? 'bg-blue-50 text-blue-700 border-blue-200' :
                      isMultiBill(viewingBill) ? 'bg-indigo-50 text-indigo-700 border-indigo-200' :
                      'bg-orange-50 text-orange-700 border-orange-200'
                    }`}>
                      {isMultiBill(viewingBill) ? 'Multi Payment' : (viewingBill.paymentMethod || 'Cash')}
                    </span>
                  </div>
                  {viewingSplitEntries.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      {viewingSplitEntries.map((entry) => (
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

                <h3 className="font-bold text-slate-700 mb-2 uppercase text-xs tracking-wider border-b border-slate-200 pb-1">Items Purchased</h3>
                <div className="space-y-3 mb-5">
                  {viewingBill.items.map(item => {
                    const returnedQty = Number(item.returnedQty) || 0;
                    const isFullyReturned = item.returned || returnedQty >= item.quantity;
                    const keptQty = Math.max(0, item.quantity - returnedQty);

                    return (
                      <div
                        key={item.id}
                        className={`flex justify-between items-start text-sm p-2 rounded-lg ${
                          returnedQty > 0 ? 'bg-red-50/60 border border-red-100' : ''
                        }`}
                      >
                        <div className="pr-2">
                          <p className={`font-semibold ${isFullyReturned ? 'line-through text-slate-400' : 'text-slate-800'}`}>
                            {item.name}
                          </p>
                          <p className="text-xs text-slate-500">
                            {item.quantity} x ₹{item.price.toFixed(2)}
                          </p>
                          {returnedQty > 0 && (
                            <span className="inline-block mt-1 text-[11px] font-bold text-red-600 bg-red-100 border border-red-200 px-2 py-0.5 rounded">
                              ↩️ Returned: {returnedQty} pc{item.returnDate ? ` • ${item.returnDate}` : ''}
                            </span>
                          )}
                        </div>
                        <div className="text-right shrink-0">
                          <p className={`font-bold ${isFullyReturned ? 'line-through text-slate-400' : 'text-slate-800'}`}>
                            ₹{(item.price * item.quantity).toFixed(2)}
                          </p>
                          {returnedQty > 0 && !isFullyReturned && (
                            <p className="text-[11px] font-bold text-emerald-700">
                              Kept ({keptQty}): ₹{(item.price * keptQty).toFixed(2)}
                            </p>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {viewingReturnedItems.length > 0 && (
                  <div className="mb-5 p-3 bg-red-50 border border-red-200 rounded-xl text-xs">
                    <div className="font-bold text-red-700 uppercase tracking-wider mb-1.5">
                      ↩️ Return Summary ({viewingReturnedItems.length}{' '}
                      {viewingReturnedItems.length === 1 ? 'Item' : 'Items'})
                      {hasDiscount ? ` • After ${viewingBill.discountPercent}% Disc.` : ''}
                    </div>
                    <div className="space-y-1 text-slate-700">
                      {viewingReturnedItems.map((ret) => {
                        const retEffectiveAmt = getDiscountedItemRefund(ret, viewingBill);
                        return (
                          <div key={`ret-${ret.id}`} className="flex justify-between">
                            <span>
                              {ret.name} × {ret.returnedQty}
                              {ret.returnDate ? ` (${ret.returnDate})` : ''}
                            </span>
                            <span className="font-bold text-red-600">
                              -₹{retEffectiveAmt.toFixed(2)}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="border-t-2 border-slate-200 pt-4 space-y-1 text-sm">
                  <div className="flex justify-between text-slate-500"><span>Subtotal:</span><span>₹{viewingBill.subtotal.toFixed(2)}</span></div>
                  {viewingBill.discountAmount > 0 && <div className="flex justify-between text-red-500"><span>Discount ({viewingBill.discountPercent}%):</span><span>-₹{viewingBill.discountAmount.toFixed(2)}</span></div>}
                  {viewingBill.gstAmount > 0 && <div className="flex justify-between text-emerald-600"><span>GST ({viewingBill.gstPercent}%):</span><span>+₹{viewingBill.gstAmount.toFixed(2)}</span></div>}
                  <div className="flex justify-between text-lg font-bold text-slate-900 border-t border-slate-200 mt-2 pt-2">
                    <span>{effectiveRefundTotal > 0 ? 'Original Total:' : 'Total:'}</span>
                    <span>₹{viewingBill.total.toFixed(2)}</span>
                  </div>
                  {effectiveRefundTotal > 0 && (
                    <>
                      <div className="flex justify-between text-sm font-bold text-red-600 pt-1">
                        <span>
                          Returned Sale Value{hasDiscount ? ` (after ${viewingBill.discountPercent}% disc.)` : ''}:
                        </span>
                        <span>-₹{effectiveRefundTotal.toFixed(2)}</span>
                      </div>
                      <div className="flex justify-between text-base font-bold text-slate-900 border-t border-dashed border-slate-300 pt-1.5 mt-1">
                        <span>Net Bill Amount:</span>
                        <span>₹{viewingNetTotal.toFixed(2)}</span>
                      </div>
                    </>
                  )}
                </div>
              </div>
              
              <div className="flex gap-2 mt-6">
                <button onClick={() => setViewingBill(null)} className="flex-1 bg-slate-200 hover:bg-slate-300 text-slate-800 font-bold py-3 rounded-xl transition-colors">Close</button>
                <button onClick={handleShareReceipt} className="flex-1 bg-[#25D366] hover:bg-[#1ebe5d] text-white font-bold py-3 rounded-xl transition-colors shadow-sm flex items-center justify-center gap-2">
                  <span>💬 WhatsApp</span>
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* FULL PAGE VIEW: SHOP WHATSAPP CONNECTION & 1-CLICK BROADCAST */}
      {isFullPageView ? (
        <div className="flex-1 bg-white rounded-2xl shadow-sm border border-slate-200 p-4 md:p-6 flex flex-col h-full overflow-y-auto custom-scrollbar relative">
          <div className="flex flex-wrap justify-between items-center gap-3 mb-4 border-b border-slate-100 pb-3">
            <div>
              <h2 className="text-2xl font-bold text-slate-800">📢 Shop WhatsApp &amp; Customer Broadcast</h2>
              <p className="text-xs text-slate-500">Connect your shop WhatsApp number and send personalized messages to all customers in one click.</p>
            </div>
            <button 
              onClick={() => setIsFullPageView(false)} 
              className="bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold px-4 py-2 rounded-xl transition-colors text-sm"
            >
              ← Back to Split View
            </button>
          </div>

          {/* 1. Shop WhatsApp Connection Section */}
          <div className="mb-5">
            {renderShopWhatsAppConnectionCard(false)}
          </div>

          {/* 2. Broadcast Message Composer & 1-Click Send Toolbar */}
          <div className="mb-6 p-4 bg-blue-50 border border-blue-200 rounded-xl shadow-xs space-y-3">
            <div className="flex flex-wrap justify-between items-center gap-2">
              <h3 className="font-bold text-blue-900 text-sm">✉️ Broadcast Message Composer</h3>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    setBroadcastText(
                      `Hello {name}! New festive arrivals are now available at ${storeDetails?.name || 'Chitranjan Cloth Store'}. Visit us soon! ✨`
                    )
                  }
                  className="text-[11px] font-bold bg-white hover:bg-blue-100 text-blue-800 border border-blue-200 px-2.5 py-1 rounded-lg transition-colors"
                >
                  ✨ Festive Offer Preset
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setBroadcastText(
                      `Hello {name}, this is a gentle reminder from ${storeDetails?.name || 'Chitranjan Cloth Store'}. You have an outstanding credit balance of {due}. Please arrange a payment at your earliest convenience. Thank you!`
                    )
                  }
                  className="text-[11px] font-bold bg-white hover:bg-orange-100 text-orange-800 border border-orange-200 px-2.5 py-1 rounded-lg transition-colors"
                >
                  💳 Credit Reminder Preset
                </button>
              </div>
            </div>

            <textarea 
              ref={broadcastInputRef}
              value={broadcastText}
              onChange={(e) => setBroadcastText(e.target.value)}
              rows="2"
              className="w-full p-3 border border-blue-300 rounded-xl focus:ring-2 focus:ring-blue-500 outline-none text-sm bg-white"
              placeholder="Type your promotional message or reminder here... Use {name}, {due}, or {village} to personalize."
            />

            {/* Variable Insertion Chips */}
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="text-blue-800 font-semibold">Insert tag:</span>
              {['{name}', '{due}', '{village}'].map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => insertBroadcastTag(tag)}
                  className="font-mono text-[11px] font-bold bg-white hover:bg-blue-100 text-blue-700 border border-blue-200 px-2 py-0.5 rounded-md transition-colors"
                >
                  + {tag}
                </button>
              ))}
            </div>

            {/* Bulk Selection & 1-Click Send Controls */}
            <div className="pt-2 border-t border-blue-200/80 flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleSelectAllFilteredBroadcast}
                  disabled={reachableFilteredCustomers.length === 0}
                  className="bg-white hover:bg-slate-100 disabled:opacity-50 text-slate-800 border border-slate-300 font-bold text-xs px-3 py-2 rounded-xl transition-colors"
                >
                  {reachableFilteredCustomers.length > 0 &&
                  reachableFilteredCustomers.every((c) => selectedBroadcastIds.includes(c.id))
                    ? `☑️ Deselect Filtered (${reachableFilteredCustomers.length})`
                    : `☐ Select All Filtered (${reachableFilteredCustomers.length})`}
                </button>

                {selectedBroadcastIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setSelectedBroadcastIds([])}
                    className="bg-white hover:bg-red-50 text-red-600 border border-red-200 font-bold text-xs px-3 py-2 rounded-xl transition-colors"
                  >
                    ✕ Clear ({selectedBroadcastIds.length})
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {selectedBroadcastIds.length > 0 && (
                  <button
                    type="button"
                    onClick={handleSendToSelected}
                    className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs sm:text-sm px-4 py-2 rounded-xl shadow-xs transition-colors flex items-center gap-1.5"
                  >
                    <span>⚡ Send to Selected ({selectedBroadcastIds.length})</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={handleSendToAllCustomers}
                  disabled={reachableAllCustomers.length === 0}
                  className="bg-[#25D366] hover:bg-[#1ebe5d] disabled:opacity-45 disabled:cursor-not-allowed text-white font-bold text-xs sm:text-sm px-4 py-2 rounded-xl shadow-xs transition-colors flex items-center gap-1.5"
                >
                  <span>
                    {waStatus.status === 'connected'
                      ? `⚡ 1-Click Send to All Customers (${reachableAllCustomers.length})`
                      : isAdmin
                      ? `📱 Connect WhatsApp to Send (${reachableAllCustomers.length})`
                      : `📱 WhatsApp Disconnected (${reachableAllCustomers.length})`}
                  </span>
                </button>
              </div>
            </div>
          </div>

          {/* Top Filter & Outstanding Banner */}
          <div className="flex flex-wrap gap-2 mb-4 shrink-0">
            <div className="relative flex-1 min-w-[200px]">
              <span className="absolute left-3 top-3 text-slate-400">🔍</span>
              <input 
                type="text" 
                placeholder="Search name or village..." 
                value={search} 
                onChange={(e) => setSearch(e.target.value)} 
                className="w-full pl-9 pr-4 py-2.5 bg-slate-100 border-transparent rounded-xl focus:bg-white focus:border-blue-500 focus:ring-2 focus:ring-blue-200 transition-all outline-none text-sm" 
              />
            </div>
            
            <select 
              value={villageFilter}
              onChange={(e) => setVillageFilter(e.target.value)}
              className="bg-white border border-slate-200 text-slate-600 font-bold px-4 py-2.5 rounded-xl text-sm outline-none focus:ring-2 focus:ring-blue-500 shadow-xs"
            >
              <option value="all">🌍 All Villages</option>
              {uniqueVillages.map(v => <option key={v} value={v}>{v}</option>)}
            </select>

            {isAdmin && (
              <button 
                onClick={() => {
                  setShowCreditOnly(!showCreditOnly);
                  setCreditColorFilter('all'); 
                }}
                className={`font-bold px-4 py-2.5 rounded-xl transition-colors shadow-xs whitespace-nowrap text-sm border flex items-center ${showCreditOnly ? 'bg-orange-100 text-orange-700 border-orange-300 hover:bg-orange-200' : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'}`}
              >
                {showCreditOnly ? '👥 View All' : '💳 Credit Only'}
              </button>
            )}

            <button 
              onClick={() => setShowAddCustomerModal(true)}
              className="bg-blue-600 hover:bg-blue-700 text-white font-bold px-5 py-2.5 rounded-xl transition-colors whitespace-nowrap shadow-xs text-sm"
            >
              + Add Customer
            </button>
          </div>

          {/* Total Outstanding Banner */}
          <div className="bg-[#1e293b] rounded-xl p-4 mb-6 flex justify-between items-center shadow-md">
            <span className="text-slate-200 font-bold text-xs uppercase tracking-widest">
              TOTAL OUTSTANDING
            </span>
            <span className="text-white font-bold text-xl">
              ₹{totalFilteredCredit.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </span>
          </div>

          {/* Full Page Customer Cards Grid with Multi-Select Checkboxes */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 pb-6">
            {filteredCustomers.length === 0 ? (
              <p className="text-center text-slate-400 col-span-full py-10">No customers found.</p>
            ) : (
              filteredCustomers.map(customer => {
                const status = getCustomerStatus(customer);
                const validPhone = getValidWhatsAppPhone(customer.phone);
                const isChecked = selectedBroadcastIds.includes(customer.id);

                return (
                  <div 
                    key={customer.id} 
                    onClick={() => validPhone && toggleBroadcastSelect(customer)}
                    className={`p-4 rounded-xl border-l-[6px] border shadow-xs hover:shadow-md transition-all flex flex-col justify-between ${
                      validPhone ? 'cursor-pointer' : ''
                    } ${
                      isChecked
                        ? 'ring-2 ring-emerald-500 border-emerald-400 bg-emerald-50/30'
                        : 'border-slate-200 bg-white'
                    } ${status.border}`}
                  >
                    <div>
                      <div className="flex justify-between items-start gap-2 mb-2">
                        <div className="flex items-start gap-2.5 min-w-0">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            disabled={!validPhone}
                            onChange={() => toggleBroadcastSelect(customer)}
                            onClick={(e) => e.stopPropagation()}
                            title={validPhone ? 'Select for bulk WhatsApp' : 'No valid phone number'}
                            className="mt-1 w-4 h-4 accent-emerald-600 rounded cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed shrink-0"
                          />
                          <h3 className="font-bold text-slate-800 text-base truncate">{customer.name}</h3>
                        </div>
                        {customer.creditDue > 0 && (
                          <span className={`${status.badgeBg} ${status.text} text-[10px] font-bold px-2 py-0.5 rounded-full uppercase tracking-wider shrink-0`}>
                            Due: ₹{customer.creditDue.toFixed(2)}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center justify-between gap-2 mb-1 pl-6">
                        <p className="text-xs text-slate-500">📞 {customer.phone || 'N/A'}</p>
                        {!validPhone && (
                          <span className="text-[10px] font-semibold text-slate-400 bg-slate-100 px-2 py-0.5 rounded">
                            No WhatsApp #
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-500 mb-3 pl-6">🌍 {customer.village || 'No Village Recorded'}</p>
                    </div>

                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="flex items-center justify-between pt-3 border-t border-slate-100 gap-2"
                    >
                      <button 
                        onClick={() => handleSelectCustomer(customer)}
                        className="text-xs font-bold text-blue-600 hover:underline"
                      >
                        📂 View Profile
                      </button>
                      <button 
                        onClick={() => handleSendWhatsApp(customer, broadcastText)}
                        disabled={!validPhone || sendingSingleId === customer.id}
                        className="bg-[#25D366] hover:bg-[#1ebe5d] disabled:opacity-45 disabled:cursor-not-allowed text-white font-bold text-xs px-3 py-1.5 rounded-lg shadow-xs flex items-center gap-1 transition-colors"
                      >
                        <span>{sendingSingleId === customer.id ? '⏳ Sending...' : '💬 Send'}</span>
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      ) : (
        <>
          <div ref={listRef} className="flex w-full md:w-1/3 bg-white rounded-2xl shadow-sm border border-slate-200 p-4 md:p-6 flex-col h-[55vh] md:h-full overflow-hidden shrink-0 mt-12 md:mt-0">
            <div className="flex flex-wrap justify-between items-center gap-2 mb-4 shrink-0">
              <h2 className={`text-2xl font-bold text-slate-800 ${isSidebarHidden ? 'ml-12 md:ml-12' : ''}`}>Customers</h2>
              <div className="flex items-center gap-1.5">
                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => setShowWaConnectModal(true)}
                    className={`text-xs font-bold px-2.5 py-2 rounded-xl border transition-colors whitespace-nowrap ${
                      waStatus.status === 'connected'
                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'
                        : 'bg-amber-50 text-amber-800 border-amber-200 hover:bg-amber-100'
                    }`}
                    title="Manage Shop WhatsApp Connection"
                  >
                    {waStatus.status === 'connected' ? '🟢 Linked' : '📱 Connect WA'}
                  </button>
                )}
                <button 
                  onClick={() => setIsFullPageView(true)}
                  className="bg-[#25D366] hover:bg-[#1ebe5d] text-white text-xs font-bold px-3 py-2 rounded-xl transition-colors shadow-xs whitespace-nowrap"
                >
                  📢 Broadcast ({reachableAllCustomers.length})
                </button>
              </div>
            </div>
            
            <div className="flex flex-wrap gap-2 mb-4 shrink-0">
              <div className="relative flex-1 min-w-[150px]">
                <span className="absolute left-3 top-2.5 text-slate-400">🔍</span>
                <input 
                  type="text" 
                  placeholder="Search name or village..." 
                  value={search} 
                  onChange={(e) => setSearch(e.target.value)} 
                  className="w-full pl-9 pr-4 py-2 bg-slate-100 border-transparent rounded-xl focus:bg-white focus:border-blue-500 focus:ring-2 focus:ring-blue-200 transition-all outline-none text-sm" 
                />
              </div>
              
              <select 
                value={villageFilter}
                onChange={(e) => setVillageFilter(e.target.value)}
                className="bg-white border border-slate-200 text-slate-600 font-bold px-3 py-2 rounded-xl text-xs outline-none focus:ring-2 focus:ring-blue-500 shadow-xs min-w-[100px]"
              >
                <option value="all">🌍 All Villages</option>
                {uniqueVillages.map(v => <option key={v} value={v}>{v}</option>)}
              </select>

              {isAdmin && (
                <button 
                  onClick={() => {
                    setShowCreditOnly(!showCreditOnly);
                    setCreditColorFilter('all'); 
                  }}
                  className={`font-bold px-3 py-2 rounded-xl transition-colors shadow-xs whitespace-nowrap text-sm border flex items-center ${showCreditOnly ? 'bg-orange-100 text-orange-700 border-orange-300 hover:bg-orange-200' : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'}`}
                  title="View customers with pending credit"
                >
                  {showCreditOnly ? '👥 View All' : '💳 Credit Only'}
                </button>
              )}

              <button 
                onClick={() => setShowAddCustomerModal(true)}
                className="bg-blue-600 hover:bg-blue-700 text-white font-bold px-4 py-2 rounded-xl transition-colors whitespace-nowrap shadow-xs"
              >
                + Add
              </button>
            </div>

            {/* Credit Color Sub-Filter Row */}
            {showCreditOnly && (
              <div className="flex gap-2 mb-4 overflow-x-auto shrink-0 pb-1 custom-scrollbar">
                <button 
                  onClick={() => setCreditColorFilter('all')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap transition-colors border ${creditColorFilter === 'all' ? 'bg-slate-800 text-white border-slate-800 shadow-xs' : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'}`}
                >
                  All Credit
                </button>
                <button 
                  onClick={() => setCreditColorFilter('emerald')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap transition-colors border ${creditColorFilter === 'emerald' ? 'bg-emerald-500 text-white border-emerald-500 shadow-xs' : 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'}`}
                >
                  🟢 <span className="hidden sm:inline">Green</span> (≤ 1M)
                </button>
                <button 
                  onClick={() => setCreditColorFilter('yellow')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap transition-colors border ${creditColorFilter === 'yellow' ? 'bg-yellow-500 text-white border-yellow-500 shadow-xs' : 'bg-yellow-50 text-yellow-700 border-yellow-200 hover:bg-yellow-100'}`}
                >
                  🟡 <span className="hidden sm:inline">Yellow</span> (1-6M)
                </button>
                <button 
                  onClick={() => setCreditColorFilter('red')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap transition-colors border ${creditColorFilter === 'red' ? 'bg-red-500 text-white border-red-500 shadow-xs' : 'bg-red-50 text-red-700 border-red-200 hover:bg-red-100'}`}
                >
                  🔴 <span className="hidden sm:inline">Red</span> (&gt; 6M)
                </button>
              </div>
            )}

            {/* Total Dynamic Credit Banner */}
            {totalFilteredCredit > 0 && (
              <div className="bg-slate-800 rounded-xl p-3 mb-4 flex justify-between items-center shrink-0 shadow-xs transition-all">
                <span className="text-slate-300 font-semibold text-[11px] uppercase tracking-widest">
                  Total Outstanding
                </span>
                <span className="text-white font-bold text-lg">
                  ₹{totalFilteredCredit.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </span>
              </div>
            )}

            <div className="flex-1 overflow-y-auto space-y-2 pr-1 custom-scrollbar">
              {filteredCustomers.length === 0 ? (
                <p className="text-center text-slate-400 mt-10">No customers found.</p>
              ) : (
                filteredCustomers.map(customer => {
                  const status = getCustomerStatus(customer);
                  const isSelected = selectedCustomer?.id === customer.id;
                  
                  return (
                    <div 
                      key={customer.id} 
                      onClick={() => handleSelectCustomer(customer)}
                      className={`p-4 rounded-xl border-l-[6px] border border-slate-200 cursor-pointer transition-all ${isSelected ? 'shadow-md ' + status.bg : 'bg-white hover:shadow-xs'} ${status.border}`}
                    >
                      <div className="flex justify-between items-start mb-1">
                        <h3 className="font-bold text-slate-800 truncate pr-2">{customer.name}</h3>
                        {customer.creditDue > 0 && (
                          <span className={`${status.badgeBg} ${status.text} text-[10px] font-bold px-2 py-0.5 rounded-full uppercase tracking-wider shrink-0`}>
                            Due: ₹{customer.creditDue.toFixed(2)}
                          </span>
                        )}
                      </div>
                      <div className="flex justify-between text-xs text-slate-500">
                        <span>📞 {customer.phone || 'N/A'}</span>
                        <span className="font-medium text-slate-700">Spent: ₹{customer.totalSpent?.toFixed(2) || '0.00'}</span>
                      </div>
                      {customer.village && (
                        <div className="text-[10px] text-slate-400 font-bold uppercase tracking-wider mt-1">
                          🌍 {customer.village}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>

          <div ref={detailsRef} className="flex w-full md:w-2/3 bg-white rounded-2xl shadow-sm border border-slate-200 flex-col min-h-[60vh] md:h-full overflow-hidden shrink-0 mt-2 md:mt-0">
            {!selectedCustomer ? (
              <div className="flex-1 flex flex-col items-center justify-center text-slate-400 min-h-[300px]">
                <span className="text-6xl mb-4">👤</span>
                <p className="text-lg font-medium">Select a customer to view details</p>
              </div>
            ) : (
              <div className="flex flex-col h-full overflow-hidden">
                
                <div className={`p-4 md:p-6 border-b shrink-0 ${getCustomerStatus(selectedCustomer).bg} border-slate-200 transition-colors`}>
                  <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
                    
                    <div className="flex-1 min-w-0 w-full">
                      <div className="flex justify-between items-start w-full">
                        <h2 className="text-3xl font-bold text-slate-800 truncate pr-2">{selectedCustomer.name}</h2>
                        {isAdmin && (
                          <button 
                            onClick={handleDeleteCustomer} 
                            className="text-xs font-bold text-red-400 hover:text-white border border-red-200 hover:bg-red-500 py-1.5 px-3 rounded-lg transition-colors shrink-0 bg-white"
                          >
                            Delete Profile
                          </button>
                        )}
                      </div>
                      <p className="text-slate-500 mt-1 font-mono text-sm">📞 {selectedCustomer.phone}</p>
                      <p className="text-xs text-slate-400 mt-1">Last Visit: {selectedCustomer.lastVisit}</p>
                      
                      <p className="text-xs font-bold text-slate-500 uppercase tracking-widest mt-2">
                        🌍 {selectedCustomer.village || 'No Village/Town Saved'}
                      </p>

                      <div className="mt-3">
                        <div className="group flex items-start gap-2 max-w-md">
                          <p className={`text-sm ${selectedCustomer.address ? 'text-slate-600' : 'text-slate-400 italic'}`}>
                            {selectedCustomer.address ? `📍 ${selectedCustomer.address}` : 'No address saved.'}
                          </p>
                        </div>
                        <button onClick={() => setEditingCustomerObj(selectedCustomer)} className="text-blue-600 bg-white text-xs font-bold py-1.5 px-3 border border-blue-200 rounded-lg hover:bg-blue-50 transition-colors mt-2">
                          ✏️ Edit Profile &amp; Color
                        </button>
                      </div>
                    </div>
                    
                    <div className="bg-white border-2 border-slate-200 p-4 rounded-xl text-center shadow-xs min-w-[180px] w-full md:w-auto shrink-0 relative overflow-hidden">
                      {selectedCustomer.creditDue > 0 && (
                        <div className={`absolute top-0 left-0 w-full h-1.5 ${getCustomerStatus(selectedCustomer).bg.replace('50', '400')}`}></div>
                      )}
                      <p className="text-xs font-bold text-slate-500 uppercase tracking-widest mb-1 mt-1">Total Credit Due</p>
                      <p className={`text-2xl font-bold ${selectedCustomer.creditDue > 0 ? getCustomerStatus(selectedCustomer).text : 'text-emerald-500'}`}>
                        ₹{selectedCustomer.creditDue.toFixed(2)}
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          setCreditModalTab('all');
                          setShowCustomerCreditModal(true);
                        }}
                        className="mt-2.5 w-full bg-orange-50 hover:bg-orange-100 text-orange-700 border border-orange-200 text-xs font-bold py-1.5 px-3 rounded-lg transition-colors flex items-center justify-center gap-1.5 shadow-xs"
                      >
                        <span>📋 View All Credit</span>
                        {totalCustomerCreditEntries > 0 && (
                          <span className="bg-orange-600 text-white text-[10px] px-1.5 py-0.2 rounded-full">
                            {totalCustomerCreditEntries}
                          </span>
                        )}
                      </button>
                    </div>

                  </div>

                  {/* Action Bar: Settle Credit & Send WhatsApp */}
                  <div className="mt-6 p-4 bg-white border border-slate-200 rounded-xl flex flex-col lg:flex-row gap-4 justify-between items-center shadow-xs">
                    {selectedCustomer.creditDue > 0 && (
                      <form onSubmit={handleSettleCredit} className="flex flex-col sm:flex-row gap-2 w-full lg:w-auto items-center">
                        <input 
                          type="number" 
                          step="0.01" 
                          placeholder="Amount to pay..." 
                          value={paymentAmount}
                          onChange={(e) => setPaymentAmount(e.target.value)}
                          className="p-2.5 border border-slate-300 rounded-lg outline-none focus:ring-2 focus:ring-emerald-500 w-full sm:w-36 bg-slate-50 text-sm font-bold"
                        />
                        <input 
                          type="text" 
                          placeholder="Note (e.g. PhonePe / Cash)" 
                          value={paymentNote}
                          onChange={(e) => setPaymentNote(e.target.value)}
                          className="p-2.5 border border-slate-300 rounded-lg outline-none focus:ring-2 focus:ring-emerald-500 w-full sm:w-48 bg-slate-50 text-sm"
                        />
                        <button type="submit" className="w-full sm:w-auto bg-emerald-500 hover:bg-emerald-600 text-white font-bold px-4 py-2.5 rounded-lg transition-colors shadow-xs whitespace-nowrap shrink-0">
                          💵 Receive
                        </button>
                      </form>
                    )}
                    
                    <button
                      onClick={() => handleSendWhatsApp(selectedCustomer)}
                      disabled={sendingSingleId === selectedCustomer.id}
                      className="w-full lg:w-auto bg-[#25D366] hover:bg-[#1ebe5d] disabled:opacity-50 text-white font-bold px-4 py-2.5 rounded-lg flex items-center justify-center gap-2 transition-colors shadow-xs shrink-0"
                    >
                      <span>{sendingSingleId === selectedCustomer.id ? '⏳ Sending...' : '💬 Send Reminder'}</span>
                    </button>
                  </div>

                  {/* Manual Credit (Udhaar) Entry Section */}
                  <div className="mt-4 p-4 bg-orange-50 border border-orange-200 rounded-xl shadow-xs">
                    <h3 className="text-xs font-bold text-orange-800 uppercase tracking-wider mb-3">➕ Add Manual Credit (Udhaar Entry)</h3>
                    <form onSubmit={handleManualCreditSubmit} className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                      <div className="sm:col-span-3">
                        <input 
                          type="number" 
                          step="0.01" 
                          placeholder="Amount (₹) *" 
                          value={manualCreditAmount}
                          onChange={(e) => setManualCreditAmount(e.target.value)}
                          className="w-full p-2.5 border border-orange-300 rounded-lg outline-none focus:ring-2 focus:ring-orange-500 bg-white text-sm font-bold text-orange-900"
                          required
                        />
                      </div>
                      <div className="sm:col-span-3">
                        <input 
                          type="date" 
                          value={manualCreditDate}
                          onChange={(e) => setManualCreditDate(e.target.value)}
                          className="w-full p-2.5 border border-orange-300 rounded-lg outline-none focus:ring-2 focus:ring-orange-500 bg-white text-sm font-bold text-slate-700"
                          required
                        />
                      </div>
                      <div className="sm:col-span-4">
                        <input 
                          type="text" 
                          placeholder="Note (e.g. 2 Shirts, 1 Pant)" 
                          value={manualCreditNote}
                          onChange={(e) => setManualCreditNote(e.target.value)}
                          className="w-full p-2.5 border border-orange-300 rounded-lg outline-none focus:ring-2 focus:ring-orange-500 bg-white text-sm text-slate-700"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <button type="submit" className="w-full bg-orange-600 hover:bg-orange-700 text-white font-bold p-2.5 rounded-lg transition-colors shadow-xs text-sm whitespace-nowrap">
                          Add Credit
                        </button>
                      </div>
                    </form>
                  </div>

                </div>

                <div className="p-4 md:p-6 flex-1 overflow-y-auto space-y-8 min-h-[300px] custom-scrollbar">
                  
                  {/* Manual Credit History */}
                  {selectedCustomer.creditHistory && selectedCustomer.creditHistory.length > 0 && (
                    <div>
                      <h3 className="text-lg font-bold text-slate-800 mb-4 border-b border-slate-200 pb-2">Manual Credit Logs</h3>
                      <div className="space-y-3">
                        {selectedCustomer.creditHistory.map(credit => (
                          <div key={credit.id} className="bg-orange-50 border border-orange-200 p-4 rounded-xl flex flex-col sm:flex-row justify-between sm:items-center gap-2 hover:shadow-xs transition-shadow">
                            <div>
                              <div className="flex items-center gap-2">
                                <span className="font-bold text-orange-700">📦 Credit Added</span>
                                <span className="text-xs bg-white border border-orange-200 text-orange-800 px-2 py-0.5 rounded-md font-semibold">{credit.date}</span>
                              </div>
                              <p className="text-sm text-slate-700 mt-1"><strong>Note:</strong> {credit.note || 'No description provided'}</p>
                            </div>
                            <div className="flex items-center justify-between sm:justify-end gap-4 w-full sm:w-auto">
                              <span className="font-bold text-orange-700 text-lg">+ ₹{credit.amount.toFixed(2)}</span>
                              <button 
                                onClick={() => openEditCredit(credit)} 
                                className="bg-white border border-orange-200 text-orange-600 hover:bg-orange-600 hover:text-white p-2 rounded-lg transition-colors shadow-xs text-xs font-bold shrink-0"
                              >
                                ✏️ Edit
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Received Payments History */}
                  {selectedCustomer.paymentHistory && selectedCustomer.paymentHistory.length > 0 && (
                    <div>
                      <h3 className="text-lg font-bold text-slate-800 mb-4 border-b border-slate-200 pb-2">Received Payments</h3>
                      <div className="space-y-3">
                        {selectedCustomer.paymentHistory.map(payment => (
                          <div key={payment.id} className="bg-emerald-50 border border-emerald-200 p-4 rounded-xl flex flex-col sm:flex-row justify-between sm:items-center gap-2 hover:shadow-xs transition-shadow">
                            <div>
                              <div className="flex items-center gap-2">
                                <span className="font-bold text-emerald-700">💰 Payment Logged</span>
                                <span className="text-xs bg-white border border-emerald-200 text-emerald-800 px-2 py-0.5 rounded-md font-semibold">{payment.date}</span>
                              </div>
                              <p className="text-sm text-slate-700 mt-1"><strong>Note:</strong> {payment.note || 'Cash Payment'}</p>
                            </div>
                            <div className="flex items-center justify-between sm:justify-end gap-4 w-full sm:w-auto">
                              <span className="font-bold text-emerald-700 text-lg">+ ₹{payment.amount.toFixed(2)}</span>
                              <button 
                                onClick={() => openEditPayment(payment)} 
                                className="bg-white border border-emerald-200 text-emerald-600 hover:bg-emerald-600 hover:text-white p-2 rounded-lg transition-colors shadow-xs text-xs font-bold shrink-0"
                              >
                                ✏️ Edit
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Purchase History */}
                  <div>
                    <h3 className="text-lg font-bold text-slate-800 mb-4 border-b border-slate-200 pb-2">Recent Purchase History</h3>
                    {customerBills.length === 0 ? (
                      <p className="text-slate-400 text-sm">No recorded system purchases.</p>
                    ) : (
                      <div className="space-y-4">
                        {customerBills.map(bill => {
                          const multi = isMultiBill(bill);
                          const splitEntries = getMultiSplitEntries(bill);
                          const effectiveRefund = getTotalEffectiveRefund(bill);
                          const hasReturns = effectiveRefund > 0 || bill.items.some((i) => (i.returnedQty || 0) > 0);

                          return (
                            <div 
                              key={bill.id} 
                              onClick={() => setViewingBill(bill)}
                              className="bg-white border border-slate-200 p-4 rounded-xl hover:shadow-md hover:border-blue-400 cursor-pointer transition-all group"
                            >
                              <div className="flex justify-between items-start gap-2 mb-2">
                                <div>
                                  <span className="font-bold text-blue-600 mr-3 group-hover:underline">#{bill.id}</span>
                                  <span className="text-sm text-slate-500 block sm:inline">{bill.date}</span>
                                </div>
                                <div className="text-right shrink-0">
                                  <span className="font-bold text-slate-800 text-lg block">₹{bill.total.toFixed(2)}</span>
                                  {hasReturns && (
                                    <span className="inline-block text-[10px] font-bold text-red-600 bg-red-50 border border-red-200 px-2 py-0.5 rounded-full">
                                      ↩️ Returned: ₹{effectiveRefund.toFixed(2)}
                                    </span>
                                  )}
                                </div>
                              </div>
                              
                              <div className="flex flex-wrap justify-between items-center gap-2 mt-3 pt-3 border-t border-slate-100">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className={`text-xs font-bold px-2 py-1 rounded-md uppercase tracking-wide ${
                                    bill.paymentMethod === 'Cash' ? 'bg-emerald-100 text-emerald-700' :
                                    bill.paymentMethod === 'Credit' ? 'bg-orange-100 text-orange-700' :
                                    multi ? 'bg-indigo-100 text-indigo-700' :
                                    'bg-blue-100 text-blue-700'
                                  }`}>
                                    Paid via {multi ? 'Multi' : bill.paymentMethod}
                                  </span>
                                  {splitEntries.map((entry) => (
                                    <span
                                      key={entry.label}
                                      className={`text-[11px] font-bold px-2 py-0.5 rounded border ${entry.badgeClass}`}
                                    >
                                      {entry.label}: ₹{entry.amount}
                                    </span>
                                  ))}
                                </div>
                                <div className="flex items-center gap-2 ml-auto">
                                  <span className="text-xs text-slate-400 hidden sm:block">{bill.items.length} item(s) purchased</span>
                                  <span className="text-blue-500 font-bold opacity-100 lg:opacity-0 group-hover:opacity-100 transition-opacity text-xs">View Details ➔</span>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                </div>
              </div>
            )}
          </div>
        </>
      )}
      
      <style dangerouslySetInnerHTML={{__html: `
        .custom-scrollbar::-webkit-scrollbar { width: 6px; }
        .custom-scrollbar::-webkit-scrollbar-track { background: transparent; }
        .custom-scrollbar::-webkit-scrollbar-thumb { background: #cbd5e1; border-radius: 10px; }
        .custom-scrollbar::-webkit-scrollbar-thumb:hover { background: #94a3b8; }
      `}} />
    </div>
  );
}