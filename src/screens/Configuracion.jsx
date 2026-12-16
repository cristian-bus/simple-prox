import React, { useState, useEffect } from 'react';
import { Crown, Copy, Percent, Save, Check, Calendar, Send, Bell, RefreshCw, Key, DownloadCloud, UploadCloud, Wifi, WifiOff, HardDrive, AlertTriangle, ShieldCheck } from 'lucide-react';
import { isValidProLicense } from '../hooks/useKiosco';
import { generate5MonthsDemoData } from '../utils/demoDataGenerator';
import { registerMerchantRemotely } from '../services/adSyncEngine';
import { ARGENTINA_PROVINCES, getCitiesForProvince } from '../utils/argentinaGeo';
import { getCommerceProfile, saveCommerceProfile, getOfficialLocation, OFFICIAL_LOCATION_UPDATED_EVENT } from '../services/installationService';
import { subscribeUpdate, checkForUpdatesManual, applyUpdateSafe, UPDATE_STATUS } from '../services/updateService';
import { subscribeConnectivity, CONNECTIVITY_STATUS } from '../services/connectivityService';
import { exportBackupToFile, verifyBackupIntegrity, restoreCommercialBackup } from '../services/backupService.js';
import { APP_VERSION } from '../constants/version';
import { normalizeBusinessType, getBusinessTypeLabel, getRemoteBusinessType } from '../utils/businessTypes';
import { getProductLimitForPlan } from '../utils/planLimits';

