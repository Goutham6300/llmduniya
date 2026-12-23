require('dotenv').config({ override: true });
if (process.env.E2E === '1') {
  if (process.env.E2E_PORT) process.env.PORT = process.env.E2E_PORT;
  delete process.env.REDIS_URL;
}
process.on('uncaughtException', (err) => {
  console.error('❌ UNCAUGHT EXCEPTION:', err);
  process.exit(1);
});

process.on('unhandledRejection', (reason, promise) => {
  console.error('❌ UNHANDLED REJECTION at:', promise, 'reason:', reason);
});
const express = require('express');
const session = require('express-session');
const { OAuth2Client } = require('google-auth-library');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const OpenAI = require('openai');
const Anthropic = require('@anthropic-ai/sdk');
const Razorpay = require('razorpay');
const crypto = require('crypto');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { createClient } = require('redis');
const { RedisStore } = require("connect-redis");
const { RedisStore: RateLimitRedisStore } = require("rate-limit-redis");

const db = require('./database');
const metrics = require('./metrics');
let getRelevantContext, maybeSaveMemory, buildMemoryPrompt, warmupEmbedder;
try {
  ({ getRelevantContext, maybeSaveMemory, buildMemoryPrompt } = require('./services/memory'));
  ({ warmupEmbedder } = require('./services/embedding'));
} catch (e) {
  console.error('⚠️ ./services/memory could not be loaded, memory is disabled:', e.message);
  getRelevantContext = async () => [];
  maybeSaveMemory = async () => {};
  buildMemoryPrompt = () => '';
  warmupEmbedder = async () => {};
}
const { createKeyPool } = require('./lib/keyPool');
const {
  USD_TO_INR, OUTPUT_RESERVE_TOKENS, inrFor, priceFor, getEnabledModel,
  getModelCatalog, refreshModelCatalog, contextPolicyFor, countTokens
} = require('./lib/catalog');
const { encryptSecret, decryptSecret } = require('./lib/secrets');
const { PREFERENCE_OPTIONS, preferenceInstructions } = require('./lib/prefs');
const registerChat = require('./routes/chat');
const registerAgent = require('./routes/agent');
const registerAdmin = require('./routes/admin');
const { wavToMp4, isPcmWav16kMono } = require('./speechAudio');
const { greetingForRequest } = require('./regionGreeting');
const { checkPromptInjection, checkAttack, sanitizeInput } = require('./security');
const ipBlocklist = require('./services/ipBlocklist');
const { Sandbox } = require('@e2b/code-interpreter');
const app = express();
const PORT = process.env.PORT || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

if (IS_PROD) {
  const missing = ['DATABASE_URL', 'REDIS_URL', 'SESSION_SECRET', 'GOOGLE_CLIENT_ID', 'RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET'].filter(k => !process.env[k]);
  if (missing.length) { console.error('❌ FATAL: missing env vars: ' + missing.join(', ')); process.exit(1); }
  if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET === 'dev-only-session-secret' || process.env.SESSION_SECRET.length < 32) {
    console.error('❌ FATAL: SESSION_SECRET must be a unique string of at least 32 characters.');
    process.exit(1);
  }
  if (!process.env.ENCRYPTION_KEY) console.warn('⚠️ ENCRYPTION_KEY is not set, so SESSION_SECRET is used as the encryption key. If you set ENCRYPTION_KEY, use the SAME value you use today or old chats become unreadable.');
}

const SPEECH_FEE_INR = 1.00;
const UTILITY_MODEL = process.env.UTILITY_MODEL || 'gpt-4o-mini';

// --- REDIS SETUP ---
const USE_REDIS = !!process.env.REDIS_URL;
const redisClient = USE_REDIS ? createClient({
  url: process.env.REDIS_URL,
  socket: { connectTimeout: 10000, reconnectStrategy: (n) => Math.min(n * 200, 3000) }
}) : null;
let redisReady = Promise.resolve();
if (USE_REDIS) {
  redisClient.on('error', (err) => console.log('❌ Redis Client Error', err.message));
  redisReady = redisClient.connect()
    .then(() => console.log('✅ Connected to Redis'))
    .catch((err) => {
      console.error('❌ Redis connection failed:', err.message);
      if (IS_PROD) process.exit(1);
    });
} else {
  console.warn('⚠️ REDIS_URL not set: using in-memory sessions and rate limits (local development only).');
}

if (!process.env.GROK_KEY_1 && (process.env.XAI_API_KEY || process.env.GROK_API_KEY)) {
  process.env.GROK_KEY_1 = process.env.XAI_API_KEY || process.env.GROK_API_KEY;
}
if (!process.env.GEMINI_KEY_1 && process.env.GEMINI_API_KEY) {
  process.env.GEMINI_KEY_1 = process.env.GEMINI_API_KEY;
}
if (!process.env.LOCAL_KEY_1) {
  process.env.LOCAL_KEY_1 = process.env.LOCAL_API_KEY || 'ollama';
}

