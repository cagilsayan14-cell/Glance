# Deploying the API

The API must run all the time: it watches stops and runs the algo. Do not use a plan that sleeps when idle, such as Render's free tier. **Run one instance.** More instances do not trade twice, but live updates only reach clients connected to the one that runs the loops.

## 1. Database

Create a PostgreSQL project on Neon or Supabase and copy the connection string:

- **Neon:** ends with `?sslmode=require`.
- **Supabase:** use the *session pooler* string (the direct one is IPv6-only) and end it with `?sslmode=require&uselibpqcompat=true`. Supabase signs its certificates itself, and the Node driver otherwise rejects them. The connection is encrypted, but the certificate is not checked.

The API creates its tables at first start. The loops query the database every second, so a free tier that bills or limits active hours can run out; check this first (Neon's free compute hours in particular). On a VPS, PostgreSQL can run next to the API instead.

## 2. API

**Railway:** New project → Deploy from GitHub repo. In the service settings set the Dockerfile path to `apps/api/Dockerfile` (variable `RAILWAY_DOCKERFILE_PATH`), the root directory to `/`, the health check path to `/health`, and turn serverless (app sleeping) off.

**Fly.io:** `fly launch --dockerfile apps/api/Dockerfile --internal-port 3001 --no-deploy`, then in `fly.toml` set `auto_stop_machines = "off"` and `min_machines_running = 1`, and run `fly scale count 1`.

**VPS:** install Docker, clone the repo, set the variables and run `docker compose up -d --build`. Put Caddy or nginx in front for HTTPS; wallets and browsers need it. Change the database password in `docker-compose.yml` first.

| Variable | Value |
|---|---|
| `DATABASE_URL` | From step 1 |
| `WEB_ORIGINS` | The web app's address, e.g. `https://glance.vercel.app` |
| `ANTHROPIC_API_KEY` | Optional; without it proposals are rule-based |

`PORT` is set by the host. The other variables in `.env.example` have working defaults. Set secrets in the host's dashboard, never in the repo.

## 3. Check

Open `https://<api>/health`: `status` should be `ok` and `runsTradingLoops` `true`. Then run `SMOKE_ORIGIN=https://<web app> pnpm api:smoke https://<api>`. This creates a throwaway test user in that database.
