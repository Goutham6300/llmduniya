const db = require('../database');
const { generateEmbedding } = require('./embedding');
const pgvector = require('pgvector');

const MAX_DISTANCE = 0.65;
const DUPLICATE_DISTANCE = 0.15;
const MAX_FACTS = 3;
// Xenova/all-MiniLM-L6-v2 produces 384-dim vectors.
const EMBEDDING_DIM = 384;
// Retrieval sits on the chat TTFB critical path — never let it stall a reply.
const MEMORY_TIMEOUT_MS = Number(process.env.MEMORY_TIMEOUT_MS) || 800;

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`${label || 'operation'} timed out after ${ms}ms`)), ms).unref()
    )
  ]);
}

const SMALL_TALK = new Set([
  'hi', 'hello', 'hey', 'yo', 'sup', 'hiya', 'thanks', 'thankyou', 'thx',
  'ok', 'okay', 'cool', 'nice', 'bye', 'goodbye', 'gm', 'gn', 'lol', 'haha',
  'there', 'friend', 'bro', 'sir', 'please', 'yes', 'no', 'yep', 'nope'
]);

const SMALL_PHRASES = [
  'good morning', 'good afternoon', 'good evening', 'good night',
  'whats up', "what's up", 'what s up', 'whats new', "what's new", 'what s new',
  'how are you', 'how r you', 'how are u', 'how r u',
  'whats going on', "what's going on", 'how is it going', 'hows it going',
  'thank you'
];

function normalizeText(text) {
  return String(text || '').replace(/\s+/g, ' ').trim();
}

function asVector(embedding) {
  return pgvector.toSql(embedding);
}

function isChitchat(text) {
  let t = normalizeText(text)
    .toLowerCase()
    .replace(/[^\w\s']/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!t || t.length < 12) return true;
  for (const phrase of SMALL_PHRASES) t = t.replaceAll(phrase, ' ');
  t = t.replace(/\s+/g, ' ').trim();
  if (!t) return true;
  const tokens = t.split(' ').filter(Boolean);
  return tokens.length > 0 && tokens.every((tok) => SMALL_TALK.has(tok));
}

function shouldRetrieveMemory(text) {
  const t = normalizeText(text);
  if (!t || t.length < 3) return false; 
  return true;
}

function looksLikeSelfDisclosure(text) {
  return /\b(i am|i'm|im |i have|i've|i live|i work|i prefer|my name|call me|i like|i hate|i use|i'm a|i am a|my dog|my cat|my wife|my husband|my kid|i live in|my secret|my pin|my code|my number|my password|remember)\b/i.test(text)
    || (/\b(my|mine)\b/i.test(text) && text.length > 10);
}

function isUsableFact(fact) {
  const t = normalizeText(fact).replace(/^[-*•]\s+/, '');
  if (t.length < 8 || t.length > 240) return false;
  if (/^(none|n\/a|no fact|nothing|no lasting|no permanent|no relevant)/i.test(t)) return false;
  return t;
}

async function getRelevantContext(userId, query, limit = MAX_FACTS) {
  const text = normalizeText(query);
  if (!shouldRetrieveMemory(text)) return [];
  try {
    const queryEmbedding = await withTimeout(generateEmbedding(text), MEMORY_TIMEOUT_MS, 'memory embed');

    const res = await db.query(
      `SELECT content, embedding <=> $2::vector AS distance
       FROM user_memories
       WHERE user_id = $1
         AND embedding <=> $2::vector < $3
       ORDER BY embedding <=> $2::vector
       LIMIT $4`,
      [userId, asVector(queryEmbedding), MAX_DISTANCE, limit]
    );

    return res.rows.map((row) => row.content);
  } catch (error) {
    console.error('Failed to retrieve memory:', error.message);
    return [];
  }
}

function buildMemoryPrompt(facts) {
  if (!facts.length) return '';
  return [
    '',
    '--- LONG-TERM MEMORY ---',
    'You have the following facts stored from previous conversations with this user:',
    ...facts.map((fact) => `- ${fact}`),
    '',
    'CRITICAL RULE: If the user asks a question that relates to any of these facts (such as asking for a secret, their name, or past details), you MUST answer using the facts above. Do not say you don\'t have memory.'
  ].join('\n');
}

async function maybeSaveMemory(userId, userText, extractFact) {
  const text = normalizeText(userText);

  // Skip pure chit-chat and tiny messages — nothing worth storing.
  if (isChitchat(text)) return;
  if (typeof extractFact !== 'function') return;

  try {
    const fact = isUsableFact(await extractFact(text));
    if (!fact) return;

    const embedding = await withTimeout(generateEmbedding(fact), MEMORY_TIMEOUT_MS, 'memory embed');
    if (!embedding || embedding.length !== EMBEDDING_DIM) return;

    const dup = await db.query(
      `SELECT 1 FROM user_memories
       WHERE user_id = $1 AND embedding <=> $2::vector < $3
       LIMIT 1`,
      [userId, asVector(embedding), DUPLICATE_DISTANCE]
    );
    if (dup.rows.length) return;

    await db.query(
      'INSERT INTO user_memories (user_id, content, embedding) VALUES ($1, $2, $3)',
      [userId, fact, asVector(embedding)]
    );
  } catch (error) {
    console.error('❌ Failed to save memory:', error.message);
  }
}

module.exports = {
  getRelevantContext,
  maybeSaveMemory,
  buildMemoryPrompt,
  shouldRetrieveMemory
};