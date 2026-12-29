import React, { useEffect, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { X, QrCode, Building2, AlertTriangle } from 'lucide-react';

const QR_HELPER_TEXT = 'Escaneá este código con la cámara de tu celular para contactar al distribuidor por WhatsApp';

/**
 * Calcula un tamaño adaptable de QR entre 240 y 320 px cuando el espacio disponible lo permite,
 * ajustándose con seguridad a pantallas compactas como 1024x600.
 */
export function computeAdaptiveQrSize({ viewportWidth = 1280, viewportHeight = 1024, isDense = false } = {}) {
  const safeW = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 1280;
  const safeH = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 1024;

  // En netbooks compactas (ej. 1024x600), priorizar que el modal completo entre sin cortes verticales
  if (safeH <= 640) {
    return isDense ? 260 : 240;
  }

  const maxByWidth = Math.max(200, Math.min(320, safeW - 120));
  const maxByHeight = Math.max(200, Math.min(320, safeH - 340));
  const preferred = isDense ? 320 : 264;
  return Math.max(200, Math.min(320, preferred, maxByWidth, maxByHeight));
}

export function WhatsAppQrModal({
  isOpen,
  onClose,
  qrData,
  contentSignature = '',
  checkStillEligible = null
}) {
  const closeButtonRef = useRef(null);
  const previousFocusRef = useRef(null);
  const openedSignatureRef = useRef(null);
  const [viewport, setViewport] = useState(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1280,
    height: typeof window !== 'undefined' ? window.innerHeight : 1024
  }));

  // Actualizar tamaño adaptable ante redimensionamiento de ventana únicamente mientras está abierto
  useEffect(() => {
    if (!isOpen || typeof window === 'undefined') return undefined;
    const handleResize = () => {
      setViewport({ width: window.innerWidth, height: window.innerHeight });
    };
    handleResize();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [isOpen]);

  // Gestión segura de foco y cierre mediante Escape sin propagar a modales subyacentes ni al POS
  useEffect(() => {
    if (!isOpen || typeof document === 'undefined') return undefined;

    previousFocusRef.current = document.activeElement;
    openedSignatureRef.current = contentSignature;

    const focusTimer = setTimeout(() => {
      if (closeButtonRef.current && typeof closeButtonRef.current.focus === 'function') {
        closeButtonRef.current.focus({ preventScroll: true });
      }
    }, 0);

    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (typeof e.stopImmediatePropagation === 'function') {
          e.stopImmediatePropagation();
        }
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);

    return () => {
      clearTimeout(focusTimer);
      window.removeEventListener('keydown', handleKeyDown, true);
      openedSignatureRef.current = null;
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && typeof prev.focus === 'function' && (prev.isConnected === undefined || prev.isConnected)) {
        try {
          prev.focus({ preventScroll: true });
        } catch {
          // Ignorar si el elemento previo ya no es enfocable
        }
      }
    };
  }, [isOpen, onClose]);

  // Invalidar / cerrar automáticamente si cambian la oferta, el pedido o los datos de contacto mientras está abierto
  useEffect(() => {
    if (!isOpen) return;
    if (openedSignatureRef.current !== null && openedSignatureRef.current !== contentSignature) {
      onClose();
    }
  }, [isOpen, contentSignature, onClose]);

  // Revalidar vigencia localmente mientras el modal permanece abierto (sin consultas a red)
  useEffect(() => {
    if (!isOpen || typeof checkStillEligible !== 'function') return undefined;
    if (!checkStillEligible()) {
      onClose();
      return undefined;
    }
    const timer = setInterval(() => {
      if (!checkStillEligible()) {
        onClose();
      }
    }, 15000);
    return () => clearInterval(timer);
  }, [isOpen, checkStillEligible, onClose]);

  if (!isOpen || !qrData) return null;

  const isCompactHeight = viewport.height <= 640;
  const qrSize = computeAdaptiveQrSize({
    viewportWidth: viewport.width,
    viewportHeight: viewport.height,
    isDense: Boolean(qrData.isDense)
  });

  const isTooLong = !qrData.valid && qrData.reason === 'MESSAGE_TOO_LONG';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Código QR de contacto por WhatsApp"
      data-testid="whatsapp-qr-modal-overlay"
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(15, 23, 42, 0.65)',
        backdropFilter: 'blur(3px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 10020,
        padding: isCompactHeight ? '10px' : '20px'
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          backgroundColor: '#FFFFFF',
          width: '100%',
          maxWidth: qrData.isDense ? '460px' : '430px',
          maxHeight: '94vh',
          borderRadius: '16px',
          border: '1px solid #E2E8F0',
          boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.28)',
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
          color: '#0F172A',
          fontFamily: 'Inter, system-ui, sans-serif'
        }}
      >
        {/* Cabecera */}
        <div style={{
          padding: isCompactHeight ? '12px 16px' : '16px 20px',
          backgroundColor: '#F8FAFC',
          borderBottom: '1px solid #E2E8F0',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '12px'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
            <div style={{
              width: '34px',
              height: '34px',
              borderRadius: '9px',
              backgroundColor: '#ECFDF5',
              border: '1px solid #A7F3D0',
              color: '#059669',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0
            }}>
              <QrCode size={18} />
            </div>
            <div style={{ minWidth: 0 }}>
              <div style={{
                display: 'flex',
                alignItems: 'center',
                gap: '5px',
                fontSize: '12px',
                fontWeight: 600,
                color: '#475569'
              }}>
                <Building2 size={13} color="#64748B" />
                <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {qrData.subtitle || qrData.supplierName || 'Mayorista B2B'}
                </span>
              </div>
              <h3 style={{
                margin: '2px 0 0 0',
                fontSize: isCompactHeight ? '14px' : '15px',
                fontWeight: 700,
                color: '#0F172A',
                lineHeight: 1.25,
                display: '-webkit-box',
                WebkitLineClamp: 2,
                WebkitBoxOrient: 'vertical',
                overflow: 'hidden'
              }}>
                {qrData.title || 'Oferta B2B'}
              </h3>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar código QR"
            style={{
              width: '30px',
              height: '30px',
              borderRadius: '50%',
              backgroundColor: '#FFFFFF',
              border: '1px solid #E2E8F0',
              color: '#64748B',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              flexShrink: 0
            }}
          >
            <X size={16} />
          </button>
        </div>

        {/* Contenido */}
        <div style={{
          padding: isCompactHeight ? '12px 16px' : '18px 20px',
          overflowY: 'auto',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: isCompactHeight ? '10px' : '14px',
          textAlign: 'center'
        }}>
          {qrData.valid ? (
            <>
              <div
                data-testid="whatsapp-qr-frame"
                style={{
                  backgroundColor: '#FFFFFF',
                  padding: isCompactHeight ? '8px' : '12px',
                  borderRadius: '14px',
                  border: '1px solid #CBD5E1',
                  boxShadow: '0 4px 12px rgba(15, 23, 42, 0.06)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center'
                }}
              >
                <QRCodeSVG
                  value={qrData.url}
                  size={qrSize}
                  level={qrData.level || 'M'}
                  marginSize={4}
                  bgColor="#FFFFFF"
                  fgColor="#000000"
                  title={qrData.qrTitle || `Código QR de WhatsApp para ${qrData.supplierName || 'distribuidor'}`}
                />
              </div>

              <div style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: '8px',
                backgroundColor: '#F0FDF4',
                border: '1px solid #BBF7D0',
                borderRadius: '10px',
                padding: isCompactHeight ? '8px 12px' : '10px 14px',
                textAlign: 'left',
                width: '100%',
                boxSizing: 'border-box'
              }}>
                <QrCode size={16} color="#15803D" style={{ flexShrink: 0, marginTop: '2px' }} />
                <p style={{
                  margin: 0,
                  fontSize: isCompactHeight ? '12px' : '13px',
                  fontWeight: 500,
                  color: '#166534',
                  lineHeight: 1.4
                }}>
                  {qrData.helperText || QR_HELPER_TEXT}
                </p>
              </div>
            </>
          ) : (
            <div
              data-testid="whatsapp-qr-error"
              style={{
                width: '100%',
                backgroundColor: '#FFFBEB',
                border: '1px solid #FDE68A',
                borderRadius: '12px',
                padding: '18px 16px',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: '10px',
                boxSizing: 'border-box'
              }}
            >
              <AlertTriangle size={34} color="#D97706" />
              <div style={{ fontSize: '14px', fontWeight: 700, color: '#92400E' }}>
                {isTooLong
                  ? (qrData.tooLongTitle || 'Pedido demasiado extenso para código QR')
                  : 'No es posible generar el código QR'}
              </div>
              <p style={{ margin: 0, fontSize: '13px', color: '#78350F', lineHeight: 1.45 }}>
                {qrData.message}
              </p>
              {isTooLong && (
                <p style={{ margin: 0, fontSize: '12.5px', color: '#92400E', lineHeight: 1.45 }}>
                  {qrData.tooLongDetail || 'Tu pedido permanece intacto. Podés usar el botón habitual de WhatsApp o dividir el pedido en envíos más pequeños para escanearlo cómodamente desde tu celular.'}
                </p>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div style={{
          padding: isCompactHeight ? '10px 16px' : '12px 20px',
          backgroundColor: '#F8FAFC',
          borderTop: '1px solid #E2E8F0',
          display: 'flex',
          justifyContent: 'flex-end'
        }}>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            style={{
              padding: '8px 20px',
              backgroundColor: '#0F172A',
              border: 'none',
              borderRadius: '8px',
              color: '#FFFFFF',
              fontSize: '13px',
              fontWeight: 600,
              cursor: 'pointer'
            }}
          >
            Cerrar
          </button>
        </div>
      </div>
    </div>
  );
}

export default WhatsAppQrModal;
