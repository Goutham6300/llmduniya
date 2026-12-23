'use strict';
const path = require('path');
const agentWorker = require('../agentWorker');
const ROOT = path.join(__dirname, '..');

module.exports = function registerAdmin(ctx) {
  const {
    app, db, ah, authenticateApiKey, limit, requireAdmin, auditAdmin, ADMIN_PATH, PROVIDERS,
    isAdminEmail, adminIpOk,
    getEnabledModel, refreshModelCatalog, getModelCatalog, encryptSecret, decryptSecret,
    preferenceInstructions, contextPolicyFor, countTokens, inrFor, openaiCompatFor,
    openaiPool, anthropicPool, deepseekPool, grokPool, geminiPool, localPool, openai, anthropic, deepseek, grok, gemini, local, deltaText,
    balanceCol, safeNumber, textOf, maybeSaveMemory, getRelevantContext, buildMemoryPrompt,
    metrics, UTILITY_MODEL, OUTPUT_RESERVE_TOKENS, checkAttack, sanitizeInput, ipBlocklist, Sandbox, reloadProviderKeys
  } = ctx;

// Metrics page and API endpoints (admin only)
app.get(ADMIN_PATH + '/metrics', (req, res) => {
  if (adminIpOk && !adminIpOk(req)) return res.status(404).send('Not found');
  if (!req.session.user) return res.sendFile(path.join(ROOT, 'admin-login.html'));
  if (isAdminEmail && !isAdminEmail(req.session.user.email)) return res.status(404).send('Not found');
  res.sendFile(path.join(ROOT, 'public', 'metrics.html'));
});

// Friendly aliases so /admin and /admin/metrics route to the active admin path
app.get('/admin', (req, res) => res.redirect(ADMIN_PATH));
app.get('/admin/metrics', (req, res) => res.redirect(ADMIN_PATH + '/metrics'));

app.get(ADMIN_PATH + '/api/metrics', requireAdmin, (req, res) => {
  const mem = process.memoryUsage();
  res.json({
    uptime_seconds: Math.floor(process.uptime()),
    memory_mb: Math.round(mem.heapUsed / 1024 / 1024),
    stats: metrics.getAllStats()
  });
});

app.post(ADMIN_PATH + '/api/metrics/reset', requireAdmin, (req, res) => {
  metrics.reset();
  res.json({ success: true });
});

app.post(ADMIN_PATH + '/api/metrics/client', authenticateApiKey, (req, res) => {
  const { metrics: batch } = req.body || {};
  if (!Array.isArray(batch)) return res.status(400).json({ error: 'Invalid batch' });
  for (const m of batch.slice(0, 50)) {
    if (typeof m.name === 'string' && typeof m.value === 'number') {
      metrics.record(`client_${m.name}`, m.value, { ...m.tags, source: 'browser' });
      metrics.record(m.name, m.value, { ...m.tags, source: 'browser' });
    }
  }
  res.json({ ok: true });
});

// Browser beacon endpoint (session/public client reporting)
app.post('/api/metrics/client', (req, res) => {
  const { metrics: batch } = req.body || {};
  if (Array.isArray(batch)) {
    for (const m of batch.slice(0, 50)) {
      if (typeof m.name === 'string' && typeof m.value === 'number' && isFinite(m.value) && m.value >= 0 && m.value < 600000) {
        metrics.record(`client_${m.name}`, m.value, { ...m.tags, source: 'browser' });
        metrics.record(m.name, m.value, { ...m.tags, source: 'browser' });
      }
    }
  }
  res.json({ ok: true });
});

// --- SIEM (SECURITY MONITORING) ---
app.get(ADMIN_PATH + '/siem', requireAdmin, (req, res) => {
  res.sendFile(path.join(ROOT, 'public', 'siem.html'));
});

app.get(ADMIN_PATH + '/api/siem/overview', requireAdmin, async (req, res) => {
  try {
    const summary = await db.query(`
      SELECT
        (SELECT COUNT(*) FROM security_events) AS total_events,
        (SELECT COUNT(*) FROM security_events WHERE created_at > NOW() - INTERVAL '24 hours') AS events_24h,
        (SELECT COUNT(*) FROM security_events WHERE severity = 'high' AND created_at > NOW() - INTERVAL '24 hours') AS high_24h,
        (SELECT COUNT(*) FROM security_events WHERE created_at > NOW() - INTERVAL '1 hour') AS events_1h,
        (SELECT COUNT(*) FROM blocked_ips WHERE blocked_until IS NULL OR blocked_until > NOW()) AS active_blocks,
        (SELECT COUNT(*) FROM logs WHERE model = 'BLOCKED') AS blocked_prompts,
        (SELECT COUNT(*) FROM logs WHERE model = 'BLOCKED' AND created_at > NOW() - INTERVAL '24 hours') AS blocked_prompts_24h,
        (SELECT COUNT(DISTINCT ip) FROM security_events WHERE ip IS NOT NULL AND created_at > NOW() - INTERVAL '24 hours') AS distinct_ips_24h
    `);
    const byType = await db.query(`
      SELECT event_type, COUNT(*)::int AS count
      FROM security_events
      WHERE created_at > NOW() - INTERVAL '24 hours'
      GROUP BY event_type
      ORDER BY count DESC
      LIMIT 10
    `);
    const bySeverity = await db.query(`
      SELECT severity, COUNT(*)::int AS count
      FROM security_events
      WHERE created_at > NOW() - INTERVAL '24 hours'
      GROUP BY severity
    `);
    const timeline = await db.query(`
      SELECT TO_CHAR(date_trunc('hour', created_at), 'YYYY-MM-DD HH24:00') AS bucket,
             COUNT(*)::int AS count
      FROM security_events
      WHERE created_at > NOW() - INTERVAL '24 hours'
      GROUP BY bucket ORDER BY bucket
    `);
    const topIps = await db.query(`
      SELECT ip, COUNT(*)::int AS count,
             MAX(severity) AS max_severity
      FROM security_events
      WHERE ip IS NOT NULL AND created_at > NOW() - INTERVAL '24 hours'
      GROUP BY ip
      ORDER BY count DESC
      LIMIT 10
    `);
    res.json({
      summary: summary.rows[0],
      byType: byType.rows,
      bySeverity: bySeverity.rows,
      timeline: timeline.rows,
      topIps: topIps.rows,
      activeBlocks: ipBlocklist.listBlocked()
    });
  } catch (error) {
    console.error('SIEM overview error:', error);
    res.status(500).json({ error: 'Failed to load security overview' });
  }
});

app.get(ADMIN_PATH + '/api/siem/events', requireAdmin, async (req, res) => {
  try {
    const { limit, offset } = pageQuery(req);
    const severity = ['low', 'medium', 'high'].includes(req.query.severity) ? req.query.severity : null;
    const eventType = req.query.type ? String(req.query.type) : null;
    const total = await db.query(
      `SELECT COUNT(*) FROM security_events
       WHERE ($1::text IS NULL OR severity = $1) AND ($2::text IS NULL OR event_type = $2)`,
      [severity, eventType]
    );
    const rows = await db.query(
      `SELECT id, user_id, ip, event_type, severity, path, detail, user_agent, created_at
       FROM security_events
       WHERE ($1::text IS NULL OR severity = $1) AND ($2::text IS NULL OR event_type = $2)
       ORDER BY created_at DESC
       LIMIT $3 OFFSET $4`,
      [severity, eventType, limit, offset]
    );
    res.json({ total: Number(total.rows[0].count), events: rows.rows });
  } catch (error) {
    console.error('SIEM events error:', error);
    res.status(500).json({ error: 'Failed to load security events' });
  }
});

app.post(ADMIN_PATH + '/api/siem/block', requireAdmin, auditAdmin('block_ip'), async (req, res) => {
  const ip = String(req.body && req.body.ip || '').trim();
  if (!ip) return res.status(400).json({ error: 'ip is required' });
  const permanent = req.body && req.body.permanent === true;
  const reason = (req.body && req.body.reason) ? String(req.body.reason).slice(0, 500) : 'manually blocked by admin';
  const result = await ipBlocklist.blockIp(ip, {
    reason, type: 'manual_block', severity: 'high', permanent, by: req.session.user.email
  });
  res.json({ ok: true, ...result });
});

app.delete(ADMIN_PATH + '/api/siem/block/:ip', requireAdmin, auditAdmin('unblock_ip'), async (req, res) => {
  const ok = await ipBlocklist.unblockIp(req.params.ip);
  res.json({ ok });
});

// --- ADMIN HELPERS ---
function pageQuery(req) {
  const page = Math.min(200, Math.max(1, parseInt(req.query.page, 10) || 1));
  const limit = 40;
  return { page, limit, offset: (page - 1) * limit, q: String(req.query.q || '').trim() };
}

app.get(ADMIN_PATH + '/api/overview', requireAdmin, async (req, res) => {
  try {
    const counts = await db.query(`
      SELECT
        (SELECT COUNT(*) FROM users WHERE id NOT LIKE 'e2e-%') AS users,
        (SELECT COUNT(*) FROM messages m JOIN chats c ON c.id = m.chat_id
           JOIN users u ON u.id = c.user_id WHERE u.id NOT LIKE 'e2e-%') AS messages,
        (SELECT COUNT(*) FROM api_keys k JOIN users u ON u.id = k.user_id
           WHERE u.id NOT LIKE 'e2e-%') AS api_keys,
        (SELECT COUNT(*) FROM platform_models WHERE enabled = TRUE) AS models,
        (SELECT COUNT(*) FROM speech_audio a JOIN users u ON u.id = a.user_id
           WHERE u.id NOT LIKE 'e2e-%') AS audio
    `);
    res.json({ counts: counts.rows[0] });
  } catch (error) {
    console.error('Admin overview error:', error);
    res.status(500).json({ error: 'Failed to load overview' });
  }
});

app.get(ADMIN_PATH + '/api/users', requireAdmin, async (req, res) => {
  try {
    const { page, limit, offset, q } = pageQuery(req);
    const like = q ? `%${q}%` : null;
    const total = await db.query(
      `SELECT COUNT(*) FROM users WHERE ($1::text IS NULL OR email ILIKE $1 OR COALESCE(name, '') ILIKE $1)`,
      [like]
    );
    const rows = await db.query(
      `SELECT u.id, u.email, u.name, u.plan, u.account_type, u.wallet_balance, u.credits, u.created_at,
              COALESCE(speech.speech_count, 0) AS speech_count,
              latest.latest_speech,
              latest.latest_speech_at
       FROM users u
       LEFT JOIN LATERAL (
         SELECT COUNT(*)::int AS speech_count
         FROM messages m
         JOIN chats c ON c.id = m.chat_id
         WHERE c.user_id = u.id AND m.role = 'user' AND m.via_speech = TRUE
       ) speech ON TRUE
       LEFT JOIN LATERAL (
         SELECT LEFT(m.content, 180) AS latest_speech, m.created_at AS latest_speech_at
         FROM messages m
         JOIN chats c ON c.id = m.chat_id
         WHERE c.user_id = u.id AND m.role = 'user' AND m.via_speech = TRUE
         ORDER BY m.created_at DESC
         LIMIT 1
       ) latest ON TRUE
       WHERE ($1::text IS NULL OR u.email ILIKE $1 OR COALESCE(u.name, '') ILIKE $1)
       ORDER BY u.created_at DESC
       LIMIT $2 OFFSET $3`,
      [like, limit, offset]
    );
    res.json({ page, limit, total: Number(total.rows[0].count), users: rows.rows });
  } catch (error) {
    console.error('Admin users error:', error);
    res.status(500).json({ error: 'Failed to load users' });
  }
});

app.get(ADMIN_PATH + '/api/users/:id/speech', requireAdmin, auditAdmin('view_user_speech'), async (req, res) => {
  try {
    const rows = await db.query(
      `SELECT content, model, created_at, chat_title, audio_id, duration_ms FROM (
         SELECT m.content, m.model, m.created_at, c.title AS chat_title,
                a.id AS audio_id, a.duration_ms
         FROM messages m
         JOIN chats c ON c.id = m.chat_id
         LEFT JOIN speech_audio a ON a.message_id = m.id
         WHERE c.user_id = $1 AND m.role = 'user' AND m.via_speech = TRUE
         UNION ALL
         SELECT NULL, NULL, a.created_at, NULL, a.id, a.duration_ms
         FROM speech_audio a
         WHERE a.user_id = $1 AND a.message_id IS NULL
       ) speech
       ORDER BY created_at DESC
       LIMIT 100`,
      [req.params.id]
    );
    const speeches = rows.rows.map((row) => {
      let content = row.content;
      if (content) {
        try { content = decryptSecret(content); } catch (e) { /* already plain */ }
      }
      return { ...row, content };
    });
    res.json({ speeches });
  } catch (error) {
    console.error('Admin speech error:', error);
    res.status(500).json({ error: 'Failed to load speech' });
  }
});

app.get(ADMIN_PATH + '/api/speech-audio/:id', requireAdmin, auditAdmin('play_speech_audio'), async (req, res) => {
  const audioId = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(audioId)) return res.status(400).json({ error: 'Invalid audio' });
  try {
    const result = await db.query('SELECT mime_type, audio FROM speech_audio WHERE id = $1', [audioId]);
    const row = result.rows[0];
    if (!row) return res.status(404).json({ error: 'Audio not found' });
    const mime = row.mime_type || 'audio/mp4';
    const ext = mime.includes('mp4') ? 'mp4' : 'wav';
    const disposition = req.query.download === '1' ? 'attachment' : 'inline';
    res.set('Content-Type', mime);
    res.set('Content-Disposition', disposition + '; filename="speech-' + audioId + '.' + ext + '"');
    res.set('Cache-Control', 'private, no-store');
    res.send(row.audio);
  } catch (error) {
    console.error('Speech audio read error');
    res.status(500).json({ error: 'Could not load speech audio' });
  }
});

