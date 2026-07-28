---
name: build_and_run
desc: How this repo is built and run — workspace layout, the commands, and what each one actually proves.
created: 2026-07-26T13:10:00Z
updated: 2026-07-26T13:10:00Z
---

# build_and_run

The TypeScript side of the repo is npm workspaces at the root over `app/` and
`web/`, matching the layout in `core-spec.md` §9. One command at the root
covers both packages.

## Commands

| command | what it does |
| --- | --- |
| `npm install` | installs both workspaces from the committed `package-lock.json` |
| `npm run lint` | ESLint 9 flat config, one config at the root |
| `npm run typecheck` | `tsc --noEmit` in both workspaces |
| `npm run build` | `web` → `web/dist`, then `app` → `app/dist` |
| `npm start` | runs the built server (`PORT`, default 8080) |
| `npm run dev` | app in watch mode; run `npm run dev --workspace=web` alongside it for the UI |

The app serves the built UI from its own process, so a production run is one
port. In development Vite serves the UI separately and proxies `/api` to the
app, which keeps the browser seeing a single origin in both modes.

**Sharing one port puts a boundary between the two, and it has to be explicit.**
The SPA fallback is a catch-all by construction — anything that is not a real
file is a client route and gets `index.html` — which means an unknown `/api`
path gets swallowed by it and answers `200 text/html` unless something stops it
first. That failure is nastier than a 404: client code asks for a mistyped or
retired endpoint, receives HTML, and reports a JSON parse error naming the wrong
culprit entirely. A profile serving UI and API from one origin must therefore
answer unknown `/api` paths as API. Here that is one catch-all registered after
the real routes and before the static mount (Hono matches in registration
order), returning 404 JSON for every verb.

`GET /api/health` returns `{status, service, uptime_s}`. It deliberately does
**not** touch the database — Postgres has its own healthcheck, and a route that
reported the database's health would make the app look dead whenever the
database was merely slow.

## What a green build does and does not prove

`lint`, `typecheck` and `build` say nothing about whether the stack comes up.
Anything gated on `docker compose up`, a real Postgres, or `docker build` is a
separate class of verification. The unchecked **[HUMAN]** items at the end of
`core-plan.md` are the canonical record of which of those are currently owed.

A related trap, learned the expensive way twice: **structural verification
cannot catch a dangling reference.** A compose file was checked with assertions
over its parsed YAML — every key present and correct — while its `dockerfile:`
pointed at a path that did not exist. The second instance was worse, because the
file was by then fully asserted and still could not start a container at all:
`infra/initdb` was mounted as a read-only *directory* while `schema.sql`,
`roles.sql` and `seed.sql` were mounted as files *inside* it. A runtime must
create a mountpoint for each nested file and cannot create one inside a mount
just declared read-only, so the container dies with

    error mounting ".../infra/schema.sql" to rootfs at
    "/docker-entrypoint-initdb.d/10_schema.sql": create mountpoint ...:
    read-only file system

which names `schema.sql` and says "read-only file system" and is not a
permissions problem with that file. Each init script is now mounted
individually; the directory is not mounted at all, so a new file dropped into
`initdb/` needs its own line or it silently never runs. (Dropping the `:ro`
would be the wrong fix: nested mountpoint creation would then write into the
host directory, inside tracked repo paths.)

Shape checks confirm a key is there, never that what it names is real. Where a
file references another file, check the target exists — and where the check is
cheap, start the thing.

## A compose service without a `target` builds the LAST stage

The third instance of the same lesson, and the most quietly total. The `app`
service declared `context` and `dockerfile` but no `target`, so Docker built
its **default target — the final stage in the Dockerfile.** In a multi-stage
file that ends with a job image rather than the server, that is not the image
anyone wanted: `app/Dockerfile` ends with `ingest`, which inherits `build` and
therefore has to come after `runtime`.

The result was a stack that served nothing. `docker compose up` built the ingest
image twice, started two ingest containers, and started no server at all.
`docker compose ps` reported every container `running`; the only symptom was a
connection refused on 8080, plus an unrelated-looking `EACCES` on a model cache
directory inside what claimed to be the app's log. The image was also silently
missing `config/`, which the ingest stage never copies.

**Name the stage on every service whose Dockerfile has more than one.** Fix it
at the service, which is where an image is chosen — not by reordering stages,
since the order is load-bearing (`ingest` inherits `build`) and reshuffling
merely re-arms the same trap for the next service that forgets a `target`.

The general form, now three for three in this repo: **a container that is
`running` is not a service that is working.** Every one of these defects lived
in the gap between a correct file and a running process, and none was reachable
by reading either one alone.

## Conventions worth keeping

