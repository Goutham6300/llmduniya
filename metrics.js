/**
 * Lightweight in-memory metrics tracker.
 * No external deps. No DB writes per request.
 * Keeps the last 1000 samples per metric name.
 */

const metrics = {
  enabled: process.env.METRICS_ENABLED !== 'false',
  store: new Map(),

  /**
   * Record a single observation.
   * @param {string} name   metric name, e.g. 'chat_ttft', 'db_query'
   * @param {number} value  duration in ms (or any numeric value)
   * @param {object} tags   optional context, e.g. { model: 'gpt-4o', provider: 'openai' }
   */
  record(name, value, tags = {}) {
    if (!this.enabled) return;
    if (typeof value !== 'number' || !isFinite(value)) return;

    if (!this.store.has(name)) this.store.set(name, []);
    const entries = this.store.get(name);

    entries.push({ value, tags, timestamp: Date.now() });

    // Ring buffer — cap at 1000 entries per metric
    if (entries.length > 1000) entries.shift();

    // Console warning for slow operations
    if (value > 2000) {
      console.warn(`[slow] ${name}: ${value}ms`, tags);
    }
  },

  /** Get raw entries for a metric. */
  get(name) {
    return this.store.get(name) || [];
  },

  /** Compute min/avg/p50/p95/p99/max for a metric. */
  getStats(name) {
    const entries = this.get(name);
    if (!entries.length) return null;

    const values = entries.map(e => e.value).sort((a, b) => a - b);
    const sum = values.reduce((a, b) => a + b, 0);

    return {
      count: values.length,
      min: values[0],
      max: values[values.length - 1],
      avg: Math.round(sum / values.length),
      p50: values[Math.floor(values.length * 0.50)],
      p95: values[Math.floor(values.length * 0.95)],
      p99: values[Math.floor(values.length * 0.99)]
    };
  },

  /** Stats for every metric ever recorded. */
  getAllStats() {
    const result = {};
    for (const name of this.store.keys()) {
      result[name] = this.getStats(name);
    }
    return result;
  },

  /** Clear all metrics — useful after a deploy. */
  reset() {
    this.store.clear();
  }
};

module.exports = metrics;