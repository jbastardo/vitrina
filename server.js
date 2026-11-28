import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 80; // Nixpacks usually exposes 80 or 3000, we'll try to stick to standards

const ODOO_URL = (process.env.ODOO_URL || 'https://www.onprotec.shop').replace(/\/+$/, '');
const ODOO_DB = process.env.ODOO_DB || 'binaural-dev-onprotec-16-release-8815487';
const ODOO_USERNAME = process.env.ODOO_USERNAME || '';
const ODOO_API_KEY = process.env.ODOO_API_KEY || '';
const ALLOWED_MODELS = new Set(['product.product', 'stock.quant']);
const ALLOWED_METHODS = new Set(['search_read']);

let cachedUid = null;

async function odooJsonRpc(service, method, args) {
  const response = await fetch(`${ODOO_URL}/jsonrpc`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      method: 'call',
      id: Date.now(),
      params: { service, method, args },
    }),
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} al conectar con Odoo`);
  }
  const data = await response.json();
  if (data.error) {
    throw new Error(data.error.data?.message || data.error.message || 'Error RPC de Odoo');
  }
  return data.result;
}

async function getOdooUid(forceRefresh = false) {
  if (cachedUid && !forceRefresh) return cachedUid;
  if (!ODOO_USERNAME || !ODOO_API_KEY) {
    throw new Error('Credenciales de Odoo no configuradas en el servidor');
  }
  const uid = await odooJsonRpc('common', 'authenticate', [ODOO_DB, ODOO_USERNAME, ODOO_API_KEY, {}]);
  if (!uid) {
    throw new Error('Error de autenticación con Odoo');
  }
  cachedUid = uid;
  return uid;
}

app.use(express.json());

// Endpoint server-side de solo lectura hacia Odoo JSON-RPC (sin exponer credenciales al navegador)
app.post('/api/odoo/call', async (req, res) => {
  const { model, method, args = [], kwargs = {} } = req.body || {};
  if (!ALLOWED_MODELS.has(model) || !ALLOWED_METHODS.has(method)) {
    return res.status(403).json({ error: 'Operación no permitida en Odoo' });
  }
  try {
    let uid = await getOdooUid();
    try {
      const result = await odooJsonRpc('object', 'execute_kw', [ODOO_DB, uid, ODOO_API_KEY, model, method, args, kwargs]);
      return res.json({ result });
    } catch (err) {
      cachedUid = null;
      uid = await getOdooUid(true);
      const result = await odooJsonRpc('object', 'execute_kw', [ODOO_DB, uid, ODOO_API_KEY, model, method, args, kwargs]);
      return res.json({ result });
    }
  } catch (err) {
    console.error('[vitrina/odoo] Error:', err.message);
    return res.status(500).json({ error: err.message || 'Error consultando Odoo' });
  }
});

// Servir los archivos estáticos generados por Vite
app.use(express.static(path.join(__dirname, 'dist')));

// Cualquier otra ruta la maneja React
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'dist', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`Proxy server is running on port ${PORT}`);
});
