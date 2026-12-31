// src/screens/Clientes.jsx
import React, { useState, useRef } from 'react';
import { formatProductWithBrand, getDisplayBrand } from '../utils/productIdentity';
import { Search, UserPlus, Upload, Download, DollarSign, Users, X, Edit2, Trash2, Filter, MessageCircle, Receipt } from 'lucide-react';

const formatCur = (num) => `$ ${num.toLocaleString('es-AR')}`;

const formatDate = (iso) => {
  if (!iso) return '—';
  const d = new Date(iso);
  return d.toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' });
};

const Modal = ({ title, onClose, children }) => (
  <div className="modal-overlay" onClick={onClose}>
    <div className="modal-content" onClick={e => e.stopPropagation()}>
      <div className="modal-header">
        <h3 className="modal-title">{title}</h3>
        <button onClick={onClose} className="btn-icon"><X size={20} /></button>
      </div>
      <div className="modal-body">
        {children}
      </div>
    </div>
  </div>
);

const Clientes = ({ kiosco }) => {
  const { clients, addClient, batchImportClients, updateClient, deleteClient, payDebt, caja, businessConfig, users, sales = [] } = kiosco;
  const isPro = businessConfig?.plan === 'Pro';
  
  const activeUser = caja.isOpen ? users.find(u => u.id === (caja.activeUserId || caja.openedBy)) : null;
  let userName = activeUser ? activeUser.name : (caja.activeUserName || caja.openedByName);
  if (!userName || userName === 'Sistema') {
     userName = users.find(u => u.role === 'Admin')?.name || 'Admin';
  }

  const [search, setSearch] = useState('');
  const [filterStatus, setFilterStatus] = useState('Todos'); // 'Todos' | 'Deudor' | 'Al dia'
  const [showFilters, setShowFilters] = useState(false);
  const [activeModal, setActiveModal] = useState(null);
  
  // Pagination
  const [currentPage, setCurrentPage] = useState(1);
  const ITEMS_PER_PAGE = 20;

  // Import / Export state
  const fileInputRef = useRef(null);
  const excelBusyRef = useRef(false);
  const [importPreview, setImportPreview] = useState(null);
  const [feedbackModal, setFeedbackModal] = useState(null);

  // New client state
  const [newClientName, setNewClientName] = useState('');
  const [newClientCuit, setNewClientCuit] = useState('');
  const [newClientPhone, setNewClientPhone] = useState('');

  // Edit client state
  const [editingClient, setEditingClient] = useState(null);
  const [editName, setEditName] = useState('');
  const [editCuit, setEditCuit] = useState('');
  const [editPhone, setEditPhone] = useState('');

  // Delete state
  const [clientToDelete, setClientToDelete] = useState(null);

  // Payment state
  const [selectedClientForPayment, setSelectedClientForPayment] = useState(null);
  const [paymentAmount, setPaymentAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('Efectivo');

  // Debt detail state
  const [selectedClientForDetail, setSelectedClientForDetail] = useState(null);

  // Exportar Clientes a Excel (.xlsx)
  const handleExportExcel = async () => {
    if (excelBusyRef.current) return;
    excelBusyRef.current = true;
    try {
      const commercialClients = (clients || []).filter(c => c.id !== 1);
      if (commercialClients.length === 0) {
        setFeedbackModal({
          type: 'info',
          title: 'Exportar Clientes',
          message: 'No hay clientes registrados para exportar (aparte del Consumidor Final predeterminado).'
        });
        return;
      }

      const xlsx = await import('xlsx');
      const exportData = commercialClients.map(c => ({
        'Nombre': c.name || '',
        'CUIT/DNI': c.cuit && c.cuit !== 'Consumidor Final' ? c.cuit : '',
        'Teléfono': c.phone || '',
        'Saldo Deudor': c.deuda || 0,
        'Fecha Registro': formatDate(c.createdAt)
      }));

      const worksheet = xlsx.utils.json_to_sheet(exportData);
      const workbook = xlsx.utils.book_new();
      xlsx.utils.book_append_sheet(workbook, worksheet, 'Clientes');
      xlsx.writeFile(workbook, 'Clientes_Simple_ProX.xlsx');

      setFeedbackModal({
        type: 'success',
        title: 'Exportación Exitosa',
        message: `Se exportaron ${commercialClients.length} clientes correctamente a "Clientes_Simple_ProX.xlsx".`
      });
    } catch (err) {
      console.error('Error al exportar clientes:', err);
      setFeedbackModal({
        type: 'error',
        title: 'Error de Exportación',
        message: 'Ocurrió un error al intentar generar el archivo Excel.'
      });
    } finally {
      excelBusyRef.current = false;
    }
  };

  // Cargar archivo para Importar Clientes (.xlsx, .xls, .csv)
  const handleFileUpload = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (excelBusyRef.current) {
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    excelBusyRef.current = true;

    const reader = new FileReader();
    reader.onload = async (evt) => {
      try {
        const xlsx = await import('xlsx');
        const bstr = evt.target.result;
        const workbook = xlsx.read(bstr, { type: 'binary' });
        const wsname = workbook.SheetNames[0];
        if (!wsname) throw new Error('El archivo no contiene hojas');
        const ws = workbook.Sheets[wsname];
        const data = xlsx.utils.sheet_to_json(ws, { defval: '' });

        if (!data || data.length === 0) {
          setFeedbackModal({
            type: 'error',
            title: 'Archivo Vacío',
            message: 'El archivo Excel no contiene filas con datos para importar.'
          });
          return;
        }

        const headers = Array.from(new Set(data.flatMap(row => Object.keys(row))));
        const autoMap = (possibleNames) => {
          return headers.find(h => possibleNames.some(p => h.toLowerCase().trim().includes(p.toLowerCase()))) || '';
        };

        const colName = autoMap(['nombre', 'cliente', 'razon social', 'razón social', 'contacto', 'name']);
        const colCuit = autoMap(['cuit', 'dni', 'documento', 'identificacion', 'identificación']);
        const colPhone = autoMap(['telefono', 'teléfono', 'celular', 'movil', 'móvil', 'phone', 'whatsapp', 'tel']);

        if (!colName) {
          setFeedbackModal({
            type: 'error',
            title: 'Columna Requerida No Encontrada',
            message: 'No se detectó una columna de "Nombre" en el archivo. Las columnas admitidas son: Nombre, Cliente, Razón Social o Contacto.'
          });
          return;
        }

        // Sets de clientes existentes para chequeo estricto de duplicados
        const existingNames = new Set(
          (clients || []).map(c => (c.name || '').trim().toLowerCase()).filter(Boolean)
        );
        const existingCuits = new Set(
          (clients || [])
            .map(c => (c.cuit || '').trim().toLowerCase().replace(/[^a-z0-9]/g, ''))
            .filter(c => c && c !== 'consumidorfinal' && c !== '0')
        );

        const validClients = [];
        let duplicateCount = 0;
        let invalidCount = 0;

        data.forEach(row => {
          const rawName = row[colName] != null ? String(row[colName]).trim() : '';
          if (!rawName) {
            invalidCount++;
            return;
          }

          const normName = rawName.toLowerCase();
          const rawCuit = colCuit && row[colCuit] != null ? String(row[colCuit]).trim() : '';
          const normCuit = rawCuit.toLowerCase().replace(/[^a-z0-9]/g, '');
          const isCuitValid = normCuit && normCuit !== 'consumidorfinal' && normCuit !== '0';
          const rawPhone = colPhone && row[colPhone] != null ? String(row[colPhone]).trim() : '';

          const isDuplicate = existingNames.has(normName) || (isCuitValid && existingCuits.has(normCuit));

          if (isDuplicate) {
            duplicateCount++;
          } else {
            validClients.push({
              name: rawName,
              cuit: rawCuit || 'Consumidor Final',
              phone: rawPhone
            });
            existingNames.add(normName);
            if (isCuitValid) existingCuits.add(normCuit);
          }
        });

        setImportPreview({
          fileName: file.name,
          totalRows: data.length,
          validClients,
          duplicateCount,
          invalidCount,
          detectedCols: {
            nombre: colName,
            cuit: colCuit || '(No detectada)',
            telefono: colPhone || '(No detectada)'
          }
        });
      } catch (error) {
        console.error('Error al leer Excel de clientes:', error);
        setFeedbackModal({
          type: 'error',
          title: 'Error de Lectura',
          message: 'No se pudo leer el archivo. Asegúrate de que sea un archivo Excel (.xlsx, .xls) o CSV válido.'
        });
      } finally {
        excelBusyRef.current = false;
        if (fileInputRef.current) fileInputRef.current.value = '';
      }
    };
    reader.onerror = () => {
      excelBusyRef.current = false;
      setFeedbackModal({
        type: 'error',
        title: 'Error de Lectura',
        message: 'No se pudo leer el archivo. Asegúrate de que sea un archivo Excel (.xlsx, .xls) o CSV válido.'
      });
      if (fileInputRef.current) fileInputRef.current.value = '';
    };
    reader.readAsBinaryString(file);
  };

  // Confirmar Importación de Clientes
  const handleConfirmImport = () => {
    if (!importPreview || importPreview.validClients.length === 0) {
      setImportPreview(null);
      return;
    }

    const { validClients, duplicateCount, invalidCount } = importPreview;
    const countAdded = batchImportClients ? batchImportClients(validClients) : validClients.length;

    setImportPreview(null);
    setFeedbackModal({
      type: 'success',
      title: 'Importación Completada',
      message: `Se importaron con éxito ${countAdded} clientes nuevos (${duplicateCount} duplicados omitidos, ${invalidCount} filas sin nombre omitidas).`
    });
  };

  const handleRegisterClient = () => {
    if (!newClientName) return;
    addClient({ name: newClientName, cuit: newClientCuit || 'Consumidor Final', phone: newClientPhone || '' });
    setActiveModal(null);
    setNewClientName('');
    setNewClientCuit('');
    setNewClientPhone('');
  };

  const openEdit = (client) => {
    setEditingClient(client);
    setEditName(client.name);
    setEditCuit(client.cuit || '');
    setEditPhone(client.phone || '');
    setActiveModal('editClient');
  };

  const handleEditClient = () => {
    if (!editName.trim() || !editingClient) return;
    updateClient(editingClient.id, { name: editName.trim(), cuit: editCuit.trim() || 'Consumidor Final', phone: editPhone.trim() || '' });
    setActiveModal(null);
    setEditingClient(null);
  };

  const openDelete = (client) => {
    if (!client) return;

    if (client.id === 1) {
      setFeedbackModal({
        type: 'error',
        title: 'Acción No Permitida',
        message: 'No es posible eliminar el cliente de sistema "Consumidor Final".'
      });
      return;
    }

    if ((client.deuda || 0) > 0) {
      setFeedbackModal({
        type: 'error',
        title: 'Cliente con Deuda Pendiente',
        message: `No es posible eliminar a "${client.name}" porque tiene una deuda activa de $${(client.deuda || 0).toLocaleString('es-AR')}. Primero debe registrar el cobro y regularizar su cuenta corriente.`
      });
      return;
    }

    const clientSalesCount = (sales || []).filter(s => s.clientId === client.id || (s.client && client.name && s.client.trim().toLowerCase() === client.name.trim().toLowerCase())).length;
    if (clientSalesCount > 0) {
      setFeedbackModal({
        type: 'error',
        title: 'Cliente con Historial de Ventas',
        message: `No es posible eliminar a "${client.name}" porque posee ${clientSalesCount} venta(s) histórica(s) asociada(s). Para proteger la integridad financiera y los comprobantes contables, este cliente no puede eliminarse.`
      });
      return;
    }

    setClientToDelete(client);
    setActiveModal('deleteClient');
  };

  const handleDeleteClient = () => {
    if (!clientToDelete) return;
    const res = deleteClient(clientToDelete.id);
    setActiveModal(null);
    setClientToDelete(null);

    if (res && !res.success) {
      setFeedbackModal({
        type: 'error',
        title: 'Eliminación Rechazada',
        message: res.message
      });
    }
  };

  const handleRegisterPayment = () => {
    if (!selectedClientForPayment) return;
    const amount = parseFloat(paymentAmount);
    if (isNaN(amount) || amount <= 0) return;
    payDebt(selectedClientForPayment.id, amount, selectedClientForPayment.name, paymentMethod, userName);
    setActiveModal(null);
    setSelectedClientForPayment(null);
    setPaymentAmount('');
    setPaymentMethod('Efectivo');
  };

  const displayClients = clients.filter(c => c.id !== 1).filter(c => {
    const matchSearch = c.name.toLowerCase().includes(search.toLowerCase()) || (c.cuit && c.cuit.includes(search));
    const matchStatus = filterStatus === 'Todos' || 
                       (filterStatus === 'Deudor' && c.deuda > 0) || 
                       (filterStatus === 'Al dia' && (!c.deuda || c.deuda <= 0));
    return matchSearch && matchStatus;
  });

  const totalPages = Math.max(1, Math.ceil(displayClients.length / ITEMS_PER_PAGE));
  const currentPageSafe = Math.min(currentPage, totalPages);
  const startIdx = (currentPageSafe - 1) * ITEMS_PER_PAGE;
  const paginatedClients = displayClients.slice(startIdx, startIdx + ITEMS_PER_PAGE);

  const clientFiadoSales = selectedClientForPayment 
    ? sales.filter(s => s.clientId === selectedClientForPayment.id && s.method === 'Fiado')
    : [];

  const clientDetailFiadoSales = selectedClientForDetail
    ? sales
        .filter(s => (s.clientId === selectedClientForDetail.id || (s.client && selectedClientForDetail.name && s.client.toLowerCase() === selectedClientForDetail.name.toLowerCase())) && s.method === 'Fiado')
        .sort((a, b) => new Date(b.date) - new Date(a.date))
    : [];

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h1>Clientes</h1>
          <p className="page-subtitle">Gestiona tus clientes y sus cuentas corrientes</p>
        </div>
        <div className="page-actions">
          <input
            type="file"
            ref={fileInputRef}
            style={{ display: 'none' }}
            accept=".xlsx, .xls, .csv"
            onChange={handleFileUpload}
          />
          <button
            className="btn btn-outline"
            style={{ display: 'flex', gap: '8px' }}
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload size={16} /> Importar
          </button>
          <button
            className="btn btn-outline"
            style={{ display: 'flex', gap: '8px' }}
            onClick={handleExportExcel}
          >
            <Download size={16} /> Exportar
          </button>
          <button className="btn btn-primary" onClick={() => setActiveModal('newClient')}>
            <UserPlus size={16} /> Nuevo Cliente
          </button>
        </div>
      </div>

      <div className="controls-bar" style={{ display: 'flex', gap: '16px', alignItems: 'center' }}>
        <div className="input-group" style={{ flex: 1, marginBottom: 0 }}>
          <Search className="search-icon" size={18} />
          <input
            type="text"
            placeholder="Buscar por nombre o CUIT..."
            className="input"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {search && <button className="search-clear" onClick={() => setSearch('')}><X size={16} /></button>}
        </div>
        
        <div style={{ position: 'relative' }}>
          <button className={`btn ${showFilters ? 'btn-primary' : 'btn-outline'}`} onClick={() => setShowFilters(!showFilters)}>
            <Filter size={16} /> Filtros {filterStatus !== 'Todos' && '●'}
          </button>

          {showFilters && (
            <div className="card" style={{ position: 'absolute', top: '100%', right: 0, zIndex: 10, marginTop: '8px', width: '250px', padding: '16px', boxShadow: '0 4px 12px rgba(0,0,0,0.1)', borderRadius: '20px' }}>
              <div style={{ marginBottom: '12px' }}>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '6px' }}>Estado del cliente</label>
                <select 
                  className="input" 
                  value={filterStatus}
                  onChange={e => { setFilterStatus(e.target.value); setCurrentPage(1); }}
                >
                  <option value="Todos">Todos los estados</option>
                  <option value="Deudor">Con deuda</option>
                  <option value="Al dia">Al día</option>
                </select>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="card table-card" style={{ paddingBottom: '40px' }}>
        <div className="card-header">
          <h2 className="card-title">Lista de Clientes</h2>
          <p className="card-subtitle">Lista de todos los clientes registrados</p>
        </div>

        {displayClients.length === 0 ? (
          <div className="empty-state">
            <Users size={48} className="empty-icon" />
            <h3 className="empty-title">No hay clientes</h3>
            <p className="empty-message">No se encontraron clientes que coincidan con la búsqueda.</p>
            {clients.length <= 1 && (
              <button className="btn btn-primary" style={{ padding: '10px 24px', marginTop: '16px' }} onClick={() => setActiveModal('newClient')}>
                <UserPlus size={18} /> Registrar primer cliente
              </button>
            )}
          </div>
        ) : (
          <div className="table-wrapper">
            <table className="table">
              <thead>
                <tr>
                  <th>Nombre</th>
                  <th>CUIT / DNI</th>
                  <th>Registrado</th>
                  <th>Estado</th>
                  <th style={{ textAlign: 'right' }}>Deuda</th>
                  <th style={{ textAlign: 'center' }}>Acciones</th>
                </tr>
              </thead>
              <tbody>
                {paginatedClients.map(c => (
                  <tr key={c.id}>
                    <td style={{ fontWeight: 500 }}>{c.name}</td>
                    <td style={{ color: 'var(--color-text-muted)' }}>{c.cuit}</td>
                    <td style={{ color: 'var(--color-text-muted)', fontSize: '13px' }}>{formatDate(c.createdAt)}</td>
                    <td>
                      {c.deuda > 0 ? (
                        <span style={{ backgroundColor: 'rgba(234, 67, 53, 0.1)', color: 'var(--color-danger)', padding: '4px 8px', borderRadius: '4px', fontSize: '13px', fontWeight: 600 }}>Deudor</span>
                      ) : (
                        <span style={{ backgroundColor: 'rgba(52, 168, 83, 0.1)', color: 'var(--color-success)', padding: '4px 8px', borderRadius: '4px', fontSize: '13px', fontWeight: 600 }}>Al día</span>
                      )}
                    </td>
                    <td 
                      style={{ 
                        textAlign: 'right', 
                        fontWeight: 600, 
                        color: c.deuda > 0 ? 'var(--color-danger)' : 'var(--color-text)',
                        cursor: c.deuda > 0 ? 'pointer' : 'default'
                      }}
                      onClick={() => {
                        if (c.deuda > 0) {
                          setSelectedClientForDetail(c);
                          setActiveModal('debtDetail');
                        }
                      }}
                      title={c.deuda > 0 ? "Ver detalle de fiado" : ""}
                    >
                      {formatCur(c.deuda || 0)}
                    </td>
                    <td style={{ textAlign: 'center' }}>
                      <div style={{ display: 'flex', gap: '8px', alignItems: 'center', justifyContent: 'center' }}>
                        {/* Ver detalle de fiado — disponible en cada cliente deudor */}
                        {c.deuda > 0 && (
                          <button
                            className="btn-icon"
                            title="Ver detalle de lo que debe"
                            onClick={() => { setSelectedClientForDetail(c); setActiveModal('debtDetail'); }}
                            style={{ padding: '6px', backgroundColor: 'rgba(234, 67, 53, 0.1)', color: 'var(--color-danger)', borderRadius: '6px' }}
                          >
                            <Receipt size={15} />
                          </button>
                        )}

                        {/* WhatsApp */}
                        {c.phone && (
                          <button
                            className="btn-icon"
                            title="Enviar WhatsApp"
                            onClick={() => window.open(`https://api.whatsapp.com/send?phone=${c.phone.replace(/[^0-9]/g, '')}`, '_blank')}
                            style={{ padding: '6px', backgroundColor: 'rgba(37, 211, 102, 0.1)', color: '#25D366', borderRadius: '6px' }}
                          >
                            <MessageCircle size={15} />
                          </button>
                        )}
                        {/* Editar — disponible en todos los planes */}
                        <button
                          className="btn-icon text-primary"
                          title="Editar cliente"
                          onClick={() => openEdit(c)}
                          style={{ padding: '6px', backgroundColor: 'rgba(66, 133, 244, 0.1)', borderRadius: '6px' }}
                        >
                          <Edit2 size={15} />
                        </button>

                        {/* Eliminar — disponible en todos los planes salvo Consumidor Final */}
                        {c.id !== 1 && (
                          <button
                            className="btn-icon text-danger"
                            title={c.deuda > 0 ? "Cliente con saldo deudor pendiente" : "Eliminar cliente"}
                            onClick={() => openDelete(c)}
                            style={{ 
                              padding: '6px', 
                              backgroundColor: c.deuda > 0 ? 'rgba(234, 67, 53, 0.05)' : 'rgba(234, 67, 53, 0.1)', 
                              borderRadius: '6px',
                              opacity: c.deuda > 0 ? 0.7 : 1
                            }}
                          >
                            <Trash2 size={15} />
                          </button>
                        )}

                        {/* Saldar — disponible en ambos planes si el cliente registra deuda */}
                        <button
                          className="btn btn-outline"
                          style={{ padding: '5px 10px', fontSize: '13px', opacity: c.deuda > 0 ? 1 : 0.4 }}
                          disabled={!c.deuda || c.deuda <= 0}
                          title={c.deuda > 0 ? "Registrar cobro de deuda" : "Sin deuda pendiente"}
                          onClick={() => { setSelectedClientForPayment(c); setActiveModal('payDebt'); }}
                        >
                          <DollarSign size={14} /> Saldar
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            
            {totalPages > 1 && (
              <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '16px', marginTop: '16px', padding: '16px', borderTop: '1px solid var(--color-border)' }}>
                <button className="btn btn-outline" disabled={currentPageSafe === 1} onClick={() => setCurrentPage(prev => Math.max(1, prev - 1))}>
                   Anterior
                </button>
                <span style={{ fontSize: '14px', fontWeight: 600, color: 'var(--color-text)' }}>
                  Página {currentPageSafe} de {totalPages}
                </span>
                <button className="btn btn-outline" disabled={currentPageSafe === totalPages} onClick={() => setCurrentPage(prev => Math.min(totalPages, prev + 1))}>
                  Siguiente
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Modal: Nuevo cliente */}
      {activeModal === 'newClient' && (
        <Modal title="Nuevo Cliente" onClose={() => setActiveModal(null)}>
          <div className="input-group" style={{ marginBottom: '12px' }}>
            <div style={{ marginBottom: '8px', fontSize: '14px', fontWeight: 600 }}>Nombre / Razón Social:</div>
            <input
              type="text"
              className="input"
              placeholder="Nombre completo"
              value={newClientName}
              onChange={e => setNewClientName(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') handleRegisterClient(); }}
              autoFocus
            />
          </div>
          <div className="input-group" style={{ marginBottom: '16px' }}>
            <div style={{ marginBottom: '8px', fontSize: '14px', fontWeight: 600 }}>CUIT (Opcional):</div>
            <input
              type="text"
              className="input"
              placeholder="Ej: 20-12345678-9"
              value={newClientCuit}
              onChange={e => setNewClientCuit(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') handleRegisterClient(); }}
            />
          </div>
          <div className="input-group" style={{ marginBottom: '16px' }}>
            <div style={{ marginBottom: '8px', fontSize: '14px', fontWeight: 600 }}>WhatsApp (Opcional):</div>
            <input
              type="text"
              className="input"
              placeholder="Ej: 5491122334455"
              value={newClientPhone}
              onChange={e => setNewClientPhone(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') handleRegisterClient(); }}
            />
          </div>
          <button className="btn btn-primary" style={{ width: '100%' }} onClick={handleRegisterClient}>
            Registrar Cliente
          </button>
        </Modal>
      )}

      {/* Modal: Editar cliente */}
      {activeModal === 'editClient' && editingClient && (
        <Modal title="Editar Cliente" onClose={() => { setActiveModal(null); setEditingClient(null); }}>
          <div className="input-group" style={{ marginBottom: '12px' }}>
            <div style={{ marginBottom: '8px', fontSize: '14px', fontWeight: 600 }}>Nombre / Razón Social:</div>
            <input
              type="text"
              className="input"
              placeholder="Nombre completo"
              value={editName}
              onChange={e => setEditName(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') handleEditClient(); }}
              autoFocus
            />
          </div>
          <div className="input-group" style={{ marginBottom: '24px' }}>
            <div style={{ marginBottom: '8px', fontSize: '14px', fontWeight: 600 }}>CUIT / DNI:</div>
            <input
              type="text"
              className="input"
              placeholder="Ej: 20-12345678-9"
              value={editCuit}
              onChange={e => setEditCuit(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') handleEditClient(); }}
            />
          </div>
          <div className="input-group" style={{ marginBottom: '24px' }}>
            <div style={{ marginBottom: '8px', fontSize: '14px', fontWeight: 600 }}>WhatsApp (Opcional):</div>
            <input
              type="text"
              className="input"
              placeholder="Ej: 5491122334455"
              value={editPhone}
              onChange={e => setEditPhone(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') handleEditClient(); }}
            />
          </div>
          <div style={{ display: 'flex', gap: '12px' }}>
            <button className="btn btn-outline" style={{ flex: 1 }} onClick={() => { setActiveModal(null); setEditingClient(null); }}>
              Cancelar
            </button>
            <button className="btn btn-primary" style={{ flex: 1 }} onClick={handleEditClient}>
              Guardar Cambios
            </button>
          </div>
        </Modal>
      )}

      {/* Modal: Confirmar eliminación */}
      {activeModal === 'deleteClient' && clientToDelete && (
        <div className="modal-overlay" onClick={() => { setActiveModal(null); setClientToDelete(null); }} style={{ zIndex: 1100, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div className="modal-content" onClick={e => e.stopPropagation()} style={{ width: '400px', backgroundColor: '#fff', borderRadius: '16px', boxShadow: '0 10px 25px rgba(0,0,0,0.1)', padding: '28px', animation: 'scaleIn 0.2s ease-out' }}>
            <div style={{ textAlign: 'center', marginBottom: '24px' }}>
              <div style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: '56px', height: '56px', borderRadius: '50%', backgroundColor: 'rgba(234, 67, 53, 0.1)', marginBottom: '16px' }}>
                <Trash2 size={28} color="var(--color-danger)" />
              </div>
              <h3 style={{ fontSize: '20px', fontWeight: 700, margin: '0 0 8px 0', color: '#1a1f36' }}>¿Eliminar cliente?</h3>
              <p style={{ color: 'var(--color-text-muted)', fontSize: '15px', lineHeight: '1.5', margin: 0 }}>
                Estás a punto de eliminar a <strong>{clientToDelete.name}</strong>. Este cliente no registra deuda pendiente ni ventas asociadas. Esta acción no se puede deshacer.
              </p>
            </div>
            <div style={{ display: 'flex', gap: '12px' }}>
              <button className="btn btn-outline" style={{ flex: 1, padding: '12px', borderRadius: '8px', fontWeight: 600 }} onClick={() => { setActiveModal(null); setClientToDelete(null); }}>
                Cancelar
              </button>
              <button className="btn btn-primary" style={{ flex: 1, padding: '12px', borderRadius: '8px', fontWeight: 600, backgroundColor: 'var(--color-danger)', border: 'none' }} onClick={handleDeleteClient}>
                Sí, eliminar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Saldar deuda (solo Pro) */}
      {activeModal === 'payDebt' && selectedClientForPayment && (
        <Modal title="Registrar Cobro de Deuda" onClose={() => { setActiveModal(null); setSelectedClientForPayment(null); setPaymentAmount(''); }}>
          <div style={{ marginBottom: '20px', backgroundColor: '#f8f9fa', padding: '16px', borderRadius: '8px', border: '1px solid var(--color-border)' }}>
            <div style={{ fontSize: '14px', color: 'var(--color-text-muted)' }}>Cliente</div>
            <div style={{ fontSize: '16px', fontWeight: 600, marginBottom: '8px' }}>{selectedClientForPayment.name}</div>
            <div style={{ fontSize: '14px', color: 'var(--color-text-muted)' }}>Deuda Total Activa</div>
            <div style={{ fontSize: '20px', fontWeight: 700, color: 'var(--color-danger)' }}>{formatCur(selectedClientForPayment.deuda)}</div>
          </div>

          <div style={{ marginBottom: '20px' }}>
            <h4 style={{ margin: '0 0 10px 0', fontSize: '13px', fontWeight: 700, color: '#1a1f36', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Compras al Fiado</h4>
            {clientFiadoSales.length === 0 ? (
              <div style={{ fontSize: '13px', color: 'var(--color-text-muted)', fontStyle: 'italic', padding: '8px', backgroundColor: '#f8f9fa', borderRadius: '8px', textAlign: 'center' }}>
                No se registraron compras recientes al fiado.
              </div>
            ) : (
              <div style={{ maxHeight: '150px', overflowY: 'auto', border: '1px solid var(--color-border)', borderRadius: '8px', backgroundColor: '#fff' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
                  <thead>
                    <tr style={{ backgroundColor: '#f8f9fa', borderBottom: '1px solid var(--color-border)', textAlign: 'left' }}>
                      <th style={{ padding: '6px 10px', fontWeight: 600 }}>Fecha / Hora</th>
                      <th style={{ padding: '6px 10px', fontWeight: 600 }}>Detalle</th>
                      <th style={{ padding: '6px 10px', fontWeight: 600, textAlign: 'right' }}>Monto</th>
                    </tr>
                  </thead>
                  <tbody>
                    {clientFiadoSales.map(sale => {
                      const saleDate = new Date(sale.date);
                      const formattedDate = saleDate.toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' });
                      const formattedTime = saleDate.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
                      const itemsSummary = sale.items?.map(it => `${it.qty}x ${formatProductWithBrand(it)}`).join(', ') || 'Sin productos';

                      return (
                        <tr key={sale.id} style={{ borderBottom: '1px solid var(--color-border)' }}>
                          <td style={{ padding: '6px 10px', whiteSpace: 'nowrap' }}>
                            <div>{formattedDate}</div>
                            <div style={{ fontSize: '10px', color: 'var(--color-text-muted)' }}>{formattedTime} hs</div>
                          </td>
                          <td style={{ padding: '6px 10px', color: 'var(--color-text-muted)', maxWidth: '160px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={itemsSummary}>
                            {itemsSummary}
                          </td>
                          <td style={{ padding: '6px 10px', fontWeight: 600, textAlign: 'right', color: 'var(--color-danger)' }}>
                            {formatCur(sale.total)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
          <div className="input-group" style={{ marginBottom: '16px' }}>
            <div style={{ marginBottom: '8px', fontSize: '14px', fontWeight: 600 }}>Monto que abona:</div>
            <input
              type="number"
              className="input"
              placeholder="Ej: 5000"
              value={paymentAmount}
              onChange={e => setPaymentAmount(e.target.value)}
              autoFocus
            />
          </div>
          <div className="input-group" style={{ marginBottom: '16px' }}>
            <div style={{ marginBottom: '8px', fontSize: '14px', fontWeight: 600 }}>Método de Pago:</div>
            <select
              className="input"
              value={paymentMethod}
              onChange={e => setPaymentMethod(e.target.value)}
            >
              <option value="Efectivo">Efectivo</option>
              <option value="Transferencia">Transferencia</option>
              <option value="Tarjeta">Tarjeta</option>
              <option value="Cuenta Corriente">Cuenta Corriente</option>
              <option value="Cheque">Cheque</option>
            </select>
          </div>
          <p style={{ fontSize: '13px', color: 'var(--color-text-muted)', marginBottom: '24px' }}>
            Este monto se descontará de la deuda del cliente y <b>{caja.isOpen ? (paymentMethod === 'Efectivo' ? 'se sumará al efectivo en la Caja activa automáticamente' : 'se registrará en los movimientos manuales de la caja') : 'NO se puede sumar a la Caja porque está cerrada'}</b>.
          </p>
          <button
            className="btn btn-primary"
            style={{ width: '100%' }}
            onClick={handleRegisterPayment}
            disabled={!caja.isOpen || !paymentAmount}
          >
            {caja.isOpen ? 'Registrar Pago' : 'Debes abrir la caja primero'}
          </button>
        </Modal>
      )}

      {/* Modal: Detalle de deuda y compras al fiado */}
      {activeModal === 'debtDetail' && selectedClientForDetail && (
        <Modal 
          title="Detalle de Deuda y Compras al Fiado" 
          onClose={() => { setActiveModal(null); setSelectedClientForDetail(null); }}
        >
          <div style={{ marginBottom: '16px', backgroundColor: '#f8f9fa', padding: '16px', borderRadius: '12px', border: '1px solid var(--color-border)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
              <div>
                <span style={{ fontSize: '13px', color: 'var(--color-text-muted)' }}>Cliente: </span>
                <strong style={{ fontSize: '16px', color: '#1a1f36' }}>{selectedClientForDetail.name}</strong>
              </div>
              {selectedClientForDetail.cuit && (
                <span style={{ fontSize: '13px', color: 'var(--color-text-muted)' }}>
                  CUIT/DNI: <strong>{selectedClientForDetail.cuit}</strong>
                </span>
              )}
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: '8px', borderTop: '1px dashed var(--color-border)' }}>
              <div>
                <div style={{ fontSize: '12px', color: 'var(--color-text-muted)', textTransform: 'uppercase', fontWeight: 600 }}>Deuda Total Activa:</div>
                <div style={{ fontSize: '22px', fontWeight: 800, color: 'var(--color-danger)' }}>
                  {formatCur(selectedClientForDetail.deuda || 0)}
                </div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <span style={{ fontSize: '12px', backgroundColor: 'rgba(234, 67, 53, 0.1)', color: 'var(--color-danger)', padding: '4px 10px', borderRadius: '12px', fontWeight: 700 }}>
                  {clientDetailFiadoSales.length} {clientDetailFiadoSales.length === 1 ? 'ticket fiado registrado' : 'tickets fiados registrados'}
                </span>
              </div>
            </div>
          </div>

          <div style={{ marginBottom: '20px' }}>
            <h4 style={{ margin: '0 0 12px 0', fontSize: '13px', fontWeight: 700, color: '#1a1f36', textTransform: 'uppercase', letterSpacing: '0.5px', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <Receipt size={15} /> Historial de Compras al Fiado
            </h4>
            
            {clientDetailFiadoSales.length === 0 ? (
              <div style={{ padding: '24px', backgroundColor: '#f8f9fa', borderRadius: '12px', border: '1px dashed var(--color-border)', textAlign: 'center' }}>
                <p style={{ margin: '0 0 6px 0', fontWeight: 600, color: '#1a1f36' }}>No hay registros detallados de tickets al fiado</p>
                <p style={{ margin: 0, fontSize: '13px', color: 'var(--color-text-muted)' }}>
                  La deuda de {formatCur(selectedClientForDetail.deuda)} se encuentra asentada en la cuenta corriente del cliente.
                </p>
              </div>
            ) : (
              <div style={{ maxHeight: '360px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '12px', paddingRight: '4px' }}>
                {clientDetailFiadoSales.map(sale => {
                  const saleDate = new Date(sale.date);
                  const formattedDate = saleDate.toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' });
                  const formattedTime = saleDate.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });

                  return (
                    <div 
                      key={sale.id} 
                      style={{ 
                        backgroundColor: '#fff', 
                        border: '1px solid var(--color-border)', 
                        borderRadius: '10px', 
                        padding: '14px',
                        boxShadow: '0 2px 6px rgba(0,0,0,0.03)'
                      }}
                    >
                      {/* Cabecera del ticket fiado con fecha, hora y total */}
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '10px', paddingBottom: '8px', borderBottom: '1px solid #f1f3f5' }}>
                        <div>
                          <div style={{ fontWeight: 700, fontSize: '14px', color: '#1a1f36' }}>
                            📅 {formattedDate} — ⏰ {formattedTime} hs
                          </div>
                          <div style={{ fontSize: '12px', color: 'var(--color-text-muted)', marginTop: '2px' }}>
                            Ticket Nº {sale.id} {sale.sellerName ? `• Atendió: ${sale.sellerName}` : ''}
                          </div>
                        </div>
                        <div style={{ textAlign: 'right' }}>
                          <div style={{ fontSize: '11px', color: 'var(--color-text-muted)', textTransform: 'uppercase', fontWeight: 600 }}>Total Ticket</div>
                          <span style={{ fontSize: '16px', fontWeight: 800, color: 'var(--color-danger)' }}>
                            {formatCur(sale.total)}
                          </span>
                        </div>
                      </div>

                      {/* Desglose de productos comprados */}
                      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
                        <thead>
                          <tr style={{ color: 'var(--color-text-muted)', borderBottom: '1px dashed var(--color-border)', textAlign: 'left', fontSize: '11px', textTransform: 'uppercase' }}>
                            <th style={{ padding: '4px 6px' }}>Cant.</th>
                            <th style={{ padding: '4px 6px' }}>Producto</th>
                            <th style={{ padding: '4px 6px', textAlign: 'right' }}>Precio Unit.</th>
                            <th style={{ padding: '4px 6px', textAlign: 'right' }}>Subtotal</th>
                          </tr>
                        </thead>
                        <tbody>
                          {(sale.items && sale.items.length > 0) ? (
                            sale.items.map((it, idx) => (
                              <tr key={idx} style={{ borderBottom: '1px solid #f9fafb' }}>
                                <td style={{ padding: '6px', fontWeight: 700, color: 'var(--color-primary)', width: '50px' }}>
                                  {it.qty}x
                                </td>
                                <td style={{ padding: '6px', fontWeight: 500, color: '#1a1f36' }}>
                                  <div>{it.name}</div>
                                  {getDisplayBrand(it) && (
                                    <div style={{ fontSize: '11px', color: 'var(--color-text-muted)', fontWeight: 400 }}>{getDisplayBrand(it)}</div>
                                  )}
                                </td>
                                <td style={{ padding: '6px', textAlign: 'right', color: 'var(--color-text-muted)', width: '90px' }}>
                                  {formatCur(it.price || 0)}
                                </td>
                                <td style={{ padding: '6px', textAlign: 'right', fontWeight: 600, width: '100px' }}>
                                  {formatCur(it.lineTotal || ((it.price || 0) * (it.qty || 1)))}
                                </td>
                              </tr>
                            ))
                          ) : (
                            <tr>
                              <td colSpan="4" style={{ padding: '8px', textAlign: 'center', color: 'var(--color-text-muted)', fontStyle: 'italic' }}>
                                Sin detalle de productos
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div style={{ display: 'flex', gap: '12px', justifyContent: 'flex-end', paddingTop: '12px', borderTop: '1px solid var(--color-border)' }}>
            <button 
              className="btn btn-outline" 
              onClick={() => { setActiveModal(null); setSelectedClientForDetail(null); }}
            >
              Cerrar
            </button>
            {selectedClientForDetail?.deuda > 0 && (
              <button 
                className="btn btn-primary"
                onClick={() => {
                  const client = selectedClientForDetail;
                  setActiveModal('payDebt');
                  setSelectedClientForPayment(client);
                  setSelectedClientForDetail(null);
                }}
              >
                <DollarSign size={15} /> Registrar Cobro / Saldar
              </button>
            )}
          </div>
        </Modal>
      )}

      {/* Modal de Vista Previa de Importación de Clientes */}
      {importPreview && (
        <Modal title="Vista Previa de Importación de Clientes" onClose={() => setImportPreview(null)}>
          <div style={{ padding: '4px' }}>
            <p style={{ margin: '0 0 16px 0', color: 'var(--color-text-muted)', fontSize: '14px' }}>
              Archivo: <strong>{importPreview.fileName}</strong> ({importPreview.totalRows} filas detectadas)
            </p>

            <div style={{ backgroundColor: '#f8f9fa', borderRadius: '12px', padding: '16px', marginBottom: '16px' }}>
              <div style={{ fontSize: '12px', fontWeight: 700, color: '#495057', marginBottom: '8px', textTransform: 'uppercase' }}>
                Columnas Mapeadas
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px', fontSize: '13px' }}>
                <div><strong>Nombre:</strong> {importPreview.detectedCols.nombre}</div>
                <div><strong>CUIT/DNI:</strong> {importPreview.detectedCols.cuit}</div>
                <div><strong>Teléfono:</strong> {importPreview.detectedCols.telefono}</div>
              </div>
            </div>

            <div style={{ backgroundColor: '#f8f9fa', borderRadius: '12px', padding: '16px', marginBottom: '20px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px' }}>
                <span style={{ fontWeight: 600, color: '#1a1f36', fontSize: '14px' }}>Clientes Nuevos a Importar:</span>
                <span style={{ fontWeight: 700, color: '#34a853', fontSize: '15px' }}>{importPreview.validClients.length}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px' }}>
                <span style={{ fontWeight: 600, color: '#1a1f36', fontSize: '14px' }}>Clientes Duplicados (se omitirán):</span>
                <span style={{ fontWeight: 700, color: '#fabb05', fontSize: '15px' }}>{importPreview.duplicateCount}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ fontWeight: 600, color: '#1a1f36', fontSize: '14px' }}>Filas Inválidas (sin nombre, se omitirán):</span>
                <span style={{ fontWeight: 700, color: '#ea4335', fontSize: '15px' }}>{importPreview.invalidCount}</span>
              </div>
            </div>

            {importPreview.validClients.length > 0 ? (
              <div style={{ marginBottom: '20px' }}>
                <div style={{ fontSize: '12px', fontWeight: 700, color: '#495057', marginBottom: '8px', textTransform: 'uppercase' }}>
                  Vista previa de clientes a agregar:
                </div>
                <div style={{ maxHeight: '140px', overflowY: 'auto', border: '1px solid var(--color-border)', borderRadius: '8px' }}>
                  <table style={{ width: '100%', fontSize: '12px', borderCollapse: 'collapse' }}>
                    <thead>
                      <tr style={{ background: '#f1f3f5', textAlign: 'left' }}>
                        <th style={{ padding: '6px 10px' }}>Nombre</th>
                        <th style={{ padding: '6px 10px' }}>CUIT / DNI</th>
                        <th style={{ padding: '6px 10px' }}>Teléfono</th>
                      </tr>
                    </thead>
                    <tbody>
                      {importPreview.validClients.slice(0, 5).map((vc, idx) => (
                        <tr key={idx} style={{ borderBottom: '1px solid #eee' }}>
                          <td style={{ padding: '6px 10px', fontWeight: 600 }}>{vc.name}</td>
                          <td style={{ padding: '6px 10px', color: 'var(--color-text-muted)' }}>{vc.cuit}</td>
                          <td style={{ padding: '6px 10px', color: 'var(--color-text-muted)' }}>{vc.phone || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {importPreview.validClients.length > 5 && (
                  <div style={{ fontSize: '11px', color: 'var(--color-text-muted)', marginTop: '4px', textAlign: 'right' }}>
                    Mostrando 5 de {importPreview.validClients.length} clientes nuevos
                  </div>
                )}
              </div>
            ) : (
              <div style={{ textAlign: 'center', padding: '12px', backgroundColor: '#fff3cd', color: '#856404', borderRadius: '8px', marginBottom: '20px', fontSize: '14px' }}>
                No se encontraron clientes nuevos válidos para incorporar.
              </div>
            )}

            <div style={{ display: 'flex', gap: '12px', justifyContent: 'flex-end' }}>
              <button className="btn btn-outline" onClick={() => setImportPreview(null)}>
                Cancelar
              </button>
              <button
                className="btn btn-primary"
                disabled={importPreview.validClients.length === 0}
                onClick={handleConfirmImport}
              >
                Confirmar Importación ({importPreview.validClients.length})
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Modal de Notificación / Alerta */}
      {feedbackModal && (
        <Modal title={feedbackModal.title} onClose={() => setFeedbackModal(null)}>
          <div style={{ padding: '8px 0', textAlign: 'center' }}>
            <p style={{ fontSize: '15px', color: 'var(--color-text)', lineHeight: '1.5', margin: '0 0 20px 0' }}>
              {feedbackModal.message}
            </p>
            <div style={{ display: 'flex', justifyContent: 'center' }}>
              <button className="btn btn-primary" style={{ padding: '8px 28px' }} onClick={() => setFeedbackModal(null)}>
                Entendido
              </button>
            </div>
          </div>
        </Modal>
      )}

    </div>
  );
};

export default React.memo(Clientes);
