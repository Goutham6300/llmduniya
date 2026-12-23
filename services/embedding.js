// Embedding facade.
// Primary path: a persistent worker thread (see embeddingWorker.js) so the
// CPU-heavy MiniLM inference never blocks the main event loop — this keeps
// chat TTFB/streaming smooth.
// Fallback: inline pipeline loading if the worker cannot start.
const path = require('path');
const { Worker } = require('worker_threads');

let worker = null;
let workerDisabled = false;
let nextId = 1;
const pending = new Map();
let warmupPromise = null;

// Inline fallback (only used if worker_threads is unavailable).
let inlineExtractor = null;
async function inlineEmbed(text) {
  const { pipeline } = require('@huggingface/transformers');
  if (!inlineExtractor) {
    console.log('⏳ Loading local embedding model (inline)...');
    inlineExtractor = await pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2');
    console.log('✅ Embedding model loaded (inline).');
  }
  const input = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 1500);
  if (!input) throw new Error('Cannot embed empty text');
  const output = await inlineExtractor(input, { pooling: 'mean', normalize: true });
  return Array.from(output.data);
}

function failAll(err) {
  for (const [, p] of pending) p.reject(err);
  pending.clear();
}

function getWorker() {
  if (worker || workerDisabled) return worker;
  try {
    worker = new Worker(path.join(__dirname, 'embeddingWorker.js'));
    worker.on('message', (msg) => {
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      if (msg.ok) p.resolve(msg.embedding || true);
      else p.reject(new Error(msg.error || 'Embedding worker error'));
      // Idle again — let the process exit if nothing else is pending.
      if (worker && pending.size === 0 && typeof worker.unref === 'function') worker.unref();
    });
    worker.on('error', (err) => {
      console.error('❌ Embedding worker error:', err.message);
      failAll(err);
      workerDisabled = true;
      worker = null;
    });
    worker.on('exit', (code) => {
      if (code !== 0) {
        console.error(`❌ Embedding worker exited with code ${code}`);
        failAll(new Error('Embedding worker exited'));
      }
      workerDisabled = true;
      worker = null;
    });
  } catch (err) {
    console.error('⚠️ Could not start embedding worker, using inline fallback:', err.message);
    workerDisabled = true;
    worker = null;
  }
  return worker;
}

function runOnWorker(type, text) {
  return new Promise((resolve, reject) => {
    const w = getWorker();
    if (!w) return reject(new Error('worker-unavailable'));
    const id = nextId++;
    pending.set(id, { resolve, reject });
    // Keep the event loop alive until this reply arrives.
    if (typeof w.ref === 'function') w.ref();
    w.postMessage({ id, type, text });
  });
}

/**
 * Load the model ahead of first use. Call at startup so the ~80MB
 * download/load happens during boot, not on a live request.
 */
function warmupEmbedder() {
  if (warmupPromise) return warmupPromise;
  warmupPromise = (async () => {
    const started = Date.now();
    try {
      await runOnWorker('warmup');
      console.log(`✅ Embedding model warmed in ${Date.now() - started}ms (worker).`);
    } catch (err) {
      try {
        await inlineEmbed('warmup');
        console.log(`✅ Embedding model warmed in ${Date.now() - started}ms (inline fallback).`);
      } catch (err2) {
        console.warn('⚠️ Embedding warmup failed (memory will be slower on first use):', err2.message);
      }
    }
  })();
  return warmupPromise;
}

async function generateEmbedding(text) {
  try {
    return await runOnWorker('embed', text);
  } catch (err) {
    return inlineEmbed(text);
  }
}

module.exports = { generateEmbedding, warmupEmbedder };
