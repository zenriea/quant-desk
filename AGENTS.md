# AGENTS.md

Context for AI coding agents (Codex, Claude Code, others). Read this first, then `README.md` for how the desk works and `docs/DECISIONS.md` for why recent changes were made.

## What this is
QuantDesk is a solo, vibe-coded AI research and paper-trading desk. An LLM analyst proposes hypotheses on NASDAQ-listed stocks/ETFs and crypto, the code backtests them on a sealed test window, deterministic gates decide admission, and approved strategies paper-trade $100,000 of virtual money. **Paper trading only: no code path may send orders to a broker.**

## Layout
- `quantdesk/worker.py`: the single worker loop and job scheduler. `run_all.py` starts the API and the worker in one container.
- `quantdesk/api/app.py`: FastAPI backend. `web/`: vanilla JS UI (`app.js`, `ui-model.mjs`) using lightweight-charts.
- `quantdesk/research/`: DSL (`dsl.py`, ast-parsed, no eval), backtester, gates, experiments, and the optional Python sandbox (disabled in production).
- `quantdesk/trading/`: append-only ledger, independent risk engine, live signals, paper fills.
- `quantdesk/agent/`: LLM calls, prompts, research loop, reviews, journal, Q&A.
- `quantdesk/marketdata/`: Alpaca (stocks, free IEX plan, about 16 minutes delayed) and Coinbase (crypto). All bars are 15-minute.
- `quantdesk/db.py`: SQLite in WAL mode, a single-writer lock and startup migrations (schema 8). `quantdesk/backup.py` makes on-volume copies. `quantdesk/offsite.py` makes encrypted rclone backups to Cloudflare R2.

## Tests
Use the same environment as CI (`.github/workflows/tests.yml`):
```sh
pip install -r requirements-dev.txt
QD_MARKET_DATA=synthetic QD_LLM_PROVIDER=none python -m pytest -q
node --check web/app.js && node --check web/ui-model.mjs
```
- Never call Alpaca, Coinbase or any LLM API in tests, and never spend API credit.
- Some sandbox isolation tests run only on Linux.
- A local run on Windows has about 26 failures that `main` also has. CI on Linux is the reference.

## Rules
- The agent, research, trading and market-data code must never write operator settings. A test enforces this.
- New behavior in accounting, fills, gates or the DSL gets a test.
- Keep diffs small and reuse what exists. Don't add dependencies for a few lines.
- Don't commit secrets. All keys live in Railway variables.
- Work on a branch and open a PR. The owner reviews and merges every PR. Never merge or push to `main`.
- Budget is about $0. LLM spend is capped at about $5/month, so don't add paid services.

## Deployment
- Railway Hobby, one Docker container (`Dockerfile`, `run_all.py`), one replica, volume at `/data`. Every merge to `main` auto-deploys.
- Production runs with `QD_LLM_PROVIDER=anthropic` (Claude Haiku), `QD_LLM_PRIMARY_ONLY=1`, `QD_LLM_FALLBACKS=0`, `QD_DSL_ONLY=1` and `QD_SANDBOX_MODE=disabled`.
- The deploy, backup and rollback runbook is `docs/RAILWAY.md`.
- Railway SSH isn't set up, so commands can't be run inside the container. Use the Railway logs and `/api/health` instead.

## Status (2026-12-19)
- The review overhaul (PR #76, 19 commits) is merged and live. The database is fresh and still downloading about 3 years of history.
- Off-platform backups to R2 are configured. The upload succeeds, but `rclone copyto` exits 1 right after it, so the backup is marked failed and retries hourly. PR #77 logs rclone's last error line. Diagnose the failure from that log line.
