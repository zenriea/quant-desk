# Railway Hobby upgrade and recovery

Deploy one service, one replica and one persistent volume mounted at `/data`. The image runs
`python -m quantdesk.run_all`. Its API supervises one paper worker. Keep the old revision
and pre-upgrade backup together until you have restored and verified a new backup.

## Before deploying

1. Record the running image or Git SHA, Railway variables and volume identity. Pause research and new entries. Wait for pending paper orders to settle or record their IDs and remaining quantities. Capture cash, holdings, drawdown peak, active strategies and current Limits. Pausing still permits exits.
2. From a shell **inside the running service**, use an unused file name and run

   ```sh
   python -m quantdesk.backup /data/pre-upgrade.db
   ```

   This uses SQLite online backup and checks integrity. Copy the snapshot off the volume to private storage. Verify the copy with `sqlite3 pre-upgrade.db 'PRAGMA integrity_check;'` and expect `ok`. A file on the same volume alone cannot protect against volume deletion.
3. Confirm the database path, normally `/data/quantdesk.db`, and enough free space for a snapshot, staged history, SQLite WAL and temporary backup files. Use one replica and prevent simultaneous deployments writing to the same volume.
4. Keep the existing dashboard authentication, public HTTPS origin, market feeds and Haiku model ID. Set `QD_LLM_PROVIDER=anthropic`, `QD_LLM_PRIMARY_ONLY=1`, `QD_LLM_FALLBACKS=0`, `QD_DSL_ONLY=1` and `QD_SANDBOX_MODE=disabled`. Set the monthly AI budget to $5 or less in Limits and check the provider spending limit. The desk estimates spending. Pending calls reserve estimated cost. Operator settings stored in SQLite persist.

## Start and verify

1. Deploy the reviewed branch revision manually. Startup initializes the database before launching the worker. There is no separate migration command. The additive migrations run under a SQLite writer transaction and advance the version only on success. Check `SELECT value FROM meta WHERE key='schema_version';` for **8**. On startup error keep trading paused and inspect the logs before retrying.
2. Confirm `/api/health` returns HTTP 200 with a heartbeat age below 60 seconds. Check that one worker owns the current generation and is not repeatedly restarting. Run the ledger integrity check in Limits & system. Compare cash, quantities, average costs, pending orders and risk peaks with the pre-deploy record, accounting for any intervening exits.
3. Check the Pipeline and Limits pages. Verify the five-trade probe floor, independent validated gates and positive net return check. Expect some approvals to wait for executable size. Neither probes nor shadow performance automatically promote an idea. Confirm the correct provider, no helper routes and DSL only.
4. Check that recent bars update before long history completes. Off-hours stock marks can use the last published close while crypto updates. Check delayed stock order eligibility, order expiry, duplicate intents, stale data alerts and the next regular session. Review any basis holds against fills and corporate actions before clearing them. Watch RAM, database and WAL sizes, volume space and egress.
5. Check forward samples after a funded sleeve completes a new interval. Controls start prospectively, with no retrospective performance assigned. Each venue has six isolated $100,000 controls (the rival league). Their membership stays frozen. Operator-maintained `speculative_symbols` lists default to empty. Earlier holdout results and pre-upgrade returns cannot provide prospective evidence.
6. Configure and test backups below. Resume the desk only when the account and worker checks pass.

## Encrypted off-platform backups

Use a dedicated private Cloudflare R2 bucket and a bucket-scoped read/write token with list and delete access. Store a separate copy of the random encryption password in a password manager outside Railway. Losing it makes the backups unreadable. Configure all five Railway secrets.

| Variable | Value |
| --- | --- |
| `QD_BACKUP_BUCKET` | Private bucket name |
| `QD_BACKUP_ENDPOINT` | `https://<account-id>.r2.cloudflarestorage.com` |
| `QD_BACKUP_ACCESS_KEY_ID` | S3-compatible access key ID |
| `QD_BACKUP_SECRET_ACCESS_KEY` | S3-compatible secret key |
| `QD_BACKUP_PASSWORD` | At least 32 random characters, one line |