const Configuracion = ({ kiosco }) => {
  const profile = getCommerceProfile();
  const initialOfficialLoc = getOfficialLocation();

  const [connStatus, setConnStatus] = useState(CONNECTIVITY_STATUS.CHECKING);
  const [updateState, setUpdateState] = useState({ status: UPDATE_STATUS.IDLE });

  useEffect(() => {
    const unsubConn = subscribeConnectivity(setConnStatus);
    const unsubUpd = subscribeUpdate(setUpdateState);
    return () => {
      unsubConn();
      unsubUpd();
    };
  }, []);

  const [businessData, setBusinessData] = useState({
    storeName: kiosco.businessConfig?.storeName || kiosco.businessConfig?.name || profile.storeName || '',
    address: kiosco.businessConfig?.address || kiosco.businessConfig?.activationData?.direccion || profile.address || '',
    phone: kiosco.businessConfig?.phone || kiosco.businessConfig?.activationData?.telefono || profile.phone || '',
    cuit: kiosco.businessConfig?.cuit || '',
    country: kiosco.businessConfig?.country || 'Argentina',
    businessType: normalizeBusinessType(kiosco.businessConfig?.businessType || profile.businessType, 'kiosco'),
    provinceCode: initialOfficialLoc?.provinceCode || kiosco.businessConfig?.provinceCode || profile.provinceCode || 'AR-D',
    provinceName: initialOfficialLoc?.provinceName || kiosco.businessConfig?.provinceName || profile.provinceName || 'San Luis',
    cityCode: initialOfficialLoc?.cityCode || kiosco.businessConfig?.cityCode || profile.cityCode || 'SL-CAPITAL',
    cityName: initialOfficialLoc?.cityName || kiosco.businessConfig?.cityName || profile.cityName || 'San Luis Capital',
    expirationWarningDays: kiosco.businessConfig?.expirationWarningDays || 15
  });

  // Mantener la vista de ubicación siempre sincronizada con la ubicación oficial del servidor
  useEffect(() => {
    const syncOfficialLocToForm = (loc) => {
      if (!loc || !loc.provinceCode) return;
      setBusinessData(prev => {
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

    const handleOfficialUpdate = (evt) => {
      syncOfficialLocToForm(evt?.detail || getOfficialLocation());
    };

    if (typeof window !== 'undefined') {
      window.addEventListener(OFFICIAL_LOCATION_UPDATED_EVENT, handleOfficialUpdate);
      return () => window.removeEventListener(OFFICIAL_LOCATION_UPDATED_EVENT, handleOfficialUpdate);
    }
  }, []);
  const [showBusinessSuccess, setShowBusinessSuccess] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  
  const [licenseKeyInput, setLicenseKeyInput] = useState('');
  const [licenseError, setLicenseError] = useState('');
  const [isValidatingLicense, setIsValidatingLicense] = useState(false);
  const [isBackingUp, setIsBackingUp] = useState(false);
  const [isRestoring, setIsRestoring] = useState(false);
  const [showRestoreModal, setShowRestoreModal] = useState(false);
  const [restorePreview, setRestorePreview] = useState(null);
  const [freshInstallAdminPin, setFreshInstallAdminPin] = useState('');

  const [globalMargin, setGlobalMargin] = useState('');
  
  const [modalConfig, setModalConfig] = useState({
    isOpen: false,
    title: '',
    message: '',
    type: 'alert',
    onConfirm: null
  });

  const showAlertModal = (title, message) => {
    setModalConfig({
      isOpen: true,
      title,
      message,
      type: 'alert',
      onConfirm: null
    });
  };

  const showConfirmModal = (title, message, onConfirm) => {
    setModalConfig({
      isOpen: true,
      title,
      message,
      type: 'confirm',
      onConfirm
    });
  };
  
  const handleApplyGlobalMargin = () => {
    const marginNum = parseFloat(globalMargin);
    if (isNaN(marginNum) || marginNum < 0) {
      showAlertModal('Atención', 'Por favor, ingresa un margen válido.');
      return;
    }
    showConfirmModal(
      'Confirmar Margen Global',
      `¿Estás seguro de aplicar un margen del ${marginNum}% a todos los productos? Esto sobrescribirá sus precios actuales.`,
      () => {
        kiosco.updateGlobalMargin(marginNum);
        showAlertModal('Éxito', 'Margen aplicado a todos los productos exitosamente.');
        setGlobalMargin('');
      }
    );
  };

  const handleActivateLicense = async () => {
    const rawId = kiosco.businessConfig?.installationId;
    const inputToken = licenseKeyInput.trim();

    if (!inputToken) {
      setLicenseError('Por favor ingresá el certificado digital Pro.');
      return;
    }

    setIsValidatingLicense(true);
    setLicenseError('');

    try {
      const isValid = await isValidProLicense(rawId, inputToken);

      if (isValid) {
        kiosco.updateBusinessConfig({
          ...kiosco.businessConfig,
          plan: 'Pro',
          licenseKey: inputToken
        });

        // Sincronizar inmediatamente a Supabase para reflejar Plan Pro en el panel admin (no bloqueante)
        registerMerchantRemotely({
          installationId: kiosco.businessConfig?.installationId,
          storeName: kiosco.businessConfig?.storeName || kiosco.businessConfig?.name,
          businessType: getRemoteBusinessType(kiosco.businessConfig?.businessType || profile.businessType),
          plan: 'Pro',
          address: kiosco.businessConfig?.address || kiosco.businessConfig?.activationData?.direccion || '',
          phone: kiosco.businessConfig?.phone || kiosco.businessConfig?.activationData?.telefono || '',
          installer: kiosco.businessConfig?.activationData?.instalador || '',
          appVersion: APP_VERSION
        }).catch(err => console.warn('Error actualizando plan Pro en Supabase:', err));

        setLicenseKeyInput('');
        setLicenseError('');
        showAlertModal('Licencia Activada', '¡Licencia Pro permanente activada exitosamente!');
      } else {
        setLicenseError('El certificado ingresado no es válido para este equipo.');
      }
    } catch (err) {
      console.error('Error al activar licencia Pro:', err);
      setLicenseError('Ocurrió un error al verificar el certificado.');
    } finally {
      setIsValidatingLicense(false);
    }
  };

  const handleCopyInstallationId = () => {
    const id = kiosco.businessConfig?.installationId;
    if (id) {
      navigator.clipboard.writeText(id).then(() => {
        setCopiedId(true);
        setTimeout(() => setCopiedId(false), 2000);
      });
    }
  };

  const handleCreateBackup = async () => {
    setIsBackingUp(true);
    try {
      const res = await exportBackupToFile(kiosco);
      if (res.canceled) {
        return; // Operación cancelada por el usuario en el diálogo nativo
      }
      if (res.success) {
        const counts = res.summary || {};
        const detailMsg = `Copia de seguridad generada con éxito.\n\n` +
          `• Productos: ${counts.productsCount || 0}\n` +
          `• Ventas: ${counts.salesCount || 0}\n` +
          `• Clientes: ${counts.clientsCount || 0}\n` +
          `• Compras: ${counts.purchasesCount || 0}\n` +
          `• Turnos de caja: ${counts.shiftsCount || 0}\n\n` +
          (res.filePath ? `Archivo: ${res.filePath}` : '');
        showAlertModal('Copia de Seguridad Completada', detailMsg);
      } else {
        showAlertModal('Error al Guardar', res.error || 'No se pudo generar el archivo de respaldo.');
      }
    } catch (err) {
      console.error('[Configuracion] Error al crear respaldo:', err);
      showAlertModal('Error Inesperado', 'Ocurrió un error al procesar la copia de seguridad.');
    } finally {
      setIsBackingUp(false);
    }
  };

  const handleSelectRestoreFile = async () => {
    setIsRestoring(true);
    try {
      // 1. Entorno Electron: Abrir diálogo nativo
      if (typeof window !== 'undefined' && window.api && typeof window.api.readBackupFile === 'function') {
        const res = await window.api.readBackupFile();
        if (res.canceled) {
          setIsRestoring(false);
          return;
        }
        if (!res.success || !res.fileContent) {
          showAlertModal('Error al Abrir', res.error || 'No se pudo leer el archivo seleccionado.');
          setIsRestoring(false);
          return;
        }
        await processRestoreContent(res.fileContent, res.filePath);
        return;
      }

      // 2. Fallback de navegador / desarrollo
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.spx,.json';
      input.onchange = async (e) => {
        const file = e.target.files?.[0];
        if (!file) {
          setIsRestoring(false);
          return;
        }
        const reader = new FileReader();
        reader.onload = async (evt) => {
          await processRestoreContent(evt.target.result, file.name);
        };
        reader.onerror = () => {
          showAlertModal('Error al Leer', 'No se pudo leer el archivo seleccionado.');
          setIsRestoring(false);
        };
        reader.readAsText(file);
      };
      input.click();
    } catch (err) {
      console.error('[Configuracion] Error al seleccionar archivo de restauración:', err);
      showAlertModal('Error Inesperado', 'Ocurrió un error al procesar el archivo.');
      setIsRestoring(false);
    }
  };

  const processRestoreContent = async (contentStr, filePath) => {
    try {
      const integrity = await verifyBackupIntegrity(contentStr);
      if (!integrity.valid) {
        showAlertModal('Archivo Inválido o Dañado', integrity.error || 'La comprobación de integridad SHA-256 falló.');
        setIsRestoring(false);
        return;
      }

      const payload = typeof contentStr === 'string' ? JSON.parse(contentStr) : contentStr;
      setRestorePreview({
        filePath,
        storeName: payload.storeName || 'Comercio',
        createdAt: payload.createdAt,
        summary: payload.summary || {},
        payload
      });
      setShowRestoreModal(true);
    } catch (err) {
      showAlertModal('Archivo Corrupto', 'El archivo no tiene un formato JSON válido.');
    } finally {
      setIsRestoring(false);
    }
  };

  const handleConfirmRestore = async () => {
    if (!restorePreview || !restorePreview.payload) return;

    const currentUsers = Array.isArray(kiosco.users) ? kiosco.users : [];
    const hasAdmin = currentUsers.some(u => u.role === 'Admin' && u.pin);
    if (!hasAdmin && (!freshInstallAdminPin || freshInstallAdminPin.length < 4)) {
      showAlertModal('PIN Requerido', 'Para una instalación nueva, debes ingresar un PIN de 4 dígitos para el Administrador.');
      return;
    }

    setIsRestoring(true);
    setShowRestoreModal(false);

    try {
      const res = await restoreCommercialBackup({
        backup: restorePreview.payload,
        adminPinFallback: freshInstallAdminPin
      });

      if (res.success) {
        showAlertModal(
          '¡Restauración Exitosa!',
          'Se han restaurado correctamente los datos comerciales y se verificó la integridad del sistema.\n\nLa aplicación se reiniciará para cargar los nuevos datos.'
        );
        setTimeout(() => {
          if (typeof window !== 'undefined' && window.location) {
            window.location.reload();
          }
        }, 2200);
      } else {
        showAlertModal('Fallo en la Restauración', res.error || 'Ocurrió un error al aplicar los datos.');
        setIsRestoring(false);
      }
    } catch (err) {
      console.error('[Configuracion] Error al ejecutar restauración:', err);
      showAlertModal('Error Crítico', 'Ocurrió un error al restaurar los datos.');
      setIsRestoring(false);
    }
  };

  const handleSaveBusinessInfo = () => {
    const persistedBusinessType = normalizeBusinessType(
      kiosco.businessConfig?.businessType || profile.businessType,
      'kiosco'
    );
    const latestOfficialLoc = getOfficialLocation();
    const persistedLocation = {
      provinceCode: latestOfficialLoc?.provinceCode || kiosco.businessConfig?.provinceCode || profile.provinceCode || 'AR-D',
      provinceName: latestOfficialLoc?.provinceName || kiosco.businessConfig?.provinceName || profile.provinceName || 'San Luis',
      cityCode: latestOfficialLoc?.cityCode || kiosco.businessConfig?.cityCode || profile.cityCode || 'SL-CAPITAL',
      cityName: latestOfficialLoc?.cityName || kiosco.businessConfig?.cityName || profile.cityName || 'San Luis Capital'
    };

    const updated = { 
      ...kiosco.businessConfig, 
      ...businessData,
      ...persistedLocation,
      businessType: persistedBusinessType,
      storeName: (businessData.storeName || '').trim(),
      name: (businessData.storeName || '').trim(),
      address: (businessData.address || '').trim(),
      phone: (businessData.phone || '').trim()
    };
    kiosco.updateBusinessConfig(updated);
    try {
      localStorage.setItem('kioscoprox_business_config', JSON.stringify(updated));
    } catch(e) {}

    // Persistir CommerceProfile formal preservando la ubicación oficial sin sobrescribirla
    saveCommerceProfile({
      storeName: (businessData.storeName || '').trim(),
      address: (businessData.address || '').trim(),
      phone: (businessData.phone || '').trim(),
      businessType: persistedBusinessType,
      ...persistedLocation
    });
    
    // Sincronizar al panel de Supabase (la ubicación oficial queda protegida por regla write-once en servidor)
    registerMerchantRemotely({
      installationId: kiosco.businessConfig?.installationId,
      storeName: (businessData.storeName || '').trim(),
      businessType: getRemoteBusinessType(persistedBusinessType),
      address: (businessData.address || '').trim(),
      phone: (businessData.phone || '').trim(),
      ...persistedLocation,
      city: persistedLocation.cityName,
      plan: kiosco.businessConfig?.plan || 'Básico',
      installer: kiosco.businessConfig?.activationData?.instalador || '',
      appVersion: APP_VERSION
    }).catch(() => {});

    setShowBusinessSuccess(true);
    setTimeout(() => setShowBusinessSuccess(false), 3000);
  };

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h1>Configuración</h1>
          <p className="page-subtitle">Configura las opciones de tu negocio</p>
        </div>
      </div>

      <div className="config-grid" style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: '24px', alignItems: 'start' }}>
        
        {/* Left Column */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
          {/* Plan Card */}
          <div className="card" style={{ marginBottom: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
              <Crown size={20} color={kiosco.businessConfig?.plan === 'Pro' ? '#f59f00' : 'var(--color-text)'} />
              <h2 className="card-title" style={{ margin: 0, fontSize: '18px' }}>Plan Actual: Plan {kiosco.businessConfig?.plan}</h2>
            </div>
            <p className="card-subtitle">Funcionalidades incluidas en tu suscripción</p>
            
            {kiosco.businessConfig?.plan === 'Básico' && (
              <div style={{ margin: '20px 0' }}>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, marginBottom: '8px' }}>
                  Activar Plan Pro (Certificado Digital)
                </label>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                  <input 
                    type="text" 
                    className="input" 
                    placeholder="Pegá aquí el certificado digital Pro..." 
                    value={licenseKeyInput}
                    onChange={e => {
                      setLicenseKeyInput(e.target.value);
                      if (licenseError) setLicenseError('');
                    }}
                    disabled={isValidatingLicense}
                    style={{ padding: '8px 12px', flex: 1, fontSize: '13px' }}
                  />
                  <button 
                    className="btn btn-primary" 
                    onClick={handleActivateLicense} 
                    disabled={isValidatingLicense || !licenseKeyInput.trim()}
                    style={{ padding: '8px 16px', whiteSpace: 'nowrap' }}
                  >
                    {isValidatingLicense ? 'Validando...' : 'Activar Pro'}
                  </button>
                </div>
                {licenseError && (
                  <p style={{ color: 'var(--color-danger)', fontSize: '12px', marginTop: '8px' }}>
                    {licenseError}
                  </p>
                )}
              </div>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', color: 'var(--color-secondary)', fontSize: '14px', marginTop: '16px' }}>
              <p>Facturación Electrónica: No</p>
              <p>Límite de Productos: {getProductLimitForPlan(kiosco.businessConfig?.plan)}</p>
              <p>Límite de Usuarios: {kiosco.businessConfig?.plan === 'Pro' ? 'Ilimitado' : '2'}</p>
            </div>

            <div style={{ marginTop: '16px', paddingTop: '14px', borderTop: '1px solid var(--color-border)' }}>
              {kiosco.businessConfig?.plan === 'Pro' ? (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
                  <div>
                    <span style={{ fontSize: '13.5px', fontWeight: 600, display: 'block', color: 'var(--color-text)' }}>
                      Mostrar Ofertas y Banners en Caja
                    </span>
                    <small style={{ color: 'var(--color-text-muted)', fontSize: '12px' }}>
                      ⭐ Beneficio Pro: Puedes desactivar los anuncios comerciales en caja.
                    </small>
                  </div>
                  <label style={{ position: 'relative', display: 'inline-block', width: '44px', height: '24px', cursor: 'pointer', flexShrink: 0 }}>
                    <input 
                      type="checkbox" 
                      checked={!kiosco.businessConfig?.hideAds}
                      onChange={e => kiosco.updateBusinessConfig({
                        ...kiosco.businessConfig,
                        hideAds: !e.target.checked
                      })}
                      style={{ opacity: 0, width: 0, height: 0 }}
                    />
                    <span style={{
                      position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
                      backgroundColor: !kiosco.businessConfig?.hideAds ? 'var(--color-primary)' : '#94a3b8',
                      borderRadius: '24px',
                      transition: '.2s'
                    }}>
                      <span style={{
                        position: 'absolute', content: '""', height: '18px', width: '18px',
                        left: !kiosco.businessConfig?.hideAds ? '23px' : '3px',
                        bottom: '3px',
                        backgroundColor: 'white',
                        borderRadius: '50%',
                        transition: '.2s'
                      }} />
                    </span>
                  </label>
                </div>
              ) : (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', color: 'var(--color-secondary)', fontSize: '13px' }}>
                  <span>Publicidad / Ofertas B2B en Caja:</span>
                  <span className="badge" style={{ background: 'rgba(59, 130, 246, 0.1)', color: '#3b82f6', fontWeight: 600, fontSize: '11.5px' }}>
                    Incluida (Ocultable en Plan Pro ⭐)
                  </span>
                </div>
              )}
            </div>
          </div>

          {/* Business Info Card */}
          <div className="card" style={{ marginBottom: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '4px' }}>
              <h2 className="card-title" style={{ margin: 0, fontSize: '16px' }}>Información del Negocio</h2>
              <button 
                onClick={handleCopyInstallationId}
                title="Copiar ID de Instalación para licencias"
                className="badge" 
                style={{ 
                  background: copiedId ? 'rgba(16, 185, 129, 0.15)' : 'var(--color-background)', 
                  color: copiedId ? '#10b981' : 'var(--color-text-muted)', 
                  display: 'flex', 
                  alignItems: 'center', 
                  gap: '6px',
                  border: '1px solid var(--color-border)',
                  cursor: 'pointer',
                  padding: '4px 8px',
                  borderRadius: '6px'
                }}
              >
                ID: {kiosco.businessConfig?.installationId} <Copy size={12} />
                {copiedId && <span style={{ fontWeight: 700, fontSize: '11px' }}>¡Copiado!</span>}
              </button>
            </div>
            <p className="card-subtitle">Datos generales y ubicación geográfica de tu negocio</p>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', marginTop: '20px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '14px', fontWeight: 600, marginBottom: '8px' }}>Nombre del Negocio</label>
                <input 
                  type="text" 
                  className="input" 
                  value={businessData.storeName} 
                  onChange={e => setBusinessData({ ...businessData, storeName: e.target.value })}
                  style={{ padding: '8px 12px' }} 
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '14px', fontWeight: 600, marginBottom: '8px' }}>Dirección del Comercio</label>
                <input 
                  type="text" 
                  className="input" 
                  placeholder="ej. Av. San Martín 1234"
                  value={businessData.address} 
                  onChange={e => setBusinessData({ ...businessData, address: e.target.value })}
                  style={{ padding: '8px 12px' }} 
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '14px', fontWeight: 600, marginBottom: '8px' }}>Provincia</label>
                <input
                  type="text"
                  className="input"
                  value={businessData.provinceName || ARGENTINA_PROVINCES.find(p => p.code === businessData.provinceCode)?.name || businessData.provinceCode || 'San Luis'}
                  readOnly
                  disabled
                  title="Para modificar tu ubicación comercial, contactá con soporte de Simple ProX"
                  style={{
                    padding: '8px 12px',
                    backgroundColor: 'var(--color-background, #f8fafc)',
                    color: 'var(--color-text-muted)',
                    cursor: 'not-allowed'
                  }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '14px', fontWeight: 600, marginBottom: '8px' }}>Ciudad / Localidad</label>
                <input
                  type="text"
                  className="input"
                  value={businessData.cityName || getCitiesForProvince(businessData.provinceCode).find(c => c.code === businessData.cityCode)?.name || businessData.cityCode || 'San Luis Capital'}
                  readOnly
                  disabled
                  title="Para modificar tu ubicación comercial, contactá con soporte de Simple ProX"
                  style={{
                    padding: '8px 12px',
                    backgroundColor: 'var(--color-background, #f8fafc)',
                    color: 'var(--color-text-muted)',
                    cursor: 'not-allowed'
                  }}
                />
              </div>
              <div style={{ gridColumn: '1 / -1', marginTop: '-8px' }}>
                <small style={{ color: 'var(--color-text-muted)', fontSize: '12px', display: 'block' }}>
                  Para modificar tu ubicación comercial, contactá con soporte de Simple ProX
                </small>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '14px', fontWeight: 600, marginBottom: '8px' }}>Teléfono / WhatsApp</label>
                <input 
                  type="text" 
                  className="input" 
                  placeholder="ej. 2664805745"
                  value={businessData.phone} 
                  onChange={e => setBusinessData({ ...businessData, phone: e.target.value })}
                  style={{ padding: '8px 12px' }} 
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '14px', fontWeight: 600, marginBottom: '8px' }}>CUIT del Negocio</label>
                <input 
                  type="text" 
                  className="input" 
                  value={businessData.cuit} 
                  onChange={e => setBusinessData({ ...businessData, cuit: e.target.value })}
                  style={{ padding: '8px 12px' }} 
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '14px', fontWeight: 600, marginBottom: '8px' }}>País</label>
                <select 
                  className="input" 
                  value={businessData.country}
                  onChange={e => setBusinessData({ ...businessData, country: e.target.value })}
                  style={{ padding: '8px 12px', appearance: 'auto' }}
                >
                  <option>Argentina</option>
                  <option>Chile</option>
                  <option>Uruguay</option>
                  <option>Colombia</option>
                  <option>México</option>
                </select>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '14px', fontWeight: 600, marginBottom: '8px' }}>Tipo de negocio</label>
                <input
                  type="text"
                  className="input"
                  value={getBusinessTypeLabel(kiosco.businessConfig?.businessType || businessData.businessType)}
                  readOnly
                  disabled
                  title="El rubro del comercio queda definido en la configuración inicial para preservar categorías y compatibilidad."
                  style={{
                    padding: '8px 12px',
                    backgroundColor: 'var(--color-background, #f8fafc)',
                    color: 'var(--color-text-muted)',
                    cursor: 'not-allowed'
                  }}
                />
              </div>
            </div>

            <div style={{ marginTop: '20px', display: 'flex', alignItems: 'center', gap: '16px' }}>
              <button 
                className="btn btn-primary" 
                onClick={handleSaveBusinessInfo}
                style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '8px 16px' }}
              >
                <Save size={16} /> Guardar Datos
              </button>
              {showBusinessSuccess && (
                <div style={{ color: '#137333', fontSize: '14px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <Check size={16} /> Datos guardados exitosamente
                </div>
              )}
            </div>
          </div>

          {/* Card: Copia de Seguridad */}
          <div className="card" style={{ marginBottom: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '8px' }}>
              <HardDrive size={20} color="var(--color-primary)" />
              <h2 className="card-title" style={{ margin: 0, fontSize: '16px' }}>Copia de Seguridad</h2>
            </div>
            <p className="card-subtitle" style={{ marginBottom: '16px' }}>
              Guarda un archivo seguro (.spx) con tus productos, ventas, compras, clientes, deudas y turnos en tu computadora o pendrive.
            </p>

            <div style={{ padding: '12px 14px', background: 'rgba(59, 130, 246, 0.05)', border: '1px solid rgba(59, 130, 246, 0.15)', borderRadius: '10px', marginBottom: '16px', fontSize: '13px', color: 'var(--color-text-muted)', lineHeight: '1.4' }}>
              🛡️ <strong>100% Offline y Seguro:</strong> La copia se genera íntegramente en tu equipo con verificación de integridad criptográfica SHA-256. No expone licencias ni requiere internet.
            </div>

            <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
              <button 
                className="btn btn-primary"
                onClick={handleCreateBackup}
                disabled={isBackingUp || isRestoring}
                style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '10px 18px', fontSize: '13.5px' }}
              >
                <DownloadCloud size={16} />
                {isBackingUp ? 'Generando copia de seguridad...' : 'Crear Copia de Seguridad'}
              </button>

              <button 
                className="btn btn-outline"
                onClick={handleSelectRestoreFile}
                disabled={isBackingUp || isRestoring}
                style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '10px 18px', fontSize: '13.5px' }}
              >
                <UploadCloud size={16} />
                {isRestoring ? 'Procesando archivo...' : 'Restaurar Copia de Seguridad'}
              </button>
            </div>
          </div>

          <div className="card" style={{ marginBottom: 0, border: '1px solid var(--color-border)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '8px' }}>
              <h2 className="card-title" style={{ margin: 0, fontSize: '16px' }}>Base de Datos y Pruebas</h2>
            </div>
            <p className="card-subtitle" style={{ marginBottom: '16px' }}>Gestión de datos de prueba (5 meses de uso) o limpieza total del sistema.</p>
            
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <button 
                className="btn btn-primary"
                onClick={() => {
                  const demoData = generate5MonthsDemoData();
                  kiosco.loadDemoData(demoData);
                  showAlertModal('¡Datos Demo Cargados!', 'Se han cargado exitosamente 60 productos, 30 clientes, 25 compras y operaciones de ventas/turnos para 5 meses.');
                }}
                style={{ padding: '10px 16px', width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}
              >
                <RefreshCw size={18} /> Cargar Datos Demo (5 Meses de Uso)
              </button>

              <button 
                className="btn btn-outline" 
                onClick={() => showConfirmModal(
                  'Limpiar Todos los Datos',
                  '¿Estás seguro de que deseas eliminar TODOS los productos, clientes, proveedores, compras y reportes? Esta acción dejará el sistema completamente en blanco y no se puede deshacer.',
                  () => {
                    kiosco.clearAllData();
                    showAlertModal('Éxito', 'Todos los datos han sido borrados con éxito.');
                  }
                )}
                style={{ padding: '8px 16px', borderColor: '#ea4335', color: '#ea4335', width: '100%' }}
              >
                Limpiar todos los datos y empezar de cero
              </button>
            </div>
          </div>
        </div>

        {/* Right Column */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
          
          {/* Card: Versión y Actualizaciones */}
          <div className="card" style={{ marginBottom: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <DownloadCloud size={20} color="var(--color-primary)" />
                <h2 className="card-title" style={{ margin: 0, fontSize: '16px' }}>Versión y Cloud</h2>
              </div>
              <span className="badge" style={{
                background: connStatus === CONNECTIVITY_STATUS.ONLINE ? 'rgba(16, 185, 129, 0.12)' : 'rgba(239, 68, 68, 0.12)',
                color: connStatus === CONNECTIVITY_STATUS.ONLINE ? '#10b981' : '#ef4444',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                fontWeight: 600,
                fontSize: '12px'
              }}>
                {connStatus === CONNECTIVITY_STATUS.ONLINE ? <Wifi size={13} /> : <WifiOff size={13} />}
                {connStatus === CONNECTIVITY_STATUS.ONLINE ? 'En línea' : 'Modo Offline'}
              </span>
            </div>
            
            <p className="card-subtitle" style={{ marginBottom: '16px' }}>
              Versión instalada: <strong>v{profile.appVersion || APP_VERSION}</strong> (Canal Estable)
            </p>

            {updateState.status === UPDATE_STATUS.READY_TO_INSTALL && (
              <div style={{ padding: '14px', background: 'rgba(16, 185, 129, 0.1)', border: '1px solid rgba(16, 185, 129, 0.3)', borderRadius: '10px', marginBottom: '16px' }}>
                <div style={{ fontWeight: 700, color: '#047857', marginBottom: '4px' }}>
                  🎉 Nueva versión {updateState.updateInfo?.version || ''} descargada
                </div>
                <div style={{ fontSize: '12.5px', color: '#065f46', marginBottom: '12px' }}>
                  La actualización está lista para ser aplicada de forma segura.
                </div>
                <button
                  className="btn btn-primary"
                  onClick={() => {
                    if (kiosco.caja?.isOpen) {
                      showAlertModal('Atención: Caja Abierta', 'Por seguridad operativa, cierra la caja antes de aplicar la actualización.');
                      return;
                    }
                    applyUpdateSafe(true);
                  }}
                  style={{ background: '#059669', borderColor: '#059669', padding: '8px 16px', fontSize: '13px' }}
                >
                  Reiniciar y Aplicar Actualización
                </button>
              </div>
            )}

            {(updateState.status === UPDATE_STATUS.AVAILABLE || updateState.status === UPDATE_STATUS.DOWNLOADING) && (
              <div style={{ padding: '12px 14px', background: 'rgba(59, 130, 246, 0.08)', border: '1px solid rgba(59, 130, 246, 0.25)', borderRadius: '10px', marginBottom: '14px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                  <span style={{ fontSize: '13px', fontWeight: 600, color: '#1d4ed8' }}>
                    ⏳ Descargando actualización en segundo plano...
                  </span>
                  {updateState.progress?.percent && (
                    <span style={{ fontSize: '12px', fontWeight: 700, color: '#1d4ed8' }}>
                      {Math.round(updateState.progress.percent)}%
                    </span>
                  )}
                </div>
                {updateState.progress?.total > 0 && (
                  <div style={{ width: '100%', height: '6px', background: '#e2e8f0', borderRadius: '4px', overflow: 'hidden', marginBottom: '6px' }}>
                    <div 
                      style={{ 
                        width: `${Math.min(100, Math.max(0, updateState.progress.percent || 0))}%`, 
                        height: '100%', 
                        background: '#2563eb', 
                        transition: 'width 0.3s ease' 
                      }} 
                    />
                  </div>
                )}
                {updateState.progress?.total > 0 && (
                  <div style={{ fontSize: '11.5px', color: '#64748b', display: 'flex', justifyContent: 'space-between' }}>
                    <span>{(updateState.progress.transferred / 1024 / 1024).toFixed(1)} MB de {(updateState.progress.total / 1024 / 1024).toFixed(1)} MB</span>
                    {updateState.progress?.bytesPerSecond > 0 && (
                      <span>{(updateState.progress.bytesPerSecond / 1024 / 1024).toFixed(1)} MB/s</span>
                    )}
                  </div>
                )}
              </div>
            )}

            {updateState.status === UPDATE_STATUS.UP_TO_DATE && (
              <div style={{ padding: '10px 14px', background: 'rgba(16, 185, 129, 0.08)', border: '1px solid rgba(16, 185, 129, 0.25)', borderRadius: '10px', marginBottom: '14px', color: '#047857', fontSize: '12.5px', fontWeight: 600 }}>
                ✅ El sistema ya cuenta con la versión más reciente instalada.
              </div>
            )}

            {updateState.status === UPDATE_STATUS.ERROR && (
              <div style={{ padding: '10px 14px', background: 'rgba(239, 68, 68, 0.08)', border: '1px solid rgba(239, 68, 68, 0.25)', borderRadius: '10px', marginBottom: '14px', color: '#b91c1c', fontSize: '12.5px' }}>
                ⚠️ No se pudo completar la actualización: {typeof updateState.error === 'string' ? updateState.error : 'Error de descarga'}. Revisa tu conexión a internet o intenta nuevamente.
              </div>
            )}

            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <button 
                className="btn btn-outline"
                onClick={checkForUpdatesManual}
                disabled={updateState.status === UPDATE_STATUS.CHECKING}
                style={{ padding: '8px 14px', fontSize: '13px', display: 'flex', alignItems: 'center', gap: '6px' }}
              >
                <RefreshCw size={14} className={updateState.status === UPDATE_STATUS.CHECKING ? 'spin' : ''} />
                {updateState.status === UPDATE_STATUS.CHECKING ? 'Comprobando...' : 'Buscar Actualizaciones'}
              </button>
            </div>
          </div>

          <div className="card">
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '8px' }}>
              <h2 className="card-title" style={{ margin: 0, fontSize: '16px' }}>Facturación Electrónica</h2>
              <span className="badge badge-warning" style={{ background: '#fff5f5', color: '#e03131' }}>No disponible</span>
            </div>
            <p className="card-subtitle" style={{ marginBottom: '24px' }}>
              La facturación electrónica está deshabilitada en esta versión.
            </p>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '16px 0', borderTop: '1px solid var(--color-border)' }}>
              <div>
                <p style={{ fontWeight: 600, fontSize: '14px', color: 'var(--color-text)' }}>Habilitar facturación electrónica</p>
                <p style={{ fontSize: '13px', color: 'var(--color-text-muted)' }}>Función no disponible temporalmente</p>
              </div>
              <div className="toggle-switch" style={{ opacity: 0.5, cursor: 'not-allowed' }}>
                <div className="toggle-thumb"></div>
              </div>
            </div>
          </div>

          <div className="card">
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '8px' }}>
              <Percent size={20} color="var(--color-primary)" />
              <h2 className="card-title" style={{ margin: 0, fontSize: '16px' }}>Margen de Ganancia Global</h2>
            </div>
            <p className="card-subtitle" style={{ marginBottom: '24px' }}>Aplica un mismo margen de ganancia a todos los productos de tu inventario. Luego podrás editar productos individuales si lo deseas.</p>
            
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
              <div style={{ position: 'relative', width: '150px' }}>
                <input 
                  type="text" 
                  className="input" 
                  placeholder="Ej: 30" 
                  value={globalMargin}
                  onChange={e => setGlobalMargin(e.target.value.replace(/[^0-9.]/g, ''))}
                  onFocus={e => e.target.select()}
                  style={{ padding: '8px 12px', width: '100%' }}
                />
                <span style={{ position: 'absolute', right: '12px', top: '50%', transform: 'translateY(-50%)', color: 'var(--color-text-muted)', fontSize: '14px' }}>%</span>
              </div>
              <button 
                className="btn btn-primary" 
                onClick={handleApplyGlobalMargin}
                disabled={!globalMargin}
                style={{ padding: '8px 16px' }}
              >
                Aplicar a todos
              </button>
            </div>
          </div>

          <div className="card" style={{ opacity: kiosco.businessConfig?.plan === 'Pro' ? 1 : 0.6 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '8px' }}>
              <Calendar size={20} color={kiosco.businessConfig?.plan === 'Pro' ? "var(--color-primary)" : "var(--color-text-muted)"} />
              <h2 className="card-title" style={{ margin: 0, fontSize: '16px' }}>Alerta de Vencimientos</h2>
              {kiosco.businessConfig?.plan !== 'Pro' && (
                <span className="badge badge-warning" style={{ background: '#fff5f5', color: '#e03131', fontSize: '11px', padding: '2px 6px', whiteSpace: 'nowrap' }}>Solo Plan Pro</span>
              )}
            </div>
            <p className="card-subtitle" style={{ marginBottom: '24px' }}>Establece con cuántos días de anticipación comenzará a mostrarse el aviso de vencimiento de productos en la pestaña Ventas.</p>
            
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
              <div style={{ position: 'relative', width: '180px' }}>
                <input 
                  type="text" 
                  className="input" 
                  placeholder="Ej: 15" 
                  value={businessData.expirationWarningDays}
                  onChange={e => {
                    const val = e.target.value.replace(/\D/g, '');
                    setBusinessData({ ...businessData, expirationWarningDays: val ? parseInt(val, 10) : '' });
                  }}
                  onFocus={e => e.target.select()}
                  style={{ padding: '8px 12px', width: '100%', cursor: kiosco.businessConfig?.plan !== 'Pro' ? 'not-allowed' : 'text' }}
                  disabled={kiosco.businessConfig?.plan !== 'Pro'}
                />
                <span style={{ position: 'absolute', right: '12px', top: '50%', transform: 'translateY(-50%)', color: 'var(--color-text-muted)', fontSize: '14px' }}>días antes</span>
              </div>
              <button 
                className="btn btn-primary" 
                onClick={handleSaveBusinessInfo}
                style={{ padding: '8px 16px', cursor: kiosco.businessConfig?.plan !== 'Pro' ? 'not-allowed' : 'pointer' }}
                disabled={kiosco.businessConfig?.plan !== 'Pro'}
              >
                Guardar
              </button>
            </div>
          </div>

        </div>

        {/* Panel de Desarrollador - Solo visible en desarrollo, oculto en instalador cliente */}
        {import.meta.env.DEV && (
          <div className="card" style={{ border: '2px dashed #34a853', gridColumn: '1 / -1', margin: 0 }}>
            <h3 style={{ margin: 0, fontSize: '15px', color: '#34a853', display: 'flex', alignItems: 'center', gap: '8px' }}>
              🛠️ Panel de Desarrollador
            </h3>
            <p style={{ fontSize: '13px', margin: '4px 0 12px 0', color: 'var(--color-text-muted)' }}>
              Herramientas de depuración para desarrollo.
            </p>
            <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
              <button 
                className={`btn ${kiosco.businessConfig?.plan === 'Básico' ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => kiosco.updateBusinessConfig({ 
                  ...kiosco.businessConfig, 
                  plan: 'Básico',
                  licenseKey: kiosco.businessConfig?.licenseKey === 'DEV_SIMULATED_PRO_LICENSE' ? '' : kiosco.businessConfig?.licenseKey
                })}
                style={{ padding: '8px 16px' }}
              >
                Simular Plan Básico
              </button>
              <button 
                className={`btn ${kiosco.businessConfig?.plan === 'Pro' ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => kiosco.updateBusinessConfig({ 
                  ...kiosco.businessConfig, 
                  plan: 'Pro', 
                  licenseKey: 'DEV_SIMULATED_PRO_LICENSE' 
                })}
                style={{ padding: '8px 16px' }}
              >
                Simular Plan Pro
              </button>
              <button 
                className="btn btn-outline"
                onClick={() => {
                  showConfirmModal(
                    'Resetear Sistema',
                    'Esto reiniciará el flujo de onboarding (Bienvenida) y te permitirá elegir el rubro nuevamente. ¿Continuar?',
                    () => {
                      kiosco.updateBusinessConfig({ ...kiosco.businessConfig, isOnboarded: false });
                      kiosco.deleteAllProducts(); 
                    }
                  );
                }}
                style={{ padding: '8px 16px', borderColor: '#34a853', color: '#137333' }}
              >
                Resetear Onboarding
              </button>
            </div>
          </div>
        )}

      </div>

      {showRestoreModal && restorePreview && (
        <div className="modal-overlay" style={{ zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(15, 23, 42, 0.75)', position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, padding: '20px' }}>
          <div className="modal-content" style={{ width: '520px', maxWidth: '100%', backgroundColor: '#fff', borderRadius: '16px', boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.2)', padding: '28px', animation: 'scaleIn 0.2s ease-out' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '16px' }}>
              <div style={{ backgroundColor: 'rgba(239, 68, 68, 0.1)', color: '#ef4444', padding: '10px', borderRadius: '10px', display: 'flex' }}>
                <AlertTriangle size={24} />
              </div>
              <div>
                <h3 style={{ fontSize: '18px', fontWeight: 700, margin: 0, color: '#0f172a' }}>
                  Restaurar Copia de Seguridad
                </h3>
                <p style={{ margin: '2px 0 0 0', fontSize: '13px', color: 'var(--color-text-muted)' }}>
                  Comercio de origen: <strong>{restorePreview.storeName}</strong>
                </p>
              </div>
            </div>

            <div style={{ backgroundColor: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '14px 16px', marginBottom: '16px', fontSize: '13px' }}>
              <div style={{ fontWeight: 600, color: '#334155', marginBottom: '8px' }}>
                Contenido del respaldo ({new Date(restorePreview.createdAt).toLocaleString('es-AR')}):
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px', color: '#64748b' }}>
                <div>• Productos: <strong>{restorePreview.summary.productsCount || 0}</strong></div>
                <div>• Ventas: <strong>{restorePreview.summary.salesCount || 0}</strong></div>
                <div>• Clientes: <strong>{restorePreview.summary.clientsCount || 0}</strong></div>
                <div>• Compras: <strong>{restorePreview.summary.purchasesCount || 0}</strong></div>
                <div>• Turnos: <strong>{restorePreview.summary.shiftsCount || 0}</strong></div>
                <div>• Caja: <strong>{restorePreview.summary.isCajaOpen ? 'Abierta' : 'Cerrada'} (${restorePreview.summary.efectivoEnCaja || 0})</strong></div>
              </div>
            </div>

            <div style={{ backgroundColor: '#fffbeb', border: '1px solid #fef3c7', borderRadius: '10px', padding: '12px 14px', marginBottom: '20px', fontSize: '12.5px', color: '#b45309', lineHeight: '1.5' }}>
              ⚠️ <strong>ADVERTENCIA:</strong> Esta acción reemplazará integralmente los datos comerciales actuales por los del archivo. Las ventas, compras y cambios posteriores a la fecha del respaldo se perderán.
              <div style={{ marginTop: '6px', fontSize: '12px', color: '#92400e' }}>
                🛡️ Se creará automáticamente un snapshot interno de seguridad antes de modificar datos.
              </div>
            </div>

            {(!kiosco.users || !kiosco.users.some(u => u.role === 'Admin' && u.pin)) && (
              <div style={{ marginBottom: '20px' }}>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: '#334155', marginBottom: '6px' }}>
                  Configurar PIN del Administrador para este equipo (4 dígitos):
                </label>
                <input
                  type="password"
                  maxLength={4}
                  className="input"
                  placeholder="Ej: 1234"
                  value={freshInstallAdminPin}
                  onChange={e => setFreshInstallAdminPin(e.target.value.replace(/\D/g, ''))}
                  style={{ width: '100%', padding: '10px', fontSize: '16px', letterSpacing: '4px', textAlign: 'center' }}
                />
              </div>
            )}

            <div style={{ display: 'flex', gap: '12px' }}>
              <button
                className="btn btn-outline"
                style={{ flex: 1, padding: '10px', borderRadius: '8px', fontWeight: 600 }}
                onClick={() => { setShowRestoreModal(false); setRestorePreview(null); }}
                disabled={isRestoring}
              >
                Cancelar
              </button>
              <button
                className="btn btn-primary"
                style={{ flex: 1.3, padding: '10px', borderRadius: '8px', fontWeight: 600, backgroundColor: '#dc2626', borderColor: '#dc2626' }}
                onClick={handleConfirmRestore}
                disabled={isRestoring}
              >
                {isRestoring ? 'Restaurando...' : 'Confirmar Restauración Integral'}
              </button>
            </div>
          </div>
        </div>
      )}

      {modalConfig.isOpen && (
        <div className="modal-overlay" onClick={() => setModalConfig({ ...modalConfig, isOpen: false })} style={{ zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(26, 31, 54, 0.6)', position: 'fixed', top: 0, left: 0, right: 0, bottom: 0 }}>
          <div className="modal-content" onClick={e => e.stopPropagation()} style={{ width: '400px', backgroundColor: '#fff', borderRadius: '16px', boxShadow: '0 10px 25px rgba(0,0,0,0.1)', padding: '24px', animation: 'scaleIn 0.2s ease-out' }}>
            <div style={{ textAlign: 'center', marginBottom: '24px' }}>
              <h3 style={{ fontSize: '20px', fontWeight: 700, margin: '0 0 8px 0', color: '#1a1f36' }}>{modalConfig.title}</h3>
              <p style={{ color: 'var(--color-text-muted)', fontSize: '15px', lineHeight: '1.5', margin: 0 }}>
                {modalConfig.message}
              </p>
            </div>
            <div style={{ display: 'flex', gap: '12px', justifyContent: 'center' }}>
              {modalConfig.type === 'confirm' ? (
                <>
                  <button className="btn btn-outline" style={{ flex: 1, padding: '10px', borderRadius: '8px', fontWeight: 600 }} onClick={() => setModalConfig({ ...modalConfig, isOpen: false })}>
                    Cancelar
                  </button>
                  <button className="btn btn-primary" style={{ flex: 1, padding: '10px', borderRadius: '8px', fontWeight: 600 }} onClick={() => {
                    modalConfig.onConfirm?.();
                    setModalConfig({ ...modalConfig, isOpen: false });
                  }}>
                    Confirmar
                  </button>
                </>
              ) : (
                <button className="btn btn-primary" style={{ padding: '10px 32px', borderRadius: '8px', fontWeight: 600 }} onClick={() => setModalConfig({ ...modalConfig, isOpen: false })}>
                  Aceptar
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default React.memo(Configuracion);
