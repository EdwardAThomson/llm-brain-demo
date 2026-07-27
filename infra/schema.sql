-- Postgres init script 10: schema (DDL only).
--
-- Loads after 00_extensions.sql (which creates `vector`) and BEFORE
-- 20_roles.sql. That order is not cosmetic: roles.sql attaches row-level
-- security policies to these tables, and a policy cannot attach to a table
-- that does not exist yet.
--
-- THIS FILE OWNS DDL ONLY. Every role, grant, view and CREATE POLICY in the
-- demo lives in infra/roles.sql (core spec §9 -- one file for the security
-- story, so it can be read end to end). Do not move policies here, and do not
-- add a table here without adding its policy there: an unprotected table is
-- invisible to review precisely because nothing complains.
--
-- Base tables live in schema `core`, never `public`. `public` holds the
-- persona views that mask columns, one per table, named identically. A table
-- created in `public` would collide with its own view and sit outside every
-- policy, silently unprotected. See wiki/rls_contract.md.
--
-- Every `id` is a plain `integer PRIMARY KEY` with no default and no identity
-- clause: the rows come from a committed `seed.sql` and from the ingest
-- script, both of which supply ids explicitly so the demo is byte-identical on
-- every machine. A generated identity would fight that determinism, and would
-- also leave its sequence out of step with the loaded rows. Anything inserting
-- here owns its own ids.
--
-- The column comments below are not decoration. Core spec §3 feeds this DDL,
-- comments included, to the router as the SQL lane's prompt: they are written
-- for a model deciding which column answers a question, not for a DBA.

CREATE SCHEMA IF NOT EXISTS core;

COMMENT ON SCHEMA core IS
    'Base tables. Not reachable by the demo query role, which sees only the '
    'persona views in `public`. See infra/roles.sql.';

-- ---------------------------------------------------------------------------
-- customers
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS core.customers (
    id             integer PRIMARY KEY,
    name           text        NOT NULL,
    email          text        NOT NULL,
    segment        text        NOT NULL
                   CHECK (segment IN ('SMB', 'Mid-Market', 'Enterprise')),
    region         text        NOT NULL,
    signup_date    date        NOT NULL,
    status         text        NOT NULL
                   CHECK (status IN ('active', 'churned')),
    churn_date     date,
    lifetime_value numeric(12, 2) NOT NULL DEFAULT 0,

    -- Acceptance criterion 1 asks which region churned most LAST QUARTER, so
    -- churn has to carry a date. Pairing it with `status` in the database
    -- rather than trusting the loader means a churned row can never be
    -- undateable, and an active row can never carry a stale closing date.
    CONSTRAINT customers_churn_date_matches_status CHECK (
        (status = 'churned' AND churn_date IS NOT NULL)
     OR (status = 'active'  AND churn_date IS NULL)
    )
);

COMMENT ON TABLE core.customers IS
    'One row per customer account. ~500 rows.';
COMMENT ON COLUMN core.customers.id IS
    'Customer identifier. Referenced by orders.customer_id and '
    'tickets.customer_id.';
COMMENT ON COLUMN core.customers.name IS
    'Company name of the account.';
COMMENT ON COLUMN core.customers.email IS
    'Primary contact email. The analyst persona sees this masked '
    '(first letter only); the support persona sees it in full.';
COMMENT ON COLUMN core.customers.segment IS
    'Account size band: SMB, Mid-Market, or Enterprise.';
COMMENT ON COLUMN core.customers.region IS
    'Sales region the account belongs to, e.g. UK, DACH, Nordics.';
COMMENT ON COLUMN core.customers.signup_date IS
    'Date the account was opened. Use with status to reason about churn '
    'over time.';
COMMENT ON COLUMN core.customers.status IS
    'Account state: active or churned. The support persona can see only '
    'active accounts -- churned rows are filtered out by row-level security, '
    'so support-side counts are counts of active customers.';
