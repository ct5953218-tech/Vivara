# Load tests

Scenarios for [k6](https://k6.io) (a single program that works offline). They show how many
people one Vivara server handles before it slows down, and catch slow changes before a release.

> **Not yet run.** These scripts were written but not run in the development workspace. The first
> baseline run is still to do, on a test server that is set up like production.

## What the scenarios do

| Scenario | Share of traffic | What one virtual user does |
| --- | --- | --- |
| `browse` | most | Opens memories as a friend (60%) or as the owner (40%), lists gifts and shared memories, checks events. One in ten also does a shop "is this genuine?" check. Pauses 1–4 s between steps, like a person |
| `write` | small | Adds a text message (50%), uploads a voice note through the chunked upload (35%), activates a gift (15%) |
| `push` | separate | Holds a phone's background connection open for 1–2 minutes and pings every 30 s |

Profiles (`-e PROFILE=`):

- `smoke`: 1 minute with 5 users. Run it after every deployment to a test server.
- `baseline`: 10 minutes at the expected peak, 200 users browsing and 500 push connections (change with `VUS` and `PUSH_VUS`).
- `stress`: ramps up to 1,500 users browsing and 2,000 push connections, to find where it breaks.

The pass/fail limits (`thresholds` in `scenarios.js`):

- Fewer than 1% of requests fail.
- 95% of reads finish in under 500 ms, and opening a memory in under 400 ms.
- 95% of 4 MB upload chunks finish in under 3 s.

## Running

1. **Use a test server, never production.** Install it with the bundle like production, ideally on
   the same kind of hardware.
2. **Fill it with test data.** All test accounts have CIDs starting with 9; activations in the test
   create accounts starting with 8:
   ```bash
   docker compose exec api node dist/cli/seed-load.js --accounts 20000 --out /tmp/vivara-seed.json
   docker compose cp api:/tmp/vivara-seed.json loadtest/vivara-seed.json
   ```
3. **Make a short voice file** for the upload scenario:
   ```bash
   ffmpeg -f lavfi -i sine=frequency=300 -t 20 -c:a aac -b:a 32k loadtest/voice.m4a
   ```
4. **Run k6 from another machine on the network:**
   ```bash
   k6 run -e BASE=https://vivara-test.lan -e INSECURE=1 -e PROFILE=baseline loadtest/scenarios.js
   ```
   `INSECURE=1` skips the TLS check for the internal certificate. Instead, you can add `ca.crt` to
   the load machine's trusted certificates.

**Rate limits.** The server limits each network address, for example to 20 sign-ins and 20
activations per minute. Traffic from one load machine therefore hits these limits and shows up as
failures. Do one of these:

- Spread the load over several machines.
- Raise or disable the limits on the test server only.
- Read 429 responses as limits working, not as overload.

During the run, watch Grafana (Vivara dashboard) or the admin console's System health page. The
API latency, job queue and database connections show which part is the bottleneck.

## Recording results

Add one line per run to `results.md`: date, version, hardware, profile, requests per second, p95
and p99 latency, error rate, and the first bottleneck seen. Compare each release candidate with
the last line before the release.
