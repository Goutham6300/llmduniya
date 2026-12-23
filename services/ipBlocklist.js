// ipBlocklist.js
// In-memory, DB-backed IP blocklist for attack-pattern detection.
//
// - Fast synchronous `isBlocked(ip)` check on the hot request path (memory Map).
// - Persists blocks to the `blocked_ips` table so they survive restarts.
// - Loads active blocks at startup and refreshes periodically.
// - Blocks can auto-expire (`blocked_until`) or be permanent (null).
// - Escalation: repeated hits extend the block and bump `hit_count`.
//
// All DB failures degrade to "not blocked" so a DB hiccup cannot lock out
// legitimate users; we only ever fail open on the blocklist, never closed.

const db = require('../database');

// ip -> { until: number|null, reason, type, severity, hits }
const cache = new Map();
let loaded = false;

const DEFAULT_BLOCK_MINUTES = Number(process.env.IP_BLOCK_MINUTES) || 60;
// A single medium-severity offense count that triggers an auto-block.
const MEDIUM_HITS_TO_BLOCK = Number(process.env.IP_BLOCK_MEDIUM_HITS) || 5;

function normIp(ip) {
  return String(ip || '').trim().replace(/^::ffff:/, '');
}

function isPrivateIp(ip) {
  if (!ip || ip === '::1' || ip === '127.0.0.1' || ip === '0.0.0.0') return true;
  if (ip.startsWith('10.') || ip.startsWith('192.168.') || ip.startsWith('169.254.')) return true;
  const m = ip.match(/^172\.(\d+)\./);
  if (m) { const b = Number(m[1]); if (b >= 16 && b <= 31) return true; }
  return ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('fe80');
}

// Never block localhost / private ranges — that would lock out dev & health checks.
function shouldSkip(ip) {
  if (process.env.IP_BLOCK_ALLOW_PRIVATE === 'true') return !ip;
  return isPrivateIp(ip);
}

function entryActive(entry, now = Date.now()) {
  if (!entry) return false;
  return entry.until === null || entry.until > now;
}

/** Synchronous hot-path check. */
function isBlocked(ip) {
  const key = normIp(ip);
  if (!key || shouldSkip(key)) return false;
  const entry = cache.get(key);
  if (!entry) return false;
  if (entryActive(entry)) return true;
  cache.delete(key); // expired — clean up lazily
  return false;
}

function blockInfo(ip) {
  const key = normIp(ip);
  const entry = cache.get(key);
  return entry && entryActive(entry) ? { ...entry } : null;
}

/** Load active blocks from the DB into memory. Best-effort. */
async function loadAll() {
  try {
    // blocked_until is a naive TIMESTAMP; convert to an unambiguous epoch on
    // the DB side so JS local-time parsing can't shift it.
    const res = await db.query(
      `SELECT ip, reason, event_type, severity, hit_count,
              CASE WHEN blocked_until IS NULL THEN NULL
                   ELSE (EXTRACT(EPOCH FROM blocked_until) * 1000) END AS until_ms
       FROM blocked_ips
       WHERE blocked_until IS NULL OR blocked_until > NOW()`
    );
    cache.clear();
    for (const row of res.rows) {
      cache.set(normIp(row.ip), {
        until: row.until_ms === null ? null : Number(row.until_ms),
        reason: row.reason,
        type: row.event_type,
        severity: row.severity,
        hits: Number(row.hit_count) || 1
      });
    }
    loaded = true;
    if (cache.size) console.log(`🔒 Loaded ${cache.size} active IP block(s).`);
  } catch (err) {
    console.error('⚠️ Could not load IP blocklist:', err.message);
  }
}

/**
 * Record a security event (for the SIEM dashboard) and, when warranted,
 * block the IP. Returns { blocked, blockInfo }.
 *
 * @param {object} opts
 * @param {string} opts.ip
 * @param {string} opts.eventType  e.g. 'prompt_injection', 'sql_injection'
 * @param {string} opts.severity   'low' | 'medium' | 'high'
 * @param {string} [opts.userId]
 * @param {string} [opts.path]
 * @param {string} [opts.detail]
 * @param {string} [opts.userAgent]
 * @param {boolean} [opts.block]   force block regardless of severity
 * @param {boolean} [opts.permanent] permanent block (no expiry)
 */