const PROVIDERS = ['openai', 'anthropic', 'deepseek', 'grok', 'gemini', 'local', 'openrouter', 'custom'];
const openaiPool = createKeyPool('OPENAI_KEY', OpenAI);
const anthropicPool = createKeyPool('ANTHROPIC_KEY', Anthropic);
const deepseekPool = createKeyPool('DEEPSEEK_KEY', OpenAI, { baseURL: "https://api.deepseek.com" });
const grokPool = createKeyPool('GROK_KEY', OpenAI, { baseURL: 'https://api.x.ai/v1' });
const geminiPool = createKeyPool('GEMINI_KEY', OpenAI, { baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai/' });
const localBaseURL = process.env.LOCAL_BASE_URL || process.env.OLLAMA_BASE_URL || "http://127.0.0.1:11434/v1";
const localPool = createKeyPool('LOCAL_KEY', OpenAI, { 
    baseURL: localBaseURL, timeout: 300000
});
const openrouterPool = createKeyPool('OPENROUTER_KEY', OpenAI, { baseURL: 'https://openrouter.ai/api/v1' });
const customPool = createKeyPool('CUSTOM_KEY', OpenAI);

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY || process.env.OPENAI_KEY_1 || 'missing' });
const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_KEY_1 || 'missing' });
const deepseek = new OpenAI({ apiKey: process.env.DEEPSEEK_API_KEY || process.env.DEEPSEEK_KEY_1 || 'missing', baseURL: "https://api.deepseek.com" });
const grok = new OpenAI({ apiKey: process.env.GROK_KEY_1 || process.env.XAI_API_KEY || 'missing', baseURL: 'https://api.x.ai/v1' });
const gemini = new OpenAI({ apiKey: process.env.GEMINI_KEY_1 || process.env.GEMINI_API_KEY || 'missing', baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai/' });
const local = new OpenAI({ apiKey: process.env.LOCAL_KEY_1 || 'ollama', baseURL: localBaseURL, timeout: 300000 });
const openrouter = new OpenAI({ apiKey: process.env.OPENROUTER_API_KEY || process.env.OPENROUTER_KEY_1 || 'missing', baseURL: 'https://openrouter.ai/api/v1' });

function openaiCompatFor(provider, customBaseUrl) {
  if (customBaseUrl) {
    const key = (provider === 'local' ? (process.env.LOCAL_KEY_1 || 'ollama') : (process.env[`${String(provider).toUpperCase()}_KEY_1`] || process.env.OPENAI_API_KEY || 'ollama'));
    const client = new OpenAI({ apiKey: key, baseURL: customBaseUrl, timeout: 300000 });
    return { pool: { hasKeys: () => true, runWithRetry: (fn) => fn(client), getClient: () => client }, fallback: client };
  }
  if (provider === 'grok') return { pool: grokPool, fallback: grok };
  if (provider === 'gemini') return { pool: geminiPool, fallback: gemini };
  if (provider === 'deepseek') return { pool: deepseekPool, fallback: deepseek };
  if (provider === 'local') return { pool: localPool, fallback: local }; 
  if (provider === 'openrouter') return { pool: openrouterPool, fallback: openrouter };
  if (provider === 'custom' && customPool.hasKeys()) return { pool: customPool, fallback: openai };
  return { pool: openaiPool, fallback: openai };
}

async function reloadProviderKeys() {
  const result = await db.query(`SELECT id, provider, label, key_ciphertext FROM provider_keys WHERE enabled = TRUE ORDER BY id`);
  const grouped = Object.fromEntries(PROVIDERS.map((p) => [p, []]));
  for (const row of result.rows) {
    if (!grouped[row.provider]) continue;
    try {
      grouped[row.provider].push({ id: row.id, label: row.label, secret: decryptSecret(row.key_ciphertext) });
    } catch (error) {
      console.error(`Could not decrypt provider key ${row.id}`);
    }
  }
  openaiPool.setDbKeys(grouped.openai);
  anthropicPool.setDbKeys(grouped.anthropic);
  deepseekPool.setDbKeys(grouped.deepseek);
  grokPool.setDbKeys(grouped.grok);
  geminiPool.setDbKeys(grouped.gemini);
  localPool.setDbKeys(grouped.local || []);
  openrouterPool.setDbKeys(grouped.openrouter || []);
  customPool.setDbKeys(grouped.custom || []);
}

function deltaText(delta) {
  if (!delta) return '';
  if (typeof delta.content === 'string') return delta.content;
  if (Array.isArray(delta.content)) {
    return delta.content.map((part) => (typeof part === 'string' ? part : (part && (part.text || part.content)) || '')).join('');
  }
  return '';
}
const razorpay = (process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET)
  ? new Razorpay({ key_id: process.env.RAZORPAY_KEY_ID, key_secret: process.env.RAZORPAY_KEY_SECRET })
  : (console.warn('⚠️ Razorpay keys missing: payments disabled.'), null);

// --- SECURITY MIDDLEWARE ---
app.set('trust proxy', 1);
app.disable('x-powered-by');

const CSP_ENFORCE = process.env.CSP_ENFORCE === 'true';
app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    reportOnly: process.env.CSP_ENFORCE === 'false' ? true : (IS_PROD ? false : !CSP_ENFORCE),
    directives: {
      defaultSrc: ["'self'", 'blob:'],
      scriptSrc: ["'self'", "'unsafe-inline'", 'blob:', 'https://cdn.jsdelivr.net', 'https://cdnjs.cloudflare.com', 'https://accounts.google.com', 'https://checkout.razorpay.com'],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com', 'https://cdn.jsdelivr.net', 'https://cdnjs.cloudflare.com', 'https://accounts.google.com'],
      fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
      imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
      mediaSrc: ["'self'", 'blob:', 'data:'],
      connectSrc: ["'self'", 'wss://streaming.assemblyai.com', 'https://accounts.google.com', 'https://api.razorpay.com', 'https://lumberjack.razorpay.com', 'https://cdn.jsdelivr.net'],
      frameSrc: ["'self'", 'https://accounts.google.com', 'https://api.razorpay.com', 'https://checkout.razorpay.com'],
      workerSrc: ["'self'", 'blob:', 'data:', 'https://cdn.jsdelivr.net'],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      frameAncestors: ["'self'"]
    }
  },
  crossOriginEmbedderPolicy: false,
  crossOriginResourcePolicy: false,
  crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' }
}));

const googleClient = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);

const allowedOrigins = new Set([
  'http://localhost:3000',
  'https://llmduniya.onrender.com',
  'https://llmduniya.com',
  'https://www.llmduniya.com',
  ...(process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean)
]);
function originAllowed(req, origin) {
  if (allowedOrigins.has(origin)) return true;
  try { return new URL(origin).host === req.headers.host; } catch (e) { return false; }
}

app.use(cors((req, cb) => {
  const origin = req.headers.origin;
  cb(null, { origin: !origin || originAllowed(req, origin), credentials: true });
}));

app.use('/api', (req, res, next) => {
  const hasBearer = /^Bearer /i.test(req.headers['authorization'] || '');
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.headers.origin;
  if (origin && !originAllowed(req, origin)) return res.status(403).json({ error: 'CSRF protection: origin not allowed' });
  if (hasBearer) return next();
  if (req.headers['x-requested-with'] !== 'XMLHttpRequest') {
    return res.status(403).json({ error: 'CSRF protection: Missing X-Requested-With header' });
  }
  next();
});

app.use(express.json({
  limit: '12mb',
  verify: (req, res, buf) => { if (req.originalUrl.startsWith('/webhooks/')) req.rawBody = buf; }
}));

// --- STARTUP GATE ---
let appReady = false;
app.use((req, res, next) => {
  if (appReady || req.path === '/health') return next();
  res.set('Retry-After', '5');
  if (req.originalUrl.startsWith('/api') || req.originalUrl.startsWith('/auth')) return res.status(503).json({ error: 'Server is starting. Please retry in a few seconds.' });
  res.status(503).send('Server is starting. Please refresh in a few seconds.');
});

// --- IP BLOCKLIST GATE ---
// Reject requests from IPs that were blocked after an attack pattern was
// detected. Admins (the admin path) are exempt so they can manage blocks.
app.use((req, res, next) => {
  if (req.path.startsWith(ADMIN_PATH)) return next();
  if (ipBlocklist.isBlocked(req.ip)) {
    const info = ipBlocklist.blockInfo(req.ip);
    const until = info && info.until ? new Date(info.until).toUTCString() : 'indefinitely';
    if (req.originalUrl.startsWith('/api') || req.originalUrl.startsWith('/auth')) {
      return res.status(403).json({ error: `Access blocked due to suspicious activity. Blocked until ${until}.` });
    }
    return res.status(403).type('text').send(`Access blocked due to suspicious activity. Blocked until ${until}.`);
  }
  next();
});

// --- TIMING MIDDLEWARE ---
app.use((req, res, next) => {
  if (req.originalUrl.startsWith('/api/chat')) return next();
  const start = Date.now();
  res.on('finish', () => {
    const ms = Date.now() - start;
    metrics.record('http_request', ms, {
      method: req.method,
      path: req.originalUrl.split('?')[0],
      status: res.statusCode
    });
  });
  next();
});

