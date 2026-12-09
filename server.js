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
  return