async function recordAndMaybeBlock(opts) {
  const ip = normIp(opts.ip);
  const severity = opts.severity || 'low';
  const eventType = opts.eventType || 'unknown';

  // Always persist the event for the SIEM (best-effort, never throw).
  db.query(
    `INSERT INTO security_events (user_id, ip, event_type, severity, path, detail, user_agent)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [opts.userId || null, ip || null, eventType, severity, opts.path || null,
     (opts.detail || '').slice(0, 2000), (opts.userAgent || '').slice(0, 500)]
  ).catch(() => {});

  // Decide whether to block.
  let doBlock = opts.block === true;
  if (!doBlock && severity === 'medium') {
    // Count recent medium events for this IP; block once it crosses the threshold.
    try {
      const r = await db.query(
        `SELECT COUNT(*)::int AS n FROM security_events
         WHERE ip = $1 AND severity = 'medium' AND created_at > NOW() - INTERVAL '10 minutes'`,
        [ip]
      );
      if ((r.rows[0]?.n || 0) >= MEDIUM_HITS_TO_BLOCK) doBlock = true;
    } catch (e) { /* fall through — do not block on error */ }
  }

  if (!doBlock || !ip || shouldSkip(ip)) {
    return { blocked: isBlocked(ip), info: blockInfo(ip) };
  }

  return blockIp(ip, {
    reason: opts.detail || eventType,
    type: eventType,
    severity,
    permanent: opts.permanent === true
  });
}

/** Add or extend a block. Returns { blocked, info }. */
async function blockIp(rawIp, opts = {}) {
  const ip = normIp(rawIp);
  if (!ip) return { blocked: false, info: null };

  // Never store blocks for localhost / private ranges — enforcing them would
  // break dev, health checks, or internal traffic.
  if (shouldSkip(ip)) {
    return { blocked: false, info: null, skipped: 'private_or_local' };
  }

  const existing = cache.get(ip);
  const hits = (existing?.hits || 0) + 1;
  const permanent = opts.permanent === true;

  // Escalate duration with repeat offenses (1x, 2x, 4x ... capped at 8x).
  const baseMinutes = DEFAULT_BLOCK_MINUTES;
  const multiplier = Math.min(Math.pow(2, Math.min(hits - 1, 3)), 8);
  const until = permanent ? null : Date.now() + baseMinutes * multiplier * 60 * 1000;

  const info = {
    until,
    reason: opts.reason || 'attack detected',
    type: opts.type || 'unknown',
    severity: opts.severity || 'high',
    hits
  };
  cache.set(ip, info);

  try {
    await db.query(
      `INSERT INTO blocked_ips (ip, reason, event_type, severity, hit_count, blocked_by, blocked_until, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
       ON CONFLICT (ip) DO UPDATE SET
         reason = EXCLUDED.reason,
         event_type = EXCLUDED.event_type,
         severity = EXCLUDED.severity,
         hit_count = blocked_ips.hit_count + 1,
         blocked_until = EXCLUDED.blocked_until,
         updated_at = NOW()`,
      [ip, info.reason, info.type, info.severity, hits, opts.by || 'auto',
       permanent ? null : new Date(until)]
    );
    const label = permanent ? 'permanently' : `for ${Math.round((until - Date.now()) / 60000)}m`;
    console.warn(`🛡️  Blocked IP ${ip} ${label} (${info.type}, hits=${hits})`);
  } catch (err) {
    console.error('⚠️ Could not persist IP block:', err.message);
  }

  return { blocked: true, info };
}

/** Remove a block (admin action) from memory and DB. */
async function unblockIp(rawIp) {
  const ip = normIp(rawIp);
  cache.delete(ip);
  try {
    await db.query('DELETE FROM blocked_ips WHERE ip = $1', [ip]);
    return true;
  } catch (err) {
    console.error('⚠️ Could not remove IP block:', err.message);
    return false;
  }
}

/** List current in-memory blocks (for the SIEM dashboard). */
function listBlocked() {
  const now = Date.now();
  const out = [];
  for (const [ip, entry] of cache.entries()) {
    if (!entryActive(entry, now)) { cache.delete(ip); continue; }
    out.push({ ip, ...entry, until: entry.until });
  }
  return out;
}

let refreshTimer = null;
/** Load blocks and schedule periodic refresh. Call once at startup. */
async function init() {
  await loadAll();
  if (!refreshTimer) {
    refreshTimer = setInterval(loadAll, 60 * 1000).unref();
  }
}

module.exports = {
  init,
  loadAll,
  isBlocked,
  blockInfo,
  blockIp,
  unblockIp,
  listBlocked,
  recordAndMaybeBlock,
  normIp
};