// --- RATE LIMITERS ---
const limiters = {};
const limit = (name) => (req, res, next) => (limiters[name] ? limiters[name](req, res, next) : next());
function makeLimiter(name, windowMs, max, message) {
  return rateLimit({
    ...(USE_REDIS ? { store: new RateLimitRedisStore({ sendCommand: (...args) => redisClient.sendCommand(args), prefix: `rl:${name}:` }) } : {}),
    windowMs, max, standardHeaders: true, legacyHeaders: false,
    message: { error: message }
  });
}
function createLimiters() {
  limiters.chat = makeLimiter('chat', 60 * 1000, 20, 'Too many requests. Please wait a minute before trying again.');
  limiters.auth = makeLimiter('auth', 15 * 60 * 1000, 30, 'Too many sign-in attempts. Please try again later.');
  limiters.keys = makeLimiter('keys', 60 * 60 * 1000, 10, 'Too many key requests. Please try again later.');
  limiters.speech = makeLimiter('speech', 60 * 1000, 20, 'Too many speech requests. Please wait a minute.');
  limiters.payment = makeLimiter('payment', 60 * 60 * 1000, 30, 'Too many payment attempts. Please try again later.');
  limiters.agent = makeLimiter('agent', 60 * 1000, 8, 'Too many agent runs. Please wait a minute.');
}

// --- SESSION ---
app.use(session({
  store: USE_REDIS ? new RedisStore({ client: redisClient }) : undefined,
  secret: process.env.SESSION_SECRET || 'dev-only-session-secret',
  resave: false,
  saveUninitialized: false,
  cookie: {
    secure: IS_PROD ? 'auto' : false,
    httpOnly: true,
    maxAge: 24 * 60 * 60 * 1000,
    sameSite: 'lax'
  }
}));

// --- HELPERS ---
const safeNumber = (val) => { const num = parseFloat(val); return isNaN(num) ? 0 : num; };

function adminEmails() {
  return (process.env.ADMIN_EMAILS || '').split(',').map(email => email.trim().toLowerCase()).filter(Boolean);
}
function isAdminEmail(email) {
  return adminEmails().includes(String(email || '').toLowerCase());
}
// Optional private mode: set ALLOWED_LOGIN_EMAILS to a comma-separated list to
// restrict sign-in to those accounts. Leave it empty to allow any verified Google account.
function allowedLoginEmails() {
  return (process.env.ALLOWED_LOGIN_EMAILS || '').split(',').map(e => e.trim().toLowerCase()).filter(Boolean);
}
function isAllowedAccount(email) {
  const list = allowedLoginEmails();
  return !list.length || list.includes(String(email || '').trim().toLowerCase());
}
app.use((req, res, next) => {
  const user = req.session && req.session.user;
  if (!user || !user.email || isAllowedAccount(user.email)) return next();
  const e2e = process.env.NODE_ENV !== 'production' && process.env.E2E_LOGIN === '1' && String(user.email).endsWith('@llmduniya.test');
  if (e2e) return next();
  req.session.destroy(() => {
    res.clearCookie('connect.sid');
    if (req.path.startsWith('/api') || req.path.startsWith('/auth')) {
      return res.status(403).json({ error: 'This account is not allowed.' });
    }
    return res.redirect('/login');
  });
});
let ADMIN_PATH = (process.env.ADMIN_PATH || '').trim();
if (!ADMIN_PATH) {
  ADMIN_PATH = '/' + crypto.randomBytes(12).toString('hex');
  console.warn('⚠️ ADMIN_PATH is not set. Using a random path for this run.');
}
if (!ADMIN_PATH.startsWith('/')) ADMIN_PATH = '/' + ADMIN_PATH;
ADMIN_PATH = ADMIN_PATH.replace(/\/$/, '');
if (!adminEmails().length) console.warn('⚠️ ADMIN_EMAILS is not set. Nobody can open the admin console.');

function adminIpOk(req) {
  const list = (process.env.ADMIN_IP_ALLOWLIST || '').split(',').map(s => s.trim()).filter(Boolean);
  return !list.length || list.includes(req.ip);
}
function requireAdmin(req, res, next) {
  if (!adminIpOk(req) || !req.session.user || !isAdminEmail(req.session.user.email)) {
    return res.status(404).json({ error: 'Not found' });
  }
  next();
}
function auditAdmin(action) {
  return (req, res, next) => {
    db.query('INSERT INTO admin_audit (admin_email, action, target, ip) VALUES ($1, $2, $3, $4)',
      [req.session.user.email, action, String(req.params.id || ''), req.ip]).catch(() => {});
    next();
  };
}

const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
function safeEqual(a, b) {
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
function loginSession(req, user, cb) {
  req.session.regenerate((err) => {
    if (err) return cb(err);
    req.session.user = user;
    req.session.save(cb);
  });
}
const balanceCol = (isInst) => (isInst ? 'credits' : 'wallet_balance');
function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.filter(p => p && p.type === 'text').map(p => p.text || '').join('');
  return '';
}
// --- PAGE ROUTING ---
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.get('/login', (req, res) => res.sendFile(path.join(__dirname, 'public', 'login.html')));
app.get('/pricing', (req, res) => res.sendFile(path.join(__dirname, 'public', 'pricing.html')));
app.get('/buy', (req, res) => res.sendFile(path.join(__dirname, 'public', 'buy.html')));
app.get('/settings', (req, res) => {
  if (!req.session.user) return res.redirect('/login');
  res.sendFile(path.join(__dirname, 'public', 'settings.html'));
});
app.get('/privacy', (req, res) => res.sendFile(path.join(__dirname, 'public', 'privacy.html')));
app.get('/terms', (req, res) => res.sendFile(path.join(__dirname, 'public', 'terms.html')));
app.get('/refund', (req, res) => res.sendFile(path.join(__dirname, 'public', 'refund.html')));

app.get(['/playground', '/playground/:id'], (req, res) => {
  if (!req.session.user) return res.redirect('/login');

  const rawId = req.params.id || null;
  const chatIdFromUrl = rawId && /^[A-Za-z0-9_-]{1,64}$/.test(rawId) ? rawId : null;
  const filePath = path.join(__dirname, 'public', 'dashboard.html');

  fs.readFile(filePath, 'utf8', (err, html) => {
    if (err) return res.status(500).send('Error loading dashboard');

    const injectedScript = `<script>window.INITIAL_CHAT_ID = ${JSON.stringify(chatIdFromUrl).replace(/</g, '\\u003c')};</script>`;
    const modifiedHtml = html.replace('</head>', `${injectedScript}</head>`);

    res.send(modifiedHtml);
  });
});

app.get('/usage', (req, res) => {
  if (!req.session.user) return res.redirect('/login');
  res.sendFile(path.join(__dirname, 'public', 'usage.html'));
});
app.get('/api-keys', (req, res) => {
  if (!req.session.user) return res.redirect('/login');
  res.sendFile(path.join(__dirname, 'public', 'api-keys.html'));
});
app.get('/agent', (req, res) => {
  if (!req.session.user) return res.redirect('/login');
  res.sendFile(path.join(__dirname, 'public', 'agent.html'));
});
app.get(ADMIN_PATH, (req, res) => {
  if (!adminIpOk(req)) return res.status(404).send('Not found');
  if (!req.session.user) return res.sendFile(path.join(__dirname, 'admin-login.html'));
  if (!isAdminEmail(req.session.user.email)) return res.status(404).send('Not found');
  res.sendFile(path.join(__dirname, 'admin.html'));
});

