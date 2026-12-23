// Worker thread for CPU-bound embedding inference.
// Runs @huggingface/transformers off the main event loop so chat streaming / TTFB
// are never blocked by ONNX inference. The model is loaded once when the
// worker starts (warmed at boot) and reused for all requests.
const { parentPort } = require('worker_threads');
const { pipeline } = require('@huggingface/transformers');

let extractorPromise = null;

function getExtractor() {
  if (!extractorPromise) {
    extractorPromise = pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2');
  }
  return extractorPromise;
}

async function embed(text) {
  const input = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 1500);
  if (!input) throw new Error('Cannot embed empty text');
  const extractor = await getExtractor();
  const output = await extractor(input, { pooling: 'mean', normalize: true });
  return Array.from(output.data);
}

parentPort.on('message', async (msg) => {
  if (!msg || typeof msg !== 'object') return;
  const { id, type, text } = msg;
  try {
    if (type === 'warmup') {
      await getExtractor();
      parentPort.postMessage({ id, ok: true });
      return;
    }
    if (type === 'embed') {
      const embedding = await embed(text);
      parentPort.postMessage({ id, ok: true, embedding });
      return;
    }
    parentPort.postMessage({ id, ok: false, error: 'Unknown task' });
  } catch (err) {
    parentPort.postMessage({ id, ok: false, error: err.message });
  }
});
