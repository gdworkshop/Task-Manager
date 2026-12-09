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
    // copy any names already typed into tasks into the lists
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

// ---- tasks