- **Model IDs live only in `config/models.json`** (`core-spec.md` §5). Prose
  and code use the role names, `router` and `synthesis`.
- **`no-console` is a lint error.** The Anthropic key must never reach a log
  (`core-spec.md` §8); the one startup banner opts out explicitly at its call
  site.
- **ESLint ignores `.fractal/`, `wiki/` and `scratch/`.** The node directory
  carries vendored bundles that are nobody's code to lint — without the ignore,
  a root `eslint .` reports hundreds of imported errors and buries real ones.
- **`package-lock.json` is committed.** The setup guide targets a fresh clone
  running in under an hour, which is only reproducible if everyone resolves the
  same dependency tree.

## Tests

`npm test` runs the unit suite on Node's **built-in `node:test`** under `tsx`.
No test framework is a dependency, and adding one needs a reason: the runner
ships with Node, `tsx` was already present for `scripts/`, and `node:test`'s
`mock.timers` covers the clock-dependent cases (session TTL) without a library.
The full gate is `npm run lint`, `npm run typecheck`, `npm run build`, then
this.

Two arrangements are load-bearing and easy to undo by accident:

- **`app/tsconfig.json` excludes `src/**/*.test.ts`** so tests are not emitted
  into `dist/` and shipped in the container image. That exclusion would also
  drop them from `tsc --noEmit`, so **`tsconfig.test.json`** at the root puts
  them back under the compiler and the root `typecheck` script runs it. Remove
  one without the other and either tests ship, or they stop being typechecked.
- **The glob in the `test` script is quoted.** npm runs scripts through `sh`,
  which expands globs before the runner sees them and has no `globstar`, so an
  unquoted `app/src/**/*.test.ts` degrades to a single `*` and silently matches
  only the one nested directory. This really happened: the suite reported 8
  passing tests instead of 21, exited 0, and looked faster. Quoting hands the
  matching to the runner.

The general habit that follows: **a test command that matches fewer files still
exits green.** After adding tests, check that the reported total moved by the
number you added — the exit code alone cannot tell you the suite shrank.

## Personas and session identity

`app/src/personas.ts` is the single path from an HTTP request to the
`app.persona` value that Postgres reads; see the `rls_contract` page for what
Postgres then does with it. Anything needing to know who is asking reads
`c.get('persona')`, never a cookie directly.

- The persona reaches Postgres as `set_config('app.persona', $1, true)`, not
  `SET LOCAL app.persona = $1` — `SET` accepts no bind parameters, so
  `set_config` is the only parameterizable spelling of a transaction-scoped
  setting. The remaining hat (`SET LOCAL ROLE demo_readonly`, statement
  timeout) is not persona-dependent and belongs to whoever opens the
  transaction.
- **There is no default cookie-signing secret.** `SESSION_SECRET` when set, a
  random per-process one otherwise. Do not add a fallback constant: a signing
  key in a public repository is a forgeable persona.
- **Switching persona starts a new session.** Six turns are replayed into each
  prompt, so a thread carried across a switch would replay Analyst-visible
  answers into a prompt issued as Support — reintroducing at the prompt layer
  the leak row-level security exists to prevent. The switch response says
  `session_reset: true`.
- Identity cookies are written **only when minted**, never refreshed per
  request. The unconditional version emitted two `Set-Cookie: persona=` headers
  on a switch and worked only because browsers apply last-wins among
  duplicates. They are session cookies with no `Max-Age`; there is no expiry to
  refresh.

## Named volumes take their ownership from the image, once

The `ingest` service caches its ONNX model in a named volume so `compose up`
does not re-download ~130MB every run. That cache is written by a container
running as the unprivileged `node` user, and the first attempt died with
`EACCES: permission denied, open '/cache/fastembed/...'` — *after* the download
had completed, so the cost was paid and then discarded.

The rule behind it is worth knowing before adding any named volume to this
stack. Docker initialises an empty named volume from whatever is at that path in
the image, **including ownership**, and when nothing is there it creates the
directory `root`-owned. A container that then drops to a non-root user cannot
write to its own cache. The fix is one line in the image, and it must come
before the `USER` instruction because `chown` is privileged:

    RUN mkdir -p /cache/fastembed && chown -R node:node /cache/fastembed

Two consequences that cost time if unknown. The initialisation happens **once**,
at volume creation, so fixing the Dockerfile is not enough on a machine that has
already created the volume — it must be removed (`docker volume rm
<project>_fastembed`) and recreated. And this failure mode is invisible to every
static check: the compose file, the Dockerfile and the volume declaration are
all individually correct, and the defect lives only in the interaction between
image ownership and a runtime user.

### Every container that embeds needs that cache — including the server

