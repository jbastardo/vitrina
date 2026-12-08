import { useEffect, useState, useMemo, type FormEvent } from 'react';
import { 
  Package, 
  Search, 
  AlertCircle, 
  CheckCircle2, 
  Store, 
  Download, 
  Users, 
  Flame, 
  ArrowUp, 
  ArrowDown,
  RotateCcw,
  Clock,
  AlertTriangle,
  LogOut,
  ShieldCheck,
  KeyRound,
  X
} from 'lucide-react';
import { api, type Product, VENDORS } from './OdooAPI';
import './index.css';

function VitrinaDashboard({ userEmail, onLogout, onOpenPasswordModal }: { userEmail: string; onLogout: () => void; onOpenPasswordModal: () => void }) {
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  
  // Filters
  const [filterStatus, setFilterStatus] = useState<'ALL' | 'EXHIBITED' | 'MISSING'>('ALL');
  const [filterBrand, setFilterBrand] = useState('ALL');
  const [filterCategory, setFilterCategory] = useState('ALL');
  const [filterVendor, setFilterVendor] = useState('ALL');
  const [filterESL, setFilterESL] = useState('ALL');
  const [filterHotZone, setFilterHotZone] = useState('ALL');
  const [filterPermanence, setFilterPermanence] = useState<'ALL' | 'CRITICAL' | 'WARNING' | 'RECENT' | 'SERIAL' | 'NON_SERIAL'>('ALL');
  const [hotZoneCriteria, setHotZoneCriteria] = useState<'VALUATION' | 'SALES' | 'PURCHASES'>('VALUATION');
  const [search, setSearch] = useState('');
  const [sortField, setSortField] = useState<'VALUATION' | 'DAYS_IN_VITRINA' | 'NONE'>('NONE');
  const [sortDirection, setSortDirection] = useState<'ASC' | 'DESC'>('DESC');
  
  const [ignoredIds, setIgnoredIds] = useState<number[]>(() => {
    const saved = localStorage.getItem('vitrina_ignored_products');
    return saved ? JSON.parse(saved) : [];
  });

  // Track manual rotations for non-serial products (or any product)
  const [manualRotations, setManualRotations] = useState<Record<number, string>>(() => {
    const saved = localStorage.getItem('vitrina_manual_rotations');
    return saved ? JSON.parse(saved) : {};
  });

  // Save ignored products
  useEffect(() => {
    localStorage.setItem('vitrina_ignored_products', JSON.stringify(ignoredIds));
  }, [ignoredIds]);

  // Save manual rotations
  useEffect(() => {
    localStorage.setItem('vitrina_manual_rotations', JSON.stringify(manualRotations));
  }, [manualRotations]);

  useEffect(() => {
    const fetchProducts = async () => {
      setLoading(true);
      setError(null);
      try {
        const data = await api.getVitrinaProducts();
        setProducts(data);
      } catch (err: any) {
        console.error("Failed to fetch products from Odoo:", err);
        setError(err.message || "Error al conectar con Odoo (Verifica CORS en la consola de Chrome)");
      } finally {
        setLoading(false);
      }
    };
    fetchProducts();
  }, []);

  // Handler to register manual rotation
  const handleMarkRotated = (productId: number) => {
    const nowIso = new Date().toISOString();
    setManualRotations(prev => ({
      ...prev,
      [productId]: nowIso
    }));
  };

  // Handler to reset manual rotation
  const handleResetRotation = (productId: number) => {
    setManualRotations(prev => {
      const copy = { ...prev };
      delete copy[productId];
      return copy;
    });
  };

  // Derived lists for dropdowns
  const brands = useMemo(() => Array.from(new Set(products.map(p => p.brand).filter(Boolean))), [products]);
  const categories = useMemo(() => Array.from(new Set(products.map(p => p.category).filter(Boolean))), [products]);

  // Process Hot Zones and Manual Rotations dynamically
  const processedProducts = useMemo(() => {
    if (products.length === 0) return [];
    
    const nowTime = Date.now();
    const newProducts = products.map(p => {
      let days = p.days_in_vitrina;
      let manualDate: string | null = null;

      // If manually rotated, recalculate days from manual rotation date
      if (manualRotations[p.id]) {
        manualDate = manualRotations[p.id];
        days = Math.max(0, Math.floor((nowTime - new Date(manualDate).getTime()) / (1000 * 60 * 60 * 24)));
      }

      return {
        ...p,
        is_hot_zone: false,
        days_in_vitrina: p.exhibited ? days : null,
        manual_rotation_date: manualDate
      };
    });
    
    // Sort by criteria for hot zones
    newProducts.sort((a, b) => {
      if (hotZoneCriteria === 'VALUATION') return b.valuation - a.valuation;
      if (hotZoneCriteria === 'SALES') return b.sales_count - a.sales_count;
      if (hotZoneCriteria === 'PURCHASES') return b.purchases_count - a.purchases_count;
      return 0;
    });

    // Mark top 20%
    const hotZoneCount = Math.ceil(newProducts.length * 0.2);
    for (let i = 0; i < hotZoneCount; i++) {
      let val = 0;
      if (hotZoneCriteria === 'VALUATION') val = newProducts[i].valuation;
      if (hotZoneCriteria === 'SALES') val = newProducts[i].sales_count;
      if (hotZoneCriteria === 'PURCHASES') val = newProducts[i].purchases_count;

      if (val > 0) {
        newProducts[i].is_hot_zone = true;
      }
    }

    return newProducts;
  }, [products, hotZoneCriteria, manualRotations]);

  // Filter and Sort Logic
  const filteredProducts = useMemo(() => {
    const filtered = processedProducts.filter(p => {
      if (ignoredIds.includes(p.id)) return false; // Hide ignored products

      const matchesSearch = p.name.toLowerCase().includes(search.toLowerCase()) || 
                            p.sku.toLowerCase().includes(search.toLowerCase());
      if (!matchesSearch) return false;

      if (filterStatus === 'EXHIBITED' && !p.exhibited) return false;
      if (filterStatus === 'MISSING' && p.exhibited) return false;

      if (filterBrand !== 'ALL' && p.brand !== filterBrand) return false;
      if (filterCategory !== 'ALL' && p.category !== filterCategory) return false;
      
      if (filterVendor === 'UNASSIGNED') {
        if (p.assigned_vendor) return false;
      } else if (filterVendor !== 'ALL' && p.assigned_vendor !== filterVendor) {
        return false;
      }

      if (filterESL === 'WITH_ESL' && !p.esl) return false;
      if (filterESL === 'WITHOUT_ESL' && p.esl) return false;

      if (filterHotZone === 'HOT_ZONE' && !p.is_hot_zone) return false;

      // Permanence / Light discoloration filter
      if (filterPermanence === 'CRITICAL' && (p.days_in_vitrina === null || p.days_in_vitrina <= 60)) return false;
      if (filterPermanence === 'WARNING' && (p.days_in_vitrina === null || p.days_in_vitrina <= 30 || p.days_in_vitrina > 60)) return false;
      if (filterPermanence === 'RECENT' && (p.days_in_vitrina === null || p.days_in_vitrina > 30)) return false;
      if (filterPermanence === 'SERIAL' && (!p.exhibited || !p.has_serial)) return false;
      if (filterPermanence === 'NON_SERIAL' && (!p.exhibited || p.has_serial)) return false;

      if (p.stock_total <= 0) return false; // Solo mostramos los que tienen stock para gestionar la vitrina

      return true;
    });
    
    if (sortField === 'VALUATION') {
      filtered.sort((a: Product, b: Product) => {
        return sortDirection === 'ASC' ? a.valuation - b.valuation : b.valuation - a.valuation;
      });
    } else if (sortField === 'DAYS_IN_VITRINA') {
      filtered.sort((a: Product, b: Product) => {
        const aVal = a.days_in_vitrina ?? -999999;
        const bVal = b.days_in_vitrina ?? -999999;
        return sortDirection === 'ASC' ? aVal - bVal : bVal - aVal;
      });
    }

    return filtered;
  }, [processedProducts, filterStatus, filterBrand, filterCategory, filterVendor, filterESL, filterHotZone, filterPermanence, search, ignoredIds, sortField, sortDirection]);

  const totalProducts = products.length;
  const availableProducts = products.filter(p => p.stock_total > 0);
  const availableCount = availableProducts.length;

  const missingCount = availableProducts.filter(p => !p.exhibited).length;
  const exhibitedCount = availableProducts.filter(p => p.exhibited).length;
  const unassignedMissingCount = availableProducts.filter(p => !p.exhibited && !p.assigned_vendor).length;

  // Count products with critical exposure time (>60 days)
  const criticalExposureCount = availableProducts.filter(p => p.exhibited && (p.days_in_vitrina ?? 0) > 60).length;
  const percentageCritical = exhibitedCount > 0 ? Math.round((criticalExposureCount / exhibitedCount) * 100) : 0;

  const percentageAvailable = totalProducts > 0 ? Math.round((availableCount / totalProducts) * 100) : 0;
  const percentageExhibited = availableCount > 0 ? Math.round((exhibitedCount / availableCount) * 100) : 0;
  const percentageMissing = availableCount > 0 ? Math.round((missingCount / availableCount) * 100) : 0;

  const handleAutoAssign = () => {
    setProducts(prev => {
      const newProducts = [...prev];
      const unassignedMissing = newProducts.filter(p => !p.exhibited && !p.assigned_vendor);
      
      let vendorIndex = 0;
      unassignedMissing.forEach(prod => {
        prod.assigned_vendor = VENDORS[vendorIndex];
        vendorIndex = (vendorIndex + 1) % VENDORS.length;
      });

      return newProducts;
    });
    alert("Productos faltantes asignados equitativamente a los vendedores.");
  };

  const handleExportCSV = () => {
    if (filteredProducts.length === 0) {
      alert("No hay datos para exportar.");
      return;
    }

    const headers = [
      "SKU", 
      "Producto", 
      "Marca", 
      "Categoria", 
      "Stock Total", 
      "Stock Vitrina", 
      "Dias en Vitrina",
      "Fecha Ingreso Vitrina",
      "Tipo Control",
      "Rotacion Manual",
      "Valoracion", 
      "Zona Caliente", 
      "Estado", 
      "Vendedor Asignado"
    ];

    const rows = filteredProducts.map((p: Product) => [
      p.sku,
      `"${p.name.replace(/"/g, '""')}"`,
      p.brand,
      p.category,
      p.stock_total,
      p.stock_vitrina,
      p.days_in_vitrina !== null ? p.days_in_vitrina : "N/A",
      p.vitrina_in_date || "N/A",
      p.has_serial ? "Serial Único" : "Sin Serial (Fungible)",
      p.manual_rotation_date ? `Rotado el ${new Date(p.manual_rotation_date).toLocaleDateString()}` : "No",
      p.valuation.toString().replace('.', ','),
      p.is_hot_zone ? "SI" : "NO",
      p.exhibited ? "Exhibido" : "Falta",
      p.assigned_vendor || "Sin Asignar"
    ]);

    const csvContent = [
      headers.join(";"),
      ...rows.map((r: any[]) => r.join(";"))
    ].join("\n");

    const blob = new Blob(["\uFEFF" + csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", "reporte_vitrina_permanencia.csv");
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div className="app-container">
      <header className="header">
        <h1 className="title">
          <Store size={36} color="#818cf8" />
          Control de Vitrina - Odoo
        </h1>
        <div className="header-actions">
          <span style={{ fontSize: '0.85rem', color: 'var(--text-muted)', padding: '0 0.5rem', alignSelf: 'center' }}>
            {userEmail}
          </span>
          <button className="button secondary" onClick={() => window.location.reload()}>
            Recargar
          </button>
          <button className="button secondary" onClick={handleExportCSV}>
            <Download size={18} />
            Exportar CSV
          </button>
          <button className="button success" onClick={handleAutoAssign} disabled={unassignedMissingCount === 0} style={{ opacity: unassignedMissingCount === 0 ? 0.5 : 1 }}>
            <Users size={18} />
            Asignar {unassignedMissingCount} Pendientes
          </button>
          {ignoredIds.length > 0 && (
            <button className="button secondary" onClick={() => setIgnoredIds([])} style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}>
              Restaurar {ignoredIds.length} Ocultos
            </button>
          )}
          <button className="button secondary" onClick={onOpenPasswordModal} style={{ borderColor: 'rgba(56, 189, 248, 0.45)', color: '#7dd3fc' }}>
            <KeyRound size={16} />
            Mi Clave
          </button>
          <button className="button secondary" onClick={onLogout} style={{ borderColor: 'rgba(248, 113, 113, 0.45)', color: '#fca5a5' }}>
            <LogOut size={16} />
            Cerrar Sesión
          </button>
        </div>
      </header>

      <div className="stats-grid">
        <div className="card stat-card">
          <span className="stat-label">Total Productos / Existencia</span>
          <span className="stat-value">
            {totalProducts} / {availableCount} <span style={{ fontSize: '1rem', color: 'var(--text-muted)' }}>({percentageAvailable}%)</span>
          </span>
        </div>
        <div className="card stat-card">
          <span className="stat-label">Exhibidos (Disponibles)</span>
          <span className="stat-value" style={{ color: 'var(--success)' }}>
            {exhibitedCount} <span style={{ fontSize: '1rem', opacity: 0.8 }}>({percentageExhibited}%)</span>
          </span>
        </div>
        <div className="card stat-card" style={{ borderColor: criticalExposureCount > 0 ? 'var(--danger)' : '' }}>
          <span className="stat-label">Peligro Luz (&gt;60 días en vitrina)</span>
          <span className="stat-value" style={{ color: criticalExposureCount > 0 ? 'var(--danger)' : 'var(--text-main)' }}>
            {criticalExposureCount} <span style={{ fontSize: '1rem', opacity: 0.8 }}>({percentageCritical}% de exhibidos)</span>
          </span>
        </div>
        <div className="card stat-card" style={{ borderColor: missingCount > 0 ? 'var(--warning)' : '' }}>
          <span className="stat-label">Faltantes (Disponibles)</span>
          <span className="stat-value" style={{ color: 'var(--warning)' }}>
            {missingCount} <span style={{ fontSize: '1rem', opacity: 0.8 }}>({percentageMissing}%)</span>
          </span>
        </div>
      </div>

      <div className="card">
        <div className="filters-bar">
          <div className="filter-group">
            <button className={`filter-btn ${filterStatus === 'ALL' ? 'active' : ''}`} onClick={() => setFilterStatus('ALL')}>
              Todos
            </button>
            <button className={`filter-btn ${filterStatus === 'EXHIBITED' ? 'active' : ''}`} onClick={() => setFilterStatus('EXHIBITED')}>
              Exhibidos
            </button>
            <button className={`filter-btn ${filterStatus === 'MISSING' ? 'active' : ''}`} onClick={() => setFilterStatus('MISSING')}>
              Faltantes
            </button>
          </div>

          <select className="select-input" value={filterBrand} onChange={e => setFilterBrand(e.target.value)}>
            <option value="ALL">Todas las Marcas</option>
            {brands.map(b => <option key={b} value={b}>{b}</option>)}
          </select>

          <select className="select-input" value={filterCategory} onChange={e => setFilterCategory(e.target.value)}>
            <option value="ALL">Todas las Categorías</option>
            {categories.map(c => <option key={c} value={c}>{c}</option>)}
          </select>

          <select className="select-input" value={filterPermanence} onChange={e => setFilterPermanence(e.target.value as any)}>
            <option value="ALL">Toda Permanencia / Rotación</option>
            <option value="CRITICAL">🔴 Rotación Urgente (&gt;60 días)</option>
            <option value="WARNING">🟡 Alerta Amarilla (30-60 días)</option>
            <option value="RECENT">🟢 Recientes (≤30 días)</option>
            <option value="SERIAL">Solo con Serial</option>
            <option value="NON_SERIAL">Solo sin Serial (Fungible)</option>
          </select>

          <select className="select-input" value={filterVendor} onChange={e => setFilterVendor(e.target.value)}>
            <option value="ALL">Todos los Vendedores</option>
            <option value="UNASSIGNED">Sin Asignar</option>
            {VENDORS.map(v => <option key={v} value={v}>{v}</option>)}
          </select>

          <select className="select-input" value={filterESL} onChange={e => setFilterESL(e.target.value)}>
            <option value="ALL">Filtro ESL</option>
            <option value="WITH_ESL">Con ESL</option>
            <option value="WITHOUT_ESL">Sin ESL</option>
          </select>

          <select className="select-input" value={filterHotZone} onChange={e => setFilterHotZone(e.target.value)}>
            <option value="ALL">Todas las Zonas</option>
            <option value="HOT_ZONE">Solo Zonas Calientes</option>
          </select>

          <select className="select-input" value={hotZoneCriteria} onChange={e => setHotZoneCriteria(e.target.value as any)} style={{ borderColor: 'var(--primary)', color: 'var(--primary)', fontWeight: 'bold' }}>
            <option value="VALUATION">Cálculo: Valoración</option>
            <option value="SALES">Cálculo: Ventas</option>
            <option value="PURCHASES">Cálculo: Compras</option>
          </select>

          <div style={{ flex: 1 }}></div>
          
          <div style={{ position: 'relative' }}>
            <Search size={18} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
            <input 
              type="text" 
              placeholder="Buscar producto o SKU..." 
              className="search-input"
              style={{ paddingLeft: '2.5rem', width: '100%', minWidth: '250px' }}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </div>

        {error ? (
          <div style={{ textAlign: 'center', padding: '3rem', color: 'var(--danger)', background: 'rgba(239, 68, 68, 0.1)', borderRadius: '0.5rem', margin: '1rem 0' }}>
            <AlertCircle size={32} style={{ marginBottom: '1rem' }} />
            <h3>Ocurrió un error al cargar los datos</h3>
            <p>{error}</p>
          </div>
        ) : loading ? (
          <div style={{ textAlign: 'center', padding: '3rem', color: 'var(--text-muted)' }}>
            Cargando datos de Odoo y análisis de permanencia...
          </div>
        ) : (
          <div className="table-container" style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', minWidth: '1100px' }}>
              <thead>
                <tr>
                  <th>SKU</th>
                  <th>Producto</th>
                  <th>Marca / Cat</th>
                  <th>Stock Vitrina</th>
                  <th 
                    style={{ cursor: 'pointer', userSelect: 'none', whiteSpace: 'nowrap' }} 
                    onClick={() => {
                      if (sortField === 'DAYS_IN_VITRINA') {
                        if (sortDirection === 'DESC') setSortDirection('ASC');
                        else { setSortField('NONE'); setSortDirection('DESC'); }
                      } else {
                        setSortField('DAYS_IN_VITRINA');
                        setSortDirection('DESC');
                      }
                    }}
                    title="Haga clic para ordenar por días en vitrina"
                  >
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}>
                      <span>Días en Vitrina</span>
                      {sortField === 'DAYS_IN_VITRINA' && (
                        sortDirection === 'ASC' ? <ArrowUp size={14} color="var(--primary)" /> : <ArrowDown size={14} color="var(--primary)" />
                      )}
                    </div>
                  </th>
                  <th 
                    style={{ cursor: 'pointer', userSelect: 'none', whiteSpace: 'nowrap' }} 
                    onClick={() => {
                      if (sortField === 'VALUATION') {
                        if (sortDirection === 'DESC') setSortDirection('ASC');
                        else { setSortField('NONE'); setSortDirection('DESC'); }
                      } else {
                        setSortField('VALUATION');
                        setSortDirection('DESC');
                      }
                    }}
                    title="Haga clic para ordenar por valoración"
                  >
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}>
                      <span>Valoración</span>
                      {sortField === 'VALUATION' && (
                        sortDirection === 'ASC' ? <ArrowUp size={14} color="var(--primary)" /> : <ArrowDown size={14} color="var(--primary)" />
                      )}
                    </div>
                  </th>
                  <th>Zona Caliente</th>
                  <th>ESL</th>
                  <th>Estado</th>
                  <th>Asignado A</th>
                  <th>Acción</th>
                </tr>
              </thead>
              <tbody>
                {filteredProducts.map((product: Product) => (
                  <tr key={product.id}>
                    <td style={{ color: 'var(--text-muted)', fontFamily: 'monospace' }}>
                      {product.sku}
                    </td>
                    <td style={{ fontWeight: 500 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                        <Package size={18} color="var(--primary)" />
                        {product.name}
                      </div>
                    </td>
                    <td style={{ color: 'var(--text-muted)', fontSize: '0.875rem' }}>
                      {product.brand} • {product.category}
                    </td>
                    <td style={{ minWidth: '90px' }}>{product.stock_vitrina} / {product.stock_total}</td>
                    
                    {/* Días en Vitrina / Permanencia */}
                    <td style={{ minWidth: '160px' }}>
                      {product.exhibited && product.days_in_vitrina !== null ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
                          <div>
                            <span 
                              className={`days-badge ${product.days_in_vitrina > 60 ? 'days-critical' : product.days_in_vitrina > 30 ? 'days-warning' : 'days-good'}`}
                              title={`Ingreso a vitrina: ${product.vitrina_in_date || 'Sin fecha'}${product.manual_rotation_date ? ' | Rotación manual registrada' : ''}`}
                            >
                              {product.days_in_vitrina > 60 ? (
                                <AlertTriangle size={13} />
                              ) : product.days_in_vitrina > 30 ? (
                                <Clock size={13} />
                              ) : (
                                <CheckCircle2 size={13} />
                              )}
                              {product.days_in_vitrina} {product.days_in_vitrina === 1 ? 'día' : 'días'}
                            </span>
                          </div>

                          {product.has_serial ? (
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.25rem' }}>
                              {product.serial_numbers.slice(0, 1).map((s) => (
                                <span key={s.lotId} className="serial-tag" title={`Serial: ${s.lotName} (${s.days} días en vitrina)`}>
                                  S/N: {s.lotName}
                                </span>
                              ))}
                              {product.serial_numbers.length > 1 && (
                                <span className="serial-tag" title={product.serial_numbers.map(s => `${s.lotName} (${s.days}d)`).join(', ')}>
                                  +{product.serial_numbers.length - 1} seriales
                                </span>
                              )}
                            </div>
                          ) : (
                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                              <button 
                                className="rotate-btn" 
                                title="Haga clic cuando reemplace físicamente la caja en vitrina por una nueva del almacén"
                                onClick={() => handleMarkRotated(product.id)}
                              >
                                <RotateCcw size={11} />
                                Rotar Caja
                              </button>
                              {product.manual_rotation_date ? (
                                <span 
                                  style={{ fontSize: '0.7rem', color: '#818cf8', cursor: 'pointer' }}
                                  title="Rotado hoy manualmente. Haga clic aquí para deshacer"
                                  onClick={() => handleResetRotation(product.id)}
                                >
                                  (Rotado) ✕
                                </span>
                              ) : (
                                <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>Fungible</span>
                              )}
                            </div>
                          )}
                        </div>
                      ) : (
                        <span style={{ color: 'var(--text-muted)' }}>---</span>
                      )}
                    </td>

                    <td style={{ minWidth: '120px' }}>
                      ${product.valuation.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </td>
                    <td style={{ textAlign: 'center', minWidth: '110px' }}>
                      {product.is_hot_zone ? <span title="Top 20% Zona Caliente"><Flame size={18} color="#ef4444" /></span> : <span style={{ color: 'var(--text-muted)' }}>-</span>}
                    </td>
                    <td>
                      {product.esl ? (
                        <span className="vendor-badge" style={{ background: 'var(--primary)', color: '#fff' }}>{product.esl}</span>
                      ) : (
                        <span style={{ color: 'var(--text-muted)', fontSize: '0.875rem' }}>---</span>
                      )}
                    </td>
                    <td>
                      {product.exhibited ? (
                        <span className="status-badge status-exhibited">
                          <CheckCircle2 size={14} /> Exhibido
                        </span>
                      ) : (
                        <span className="status-badge status-missing">
                          <AlertCircle size={14} /> Faltante
                        </span>
                      )}
                    </td>
                    <td>
                      {product.assigned_vendor ? (
                        <span className="vendor-badge">{product.assigned_vendor}</span>
                      ) : (
                        <span style={{ color: 'var(--text-muted)', fontSize: '0.875rem' }}>---</span>
                      )}
                    </td>
                    <td>
                      <button 
                        className="button secondary" 
                        style={{ padding: '0.25rem 0.5rem', fontSize: '0.75rem' }}
                        onClick={() => setIgnoredIds(prev => [...prev, product.id])}
                      >
                        Ocultar
                      </button>
                    </td>
                  </tr>
                ))}
                {filteredProducts.length === 0 && (
                  <tr>
                    <td colSpan={11} style={{ textAlign: 'center', padding: '2rem', color: 'var(--text-muted)' }}>
                      No se encontraron productos con estos filtros.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function App() {
  const [checking, setChecking] = useState(true);
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [totp, setTotp] = useState('');
  const [newPersonalPass, setNewPersonalPass] = useState('');
  const [step, setStep] = useState<'LOGIN' | '2FA_SETUP' | '2FA_VERIFY'>('LOGIN');
  const [totpSecret, setTotpSecret] = useState('');
  const [otpauthUri, setOtpauthUri] = useState('');
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  // Modal cambiar clave personal
  const [showPwdModal, setShowPwdModal] = useState(false);
  const [curPwd, setCurPwd] = useState('');
  const [nextPwd, setNextPwd] = useState('');
  const [confirmPwd, setConfirmPwd] = useState('');
  const [pwdMsg, setPwdMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [savingPwd, setSavingPwd] = useState(false);

  useEffect(() => {
    let active = true;
    fetch('/api/auth/me', { credentials: 'include' })
      .then(async (res) => {
        if (!res.ok) return null;
        return res.json();
      })
      .then((data) => {
        if (!active) return;
        if (data?.authenticated && data?.email) {
          setUserEmail(data.email);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setChecking(false);
      });

    const handleUnauthorized = () => {
      setUserEmail(null);
      setStep('LOGIN');
      setAuthError('Tu sesión expiró. Ingresa nuevamente.');
    };
    window.addEventListener('onprotec:unauthorized', handleUnauthorized);
    return () => {
      active = false;
      window.removeEventListener('onprotec:unauthorized', handleUnauthorized);
    };
  }, []);

  const handleLogin = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setAuthError(null);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          email: email.trim().toLowerCase(),
          password,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setAuthError(data?.error || 'No se pudo iniciar sesión');
        return;
      }
      if (data?.require2faSetup) {
        setTotpSecret(data.secret || '');
        setOtpauthUri(data.otpauthUri || '');
        setTotp('');
        setNewPersonalPass('');
        setStep('2FA_SETUP');
        return;
      }
      if (data?.require2faVerify) {
        setTotp('');
        setStep('2FA_VERIFY');
        return;
      }
      if (data?.authenticated) {
        setUserEmail(data.email);
        setPassword('');
      }
    } catch {
      setAuthError('Error de conexión con el servidor');
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerify2fa = async (e: FormEvent) => {
    e.preventDefault();
    if (newPersonalPass && newPersonalPass.trim().length < 8) {
      setAuthError('La clave personal debe tener al menos 8 caracteres.');
      return;
    }
    setSubmitting(true);
    setAuthError(null);
    try {
      const res = await fetch('/api/auth/2fa/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          totp: totp.trim(),
          ...(newPersonalPass.trim() ? { newPassword: newPersonalPass.trim() } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.authenticated) {
        setAuthError(data?.error || 'Código 2FA inválido');
        return;
      }
      setUserEmail(data.email);
      setPassword('');
      setTotp('');
      setNewPersonalPass('');
      setStep('LOGIN');
    } catch {
      setAuthError('Error de conexión con el servidor');
    } finally {
      setSubmitting(false);
    }
  };

  const handleChangePassword = async (e: FormEvent) => {
    e.preventDefault();
    setPwdMsg(null);
    if (nextPwd.trim().length < 8) {
      setPwdMsg({ type: 'err', text: 'La nueva clave debe tener al menos 8 caracteres.' });
      return;
    }
    if (nextPwd !== confirmPwd) {
      setPwdMsg({ type: 'err', text: 'Las claves nuevas no coinciden.' });
      return;
    }
    setSavingPwd(true);
    try {
      const res = await fetch('/api/auth/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ currentPassword: curPwd, newPassword: nextPwd.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setPwdMsg({ type: 'err', text: data?.error || 'No se pudo cambiar la clave.' });
        return;
      }
      setPwdMsg({ type: 'ok', text: 'Clave personal actualizada. A partir de ahora inicia sesión con tu nueva clave.' });
      setCurPwd('');
      setNextPwd('');
      setConfirmPwd('');
    } catch {
      setPwdMsg({ type: 'err', text: 'Error de conexión con el servidor.' });
    } finally {
      setSavingPwd(false);
    }
  };

  const handleLogout = async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' });
    } catch {}
    setUserEmail(null);
    setStep('LOGIN');
  };

  if (checking) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#0f172a', color: '#e2e8f0' }}>
        Verificando sesión corporativa...
      </div>
    );
  }

  if (!userEmail) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'linear-gradient(135deg, #0b1120 0%, #172554 100%)', padding: '1.5rem' }}>
        <div style={{ width: '100%', maxWidth: '430px', background: '#0f172a', border: '1px solid rgba(148, 163, 184, 0.25)', borderRadius: '16px', padding: '2rem', boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.6)', color: '#f8fafc' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '0.5rem' }}>
            <ShieldCheck size={28} color="#38bdf8" />
            <h1 style={{ fontSize: '1.25rem', fontWeight: 700, margin: 0 }}>Vitrina Digital OnProtec</h1>
          </div>
          <p style={{ fontSize: '0.875rem', color: '#94a3b8', marginTop: 0, marginBottom: '1.5rem' }}>
            {step === 'LOGIN' && 'Ingresa con tu correo @onprotec.com y tu clave de acceso'}
            {step === '2FA_SETUP' && 'Escanea el código QR en Google Authenticator o Authy e ingresa el código de 6 dígitos'}
            {step === '2FA_VERIFY' && 'Ingresa el código de 6 dígitos de tu app autenticadora'}
          </p>

          {authError && (
            <div style={{ background: 'rgba(239, 68, 68, 0.15)', border: '1px solid rgba(239, 68, 68, 0.4)', color: '#fca5a5', borderRadius: '8px', padding: '0.75rem', fontSize: '0.85rem', marginBottom: '1rem' }}>
              {authError}
            </div>
          )}

          {step === 'LOGIN' && (
            <form onSubmit={handleLogin} style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              <div>
                <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 600, color: '#cbd5e1', marginBottom: '0.35rem' }}>
                  Correo corporativo (@onprotec.com)
                </label>
                <input
                  type="email"
                  required
                  autoComplete="username"
                  placeholder="usuario@onprotec.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  style={{ width: '100%', padding: '0.65rem 0.75rem', borderRadius: '8px', border: '1px solid #334155', background: '#1e293b', color: '#f8fafc', fontSize: '0.95rem', boxSizing: 'border-box' }}
                />
              </div>

              <div>
                <label style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.8rem', fontWeight: 600, color: '#cbd5e1', marginBottom: '0.35rem' }}>
                  <KeyRound size={14} /> Clave de acceso (personal o inicial)
                </label>
                <input
                  type="password"
                  required
                  autoComplete="current-password"
                  placeholder="••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  style={{ width: '100%', padding: '0.65rem 0.75rem', borderRadius: '8px', border: '1px solid #334155', background: '#1e293b', color: '#f8fafc', fontSize: '0.95rem', boxSizing: 'border-box' }}
                />
              </div>

              <button
                type="submit"
                disabled={submitting}
                style={{ marginTop: '0.25rem', padding: '0.75rem', borderRadius: '8px', border: 'none', background: '#0284c7', color: '#ffffff', fontWeight: 600, fontSize: '0.95rem', cursor: submitting ? 'not-allowed' : 'pointer', opacity: submitting ? 0.7 : 1 }}
              >
                {submitting ? 'Verificando...' : 'Continuar'}
              </button>
            </form>
          )}

          {step === '2FA_SETUP' && (
            <form onSubmit={handleVerify2fa} style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              {otpauthUri && (
                <div style={{ display: 'flex', justifyContent: 'center', padding: '0.75rem', background: '#ffffff', borderRadius: '10px' }}>
                  <img
                    src={`https://api.qrserver.com/v1/create-qr-code/?size=190x190&data=${encodeURIComponent(otpauthUri)}`}
                    alt="QR 2FA Google Authenticator"
                    style={{ width: '175px', height: '175px' }}
                  />
                </div>
              )}
              {totpSecret && (
                <div>
                  <label style={{ display: 'block', fontSize: '0.75rem', color: '#94a3b8', marginBottom: '0.3rem' }}>
                    Clave manual (si no puedes escanear el QR)
                  </label>
                  <div style={{ display: 'flex', gap: '0.5rem' }}>
                    <code style={{ flex: 1, padding: '0.5rem', borderRadius: '6px', background: '#1e293b', color: '#38bdf8', fontSize: '0.75rem', wordBreak: 'break-all' }}>
                      {totpSecret}
                    </code>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(totpSecret);
                          setCopiedSecret(true);
                          setTimeout(() => setCopiedSecret(false), 2000);
                        } catch {}
                      }}
                      style={{ padding: '0 0.75rem', borderRadius: '6px', border: '1px solid #334155', background: '#1e293b', color: '#f8fafc', fontSize: '0.75rem', cursor: 'pointer' }}
                    >
                      {copiedSecret ? 'Copiado' : 'Copiar'}
                    </button>
                  </div>
                </div>
              )}
              <div>
                <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 600, color: '#cbd5e1', marginBottom: '0.35rem' }}>
                  Código 2FA (6 dígitos) *
                </label>
                <input
                  type="text"
                  required
                  autoFocus
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  placeholder="000000"
                  value={totp}
                  onChange={(e) => setTotp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  style={{ width: '100%', padding: '0.65rem 0.75rem', borderRadius: '8px', border: '1px solid #334155', background: '#1e293b', color: '#f8fafc', fontSize: '1.2rem', letterSpacing: '0.25em', textAlign: 'center', boxSizing: 'border-box' }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 600, color: '#cbd5e1', marginBottom: '0.35rem' }}>
                  Crear tu clave personal (opcional, mín. 8 caracteres)
                </label>
                <input
                  type="password"
                  autoComplete="new-password"
                  placeholder="Déjalo vacío para cambiarla después"
                  value={newPersonalPass}
                  onChange={(e) => setNewPersonalPass(e.target.value)}
                  style={{ width: '100%', padding: '0.6rem 0.75rem', borderRadius: '8px', border: '1px solid #334155', background: '#1e293b', color: '#f8fafc', fontSize: '0.9rem', boxSizing: 'border-box' }}
                />
              </div>
              <button
                type="submit"
                disabled={submitting || totp.length < 6}
                style={{ padding: '0.75rem', borderRadius: '8px', border: 'none', background: '#0284c7', color: '#ffffff', fontWeight: 600, fontSize: '0.95rem', cursor: submitting ? 'not-allowed' : 'pointer', opacity: submitting ? 0.7 : 1 }}
              >
                {submitting ? 'Verificando...' : 'Activar 2FA e Ingresar'}
              </button>
              <button
                type="button"
                onClick={() => { setStep('LOGIN'); setAuthError(null); }}
                style={{ background: 'transparent', border: 'none', color: '#94a3b8', fontSize: '0.85rem', cursor: 'pointer' }}
              >
                Volver
              </button>
            </form>
          )}

          {step === '2FA_VERIFY' && (
            <form onSubmit={handleVerify2fa} style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              <div>
                <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 600, color: '#cbd5e1', marginBottom: '0.35rem' }}>
                  Código 2FA (6 dígitos)
                </label>
                <input
                  type="text"
                  required
                  autoFocus
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  placeholder="000000"
                  value={totp}
                  onChange={(e) => setTotp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  style={{ width: '100%', padding: '0.65rem 0.75rem', borderRadius: '8px', border: '1px solid #334155', background: '#1e293b', color: '#f8fafc', fontSize: '1.2rem', letterSpacing: '0.25em', textAlign: 'center', boxSizing: 'border-box' }}
                />
              </div>
              <button
                type="submit"
                disabled={submitting || totp.length < 6}
                style={{ padding: '0.75rem', borderRadius: '8px', border: 'none', background: '#0284c7', color: '#ffffff', fontWeight: 600, fontSize: '0.95rem', cursor: submitting ? 'not-allowed' : 'pointer', opacity: submitting ? 0.7 : 1 }}
              >
                {submitting ? 'Verificando...' : 'Ingresar a Vitrina'}
              </button>
              <button
                type="button"
                onClick={() => { setStep('LOGIN'); setAuthError(null); }}
                style={{ background: 'transparent', border: 'none', color: '#94a3b8', fontSize: '0.85rem', cursor: 'pointer' }}
              >
                Volver
              </button>
            </form>
          )}
        </div>
      </div>
    );
  }

  return (
    <>
      <VitrinaDashboard userEmail={userEmail} onLogout={handleLogout} onOpenPasswordModal={() => { setPwdMsg(null); setShowPwdModal(true); }} />
      {showPwdModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.65)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: '1rem' }}>
          <div style={{ width: '100%', maxWidth: '400px', background: '#0f172a', border: '1px solid rgba(148,163,184,0.25)', borderRadius: '14px', padding: '1.5rem', color: '#f8fafc' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
              <h3 style={{ margin: 0, fontSize: '1.05rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <KeyRound size={18} color="#38bdf8" /> Cambiar Clave Personal
              </h3>
              <button type="button" onClick={() => setShowPwdModal(false)} style={{ background: 'transparent', border: 'none', color: '#94a3b8', cursor: 'pointer' }}>
                <X size={18} />
              </button>
            </div>
            {pwdMsg && (
              <div style={{ padding: '0.65rem', borderRadius: '8px', marginBottom: '1rem', fontSize: '0.85rem', background: pwdMsg.type === 'ok' ? 'rgba(16,185,129,0.15)' : 'rgba(239,68,68,0.15)', color: pwdMsg.type === 'ok' ? '#6ee7b7' : '#fca5a5' }}>
                {pwdMsg.text}
              </div>
            )}
            <form onSubmit={handleChangePassword} style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
              <div>
                <label style={{ display: 'block', fontSize: '0.8rem', color: '#cbd5e1', marginBottom: '0.25rem' }}>Clave actual (compartida o personal)</label>
                <input type="password" required value={curPwd} onChange={(e) => setCurPwd(e.target.value)} style={{ width: '100%', padding: '0.6rem', borderRadius: '8px', border: '1px solid #334155', background: '#1e293b', color: '#f8fafc', boxSizing: 'border-box' }} />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '0.8rem', color: '#cbd5e1', marginBottom: '0.25rem' }}>Nueva clave personal (mín. 8 caracteres)</label>
                <input type="password" required minLength={8} value={nextPwd} onChange={(e) => setNextPwd(e.target.value)} style={{ width: '100%', padding: '0.6rem', borderRadius: '8px', border: '1px solid #334155', background: '#1e293b', color: '#f8fafc', boxSizing: 'border-box' }} />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '0.8rem', color: '#cbd5e1', marginBottom: '0.25rem' }}>Confirmar nueva clave</label>
                <input type="password" required minLength={8} value={confirmPwd} onChange={(e) => setConfirmPwd(e.target.value)} style={{ width: '100%', padding: '0.6rem', borderRadius: '8px', border: '1px solid #334155', background: '#1e293b', color: '#f8fafc', boxSizing: 'border-box' }} />
              </div>
              <button type="submit" disabled={savingPwd} style={{ padding: '0.7rem', borderRadius: '8px', border: 'none', background: '#0284c7', color: '#ffffff', fontWeight: 600, cursor: savingPwd ? 'not-allowed' : 'pointer' }}>
                {savingPwd ? 'Guardando...' : 'Guardar Clave Personal'}
              </button>
            </form>
          </div>
        </div>
      )}
    </>
  );
}

export default App;
