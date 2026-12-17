import { useState, useEffect, useCallback, useMemo, useRef } from 'react';

// Llaves para localStorage
const KEYS = {
  PRODUCTS: 'kioscoprox_products',
  SALES: 'kioscoprox_sales',
  PURCHASES: 'kioscoprox_purchases',
  CLIENTS: 'kioscoprox_clients',
  CAJA: 'kioscoprox_caja',
  SHIFTS: 'kioscoprox_shifts',
  USERS: 'kioscoprox_users',
  CATEGORIES: 'kioscoprox_categories',
  SUPPLIERS: 'kioscoprox_suppliers',
  BUSINESS_CONFIG: 'kioscoprox_business_config',
  RESERVATIONS: 'kioscoprox_reservations'
};

import { NICHES } from '../utils/mockData';
import { generate5MonthsDemoData } from '../utils/demoDataGenerator';
import { getInstallationId, isValidProLicense, saveCommerceProfile, getCommerceProfile, getOfficialLocation, OFFICIAL_LOCATION_UPDATED_EVENT } from '../services/installationService';
import { sanitizeQuantityForUnit } from '../utils/unitFormat';
import {
  roundMoney,
  validateCashOutflow,
  validatePurchaseCashOperation
} from '../utils/cashBalanceValidator';

export { isValidProLicense };


