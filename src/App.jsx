import React, { useState, useEffect, useRef } from 'react';
import { doc, onSnapshot, setDoc, getDoc } from 'firebase/firestore';
import { db } from './firebase';
import { getDeviceId } from './utils/device';

import Login from './Login';
import Team from './Team';
import Staff from './Staff'; 
import Dashboard from './Dashboard';
import Inventory from './Inventory';
import History from './History';
import Settings from './Settings';
import Hardware from './Hardware';
import Reports from './Reports';
import Purchases from './Purchases';
import Customers from './Customers'; 

// Default Data 
const initialProducts = [{ id: 1, name: 'Sample Item', price: 100, stock: 50, barcode: '123456789' }];

const defaultUsers = [
  { id: '1', name: 'Master Admin', username: 'admin', password: 'password', role: 'admin', shopName: 'My First Store' },
  { id: 'legacy', name: 'Legacy Store', username: 'admin01', password: 'password', role: 'admin', shopName: 'Original Store', dbFolder: 'store_db' }
];

const defaultCarts = [{ id: Date.now(), title: 'Cart 1', invoice: [], customerName: '', customerPhone: '', discountPercent: '', gstPercent: '', paymentMethod: 'Cash' }];

function useCloudState(collectionName, docName, defaultValue) {
  const [state, setState] = useState(defaultValue);
  const [isLoaded, setIsLoaded] = useState(false);
  const stateRef = useRef(defaultValue);

  useEffect(() => {
    const unsub = onSnapshot(doc(db, collectionName, docName), (docSnap) => {
      if (docSnap.exists()) {
        const cloudData = docSnap.data().data;
        stateRef.current = cloudData;
        setState(cloudData);
      } else {
        setDoc(doc(db, collectionName, docName), { data: defaultValue })
          .catch(err => console.error(`❌ FIREBASE BLOCKED CREATING ${collectionName}:`, err));
        stateRef.current = defaultValue;
        setState(defaultValue);
      }
      setIsLoaded(true);
    }, (error) => console.error(`❌ FIREBASE READ ERROR:`, error));
    
    return () => unsub(); 
  }, [collectionName, docName]);

  const setCloudState = (newValue) => {
    const rawResolved = typeof newValue === 'function' ? newValue(stateRef.current) : newValue;
    const resolvedValue = JSON.parse(JSON.stringify(rawResolved));
    stateRef.current = resolvedValue;
    setState(resolvedValue); 
    setDoc(doc(db, collectionName, docName), { data: resolvedValue })
      .catch(err => console.error(`❌ FIREBASE BLOCKED SAVING TO ${collectionName}:`, err));
  };

  return [state, setCloudState, isLoaded];
}