app.post(ADMIN_PATH + '/auth', limit('auth'), async (req, res) => {
  if (!adminIpOk(req)) return res.status(404).json({ error: 'Not found' });
  const { credential } = req.body || {};
  if (!credential) return res.status(400).json({ error: 'Missing credential' });
  try {
    const ticket = await googleClient.verifyIdToken({ idToken: credential, audience: process.env.GOOGLE_CLIENT_ID });
    const payload = ticket.getPayload();
    const email = payload.email;
    if (!payload.email_verified || !isAdminEmail(email) || !isAllowedAccount(email)) return res.status(403).json({ error: 'This Google account cannot open this page.' });

    const user = { id: payload.sub, email, name: payload.name, picture: payload.picture };
    const existingUser = await db.query('SELECT id FROM users WHERE email = $1', [email]);
    if (existingUser.rows.length === 0) {
      await db.query('INSERT INTO users (id, email, name, picture, account_type) VALUES ($1, $2, $3, $4, $5)',
        [user.id, user.email, user.name, user.picture, 'individual']);
      await db.query('INSERT INTO user_preferences (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING', [user.id]);
    } else {
      await db.query('UPDATE users SET name = $1, picture = $2 WHERE email = $3', [user.name, user.picture, email]);
      user.id = existingUser.rows[0].id;
    }

    loginSession(req, user, (err) => {
      if (err) return res.status(500).json({ error: 'Session failed' });
      res.json({ success: true });
    });
  } catch (error) {
    console.error('Gate auth error:', error.message);
    res.status(401).json({ error: 'Invalid credential' });
  }
});

app.get('/index.html', (req, res) => res.redirect('/'));
app.get('/login.html', (req, res) => res.redirect('/login'));
app.get('/pricing.html', (req, res) => res.redirect('/pricing'));
app.get('/buy.html', (req, res) => res.redirect('/buy'));
app.get('/settings.html', (req, res) => res.redirect('/settings'));
app.get('/dashboard.html', (req, res) => {
  if (!req.session.user) return res.redirect('/login');
  res.redirect('/playground');
});

app.post('/auth/e2e-login', limit('auth'), ah(async (req, res) => {
  if (process.env.NODE_ENV === 'production' || process.env.E2E_LOGIN !== '1') {
    return res.status(404).json({ error: 'Not found' });
  }
  const id = 'e2e-' + crypto.randomUUID();
  const email = (req.body && req.body.email) || `${id}@llmduniya.test`;
  const wallet = Number(req.body && req.body.wallet_balance);
  const wallet_balance = Number.isFinite(wallet) ? wallet : 20;
  const r = await db.query(
    `INSERT INTO users (id, email, name, account_type, wallet_balance, credits)
     VALUES ($1, $2, 'E2E', 'individual', $3, 0)
     ON CONFLICT (email) DO UPDATE SET wallet_balance = EXCLUDED.wallet_balance RETURNING id`,
    [id, email, wallet_balance]
  );
  const actualId = (r.rows[0] && r.rows[0].id) || id;
  await db.query('INSERT INTO user_preferences (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING', [actualId]);
  const user = { id: actualId, email, name: 'E2E' };
  loginSession(req, user, (err) => {
    if (err) return res.status(500).json({ error: 'Could not create session' });
    res.json({ success: true, user });
  });
}));

// --- AUTH ---
app.post('/auth/google', limit('auth'), async (req, res) => {
  const { credential } = req.body;
  if (!credential) return res.status(400).json({ error: 'Missing credential' });

  try {
    const ticket = await googleClient.verifyIdToken({ idToken: credential, audience: process.env.GOOGLE_CLIENT_ID });
    const payload = ticket.getPayload();
    const userId = payload['sub'];
    const email = payload['email'];
    if (!payload.email_verified) return res.status(401).json({ error: 'Your Google email is not verified.' });
    if (!isAllowedAccount(email)) return res.status(403).json({ error: 'This Google account is not allowed.' });
    const user = { id: userId, email, name: payload['name'], picture: payload['picture'] };

    let existingUser = await db.query('SELECT * FROM users WHERE email = $1', [email]);
    let isNewUser = false;

    if (existingUser.rows.length === 0) {
      isNewUser = true;
      const isInst = email.endsWith('.edu') || email.endsWith('.ac.in');
      const newType = isInst ? 'institutional' : 'individual';
      await db.query('INSERT INTO users (id, email, name, picture, account_type) VALUES ($1, $2, $3, $4, $5)',
        [user.id, user.email, user.name, user.picture, newType]);
      await db.query('INSERT INTO user_preferences (user_id) VALUES ($1)', [userId]);
    } else {
      await db.query('UPDATE users SET name = $1, picture = $2 WHERE email = $3', [user.name, user.picture, email]);
      user.id = existingUser.rows[0].id;
    }

    loginSession(req, user, (err) => {
      if (err) return res.status(500).json({ error: 'Session failed' });
      res.json({ success: true, isNewUser, user });
    });
  } catch (error) {
    console.error('Auth error:', error.message);
    res.status(401).json({ error: 'Invalid credential' });
  }
});

app.get('/auth/me', (req, res) => {
  if (req.session.user) return res.json({ user: req.session.user });
  res.status(401).json({ error: 'Not authenticated' });
});

app.post('/auth/logout', (req, res) => {
  req.session.destroy(() => { res.clearCookie('connect.sid'); res.json({ success: true }); });
});

// --- USER STATUS ---
async function requestGreeting(req) {
  try {
    const local = await greetingForRequest(req);
    if (!local) return { local_greeting: '', local_taglines: [], local_place: '' };
    return {
      local_greeting: '',
      local_taglines: Array.isArray(local.taglines) ? local.taglines : [],
      local_place: ''
    };
  } catch (error) {
    return { local_greeting: '', local_taglines: [], local_place: '' };
  }
}

app.get('/api/user/status', async (req, res) => {
  if (!req.session.user) return res.status(401).json({ error: 'Not authenticated' });
  try {
    const result = await db.query('SELECT * FROM users WHERE email = $1', [req.session.user.email]);
    if (!result.rows[0]) {
      return res.json({
        name: req.session.user.name || 'User',
        picture: req.session.user.picture || '',
        plan: 'Free',
        account_type: 'individual',
        wallet_balance: 0,
        credits: 0,
        display_balance: 0,
        ...(await requestGreeting(req))
      });
    }

    const data = result.rows[0];
    const isInst = String(data.account_type || '').toLowerCase() === 'institutional';
    const balance = isInst ? safeNumber(data.credits) : safeNumber(data.wallet_balance);

    res.json({
      name: data.name || req.session.user.name || 'User',
      picture: data.picture || req.session.user.picture || '',
      plan: data.plan || 'Free',
      account_type: isInst ? 'institutional' : 'individual',
      wallet_balance: safeNumber(data.wallet_balance),
      credits: safeNumber(data.credits),
      display_balance: balance,
      ...(await requestGreeting(req))
    });
  } catch (error) {
    console.error('Status error:', error);
    res.status(500).json({ error: 'Database error' });
  }
});

