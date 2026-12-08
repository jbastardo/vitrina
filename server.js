import crypto from 'node:crypto';
import fs from 'node:fs';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

const PORT = process.env.PORT || 80;
const ODOO_URL = (process.env.ODOO_URL || 'https://www.onprotec.shop').replace(/\/+$/, '');
const ODOO_DB = process.env.ODOO_DB || 'binaural-dev-onprotec-16-release-8815487';
const ODOO_USERNAME = process.env.ODOO_USERNAME || '';
const ODOO_API_KEY = process.env.ODOO_API_KEY || '';

const JWT_SECRET = process.env.JWT_SECRET || '';
const APP_ACCESS_TOKEN = process.env.APP_ACCESS_TOKEN || '';
const APP_TOTP_SECRET = process.env.APP_TOTP_SECRET || '';
const COOKIE_NAME = 'onp_vitrina_session';
const PENDING_2FA_COOKIE = 'onp_vitrina_2fa_pending';
const TOTP_ISSUER = 'OnProtec Vitrina';
const USERS_STORE_PATH = process.env.USERS_STORE_PATH || path.join(__dirname, 'data', 'users.json');
const SESSION_TTL_SECONDS = 12 * 60 * 60;
const PENDING_2FA_TTL_SECONDS = 10 * 60;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const MAX_LOGIN_ATTEMPTS = 10;

const ALLOWED_MODELS = new Set(['product.product', 'stock.quant']);
const ALLOWED_METHODS = new Set(['search_read']);
const ALLOWED_FIELDS_BY_MODEL = {
  'product.product': [
    'id',
    'display_name',
    'default_code',
    'qty_available',
    'list_price',
    'sales_count',
    'purchased_product_qty',
    'categ_id',
    'brand_id',
    'esl_tag_ids',
    'x_studio_esl',
  ],
  'stock.quant': ['product_id', 'quantity', 'lot_id', 'create_date'],
};

let cachedUid = null;
const loginAttempts = new Map();

function formatCaracasTime(date = new Date()) {
  return new Intl.DateTimeFormat('es-VE', {
    timeZone: 'America/Caracas',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  }).format(date);
}

function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim();
  }
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

