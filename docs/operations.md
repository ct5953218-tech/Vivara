# Vivara operations guide

For the people who install, run and look after Vivara servers on the private network.
Everything here works without internet.

## 1. What runs where

One Linux server runs everything in Docker. To grow, see section 9.

| Service | What it does | Reachable from |
| --- | --- | --- |
| nginx | TLS, the only entry point | Phones on 443; staff on 8443 |
| api | App API and admin API | nginx only |
| worker | Media processing, scheduled reveals, unlock notices, deletions, exports, cleanup | Nothing (it only works on jobs) |
| push | Phones' background connections (WebSocket) | nginx `/push` |
| admin | Admin console | nginx on 8443 |
| postgres | Database | Internal |
| minio | Photos, videos, voice notes, exports | Internal; operators reach its console at 127.0.0.1:9001 |
| prometheus, grafana, exporters | Monitoring (optional) | Grafana at `https://<host>:8443/grafana/` |

**Hardware for the pilot:** 8 CPU cores, 32 GB RAM, a 200 GB SSD for the system and database,
and separate disks for media (start with 2 TB) and backups. Video processing is the heaviest
work: one worker handles about one 3-minute video per minute on 4 cores.

## 2. First installation

On a computer **with** internet and Docker:

```bash
git clone https://github.com/ct5953218-tech/vivara && cd vivara
deploy/bundle/build-bundle.sh 0.5.0        # dist/vivara-0.5.0.tar (about 1.5 GB)
```

Copy `vivara-0.5.0.tar` and its `.sha256` file to the server, by USB drive or over the network.
Then:

```bash
sha256sum -c vivara-0.5.0.tar.sha256
tar -xf vivara-0.5.0.tar && cd vivara-0.5.0
sudo ./install.sh --host vivara.company.lan --host 10.0.0.5 --monitoring
```

`--host` gives the names and addresses phones use to reach the server; the TLS certificate is
made for exactly these. The script then:

- checks the server and the bundle;
- loads the images and creates all secrets (`/opt/vivara/deploy/.env` and `secrets/`);
- creates the internal certificate authority and the server certificate;
- starts everything and creates the first admin. **Write down the temporary password it prints.**
- schedules the daily backup and the weekly restore test.

After installing:

1. Sign in at `https://<host>:8443` as `admin` and set up the authenticator app. Then create
   personal accounts for staff in **Staff** (one per person, never shared).
2. Copy `secrets/backup_passphrase` and `.env` to a safe place **off** the server: printed in the
   safe, or on the operator's encrypted drive. Without them, no backup can be restored and no
   printed gift code can be checked.
3. Firewall: allow 443 from the phone network and 8443 only from the staff network. Set
   `ADMIN_BIND` in `.env` to the staff interface's address if the server has one.
4. Build the app with the server address and the certificate (section 3).

## 3. TLS and the app

Phones trust the server through Vivara's own certificate authority (`certs/ca.crt`).
Build it into the app:

1. Copy `certs/ca.crt` to `android/app/src/main/res/raw/vivara_ca.crt`.
2. In `android/app/src/main/res/xml/network_security_config.xml`, replace the content with:
   ```xml
   <network-security-config>
       <base-config cleartextTrafficPermitted="false">
           <trust-anchors>
               <certificates src="@raw/vivara_ca" />
               <certificates src="system" />
           </trust-anchors>
       </base-config>
   </network-security-config>
   ```
3. Set `DEFAULT_SERVER_URL` in `android/app/build.gradle.kts` to `https://<host>`. The push
   address follows automatically (`wss://<host>/push`). In the app's settings it can be set
   separately; with nginx it is `wss://<host>/push`, not port 3001.

The server certificate is valid for 2 years and the authority for 20. To renew before expiry,
or after adding a host name, run this; the app does not change:

```bash
cd /opt/vivara/deploy && ./scripts/make-certs.sh <same hosts> && docker compose restart nginx
```

## 4. Daily checks (5 minutes)

- **Admin console → System health:** no failed jobs, oldest waiting job under a few minutes,
  storage OK.
- **Grafana → Vivara dashboard:** no red panels, and "Hours since last backup" under 26.
- **Admin console → Reports:** reports waiting for moderators.
- **Admin console → Gifts → Flagged:** codes that may be copies.

## 5. Backups and restore

| What | When | Where |
| --- | --- | --- |
| Database (encrypted dump) | Daily 02:30, kept 14 days | `$BACKUP_DIR/db/` |
| `.env`, secrets, certificates (encrypted) | Daily | `$BACKUP_DIR/secrets/` |
| Media (mirror) | Daily | `$BACKUP_DIR/media/` |
| Restore test into a scratch database | Sundays 04:00 | Log: `/var/log/vivara-backup.log` |

- Set `BACKUP_DIR` to a separate, encrypted disk.
- Set `BACKUP_REMOTE` (an rsync target) so a copy leaves the server.
- The media mirror also removes deleted media, so deleted memories leave the backups within
  14 days. That is intended.