app.get('/api/user/usage', async (req, res) => {
  if (!req.session.user) return res.status(401).json({ error: 'Not authenticated' });
  try {
    const requested = parseInt(req.query.days, 10);
    const days = [7, 14, 30].includes(requested) ? requested : 7;
    const userId = req.session.user.id;
    const windowSql = `created_at >= NOW() - ($2 * INTERVAL '1 day')`;

    const totals = await db.query(
      `SELECT COUNT(*) as total_requests,
              COALESCE(SUM(prompt_tokens), 0) as total_input,
              COALESCE(SUM(completion_tokens), 0) as total_output,
              COALESCE(SUM(cost_inr), 0) as stored_cost
       FROM logs WHERE user_id = $1 AND ${windowSql}`,
      [userId, days]
    );
    const legacy = await db.query(
      `SELECT model,
              COALESCE(SUM(prompt_tokens), 0) as input_tokens,
              COALESCE(SUM(completion_tokens), 0) as output_tokens
       FROM logs
       WHERE user_id = $1 AND ${windowSql} AND COALESCE(cost_inr, 0) = 0
       GROUP BY model`,
      [userId, days]
    );
    const recent = await db.query(
      `SELECT model, prompt_tokens, completion_tokens, cost_inr, created_at
       FROM logs WHERE user_id = $1 AND ${windowSql}
       ORDER BY created_at DESC LIMIT 12`,
      [userId, days]
    );
    const modelRows = await db.query(
      `SELECT model,
              COUNT(*) as requests,
              COALESCE(SUM(prompt_tokens), 0) as input_tokens,
              COALESCE(SUM(completion_tokens), 0) as output_tokens
       FROM logs WHERE user_id = $1 AND ${windowSql}
       GROUP BY model
       ORDER BY (COALESCE(SUM(prompt_tokens), 0) + COALESCE(SUM(completion_tokens), 0)) DESC
       LIMIT 5`,
      [userId, days]
    );
    const dbChartData = await db.query(
      `SELECT TO_CHAR(created_at, 'YYYY-MM-DD') as date_key,
              COALESCE(SUM(prompt_tokens), 0) as input_tokens,
              COALESCE(SUM(completion_tokens), 0) as output_tokens
       FROM logs WHERE user_id = $1 AND ${windowSql}
       GROUP BY TO_CHAR(created_at, 'YYYY-MM-DD')`,
      [userId, days]
    );

    const dataMap = {};
    dbChartData.rows.forEach(r => {
      dataMap[r.date_key] = {
        input: Number(r.input_tokens) || 0,
        output: Number(r.output_tokens) || 0
      };
    });

    const chartLabels = [];
    const chartData = [];
    const chartInput = [];
    const chartOutput = [];
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const bucket = dataMap[key] || { input: 0, output: 0 };
      chartLabels.push(d.toLocaleDateString('en-IN', { month: 'short', day: 'numeric' }));
      chartInput.push(bucket.input);
      chartOutput.push(bucket.output);
      chartData.push(bucket.input + bucket.output);
    }

    const t = totals.rows[0];
    const inputTokens = Number(t.total_input) || 0;
    const outputTokens = Number(t.total_output) || 0;
    const totalTokens = inputTokens + outputTokens;
    const totalRequests = Number(t.total_requests) || 0;
    let totalCost = Number(t.stored_cost) || 0;
    for (const row of legacy.rows) {
      totalCost += inrFor(row.model, Number(row.input_tokens) || 0, Number(row.output_tokens) || 0);
    }
    const avgCost = totalRequests > 0 ? (totalCost / totalRequests) : 0;
    const recentLogs = recent.rows.map((row) => {
      const stored = Number(row.cost_inr) || 0;
      const cost = stored > 0
        ? stored
        : inrFor(row.model, Number(row.prompt_tokens) || 0, Number(row.completion_tokens) || 0);
      return { ...row, cost_inr: cost };
    });

    res.json({
      totalTokens,
      inputTokens,
      outputTokens,
      totalRequests,
      totalCost,
      avgCost,
      recentLogs,
      models: modelRows.rows.map(row => ({
        model: row.model,
        requests: Number(row.requests) || 0,
        inputTokens: Number(row.input_tokens) || 0,
        outputTokens: Number(row.output_tokens) || 0
      })),
      chartLabels,
      chartData,
      chartInput,
      chartOutput
    });
  } catch (error) {
    console.error('Usage error:', error);
    res.status(500).json({ error: 'Failed to load usage data' });
  }
});

app.get('/api/preferences', async (req, res) => {
  if (!req.session.user) return res.status(401).json({ error: 'Not authenticated' });
  try {
    let result = await db.query('SELECT * FROM user_preferences WHERE user_id = $1', [req.session.user.id]);
    if (result.rows.length === 0) {
      await db.query('INSERT INTO user_preferences (user_id) VALUES ($1)', [req.session.user.id]);
      result = await db.query('SELECT * FROM user_preferences WHERE user_id = $1', [req.session.user.id]);
    }
    res.json(result.rows[0]);
  } catch (error) { res.status(500).json({ error: 'Failed to load preferences' }); }
});


app.post('/api/preferences', ah(async (req, res) => {
  if (!req.session.user) return res.status(401).json({ error: 'Not authenticated' });
  const { reasoning_mode, output_format, response_style } = req.body || {};
  if (!PREFERENCE_OPTIONS.reasoning_mode.has(reasoning_mode) || !PREFERENCE_OPTIONS.output_format.has(output_format) || !PREFERENCE_OPTIONS.response_style.has(response_style)) {
    return res.status(400).json({ error: 'Invalid preference' });
  }
  const memory = typeof req.body.memory_enabled === 'boolean' ? req.body.memory_enabled : null;
  await db.query(
    `INSERT INTO user_preferences (user_id, reasoning_mode, output_format, response_style, memory_enabled)
     VALUES ($1, $2, $3, $4, COALESCE($5::boolean, TRUE))
     ON CONFLICT (user_id) DO UPDATE SET
       reasoning_mode = EXCLUDED.reasoning_mode,
       output_format = EXCLUDED.output_format,
       response_style = EXCLUDED.response_style,
       memory_enabled = COALESCE($5::boolean, user_preferences.memory_enabled)`,
    [req.session.user.id, reasoning_mode, output_format, response_style, memory]
  );
  res.json({ success: true, reasoning_mode, output_format, response_style });
}));

