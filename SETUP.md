# Setup

From a fresh clone to a working demo: four steps, one of which is pasting an API
key. Everything else runs on your machine.

The target this page is written against is core spec §10, criterion 6 — *fresh
clone + `docker compose up` + API key reaches a working local demo in under an
hour*. Nearly all of that is machine time on the first run: pulling the Postgres
image, building the two Node images, and downloading one ~130 MB model file. The
typing is a couple of minutes.

That hour is a target, not a measurement. No cold-machine timing has been taken
— this repository was built on a host whose image cache and volumes were already
warm, which is exactly what such a test measures the absence of, so no figure is
claimed here. The timing run is recorded as an outstanding **[HUMAN]** item at
the end of `core-plan.md`.

## What you need

- **Docker Engine with Compose v2.** That is the whole toolchain. Built and
  verified here on engine + `docker compose` v2.40.3.
- **An Anthropic API key.** The demo calls real models; there is no offline
  mode. Get one at <https://console.anthropic.com>.
- **Disk for the images and the embedding model.** Two Node images plus
  `pgvector/pgvector:pg16`, and a ~130 MB ONNX model cached in a named volume.
- **Nothing else** to run the demo itself. No Node, no Python, no `psql` on the
  host. `curl` and `jq` are needed only for `scripts/acceptance.sh`, and Node
  20+ only for the test suites (the app image itself is built on Node 22).

## The four steps

### 1. Clone

```bash
git clone https://github.com/EdwardAThomson/llm-brain-demo.git
cd llm-brain-demo
```

### 2. Put your key in `.env`

```bash
cp .env.example .env
$EDITOR .env          # set ANTHROPIC_API_KEY=sk-ant-...
```

`.env` goes at the **repo root**, beside `.env.example` — not in `infra/`. It is
gitignored, and the key is only ever read server-side; it never reaches the
browser (core spec §8).

Nothing else in `.env` is required. Two optional settings are worth knowing
about:

- `MAX_SESSION_SPEND` (default `1.00`) — a courtesy cap in US dollars. Once a
  session's estimated spend passes it, that session stops asking the model
  rather than continuing to bill you. It is a spend guard, not a security
  control.
- `SESSION_SECRET` — signs the persona and session cookies. Leave it unset and
  the server mints a random one at startup, which is fine locally; it only means
  restarting the server signs out any open tab.

### 3. Bring the stack up

```bash
docker compose -f infra/docker-compose.yml up
```

Three containers, with `db` strictly first and the other two released together
once it reports healthy (their order relative to each other is not fixed, and
does not matter):

1. **`db`** — `pgvector/pgvector:pg16`, which runs `infra/initdb/00_extensions.sql`,
   `infra/schema.sql`, `infra/roles.sql` and `infra/seed.sql` on first boot. Its
   healthcheck deliberately waits for the `vector` extension to exist rather
   than stopping at `pg_isready`, so "healthy" means *the init scripts have
   finished*, not merely *the port is open*.
2. **`ingest`** — a one-shot job, not a service. It chunks `corpus/`, embeds
   each chunk locally, writes `core.chunks`, prints `ingested <n> chunks into
   core.chunks`, and exits 0. This is where the 130 MB model download happens,
   once; it lands in a named volume and is reused after that. Re-running is
   safe: it deletes and reinserts inside one transaction.
3. **`app`** — the Node server, which also serves the built web UI from the same
   process. It waits for `db` to be healthy before opening a connection.

First run is dominated by the image build and that model download. Subsequent
`up`s take seconds.

### 4. Open the demo

<http://localhost:8080>

Both published ports bind to `127.0.0.1` only — this stack is for the machine it
runs on, not the network it happens to be attached to.

To move them, note that **the port variables do not go in the root `.env`.**
There are two kinds of setting here and they are read by different things:

| | Read by | Goes in |
| --- | --- | --- |
| `ANTHROPIC_API_KEY`, `MAX_SESSION_SPEND`, `SESSION_SECRET` | the app, inside the container | root `.env` (named explicitly as `env_file: ../.env`) |
| `APP_PORT`, `POSTGRES_PORT`, `POSTGRES_DB/USER/PASSWORD` | Compose itself, substituting into the compose file | your shell, or `infra/.env` |

Compose substitutes variables from its own project directory's `.env`, which is
`infra/` — the root `.env` is only forwarded into the container. So this works:

```bash
APP_PORT=9090 docker compose -f infra/docker-compose.yml up
```

