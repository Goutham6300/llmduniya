'use strict';
// Week 4: The "Librarian" embedding service.
//
// Loads Xenova/all-MiniLM-L6-v2 ONCE (at startup via warmup(), or lazily on the
// first generateEmbedding call) and converts text into a 384-dim float vector
// for the project codebase vector index (project_embeddings).
//
// To avoid loading the ~80MB model twice, this module delegates the actual
// inference to the existing warm worker in ./embedding.js (same model, same
// 384-dim output, kept off the main event loop). If that module is unavailable
// we fall back to a local @huggingface/transformers pipeline.

const EMBEDDING_DIM = 384;
const MODEL_ID = 'Xenova/all-MiniLM-L6-v2';

let delegate = null;        // { generateEmbedding, warmupEmbedder } from ./embedding
let inlineExtractor = null; // fallback pipeline
let readyPromise = null;    // resolves when the model is loaded

function loadDelegate() {
  if (delegate) return delegate;
  try {
    // Reuse the proven worker-backed embedder so we never double-load the model.
    delegate = require('./embedding');
    return delegate;
  } catch (err) {
    console.warn('⚠️ embedder: ./embedding unavailable, using inline pipeline:', err.message);
    delegate = null;
    return null;
  }
}

async function getInlineExtractor() {
  if (inlineExtractor) return inlineExtractor;
  const { pipeline } = require('@huggingface/transformers');
  console.log('⏳ Loading local embedding model (' + MODEL_ID + ') once...');
  inlineExtractor = await pipeline('feature-extraction', MODEL_ID);
  console.log('✅ Embedding model loaded.');
  return inlineExtractor;
}

function normalizeInput(text) {
  return String(text == null ? '' : text).replace(/\s+/g, ' ').trim().slice(0, 1500);
}

/**
 * Load the model ahead of first use. Call at startup so the download/load
 * happens during boot, not on a live request. Safe to call multiple times.
 */
function warmup() {
  if (readyPromise) return readyPromise;
  readyPromise = (async () => {
    const started = Date.now();
    const d = loadDelegate();
    if (d && typeof d.warmupEmbedder === 'function') {
      try {
        await d.warmupEmbedder();
        console.log(`✅ embedder ready in ${Date.now() - started}ms (shared worker).`);
        return;
      } catch (err) {
        console.warn('⚠️ embedder: shared warmup failed, falling back inline:', err.message);
      }
    }
    try {
      await getInlineExtractor();
      console.log(`✅ embedder ready in ${Date.now() - started}ms (inline).`);
    } catch (err) {
      console.warn('⚠️ embedder warmup failed:', err.message);
    }
  })();
  return readyPromise;
}

/**
 * Generate a 384-dim embedding for the given text.
 * @param {string} text
 * @returns {Promise<number[]>} array of 384 floats (L2-normalized, mean-pooled)
 */
async function generateEmbedding(text) {
  const input = normalizeInput(text);
  if (!input) throw new Error('Cannot embed empty text');

  // Preferred path: the shared warm worker (never blocks the event loop).
  const d = loadDelegate();
  if (d && typeof d.generateEmbedding === 'function') {
    try {
      const vec = await d.generateEmbedding(input);
      if (Array.isArray(vec) && vec.length === EMBEDDING_DIM) return vec;
    } catch (err) {
      // Fall through to inline on any worker error.
      console.warn('⚠️ embedder: shared embed failed, trying inline:', err.message);
    }
  }

  const extractor = await getInlineExtractor();
  const output = await extractor(input, { pooling: 'mean', normalize: true });
  return Array.from(output.data);
}

module.exports = { generateEmbedding, warmup, EMBEDDING_DIM, MODEL_ID };
