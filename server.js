console.log("Starting task tracker...");
const express = require("express");
const path = require("path");
const { Pool } = require("pg");

if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is not set. Add it in Render > Environment.");
  process.exit(1);
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

const STATUSES = ["todo", "doing", "done"];
const PRIORITIES = ["low", "medium", "high"];
const LISTS = { people: "assignee", categories: "category" }; // list table -> task column
const COLS = `id, title, status, priority, assignee, category, to_char(due_date,'YYYY-MM-DD') AS due_date, notes`;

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
  await pool.query(`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT ''`);
  for (const [table, col] of Object.entries(LISTS)) {
    await pool.query(`CREATE TABLE IF NOT EXISTS ${table} (id SERIAL PRIMARY KEY, name TEXT UNIQUE NOT NULL)`);
    await pool.query(
      `INSERT INTO ${table} (name) SELECT DISTINCT ${col} FROM tasks WHERE ${col} <> '' ON CONFLICT DO NOTHING`);
  }
}

const wrap = (fn) => (req, res) =>
  fn(req, res).catch((e) => {
    console.error(e);
    res.status(500).json({ error: "Server error" });
  });

async function inList(table, name) {
  const { rowCount } = await pool.query(`SELECT 1 FROM ${table} WHERE name = $1`, [name]);
  return rowCount > 0;
}

// ---- lists (people, categories) ----
app.get("/api/lists", wrap(async (_req, res) => {
  const out = {};
  for (const t of Object.keys(LISTS)) {
    out[t] = (await pool.query(`SELECT id, name FROM ${t} ORDER BY name`)).rows;
  }
  res.json(out);
}));

app.post("/api/lists/:type", wrap(async (req, res) => {
  const t = req.params.type;
  if (!LISTS[t]) return res.status(404).json({ error: "Unknown list" });
  const name = (req.body.name || "").trim();
  if (!name) return res.status(400).json({ error: "Name is required" });
  await pool.query(`INSERT INTO ${t} (name) VALUES ($1) ON CONFLICT DO NOTHING`, [name]);
  res.status(201).json({ ok: true });
}));

app.delete("/api/lists/:type/:id", wrap(async (req, res) => {
  const t = req.params.type;
  if (!LISTS[t]) return res.status(404).json({ error: "Unknown list" });
  const { rows } = await pool.query(`SELECT name FROM ${t} WHERE id = $1`, [req.params.id]);
  if (!rows.length) return res.status(404).json({ error: "Not found" });
  const used = await pool.query(`SELECT count(*)::int AS n FROM tasks WHERE ${LISTS[t]} = $1`, [rows[0].name]);
  if (used.rows[0].n) {
    return res.status(409).json({
      error: `"${rows[0].name}" is used by ${used.rows[0].n} task(s). Reassign them first.`,
    });
  }
  await pool.query(`DELETE FROM ${t} WHERE id = $1`, [req.params.id]);
  res.status(204).end();
}));

// ---- tasks ----
app.get("/api/tasks", wrap(async (_req, res) => {
  const { rows } = await pool.query(
    `SELECT ${COLS} FROM tasks ORDER BY (status='done'), due_date NULLS LAST, id DESC`);
  res.json(rows);
}));

app.post("/api/tasks", wrap(async (req, res) => {
  const { title, priority = "medium", due_date = null } = req.body;
  const assignee = (req.body.assignee || "").trim();
  const category = (req.body.category || "").trim();
  const notes = (req.body.notes || "").trim(); // optional when adding
  if (!title || !title.trim()) return res.status(400).json({ error: "Title is required" });
  if (!assignee || !category) return res.status(400).json({ error: "Responsible person and category are required" });
  if (!(await inList("people", assignee)) || !(await inList("categories", category))) {
    return res.status(400).json({ error: "Choose the responsible person and category from the lists" });
  }
  if (!PRIORITIES.includes(priority)) return res.status(400).json({ error: "Invalid priority" });
  const { rows } = await pool.query(
    `INSERT INTO tasks (title, priority, due_date, notes, assignee, category)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING ${COLS}`,
    [title.trim(), priority, due_date || null, notes, assignee, category]);
  res.status(201).json(rows[0]);
}));

app.patch("/api/tasks/:id", wrap(async (req, res) => {
  const { title, status, priority, due_date, notes, assignee, category } = req.body;
  if (status && !STATUSES.includes(status)) return res.status(400).json({ error: "Invalid status" });
  if (priority && !PRIORITIES.includes(priority)) return res.status(400).json({ error: "Invalid priority" });
  // comment is required whenever a task is edited
  if (notes !== undefined && !String(notes).trim()) return res.status(400).json({ error: "Comment is required" });
  if (assignee !== undefined && !(await inList("people", String(assignee).trim()))) {
    return res.status(400).json({ error: "Choose the responsible person from the list" });
  }
  if (category !== undefined && !(await inList("categories", String(category).trim()))) {
    return res.status(400).json({ error: "Choose the category from the list" });
  }
  const { rows } = await pool.query(
    `UPDATE tasks SET
       title    = COALESCE($2, title),
       status   = COALESCE($3, status),
       priority = COALESCE($4, priority),
       due_date = CASE WHEN $5::boolean THEN $6::date ELSE due_date END,
       notes    = COALESCE($7, notes),
       assignee = COALESCE($8, assignee),
       category = COALESCE($9, category)
     WHERE id = $1
     RETURNING ${COLS}`,
    [req.params.id, title ?? null, status ?? null, priority ?? null,
     "due_date" in req.body, due_date || null, notes ?? null,
     assignee === undefined ? null : String(assignee).trim(),
     category === undefined ? null : String(category).trim()]);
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
  const head = "id,title,category,responsible,status,priority,due_date,comment";
  const body = rows.map((r) =>
    [r.id, r.title, r.category, r.assignee, r.status, r.priority, r.due_date, r.notes].map(esc).join(","));
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", "attachment; filename=tasks.csv");
  res.send("\uFEFF" + [head, ...body].join("\n"));
}));

const port = process.env.PORT || 3000;
init()
  .then(() => app.listen(port, "0.0.0.0", () => console.log(`Listening on ${port}`)))
  .catch((e) => { console.error("DB init failed:", e.message); process.exit(1); });