app.get(ADMIN_PATH + '/api/audio', requireAdmin, async (req, res) => {
  try {
    const { page, limit, offset, q } = pageQuery(req);
    const like = q ? `%${q}%` : null;
    const total = await db.query(
      `SELECT COUNT(*) FROM speech_audio a
       JOIN users u ON u.id = a.user_id
       LEFT JOIN messages m ON m.id = a.message_id
       WHERE ($1::text IS NULL OR u.email ILIKE $1 OR COALESCE(u.name, '') ILIKE $1)`,
      [like]
    );
    const rows = await db.query(
      `SELECT a.id, a.created_at, a.duration_ms, a.mime_type,
              u.name, u.email,
              m.id AS message_id, m.content AS message
       FROM speech_audio a
       JOIN users u ON u.id = a.user_id
       LEFT JOIN messages m ON m.id = a.message_id
       WHERE ($1::text IS NULL OR u.email ILIKE $1 OR COALESCE(u.name, '') ILIKE $1)
       ORDER BY a.created_at DESC
       LIMIT $2 OFFSET $3`,
      [like, limit, offset]
    );
    const audio = rows.rows.map((row) => {
      let message = row.message;
      if (message) {
        try { message = decryptSecret(message); } catch (e) { /* already plain */ }
        message = String(message).slice(0, 280);
      }
      return { ...row, message };
    });
    res.json({ page, limit, total: Number(total.rows[0].count), audio });
  } catch (error) {
    console.error('Admin audio error:', error);
    res.status(500).json({ error: 'Failed to load audio' });
  }
});