export const useKiosco = () => {
  // Generación perezosa de datos demo: se invoca como máximo una vez por inicialización y solo si falta algún dataset
  const demoFallbackRef = useRef(null);
  const getDemoFallback = () => {
    if (!demoFallbackRef.current) {
      demoFallbackRef.current = generate5MonthsDemoData();
    }
    return demoFallbackRef.current;
  };

  // Inicialización de estados desde localStorage o defaults demo (5 meses)
  const [products, setProducts] = useState(() => {
    const saved = localStorage.getItem(KEYS.PRODUCTS);
    return saved ? JSON.parse(saved) : getDemoFallback().products;
  });

  const [sales, setSales] = useState(() => {
    const saved = localStorage.getItem(KEYS.SALES);
    return saved ? JSON.parse(saved) : getDemoFallback().sales;
  });

  const [purchases, setPurchases] = useState(() => {
    const saved = localStorage.getItem(KEYS.PURCHASES);
    return saved ? JSON.parse(saved) : getDemoFallback().purchases;
  });

  const [users, setUsers] = useState(() => {
    const saved = localStorage.getItem(KEYS.USERS);
    return saved ? JSON.parse(saved) : [
      { id: 1, name: "Administrador", email: "", role: "Admin", pin: "1234", isActive: true }
    ];
  });

  const [clients, setClients] = useState(() => {
    const saved = localStorage.getItem(KEYS.CLIENTS);
    return saved ? JSON.parse(saved) : getDemoFallback().clients;
  });

  const [caja, setCaja] = useState(() => {
    const saved = localStorage.getItem(KEYS.CAJA);
    return saved ? JSON.parse(saved) : { isOpen: false, efectivo: 0, openedAt: null };
  });

  // Referencias sincrónicas para evitar que confirmaciones consecutivas o dobles clics lean saldos obsoletos
  const cajaRef = useRef(caja);
  cajaRef.current = caja;
  const purchasesRef = useRef(purchases);
  purchasesRef.current = purchases;

  const [shifts, setShifts] = useState(() => {
    const saved = localStorage.getItem(KEYS.SHIFTS);
    return saved ? JSON.parse(saved) : getDemoFallback().shifts;
  });

  const [categoryTree, setCategoryTree] = useState(() => {
    const saved = localStorage.getItem(KEYS.CATEGORIES);
    if (saved) {
      const parsed = JSON.parse(saved);
      if (Object.keys(parsed).length > 0) return parsed;
    }
    return getDemoFallback().categoryTree;
  });

  const [suppliers, setSuppliers] = useState(() => {
    const saved = localStorage.getItem(KEYS.SUPPLIERS);
    if (saved) {
      const parsed = JSON.parse(saved);
      if (parsed.length > 0) return parsed;
    }
    return getDemoFallback().suppliers;
  });

  const [businessConfig, setBusinessConfig] = useState(() => {
    const defaults = {
      isActivated: false,
      isOnboarded: false,
      storeName: '',
      cuit: '',
      country: 'Argentina',
      businessType: 'kiosco',
      plan: 'Básico',
      expirationWarningDays: 15
    };
    const saved = localStorage.getItem(KEYS.BUSINESS_CONFIG);
    let config = saved ? { ...defaults, ...JSON.parse(saved) } : defaults;
    
    // Obtener y preservar de forma estricta el installationId y la última ubicación oficial conocida
    config.installationId = getInstallationId();
    const officialLoc = getOfficialLocation();
    if (officialLoc) {
      config.provinceCode = officialLoc.provinceCode;
      config.provinceName = officialLoc.provinceName;
      config.cityCode = officialLoc.cityCode;
      config.cityName = officialLoc.cityName;
    }
    localStorage.setItem(KEYS.BUSINESS_CONFIG, JSON.stringify(config));
    
    return config;
  });

  // Reflejar automáticamente actualizaciones administrativas de ubicación oficial sincronizadas desde Supabase
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleOfficialLocationUpdated = (evt) => {
      const loc = evt?.detail || getOfficialLocation();
      if (!loc || !loc.provinceCode) return;
      setBusinessConfig(prev => {
        if (
          prev.provinceCode === loc.provinceCode &&
          prev.provinceName === loc.provinceName &&
          prev.cityCode === loc.cityCode &&
          prev.cityName === loc.cityName
        ) {
          return prev;
        }
        return {
          ...prev,
          provinceCode: loc.provinceCode,
          provinceName: loc.provinceName,
          cityCode: loc.cityCode,
          cityName: loc.cityName
        };
      });
    };
    window.addEventListener(OFFICIAL_LOCATION_UPDATED_EVENT, handleOfficialLocationUpdated);
    return () => window.removeEventListener(OFFICIAL_LOCATION_UPDATED_EVENT, handleOfficialLocationUpdated);
  }, []);

  const [reservations, setReservations] = useState(() => {
    const saved = localStorage.getItem(KEYS.RESERVATIONS);
    return saved ? JSON.parse(saved) : [];
  });

  const [checkoutReservation, setCheckoutReservation] = useState(null);

  const completeOnboarding = useCallback((storeName, nicheId, locationData = {}) => {
    const nicheData = NICHES[nicheId] || NICHES['kiosco'];
    
    setBusinessConfig(prev => {
      const updated = {
        ...prev,
        isOnboarded: true,
        storeName,
        businessType: nicheId,
        provinceCode: locationData.provinceCode || prev.provinceCode || 'AR-D',
        provinceName: locationData.provinceName || prev.provinceName || 'San Luis',
        cityCode: locationData.cityCode || prev.cityCode || 'SL-CAPITAL',
        cityName: locationData.cityName || prev.cityName || 'San Luis Capital'
      };
      saveCommerceProfile({
        storeName,
        businessType: nicheId,
        ...locationData
      });
      return updated;
    });
    
    setCategoryTree(nicheData.categories);
    setProducts(nicheData.mockProducts);
    setSuppliers(nicheData.mockSuppliers || []);
    setClients(nicheData.mockClients || [{ id: 1, name: "Consumidor Final", cuit: "00-00000000-0", deuda: 0 }]);

    // Garantizar que toda instalación nueva comience con cero transacciones ficticias
    setSales([]);
    purchasesRef.current = [];
    setPurchases([]);
    setShifts([]);
    setReservations([]);
    const closedCaja = { isOpen: false, efectivo: 0, openedAt: null, movimientos: [] };
    cajaRef.current = closedCaja;
    setCaja(closedCaja);

    // Caja permanece cerrada por defecto al instalar
  }, []);

  // Verificación de integridad de licencia
  useEffect(() => {
    let isMounted = true;
    if (businessConfig.plan === 'Pro') {
      isValidProLicense(businessConfig.installationId, businessConfig.licenseKey).then(isValid => {
        if (!isValid && isMounted) {
          console.warn('Licencia inválida o faltante. Revirtiendo a Plan Básico.');
          setBusinessConfig(prev => ({ ...prev, plan: 'Básico' }));
        }
      }).catch(err => {
        console.error('Error al verificar integridad de licencia Pro:', err);
      });
    }
    return () => { isMounted = false; };
  }, []);

  // Persistencia automática
  useEffect(() => {
    localStorage.setItem(KEYS.PRODUCTS, JSON.stringify(products));
  }, [products]);

  useEffect(() => {
    localStorage.setItem(KEYS.SALES, JSON.stringify(sales));
  }, [sales]);

  useEffect(() => {
    localStorage.setItem(KEYS.PURCHASES, JSON.stringify(purchases));
  }, [purchases]);

  useEffect(() => {
    localStorage.setItem(KEYS.USERS, JSON.stringify(users));
  }, [users]);

  useEffect(() => {
    localStorage.setItem(KEYS.CLIENTS, JSON.stringify(clients));
  }, [clients]);

  useEffect(() => {
    localStorage.setItem(KEYS.CAJA, JSON.stringify(caja));
  }, [caja]);

  useEffect(() => {
    localStorage.setItem(KEYS.SHIFTS, JSON.stringify(shifts));
  }, [shifts]);

  useEffect(() => {
    localStorage.setItem(KEYS.CATEGORIES, JSON.stringify(categoryTree));
  }, [categoryTree]);

  useEffect(() => {
    localStorage.setItem(KEYS.SUPPLIERS, JSON.stringify(suppliers));
  }, [suppliers]);

  useEffect(() => {
    localStorage.setItem(KEYS.BUSINESS_CONFIG, JSON.stringify(businessConfig));
  }, [businessConfig]);

  useEffect(() => {
    localStorage.setItem(KEYS.RESERVATIONS, JSON.stringify(reservations));
  }, [reservations]);

  // Acciones
  const addProduct = useCallback((product) => {
    setProducts(prev => [...prev, { ...product, id: Date.now() }]);
  }, []);


  const updateProduct = useCallback((id, data) => {
    setProducts(prev => prev.map(p => p.id === id ? { ...p, ...data } : p));
  }, []);


  const deleteProduct = useCallback((id) => {
    setProducts(prev => prev.filter(p => p.id !== id));
  }, []);

  const deleteProducts = useCallback((ids) => {
    setProducts(prev => prev.filter(p => !ids.includes(p.id)));
  }, []);

  const deleteAllProducts = useCallback(() => {
    setProducts([]);
  }, []);

  const clearAllData = useCallback(() => {
    setProducts([]);
    setClients([]);
    setSuppliers([]);
    purchasesRef.current = [];
    setPurchases([]);
    setSales([]);
    setShifts([]);
    const resetCaja = { isOpen: false, efectivo: 0, initialAmount: 0, currentAmount: 0, startTime: null, openedAt: null, movimientos: [], movements: [] };
    cajaRef.current = resetCaja;
    setCaja(resetCaja);
  }, []);

  const loadDemoData = useCallback((demoData) => {
    if (demoData.categoryTree) setCategoryTree(demoData.categoryTree);
    if (demoData.suppliers) setSuppliers(demoData.suppliers);
    if (demoData.products) setProducts(demoData.products);
    if (demoData.clients) setClients(demoData.clients);
    if (demoData.purchases) setPurchases(demoData.purchases);
    if (demoData.sales) setSales(demoData.sales);
    if (demoData.shifts) setShifts(demoData.shifts);
  }, []);

  const updateGlobalMargin = useCallback((marginPercentage) => {
    setProducts(prev => prev.map(p => {
      if (p.cost > 0) {
        const newPrice = Math.round(p.cost * (1 + marginPercentage / 100) * 100) / 100;
        let newPriceNet = p.priceNet;
        if (p.iva && p.iva > 0) {
          newPriceNet = Math.round((newPrice / (1 + p.iva / 100)) * 100) / 100;
        }
        return {
          ...p,
          margin: marginPercentage,
          price: newPrice,
          priceNet: newPriceNet
        };
      }
      return { ...p, margin: marginPercentage };
    }));
  }, []);

  const batchImportProducts = useCallback((importedProducts) => {
    setProducts(prev => {
      let nextProducts = [...prev];
      let newCount = 0;
      let updateCount = 0;
      
      importedProducts.forEach(ip => {
        // Find match by sku or code
        const matchIndex = nextProducts.findIndex(p => 
          (p.code && p.code === ip.code) || 
          (p.sku && p.sku === ip.code) ||
          (p.code && p.code === ip.sku) ||
          (p.sku && p.sku === ip.sku)
        );

        if (matchIndex !== -1) {
          nextProducts[matchIndex] = { ...nextProducts[matchIndex], ...ip };
          updateCount++;
        } else {
          // It's a new product, assign unique id
          nextProducts.push({ ...ip, id: Date.now() + newCount });
          newCount++;
        }
      });
      return nextProducts;
    });
  }, []);


  const addSale = useCallback((saleData) => {
    const newSale = {
      ...saleData,
      id: Date.now(),
      date: new Date().toISOString()
    };
    setSales(prev => [...prev, newSale]);

    if (saleData.linkedReservationId) {
      setReservations(prev => prev.map(r => r.id === saleData.linkedReservationId ? { ...r, status: 'Completado' } : r));
    }
    
    // Actualizar stock de productos (incluyendo componentes de combos)
    setProducts(prev => {
      const deductions = {};
      
      saleData.items.forEach(saleItem => {
        if (!saleItem.isService) {
          deductions[saleItem.id] = (deductions[saleItem.id] || 0) + saleItem.qty;
        }
        
        // Si el producto vendido es un combo o servicio con insumos, también restamos de sus componentes del inventario real
        if ((saleItem.isCombo || saleItem.isService) && saleItem.components) {
          saleItem.components.forEach(comp => {
            deductions[comp.productId] = (deductions[comp.productId] || 0) + (comp.qty * saleItem.qty);
          });
        }
      });

      return prev.map(p => {
        if (deductions[p.id]) {
          const nextStock = Math.max(0, p.stock - deductions[p.id]);
          return { ...p, stock: sanitizeQuantityForUnit(nextStock, p.unitType) };
        }
        return p;
      });
    });

    // Actualizar efectivo en caja si es efectivo
    if (saleData.method === 'Efectivo') {
      const nextCash = roundMoney((Number(cajaRef.current?.efectivo) || 0) + (Number(saleData.total) || 0));
      cajaRef.current = { ...cajaRef.current, efectivo: nextCash };
      setCaja(prev => ({ ...prev, efectivo: roundMoney((Number(prev.efectivo) || 0) + (Number(saleData.total) || 0)) }));
    }

    // Actualizar deuda si el método es Fiado
    if (saleData.method === 'Fiado' && saleData.clientId) {
      setClients(prev => prev.map(c => 
        c.id === saleData.clientId 
          ? { ...c, deuda: (c.deuda || 0) + saleData.total } 
          : c
      ));
    }
  }, []);


  const addPurchase = useCallback((purchaseData) => {
    const currentCaja = cajaRef.current;
    const cashCheck = validatePurchaseCashOperation({
      caja: currentCaja,
      purchaseData
    });

    // Validación definitiva ANTES de modificar compras, stock, costos o caja
    if (!cashCheck.allowed) {
      console.warn(`Operación de compra bloqueada (${cashCheck.reason}):`, cashCheck.message);
      return {
        success: false,
        reason: cashCheck.reason,
        title: cashCheck.title,
        message: cashCheck.message,
        availableCash: cashCheck.availableCash,
        requiredCash: cashCheck.requiredCash,
        missingCash: cashCheck.missingCash
      };
    }

    const nowIso = new Date().toISOString();
    const newPurchase = {
      ...purchaseData,
      id: Date.now(),
      date: nowIso,
      createdAt: nowIso,
      creatorId: purchaseData.creatorId || null,
      creatorName: purchaseData.creatorName || null,
      remitoNumber: (purchaseData.remitoNumber || '').trim() || null,
      cajaOpenedTimestamp: (cashCheck.affectsCash && currentCaja?.isOpen)
        ? (currentCaja.openedTimestamp ?? null)
        : null,
      edits: []
    };
    purchasesRef.current = [...(purchasesRef.current || []), newPurchase];
    setPurchases(prev => [...prev, newPurchase]);

    // Actualizar stock, costo y precio final de productos (manteniendo el margen)
    setProducts(prev => {
      const addedQty = {};
      const newCosts = {};

      purchaseData.items.forEach(purchaseItem => {
        const itemQty = Number(purchaseItem.qty) || 0;
        addedQty[purchaseItem.id] = (addedQty[purchaseItem.id] || 0) + itemQty;
        const itemCost = purchaseItem.cost !== undefined ? purchaseItem.cost : purchaseItem.unitCost;
        if (itemCost !== undefined && itemCost !== null) {
          newCosts[purchaseItem.id] = Number(itemCost) || 0;
        }
      });

      return prev.map(p => {
        if (addedQty[p.id]) {
          const updatedCost = newCosts[p.id] !== undefined ? newCosts[p.id] : p.cost;
          
          // Buscar el item en la compra para ver si trae precio/margen explícito
          const pItem = purchaseData.items.find(i => i.id === p.id);
          
          let updatedPrice = p.price;
          let updatedMargin = p.margin;

          if (pItem && pItem.price !== undefined) {
             // Si Compras.jsx nos manda un precio explícito, lo usamos
             updatedPrice = pItem.price;
             updatedMargin = pItem.margin !== undefined ? pItem.margin : p.margin;
          } else {
             // Lógica legacy por si no viene de Compras
             if (updatedCost !== p.cost) {
               if (p.margin !== undefined && p.margin > 0) {
                 updatedPrice = Math.round(updatedCost * (1 + p.margin / 100) * 100) / 100;
               } else if (p.cost > 0 && p.price > 0) {
                 const marginRatio = p.price / p.cost;
                 updatedPrice = Math.round(updatedCost * marginRatio * 100) / 100;
               }
             }
          }

          // Mantener actualizado el precio neto si tiene IVA
          let updatedPriceNet = p.priceNet;
          if (p.iva && p.iva > 0) {
            updatedPriceNet = Math.round((updatedPrice / (1 + p.iva / 100)) * 100) / 100;
          }

          const currentStock = Number(p.stock) || 0;
          const qtyToAdd = Number(addedQty[p.id]) || 0;

          return { 
            ...p, 
            stock: sanitizeQuantityForUnit(currentStock + qtyToAdd, p.unitType), 
            cost: updatedCost,
            price: updatedPrice,
            margin: updatedMargin,
            priceNet: updatedPriceNet
          };
        }
        return p;
      });
    });

    // Restar efectivo de caja si corresponde (actualizando referencia sincrónica antes de futuros clics)
    if (cashCheck.affectsCash) {
      const nextCash = roundMoney((Number(cajaRef.current?.efectivo) || 0) + cashCheck.netCashDelta);
      cajaRef.current = { ...cajaRef.current, efectivo: nextCash };
      setCaja(prev => ({
        ...prev,
        efectivo: roundMoney((Number(prev.efectivo) || 0) + cashCheck.netCashDelta)
      }));
    }
    return { success: true, purchase: newPurchase };
  }, []);


  const updatePurchase = useCallback((id, newData, modifierInfo = 'Sistema') => {
    const oldPurchase = (purchasesRef.current || []).find(p => p.id === id);
    if (!oldPurchase) return { success: false, reason: 'NOT_FOUND', message: 'Compra no encontrada.' };

    const currentCaja = cajaRef.current;
    const cashCheck = validatePurchaseCashOperation({
      caja: currentCaja,
      purchaseData: newData,
      oldPurchase
    });

    // Validación definitiva ANTES de modificar compras, stock, costos o caja
    if (!cashCheck.allowed) {
      console.warn(`Edición de compra bloqueada (${cashCheck.reason}):`, cashCheck.message);
      return {
        success: false,
        reason: cashCheck.reason,
        title: cashCheck.title,
        message: cashCheck.message,
        availableCash: cashCheck.availableCash,
        requiredCash: cashCheck.requiredCash,
        missingCash: cashCheck.missingCash
      };
    }

    const modifierId = (typeof modifierInfo === 'object' && modifierInfo !== null) ? modifierInfo.id : null;
    const modifierName = (typeof modifierInfo === 'object' && modifierInfo !== null) ? (modifierInfo.name || 'Sistema') : (modifierInfo || 'Sistema');

    const oldQty = (oldPurchase.items || []).reduce((acc, it) => acc + (Number(it.qty) || 0), 0);
    const newQty = (newData.items || []).reduce((acc, it) => acc + (Number(it.qty) || 0), 0);
    
    const changeSummaries = [];
    const changeDetails = [];

    // 1. Número de Remito
    const oldRemito = (oldPurchase.remitoNumber || '').trim();
    const newRemito = (newData.remitoNumber || '').trim();
    if (oldRemito !== newRemito) {
      changeSummaries.push('N° de Remito');
      changeDetails.push({
        field: 'N° de Remito',
        changeType: 'remito',
        oldValue: oldRemito || '(sin remito)',
        newValue: newRemito || '(sin remito)'
      });
    }

    // 2. Proveedor
    const oldSupplier = (oldPurchase.supplierTerm || '').trim();
    const newSupplier = (newData.supplierTerm || '').trim();
    if (oldSupplier !== newSupplier) {
      changeSummaries.push('Proveedor');
      changeDetails.push({
        field: 'Proveedor',
        changeType: 'supplier',
        oldValue: oldSupplier || 'Varios/General',
        newValue: newSupplier || 'Varios/General'
      });
    }

    // 3. Método de Pago
    if (oldPurchase.method !== newData.method) {
      changeSummaries.push('Método de Pago');
      changeDetails.push({
        field: 'Método de Pago',
        changeType: 'payment_method',
        oldValue: oldPurchase.method || 'Efectivo',
        newValue: newData.method || 'Efectivo'
      });
    }

    // 4. Total de la compra
    if (oldPurchase.total !== newData.total) {
      changeSummaries.push('Valor Total');
      changeDetails.push({
        field: 'Total de Compra',
        changeType: 'total',
        oldValue: `$ ${Number(oldPurchase.total || 0).toLocaleString('es-AR')}`,
        newValue: `$ ${Number(newData.total || 0).toLocaleString('es-AR')}`
      });
    }

    const requiresCashMovement = cashCheck.affectsCash && cashCheck.netCashDelta !== 0;

    // 5. Comparación detallada de ítems / productos por ID estable
    const oldItemsMap = new Map();
    (oldPurchase.items || []).forEach(it => {
      const itCost = it.cost !== undefined ? it.cost : it.unitCost;
      oldItemsMap.set(it.id, { ...it, cost: Number(itCost) || 0, qty: Number(it.qty) || 0, price: Number(it.price) || 0 });
    });

    const newItemsMap = new Map();
    (newData.items || []).forEach(it => {
      const itCost = it.cost !== undefined ? it.cost : it.unitCost;
      newItemsMap.set(it.id, { ...it, cost: Number(itCost) || 0, qty: Number(it.qty) || 0, price: Number(it.price) || 0 });
    });

    // Productos retirados
    for (const [itId, oldIt] of oldItemsMap.entries()) {
      if (!newItemsMap.has(itId)) {
        changeDetails.push({
          field: `Producto: ${oldIt.name || 'ID ' + itId}`,
          changeType: 'item_removed',
          oldValue: `${oldIt.qty} u. (Costo: $${oldIt.cost})`,
          newValue: 'Eliminado de la compra'
        });
      }
    }

    // Productos agregados o modificados
    let qtyChanged = false;
    let costChanged = false;
    let priceChanged = false;

    for (const [itId, newIt] of newItemsMap.entries()) {
      if (!oldItemsMap.has(itId)) {
        changeDetails.push({
          field: `Producto: ${newIt.name || 'ID ' + itId}`,
          changeType: 'item_added',
          oldValue: 'No incluido',
          newValue: `${newIt.qty} u. (Costo: $${newIt.cost})`
        });
      } else {
        const oldIt = oldItemsMap.get(itId);
        const subChanges = [];
        if (oldIt.qty !== newIt.qty) {
          qtyChanged = true;
          subChanges.push(`Cantidad: ${oldIt.qty} → ${newIt.qty} u.`);
        }
        if (oldIt.cost !== newIt.cost) {
          costChanged = true;
          subChanges.push(`Costo unitario: $${oldIt.cost} → $${newIt.cost}`);
        }
        if (oldIt.price !== newIt.price && (oldIt.price > 0 || newIt.price > 0)) {
          priceChanged = true;
          subChanges.push(`Precio venta: $${oldIt.price} → $${newIt.price}`);
        }
        if (subChanges.length > 0) {
          changeDetails.push({
            field: `Producto: ${newIt.name || 'ID ' + itId}`,
            changeType: 'item_modified',
            oldValue: `${oldIt.qty} u. (Costo: $${oldIt.cost}${oldIt.price ? ', Venta: $' + oldIt.price : ''})`,
            newValue: `${newIt.qty} u. (Costo: $${newIt.cost}${newIt.price ? ', Venta: $' + newIt.price : ''})`,
            subChanges
          });
        }
      }
    }

    if (oldQty !== newQty || qtyChanged) changeSummaries.push('Cantidad');
    if (costChanged) changeSummaries.push('Costo');
    if (priceChanged) changeSummaries.push('Precio de Venta');

    if (changeSummaries.length === 0 && changeDetails.length === 0) {
      changeSummaries.push('Datos generales');
    }

    const editLog = {
      id: Date.now(),
      editDate: new Date().toISOString(),
      modifierId,
      modifierName,
      oldTotal: oldPurchase.total,
      newTotal: newData.total,
      oldItemsCount: oldQty,
      newItemsCount: newQty,
      changesSummary: changeSummaries.join(', ') || 'Modificación general',
      details: changeDetails
    };

    const nextCajaOpenedTs =
      oldPurchase.cajaOpenedTimestamp !== undefined && oldPurchase.cajaOpenedTimestamp !== null
        ? oldPurchase.cajaOpenedTimestamp
        : (requiresCashMovement && currentCaja?.isOpen ? (currentCaja.openedTimestamp ?? null) : null);

    const updatedPurchase = {
      ...newData,
      id: oldPurchase.id,
      date: oldPurchase.date,
      createdAt: oldPurchase.createdAt || oldPurchase.date,
      creatorId: oldPurchase.creatorId !== undefined ? oldPurchase.creatorId : null,
      creatorName: oldPurchase.creatorName !== undefined ? oldPurchase.creatorName : null,
      remitoNumber: (newData.remitoNumber || '').trim() || null,
      cajaOpenedTimestamp: nextCajaOpenedTs,
      isEdited: true,
      edits: [...(oldPurchase.edits || []), editLog]
    };

    purchasesRef.current = (purchasesRef.current || []).map(p => p.id === id ? updatedPurchase : p);
    setPurchases(prev => prev.map(p => p.id === id ? updatedPurchase : p));

    // Determinar si los ítems realmente cambiaron para no alterar stock ni costos innecesariamente
    const itemsChanged = (oldPurchase.items || []).length !== (newData.items || []).length ||
      qtyChanged || costChanged || priceChanged ||
      changeDetails.some(d => d.changeType === 'item_added' || d.changeType === 'item_removed');

    if (itemsChanged) {
      // Consolidar rollback y aplicar nuevos a Productos
      setProducts(prev => {
        const oldQtyMap = {};
        (oldPurchase.items || []).forEach(old => {
          const q = Number(old.qty) || 0;
          oldQtyMap[old.id] = (oldQtyMap[old.id] || 0) + q;
        });

        const newQtyMap = {};
        const newCosts = {};
        (updatedPurchase.items || []).forEach(newItem => {
          const q = Number(newItem.qty) || 0;
          newQtyMap[newItem.id] = (newQtyMap[newItem.id] || 0) + q;
          const itemCost = newItem.cost !== undefined ? newItem.cost : newItem.unitCost;
          if (itemCost !== undefined && itemCost !== null) {
            newCosts[newItem.id] = Number(itemCost) || 0;
          }
        });

        return prev.map(p => {
          if (oldQtyMap[p.id] || newQtyMap[p.id]) {
            let currentStock = Number(p.stock) || 0;
            // Revertir
            if (oldQtyMap[p.id]) currentStock = Math.max(0, currentStock - (Number(oldQtyMap[p.id]) || 0));
            // Aplicar nuevo
            if (newQtyMap[p.id]) currentStock += (Number(newQtyMap[p.id]) || 0);
            
            const updatedCost = newCosts[p.id] !== undefined ? newCosts[p.id] : p.cost;
            
            const pItem = updatedPurchase.items.find(i => i.id === p.id);
            let updatedPrice = p.price;
            let updatedMargin = p.margin;

            if (pItem && pItem.price !== undefined) {
               updatedPrice = pItem.price;
               updatedMargin = pItem.margin !== undefined ? pItem.margin : p.margin;
            } else {
               // Si el costo cambia, recalculamos precio en base al margen
               if (updatedCost !== p.cost) {
                 if (p.margin !== undefined && p.margin > 0) {
                   updatedPrice = Math.round(updatedCost * (1 + p.margin / 100) * 100) / 100;
                 } else if (p.cost > 0 && p.price > 0) {
                   const marginRatio = p.price / p.cost;
                   updatedPrice = Math.round(updatedCost * marginRatio * 100) / 100;
                 }
               }
            }

            let updatedPriceNet = p.priceNet;
            if (p.iva && p.iva > 0) {
              updatedPriceNet = Math.round((updatedPrice / (1 + p.iva / 100)) * 100) / 100;
            }

            return {
              ...p,
              stock: sanitizeQuantityForUnit(currentStock, p.unitType),
              cost: updatedCost,
              price: updatedPrice,
              margin: updatedMargin,
              priceNet: updatedPriceNet
            };
          }
          return p;
        });
      });
    }

    // Consolidar ajuste de caja SOLO si pertenece a un movimiento válido del turno actual
    if (requiresCashMovement) {
      const nextCash = roundMoney((Number(cajaRef.current?.efectivo) || 0) + cashCheck.netCashDelta);
      cajaRef.current = { ...cajaRef.current, efectivo: nextCash };
      setCaja(prev => ({
        ...prev,
        efectivo: roundMoney((Number(prev.efectivo) || 0) + cashCheck.netCashDelta)
      }));
    }

    return { success: true, purchase: updatedPurchase };
  }, []);

  const addClient = useCallback((client) => {
    const newClient = { ...client, id: Date.now(), deuda: 0, createdAt: new Date().toISOString() };
    setClients(prev => [...prev, newClient]);
    return newClient;
  }, []);

  const batchImportClients = useCallback((importedClients) => {
    let addedCount = 0;
    setClients(prev => {
      const existingNames = new Set(
        prev.map(c => (c.name || '').trim().toLowerCase()).filter(Boolean)
      );
      const existingCuits = new Set(
        prev
          .map(c => (c.cuit || '').trim().toLowerCase().replace(/[^a-z0-9]/g, ''))
          .filter(c => c && c !== 'consumidorfinal' && c !== '0')
      );

      const toAdd = [];
      const now = Date.now();

      importedClients.forEach((c) => {
        const cleanName = (c.name || '').trim();
        if (!cleanName) return;

        const normName = cleanName.toLowerCase();
        const rawCuit = (c.cuit || '').trim();
        const normCuit = rawCuit.toLowerCase().replace(/[^a-z0-9]/g, '');
        const isCuitValid = normCuit && normCuit !== 'consumidorfinal' && normCuit !== '0';

        const isDuplicate = existingNames.has(normName) || (isCuitValid && existingCuits.has(normCuit));

        if (!isDuplicate) {
          toAdd.push({
            id: now + addedCount,
            name: cleanName,
            cuit: rawCuit || 'Consumidor Final',
            phone: (c.phone || '').trim(),
            deuda: 0,
            createdAt: new Date().toISOString()
          });
          existingNames.add(normName);
          if (isCuitValid) existingCuits.add(normCuit);
          addedCount++;
        }
      });

      return [...prev, ...toAdd];
    });
    return addedCount;
  }, []);


  const updateClient = useCallback((id, data) => {
    setClients(prev => prev.map(c => c.id === id ? { ...c, ...data } : c));
  }, []);


  const deleteClient = useCallback((id) => {
    if (id === 1) {
      return { success: false, reason: 'SYSTEM_CLIENT', message: 'No se puede eliminar el cliente de sistema Consumidor Final.' };
    }

    const target = clients.find(c => c.id === id);
    if (!target) {
      return { success: false, reason: 'NOT_FOUND', message: 'Cliente no encontrado.' };
    }

    if ((target.deuda || 0) > 0) {
      return { 
        success: false, 
        reason: 'HAS_DEBT', 
        message: `No es posible eliminar a "${target.name}" porque tiene una deuda activa de $${(target.deuda || 0).toLocaleString('es-AR')}. Debe regularizar o saldar su cuenta corriente antes de poder eliminarlo.` 
      };
    }

    const hasSales = (sales || []).some(s => s.clientId === id || (s.client && target.name && s.client.trim().toLowerCase() === target.name.trim().toLowerCase()));
    if (hasSales) {
      return { 
        success: false, 
        reason: 'HAS_SALES', 
        message: `No es posible eliminar a "${target.name}" porque posee ventas históricas registradas. Para proteger la integridad de los comprobantes y estadísticas contables, este cliente no puede ser eliminado.` 
      };
    }

    setClients(prev => prev.filter(c => c.id !== id));
    return { success: true, message: `Cliente "${target.name}" eliminado correctamente.` };
  }, [clients, sales]);


  const payDebt = useCallback((clientId, amount, clientName = 'Desconocido', method = 'Efectivo', userName = 'Sistema') => {
    const parsedAmount = roundMoney(Number(amount) || 0);
    setClients(prev => prev.map(c => c.id === clientId ? { ...c, deuda: Math.max(0, roundMoney((Number(c.deuda) || 0) - parsedAmount)) } : c));

    const currentCaja = cajaRef.current;
    if (!currentCaja || !currentCaja.isOpen) return;

    const newMovement = {
      id: Date.now(),
      type: 'deposit',
      amount: parsedAmount,
      motivo: `Cobro de deuda - Cliente: ${clientName} (${method})`,
      user: userName,
      date: new Date().toISOString()
    };

    const nextEfectivo = method === 'Efectivo'
      ? roundMoney((Number(currentCaja.efectivo) || 0) + parsedAmount)
      : roundMoney(Number(currentCaja.efectivo) || 0);

    // Sincronizar cajaRef antes de setCaja (sin efectos secundarios dentro del updater funcional de React)
    cajaRef.current = {
      ...currentCaja,
      efectivo: nextEfectivo,
      movimientos: [...(currentCaja.movimientos || []), newMovement]
    };

    setCaja(prev => {
      if (!prev.isOpen) return prev;
      return {
        ...prev,
        efectivo: method === 'Efectivo'
          ? roundMoney((Number(prev.efectivo) || 0) + parsedAmount)
          : roundMoney(Number(prev.efectivo) || 0),
        movimientos: [...(prev.movimientos || []), newMovement]
      };
    });
  }, []);


  const addUser = useCallback((userData) => {
    const newUser = { ...userData, id: Date.now() };
    setUsers(prev => [...prev, newUser]);
  }, []);


  const updateUser = useCallback((id, data) => {
    setUsers(prev => prev.map(u => u.id === id ? { ...u, ...data } : u));
  }, []);


  const deleteUser = useCallback((id) => {
    setUsers(prev => prev.filter(u => u.id !== id));
  }, []);


  const updateCaja = useCallback((data) => {
    const nextCaja = { ...cajaRef.current, ...data };
    if (data && data.efectivo !== undefined) {
      nextCaja.efectivo = roundMoney(data.efectivo);
    }
    cajaRef.current = nextCaja;
    setCaja(prev => ({
      ...prev,
      ...data,
      ...(data && data.efectivo !== undefined ? { efectivo: roundMoney(data.efectivo) } : {})
    }));
  }, []);

  /**
   * Registra un ingreso o retiro manual de efectivo (gastos, pagos a proveedores, retiros)
   * validando estrictamente que los egresos no generen saldo negativo ni movimientos huérfanos.
   */
  const registerCashMovement = useCallback(({ type, amount, motivo = 'Sin motivo', user = 'Sistema' }) => {
    const parsedAmount = roundMoney(Number(amount));
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      return { success: false, reason: 'INVALID_AMOUNT', message: 'Ingresá un monto válido mayor a cero.' };
    }

    const currentCaja = cajaRef.current;
    if (!currentCaja || !currentCaja.isOpen) {
      return {
        success: false,
        reason: 'CAJA_CLOSED',
        title: 'Caja Cerrada',
        message: 'Para registrar movimientos de efectivo primero debés abrir la caja.'
      };
    }

    if (type === 'withdraw') {
      const cashCheck = validateCashOutflow({
        caja: currentCaja,
        requiredCash: parsedAmount,
        closedMessage: 'Para retirar efectivo primero debés abrir la caja.'
      });

      if (!cashCheck.allowed) {
        return {
          success: false,
          reason: cashCheck.reason,
          title: cashCheck.title,
          message: cashCheck.message,
          availableCash: cashCheck.availableCash,
          requiredCash: cashCheck.requiredCash,
          missingCash: cashCheck.missingCash
        };
      }

      const movement = {
        id: Date.now(),
        type: 'withdraw',
        amount: parsedAmount,
        motivo: (motivo || '').trim() || 'Sin motivo',
        date: new Date().toISOString(),
        user
      };

      const nextCaja = {
        ...currentCaja,
        efectivo: cashCheck.nextBalance,
        movimientos: [...(currentCaja.movimientos || []), movement]
      };
      cajaRef.current = nextCaja;
      setCaja(prev => ({
        ...prev,
        efectivo: roundMoney((Number(prev.efectivo) || 0) - parsedAmount),
        movimientos: [...(prev.movimientos || []), movement]
      }));

      return { success: true, movement, efectivo: cashCheck.nextBalance };
    }

    if (type === 'deposit') {
      const movement = {
        id: Date.now(),
        type: 'deposit',
        amount: parsedAmount,
        motivo: (motivo || '').trim() || 'Sin motivo',
        date: new Date().toISOString(),
        user
      };
      const nextCash = roundMoney((Number(currentCaja.efectivo) || 0) + parsedAmount);
      const nextCaja = {
        ...currentCaja,
        efectivo: nextCash,
        movimientos: [...(currentCaja.movimientos || []), movement]
      };
      cajaRef.current = nextCaja;
      setCaja(prev => ({
        ...prev,
        efectivo: roundMoney((Number(prev.efectivo) || 0) + parsedAmount),
        movimientos: [...(prev.movimientos || []), movement]
      }));

      return { success: true, movement, efectivo: nextCash };
    }

    return { success: false, reason: 'INVALID_TYPE', message: 'Tipo de movimiento de caja no reconocido.' };
  }, []);


  const closeCajaAndSaveShift = useCallback((shiftData) => {
    const newShift = {
      ...shiftData,
      id: Date.now(),
      closedAtDate: new Date().toISOString()
    };
    setShifts(prev => [newShift, ...prev]);
    const closedCaja = { 
      isOpen: false, 
      efectivo: 0, 
      openedAt: null, 
      openedDate: null, 
      openedTimestamp: null, 
      openedBy: null, 
      openedByName: null, 
      activeUserId: null, 
      activeUserName: null, 
      movimientos: [] 
    };
    cajaRef.current = closedCaja;
    setCaja(closedCaja);
  }, []);

  const addReservation = useCallback((reservation) => {
    const newReservation = { ...reservation, id: Date.now(), createdAt: new Date().toISOString() };
    setReservations(prev => [...prev, newReservation]);
    return newReservation;
  }, []);

  const updateReservation = useCallback((id, data) => {
    setReservations(prev => prev.map(r => r.id === id ? { ...r, ...data } : r));
  }, []);

  const deleteReservation = useCallback((id) => {
    setReservations(prev => prev.filter(r => r.id !== id));
  }, []);
  


  
  const contextValue = useMemo(() => ({
    products,
    sales,
    purchases,
    clients,
    caja,
    users,
    addProduct,
    updateProduct,
    deleteProduct, deleteProducts,
    deleteAllProducts,
    clearAllData,
    loadDemoData,
    updateGlobalMargin,
    batchImportProducts,
    addSale,
    addPurchase,
    updatePurchase,
    addClient,
    batchImportClients,
    updateClient,
    deleteClient,
    addUser,
    updateUser,
    deleteUser,
    updateCaja,
    registerCashMovement,
    payDebt,
    shifts,
    closeCajaAndSaveShift,
    categoryTree,
    updateCategoryTree: setCategoryTree,
    suppliers,
    setSuppliers,
    businessConfig,
    updateBusinessConfig: setBusinessConfig,
    completeOnboarding,
    reservations,
    addReservation,
    updateReservation,
    deleteReservation,
    checkoutReservation,
    setCheckoutReservation
  }), [
    products, sales, purchases, clients, caja, users, categoryTree, suppliers, businessConfig, shifts, reservations, checkoutReservation,
    addProduct, updateProduct, deleteProduct, deleteProducts, deleteAllProducts, clearAllData, loadDemoData, updateGlobalMargin, batchImportProducts, addSale, addPurchase, updatePurchase, addClient, batchImportClients, updateClient, deleteClient, addUser, updateUser, deleteUser, updateCaja, registerCashMovement, payDebt, closeCajaAndSaveShift, completeOnboarding, addReservation, updateReservation, deleteReservation
  ]);

  return contextValue;
};