// Speech is charged once, when the session token is minted.
app.post('/api/speech/token', limit('speech'), ah(async (req, res) => {
  if (!req.session.user) return res.status(401).json({ error: 'Not authenticated' });
  const apiKey = process.env.ASSEMBLYAI_API_KEY;
  if (!apiKey) return res.status(503).json({ error: 'Speech is not configured' });
  const u = await db.query('SELECT account_type FROM users WHERE id = $1', [req.session.user.id]);
  if (!u.rows[0]) return res.status(401).json({ error: 'Not authenticated' });
  const col = balanceCol(u.rows[0].account_type === 'institutional');
  const charged = await db.query(
    `UPDATE users SET ${col} = COALESCE(${col}, 0) - $1 WHERE id = $2 AND COALESCE(${col}, 0) >= $1 RETURNING ${col} AS bal`,
    [SPEECH_FEE_INR, req.session.user.id]
  );
  if (!charged.rows.length) return res.status(402).json({ error: `Voice needs ₹${SPEECH_FEE_INR.toFixed(0)} in your balance. Please add credit.` });
  const refund = () => db.query(`UPDATE users SET ${col} = COALESCE(${col}, 0) + $1 WHERE id = $2`, [SPEECH_FEE_INR, req.session.user.id]).catch(() => {});
  try {
    const upstream = await fetch('https://streaming.assemblyai.com/v3/token?expires_in_seconds=60&max_session_duration_seconds=180', {
      headers: { Authorization: apiKey }
    });
    const data = await upstream.json().catch(() => ({}));
    if (!upstream.ok || !data.token) { await refund(); return res.status(502).json({ error: 'Could not start speech' }); }
    res.json({ token: data.token, feeCharged: SPEECH_FEE_INR, remainingCredits: safeNumber(charged.rows[0].bal) });
  } catch (error) {
    await refund();
    res.status(502).json({ error: 'Could not start speech' });
  }
}));

app.post('/api/speech/audio', limit('speech'), express.raw({ type: 'audio/wav', limit: '8mb' }), ah(async (req, res) => {
  if (!req.session.user) return res.status(401).json({ error: 'Not authenticated' });
  const audio = req.body;
  if (!Buffer.isBuffer(audio) || audio.length < 44 || audio.length > 8 * 1024 * 1024) {
    return res.status(400).json({ error: 'Audio is missing or too large' });
  }
  if (!isPcmWav16kMono(audio)) {
    return res.status(400).json({ error: 'Audio must be 16 kHz 16-bit mono PCM WAV' });
  }
  const durationMs = Math.round(((audio.length - 44) / 2) / 16000 * 1000);
  try {
    const mp4 = await wavToMp4(audio);
    const saved = await db.query(
      `INSERT INTO speech_audio (user_id, mime_type, audio, duration_ms) VALUES ($1, 'audio/mp4', $2, $3) RETURNING id`,
      [req.session.user.id, mp4, durationMs]
    );
    res.json({ id: saved.rows[0].id });
  } catch (error) {
    console.error('Speech audio save error');
    res.status(500).json({ error: 'Could not store speech audio' });
  }
}));

// --- PAYMENTS ---
async function creditPayment({ paymentId, orderId, userId, amount }) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const ins = await client.query(
      `INSERT INTO payments (payment_id, order_id, user_id, amount) VALUES ($1, $2, $3, $4)
       ON CONFLICT (payment_id) DO NOTHING RETURNING payment_id`,
      [paymentId, orderId, userId, amount]
    );
    if (!ins.rows.length) { await client.query('ROLLBACK'); return { credited: false }; }
    const upd = await client.query(
      `UPDATE users SET wallet_balance = COALESCE(wallet_balance, 0) + $1::numeric,
                        account_type = CASE WHEN $1::numeric >= 50000 THEN 'institutional' ELSE account_type END
       WHERE id = $2 RETURNING account_type`,
      [amount, userId]
    );
    if (!upd.rows.length) throw new Error('User not found for payment ' + paymentId);
    await client.query('COMMIT');
    return { credited: true, account_type: upd.rows[0].account_type };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

app.post('/api/payment/create-order', limit('payment'), ah(async (req, res) => {
  if (!req.session.user) return res.status(401).json({ error: 'Not authenticated' });
  const amount = Number(req.body && req.body.amount);
  if (!Number.isInteger(amount) || amount < 100) return res.status(400).json({ error: 'Minimum top-up is ₹100 (whole rupees only)' });
  if (amount > 500000) return res.status(400).json({ error: 'Maximum single top-up is ₹5,00,000' });
  try {
    const order = await razorpay.orders.create({ amount: amount * 100, currency: 'INR', receipt: `receipt_${Date.now()}`, notes: { userId: req.session.user.id } });
    res.json({ order, key_id: process.env.RAZORPAY_KEY_ID });
  } catch (error) {
    res.status(500).json({ error: 'Failed to create order' });
  }
}));

app.post('/api/payment/verify', limit('payment'), ah(async (req, res) => {
  if (!req.session.user) return res.status(401).json({ error: 'Not authenticated' });
  const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body || {};
  if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) return res.status(400).json({ error: 'Missing payment details' });
  const expected = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET).update(razorpay_order_id + '|' + razorpay_payment_id).digest('hex');
  if (!safeEqual(expected, razorpay_signature)) return res.status(400).json({ error: 'Invalid signature' });
  try {
    const order = await razorpay.orders.fetch(razorpay_order_id);
    if (!order.notes || order.notes.userId !== req.session.user.id) return res.status(403).json({ error: 'Payment belongs to another user' });
    const payment = await razorpay.payments.fetch(razorpay_payment_id);
    if (payment.order_id !== razorpay_order_id) return res.status(400).json({ error: 'Payment does not match order' });
    if (payment.status !== 'captured') return res.status(202).json({ error: 'Payment is still processing. Your balance will update automatically once it is confirmed.' });
    const result = await creditPayment({ paymentId: razorpay_payment_id, orderId: razorpay_order_id, userId: req.session.user.id, amount: order.amount / 100 });
    res.json({ success: true, credited: result.credited, account_type: result.account_type });
  } catch (error) {
    console.error('Payment verify error:', error.message);
    res.status(500).json({ error: 'Database update failed' });
  }
}));

app.post('/webhooks/razorpay', ah(async (req, res) => {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!secret) return res.status(503).json({ error: 'Webhook not configured' });
  const expected = crypto.createHmac('sha256', secret).update(req.rawBody || Buffer.alloc(0)).digest('hex');
  if (!safeEqual(expected, req.headers['x-razorpay-signature'])) return res.status(400).json({ error: 'Invalid signature' });
  const event = req.body || {};
  if (event.event === 'payment.captured') {
    const p = event.payload && event.payload.payment && event.payload.payment.entity;
    if (p && p.order_id && p.status === 'captured') {
      const order = await razorpay.orders.fetch(p.order_id);
      const userId = order.notes && order.notes.userId;
      if (userId) await creditPayment({ paymentId: p.id, orderId: p.order_id, userId, amount: order.amount / 100 });
    }
  }
  res.json({ ok: true });
}));

// --- CHATS ---
app.get('/api/chats', authenticateApiKey, ah(async (req, res) => {
  const result = await db.query('SELECT id, title, created_at FROM chats WHERE user_id = $1 ORDER BY created_at DESC LIMIT 500', [req.auth.id]);
  res.json({ chats: result.rows });
}));

app.post('/api/chats', authenticateApiKey, ah(async (req, res) => {
  const result = await db.query('INSERT INTO chats (user_id) VALUES ($1) RETURNING id', [req.auth.id]);
  res.json({ chatId: result.rows[0].id });
}));