function MainPOS({ currentUser, onPlatformLogout, globalUsers, setGlobalUsers }) {
  const dbFolder = currentUser.dbFolder || `shop_${currentUser.username}`;
  
  const [products, setProducts, productsLoaded] = useCloudState(dbFolder, "pos_products", initialProducts);
  const [billHistory, setBillHistory, billsLoaded] = useCloudState(dbFolder, "pos_bills", []);
  const [purchaseHistory, setPurchaseHistory, purchasesLoaded] = useCloudState(dbFolder, "pos_purchases", []);
  const [carts, setCarts, cartsLoaded] = useCloudState(dbFolder, "pos_carts", defaultCarts);
  const [localCustomers, setLocalCustomers, customersLoaded] = useCloudState(dbFolder, "pos_customers", []);
  const [localStaff, setLocalStaff, staffLoaded] = useCloudState(dbFolder, "pos_staff", []);
  
  const [localUsers, setLocalUsers, usersLoaded] = useCloudState(dbFolder, "pos_users", [
    { id: currentUser.id || Date.now().toString(), name: currentUser.name, username: currentUser.username, password: currentUser.password, role: 'admin' }
  ]);
  
  const [storeDetails, setStoreDetails, storeLoaded] = useCloudState(dbFolder, "pos_store", { 
    name: currentUser.shopName || 'My Store', 
    phone: currentUser.phone || '', 
    email: '', 
    address: '', 
    gstNo: '' 
  });

  const [receiptConfig, setReceiptConfig, receiptConfigLoaded] = useCloudState(dbFolder, "pos_receipt_config", {
    headerText: currentUser.shopName || 'STOREFRONT POS',
    printMethod: 'graphics',
    printerFont: 'A', 
    shopNo: '', showShopNo: false, 
    showEmail: true, showPhone: true, showGst: true,
    showCustomerDetails: true, showCustomerCredit: false, showMeasuringUnit: false,
    showMrp: true, showPaymentMode: true, showTotalItems: true, showTotalQty: true,
    showSaveAmount: true, customNote: false, deliveryAddress: false,
    footerText: "Thank You . Visit again!!"
  });
  
  const [activeCartId, setActiveCartId] = useState(null);
  const [activeTab, setActiveTab] = useState('POS');
  const [printerSize, setPrinterSize] = useState('80mm');
  const [sidebarState, setSidebarState] = useState('full'); 

  const [printCharacteristic, setPrintCharacteristic] = useState(null);
  const [bluetoothPrinterName, setBluetoothPrinterName] = useState('');

  // Sync updated storeDetails.name back to globalUsers and localStorage cache
  useEffect(() => {
    if (storeLoaded && storeDetails?.name) {
      localStorage.setItem('cached_shop_name', storeDetails.name);

      const needsGlobalSync = globalUsers.some(
        (u) =>
          (u.dbFolder === dbFolder || u.username === currentUser.username) &&
          u.shopName !== storeDetails.name
      );

      if (needsGlobalSync) {
        const updatedUsers = globalUsers.map((u) =>
          u.dbFolder === dbFolder || u.username === currentUser.username
            ? { ...u, shopName: storeDetails.name }
            : u
        );
        setGlobalUsers(updatedUsers);
      }
    }
  }, [storeLoaded, storeDetails?.name, dbFolder, currentUser.username, globalUsers, setGlobalUsers]);

  // Protect the session: Kick user out if someone else logs into their account
  useEffect(() => {
    if (globalUsers.length > 0) {
      const foundUser = globalUsers.find(u => u.username === currentUser.username);
      if (!foundUser || foundUser.activeDeviceId !== getDeviceId()) {
        onPlatformLogout(true);
      }
    }
  }, [globalUsers, currentUser.username, onPlatformLogout]);

  const handleSidebarDoubleClick = () => {
    setSidebarState(prev => prev === 'hidden' ? 'full' : 'hidden');
  };

  useEffect(() => {
    if (cartsLoaded && carts.length > 0 && !activeCartId) {
      setActiveCartId(carts[0].id);
    }
  }, [cartsLoaded, carts, activeCartId]);

  const isEverythingLoaded = productsLoaded && billsLoaded && purchasesLoaded && storeLoaded && cartsLoaded && usersLoaded && customersLoaded && staffLoaded && receiptConfigLoaded;
  
  if (!isEverythingLoaded) {
    const loadingShopName = localStorage.getItem('cached_shop_name') || currentUser.shopName;
    return (
      <div className="h-screen w-full flex flex-col items-center justify-center bg-slate-900 text-white font-sans">
        <div className="w-16 h-16 border-4 border-blue-500 border-t-transparent rounded-full animate-spin mb-4"></div>
        <h2 className="text-xl font-bold tracking-widest uppercase text-slate-300">Loading {loadingShopName}... ☁️</h2>
      </div>
    );
  }

  const handleTeamUpdate = (newTeamList) => {
    setLocalUsers(newTeamList);
    const otherShopsStaff = globalUsers.filter(u => u.dbFolder !== dbFolder);
    const thisShopsStaff = newTeamList.map(staff => ({
      ...staff,
      dbFolder: dbFolder,
      shopName: storeDetails.name
    }));
    setGlobalUsers([...otherShopsStaff, ...thisShopsStaff]);
  };

  const allNavItems = [
    { id: 'POS', label: 'Register', icon: '🏪', roles: ['admin', 'operator'] },
    { id: 'INVENTORY', label: 'Inventory', icon: '📦', roles: ['admin', 'operator'] },
    { id: 'CUSTOMERS', label: 'Customers', icon: '👤', roles: ['admin', 'operator'] },
    { id: 'HISTORY', label: 'Sales History', icon: '📜', roles: ['admin', 'operator'] },
    { id: 'PURCHASES', label: 'Purchases', icon: '📥', roles: ['admin'] },
    { id: 'REPORTS', label: 'Reports', icon: '📊', roles: ['admin'] },
    { id: 'TEAM', label: 'POS Access', icon: '🔐', roles: ['admin'] }, 
    { id: 'STAFF', label: 'HR & Staff', icon: '👔', roles: ['admin'] }, 
    { id: 'SETTINGS', label: 'Store Settings', icon: '⚙️', roles: ['admin'] },
    { id: 'HARDWARE', label: 'Hardware', icon: '🖨️', roles: ['admin', 'operator'] },
  ];

  const visibleNavItems = allNavItems.filter(item => item.roles.includes(currentUser.role));

  const handleLogout = () => {
    if(window.confirm("Are you sure you want to log out?")) {
      onPlatformLogout(false); 
    }
  };

  return (
    <div className="h-screen w-full flex bg-slate-50 font-sans relative overflow-hidden">
      
      <aside 
        onDoubleClick={handleSidebarDoubleClick}
        className={`bg-slate-900 text-white flex flex-col shadow-2xl z-20 transition-all duration-300 ease-in-out shrink-0 select-none sticky top-0 h-screen overflow-hidden ${
          sidebarState === 'full' ? 'w-64' : 
          sidebarState === 'mini' ? 'w-20' : 
          'w-0 opacity-0 border-none' 
        }`}
      >
        <div className="h-20 flex items-center px-4 border-b border-slate-800 shrink-0 overflow-hidden">
          <button 
            onClick={(e) => {
              e.stopPropagation(); 
              setSidebarState(prev => prev === 'full' ? 'mini' : 'full');
            }} 
            className="p-2 rounded-lg hover:bg-slate-800 text-slate-300 hover:text-white transition-colors shrink-0"
            title="Toggle Menu"
          >
            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M4 6h16M4 12h16M4 18h16" /></svg>
          </button>
          <div className={`flex items-center overflow-hidden transition-all duration-300 ${sidebarState === 'full' ? 'ml-3 opacity-100 w-48' : 'ml-0 opacity-0 w-0'}`}>
            <div className="w-8 h-8 bg-blue-500 rounded-lg flex items-center justify-center font-bold text-lg shadow-sm shrink-0">{storeDetails.name.charAt(0) || 'S'}</div>
            <h1 className="text-base font-bold tracking-wide ml-3 truncate">{storeDetails.name}</h1>
          </div>
        </div>
        
        <nav className="flex-1 py-6 px-3 space-y-2 overflow-y-auto overflow-x-hidden">
          {visibleNavItems.map((item) => (
            <button 
              key={item.id} 
              onClick={(e) => { 
                e.stopPropagation();
                setActiveTab(item.id); 
                if(window.innerWidth < 768) setSidebarState('hidden'); 
              }} 
              className={`w-full flex items-center px-3 py-3.5 rounded-xl font-bold transition-all duration-200 outline-none ${activeTab === item.id ? 'bg-blue-600 text-white shadow-lg shadow-blue-900/50' : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'} ${sidebarState === 'full' ? 'justify-start' : 'justify-center'}`}
            >
              <span className={`text-2xl shrink-0 ${sidebarState === 'full' ? 'mr-3' : ''}`}>{item.icon}</span>
              {sidebarState === 'full' && <span className="whitespace-nowrap">{item.label}</span>}
            </button>
          ))}
        </nav>
        
        <div className="p-4 border-t border-slate-800 shrink-0 overflow-hidden bg-slate-950">
          <div className={`flex items-center justify-between transition-opacity duration-200 ${sidebarState === 'full' ? 'opacity-100' : 'opacity-0 hidden'}`}>
            <div className="flex flex-col">
              <span className="text-sm font-bold text-white truncate">{currentUser.name}</span>
              <span className="text-xs text-slate-400 uppercase tracking-wide">{currentUser.role}</span>
            </div>
            <button onClick={(e) => { e.stopPropagation(); handleLogout(); }} className="text-red-400 hover:text-red-500 font-bold text-sm">Log Out</button>
          </div>
          {sidebarState === 'mini' && <button onClick={(e) => { e.stopPropagation(); handleLogout(); }} className="w-full flex justify-center text-red-400">🚪</button>}
        </div>
      </aside>

      <main className="flex-1 w-full min-h-screen flex flex-col relative">
        {activeTab === 'POS' && activeCartId && <Dashboard receiptConfig={receiptConfig} printCharacteristic={printCharacteristic} isSidebarHidden={sidebarState === 'hidden'} showSidebar={() => setSidebarState('full')} currentUser={currentUser} products={products} setProducts={setProducts} billHistory={billHistory} setBillHistory={setBillHistory} storeDetails={storeDetails} printerSize={printerSize} carts={carts} setCarts={setCarts} activeCartId={activeCartId} setActiveCartId={setActiveCartId} customers={localCustomers} setCustomers={setLocalCustomers} />}
        {activeTab === 'INVENTORY' && <Inventory isSidebarHidden={sidebarState === 'hidden'} showSidebar={() => setSidebarState('full')} products={products} setProducts={setProducts} storeDetails={storeDetails} />}
        {activeTab === 'PURCHASES' && <Purchases isSidebarHidden={sidebarState === 'hidden'} showSidebar={() => setSidebarState('full')} products={products} setProducts={setProducts} purchaseHistory={purchaseHistory} setPurchaseHistory={setPurchaseHistory} />}
        {activeTab === 'HISTORY' && <History printCharacteristic={printCharacteristic} printerSize={printerSize} receiptConfig={receiptConfig} storeDetails={storeDetails} isSidebarHidden={sidebarState === 'hidden'} showSidebar={() => setSidebarState('full')} currentUser={currentUser} billHistory={billHistory} setBillHistory={setBillHistory} products={products} setProducts={setProducts} setActiveTab={setActiveTab} carts={carts} setCarts={setCarts} setActiveCartId={setActiveCartId} />}
        {activeTab === 'CUSTOMERS' && <Customers isSidebarHidden={sidebarState === 'hidden'} showSidebar={() => setSidebarState('full')} currentUser={currentUser} customers={localCustomers} setCustomers={setLocalCustomers} billHistory={billHistory} storeDetails={storeDetails} />}
        {activeTab === 'REPORTS' && <Reports isSidebarHidden={sidebarState === 'hidden'} showSidebar={() => setSidebarState('full')} billHistory={billHistory} />}
        {activeTab === 'TEAM' && <Team isSidebarHidden={sidebarState === 'hidden'} showSidebar={() => setSidebarState('full')} users={localUsers} setUsers={handleTeamUpdate} globalUsers={globalUsers} />}
        {activeTab === 'STAFF' && <Staff isSidebarHidden={sidebarState === 'hidden'} showSidebar={() => setSidebarState('full')} staffList={localStaff} setStaffList={setLocalStaff} />}
        {activeTab === 'SETTINGS' && <Settings isSidebarHidden={sidebarState === 'hidden'} showSidebar={() => setSidebarState('full')} storeDetails={storeDetails} setStoreDetails={setStoreDetails} receiptConfig={receiptConfig} setReceiptConfig={setReceiptConfig} currentUser={currentUser} globalUsers={globalUsers} setGlobalUsers={setGlobalUsers} onPlatformLogout={onPlatformLogout} />}
        {activeTab === 'HARDWARE' && <Hardware receiptConfig={receiptConfig} setReceiptConfig={setReceiptConfig} printCharacteristic={printCharacteristic} setPrintCharacteristic={setPrintCharacteristic} bluetoothPrinterName={bluetoothPrinterName} setBluetoothPrinterName={setBluetoothPrinterName} isSidebarHidden={sidebarState === 'hidden'} showSidebar={() => setSidebarState('full')} storeDetails={storeDetails} printerSize={printerSize} setPrinterSize={setPrinterSize} />}
      </main>
    </div>
  );
}