app.get(ADMIN_PATH + '/api/messages', requireAdmin, async (req, res) => {
  try {
    const { page, limit, offset, q } = pageQuery(req);
    const like = q ? `%${q}%` : null;

    const total = await db.query(
      `SELECT COUNT(*) FROM messages m
       JOIN chats c ON c.id = m.chat_id
       JOIN users u ON u.id = c.user_id
       WHERE ($1::text IS NULL OR u.email ILIKE $1 OR COALESCE(m.model, '') ILIKE $1 OR COALESCE(c.title, '') ILIKE $1)`,
      [like]
    );

    const rows = await db.query(
      `SELECT m.id, m.chat_id, m.role, m.model, m.input_tokens, m.output_tokens, m.cost_inr, m.created_at,
              m.content, (m.image_data IS NOT NULL) AS has_image,
              c.title AS chat_title, u.email, u.name
       FROM messages m
       JOIN chats c ON c.id = m.chat_id
       JOIN users u ON u.id = c.user_id
       WHERE ($1::text IS NULL OR u.email ILIKE $1 OR COALESCE(m.model, '') ILIKE $1 OR COALESCE(c.title, '') ILIKE $1)
       ORDER BY m.created_at DESC
       LIMIT $2 OFFSET $3`,
      [like, limit, offset]
    );

    const decryptedRows = rows.rows.map(row => {
      let decrypted = row.content;
      try { decrypted = decryptSecret(row.content); } catch (e) {}
      return { ...row, preview: decrypted.slice(0, 280) };
    });

    res.json({ page, limit, total: Number(total.rows[0].count), messages: decryptedRows });
  } catch (error) {
    console.error('Admin messages error:', error);
    res.status(500).json({ error: 'Failed to load messages' });
  }
});