app.get('/api/chats/:id', authenticateApiKey, ah(async (req, res) => {
  const chatId = String(req.params.id);
  const chatResult = await db.query('SELECT * FROM chats WHERE id = $1 AND user_id = $2', [chatId, req.auth.id]);
  if (chatResult.rows.length === 0) return res.status(404).json({ error: 'Chat not found' });

  const msgResult = await db.query('SELECT role, content, model, input_tokens, output_tokens, cost_inr, image_data FROM messages WHERE chat_id = $1 ORDER BY created_at ASC, id ASC', [chatId]);
  const messages = msgResult.rows.map(row => {
    let decryptedContent = row.content;
    try { decryptedContent = decryptSecret(row.content); } catch (e) { /* old unencrypted message */ }
    return {
      role: row.role === 'ai' ? 'assistant' : row.role,
      content: decryptedContent,
      tokens: (row.input_tokens || 0) + (row.output_tokens || 0) || null,
      cost: row.role === 'ai' ? Number(row.cost_inr) || null : null,
      image: row.image_data || null
    };
  });
  res.json({ messages, title: chatResult.rows[0].title });
}));

app.delete('/api/chats/:id', authenticateApiKey, ah(async (req, res) => {
  const chatId = String(req.params.id);
  const del = await db.query('DELETE FROM chats WHERE id = $1 AND user_id = $2 RETURNING id', [chatId, req.auth.id]);
  if (del.rows.length === 0) return res.status(404).json({ error: 'Chat not found' });
  res.json({ success: true });
}));

// --- API KEYS ---
app.post('/api/keys', limit('keys'), async (req, res) => {
  if (!req.session.user) return res.status(401).json({ error: 'Not authenticated' });
  const { name, days } = req.body;
  
  const keyName = String(name || 'Default Key').trim().slice(0, 50);
  if (keyName.length === 0) return res.status(400).json({ error: 'Key name cannot be empty' });

  try {
    const userRes = await db.query('SELECT account_type FROM users WHERE id = $1', [req.session.user.id]);
    const isInst = userRes.rows[0].account_type === 'institutional';
    const countRes = await db.query('SELECT COUNT(*) FROM api_keys WHERE user_id = $1', [req.session.user.id]);
    const currentKeyCount = parseInt(countRes.rows[0].count);
    const MAX_KEYS = isInst ? 20 : 5;

    if (currentKeyCount >= MAX_KEYS) {
      return res.status(403).json({ error: `Key limit reached. You can have a maximum of ${MAX_KEYS} API keys. Please revoke an old key first.` });
    }

    const daysToLive = Math.min(365, Math.max(1, parseInt(days) || 90));
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + daysToLive);

    const rawKey = 'llm_' + crypto.randomBytes(24).toString('hex');
    const keyHash = crypto.createHash('sha256').update(rawKey).digest('hex');
    const keyPrefix = rawKey.substring(0, 8);

    await db.query(
      'INSERT INTO api_keys (user_id, key_name, key_hash, key_prefix, expires_at) VALUES ($1, $2, $3, $4, $5)',
      [req.session.user.id, keyName, keyHash, keyPrefix, expiresAt]
    );

    res.json({ success: true, key: rawKey, expiresAt });
  } catch (error) {
    console.error('Key generation error:', error);
    res.status(500).json({ error: 'Failed to generate key' });
  }
});

app.get('/api/keys', async (req, res) => {
  if (!req.session.user) return res.status(401).json({ error: 'Not authenticated' });
  try {
    const result = await db.query(
      'SELECT id, key_name, key_prefix, created_at, last_used_at, expires_at FROM api_keys WHERE user_id = $1 ORDER BY created_at DESC',
      [req.session.user.id]
    );
    res.json({ keys: result.rows });
  } catch (error) {
    res.status(500).json({ error: 'Failed to load keys' });
  }
});

app.delete('/api/keys/:id', async (req, res) => {
  if (!req.session.user) return res.status(401).json({ error: 'Not authenticated' });
  try {
    await db.query('DELETE FROM api_keys WHERE id = $1 AND user_id = $2', [req.params.id, req.session.user.id]);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: 'Failed to revoke key' });
  }
});

// --- AUTH MIDDLEWARE ---
async function authenticateApiKey(req, res, next) {
  const authHeader = req.headers['authorization'];
    if (!authHeader) {
      if (req.session && req.session.user && req.session.user.id) {
        if (!isAllowedAccount(req.session.user.email)) return res.status(403).json({ error: 'This account is not allowed.' });
        req.auth = req.session.user;
        return next();
      }
      return res.status(401).json({ error: 'Not authenticated' });
    }
  if (!/^Bearer /i.test(authHeader)) return res.status(401).json({ error: 'Missing or invalid Authorization header' });

  const rawKey = authHeader.slice(7).trim();
  const keyHash = crypto.createHash('sha256').update(rawKey).digest('hex');
  try {
    const result = await db.query(
      `SELECT u.id, u.email, u.name, u.picture, k.id AS key_id, k.expires_at
       FROM api_keys k JOIN users u ON u.id = k.user_id
       WHERE k.key_hash = $1`,
      [keyHash]
    );
    if (result.rows.length === 0) return res.status(401).json({ error: 'Invalid API key' });
    const row = result.rows[0];
    if (row.expires_at && new Date(row.expires_at) < new Date()) {
      return res.status(401).json({ error: 'API key has expired. Please generate a new one.' });
    }
    if (!isAllowedAccount(row.email)) return res.status(403).json({ error: 'This account is not allowed.' });
    req.auth = { id: row.id, email: row.email, name: row.name, picture: row.picture };
    db.query('UPDATE api_keys SET last_used_at = NOW() WHERE id = $1', [row.key_id]).catch(() => {});
    next();
  } catch (error) {
    console.error('Auth error:', error);
    res.status(500).json({ error: 'Auth error' });
  }
}


function routeContext() {
  return {
    app, db, ah, authenticateApiKey, limit, requireAdmin, auditAdmin, ADMIN_PATH, PROVIDERS, isAdminEmail, adminIpOk,
    getEnabledModel, refreshModelCatalog, getModelCatalog, encryptSecret, decryptSecret,
    preferenceInstructions, contextPolicyFor, countTokens, inrFor, openaiCompatFor,
    openaiPool, anthropicPool, deepseekPool, grokPool, geminiPool, localPool, openrouterPool, customPool,
    openai, anthropic, deepseek, grok, gemini, local, openrouter, deltaText,
    balanceCol, safeNumber, textOf, maybeSaveMemory, getRelevantContext, buildMemoryPrompt,
    metrics, UTILITY_MODEL, OUTPUT_RESERVE_TOKENS, checkAttack, sanitizeInput, ipBlocklist, Sandbox, reloadProviderKeys
  };
}
registerChat(routeContext());
registerAgent(routeContext());
registerAdmin(routeContext());
// --- PRIVACY CONTROLS ---
app.get('/api/memories', ah(async (req, res) => {
  if (!req.session.user) return res.status(401).json({ error: 'Not authenticated' });
  const r = await db.query('SELECT id, content, created_at FROM user_memories WHERE user_id = $1 ORDER BY created_at DESC LIMIT 200', [req.session.user.id]);
  res.json({ memories: r.rows });
}));