and putting `APP_PORT=9090` in the root `.env` does nothing to the published
port. (Verified both ways with `docker compose config`.)

## Checking it actually works

Two levels. The quick one:

```bash
curl -s localhost:8080/api/health
```

The real one — every acceptance criterion the spec names, over HTTP, against
your running stack:

```bash
scripts/acceptance.sh
```

It needs `bash`, `curl` and `jq` on the host, and it spends a little of your key: each
criterion asks a real question through the real router. Its exit codes are
distinct on purpose — `0` all passed, `1` the demo answered and an assertion
failed, `2` preconditions unmet (no server, or no key), because "wrong" and "not
running" call for completely different reactions. Use
`BASE_URL=http://localhost:3000 scripts/acceptance.sh` if you moved the port.

Then drive it by hand. The four suggested prompts in the UI are the four things
worth seeing: a SQL-lane question, a document-lane question, one that needs both
lanes in a single turn, and the same question asked as Support and then as
Analyst so you can watch the answer change. The trace panel is the exhibit —
every answer shows which lane fired, what it sent, and what came back.

## When it goes wrong

Each of these is a failure that actually happened while building this, and what
it looked like from the outside.

**Connection refused, but `docker compose ps` says every container is
`running`.** Almost certainly a service building the wrong image stage. The
`app` service must say `target: runtime` — without it Docker builds the
Dockerfile's *last* stage (`ingest`), so the stack starts two ingest containers
and no server at all, and nothing ever listens on 8080. It is fixed in the
committed compose file; if you edit the build config, this is how the mistake
presents. A container that is `running` is not the same thing as a service that
is working — check `docker compose logs app` for a line saying it is listening.

**The document lane answers fluently but shows no sources, and the trace says
zero chunks.** The embedding cache is not writable. The server embeds each query
locally, so it needs `FASTEMBED_CACHE_DIR` pointing at a writable volume exactly
like the ingest job does; the trace will carry an `EACCES`. This failure does
not crash anything — the model keeps answering from its own knowledge, which is
precisely what makes it expensive to spot. If a document answer has no chunks
behind it, do not believe it.

**Your key is definitely in `.env` and the app behaves as if it is not.** Check
*which* `.env`. Compose only auto-reads a `.env` sitting beside the compose file
(`infra/`), which is why the compose file names the repo-root one explicitly via
`env_file: ../.env`. A key in the wrong directory is silently never seen.

**The database is up but empty, or you changed a schema file and nothing
changed.** Postgres runs its init scripts only on an *empty* data directory, so a
plain `docker compose down` (which keeps the `pgdata` volume) will never re-run
them. Use `down -v` to reset.

**You added a file to `infra/initdb/` and it never ran.** Each init file is
mounted into the container individually, by name, and the directory deliberately
is not mounted as a whole. A new file needs its own line in
`infra/docker-compose.yml` or it silently never runs. (The reason: mounting the
directory read-only and then mounting files inside it fails with an error that
reads like a permissions problem with `infra/schema.sql` and is not one.)

**Port already in use.** Set `APP_PORT` or `POSTGRES_PORT` — in your shell or in
`infra/.env`, not the root `.env`; see the table above for why.

**The model downloads again on a later run.** The `fastembed` named volume is
what prevents that; if it was removed (`down -v` removes it), the next run
re-fetches. On a genuinely cold first `up`, the server may fetch its own copy
concurrently with ingest — harmless, just slower, and it settles after one run.

## Resetting and shutting down

```bash
docker compose -f infra/docker-compose.yml down     # stop; keep the database
docker compose -f infra/docker-compose.yml down -v  # also throw away the data
```

`down -v` is the full reset: next `up` re-runs the init scripts, re-seeds, and
re-ingests the corpus.

## Optional: the test suites

None of these are required to run the demo. They need Node 20+ and
`npm install` on the host, and the two browser suites also need Playwright's
chromium (`npx playwright install chromium`).

```bash
npm run test            # unit tests
npm run test:e2e        # the UI against stubbed lanes
npm run test:e2e:live   # the same flows against real models
```

The browser suites bring their own server up — Playwright's `webServer` runs
`npm run build && node app/dist/index.js`, so you do not start anything
yourself. Run them from the repo root: the server resolves the built UI relative
to the working directory. `test:e2e` needs neither the database nor a key (it
intercepts `/api/chat` in the browser, and the real dependencies are built
lazily on the first live turn); `test:e2e:live` needs both, so bring the compose
stack up first.

`npm run test:e2e:live` **spends real money on your key**. The others do not
call any model.
