'use strict';
// Week 4: Semantic indexing for project codebases.
// - chunkText(): split a file into overlapping chunks (500 chars, 50 overlap).
// - indexProject(): (re)build project_embeddings for every file in a project.
// - searchProject(): embed a query and return the top-N matching chunks.
//
// Embeddings are stored via the pgvector `vector` type and queried with the
// cosine-distance operator `<->`, ordered ascending (nearest first).

const db = require('../database');
const pgvector = require('pgvector');
const { generateEmbedding, EMBEDDING_DIM } = require('./embedder');

const CHUNK_SIZE = 500;
const CHUNK_OVERLAP = 50;
const SEARCH_LIMIT = 5;
const GLOBAL_KNOWLEDGE_LIMIT = 3;

// Split text into ~CHUNK_SIZE char windows with CHUNK_OVERLAP char overlap.
// Prefers to cut on a newline near the window boundary so chunks stay readable.
function chunkText(text, size = CHUNK_SIZE, overlap = CHUNK_OVERLAP) {
  const src = String(text == null ? '' : text);
  if (!src.trim()) return [];
  if (size <= 0) return [src];
  const step = Math.max(1, size - overlap);
  const chunks = [];
  for (let start = 0; start < src.length; start += step) {
    let end = Math.min(start + size, src.length);
    // Try to end on a newline within the last 25% of the window for nicer chunks.
    if (end < src.length) {
      const slice = src.slice(start, end);
      const nl = slice.lastIndexOf('\n');
      if (nl > size * 0.75) end = start + nl + 1;
    }
    const chunk = src.slice(start, end);
    if (chunk.trim()) chunks.push(chunk);
    if (end >= src.length) break;
  }
  return chunks;
}

// Embed a chunk for storage; returns a pgvector SQL literal or null on failure.
async function embedToSql(text) {
  const vec = await generateEmbedding(text);
  if (!Array.isArray(vec) || vec.length !== EMBEDDING_DIM) {
    throw new Error('Embedder returned unexpected vector length');
  }
  return pgvector.toSql(vec);
}

/**
 * (Re)build the semantic index for a project from its stored files.
 * Uses all files by default, or only the provided paths when given.
 * Deletes existing chunks (for the whole project, or just the given files)
 * before inserting fresh ones, so re-indexing is idempotent.
 *
 * @returns {Promise<{ files:number, chunks:number }>}
 */
async function indexProject(projectId, filePaths) {
  const scoped = Array.isArray(filePaths) && filePaths.length > 0;

  let files;
  if (scoped) {
    files = await db.query(
      'SELECT file_path, content FROM user_files WHERE project_id = $1 AND file_path = ANY($2::text[]) ORDER BY file_path',
      [projectId, filePaths]
    );
  } else {
    files = await db.query(
      'SELECT file_path, content FROM user_files WHERE project_id = $1 ORDER BY file_path',
      [projectId]
    );
  }

  // Clear old chunks for the same scope first (idempotent re-index).
  if (scoped) {
    await db.query('DELETE FROM project_embeddings WHERE project_id = $1 AND file_path = ANY($2::text[])', [projectId, filePaths]);
  } else {
    await db.query('DELETE FROM project_embeddings WHERE project_id = $1', [projectId]);
  }

  let chunkCount = 0;
  let fileCount = 0;
  for (const f of files.rows) {
    const chunks = chunkText(f.content);
    if (!chunks.length) continue;
    fileCount += 1;
    for (const chunk of chunks) {
      let sql;
      try {
        sql = await embedToSql(chunk);
      } catch (err) {
        console.warn('⚠️ index: failed to embed chunk of ' + f.file_path + ':', err.message);
        continue;
      }
      await db.query(
        'INSERT INTO project_embeddings (project_id, file_path, chunk_text, embedding) VALUES ($1, $2, $3, $4)',
        [projectId, f.file_path, chunk, sql]
      );
      chunkCount += 1;
    }
  }
  return { files: fileCount, chunks: chunkCount };
}

/**
 * Vector search: embed the query and return the top matching chunks for a
 * project, nearest first.
 *
 * @param {string} projectId
 * @param {string} query
 * @param {number} [limit=5]
 * @returns {Promise<Array<{ file_path:string, chunk_text:string, distance:number }>>}
 */