app.get(ADMIN_PATH + '/api/messages/:id', requireAdmin, auditAdmin('read_message'), async (req, res) => {
  try {
    const result = await db.query(
      `SELECT m.id, m.chat_id, m.role, m.model, m.content, m.input_tokens, m.output_tokens, m.cost_inr, m.created_at,
              (m.image_data IS NOT NULL) AS has_image, c.title AS chat_title, u.email, u.name
       FROM messages m
       JOIN chats c ON c.id = m.chat_id
       JOIN users u ON u.id = c.user_id
       WHERE m.id = $1`,
      [req.params.id]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Message not found' });

    let decrypted = result.rows[0].content;
    try { decrypted = decryptSecret(result.rows[0].content); } catch (e) {}

    res.json({ message: { ...result.rows[0], content: decrypted } });
  } catch (error) {
    res.status(500).json({ error: 'Failed to load message' });
  }
});

app.get(ADMIN_PATH + '/api/keys', requireAdmin, async (req, res) => {
  try {
    const keys = await db.query(
      `SELECT k.id, k.key_name, k.key_prefix, k.created_at, k.last_used_at, k.expires_at,
              u.email, u.name
       FROM api_keys k
       JOIN users u ON u.id = k.user_id
       ORDER BY k.created_at DESC
       LIMIT 200`
    );
    const stored = await db.query(
      `SELECT id, provider, label, key_hint, enabled, created_at FROM provider_keys ORDER BY created_at DESC`
    );
    res.json({
      customerKeys: keys.rows,
      providerKeys: {
        openai: { env: openaiPool.envMasked(), stored: stored.rows.filter(row => row.provider === 'openai') },
        anthropic: { env: anthropicPool.envMasked(), stored: stored.rows.filter(row => row.provider === 'anthropic') },
        deepseek: { env: deepseekPool.envMasked(), stored: stored.rows.filter(row => row.provider === 'deepseek') },
        grok: { env: grokPool.envMasked(), stored: stored.rows.filter(row => row.provider === 'grok') },
        gemini: { env: geminiPool.envMasked(), stored: stored.rows.filter(row => row.provider === 'gemini') },
        local: { env: (typeof localPool !== 'undefined' && localPool) ? localPool.envMasked() : [], stored: stored.rows.filter(row => row.provider === 'local') }
      }
    });
  } catch (error) {
    console.error('Admin keys error:', error);
    res.status(500).json({ error: 'Failed to load keys' });
  }
});

app.delete(ADMIN_PATH + '/api/keys/:id', requireAdmin, async (req, res) => {
  try {
    const result = await db.query('DELETE FROM api_keys WHERE id = $1 RETURNING id', [req.params.id]);
    if (!result.rows[0]) return res.status(404).json({ error: 'Key not found' });
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: 'Failed to revoke key' });
  }
});

