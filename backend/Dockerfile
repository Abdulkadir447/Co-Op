# Co-op backend image (Supabase/Postgres via asyncpg).
#
# The app is a package (`backend.main`); uvicorn is therefore launched from the
# repository root so `backend.main`'s relative imports resolve (Task 11 / audit
# C2 — the previous `uvicorn main:app` failed with "attempted relative import").
#
# PORT: a container host that assigns a port (Render, Cloud Run, Heroku) sets
# the PORT environment variable and forwards public traffic to whatever it
# names. This image binds ${PORT:-8000} — the host's port when there is one,
# 8000 otherwise, so the local compose/nginx setup is unchanged. Binding
# 0.0.0.0 is mandatory: a container that binds 127.0.0.1 is unreachable.
FROM python:3.11-slim

WORKDIR /app

COPY backend/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir -r requirements.txt

COPY backend ./backend
# config/<env>.json is read by backend/config.py at runtime (repo-root layout).
COPY config ./config
# alembic.ini lives at the repo root and points at backend/alembic. Without
# this copy `alembic upgrade head` cannot run inside the image — which is
# exactly what a deploy hook or a one-off `docker run` needs to do.
COPY alembic.ini ./alembic.ini

# 8000 is the local/compose port; 10000 is Render's default. EXPOSE is
# metadata only — the port actually bound is $PORT.
EXPOSE 8000 10000

# `exec` so uvicorn becomes PID 1 and receives SIGTERM directly: that is what
# makes a redeploy a clean shutdown instead of a 30-second kill.
CMD ["sh", "-c", "exec uvicorn backend.main:app --host 0.0.0.0 --port ${PORT:-8000}"]
