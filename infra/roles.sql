-- =============================================================================
-- roles.sql -- who may see what, and why.
--
-- This is the file to read if you want to know whether the demo's central claim
-- is true. The claim is: **the same question, asked by two different personas,
-- returns different data because Postgres refuses to hand over the rest -- not
-- because the application decided to hide it.**
--
-- Everything that enforces that claim is here, for both lanes: the read-only
-- role, the persona contract, the row policies on the business tables, and the
-- row policies on the document chunks. There is no second place to look. If a
-- policy is missing from this file, it does not exist.
--
-- Core spec: §3 (SQL lane, roles and RLS), §4 (chunk-level RLS), §9 (this file
-- is the governance argument, covering both lanes).
--
--
-- WRITTEN FIRST, EXECUTED SECOND -- both on purpose
-- -------------------------------------------------
-- The build plan writes the policies before the schema, because the policies
-- decide what columns the schema needs: `status` on customers exists so support
-- can be denied churned accounts, and `acl` on chunks exists so the
-- compensation policy can be denied to support. The schema serves the policy,
-- not the other way round.
--
-- Loading is the reverse, and has to be: `CREATE POLICY ... ON core.customers`
-- fails if that table does not exist yet. So the Postgres init directory runs:
--
--     00_extensions.sql   pgvector
--     10_schema.sql       tables (in schema `core`), no policies
--     20_roles.sql        <- this file: roles, policies, persona views
--     30_seed.sql         data, loaded as superuser so RLS does not fight it
--
-- Do not "fix" that numbering to match the writing order. It would break the
-- first container start.
--
--
-- THE SHAPE, IN ONE PARAGRAPH
-- ---------------------------
-- Base tables live in schema `core` and the demo role cannot reach them at all.
-- What it can reach is a set of views in `public` -- `customers`, `orders`,
-- `tickets`, `staff`, `chunks` -- owned by `demo_view_owner`. Row filtering
-- happens on the base tables via RLS, evaluated as `demo_view_owner` (a plain
-- role: no SUPERUSER, no BYPASSRLS, so policies genuinely apply to it). Column
-- filtering happens in the views, which mask per persona. The result is that
-- the demo role has exactly one door, that door is persona-aware, and the rows
-- behind it were already filtered before the view saw them.
-- =============================================================================


-- =============================================================================
-- 1. The persona contract
--
-- One input governs both lanes: the session variable `app.persona`. The server
-- sets it per request from the signed persona cookie; nothing else reads the
-- cookie, and no policy below consults anything else.
--
-- The single most important line in this file is the ELSE in the function
-- below. A policy written directly against `current_setting('app.persona')`
-- has two bad failure modes: it raises if the setting was never set (turning a
-- missing persona into a 500 instead of an empty result), and if written with
-- the missing-ok flag it yields NULL, so `persona = current_setting(...)` is
-- NULL -- which is not TRUE, but is also the exact expression people then
-- "fix" with an OR-null fallback that opens the table to everyone.
--
-- So the setting is read in exactly one place, through a whitelist, and an
-- unset or unrecognised persona collapses to the empty string. The empty
-- string matches no policy below. **Unknown persona sees nothing.** That is
-- the fail-closed property the rest of the file depends on.
-- =============================================================================

CREATE SCHEMA IF NOT EXISTS app;

CREATE OR REPLACE FUNCTION app.current_persona() RETURNS text
    LANGUAGE sql
    STABLE
AS $$
    SELECT CASE lower(coalesce(current_setting('app.persona', true), ''))
               WHEN 'support' THEN 'support'
               WHEN 'analyst' THEN 'analyst'
               ELSE ''
           END
$$;

COMMENT ON FUNCTION app.current_persona() IS
    'The only reader of app.persona. Whitelists support/analyst; unset or '
    'unknown collapses to the empty string, which matches no RLS policy. '
    'Fails closed by construction -- do not add a fallback branch.';

-- Email masking for the analyst persona (core spec §3: analyst sees revenue
-- but masked emails). Deliberately lossy and deterministic: enough to tell two
-- customers apart in a result set, not enough to contact anyone.
CREATE OR REPLACE FUNCTION app.mask_email(addr text) RETURNS text
    LANGUAGE sql
    IMMUTABLE
    STRICT
AS $$
    SELECT left(split_part(addr, '@', 1), 1) || '***@' || split_part(addr, '@', 2)
$$;


