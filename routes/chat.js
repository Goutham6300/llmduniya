'use strict';

module.exports = function registerChat(ctx) {
  const {
    app, db, ah, authenticateApiKey, limit, requireAdmin, auditAdmin, ADMIN_PATH, PROVIDERS,
    getEnabledModel, refreshModelCatalog, getModelCatalog, encryptSecret, decryptSecret,
    preferenceInstructions, contextPolicyFor, countTokens, inrFor, openaiCompatFor,
    openaiPool, anthropicPool, deepseekPool, grokPool, geminiPool, openai, anthropic, deepseek, grok, gemini, deltaText,
    balanceCol, safeNumber, textOf, maybeSaveMemory, getRelevantContext, buildMemoryPrompt,
    metrics, UTILITY_MODEL, OUTPUT_RESERVE_TOKENS, checkAttack, sanitizeInput, ipBlocklist, Sandbox
  } = ctx;

// --- CORE CHAT LOGIC ---
const IMAGE_RE = /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/;
const MAX_IMAGE_CHARS = 7 * 1024 * 1024;

/**
 * Atomically reserve `amount` INR from a user's balance (wallet or credits).
 *
 * Runs inside a single transaction with SELECT ... FOR UPDATE on the user row,
 * so concurrent requests can never overspend (the "₹35.87 spent on a ₹19.92
 * wallet" bug). Returns:
 *   { ok: true,  balance }                        — reserved; `balance` is post-debit
 *   { ok: false, balance }                        — insufficient funds
 * The row lock is on public.users.wallet_balance/credits; we also return the
 * locked current balance so the caller can log a precise security_event.
 */
async function reserveBalance(db, { email, column, amount }) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const sel = await client.query(
      `SELECT COALESCE(${column}, 0) AS bal FROM users WHERE email = $1 FOR UPDATE`,
      [email]
    );
    if (!sel.rows.length) {
      await client.query('ROLLBACK');
      return { ok: false, balance: null, missing: true };
    }
    const current = Number(sel.rows[0].bal) || 0;
    if (current + 1e-9 < amount) {
      await client.query('ROLLBACK');
      return { ok: false, balance: current };
    }
    const upd = await client.query(
      `UPDATE users SET ${column} = COALESCE(${column}, 0) - $1 WHERE email = $2 RETURNING ${column} AS bal`,
      [amount, email]
    );
    await client.query('COMMIT');
    return { ok: true, balance: Number(upd.rows[0].bal) || 0 };
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    throw e;
  } finally {
    client.release();
  }
}

// Throttled ANALYZE: keep planner statistics fresh after writes without paying
// the cost on every request. Runs at most once per ANALYZE_MIN_INTERVAL_MS.
let lastAnalyze = 0;
const ANALYZE_MIN_INTERVAL_MS = 60 * 1000;
function scheduleAnalyze() {
  const now = Date.now();
  if (now - lastAnalyze < ANALYZE_MIN_INTERVAL_MS) return;
  lastAnalyze = now;
  // Row estimates were wildly off (messages estimated 0 while 269 rows existed)
  // until ANALYZE ran; autovacuum is enabled but its schedule is lazy.
  db.query('ANALYZE messages; ANALYZE logs;').catch(() => {});
}

