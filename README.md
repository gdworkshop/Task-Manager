# Task tracker (Node + Express + Neon Postgres)

## Run locally
1. `npm install`
2. Copy `.env.example` to `.env`, paste your Neon connection string.
3. `export $(cat .env | xargs) && npm start` (Windows PowerShell: `$env:DATABASE_URL="..."; npm start`)
4. Open http://localhost:3000. The `tasks` table is created automatically.

## Deploy
1. Create a Neon project, copy the connection string (`...?sslmode=require`).
2. Push this folder to a GitHub repo.
3. On Render: New > Web Service > pick the repo.
   - Runtime: Node
   - Build command: `npm install`
   - Start command: `npm start`
   - Environment: add `DATABASE_URL` = your Neon string
4. Deploy. Your tracker will be live at the `onrender.com` URL.

Note: there is no login, so anyone with the URL can edit tasks. Keep the URL private or add auth before sharing it.