The rule above is easy to apply once, to the obvious embedder, and stop. The
ingest job is not the only container running the local ONNX model: the doc lane
embeds every *query* at request time, so the **server** image needs the same
writable cache directory, the same `chown` before `USER`, and the same
`FASTEMBED_CACHE_DIR` pointing at the same named volume. Sharing the volume is
what keeps the model downloaded once rather than per-service.

Give it to ingest alone and the stack looks completely healthy — every container
`running`, the database seeded, the UI served, `/api/health` green — while the
server silently answers with no documents at all. Which is the next rule.

## A survivable failure is the expensive kind

The doc lane, unable to write its model cache, did what well-behaved code should:
caught the error, recorded it in the trace, returned an empty chunk set, and let
the turn continue. The demo stayed up and kept answering questions *fluently* —
from the model's own parametric knowledge, with no retrieved sources behind any
of it. A two-lane demo was running on one lane, and reading its answers gave no
hint of it.

Nothing cheap catches this. The unit suite was green throughout, because the
lane's logic was never wrong. Health checks were green. The prose was plausible.
The only signal was in the trace: `counts: {vector: 0, keyword: 0, fused: 0}`
with an `error` beside it.

So the end-to-end check asserts on the **trace**, not the answer text: which lane
ran, that SQL was executed, that chunks came back carrying source titles and
document ids. An acceptance harness that grades prose alone would pass a system
with no lanes at all — and that is not a hypothetical, it is what this repo's
harness was pointed at when it caught this. Any second hosting profile inherits
the same requirement: prove the lane ran, never that the sentence sounded right.

## Two kinds of environment variable, and only one of them lives in the root `.env`

A compose stack whose file is not at the repo root has two distinct variable
mechanisms, and a `.env` satisfies only one of them:

- **Interpolation** — `${APP_PORT}` inside the compose file — is resolved by
  Compose itself from *its own project directory's* `.env`. The project
  directory defaults to the directory containing the compose file, so for
  `infra/docker-compose.yml` that is `infra/.env`, **not** the repo root.
- **Container environment** — `env_file:` and `environment:` — is passed to the
  process inside the container and can name any path, which is why the app
  service says `env_file: ../.env` explicitly to reach the root file.

The consequence is a variable that appears to be set and silently does nothing.
Measured with `docker compose config` against this stack: `APP_PORT=9090` in the
shell publishes 9090, `APP_PORT=9092` in `infra/.env` publishes 9092, and
`APP_PORT=9091` in the **root** `.env` still publishes 8080 — the value reaches
the container's environment, where nothing reads it, while the port mapping was
substituted long before.

Two rules follow, and they generalise past this repo. Secrets and app settings
belong in the root `.env` reached by an explicit `env_file`; anything substituted
into the compose file must come from the shell or the compose file's own
directory. And **documentation is where this bug actually bites**: the failure is
invisible at runtime, so it survives in prose indefinitely. This repository's
README told readers to set `APP_PORT` in the root `.env` for two phases before
anyone ran `docker compose config` to check. Any instruction of the form "set
`VAR` in `.env`" is worth verifying against `config` output rather than against
the plausible reading of the compose file.

## Which document says what, and the way they go stale

The repository's prose surfaces have non-overlapping jobs, and a second hosting
profile will inherit all four:

- **`README.md`** is the *argument* — thesis, diagram, profile comparison, what
  production adds. Not a build log and not a walkthrough.
- **`SETUP.md`** owns the clone → compose → key → demo walkthrough and its
  troubleshooting. The README carries a four-line summary and a pointer to it,
  deliberately, so that the walkthrough has exactly one home. Its
  troubleshooting entries are the reader-facing *symptoms* of the failures whose
  engineering lessons are on this page — same events, different audience, and
  neither file re-derives the other.
- **`DEVLOG.md`** is the per-iteration record. Nothing else re-derives it.
- **The specs** stay the source of truth for what is being built; a criterion is
  never edited to match an observation.

Two conventions bind anything written in any of them. **Model IDs never appear
in prose** — `config/models.json` is their only home, and the roles are called
*router* and *synthesis* everywhere else, diagrams included, even where that
costs a diagram its verbatim match with the spec. And **a claim about
permissions is stated as the guarantee, not as the demo's shorthand**: see
`rls_contract` for why "Support sees nothing" is the wrong sentence to put in
front of a reader.

The failure mode specific to these files is that they rot in the flattering
direction's opposite. This project's README spent two full phases announcing
that the project "does not yet run" after `docker compose up` served the whole
demo — an understatement nobody checks, because a front page that undersells
reads as modesty rather than as a bug. Treat every status sentence on a
narrative surface as a claim with a shelf life: when a phase closes, the
sentences about what does not work yet are part of what the phase changed.
