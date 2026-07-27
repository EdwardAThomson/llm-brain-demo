-- Postgres init script 00: extensions.
--
-- Runs once, on first container start, before every other file in this
-- directory (they load in lexical order -- hence the numeric prefix).
-- Alongside it, mounted by docker-compose.yml from infra/ rather than living
-- here: 10_schema.sql (the DDL) and 20_roles.sql (roles, grants, persona
-- views, and every policy). Schema must load before roles, because a policy
-- cannot attach to a table that does not exist yet. A later phase adds
-- 30_seed.sql.
--
-- pgvector backs the doc lane's embedding search (core spec §2, §4). Keyword
-- search uses tsvector, which is built into Postgres and needs no extension.

CREATE EXTENSION IF NOT EXISTS vector;