app.post(ADMIN_PATH + '/api/provider-keys', requireAdmin, async (req, res) => {
  const provider = String(req.body.provider || '').toLowerCase();
  const label = String(req.body.label || '').trim().slice(0, 80);
  const secret = String(req.body.secret || '').trim();
  
  if (!PROVIDERS.includes(provider)) return res.status(400).json({ error: 'Provider must be ' + PROVIDERS.join(', ') });
  if (!label) return res.status(400).json({ error: 'Label is required' });
  if (secret.length < 12 || secret.length > 400) return res.status(400).json({ error: 'Key looks invalid (must be 12-400 chars)' });
  
  try {
    await db.query(
      `INSERT INTO provider_keys (provider, label, key_ciphertext, key_hint) VALUES ($1, $2, $3, $4)`,
      [provider, label, encryptSecret(secret), `••••${secret.slice(-4)}`]
    );
    await reloadProviderKeys();
    res.json({ success: true });
  } catch (error) {
    console.error('Add provider key error:', error);
    res.status(500).json({ error: 'Failed to store key' });
  }
});

app.delete(ADMIN_PATH + '/api/provider-keys/:id', requireAdmin, async (req, res) => {
  try {
    const result = await db.query('DELETE FROM provider_keys WHERE id = $1 RETURNING id', [req.params.id]);
    if (!result.rows[0]) return res.status(404).json({ error: 'Key not found' });
    await reloadProviderKeys();
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: 'Failed to remove key' });
  }
});

