# Design reference

`beacon-app.html` is the approved client-facing UI direction for the demo,
captured as a single self-contained static page. Open it directly in a browser
(no build, no server).

## What it is

A realistic enterprise-assistant shell ("Beacon", running in a fictional
"Northwind" workspace): sidebar navigation, a demo-mode banner with a "view as"
account switcher (John Carter, Support Agent / Bob Ellis, Revenue Analyst), a
calm Ask page, an elegant collapsible trace, browsable Sources, a "How it
works" page, and stubbed Activity / Settings.

## What it is NOT

It is a **mock**. Answers are scripted and hardcoded; there is no router, no
SQL or document lane, no Postgres, no model call. It exists to agree on look
and interaction, not to run.

## How it relates to the real app

The shipping UI lives in `web/` and stays wired to the live backend (router,
lanes, persona-governed RLS, real trace). This file is the design spec for
rebuilding that UI to match, in stages, keeping the governance and the test
suites (`scripts/acceptance.sh`, `e2e-live/`) meaningful.

Design decisions worth carrying into the real build:

- The switcher is an evaluator "view as" control (production maps SSO identity
  to database roles), presented in a demo banner, not as a product feature.
- A restricted result is shown as a calm, product-authentic "you do not have
  access" state. The "how to see it" guidance lives in a demo coachmark, not in
  the product's own refusal message.
- The governance proof (which lane ran, the SQL, "0 rows returned to role
  support_ro") lives in the trace, not in the answer surface.

Adopting this direction implies a `core-spec.md` §6/§7 revision (the current
spec calls for deliberately plain, functional styling).
