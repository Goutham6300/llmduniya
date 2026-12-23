import express from "express";
import pg from "pg";

// A DIFFERENT, more powerful role that only this admin code uses. The agent never sees this URL.
const admin = new pg.Pool({ connectionString: process.env.ADMIN_DB_URL, max: 2, statement_timeout: 5000 });

export const approvals = express.Router();

// TODO: replace with your real admin authentication (and ideally MFA). Never leave this open.
function requireAdmin(req, res, next) {
  if (!req.user?.isAdmin) return res.status(403).json({ error: "forbidden" });
  next();
}
approvals.use(requireAdmin);

// Fixed SQL per action. Nothing the model wrote is ever executed as SQL.
// `users` has no status column in this app, so flag_user records an audit entry
// (non-destructive) and kill_query terminates a backend.
const EXECUTORS = {
  flag_user: (p) => [
    "insert into admin_audit (admin_email, action, target) values ($1, 'flag_user', $2)",
    [process.env.AGENT_ACTOR || "monitor-agent", String(p.user_id)],
  ],
  kill_query: (p) => ["select pg_terminate_backend($1)", [p.pid]],
};

approvals.get("/actions/pending", async (_req, res) => {
  const r = await admin.query(
    "select id, run_id, action, params, reason, created_at from agent_actions where status = 'pending' order by created_at");
  res.json(r.rows);
});

approvals.post("/actions/:id/reject", async (req, res) => {
  await admin.query(
    "update agent_actions set status='rejected', decided_by=$2, decided_at=now() where id=$1 and status='pending'",
    [req.params.id, req.user.id]);
  res.json({ ok: true });
});

approvals.post("/actions/:id/approve", async (req, res) => {
  // Claim the row first so it can only be executed once.
  const claim = await admin.query(
    "update agent_actions set status='approved', decided_by=$2, decided_at=now() where id=$1 and status='pending' returning action, params",
    [req.params.id, req.user.id]);
  if (!claim.rowCount) return res.status(409).json({ error: "not pending" });

  const { action, params } = claim.rows[0];
  try {
    const build = EXECUTORS[action];
    if (!build) throw new Error("unknown action");
    const [sql, args] = build(params);
    await admin.query(sql, args);
    await admin.query("update agent_actions set status='done' where id=$1", [req.params.id]);
    res.json({ ok: true });
  } catch (e) {
    await admin.query("update agent_actions set status='failed' where id=$1", [req.params.id]);
    res.status(500).json({ error: "execution failed" });
  }
});