**To restore the database on the same server** (for example after a bad change):

```bash
cd /opt/vivara/deploy
./scripts/restore.sh /var/backups/vivara/db/vivara-<time>.dump.enc
```

The app is down for a few minutes. The previous database is kept as `vivara_before_restore`
until you drop it.

**To restore everything on a new server:**

1. Install with the same bundle version and `--host` values.
2. Stop it with `docker compose down`.
3. Put back `.env`, `secrets/` and `certs/` from the secrets backup:
   ```bash
   openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass file:<your passphrase copy> \
     < secrets/vivara-<time>.tar.enc | tar -x -C /opt/vivara/deploy
   ```
4. Run `docker compose up -d`.
5. Run `./scripts/restore.sh <dump> --with-media --yes`.

**Drill:** restore onto a spare machine every three months and note how long it took.

## 6. Upgrades

```bash
tar -xf vivara-0.6.0.tar && cd vivara-0.6.0 && sudo ./upgrade.sh
```

The script backs up the database, loads the new images, keeps your `.env`, secrets and
certificates, and starts the new version. Database changes apply automatically when the API
starts; several processes starting together take turns safely.

If the new version doesn't become ready, the script prints the exact commands to go back. Going
back includes restoring the database, because the new version may already have changed it. Plan
upgrades outside busy hours: expect 1–3 minutes of downtime.

Publish the matching app version in your app store first. Then raise **Settings → Minimum app
version** in the admin console only once most phones have updated.

## 7. Monitoring and alerts

Prometheus collects metrics from the API, worker, push server, the server itself and PostgreSQL.
The `/metrics` endpoints need the `METRICS_TOKEN` and are not reachable through nginx. Alerts are
defined in `monitoring/alerts.yml`. To be told about them, set up a Grafana contact point (email
on the private network) or an Alertmanager.

| Alert | First steps |
| --- | --- |
| <a id="service-down"></a>**VivaraServiceDown / VivaraWorkerStuck** | `docker compose ps`, then `docker compose logs --tail 200 <service>`. Restart with `docker compose restart <service>`. If the database is down, everything else follows: check postgres first. |
| <a id="api-errors"></a>**VivaraApiErrors** | `docker compose logs api \| grep '"level":"error"'`. Common causes: database full or down, MinIO down (System health shows storage). |
| <a id="api-slow"></a>**VivaraApiSlow** | Grafana "Slowest routes" and "Database connections". High CPU: add API instances (section 9). Database busy: see the postgres-exporter panels; run `VACUUM ANALYZE` in a quiet hour. |
| <a id="job-backlog"></a>**VivaraJobQueueBacklog** | Many uploads at once (holidays) or a slow worker. Add workers: `docker compose up -d --scale worker=3`. |
| <a id="failed-jobs"></a>**VivaraJobsFailing** | System health lists each failed job with its error. Fix the cause (disk, storage), then **Retry**. |
| <a id="push"></a>**VivaraPushConnectionsDropped** | Usually the network or nginx, not Vivara. Phones reconnect by themselves (5 s up to 5 min). Check `docker compose logs push nginx`. |
| <a id="disk"></a>**VivaraDiskFilling** | `df -h`. Media grows with use: add disk to the MinIO volume. Old Docker images: `docker image prune`. |
| <a id="backups"></a>**VivaraBackupMissing** | `tail -50 /var/log/vivara-backup.log`. The backup disk is often full or not mounted. Run `scripts/backup.sh` by hand once it is fixed. |

Logs are one JSON line per event (`docker compose logs`). They never contain tokens, activation
codes, full CIDs or message content.

## 8. Security tasks

- **Staff leaving:** in **Staff**, set the person to inactive. This signs them out everywhere.
  Remove their firewall access too.
- **Suspected leak of a secret:**
  - `SESSION_SECRET`: change it and restart. Everyone has to sign in again.
  - `METRICS_TOKEN`: change it and restart.
  - `ACTIVATION_PEPPER`: **never change it**. Doing so makes every unused activation code invalid.
  - `CODE_KEYS`: never change or remove an existing key. For new production, add a new key in
    front (`B:<new>,A:<old>`). New batches use it; printed codes keep working.
- **Gift codes appearing on fakes:** check **Gifts → Flagged**. The scan counts show copied
  codes.
- **Keep the host patched** from the company's internal package mirror, and reboot in a quiet
  hour. Vivara restarts by itself.

## 9. Growing

Start with one server. When metrics show the need:

1. **More workers** for media processing: `--scale worker=N` on the same server, or on a second
   server pointing at the same database and MinIO.
2. **More API instances** behind nginx. Limits are kept in memory per instance, so each instance
   enforces its own limits; that is acceptable.
3. **Database on its own server** with a standby replica (PostgreSQL streaming replication).
4. **MinIO in distributed mode** (4+ disks or servers) once media passes a few TB.

Run the load tests (`loadtest/README.md`) on a test server before and after each change. Compare
the results with `loadtest/results.md`.