function constantTimeEquals(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const hashA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return a.length === b.length && crypto.timingSafeEqual(hashA, hashB);
}

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function generateTotpSecret(numBytes = 20) {
  const buf = crypto.randomBytes(numBytes);
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

function buildOtpAuthUri(issuer, email, secret) {
  const label = encodeURIComponent(`${issuer}:${email}`);
  const iss = encodeURIComponent(issuer);
  return `otpauth://totp/${label}?secret=${encodeURIComponent(secret)}&issuer=${iss}&algorithm=SHA1&digits=6&period=30`;
}

function hashUserPassword(plain) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(plain, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

function verifyUserPasswordHash(plain, stored) {
  if (!plain || !stored || !stored.startsWith('scrypt$')) return false;
  const parts = stored.split('$');
  if (parts.length !== 3) return false;
  try {
    const expected = Buffer.from(parts[2], 'hex');
    const actual = crypto.scryptSync(plain, parts[1], 64);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

function loadUsersStore() {
  try {
    if (!fs.existsSync(USERS_STORE_PATH)) return {};
    const raw = fs.readFileSync(USERS_STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (err) {
    console.warn('[vitrina/users] No se pudo leer users.json:', err.message);
    return {};
  }
}

function saveUsersStore(store) {
  const dir = path.dirname(USERS_STORE_PATH);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${USERS_STORE_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
  fs.renameSync(tmp, USERS_STORE_PATH);
}

function signPending2faJwt(email) {
  if (!JWT_SECRET) throw new Error('JWT_SECRET no configurado');
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = base64UrlEncode(
    JSON.stringify({ purpose: 'pending_2fa', email, app: 'vitrina', iat: now, exp: now + PENDING_2FA_TTL_SECONDS })
  );
  const data = `${header}.${payload}`;
  const sig = base64UrlEncode(crypto.createHmac('sha256', JWT_SECRET).update(data).digest());
  return `${data}.${sig}`;
}

function verifyPending2faJwt(token) {
  if (!JWT_SECRET || !token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, payload, sig] = parts;
  const expectedSig = base64UrlEncode(
    crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${payload}`).digest()
  );
  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) return null;
  try {
    const parsed = JSON.parse(base64UrlDecode(payload));
    const now = Math.floor(Date.now() / 1000);
    if (!parsed || parsed.purpose !== 'pending_2fa' || parsed.app !== 'vitrina' || typeof parsed.email !== 'string') return null;
    if (typeof parsed.exp !== 'number' || parsed.exp <= now) return null;
    return parsed;
  } catch {
    return null;
  }
}

function buildNamedCookieHeader(req, name, value, maxAgeSeconds) {
  const isSecure =
    req.secure ||
    req.headers['x-forwarded-proto'] === 'https' ||
    process.env.NODE_ENV === 'production';
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (isSecure) parts.push('Secure');
  return parts.join('; ');
}

function decodeBase32(secret) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const cleaned = String(secret || '')
    .toUpperCase()
    .replace(/[\s=-]+/g, '');
  if (!cleaned) return null;

  let bits = 0;
  let value = 0;
  const out = [];
  for (let i = 0; i < cleaned.length; i++) {
    const idx = alphabet.indexOf(cleaned[i]);
    if (idx === -1) return null;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function generateTotpCode(keyBuf, counter) {
  const counterBuf = Buffer.alloc(8);
  const high = Math.floor(counter / 0x100000000);
  const low = counter >>> 0;
  counterBuf.writeUInt32BE(high, 0);
  counterBuf.writeUInt32BE(low, 4);

  const hmac = crypto.createHmac('sha1', keyBuf).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);

  return String(binary % 1000000).padStart(6, '0');
}

function verifyTotp(code, secretBase32) {
  const normalized = String(code || '').trim();
  if (!/^\d{6}$/.test(normalized)) return false;
  const keyBuf = decodeBase32(secretBase32);
  if (!keyBuf || keyBuf.length === 0) return false;

  const currentStep = Math.floor(Date.now() / 1000 / 30);
  const candidateBuf = Buffer.from(normalized, 'utf8');
  let matched = false;
  for (const offset of [-1, 0, 1]) {
    const expected = generateTotpCode(keyBuf, currentStep + offset);
    const expectedBuf = Buffer.from(expected, 'utf8');
    if (crypto.timingSafeEqual(candidateBuf, expectedBuf)) {
      matched = true;
    }
  }
  return matched;
}

function base64UrlEncode(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(input) {
  const padded = String(input).replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + '='.repeat(padLen), 'base64').toString('utf8');
}

function signSessionJwt(email) {
  if (!JWT_SECRET) {
    throw new Error('JWT_SECRET no configurado');
  }
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = base64UrlEncode(
    JSON.stringify({
      sub: email,
      email,
      app: 'vitrina',
      iat: now,
      exp: now + SESSION_TTL_SECONDS,
    })
  );
  const data = `${header}.${payload}`;
  const sig = base64UrlEncode(crypto.createHmac('sha256', JWT_SECRET).update(data).digest());
  return `${data}.${sig}`;
}

function verifySessionJwt(token) {
  if (!JWT_SECRET || !token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, payload, sig] = parts;
  const expectedSig = base64UrlEncode(
    crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${payload}`).digest()
  );
  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(base64UrlDecode(payload));
    const now = Math.floor(Date.now() / 1000);
    if (!parsed || typeof parsed.email !== 'string' || typeof parsed.exp !== 'number') {
      return null;
    }
    if (parsed.exp <= now || parsed.app !== 'vitrina') {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function parseCookies(req) {
  const header = req.headers.cookie;
  const cookies = {};
  if (!header || typeof header !== 'string') return cookies;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      cookies[key] = decodeURIComponent(val);
    } catch {
      cookies[key] = val;
    }
  }
  return cookies;
}

function buildCookieHeader(req, value, maxAgeSeconds) {
  const isSecure =
    req.secure ||
    req.headers['x-forwarded-proto'] === 'https' ||
    process.env.NODE_ENV === 'production';
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(value)}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (isSecure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

function getAuthenticatedSession(req) {
  const cookies = parseCookies(req);
  return verifySessionJwt(cookies[COOKIE_NAME]);
}

function requireAuth(req, res, next) {
  const session = getAuthenticatedSession(req);
  if (!session) {
    return res.status(401).json({ error: 'No autenticado' });
  }
  req.userSession = session;
  return next();
}

function isRateLimited(ip) {
  const now = Date.now();
  const entry = loginAttempts.get(ip);
  if (!entry) return false;
  if (now > entry.resetAt) {
    loginAttempts.delete(ip);
    return false;
  }
  return entry.count >= MAX_LOGIN_ATTEMPTS;
}

function recordFailedLogin(ip) {
  const now = Date.now();
  if (loginAttempts.size > 500) {
    for (const [k, v] of loginAttempts.entries()) {
      if (now > v.resetAt) loginAttempts.delete(k);
    }
  }
  const entry = loginAttempts.get(ip);
  if (!entry || now > entry.resetAt) {
    loginAttempts.set(ip, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
  } else {
    entry.count += 1;
  }
}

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

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (req.path.startsWith('/api/')) {
    res.setHeader('Cache-Control', 'no-store');
  }
  next();
});

app.use(express.json({ limit: '1mb' }));

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok' });
});

app.post('/api/auth/login', (req, res) => {
  const ip = getClientIp(req);
  if (isRateLimited(ip)) {
    return res.status(429).json({ error: 'Demasiados intentos fallidos. Espera unos minutos.' });
  }

  if (!JWT_SECRET || !APP_ACCESS_TOKEN) {
    console.error(`[vitrina/audit] ${formatCaracasTime()} AUTH_MISCONFIGURED ip=${ip}`);
    return res.status(503).json({ error: 'Autenticación no configurada en el servidor' });
  }

  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password ?? req.body?.token ?? '');

  const emailValid = /^[^\s@]+@onprotec\.com$/.test(email);
  if (!emailValid || !password) {
    recordFailedLogin(ip);
    return res.status(401).json({ error: 'Usa tu correo @onprotec.com y contraseña válida' });
  }

  const users = loadUsersStore();
  const userRec = users[email] || {};
  const passwordValid = userRec.passwordHash
    ? verifyUserPasswordHash(password, userRec.passwordHash)
    : constantTimeEquals(password, APP_ACCESS_TOKEN);

  if (!passwordValid) {
    recordFailedLogin(ip);
    console.warn(`[vitrina/audit] ${formatCaracasTime()} LOGIN_FAIL ip=${ip} email=${email}`);
    return res.status(401).json({ error: 'Correo o contraseña incorrectos' });
  }

  loginAttempts.delete(ip);
  const pendingJwt = signPending2faJwt(email);
  res.setHeader('Set-Cookie', buildNamedCookieHeader(req, PENDING_2FA_COOKIE, pendingJwt, PENDING_2FA_TTL_SECONDS));

  if (userRec.totpEnabled && userRec.totpSecret) {
    return res.json({
      require2faVerify: true,
      email,
      hasPersonalPassword: Boolean(userRec.passwordHash),
    });
  }

  const secret = userRec.totpSecret || generateTotpSecret();
  if (!userRec.totpSecret) {
    users[email] = { ...userRec, totpSecret: secret, totpEnabled: false, updatedAt: new Date().toISOString() };
    saveUsersStore(users);
  }
  return res.json({
    require2faSetup: true,
    email,
    secret,
    otpauthUri: buildOtpAuthUri(TOTP_ISSUER, email, secret),
    hasPersonalPassword: Boolean(userRec.passwordHash),
  });
});

app.post('/api/auth/2fa/verify', (req, res) => {
  const ip = getClientIp(req);
  const cookies = parseCookies(req);
  const pending = verifyPending2faJwt(cookies[PENDING_2FA_COOKIE]);
  if (!pending) {
    return res.status(401).json({ error: 'Sesión 2FA expirada. Inicia sesión nuevamente.' });
  }

  const email = pending.email;
  const totp = String(req.body?.totp || req.body?.code || '').trim();
  const newPassword = String(req.body?.newPassword || '').trim();

  const users = loadUsersStore();
  const userRec = users[email] || {};
  const personalValid = userRec.totpSecret ? verifyTotp(totp, userRec.totpSecret) : false;
  const legacyValid = !userRec.totpEnabled && APP_TOTP_SECRET ? verifyTotp(totp, APP_TOTP_SECRET) : false;

  if (!personalValid && !legacyValid) {
    recordFailedLogin(ip);
    console.warn(`[vitrina/audit] ${formatCaracasTime()} 2FA_FAIL ip=${ip} email=${email}`);
    return res.status(401).json({ error: 'Código 2FA inválido. Verifica Google Authenticator o Authy.' });
  }

  if (newPassword && newPassword.length < 8) {
    return res.status(400).json({ error: 'La nueva clave personal debe tener al menos 8 caracteres.' });
  }

  const updatedRec = {
    ...userRec,
    totpSecret: userRec.totpSecret || generateTotpSecret(),
    totpEnabled: true,
    updatedAt: new Date().toISOString(),
  };
  if (newPassword) {
    updatedRec.passwordHash = hashUserPassword(newPassword);
  }
  users[email] = updatedRec;
  saveUsersStore(users);

  const jwt = signSessionJwt(email);
  res.setHeader('Set-Cookie', [
    buildNamedCookieHeader(req, PENDING_2FA_COOKIE, '', 0),
    buildCookieHeader(req, jwt, SESSION_TTL_SECONDS),
  ]);
  console.log(`[vitrina/audit] ${formatCaracasTime()} LOGIN_OK ip=${ip} email=${email}`);
  return res.json({
    authenticated: true,
    email,
    hasPersonalPassword: Boolean(updatedRec.passwordHash),
  });
});

app.post('/api/auth/change-password', requireAuth, (req, res) => {
  const email = req.userSession.email;
  const currentPassword = String(req.body?.currentPassword || '');
  const newPassword = String(req.body?.newPassword || '').trim();

  if (!currentPassword || !newPassword) {
    return res.status(400).json({ error: 'Ingresa tu clave actual y la nueva clave personal.' });
  }
  if (newPassword.length < 8) {
    return res.status(400).json({ error: 'La nueva clave personal debe tener al menos 8 caracteres.' });
  }

  const users = loadUsersStore();
  const userRec = users[email] || {};
  const validCurrent = userRec.passwordHash
    ? verifyUserPasswordHash(currentPassword, userRec.passwordHash)
    : constantTimeEquals(currentPassword, APP_ACCESS_TOKEN);

  if (!validCurrent) {
    return res.status(401).json({ error: 'La clave actual es incorrecta.' });
  }

  users[email] = {
    ...userRec,
    passwordHash: hashUserPassword(newPassword),
    updatedAt: new Date().toISOString(),
  };
  saveUsersStore(users);
  console.log(`[vitrina/audit] ${formatCaracasTime()} PASSWORD_CHANGED ip=${getClientIp(req)} email=${email}`);
  return res.json({ ok: true, hasPersonalPassword: true });
});

app.get('/api/auth/me', (req, res) => {
  const session = getAuthenticatedSession(req);
  if (!session) {
    return res.status(401).json({ error: 'No autenticado' });
  }
  const users = loadUsersStore();
  return res.json({
    authenticated: true,
    email: session.email,
    hasPersonalPassword: Boolean(users[session.email]?.passwordHash),
  });
});

app.post('/api/auth/logout', (req, res) => {
  const session = getAuthenticatedSession(req);
  if (session) {
    console.log(`[vitrina/audit] ${formatCaracasTime()} LOGOUT ip=${getClientIp(req)} email=${session.email}`);
  }
  res.setHeader('Set-Cookie', [
    buildNamedCookieHeader(req, PENDING_2FA_COOKIE, '', 0),
    buildCookieHeader(req, '', 0),
  ]);
  return res.json({ ok: true });
});

// Endpoint server-side autenticado y de solo lectura hacia Odoo JSON-RPC
app.post('/api/odoo/call', requireAuth, async (req, res) => {
  const { model, method, args = [], kwargs = {} } = req.body || {};
  if (!ALLOWED_MODELS.has(model) || !ALLOWED_METHODS.has(method)) {
    return res.status(403).json({ error: 'Operación no permitida en Odoo' });
  }

  const allowedFields = ALLOWED_FIELDS_BY_MODEL[model];
  const allowedSet = new Set(allowedFields);
  const safeKwargs = kwargs && typeof kwargs === 'object' && !Array.isArray(kwargs) ? { ...kwargs } : {};

  if (!Array.isArray(safeKwargs.fields) || safeKwargs.fields.length === 0) {
    safeKwargs.fields = [...allowedFields];
  } else {
    const invalidField = safeKwargs.fields.find((f) => typeof f !== 'string' || !allowedSet.has(f));
    if (invalidField !== undefined) {
      return res.status(403).json({ error: 'Campos no permitidos en Odoo' });
    }
  }

  try {
    let uid = await getOdooUid();
    try {
      const result = await odooJsonRpc('object', 'execute_kw', [ODOO_DB, uid, ODOO_API_KEY, model, method, args, safeKwargs]);
      console.log(`[vitrina/audit] ${formatCaracasTime()} ODOO_READ email=${req.userSession.email} model=${model}`);
      return res.json({ result });
    } catch (err) {
      cachedUid = null;
      uid = await getOdooUid(true);
      const result = await odooJsonRpc('object', 'execute_kw', [ODOO_DB, uid, ODOO_API_KEY, model, method, args, safeKwargs]);
      console.log(`[vitrina/audit] ${formatCaracasTime()} ODOO_READ email=${req.userSession.email} model=${model}`);
      return res.json({ result });
    }
  } catch (err) {
    console.error(`[vitrina/audit] ${formatCaracasTime()} ODOO_ERROR email=${req.userSession.email} msg=${err.message}`);
    return res.status(500).json({ error: 'Error consultando Odoo' });
  }
});

// Servir los archivos estáticos generados por Vite
app.use(express.static(path.join(__dirname, 'dist')));

// Cualquier otra ruta la maneja React
app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, 'dist', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`[vitrina/audit] ${formatCaracasTime()} Proxy server listening on port ${PORT}`);
});