async function searchProject(projectId, query, limit = SEARCH_LIMIT) {
  const text = String(query == null ? '' : query).trim();
  if (!text) return [];
  const querySql = await embedToSql(text);
  const res = await db.query(
    `SELECT file_path, chunk_text, embedding <-> $2::vector AS distance
       FROM project_embeddings
      WHERE project_id = $1
      ORDER BY embedding <-> $2::vector
      LIMIT $3`,
    [projectId, querySql, limit]
  );
  return res.rows.map((r) => ({
    file_path: r.file_path,
    chunk_text: r.chunk_text,
    distance: Number(r.distance)
  }));
}

/**
 * Vector search over the Global Security Knowledge Base (global_knowledge).
 * Embeds the query and returns the top-N most similar known CVEs / OWASP rules,
 * nearest first.
 *
 * @param {string} query
 * @param {number} [limit=3]
 * @returns {Promise<Array<{ cve_id:string, description:string, severity:string, distance:number }>>}
 */
async function searchGlobalKnowledge(query, limit = GLOBAL_KNOWLEDGE_LIMIT) {
  const text = String(query == null ? '' : query).trim();
  if (!text) return [];
  const querySql = await embedToSql(text);
  const res = await db.query(
    `SELECT cve_id, description, severity, embedding <-> $1::vector AS distance
       FROM global_knowledge
      ORDER BY embedding <-> $1::vector
      LIMIT $2`,
    [querySql, limit]
  );
  return res.rows.map((r) => ({
    cve_id: r.cve_id,
    description: r.description,
    severity: r.severity,
    distance: Number(r.distance)
  }));
}

/**
 * Convenience: format the top matching CVEs for injection into a system prompt.
 */
function formatKnowledgeRows(rows) {
  if (!rows.length) return '';
  return rows
    .map((r) => `- [${r.cve_id || 'RULE'}] (${r.severity || 'Unknown'}) ${r.description}`)
    .join('\n');
}

async function getGlobalKnowledgeText(query, limit = GLOBAL_KNOWLEDGE_LIMIT) {
  const rows = await searchGlobalKnowledge(query, limit);
  return formatKnowledgeRows(rows);
}

// Several short queries retrieve different standards (WSTG, ASVS, cheat sheets,
// code review, NIST) that a single blended embedding would miss. Nearest unique rows win.
async function searchGlobalKnowledgeMerged(queries, limit = 8) {
  const cap = Math.min(Math.max(Number(limit) || 8, 1), 12);
  const seen = new Map();
  for (const query of queries || []) {
    const text = String(query == null ? '' : query).trim();
    if (text.length < 8) continue;
    let rows = [];
    try { rows = await searchGlobalKnowledge(text.slice(0, 1500), cap); }
    catch (e) { continue; }
    for (const row of rows) {
      const id = row.cve_id || row.description.slice(0, 80);
      const prev = seen.get(id);
      if (!prev || row.distance < prev.distance) seen.set(id, row);
    }
  }
  return [...seen.values()].sort((a, b) => a.distance - b.distance).slice(0, cap);
}

async function getGlobalKnowledgeTextMerged(queries, limit = 8) {
  return formatKnowledgeRows(await searchGlobalKnowledgeMerged(queries, limit));
}

/**
 * Convenience: return the top chunks formatted for injection into a system
 * prompt, or '' when there is nothing relevant.
 */
async function getRelevantChunksText(projectId, query, limit = SEARCH_LIMIT) {
  const rows = await searchProject(projectId, query, limit);
  if (!rows.length) return '';
  return rows
    .map((r, i) => `### [${i + 1}] ${r.file_path}\n${r.chunk_text}`)
    .join('\n\n');
}

/**
 * Fetch top 3-5 most relevant code chunks for a project using pgvector.
 */
async function getRelevantContext(projectId, query, limit = SEARCH_LIMIT) {
  const lim = typeof limit === 'number' ? Math.min(Math.max(limit, 3), 5) : SEARCH_LIMIT;
  return await getRelevantChunksText(projectId, query, lim);
}

module.exports = {
  chunkText,
  indexProject,
  searchProject,
  getRelevantChunksText,
  getRelevantContext,
  searchGlobalKnowledge,
  searchGlobalKnowledgeMerged,
  getGlobalKnowledgeText,
  getGlobalKnowledgeTextMerged,
  CHUNK_SIZE,
  CHUNK_OVERLAP,
  SEARCH_LIMIT,
  GLOBAL_KNOWLEDGE_LIMIT
};
