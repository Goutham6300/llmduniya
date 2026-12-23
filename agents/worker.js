// Dedicated worker thread for the Database Monitoring Agent.
// Runs the agent loop OFF the main server event loop so the chat request and
// the rest of the app stay responsive. Communicates with the server via
// worker_threads message passing.
//
// Protocol (parent -> worker):
//   { id, type: 'chat',   history: [{role, content}] }
//   { id, type: 'monitor', task: '...' }
// Worker -> parent:
//   { id, ok: true, result }
//   { id, ok: false, error }
import { parentPort } from "node:worker_threads";
import { chatWithAgent, runMonitor } from "./agent.js";

if (!parentPort) {
  console.error("worker.js must be run as a worker thread");
  process.exit(1);
}

parentPort.on("message", async (msg) => {
  const { id, type } = msg || {};
  try {
    let result;
    if (type === "chat") result = await chatWithAgent(msg.history || []);
    else if (type === "monitor") result = await runMonitor(msg.task);
    else throw new Error(`Unknown worker job type: ${type}`);
    parentPort.postMessage({ id, ok: true, result });
  } catch (err) {
    parentPort.postMessage({ id, ok: false, error: String((err && err.message) || err) });
  }
});

// Surface unexpected failures to the parent so it can restart us.
process.on("uncaughtException", (e) => {
  parentPort.postMessage({ fatal: true, error: String((e && e.message) || e) });
});
process.on("unhandledRejection", (e) => {
  parentPort.postMessage({ fatal: true, error: String((e && e.message) || e) });
});
