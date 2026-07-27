# The app image for infra/docker-compose.yml, which builds it with the repo
# root as context (it needs app/, web/ and config/models.json together).
#
# Multi-stage so the shipped image carries no toolchain and no dev
# dependencies: build everything, then copy the outputs onto a clean base.

# ---- build ------------------------------------------------------------------
FROM node:22-slim AS build
WORKDIR /repo

# Manifests first: this layer is cached until a dependency actually changes,
# which is what keeps rebuilds off the network during normal work.
COPY package.json package-lock.json ./
COPY app/package.json app/
COPY web/package.json web/
RUN npm ci

# Sources, then one build for both workspaces.
COPY app/ app/
COPY web/ web/
RUN npm run build

# ---- runtime ----------------------------------------------------------------
FROM node:22-slim AS runtime
ENV NODE_ENV=production
WORKDIR /repo

# Production dependencies only -- no compiler, no test tooling in the image.
COPY package.json package-lock.json ./
COPY app/package.json app/
COPY web/package.json web/
RUN npm ci --omit=dev && npm cache clean --force

# The compiled server and the built UI. The layout mirrors the repo, because
# app/dist/index.js resolves the web build at ../../web/dist relative to
# itself -- keeping the same shape here means no production-only path logic.
COPY --from=build /repo/app/dist app/dist
COPY --from=build /repo/web/dist web/dist

# Pinned model IDs travel with the image (core spec §5: config, not code).
COPY config/ config/

# The runtime image embeds too. Ingestion is the obvious embedder, but the doc
# lane embeds every *query* locally as well (core spec §4), so the server needs
# the same writable model cache the ingest stage below sets up -- for the same
# reason, and with the same ownership requirement, since compose initialises the
# shared named volume from whatever is at this path in the image.
#
# Without it the server falls back to fastembed's default './.fastembed_cache',
# which is inside a root-owned WORKDIR it cannot write to. The failure is
# survivable and therefore easy to miss: the doc lane catches the EACCES,
# reports it in the trace, and returns zero chunks, so the demo keeps answering
# -- fluently, from the model's own knowledge, with no sources. Observed, not
# theorised: it passed every SQL-lane acceptance criterion while every doc-lane
# one failed.
RUN mkdir -p /cache/fastembed && chown -R node:node /cache/fastembed

# Runs unprivileged. The node images ship a `node` user for exactly this.
USER node

# Matches the port compose publishes; PORT overrides it.
ENV PORT=8080
EXPOSE 8080

CMD ["node", "app/dist/index.js"]

# ---- ingest -----------------------------------------------------------------
# A separate target for the one-shot corpus loader, NOT the runtime image.
#
# The runtime stage above deliberately cannot run ingestion: it carries no
# scripts/, no corpus/, and `npm ci --omit=dev` strips tsx. Pointing the ingest
# service at it would fail on the first `compose up` with a missing-module
# error. This stage inherits the build stage instead -- full dependency tree,
# toolchain present -- and adds the two directories ingestion actually reads.
#
# It is a job image, not a service image: the size argument that shapes the
# runtime stage does not apply to a container that exits.
FROM build AS ingest
COPY scripts/ scripts/
COPY corpus/ corpus/
COPY tsconfig.scripts.json ./

# The model cache directory must exist IN THE IMAGE, owned by `node`, before
# compose mounts its named volume over it. Docker initialises an empty named
# volume from the image's directory at that path -- including its ownership --
# and creates it root-owned if nothing is there. The container runs unprivileged
# (below), so without this line the first run dies with EACCES writing the
# ~130MB model tarball, after the download has already been paid for. Observed,
# not theorised.
#
# It must also come before `USER node`: chown is a privileged operation.
RUN mkdir -p /cache/fastembed && chown -R node:node /cache/fastembed

USER node
CMD ["npx", "tsx", "scripts/ingest.ts"]
