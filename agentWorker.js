'use strict';
// Main-thread manager for the Database-Monitoring-Agent worker thread.
// Spawns agents/worker.js (ESM) via worker_threads and exposes a promise-based
// API. Requests are correlated by id; each has a timeout; the worker is
// auto-respawned if it dies.
const path = require('path');
const crypto = require('crypto');
const { Worker } = require('worker_threads');

const WORKER_PATH = path.join(__dirname, 'agents', 'worker.js');
const AGENTS_DIR = path.join(__dirname, 'agents');
const REQUEST_TIMEOUT_MS = 150000;

let worker = null;
const pending = new Map(); // id -> { resolve, reject, timer }

function ensureEnv() {
  // The worker imports agent.js which reads these; make sure the agent talks to
  // our DB and uses the app's DeepSeek key unless dedicated values are set.
  if (!process.env.AGENT_RO_URL && process.env.DATABASE_URL) {
    process.env.AGENT_RO_URL = process.env.DATABASE_URL;
  }
  if (!process.env.DEEPSEEK_API_KEY && process.env.DEEPSEEK_KEY_1) {
    process.env.DEEPSEEK_API_KEY = process.env.DEEPSEEK_KEY_1;
  }
}

function spawn() {
  ensureEnv();
  worker = new Worker(WORKER_PATH, {
    cwd: AGENTS_DIR,
    env: process.env,
    // Give the worker its own small heap headroom; agent work is I/O bound.
    resourceLimits: { maxOldGenerationSizeMb: 256 },
  });

  worker.on('message', (msg) => {
    if (msg && msg.fatal) {
      // Worker hit an uncaught error; reject everything in-flight and respawn.
      rejectAll(new Error('Agent worker crashed: ' + msg.error));
      respawn();
      return;
    }
    const entry = pending.get(msg && msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    clearTimeout(entry.timer);
    if (msg.ok) entry.resolve(msg.result);
    else entry.reject(new Error(msg.error || 'Agent worker error'));
  });

  worker.on('error', (err) => {
    rejectAll(err);
    respawn();
  });

  worker.on('exit', (code) => {
    if (code !== 0) {
      rejectAll(new Error('Agent worker exited with code ' + code));
      respawn();
    }
  });
}

let respawnScheduled = false;
function respawn() {
  if (respawnScheduled) return;
  respawnScheduled = true;
  worker = null;
  setTimeout(() => { respawnScheduled = false; try { spawn(); } catch (_) {} }, 500);
}

function rejectAll(err) {
  for (const [, entry] of pending) {
    clearTimeout(entry.timer);
    entry.reject(err);
  }
  pending.clear();
}

function getWorker() {
  if (!worker) spawn();
  return worker;
}

function request(type, payload) {
  return new Promise((resolve, reject) => {
    const id = crypto.randomUUID();
    const w = getWorker();
    const timer = setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id);
        reject(new Error('Agent request timed out'));
      }
    }, REQUEST_TIMEOUT_MS);
    pending.set(id, { resolve, reject, timer });
    w.postMessage({ id, type, ...payload });
  });
}

function chat(history) { return request('chat', { history }); }
function monitor(task) { return request('monitor', { task }); }
function warm() { try { getWorker(); } catch (_) { /* ignore */ } }
function stop() {
  rejectAll(new Error('Shutting down'));
  if (worker) { worker.terminate(); worker = null; }
}

module.exports = { chat, monitor, warm, stop };