COMMENT ON COLUMN core.customers.churn_date IS
    'Date the account closed; NULL while it is still active. This is the '
    'column to filter on for churn "in the last quarter" or "since March" -- '
    'signup_date says when an account opened, not when it left, so it cannot '
    'answer a churn-over-time question.';
COMMENT ON COLUMN core.customers.lifetime_value IS
    'Total revenue booked against the account, in GBP. Visible to the '
    'analyst persona only; reads as NULL for support.';

CREATE INDEX IF NOT EXISTS customers_region_status_idx
    ON core.customers (region, status);

-- ---------------------------------------------------------------------------
-- orders
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS core.orders (
    id          integer PRIMARY KEY,
    customer_id integer NOT NULL REFERENCES core.customers (id),
    date        date    NOT NULL,
    amount      numeric(10, 2) NOT NULL,
    product     text    NOT NULL,
    status      text    NOT NULL
                CHECK (status IN ('completed', 'pending', 'refunded'))
);

COMMENT ON TABLE core.orders IS
    'One row per order placed by a customer.';
COMMENT ON COLUMN core.orders.id IS
    'Order identifier.';
COMMENT ON COLUMN core.orders.customer_id IS
    'The ordering customer. Joins to customers.id. Row-level security hides '
    'orders whose customer the current persona cannot see, so a support-side '
    'order total excludes churned accounts.';
COMMENT ON COLUMN core.orders.date IS
    'Date the order was placed.';
COMMENT ON COLUMN core.orders.amount IS
    'Order value in GBP. Visible to the analyst persona only; reads as NULL '
    'for support, so revenue questions are answerable only as the analyst.';
COMMENT ON COLUMN core.orders.product IS
    'Product ordered. The same product names appear in the document corpus.';
COMMENT ON COLUMN core.orders.status IS
    'Fulfilment state: completed, pending, or refunded. Refunds are the ones '
    'the refund policy document talks about.';

CREATE INDEX IF NOT EXISTS orders_customer_id_idx ON core.orders (customer_id);
CREATE INDEX IF NOT EXISTS orders_date_idx        ON core.orders (date);

-- ---------------------------------------------------------------------------
-- tickets
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS core.tickets (
    id           integer PRIMARY KEY,
    customer_id  integer     NOT NULL REFERENCES core.customers (id),
    opened       timestamptz NOT NULL,
    closed       timestamptz,
    category     text        NOT NULL,
    satisfaction smallint    CHECK (satisfaction BETWEEN 1 AND 5)
);

COMMENT ON TABLE core.tickets IS
    'One row per support ticket. Response times here are what the support '
    'policy document in the corpus sets an SLA for -- the cross-lane '
    'question compares the two.';
COMMENT ON COLUMN core.tickets.id IS
    'Ticket identifier.';
COMMENT ON COLUMN core.tickets.customer_id IS
    'The customer who raised the ticket. Joins to customers.id.';
COMMENT ON COLUMN core.tickets.opened IS
    'When the ticket was raised.';
COMMENT ON COLUMN core.tickets.closed IS
    'When the ticket was resolved; NULL while it is still open. Resolution '
    'time is closed - opened, and open tickets must be excluded from any '
    'average rather than counted as zero.';
COMMENT ON COLUMN core.tickets.category IS
    'Ticket subject area, e.g. Billing, Bug, How-to, Outage.';
COMMENT ON COLUMN core.tickets.satisfaction IS
    'Post-resolution CSAT score, 1 (worst) to 5 (best). NULL when the '
    'customer did not respond.';

CREATE INDEX IF NOT EXISTS tickets_customer_id_idx ON core.tickets (customer_id);
CREATE INDEX IF NOT EXISTS tickets_opened_idx      ON core.tickets (opened);

-- ---------------------------------------------------------------------------
-- staff
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS core.staff (
    id     integer PRIMARY KEY,
    name   text NOT NULL,
    team   text NOT NULL,
    "role" text NOT NULL
);

