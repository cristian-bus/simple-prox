import React, { useState, useEffect, useCallback, useRef } from 'react';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import {
  REPLENISHMENT_ROTATION_MS,
  MAX_VISIBLE_INDICATORS,
  getReplenishmentKey,
  resolveActiveReplenishmentIndex,
  getNextReplenishmentIndex,
  getPrevReplenishmentIndex,
  getVisibleIndicatorIndices,
  shouldAutoRotateReplenishment
} from '../utils/replenishmentBarLogic';
import { getDisplayBrand } from '../utils/productIdentity';

export {
  REPLENISHMENT_ROTATION_MS,
  MAX_VISIBLE_INDICATORS,
  getReplenishmentKey,
  resolveActiveReplenishmentIndex,
  getNextReplenishmentIndex,
  getPrevReplenishmentIndex,
  getVisibleIndicatorIndices,
  shouldAutoRotateReplenishment
};

export default function ReplenishmentSuggestionBar({
  opportunities = [],
  onViewOffer,
  onWhatsAppClick,
  onDismiss,
  rotationMs = REPLENISHMENT_ROTATION_MS
}) {
  const [selection, setSelection] = useState({ key: '', fallbackIndex: 0 });
  const [isHovered, setIsHovered] = useState(false);
  const [isFocusedWithin, setIsFocusedWithin] = useState(false);
  const [rotationResetToken, setRotationResetToken] = useState(0);
  const [fadeAnim, setFadeAnim] = useState(true);
  const [isDocVisible, setIsDocVisible] = useState(() =>
    typeof document !== 'undefined' ? document.visibilityState === 'visible' : true
  );

  // Ref siempre sincronizada con la lista vigente para evitar reiniciar el temporizador
  // cuando el padre re-renderiza y entrega una nueva referencia de array con las mismas oportunidades.
  const opportunitiesRef = useRef(opportunities);
  opportunitiesRef.current = opportunities;

  const total = Array.isArray(opportunities) ? opportunities.length : 0;
  const activeIndex = resolveActiveReplenishmentIndex(opportunities, selection.key, selection.fallbackIndex);
  const activeOpportunity = activeIndex >= 0 ? opportunities[activeIndex] : null;
  const activeKey = activeOpportunity ? getReplenishmentKey(activeOpportunity) : '';
  const canAutoRotate = shouldAutoRotateReplenishment({
    total,
    isHovered,
    isFocusedWithin,
    isDocVisible
  });

  // Sincronizar la clave seleccionada cuando la oportunidad previa desaparece o cambia la lista
  useEffect(() => {
    if (activeIndex < 0) {
      if (selection.key !== '' || selection.fallbackIndex !== 0) {
        setSelection({ key: '', fallbackIndex: 0 });
      }
      return;
    }
    if (selection.key !== activeKey || selection.fallbackIndex !== activeIndex) {
      setSelection({ key: activeKey, fallbackIndex: activeIndex });
    }
  }, [activeIndex, activeKey, selection.key, selection.fallbackIndex]);

  // Escuchar visibilidad del documento para no rotar en segundo plano
  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const handleVisibilityChange = () => {
      setIsDocVisible(document.visibilityState === 'visible');
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, []);

  // Transición visual suave al cambiar la sugerencia visible (mismo patrón que OfertasBannerWidget)
  useEffect(() => {
    if (!activeKey) return undefined;
    setFadeAnim(false);
    const t = setTimeout(() => setFadeAnim(true), 45);
    return () => clearTimeout(t);
  }, [activeKey]);

  const selectByIndex = useCallback((targetIndex, isManual = false) => {
    const currentList = opportunitiesRef.current;
    if (!Array.isArray(currentList) || currentList.length === 0) return;
    if (targetIndex < 0 || targetIndex >= currentList.length) return;
    const nextOpp = currentList[targetIndex];
    setSelection({
      key: getReplenishmentKey(nextOpp),
      fallbackIndex: targetIndex
    });
    if (isManual) {
      setRotationResetToken((prev) => prev + 1);
    }
  }, []);

  const handleNext = useCallback((e) => {
    if (e) e.stopPropagation();
    const nextIdx = getNextReplenishmentIndex(activeIndex, total);
    if (nextIdx >= 0) selectByIndex(nextIdx, true);
  }, [activeIndex, total, selectByIndex]);

  const handlePrev = useCallback((e) => {
    if (e) e.stopPropagation();
    const prevIdx = getPrevReplenishmentIndex(activeIndex, total);
    if (prevIdx >= 0) selectByIndex(prevIdx, true);
  }, [activeIndex, total, selectByIndex]);

  // Rotación automática cada 15s (pausa con cursor encima / interacción, reinicia tras navegación manual).
  // No depende de la referencia del array `opportunities`: consulta `opportunitiesRef.current` al dispararse.
  useEffect(() => {
    if (!canAutoRotate || activeIndex < 0) return undefined;

    const timer = setTimeout(() => {
      const currentList = opportunitiesRef.current;
      if (!Array.isArray(currentList) || currentList.length <= 1) return;
      const currentIdx = resolveActiveReplenishmentIndex(currentList, activeKey, activeIndex);
      const nextIdx = getNextReplenishmentIndex(currentIdx, currentList.length);
      if (nextIdx >= 0 && currentList[nextIdx]) {
        setSelection({
          key: getReplenishmentKey(currentList[nextIdx]),
          fallbackIndex: nextIdx
        });
      }
    }, rotationMs);

    return () => clearTimeout(timer);
  }, [canAutoRotate, total, activeIndex, activeKey, rotationResetToken, rotationMs]);

  if (!activeOpportunity) {
    return null;
  }

  const visibleIndicatorIndices = total > 1
    ? getVisibleIndicatorIndices(total, activeIndex, MAX_VISIBLE_INDICATORS)
    : [];

  const formattedPrice = activeOpportunity.campaign?.price !== undefined && activeOpportunity.campaign?.price !== null
    ? `$${Number(activeOpportunity.campaign.price).toLocaleString('es-AR')}`
    : null;

  const displayBrand = getDisplayBrand(activeOpportunity.product);
  const productDisplayName = displayBrand
    ? `${activeOpportunity.product.name} (${displayBrand})`
    : activeOpportunity.product.name;

  const fullSummaryTitle = `Quedan ${activeOpportunity.product.stock || 0}u de ${productDisplayName} · Oferta: ${activeOpportunity.campaign.title}${formattedPrice ? ` (${formattedPrice})` : ''} con ${activeOpportunity.campaign.supplierName}`;

  // Evitar robar el foco del campo de búsqueda / lector de código de barras al presionar controles de navegación
  const preventFocusSteal = (e) => {
    e.preventDefault();
  };

  return (
    <div
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      onFocusCapture={() => setIsFocusedWithin(true)}
      onBlurCapture={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) {
          setIsFocusedWithin(false);
        }
      }}
      style={{
        margin: '0 0 10px 0',
        padding: '6px 12px 6px 14px',
        minHeight: '42px',
        backgroundColor: '#EFF6FF',
        border: '1px solid #BFDBFE',
        borderRadius: 'var(--radius-md)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '10px',
        userSelect: 'none',
        animation: 'fadeIn 0.2s ease-out'
      }}
    >
      {/* Contenido principal con transición suave */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '8px',
          minWidth: 0,
          flex: 1,
          opacity: fadeAnim ? 1 : 0.35,
          transform: fadeAnim ? 'translateX(0)' : 'translateX(5px)',
          transition: 'opacity 0.22s ease, transform 0.22s ease'
        }}
      >
        <span style={{
          backgroundColor: '#DBEAFE',
          color: '#1D4ED8',
          fontSize: '11px',
          fontWeight: 700,
          padding: '2px 6px',
          borderRadius: '4px',
          textTransform: 'uppercase',
          letterSpacing: '0.04em',
          whiteSpace: 'nowrap',
          flexShrink: 0
        }}>
          💡 Sugerencia de Reposición
        </span>
        <span
          title={fullSummaryTitle}
          style={{
            fontSize: '13px',
            color: '#1E3A8A',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            minWidth: 0
          }}
        >
          Quedan <strong>{activeOpportunity.product.stock || 0}u</strong> de <strong>{productDisplayName}</strong> · Oferta: <strong>{activeOpportunity.campaign.title}</strong>
          {formattedPrice ? ` (${formattedPrice})` : ''} con <strong>{activeOpportunity.campaign.supplierName}</strong>
        </span>
      </div>

      {/* Controles de navegación (idénticos al banner superior, adaptados al fondo celeste) + acciones */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
        {total > 1 && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            {/* Botón Anterior */}
            <button
              type="button"
              onMouseDown={preventFocusSteal}
              onClick={handlePrev}
              aria-label="Sugerencia anterior"
              title="Sugerencia anterior"
              style={{
                background: 'rgba(29, 78, 216, 0.10)',
                border: 'none',
                borderRadius: '6px',
                width: '26px',
                height: '26px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                color: '#1D4ED8',
                transition: 'all 0.15s ease',
                padding: 0
              }}
              onMouseEnter={(e) => { e.currentTarget.style.backgroundColor = 'rgba(29, 78, 216, 0.20)'; }}
              onMouseLeave={(e) => { e.currentTarget.style.backgroundColor = 'rgba(29, 78, 216, 0.10)'; }}
            >
              <ChevronLeft size={16} />
            </button>

            {/* Puntos indicadores interactivos (píldora alargada para el activo, ventana acotada si hay muchos) */}
            <div style={{ display: 'flex', gap: '4px', alignItems: 'center', padding: '0 4px' }}>
              {visibleIndicatorIndices.map((idx) => {
                const opp = opportunities[idx];
                const isActive = idx === activeIndex;
                return (
                  <button
                    key={getReplenishmentKey(opp) || idx}
                    type="button"
                    onMouseDown={preventFocusSteal}
                    onClick={(e) => {
                      e.stopPropagation();
                      selectByIndex(idx, true);
                    }}
                    aria-label={`Ir a sugerencia ${idx + 1}: ${opp?.product?.name || ''}`}
                    aria-current={isActive ? 'true' : undefined}
                    title={`Ir a sugerencia ${idx + 1}: ${opp?.product?.name || ''} — ${opp?.campaign?.title || ''}`}
                    style={{
                      width: isActive ? '16px' : '6px',
                      height: '6px',
                      padding: 0,
                      border: 'none',
                      borderRadius: '3px',
                      backgroundColor: isActive ? '#2563EB' : '#93C5FD',
                      cursor: 'pointer',
                      transition: 'all 0.25s ease',
                      flexShrink: 0
                    }}
                  />
                );
              })}
            </div>

            {/* Botón Siguiente */}
            <button
              type="button"
              onMouseDown={preventFocusSteal}
              onClick={handleNext}
              aria-label="Siguiente sugerencia"
              title="Siguiente sugerencia"
              style={{
                background: 'rgba(29, 78, 216, 0.10)',
                border: 'none',
                borderRadius: '6px',
                width: '26px',
                height: '26px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                color: '#1D4ED8',
                transition: 'all 0.15s ease',
                padding: 0
              }}
              onMouseEnter={(e) => { e.currentTarget.style.backgroundColor = 'rgba(29, 78, 216, 0.20)'; }}
              onMouseLeave={(e) => { e.currentTarget.style.backgroundColor = 'rgba(29, 78, 216, 0.10)'; }}
            >
              <ChevronRight size={16} />
            </button>

            {/* Contador de posición */}
            <span
              style={{
                fontSize: '11px',
                color: '#1E40AF',
                fontWeight: 600,
                paddingLeft: '2px',
                whiteSpace: 'nowrap',
                fontVariantNumeric: 'tabular-nums'
              }}
            >
              {activeIndex + 1}/{total}
            </span>
          </div>
        )}

        <button
          type="button"
          className="btn btn-outline"
          onMouseDown={preventFocusSteal}
          onClick={(e) => {
            e.currentTarget.blur();
            setIsFocusedWithin(false);
            if (onViewOffer) onViewOffer(activeOpportunity.campaign);
          }}
          style={{
            padding: '4px 10px',
            fontSize: '12px',
            fontWeight: 600,
            color: '#1D4ED8',
            borderColor: '#93C5FD',
            backgroundColor: '#FFFFFF',
            borderRadius: '6px',
            whiteSpace: 'nowrap'
          }}
        >
          Ver Oferta
        </button>
        <button
          type="button"
          className="btn btn-primary"
          onMouseDown={preventFocusSteal}
          onClick={(e) => {
            e.currentTarget.blur();
            setIsFocusedWithin(false);
            if (onWhatsAppClick) onWhatsAppClick(activeOpportunity.campaign);
          }}
          style={{
            padding: '4px 10px',
            fontSize: '12px',
            fontWeight: 600,
            backgroundColor: '#16A34A',
            borderColor: '#16A34A',
            color: '#FFFFFF',
            borderRadius: '6px',
            whiteSpace: 'nowrap'
          }}
        >
          Pedir WhatsApp
        </button>
        <button
          type="button"
          className="btn-icon"
          onMouseDown={preventFocusSteal}
          onClick={() => onDismiss && onDismiss(activeOpportunity.product.id)}
          title="Descartar sugerencia"
          aria-label="Descartar sugerencia"
          style={{ padding: '4px', color: '#64748B' }}
        >
          <X size={16} />
        </button>
      </div>
    </div>
  );
}
