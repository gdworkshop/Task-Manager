const express = require("express");
const path = require("path");
const { Pool } = require("pg");

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

const STATUSES = ["todo", "doing", "done"];
const PRIORITIES = ["low", "medium", "high"];
const COLS = `id, title, status, priority, assignee, to_char(due_date,'YYYY-MM-DD') AS due_date, notes`;

async function init() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS tasks (
      id          SERIAL PRIMARY KEY,
      title       TEXT NOT NULL,
      status      TEXT NOT NULL DEFAULT 'todo',
      priority    TEXT NOT NULL DEFAULT 'medium',
      due_date    DATE,
      notes       TEXT NOT NULL DEFAULT '',
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
  await pool.query(`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS assignee TEXT NOT NULL DEFAULT ''`);
}

const wrap = (fn) => (req, res) =>
  fn(req, res).catch((e) => {
    console.error(e);
    res.status(500).json({ error: "Server error" });
  });

app.get("/api/tasks", wrap(async (_req, res) => {
  const { rows } = await pool.query(
    `SELECT ${COLS} FROM tasks ORDER BY (status='done'), due_date NULLS LAST, id DESC`);
  res.json(rows);
}));

app.post("/api/tasks", wrap(async (req, res) => {
  const { title, priority = "medium", due_date = null, notes = "", assignee = "" } = req.body;
  if (!title || !title.trim()) return res.status(400).json({ error: "Title is required" });
  if (!PRIORITIES.includes(priority)) return res.status(400).json({ error: "Invalid priority" });
  const { rows } = await pool.query(
    `INSERT INTO tasks (title, priority, due_date, notes, assignee) VALUES ($1,$2,$3,$4,$5)
     RETURNING ${COLS}`,
    [title.trim(), priority, due_date || null, notes, (assignee || "").trim()]);
  res.status(201).json(rows[0]);
}));

app.patch("/api/tasks/:id", wrap(async (req, res) => {
  const { title, status, priority, due_date, notes, assignee } = req.body;
  if (status && !STATUSES.includes(status)) return res.status(400).json({ error: "Invalid status" });
  if (priority && !PRIORITIES.includes(priority)) return res.status(400).json({ error: "Invalid priority" });
  const { rows } = await pool.query(
    `UPDATE tasks SET
       title    = COALESCE($2, title),
       status   = COALESCE($3, status),
       priority = COALESCE($4, priority),
       due_date = CASE WHEN $5::boolean THEN $6::date ELSE due_date END,
       notes    = COALESCE($7, notes),
       assignee = COALESCE($8, assignee)
     WHERE id = $1
     RETURNING ${COLS}`,
    [req.params.id, title ?? null, status ?? null, priority ?? null,
     "due_date" in req.body, due_date || null, notes ?? null,
     assignee === undefined ? null : String(assignee).trim()]);
  if (!rows.length) return res.status(404).json({ error: "Task not found" });
  res.json(rows[0]);
}));

app.delete("/api/tasks/:id", wrap(async (req, res) => {
  await pool.query("DELETE FROM tasks WHERE id = $1", [req.params.id]);
  res.status(204).end();
}));

// CSV export - opens directly in Excel
app.get("/api/export.csv", wrap(async (_req, res) => {
  const { rows } = await pool.query(`SELECT ${COLS} FROM tasks ORDER BY id`);
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const head = "id,title,responsible,status,priority,due_date,notes";
  const body = rows.map((r) =>
    [r.id, r.title, r.assignee, r.status, r.priority, r.due_date, r.notes].map(esc).join(","));
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", "attachment; filename=tasks.csv");
  res.send("\uFEFF" + [head, ...body].join("\n"));
}));

const port = process.env.PORT || 3000;
init()
  .then(() => app.listen(port, () => console.log(`Listening on ${port}`)))
  .catch((e) => { console.error("DB init failed:", e.message); process.exit(1); });