-- =============================================================================
-- 2. The two roles
--
-- `demo_readonly` is the hat the query runs in. `demo_view_owner` owns the
-- persona views and is the role whose privileges the views run with.
--
-- Why `demo_readonly` is NOLOGIN: it has no password, so there is no database
-- credential in this repository to leak, and the demo cannot be reached by
-- anyone who merely gets to the port. The app connects with its own DSN and
-- then puts the hat on per request:
--
--     BEGIN READ ONLY;
--       SET LOCAL ROLE demo_readonly;
--       SET LOCAL statement_timeout = '3s';
--       SET LOCAL app.persona = 'support';   -- from the signed cookie
--       <the model's SQL, one statement, extended protocol>
--     COMMIT;
--
-- Three properties of that block matter, and Phase 3 owes all three:
--   * READ ONLY at transaction level, so no statement can write even if the
--     grants below were somehow wrong.
--   * SET LOCAL, so the hat and the persona both die with the transaction and
--     cannot leak into the next request on a pooled connection.
--   * one statement over the extended protocol, so generated SQL cannot chain
--     `; RESET ROLE` and take the hat back off. This is the load-bearing one:
--     without it, every guarantee below is bypassable by a semicolon.
--
-- The ALTER ROLE settings are still applied, because role-level settings only
-- take effect for a session that *logs in* as that role -- if anyone ever gives
-- this role a password for direct psql access, the spec's caps come with it.
-- =============================================================================

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'demo_readonly') THEN
        CREATE ROLE demo_readonly NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
                                  NOINHERIT NOREPLICATION NOBYPASSRLS;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'demo_view_owner') THEN
        CREATE ROLE demo_view_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
                                    NOINHERIT NOREPLICATION NOBYPASSRLS;
    END IF;
END
$$;

-- Core spec §3, verbatim: SELECT only, statement_timeout 3s, read-only
-- transactions by default.
ALTER ROLE demo_readonly SET statement_timeout = '3s';
ALTER ROLE demo_readonly SET default_transaction_read_only = on;
ALTER ROLE demo_readonly SET search_path = public;

-- No DDL, anywhere, for anyone but the owner. The `public` schema ships
-- world-creatable on older Postgres; close it explicitly rather than relying on
-- the server version.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON SCHEMA app FROM PUBLIC;
GRANT USAGE ON SCHEMA app TO demo_view_owner;
GRANT USAGE ON SCHEMA public TO demo_readonly;


-- =============================================================================
-- 3. Row-level security on the business tables
--
-- ENABLE turns policies on for everyone except the table owner and superusers.
-- FORCE removes the owner's exemption too, so the guarantee survives someone
-- later reassigning table ownership to a non-superuser -- a one-word change
-- that would otherwise silently open every table.
--
-- Superusers still bypass RLS unconditionally. That is why 30_seed.sql can
-- load data, and why `rls_check.sh` must connect as a non-superuser or it will
-- cheerfully prove nothing.
--
-- Policies are SELECT-only and unqualified by role, so they apply to every
-- non-exempt role that ever gets a grant here -- including a future one nobody
-- remembered to write a policy for.
-- =============================================================================

ALTER TABLE core.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.customers FORCE ROW LEVEL SECURITY;
ALTER TABLE core.orders    ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.orders    FORCE ROW LEVEL SECURITY;
ALTER TABLE core.tickets   ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.tickets   FORCE ROW LEVEL SECURITY;
ALTER TABLE core.staff     ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.staff     FORCE ROW LEVEL SECURITY;
ALTER TABLE core.chunks    ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.chunks    FORCE ROW LEVEL SECURITY;