COMMENT ON TABLE core.staff IS
    'One row per employee. ~30 rows.';
COMMENT ON COLUMN core.staff.id IS
    'Staff identifier.';
COMMENT ON COLUMN core.staff.name IS
    'Employee name.';
COMMENT ON COLUMN core.staff.team IS
    'Team the employee belongs to, e.g. Support, Sales, Engineering. The '
    'support persona can see only rows where team = ''Support''; the analyst '
    'sees every team.';
COMMENT ON COLUMN core.staff."role" IS
    'Job title within the team, e.g. Engineer, Manager. Quoted in DDL '
    'because `role` is a keyword.';

-- ---------------------------------------------------------------------------
-- chunks (document lane)
-- ---------------------------------------------------------------------------
--
-- The core profile's upgrade over the hosted one (core spec §4): retrieval
-- cannot leak what the persona may not see, because the row never leaves
-- Postgres. The policy doing that is chunks_acl_select in roles.sql; this
-- table owes it the `acl` column.

CREATE TABLE IF NOT EXISTS core.chunks (
    id        integer PRIMARY KEY,
    doc_id    text NOT NULL,
    title     text NOT NULL,
    section   text,
    acl       text NOT NULL DEFAULT 'public'
              CHECK (acl IN ('public', 'management')),
    content   text NOT NULL,
    embedding vector(384) NOT NULL,
    tsv       tsvector GENERATED ALWAYS AS (
                  setweight(to_tsvector('english', coalesce(title, '')),   'A')
               || setweight(to_tsvector('english', coalesce(section, '')), 'B')
               || setweight(to_tsvector('english', content),               'C')
              ) STORED
);

COMMENT ON TABLE core.chunks IS
    'Heading-aware chunks of the document corpus, with their embeddings. '
    'Written by scripts/ingest.ts at init time, never at runtime.';
COMMENT ON COLUMN core.chunks.id IS
    'Chunk identifier.';
COMMENT ON COLUMN core.chunks.doc_id IS
    'Source document this chunk came from, e.g. refund-policy. Several '
    'chunks share one doc_id.';
COMMENT ON COLUMN core.chunks.title IS
    'Human-readable title of the source document, shown as the citation.';
COMMENT ON COLUMN core.chunks.section IS
    'Heading the chunk sits under, or NULL for a document preamble.';
COMMENT ON COLUMN core.chunks.acl IS
    'Visibility class: public (both personas) or management (analyst only). '
    'Enforced by row-level security, not by the application -- a management '
    'chunk is not merely hidden from support, it is unreadable. Unknown '
    'values are rejected here and would be invisible to everyone anyway.';
COMMENT ON COLUMN core.chunks.content IS
    'The chunk text, roughly 400-600 tokens.';
COMMENT ON COLUMN core.chunks.embedding IS
    'Vector embedding of content. 384 dimensions, matching bge-small-en-v1.5 '
    'as run locally via ONNX by scripts/ingest.ts. This width is coupled to '
    'that model: changing the embedding model changes this column.';
COMMENT ON COLUMN core.chunks.tsv IS
    'Generated full-text index over title, section and content, weighted '
    'A/B/C. Generated rather than written by the ingest script so keyword '
    'search cannot silently return nothing because a step was skipped.';

CREATE INDEX IF NOT EXISTS chunks_tsv_idx    ON core.chunks USING gin (tsv);
CREATE INDEX IF NOT EXISTS chunks_doc_id_idx ON core.chunks (doc_id);

-- No index on `embedding` on purpose. The corpus is 15-25 documents, so a
-- sequential scan is exact and fast, while an HNSW/IVFFlat index would trade
-- recall for a speed-up too small to notice -- and pgvector builds either
-- better after the data is loaded than before it. Add one here only if the
-- corpus grows by orders of magnitude.