The worker skips backups with incomplete configuration. The first available analyst tick after 03:00 UTC runs the backup, retrying failed attempts at most hourly. It copies SQLite online, checks integrity, compresses in chunks and uses rclone crypt for authenticated encryption of contents and encrypted names. A full download must equal the local archive byte for byte before retention runs. Keep seven latest daily dates and one per four older ISO weeks. Only managed snapshots in the dedicated prefix are pruned. Repeated manual runs on one UTC date replace that date. **Use the same password throughout the lifetime of this prefix.**

Budget for about eleven compressed snapshots plus daily upload and verification traffic. Check Railway egress and R2 usage before assuming zero cost. On the new image, test manually outside the scheduled run. Use the actual name returned by the list command.

```sh
python -m quantdesk.offsite backup
python -m quantdesk.offsite list
python -m quantdesk.offsite restore desk-YYYYMMDD.db.gz /tmp/verified.db
```

Restore requires an unused destination without WAL, SHM or journal files. It checks the decrypted SQLite copy before publishing it. Verify its latest records and keep it private. The dashboard shows the last verification time and result. No cloud credentials are needed to run the ordinary on-volume backup command. A scheduled copy has no protection against deletion by a compromised bucket token, so keep the independent pre-upgrade copy.

## Sign-in limit behind Railway's proxy

The desk allows five sign-in attempts a minute from one address. Visitors reach it through Railway's proxy. While `QD_TRUSTED_PROXIES` is empty, the desk ignores forwarded addresses and counts the proxy's address instead. Visitors who arrive through the same proxy then share the five attempts, so a stranger who keeps guessing could keep you from signing in. Anyone already signed in stays signed in, for up to 12 hours.

Check whether this affects your desk:

1. Sign in once from your home connection and once from a phone on mobile data.
2. Open System, then Audit log, and compare the `ip` of the two `login` rows.
3. Two different public addresses mean that visitors are counted separately, and there is nothing to change. The same address twice, or an internal one (`10.…`, `100.64.…` to `100.127.…`, `fd…`), means that visitors share the limit.

If they share it, set `QD_TRUSTED_PROXIES` to the exact proxy addresses or the narrowest range you saw in the audit log, deploy, and repeat the check. The two rows should now show your own two addresses. If they do not, remove the variable. Railway's public documentation did not list its proxy addresses when this was written (December 2026), so they can change without notice.

Keep the list narrow. The desk believes the forwarded address of anything on it, and a range that is too wide lets a visitor invent addresses and guess without a limit. The desk refuses to start with `*` or a `/0` range.

## Discord alerts

1. In Discord, open your server's channel settings, then Integrations, Webhooks, New Webhook. Copy the webhook URL.
2. In Railway, open the service's Variables and add `QD_DISCORD_WEBHOOK_URL` with that URL. Anyone who has the URL can post to the channel, so keep it only there.
3. To sort the messages, make a webhook in each extra channel and add the ones you want:
   - `QD_DISCORD_STRATEGIES_WEBHOOK_URL`: strategies and probes that start or retire.
   - `QD_DISCORD_RECAP_WEBHOOK_URL`: the daily recap.

   Risk halts and desk trouble always go to `QD_DISCORD_WEBHOOK_URL`, and so does anything without its own webhook.
4. Deploy the change. "QuantDesk alerts are on" appears once in each channel, within about a minute.

The desk then reports strategies and probes that start or retire, risk halts, a worker that stops responding for 10 minutes and jobs that keep failing for 10 minutes. The recap arrives 30 minutes after the daily review hour. A failed send is retried every 5 minutes. Alerts cannot be sent while the whole container is down. Remove `QD_DISCORD_WEBHOOK_URL` to turn them all off.

## Roll back

1. Pause, save a fresh emergency copy, stop the new worker and web service, and prevent automatic restarts. Use a maintenance service with the same volume and no running QuantDesk process. Keep the upgraded DB, WAL and SHM together under separate names.
2. Restore the verified **pre-upgrade** snapshot to the configured database path on the stopped volume, without stale SQLite sidecars. Ensure that the original service user can write to it. Rolling back the snapshot discards later paper activity. Preserve the emergency copy for reconciliation.
3. Redeploy the recorded previous revision with its original variables and one replica. Repeat the health, ledger, holdings, pending-order and volume checks before resuming. Avoid running the old image directly against a newer schema.