export default function App() {
  const [currentUser, setCurrentUser] = useState(null);
  const [globalUsers, setGlobalUsers, usersLoaded] = useCloudState("platform_db", "all_users", defaultUsers);
  const [isCheckingAuth, setIsCheckingAuth] = useState(true);

  // Auto-login logic on refresh
  useEffect(() => {
    if (usersLoaded && isCheckingAuth) {
      const savedUid = localStorage.getItem('auto_login_uid');
      const deviceId = getDeviceId();
      if (savedUid) {
        const foundUser = globalUsers.find(u => u.id === savedUid);
        if (foundUser && foundUser.activeDeviceId === deviceId) {
          setCurrentUser(foundUser);
        } else {
          localStorage.removeItem('auto_login_uid');
        }
      }
      setIsCheckingAuth(false);
    }
  }, [usersLoaded, isCheckingAuth, globalUsers]);

  // Keep currentUser.shopName updated in memory when globalUsers changes
  useEffect(() => {
    if (currentUser && usersLoaded) {
      const latestUser = globalUsers.find(u => u.id === currentUser.id);
      if (latestUser && latestUser.shopName !== currentUser.shopName) {
        setCurrentUser(prev => ({ ...prev, shopName: latestUser.shopName }));
      }
    }
  }, [globalUsers, usersLoaded, currentUser]);

  if (!usersLoaded || isCheckingAuth) {
    return (
      <div className="h-screen w-full flex items-center justify-center bg-slate-900 text-white font-sans">
        <h2 className="text-xl font-bold tracking-widest uppercase text-slate-300">Connecting... ☁️</h2>
      </div>
    );
  }

  if (!currentUser) {
    return (
      <Login 
        users={globalUsers} 
        deviceId={getDeviceId()}
        onForceLogoutAll={(user) => {
          const updatedUsers = globalUsers.map(u => 
            u.id === user.id ? { ...u, activeDeviceId: null } : u
          );
          setGlobalUsers(updatedUsers);
        }}
        onLogin={(user) => {
          const deviceId = getDeviceId();
          localStorage.setItem('auto_login_uid', user.id);
          if (user.shopName) {
            localStorage.setItem('cached_shop_name', user.shopName);
          }
          
          const userExists = globalUsers.some(u => u.id === user.id);
          const targetUser = userExists ? user : { ...user, dbFolder: `shop_${user.username}` };
          
          const updatedUsers = userExists 
            ? globalUsers.map(u => u.id === user.id ? { ...u, activeDeviceId: deviceId } : u)
            : [...globalUsers, { ...targetUser, activeDeviceId: deviceId }];
            
          setGlobalUsers(updatedUsers);
          setCurrentUser({ ...targetUser, activeDeviceId: deviceId });
        }} 
        onRegister={async (newUser) => {
          const deviceId = getDeviceId();
          const userWithDB = { 
            ...newUser, 
            dbFolder: `shop_${newUser.username}`, 
            activeDeviceId: deviceId 
          };
          
          try {
            const docRef = doc(db, "platform_db", "all_users");
            const docSnap = await getDoc(docRef);
            let currentList = globalUsers.length > 0 ? globalUsers : defaultUsers;
            
            if (docSnap.exists() && Array.isArray(docSnap.data().data)) {
              currentList = docSnap.data().data;
            }

            const existingIndex = currentList.findIndex(u => u.id === userWithDB.id || u.username.toLowerCase() === userWithDB.username.toLowerCase());
            let updatedUsers;
            if (existingIndex >= 0) {
              updatedUsers = [...currentList];
              updatedUsers[existingIndex] = userWithDB;
            } else {
              updatedUsers = [...currentList, userWithDB];
            }

            await setDoc(docRef, { data: updatedUsers });

            setGlobalUsers(updatedUsers); 
            localStorage.setItem('auto_login_uid', userWithDB.id);
            localStorage.setItem('cached_shop_name', userWithDB.shopName);
            setCurrentUser(userWithDB);
          } catch (error) {
            console.error("❌ Cloud registration error:", error);
            alert("Failed to save new shop to cloud database. Check your internet or Firebase permissions.");
          }
        }}
      />
    );
  }

  return (
    <MainPOS 
      currentUser={currentUser} 
      onPlatformLogout={(force = false) => {
        localStorage.removeItem('auto_login_uid');
        localStorage.removeItem('cached_shop_name');
        if (!force) {
          const updatedUsers = globalUsers.map(u => 
            u.id === currentUser.id ? { ...u, activeDeviceId: null } : u
          );
          setGlobalUsers(updatedUsers);
        }
        setCurrentUser(null);
      }} 
      globalUsers={globalUsers}
      setGlobalUsers={setGlobalUsers}
    />
  );
}