app.delete('/api/memories/:id', ah(async (req, res) => {
  if (!req.session.user) return res.status(401).json({ error: 'Not authenticated' });
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid memory' });
  await db.query('DELETE FROM user_memories WHERE id = $1 AND user_id = $2', [id, req.session.user.id]);
  res.json({ success: true });
}));

app.delete('/api/memories', ah(async (req, res) => {
  if (!req.session.user) return res.status(401).json({ error: 'Not authenticated' });
  await db.query('DELETE FROM user_memories WHERE user_id = $1', [req.session.user.id]);
  res.json({ success: true });
}));

app.get('/api/account/export', ah(async (req, res) => {
  if (!req.session.user) return res.status(401).json({ error: 'Not authenticated' });
  const uid = req.session.user.id;
  const profile = await db.query('SELECT id, email, name, plan, account_type, wallet_balance, credits, created_at FROM users WHERE id = $1', [uid]);
  const chats = await db.query('SELECT id, title, created_at FROM chats WHERE user_id = $1 ORDER BY created_at', [uid]);
  const ids = chats.rows.map(c => c.id);
  const msgs = ids.length
    ? await db.query('SELECT chat_id, role, content, model, input_tokens, output_tokens, cost_inr, created_at FROM messages WHERE chat_id = ANY($1) ORDER BY created_at, id', [ids])
    : { rows: [] };
  const mem = await db.query('SELECT content, created_at FROM user_memories WHERE user_id = $1 ORDER BY created_at', [uid]);
  const byChat = {};
  for (const m of msgs.rows) {
    let content = m.content;
    try { content = decryptSecret(m.content); } catch (e) { /* old unencrypted message */ }
    (byChat[m.chat_id] ||= []).push({ role: m.role === 'ai' ? 'assistant' : m.role, content, model: m.model, input_tokens: m.input_tokens, output_tokens: m.output_tokens, cost_inr: m.cost_inr, created_at: m.created_at });
  }
  res.setHeader('Content-Disposition', 'attachment; filename="llmduniya-my-data.json"');
  res.json({
    exported_at: new Date().toISOString(),
    profile: profile.rows[0] || null,
    chats: chats.rows.map(c => ({ ...c, messages: byChat[c.id] || [] })),
    memories: mem.rows
  });
}));

app.delete('/api/account', ah(async (req, res) => {
  if (!req.session.user) return res.status(401).json({ error: 'Not authenticated' });
  if ((req.body || {}).confirm !== 'DELETE') return res.status(400).json({ error: 'Type DELETE to confirm' });
  await db.query('DELETE FROM users WHERE id = $1', [req.session.user.id]);
  req.session.destroy(() => { res.clearCookie('connect.sid'); res.json({ success: true }); });
}));

// --- HEALTH CHECK ---
app.get('/health', (req, res) => res.status(200).json({ status: 'ok', uptime: process.uptime() }));

// Static assets come AFTER the page routes so /dashboard.html etc. cannot bypass the auth redirects.
app.use(express.static(path.join(__dirname, 'public'), { index: false }));

// --- 404 HANDLER ---
app.use((req, res) => {
  if (req.originalUrl.startsWith('/api')) return res.status(404).json({ error: 'API Route not found' });
  res.status(404).sendFile(path.join(__dirname, 'public', 'index.html'));
});

// --- ERROR HANDLER ---
app.use((err, req, res, next) => {
  console.error('Unhandled error:', err && err.message ? err.message : err);
  if (res.headersSent) return next(err);
  const status = err && err.type === 'entity.too.large' ? 413 : (err && err.status) || 500;
  const message = status === 413 ? 'Request is too large.' : 'Something went wrong. Please try again.';
  if (req.originalUrl.startsWith('/api') || req.originalUrl.startsWith('/webhooks') || req.originalUrl.startsWith('/auth')) return res.status(status).json({ error: message });
  res.status(status).send(message);
});

async function purgeSpeechAudio() {
  const days = parseInt(process.env.SPEECH_RETENTION_DAYS || '30', 10);
  if (!(days > 0)) return;
  try {
    const r = await db.query(`DELETE FROM speech_audio WHERE created_at < NOW() - ($1 * INTERVAL '1 day')`, [days]);
    if (r.rowCount) console.log(`🧹 Deleted ${r.rowCount} speech recordings older than ${days} days`);
  } catch (e) { console.error('Speech purge failed:', e.message); }
}

// Remove expired rows from the DB-backed session store. All 6 rows were
// expired but never swept (the store only cleans lazily). Runs periodically.
async function purgeSessions() {
  try {
    const r = await db.query(`DELETE FROM "session" WHERE "expire" < NOW()`);
    if (r.rowCount) console.log(`🧹 Deleted ${r.rowCount} expired session row(s)`);
  } catch (e) { console.error('Session purge failed:', e.message); }
}

// Refresh planner statistics for the hot, high-write tables so row estimates
// stay accurate (autovacuum alone was too lazy: messages was estimated 0).
async function analyzeHotTables() {
  try {
    await db.query('ANALYZE messages; ANALYZE logs; ANALYZE users; ANALYZE security_events;');
  } catch (e) { console.error('ANALYZE job failed:', e.message); }
}

// --- START SERVER ---
if (require.main === module) {
  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`🚀 Server listening on port ${PORT} (${process.env.NODE_ENV || 'development'})`);
  });
  server.on('error', (err) => { console.error('❌ Cannot listen on port ' + PORT + ':', err.message); process.exit(1); });
}

Promise.all([db.ready, redisReady]).then(async () => {
  try {
    await refreshModelCatalog();
    await reloadProviderKeys();
  } catch (error) {
    console.error('Failed to load admin catalog:', error);
  }
  createLimiters();
  appReady = true;
  purgeSpeechAudio();
  setInterval(purgeSpeechAudio, 6 * 60 * 1000).unref();
  // Session cleanup + stats refresh (see purgeSessions/analyzeHotTables).
  void purgeSessions();
  setInterval(purgeSessions, 15 * 60 * 1000).unref();
  void analyzeHotTables();
  setInterval(analyzeHotTables, 30 * 60 * 1000).unref();
  // Load active IP blocks and warm the embedding model off the request path.
  void ipBlocklist.init();
  if (typeof warmupEmbedder === 'function') void warmupEmbedder();
  // Week 4: warm the semantic-index "librarian" embedder (shared MiniLM model).
  try { void require('./services/embedder').warmup(); } catch (e) { /* non-fatal */ }
  // Warm the DB-monitoring agent worker thread (non-fatal; spawns lazily anyway).
  try { require('./agentWorker').warm(); } catch (e) { /* non-fatal */ }
  console.log('✅ App ready');
}).catch((err) => {
  console.error('❌ STARTUP FAILED:', err);
  process.exit(1);
});

// Graceful shutdown: stop the DB-monitoring agent worker thread cleanly.
['SIGTERM', 'SIGINT'].forEach((sig) => {
  process.on(sig, () => {
    try { require('./agentWorker').stop(); } catch (e) { /* ignore */ }
    process.exit(0);
  });
});