app.get(ADMIN_PATH + '/api/models', requireAdmin, async (req, res) => {
  res.json({ models: getModelCatalog() });
});

async function testModelConnection({ provider, upstream_model, base_url }) {
  const p = String(provider || '').trim().toLowerCase();
  const m = String(upstream_model || '').trim();
  if (!p || !m) throw new Error('Provider and upstream model name are required.');

  const start = Date.now();
  let reply = '';
  if (p === 'anthropic') {
    const client = anthropicPool.hasKeys() ? anthropicPool.getClient() : anthropic;
    const response = await client.messages.create({
      model: m,
      max_tokens: 15,
      messages: [{ role: 'user', content: 'Say "OK"' }]
    });
    reply = (response.content && response.content[0] && response.content[0].text) || '';
  } else {
    const compat = openaiCompatFor(p, base_url);
    const client = compat.pool.hasKeys() ? compat.pool.getClient() : compat.fallback;
    const response = await client.chat.completions.create({
      model: m,
      messages: [{ role: 'user', content: 'Say "OK"' }],
      max_tokens: 15,
      temperature: 0.1
    });
    reply = (response.choices && response.choices[0] && response.choices[0].message && response.choices[0].message.content) || '';
  }
  const latency_ms = Date.now() - start;
  return {
    ok: true,
    latency_ms,
    reply: String(reply).trim().slice(0, 100),
    message: `Connected successfully! Responded in ${latency_ms}ms: "${String(reply).trim().slice(0, 60)}"`
  };
}

app.post(ADMIN_PATH + '/api/models/test', requireAdmin, async (req, res) => {
  const { provider, upstream_model, base_url } = req.body || {};
  try {
    const result = await testModelConnection({ provider, upstream_model, base_url });
    res.json(result);
  } catch (error) {
    console.error(`Model test error (${provider}/${upstream_model}):`, error.message);
    res.json({
      ok: false,
      error: error.message,
      message: `Connection failed: ${error.message}`
    });
  }
});

app.post(ADMIN_PATH + '/api/models/:slug/test', requireAdmin, async (req, res) => {
  const slug = String(req.params.slug || '').trim().toLowerCase();
  const model = getModelCatalog().find(m => m.slug === slug);
  if (!model) return res.status(404).json({ ok: false, error: 'Model not found' });
  try {
    const result = await testModelConnection({
      provider: model.provider,
      upstream_model: model.upstream_model,
      base_url: model.base_url
    });
    res.json({ ...result, slug });
  } catch (error) {
    console.error(`Model test error for ${slug}:`, error.message);
    res.json({
      ok: false,
      slug,
      error: error.message,
      message: `Connection failed: ${error.message}`
    });
  }
});