app.post('/api/chat', authenticateApiKey, limit('chat'), async (req, res) => {
  const authUser = req.auth;
  const reqStart = Date.now();
  const { messages, model } = req.body || {};

  const catalogModel = getEnabledModel(model);
  if (!catalogModel) return res.status(400).json({ error: 'Invalid model selected.' });
  if (!Array.isArray(messages) || messages.length === 0) return res.status(400).json({ error: 'Messages array is required' });

  const lastMessageObj = messages[messages.length - 1];
  if (!lastMessageObj || lastMessageObj.role !== 'user') return res.status(400).json({ error: 'The last message must be from the user.' });

  let userText = '';
  let userImageBase64 = null;
  if (typeof lastMessageObj.content === 'string') {
    userText = lastMessageObj.content;
  } else if (Array.isArray(lastMessageObj.content)) {
    for (const part of lastMessageObj.content) {
      if (part && part.type === 'text' && typeof part.text === 'string') userText += part.text;
      if (part && part.type === 'image_url' && part.image_url && typeof part.image_url.url === 'string') userImageBase64 = part.image_url.url;
    }
  } else {
    return res.status(400).json({ error: 'Invalid message content' });
  }

  if (userImageBase64) {
    if (userImageBase64.length > MAX_IMAGE_CHARS || !IMAGE_RE.test(userImageBase64)) {
      return res.status(400).json({ error: 'Unsupported or oversized image. Use PNG, JPEG, WEBP or GIF under 5 MB.' });
    }
    if (catalogModel.provider === 'deepseek' || catalogModel.provider === 'local') {
      return res.status(400).json({ error: `${catalogModel.label} does not support image inputs. Please switch models.` });
    }
  }

  const security = checkAttack(userText);
  if (security.attack) {
    console.warn(`[security] ${security.type} (${security.severity}) from user ${authUser.id} ip ${req.ip}`);
    // Record a proper security event (event_type + severity + ip) for the SIEM
    // and block the IP on high-severity attacks (or escalate after repeated
    // medium-severity hits). This is awaited so the event is durably written
    // before we respond — "security events never written" was caused by the
    // fire-and-forget call plus the sentinel log row below.
    try {
      await ipBlocklist.recordAndMaybeBlock({
        ip: req.ip,
        userId: authUser.id,
        eventType: security.type || 'prompt_injection',
        severity: security.severity || 'low',
        path: '/api/chat',
        detail: security.pattern || security.reason,
        userAgent: req.headers['user-agent'],
        block: security.block === true
      });
    } catch (e) {
      // Guarantee at least the security_event row even if block logic throws.
      console.error('security event persistence failed:', e.message);
      await db.query(
        `INSERT INTO security_events (user_id, ip, event_type, severity, path, detail, user_agent)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [authUser.id, String(req.ip || '').replace(/^::ffff:/, '') || null,
         security.type || 'prompt_injection', security.severity || 'low', '/api/chat',
         String(security.pattern || security.reason || '').slice(0, 2000),
         String(req.headers['user-agent'] || '').slice(0, 500)]
      ).catch(() => {});
    }
    // NOTE: deliberately NOT writing a `logs` row with model='BLOCKED'.
    // `logs` is the billing/usage ledger and must only contain real model calls;
    // blocks live in security_events / blocked_ips.
    return res.status(403).json({ error: security.reason });
  }
  userText = sanitizeInput(userText);

  let parsedChatId = req.body.chatId ? String(req.body.chatId) : null;
  try {
    if (!parsedChatId) {
      const created = await db.query('INSERT INTO chats (user_id) VALUES ($1) RETURNING id', [authUser.id]);
      parsedChatId = created.rows[0].id;
    } else {
      const chatCheck = await db.query('SELECT id FROM chats WHERE id = $1 AND user_id = $2', [parsedChatId, authUser.id]);
      if (chatCheck.rows.length === 0) return res.status(403).json({ error: 'Chat not found or does not belong to you' });
    }
  } catch (err) {
    return res.status(500).json({ error: 'Chat verification failed' });
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  // Push the headers out now so the browser can start reading the stream
  // immediately instead of waiting for the first token (lower TTFB).
  if (typeof res.flushHeaders === 'function') res.flushHeaders();

  let balCol = 'wallet_balance';
  let reservedInr = 0;
  let settled = false;
  const releaseReserve = async () => {
    if (reservedInr > 0 && !settled) {
      const amount = reservedInr;
      reservedInr = 0;
      await db.query(`UPDATE users SET ${balCol} = COALESCE(${balCol}, 0) + $1 WHERE email = $2`, [amount, authUser.email]).catch(e => console.error('Reserve release failed:', e.message));
    }
  };

  try {
    // Kick off the memory embedding concurrently with the DB reads so the
    // two do not add up on the TTFB critical path.
    const memoryOnPrefPromise = db.query('SELECT account_type FROM users WHERE email = $1', [authUser.email]);
    const prefsPromise = db.query('SELECT * FROM user_preferences WHERE user_id = $1', [authUser.id]);
    const memoryPromise = getRelevantContext(authUser.id, userText).catch(() => []);

    const [userResult, prefResult, memories] = await Promise.all([
      memoryOnPrefPromise,
      prefsPromise,
      memoryPromise
    ]);

    const dbUser = userResult.rows[0];
    if (!dbUser) {
      res.write(`data: ${JSON.stringify({ error: 'User not found' })}\n\n`);
      return res.end();
    }
    const isInst = dbUser.account_type === 'institutional';
    balCol = balanceCol(isInst);

    const prefs = prefResult.rows[0] || { reasoning_mode: 'default', output_format: 'markdown', response_style: 'balanced' };
    const memoryOn = prefs.memory_enabled !== false;
    let systemPrompt = preferenceInstructions(prefs);

    if (memoryOn && memories.length) {
      systemPrompt += buildMemoryPrompt(memories);
    }

    const viaSpeech = req.body.speech === true;
    const speechAudioId = Number.parseInt(req.body.speechAudioId, 10);
    const savedMessage = await db.query(
      'INSERT INTO messages (chat_id, role, content, model, image_data, via_speech) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
      [parsedChatId, 'user', encryptSecret(userText), model, userImageBase64, viaSpeech]
    );
    if (viaSpeech && Number.isInteger(speechAudioId)) {
      db.query(
        `UPDATE speech_audio SET message_id = $1, chat_id = $2 WHERE id = $3 AND user_id = $4 AND message_id IS NULL`,
        [savedMessage.rows[0].id, parsedChatId, speechAudioId, authUser.id]
      ).catch(() => {});
    }

    const dropUserMessage = () => db.query('DELETE FROM messages WHERE id = $1', [savedMessage.rows[0].id]).catch(() => {});

    // Title work is best-effort and must never block the reply. Run it in the
    // background instead of awaiting COUNT(*) + UPDATE on the hot path.
    db.query('SELECT COUNT(*) FROM messages WHERE chat_id = $1', [parsedChatId])
      .then((msgCountRes) => {
        if (parseInt(msgCountRes.rows[0].count, 10) !== 1) return;
        const title = userText.slice(0, 40) + (userText.length > 40 ? '…' : '');
        db.query('UPDATE chats SET title = $1 WHERE id = $2', [title, parsedChatId]).catch(() => {});
        if (openaiPool.hasKeys()) {
          openaiPool.runWithRetry(client => client.chat.completions.create({
            model: UTILITY_MODEL,
            messages: [{ role: 'user', content: `Generate a short 4-word title for this message: "${userText.slice(0, 500)}"` }]
          })).then(r => {
            const smartTitle = r.choices[0].message.content.replace(/"/g, '').trim();
            return db.query('UPDATE chats SET title = $1 WHERE id = $2', [smartTitle, parsedChatId]);
          }).catch(() => {});
        }
      })
      .catch(() => {});

    const historyRes = await db.query(
      `SELECT role, content, image_data FROM messages WHERE chat_id = $1 ORDER BY created_at DESC, id DESC LIMIT 40`,
      [parsedChatId]
    );
    const rows = historyRes.rows.reverse();
    let enrichedMessages = rows.map((row, i) => {
      let text = row.content;
      try { text = decryptSecret(row.content); } catch (e) { /* old unencrypted message */ }
      const role = row.role === 'ai' ? 'assistant' : row.role;
      if (role === 'user' && row.image_data && i >= rows.length - 6 && catalogModel.provider !== 'deepseek') {
        return { role, content: [{ type: 'text', text }, { type: 'image_url', image_url: { url: row.image_data } }] };
      }
      return { role, content: text };
    });
    while (enrichedMessages.length > 1 && enrichedMessages[0].role !== 'user') enrichedMessages.shift();

    // Fast, cheap token estimate for the context-window guard. Precise
    // tiktoken counting runs later only when we are actually near the limit
    // (or for real usage when the provider does not report it). Running the
    // encoder over the whole history on every request was a hidden TTFB cost.
    const roughTokens = (str) => Math.ceil(String(str || '').length / 3.5);
    const estimateTokens = () => {
      let t = roughTokens(systemPrompt);
      for (const m of enrichedMessages) {
        t += roughTokens(textOf(m.content));
        if (Array.isArray(m.content) && m.content.some(p => p.type === 'image_url')) t += 1500;
      }
      return Math.ceil(t);
    };
    const policy = contextPolicyFor(model, catalogModel);
    const modelLimit = policy.contextLimit;
    const safeLimit = modelLimit * policy.safeFactor;
    let estIn = estimateTokens();

    if (estIn > policy.hardCap) {
      await dropUserMessage();
      res.write(`data: ${JSON.stringify({ error: `${catalogModel.label} is limited to ${policy.hardCap.toLocaleString('en-IN')} tokens. Please switch to ${policy.switchTo}.` })}\n\n`);
      return res.end();
    }

    if (estIn > safeLimit) {
      const recent = enrichedMessages.slice(-6);
      const old = enrichedMessages.slice(0, -6);
      if (old.length > 0) {
        try {
          const summarizeMsgs = [{ role: 'system', content: 'Summarize concisely. Do NOT include secrets.' }, ...old.map(m => ({ role: m.role, content: textOf(m.content) }))];
          const summaryRes = openaiPool.hasKeys()
            ? await openaiPool.runWithRetry(client => client.chat.completions.create({ model: UTILITY_MODEL, messages: summarizeMsgs }))
            : await openai.chat.completions.create({ model: UTILITY_MODEL, messages: summarizeMsgs });
          systemPrompt += `\n\nSummary of the earlier conversation: ${summaryRes.choices[0].message.content}`;
        } catch (e) { /* fall back to recent messages only */ }
        enrichedMessages = recent;
        while (enrichedMessages.length > 1 && enrichedMessages[0].role !== 'user') enrichedMessages.shift();
        estIn = estimateTokens();
      }
    }

    if (estIn > policy.hardCap) {
      await dropUserMessage();
      res.write(`data: ${JSON.stringify({ error: `${catalogModel.label} is limited to ${policy.hardCap.toLocaleString('en-IN')} tokens. Please switch to ${policy.switchTo}.` })}\n\n`);
      return res.end();
    }

    const claudeMaxTokens = prefs.reasoning_mode === 'deep' ? 8192 : 4096;
    const outReserve = catalogModel.provider === 'anthropic' ? claudeMaxTokens : (prefs.reasoning_mode === 'deep' ? 8192 : OUTPUT_RESERVE_TOKENS);
    const wanted = inrFor(model, estIn, outReserve);
    if (wanted > 0) {
      // Pre-call balance check inside a transaction with SELECT ... FOR UPDATE.
      const reserve = await reserveBalance(db, { email: authUser.email, column: balCol, amount: wanted });
      if (!reserve.ok) {
        await dropUserMessage();
        // Record the over-balance attempt as a security event (the defect was
        // that insufficient-balance rejections were never logged anywhere).
        const balanceColLabel = isInst ? 'credits' : 'wallet_balance';
        await db.query(
          `INSERT INTO security_events (user_id, ip, event_type, severity, path, detail, user_agent)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            authUser.id,
            String(req.ip || '').replace(/^::ffff:/, '') || null,
            'insufficient_balance',
            'medium',
            '/api/chat',
            `Blocked ${model} call: needed ₹${wanted.toFixed(2)}, ${balanceColLabel}=₹${(reserve.balance ?? 0).toFixed(2)}`,
            String(req.headers['user-agent'] || '').slice(0, 500)
          ]
        ).catch((e) => console.error('Failed to log insufficient_balance event:', e.message));
        res.write(`data: ${JSON.stringify({ error: `Not enough balance. This request needs about ₹${wanted.toFixed(2)} available in your ${isInst ? 'Credits' : 'Wallet'}.` })}\n\n`);
        return res.end();
      }
      reservedInr = wanted;
    } else {
      reservedInr = 0;
    }

    const preStreamMs = Date.now() - reqStart;
    metrics.record('chat_pre_stream', preStreamMs, { model, provider: catalogModel.provider });
    console.log(`[pre-stream] ${preStreamMs}ms (${model})`);

    const apiMessages = [{ role: 'system', content: systemPrompt }, ...enrichedMessages];
    let aiMessage = '';
    let promptTokens = 0;
    let completionTokens = 0;
    const upstreamModel = catalogModel.upstream_model || model;
    let streamError = null;

    try {
      if (process.env.E2E_MOCK_LLM === '1' && process.env.NODE_ENV !== 'production') {
        const sys = apiMessages.find((m) => m.role === 'system');
        aiMessage = `E2E_PREFS ${sys && sys.content ? sys.content : ''}`;
        promptTokens = 100000;
        completionTokens = 50000;
        const ttft = Date.now() - reqStart;
        metrics.record('chat_ttft', ttft, { model: 'mock', provider: 'mock' });
        metrics.record('chat_ttfb', ttft, { model: 'mock', provider: 'mock' });
        metrics.record('time_to_first_byte', ttft, { model: 'mock', provider: 'mock' });
        res.write(`data: ${JSON.stringify({ chunk: aiMessage })}\n\n`);
      } else if (catalogModel.provider === 'openai' || catalogModel.provider === 'grok' || catalogModel.provider === 'gemini' || catalogModel.provider === 'local' || catalogModel.provider === 'openrouter' || catalogModel.provider === 'custom' || catalogModel.base_url) {
        const compat = openaiCompatFor(catalogModel.provider, catalogModel.base_url);
        const params = { model: upstreamModel, messages: apiMessages, stream: true, stream_options: { include_usage: true } };
        const stream = compat.pool.hasKeys()
          ? await compat.pool.runWithRetry(client => client.chat.completions.create(params))
          : await compat.fallback.chat.completions.create(params);

        let firstTokenLogged = false;
        for await (const chunk of stream) {
          const delta = (chunk.choices && chunk.choices[0] && chunk.choices[0].delta) || {};
          if (delta.reasoning_content) continue;
          if (!firstTokenLogged) {
            firstTokenLogged = true;
            const ttft = Date.now() - reqStart;
            metrics.record('chat_ttft', ttft, { model, provider: catalogModel.provider });
            metrics.record('chat_ttfb', ttft, { model, provider: catalogModel.provider });
            metrics.record('time_to_first_byte', ttft, { model, provider: catalogModel.provider });
            console.log(`[TTFT] ${ttft}ms (${catalogModel.provider})`);
          }
          const content = deltaText(delta);
          if (content) { aiMessage += content; res.write(`data: ${JSON.stringify({ chunk: content })}\n\n`); }
          if (chunk.usage) { promptTokens = chunk.usage.prompt_tokens; completionTokens = chunk.usage.completion_tokens; }
        }
      } else if (catalogModel.provider === 'anthropic') {
        const claudeMessages = enrichedMessages.map(m => {
          if (!Array.isArray(m.content)) return { role: m.role, content: m.content };
          return {
            role: m.role,
            content: m.content.map(part => {
              if (part.type === 'text') return { type: 'text', text: part.text };
              if (part.type === 'image_url') {
                const base64Data = part.image_url.url.split(',')[1];
                const mediaType = part.image_url.url.split(';')[0].split(':')[1];
                return { type: 'image', source: { type: 'base64', media_type: mediaType, data: base64Data } };
              }
              return null;
            }).filter(Boolean)
          };
        });
        const params = { model: upstreamModel, max_tokens: claudeMaxTokens, system: systemPrompt, messages: claudeMessages, stream: true };
        const stream = anthropicPool.hasKeys()
          ? await anthropicPool.runWithRetry(client => client.messages.create(params))
          : await anthropic.messages.create(params);

        const streamStart = Date.now();
        let firstTokenLogged = false;
        for await (const event of stream) {
          if (!firstTokenLogged && event.type === 'content_block_delta') {
            firstTokenLogged = true;
            const ttft = Date.now() - reqStart;
            metrics.record('chat_ttft', ttft, { model, provider: catalogModel.provider });
            metrics.record('chat_ttfb', ttft, { model, provider: catalogModel.provider });
            metrics.record('time_to_first_byte', ttft, { model, provider: catalogModel.provider });
            console.log(`[TTFT] ${ttft}ms (${catalogModel.provider})`);
          }
          if (event.type === 'message_start' && event.message && event.message.usage) {
            promptTokens = (event.message.usage.input_tokens || 0) + (event.message.usage.cache_read_input_tokens || 0) + (event.message.usage.cache_creation_input_tokens || 0);
          } else if (event.type === 'content_block_delta' && event.delta && event.delta.text) {
            aiMessage += event.delta.text;
            res.write(`data: ${JSON.stringify({ chunk: event.delta.text })}\n\n`);
          } else if (event.type === 'message_delta' && event.usage && event.usage.output_tokens != null) {
            completionTokens = event.usage.output_tokens;
          }
        }
      } else if (catalogModel.provider === 'deepseek') {
        const deepSeekMessages = enrichedMessages.map(m => ({ role: m.role, content: textOf(m.content) }));
        const params = { model: upstreamModel, messages: [{ role: 'system', content: systemPrompt }, ...deepSeekMessages], stream: true, stream_options: { include_usage: true } };
        const stream = deepseekPool.hasKeys()
          ? await deepseekPool.runWithRetry(client => client.chat.completions.create(params))
          : await deepseek.chat.completions.create(params);

        const streamStart = Date.now();
        let firstTokenLogged = false;
        for await (const chunk of stream) {
          const delta = (chunk.choices && chunk.choices[0] && chunk.choices[0].delta) || {};
          if (delta.reasoning_content) continue;
          if (!firstTokenLogged) {
            firstTokenLogged = true;
            const ttft = Date.now() - reqStart;
            metrics.record('chat_ttft', ttft, { model, provider: catalogModel.provider });
            metrics.record('chat_ttfb', ttft, { model, provider: catalogModel.provider });
            metrics.record('time_to_first_byte', ttft, { model, provider: catalogModel.provider });
            console.log(`[TTFT] ${ttft}ms (${catalogModel.provider})`);
          }
          const content = delta.content || '';
          if (content) { aiMessage += content; res.write(`data: ${JSON.stringify({ chunk: content })}\n\n`); }
          if (chunk.usage) { promptTokens = chunk.usage.prompt_tokens; completionTokens = chunk.usage.completion_tokens; }
        }
      }
    } catch (error) {
      console.error(`Error streaming from ${catalogModel.provider}:`, error);
      streamError = error;
    }

    if (streamError && !aiMessage) {
      await releaseReserve();
      await dropUserMessage();
      res.write(`data: ${JSON.stringify({ error: `The ${catalogModel.label} API failed. ${streamError.message}` })}\n\n`);
      return res.end();
    }

    if (!promptTokens) promptTokens = estIn;
    if (!completionTokens) completionTokens = countTokens(aiMessage, model);

    const finalUserCostInr = inrFor(model, promptTokens, completionTokens);
    const diff = reservedInr - finalUserCostInr;
    // Settle the wallet balance (reconcile the reservation against actual
    // usage). This stays on the path because the client needs the accurate
    // remainingCredits in the `done` event.
    const settledRes = await db.query(
      `UPDATE users SET ${balCol} = COALESCE(${balCol}, 0) + $1 WHERE email = $2 RETURNING ${balCol} AS bal`,
      [diff, authUser.email]
    );
    settled = true;

    const ttco = Date.now() - reqStart;
    metrics.record('chat_ttco', ttco, { model, provider: catalogModel.provider });
    metrics.record('time_to_complete', ttco, { model, provider: catalogModel.provider });
    metrics.record('chat_latency', ttco, { model, provider: catalogModel.provider });
    metrics.record('latency', ttco, { model, provider: catalogModel.provider, type: 'chat' });
    console.log(`[TTCO] ${ttco}ms (${model})`);

    // Emit `done` and end the response BEFORE persisting the assistant
    // message and usage log. Encryption + two inserts are not needed for the
    // client to finish rendering, so they run afterwards (fire-and-forget).
    res.write(`data: ${JSON.stringify({
      done: true,
      chatId: parsedChatId,
      remainingCredits: safeNumber(settledRes.rows[0] && settledRes.rows[0].bal),
      tokenData: { input: promptTokens, output: completionTokens, costInr: finalUserCostInr }
    })}\n\n`);
    res.end();

    void Promise.all([
      db.query(
        `INSERT INTO messages (chat_id, role, content, model, input_tokens, output_tokens, cost_inr) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [parsedChatId, 'ai', encryptSecret(aiMessage), model, promptTokens, completionTokens, finalUserCostInr]
      ),
      db.query(
        'INSERT INTO logs (user_id, model, prompt_tokens, completion_tokens, cost_inr) VALUES ($1, $2, $3, $4, $5)',
        [authUser.id, model, promptTokens, completionTokens, finalUserCostInr]
      )
    ]).then(() => scheduleAnalyze()).catch((e) => console.error('Post-response persistence failed:', e.message));

    const hasOpenAIKey = openaiPool.hasKeys() || (process.env.OPENAI_KEY_1 && !process.env.OPENAI_KEY_1.includes('xxxx'));
    if (memoryOn && hasOpenAIKey) {
      void maybeSaveMemory(authUser.id, userText, async (message) => {
        const extractionPrompt = `Extract the core fact from this message. Do NOT include phrases like "User said" or "The user is asking". Just output the raw fact.
Example: If the message is "My secret code is 998877", output "User's secret code is 998877".
If there is no lasting fact or secret, reply with NONE.

Message:
${message}`;
        const extractionRes = openaiPool.hasKeys()
          ? await openaiPool.runWithRetry((client) => client.chat.completions.create({ model: UTILITY_MODEL, messages: [{ role: 'user', content: extractionPrompt }] }))
          : await openai.chat.completions.create({ model: UTILITY_MODEL, messages: [{ role: 'user', content: extractionPrompt }] });
        return extractionRes.choices[0].message.content.trim();
      }).catch((err) => console.error('RAG Save Error:', err.message));
    }
  } catch (error) {
    console.error('Chat Error:', error);
    await releaseReserve();
    if (!res.writableEnded) {
      res.write(`data: ${JSON.stringify({ error: 'Failed to get response.' })}\n\n`);
      res.end();
    }
  }
});
};