-- customers -----------------------------------------------------------------
-- The exhibit for acceptance criterion 1 ("which region had the most churned
-- customers last quarter?"). Support works live accounts and has no business
-- reading the churn book; the analyst's whole job is the churn book. So the
-- analyst sees every customer and support sees only active ones -- which means
-- the churn question asked as support returns an empty result *from the
-- database*, and the answer "you are not permitted to see that" is a fact
-- about Postgres rather than a string in a prompt.
CREATE POLICY customers_persona_select ON core.customers
    FOR SELECT
    USING (
        app.current_persona() = 'analyst'
        OR (app.current_persona() = 'support' AND status = 'active')
    );

-- orders --------------------------------------------------------------------
-- Support sees orders only for customers it is allowed to see. Note what this
-- policy does *not* do: it does not repeat the customer rule. The EXISTS
-- subquery reads core.customers, which is itself under RLS, so the customer
-- policy above is re-applied inside it. One rule, one place; change the
-- customer rule and this follows automatically.
CREATE POLICY orders_persona_select ON core.orders
    FOR SELECT
    USING (
        app.current_persona() = 'analyst'
        OR (
            app.current_persona() = 'support'
            AND EXISTS (
                SELECT 1 FROM core.customers c WHERE c.id = core.orders.customer_id
            )
        )
    );

-- tickets -------------------------------------------------------------------
-- Deliberately open to both personas, and worth saying why out loud: the
-- cross-lane demo beat ("are our ticket SLAs consistent with what the support
-- policy promises?") needs both personas to reach ticket timings. A blanket
-- restriction here would look rigorous and would break the money demo. The
-- policy still names the personas explicitly rather than being `USING (true)`,
-- so an unset persona gets nothing.
CREATE POLICY tickets_persona_select ON core.tickets
    FOR SELECT
    USING (app.current_persona() IN ('support', 'analyst'));

-- staff ---------------------------------------------------------------------
-- Support sees its own team's roster; the analyst sees the whole org chart.
CREATE POLICY staff_persona_select ON core.staff
    FOR SELECT
    USING (
        app.current_persona() = 'analyst'
        OR (app.current_persona() = 'support' AND team = 'Support')
    );

-- chunks --------------------------------------------------------------------
-- The core profile's upgrade over the hosted one (core spec §4). In the hosted
-- profile, document permissions are a metadata filter the retrieval code
-- remembers to apply. Here they are a row policy: the management-only
-- compensation policy is not retrieved-then-hidden, it is never returned by the
-- query at all. Retrieval cannot leak what the role cannot see, because the row
-- never leaves Postgres -- and that is true of the vector leg, the keyword leg,
-- and any leg anyone adds later, without those legs knowing personas exist.
--
-- `acl` is a small closed vocabulary: 'public' for everything the demo may
-- surface to either persona, 'management' for the exhibit. Anything else is
-- invisible to both -- an unrecognised acl value fails closed exactly as an
-- unrecognised persona does.
--
-- Note the persona test on the 'public' branch, which looks redundant and is
-- not. Written as a bare `acl = 'public'`, public chunks would be readable with
-- no persona set at all -- the one table in this file where an unset persona
-- still saw rows, contradicting the fail-closed rule every other policy here
-- keeps. It made no functional difference (the app always sets a persona
-- before it queries), which is exactly what made it worth closing: a rule that
-- holds by convention rather than by construction is one refactor away from
-- being false.
CREATE POLICY chunks_acl_select ON core.chunks
    FOR SELECT
    USING (
        (acl = 'public' AND app.current_persona() IN ('support', 'analyst'))
        OR (acl = 'management' AND app.current_persona() = 'analyst')
    );


-- =============================================================================
-- 4. The persona views -- column restriction (core spec §3)
--
-- Postgres has no per-session column privileges: `GRANT SELECT (col)` is
-- attached to a role, and this demo has one query role plus a session
-- variable. So a grant cannot say "support may not see lifetime_value while
-- the analyst may". A view can, and the spec allows exactly this choice
-- ("persona-specific views or GRANT SELECT (col, …)").
--
-- These views are created WITHOUT `security_invoker`, which is the point: they
-- run with `demo_view_owner`'s privileges, so `demo_readonly` needs no access
-- to `core` at all. It cannot read the unmasked column even by writing its own
-- SQL against the base table, because the base table is not reachable. That is
-- a stronger statement than masking alone: the masked value has no back door,
-- not merely an inconvenient one.
--
-- Row filtering is unaffected by that choice. `demo_view_owner` is a plain
-- NOBYPASSRLS role, so the policies in section 3 are evaluated for it, and
-- `app.persona` is a session variable -- it does not care which role's
-- privileges are being checked. Rows are filtered by persona; then columns are
-- masked by persona; then the result leaves the database.
--
-- The views are named for the tables they stand in for, in the schema the demo
-- role's search_path points at, so the DDL handed to the router as context can
-- read naturally: the model writes `FROM customers` and gets the persona view
-- without ever being told there is a distinction.
-- =============================================================================

CREATE OR REPLACE VIEW public.customers AS
    SELECT c.id,
           c.name,
           -- Support is the persona that actually contacts people; the analyst
           -- aggregates and does not need a working address.
           CASE WHEN app.current_persona() = 'support'
                THEN c.email
                ELSE app.mask_email(c.email)
           END AS email,
           c.segment,
           c.region,
           c.signup_date,
           c.status,
           -- Unmasked for both personas, deliberately. Support sees only
           -- active rows, where this is always NULL anyway, so a persona rule
           -- here would be a rule that never fires.
           c.churn_date,
           -- Revenue is the analyst's column. A CASE with no ELSE yields NULL,
           -- so support sees the column exist and always empty -- which reads,
           -- correctly, as "not yours" rather than as "zero".
           CASE WHEN app.current_persona() = 'analyst'
                THEN c.lifetime_value
           END AS lifetime_value
    FROM core.customers c;

CREATE OR REPLACE VIEW public.orders AS
    SELECT o.id,
           o.customer_id,
           o.date,
           CASE WHEN app.current_persona() = 'analyst'
                THEN o.amount
           END AS amount,
           o.product,
           o.status
    FROM core.orders o;

CREATE OR REPLACE VIEW public.tickets AS
    SELECT t.id,
           t.customer_id,
           t.opened,
           t.closed,
           t.category,
           t.satisfaction
    FROM core.tickets t;

CREATE OR REPLACE VIEW public.staff AS
    SELECT s.id,
           s.name,
           s.team,
           s.role
    FROM core.staff s;

-- The doc lane queries this view directly: `embedding` for the pgvector leg and
-- `tsv` for the keyword leg both have to be reachable, or retrieval would have
-- to run privileged and re-filter afterwards -- precisely the design this file
-- exists to avoid.
CREATE OR REPLACE VIEW public.chunks AS
    SELECT k.id,
           k.doc_id,
           k.title,
           k.section,
           k.acl,
           k.content,
           k.embedding,
           k.tsv
    FROM core.chunks k;

-- Reassigning ownership requires the *incoming* owner to hold CREATE on the
-- containing schema -- Postgres checks that the new owner could have created
-- the object in the first place. `demo_view_owner` has no CREATE (deliberately:
-- see section 5), so the grant is opened for exactly these five statements and
-- closed again immediately. The steady state after this file is that no role
-- here holds CREATE anywhere.
--
-- Without the grant, first container start fails on the first ALTER VIEW with a
-- permission error, the init script aborts, and the database comes up with no
-- policies rather than with wrong ones. Loud, but only at boot.
GRANT CREATE ON SCHEMA public TO demo_view_owner;

ALTER VIEW public.customers OWNER TO demo_view_owner;
ALTER VIEW public.orders    OWNER TO demo_view_owner;
ALTER VIEW public.tickets   OWNER TO demo_view_owner;
ALTER VIEW public.staff     OWNER TO demo_view_owner;
ALTER VIEW public.chunks    OWNER TO demo_view_owner;

REVOKE CREATE ON SCHEMA public FROM demo_view_owner;


-- =============================================================================
-- 5. Grants -- SELECT and nothing else
--
-- `demo_view_owner` reads the base tables (subject to the policies above).
-- `demo_readonly` reads the views and has no privilege on `core` whatsoever.
-- Neither role is granted INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES or
-- TRIGGER anywhere in this file. If you are auditing this, that absence is the
-- point -- there is no write path to revoke.
--
-- One exception, stated rather than hidden: `demo_view_owner` holds CREATE on
-- `public` for the five ALTER VIEW OWNER statements in section 4 and has it
-- revoked on the next line. It is `NOLOGIN`, so the privilege is unreachable
-- even while it is held. Audit the end state, not the midpoint.
-- =============================================================================

GRANT USAGE ON SCHEMA core TO demo_view_owner;
GRANT SELECT ON core.customers, core.orders, core.tickets, core.staff,
                core.chunks
    TO demo_view_owner;

GRANT SELECT ON public.customers, public.orders, public.tickets, public.staff,
                public.chunks
    TO demo_readonly;


-- =============================================================================
-- 6. What this file does NOT protect against
--
-- Stated plainly, because a governance argument that only lists its wins is
-- marketing.
--
--   * Superusers. RLS is bypassed unconditionally by SUPERUSER and by any role
--     with BYPASSRLS. If the application ever queries as the Postgres
--     superuser, every guarantee here evaporates and nothing in this file will
--     complain. The app must wear the `demo_readonly` hat.
--   * Multi-statement generated SQL. `SET LOCAL ROLE` is undone by
--     `RESET ROLE`. If model-authored SQL is ever executed through the simple
--     query protocol, it can chain a second statement and remove the hat. The
--     single-statement extended-protocol rule in section 2 is not a nicety.
--   * Aggregate inference. Support cannot read churned rows, but a policy
--     cannot stop someone inferring their existence from counts it *can* see.
--     Real deployments answer this with cell suppression; a demo does not.
--   * The corpus itself. Chunk RLS enforces the `acl` value on the row. If
--     ingestion tags the compensation policy 'public', Postgres will serve it
--     to support and be right to. The tag is asserted in `corpus/` and applied
--     by `scripts/ingest.ts`; this file trusts it.
--   * Anything at all until it is executed. A policy file is a set of claims
--     until something runs it against a live Postgres. `scripts/rls_check.sh`
--     is that something -- it must connect as a non-superuser (see section 3)
--     or it proves nothing, it exits non-zero if any guarantee here is missing,
--     and it exits 2 rather than passing if it cannot reach a server at all.
--     Run it against a live stack after every change to this file.
-- =============================================================================