app.post(ADMIN_PATH + '/api/models', requireAdmin, async (req, res) => {
  const slug = String(req.body.slug || '').trim().toLowerCase();
  const label = String(req.body.label || '').trim().slice(0, 80);
  const provider = String(req.body.provider || '').toLowerCase();
  const upstream = String(req.body.upstream_model || '').trim().slice(0, 80);
  const inputUsd = Number(req.body.input_usd);
  const outputUsd = Number(req.body.output_usd);
  const contextLimit = parseInt(req.body.context_limit, 10) || 128000;
  const baseUrl = req.body.base_url ? String(req.body.base_url).trim() : null;

  if (!/^[a-z0-9][a-z0-9._-]{1,63}$/.test(slug)) return res.status(400).json({ error: 'Slug must be 2-64 lowercase letters, numbers, dots, or dashes' });
  if (!label || !upstream) return res.status(400).json({ error: 'Label and upstream model are required' });
  if (!/^[a-z0-9_-]{2,32}$/.test(provider)) return res.status(400).json({ error: 'Provider must be 2-32 lowercase characters' });
  if (!Number.isFinite(inputUsd) || !Number.isFinite(outputUsd) || inputUsd < 0 || outputUsd < 0) return res.status(400).json({ error: 'Prices must be zero or positive' });
  if (contextLimit < 1000 || contextLimit > 2000000) return res.status(400).json({ error: 'Context limit is out of range' });
  
  try {
    await db.query(
      `INSERT INTO platform_models (slug, label, provider, upstream_model, input_usd, output_usd, context_limit, base_url)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [slug, label, provider, upstream, inputUsd, outputUsd, contextLimit, baseUrl]
    );
    await refreshModelCatalog();
    res.json({ success: true });
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'That model slug already exists' });
    console.error('Add model error:', error);
    res.status(500).json({ error: 'Failed to add model: ' + error.message });
  }
});

app.patch(ADMIN_PATH + '/api/models/:slug', requireAdmin, async (req, res) => {
  const slug = String(req.params.slug || '');
  const enabled = req.body.enabled;
  const inputUsd = req.body.input_usd === undefined ? null : Number(req.body.input_usd);
  const outputUsd = req.body.output_usd === undefined ? null : Number(req.body.output_usd);
  const baseUrl = req.body.base_url === undefined ? null : (req.body.base_url ? String(req.body.base_url).trim() : null);
  if (inputUsd !== null && (!Number.isFinite(inputUsd) || inputUsd < 0)) return res.status(400).json({ error: 'Invalid input price' });
  if (outputUsd !== null && (!Number.isFinite(outputUsd) || outputUsd < 0)) return res.status(400).json({ error: 'Invalid output price' });
  try {
    const result = await db.query(
      `UPDATE platform_models
       SET enabled = COALESCE($2, enabled),
           input_usd = COALESCE($3, input_usd),
           output_usd = COALESCE($4, output_usd),
           base_url = CASE WHEN $5::text IS NOT NULL THEN $5 ELSE base_url END
       WHERE slug = $1
       RETURNING slug`,
      [slug, typeof enabled === 'boolean' ? enabled : null, inputUsd, outputUsd, baseUrl]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Model not found' });
    await refreshModelCatalog();
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: 'Failed to update model' });
  }
});

app.delete(ADMIN_PATH + '/api/models/:slug', requireAdmin, async (req, res) => {
  try {
    const slug = String(req.params.slug || '').trim().toLowerCase();
    const result = await db.query('DELETE FROM platform_models WHERE slug = $1 RETURNING slug', [slug]);
    if (!result.rows[0]) return res.status(404).json({ error: 'Model not found' });
    await refreshModelCatalog();
    res.json({ success: true, deleted: slug });
  } catch (error) {
    res.status(500).json({ error: 'Failed to delete model: ' + error.message });
  }
});

// --- Database Monitoring Agent: human approval of proposed actions ---
// The monitoring agent (agents/) can only INSERT rows into agent_actions with
// status='pending'. These admin-only endpoints let a human approve/reject them.
// Executors use fixed, parameterized SQL — nothing the model wrote runs as SQL.
const AGENT_EXECUTORS = {
  // `users` has no status column here, so flag_user records a non-destructive audit row.
  flag_user: (p) => ["INSERT INTO admin_audit (admin_email, action, target) VALUES ($1, 'flag_user', $2)",
    [process.env.AGENT_ACTOR || 'monitor-agent', String(p && p.user_id)]],
  kill_query: (p) => ['SELECT pg_terminate_backend($1)', [Number(p && p.pid)]],
};

app.get(ADMIN_PATH + '/api/agent-actions', requireAdmin, async (req, res) => {
  try {
    const status = ['pending', 'approved', 'rejected', 'done', 'failed'].includes(req.query.status)
      ? req.query.status : 'pending';
    const r = await db.query(
      `SELECT id, run_id, action, params, reason, status, created_at, decided_by, decided_at
         FROM agent_actions WHERE status = $1 ORDER BY created_at DESC LIMIT 100`, [status]);
    res.json({ status, actions: r.rows });
  } catch (error) {
    res.status(500).json({ error: 'Failed to load agent actions: ' + error.message });
  }
});

app.post(ADMIN_PATH + '/api/agent-actions/:id/reject', requireAdmin, auditAdmin('agent_action_reject'), async (req, res) => {
  try {
    const r = await db.query(
      `UPDATE agent_actions SET status='rejected', decided_by=$2, decided_at=now()
        WHERE id=$1 AND status='pending' RETURNING id`,
      [req.params.id, req.session.user.email]);
    if (!r.rowCount) return res.status(409).json({ error: 'Not pending or not found' });
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ error: 'Failed to reject: ' + error.message });
  }
});

app.post(ADMIN_PATH + '/api/agent-actions/:id/approve', requireAdmin, auditAdmin('agent_action_approve'), async (req, res) => {
  try {
    // Claim the row first so it can only execute once.
    const claim = await db.query(
      `UPDATE agent_actions SET status='approved', decided_by=$2, decided_at=now()
        WHERE id=$1 AND status='pending' RETURNING action, params`,
      [req.params.id, req.session.user.email]);
    if (!claim.rowCount) return res.status(409).json({ error: 'Not pending or not found' });

    const { action, params } = claim.rows[0];
    try {
      const build = AGENT_EXECUTORS[action];
      if (!build) throw new Error('Unknown action');
      const [sql, args] = build(params);
      await db.query(sql, args);
      await db.query("UPDATE agent_actions SET status='done' WHERE id=$1", [req.params.id]);
      res.json({ ok: true });
    } catch (execErr) {
      await db.query("UPDATE agent_actions SET status='failed' WHERE id=$1", [req.params.id]);
      res.status(500).json({ error: 'Execution failed: ' + execErr.message });
    }
  } catch (error) {
    res.status(500).json({ error: 'Failed to approve: ' + error.message });
  }
});

// --- Talk to the Database Monitoring Agent (admin only) ---
// Runs agents/agent.js as a subprocess in --json --chat mode with the recent
// conversation, returns the reply + token usage + INR cost, and logs the run to
// the `logs` table so it shows up in usage/cost. The agent itself is read-only.
// deepseek-chat maps to the deepseek-flash price tier for cost estimation.
const AGENT_LOG_MODEL = 'agent-monitor';
const AGENT_PRICE_MODEL = 'deepseek-flash';
function agentCostInr(inTok, outTok) {
  const input = Number(inTok) || 0, output = Number(outTok) || 0;
  try { return inrFor(AGENT_PRICE_MODEL, input, output); }
  catch { return ((input / 1e6) * 0.30 + (output / 1e6) * 1.20) * 96 * 1.30; }
}

app.post(ADMIN_PATH + '/api/agent/chat', requireAdmin, limit('agent'), ah(async (req, res) => {
  const history = Array.isArray(req.body && req.body.history) ? req.body.history : [];
  const clean = history
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .slice(-20)
    .map((m) => ({ role: m.role, content: String(m.content).slice(0, 4000) }));
  if (!clean.length) return res.status(400).json({ error: 'Empty conversation' });

  // Runs on the dedicated agent worker thread (see agentWorker.js), keeping the
  // main event loop free while the agent queries the DB and calls DeepSeek.
  const out = await agentWorker.chat(clean);
  const costInr = agentCostInr(out.inputTokens, out.outputTokens);
  // Log the run for cost visibility (non-fatal).
  db.query(
    'INSERT INTO logs (user_id, model, prompt_tokens, completion_tokens, cost_inr) VALUES ($1, $2, $3, $4, $5)',
    [req.session.user.id, AGENT_LOG_MODEL, out.inputTokens || 0, out.outputTokens || 0, costInr]
  ).catch(() => {});
  res.json({
    reply: out.report,
    runId: out.runId,
    steps: out.steps,
    stopped: out.stopped,
    inputTokens: out.inputTokens || 0,
    outputTokens: out.outputTokens || 0,
    totalTokens: out.tokens || 0,
    costInr,
  });
}));

// Cost summary for the agent over a window (default 24h).
app.get(ADMIN_PATH + '/api/agent/stats', requireAdmin, ah(async (req, res) => {
  const hours = Math.min(720, Math.max(1, parseInt(req.query.hours, 10) || 24));
  const r = await db.query(
    `SELECT COUNT(*)::int AS runs,
            COALESCE(SUM(prompt_tokens),0)::int AS input_tokens,
            COALESCE(SUM(completion_tokens),0)::int AS output_tokens,
            COALESCE(ROUND(SUM(cost_inr),4),0) AS cost_inr
       FROM logs
      WHERE model = $1 AND created_at > NOW() - make_interval(hours => $2::int)`,
    [AGENT_LOG_MODEL, hours]);
  res.json({ hours, ...r.rows[0] });
}));
};
