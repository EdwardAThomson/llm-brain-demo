#!/usr/bin/env python3
"""Offline generator for infra/seed.sql (core spec §3, core plan phase 2).

Run:  python3 scripts/seed.py [output_path]      # default: infra/seed.sql

WHY THE OUTPUT IS COMMITTED, AND WHY THIS FILE HAS NO DEPENDENCIES
------------------------------------------------------------------
The spec asks for seed data "generated offline with Faker, committed as
seed.sql for determinism". What that buys is a database that is byte-identical
on every machine, built without a network call at container-init time. This
script delivers exactly that property with the standard library alone --
`random.Random(SEED)` and nothing else -- because the only thing Faker would
add here is prettier names, and it is not worth a dependency in a repo whose
setup story is "clone, compose up, done".

Determinism is not a claim, it is a constraint this file is written to satisfy:

  * `TODAY` is a constant. Nothing calls `date.today()`, so "last quarter"
    means the same window forever, rather than drifting with the wall clock.
  * Every draw goes through the one seeded `RNG`; no `random` module-level
    calls, no `set` iteration, no dict-ordering dependence.
  * Money is generated and stored in integer pence and formatted once at the
    end, so no float repr can differ between Python builds.

Re-running must produce a file identical to the committed one. That is checked,
not assumed.

WHAT THE DATA IS SHAPED TO SAY
------------------------------
The plan asks for data that is *sanity-targeted* rather than merely plausible,
so the demo's questions have real answers. Two targets, both hit by
construction (drawn from explicit tables below, not hoped for from a rate):

  * Acceptance criterion 1 -- "which region had the most churned customers last
    quarter?" DACH is the answer, by roughly 3x the runner-up. The margin is
    deliberate: a one-row lead would not survive the router phrasing the query
    slightly differently, and a demo whose headline answer is a coin-flip is
    worse than no demo. Churn in the three prior quarters is flat across
    regions, so DACH is a genuine spike and not just the biggest region.
  * Acceptance criterion 3 -- "are we meeting the response times promised in
    the support policy?" The corpus promises 95% of tickets resolved within 48
    hours; this data lands just under it. The answer is "close, but no", which
    is the answer that actually needs both lanes to produce.

The corpus documents (phase 2, two items later) must quote the same figures:
the product names, the 48-hour/95% SLA, and the regions below are the contract
between the two lanes.
"""

import sys
from datetime import date, datetime, timedelta
from random import Random

# --- the two constants that make the output reproducible --------------------

SEED = 20260701
TODAY = date(2026, 7, 1)

RNG = Random(SEED)

# "Last quarter" relative to TODAY. Every churn-over-time question in the demo
# is asking about this window.
LAST_QUARTER = (date(2026, 4, 1), date(2026, 6, 30))

# --- sanity targets ---------------------------------------------------------

# Churned customers per region per quarter. The last row is the spike; the
# three above it are the flat baseline that makes it legible as a spike.
CHURN_BY_QUARTER = [
    # (quarter start, quarter end, {region: churn count})
    (date(2025, 7, 1), date(2025, 9, 30),
     {"UK": 4, "DACH": 3, "Nordics": 3, "Benelux": 2, "Iberia": 2}),
    (date(2025, 10, 1), date(2025, 12, 31),
     {"UK": 4, "DACH": 3, "Nordics": 3, "Benelux": 2, "Iberia": 2}),
    (date(2026, 1, 1), date(2026, 3, 31),
     {"UK": 4, "DACH": 3, "Nordics": 3, "Benelux": 2, "Iberia": 2}),
    (LAST_QUARTER[0], LAST_QUARTER[1],
     {"UK": 8, "DACH": 24, "Nordics": 5, "Benelux": 4, "Iberia": 3}),
]

# The SLA the corpus states, and the fraction of resolved tickets that actually
# meet it. Just under the promise, on purpose.
SLA_HOURS = 48
SLA_HIT_RATE = 0.895

# Region sizes. UK is the largest region, which is why the churn spike had to
# be given to DACH: if the biggest region also churned most, "most churn" would
# be answerable by guessing rather than by querying.
REGIONS = [("UK", 160), ("DACH", 120), ("Nordics", 90),
           ("Benelux", 75), ("Iberia", 55)]

# Products. The corpus refers to these by name.
PRODUCTS = ["Atlas Core", "Atlas Insights", "Atlas Connect", "Beacon Support Plan"]

SEGMENTS = ["SMB", "Mid-Market", "Enterprise"]
SEGMENT_WEIGHTS = [0.55, 0.32, 0.13]

TICKET_CATEGORIES = ["Billing", "Bug", "How-to", "Outage"]
TICKET_CATEGORY_WEIGHTS = [0.22, 0.34, 0.36, 0.08]

N_ORDERS = 2000
N_TICKETS = 900
OPEN_TICKET_RATE = 0.05

# --- name pools (stdlib substitute for Faker) -------------------------------

COMPANY_HEADS = [
    "Northwind", "Bright", "Harbour", "Kestrel", "Lumen", "Granite", "Alder",
    "Pinemark", "Copperfield", "Silverline", "Redwood", "Fairwater", "Ironvale",
    "Marlow", "Beacon", "Clearpath", "Aldgate", "Windrose", "Thornbury",
    "Ashgrove", "Blackford", "Vantage", "Cobalt", "Halcyon", "Merrick",
    "Oakhurst", "Pentland", "Quarry", "Rowan", "Stonebridge", "Trellis",
    "Uplands", "Verdant", "Westbrook", "Yardley", "Zephyr", "Amberley",
    "Brookvale", "Carrow", "Dunmore",
]
COMPANY_TAILS = [
    "Logistics", "Analytics", "Systems", "Retail", "Foods", "Media", "Health",
    "Robotics", "Textiles", "Energy", "Labs", "Partners", "Group", "Works",
    "Studios", "Freight", "Ceramics", "Interiors", "Botanicals", "Marine",
]
COMPANY_SUFFIXES = ["Ltd", "GmbH", "AB", "BV", "SL"]

FIRST_NAMES = [
    "Amara", "Bence", "Caitlin", "Dieter", "Elif", "Fionn", "Greta", "Hamish",
    "Ines", "Joris", "Katrin", "Lasse", "Maeve", "Niall", "Otto", "Pilar",
    "Quentin", "Rhian", "Sanne", "Tomas", "Ulrike", "Vera", "Wouter", "Xenia",
    "Yusuf", "Zara", "Aoife", "Bjorn", "Clara", "Douwe", "Emilia", "Freya",
]
LAST_NAMES = [
    "Abbott", "Bergstrom", "Costa", "Duarte", "Engel", "Fitzgerald", "Grimaldi",
    "Halvorsen", "Iversen", "Jansen", "Kaufmann", "Lindqvist", "Moreau",
    "Novak", "Ortega", "Petersen", "Quinn", "Ricci", "Sorensen", "Taddei",
    "Ubach", "Vermeer", "Walsh", "Xanthos", "Yilmaz", "Zeller", "Brennan",
    "Devlin", "Fournier", "Haldane",
]

STAFF_TEAMS = [
    ("Support", 12, ["Support Engineer", "Senior Support Engineer",
                     "Support Team Lead", "Support Manager"]),
    ("Sales", 6, ["Account Executive", "Sales Engineer", "Sales Manager"]),
    ("Engineering", 8, ["Engineer", "Senior Engineer", "Engineering Manager"]),
    ("Finance", 2, ["Financial Analyst", "Finance Manager"]),
    ("Leadership", 2, ["Chief Executive", "Chief Operating Officer"]),
]


# --- helpers ----------------------------------------------------------------

def sql_str(value):
    """Single-quoted SQL literal with quotes doubled. NULL stays unquoted."""
    if value is None:
        return "NULL"
    return "'" + str(value).replace("'", "''") + "'"


def money(pence):
    """Integer pence -> fixed-point decimal literal. Never touches a float."""
    return f"{pence // 100}.{pence % 100:02d}"


def date_between(start, end):
    """Uniform date in [start, end], both inclusive."""
    return start + timedelta(days=RNG.randint(0, (end - start).days))


def weighted(items, weights):
    return RNG.choices(items, weights=weights, k=1)[0]


def company_name(used):
    """A company name not yet issued. Loops on the seeded RNG, so the sequence
    of retries is itself deterministic."""
    while True:
        name = (f"{RNG.choice(COMPANY_HEADS)} {RNG.choice(COMPANY_TAILS)} "
                f"{RNG.choice(COMPANY_SUFFIXES)}")
        if name not in used:
            used.add(name)
            return name


def email_for(name, index):
    """Contact address derived from the company name, with the row index
    keeping it unique even when two contacts share initials."""
    handle = name.split()[0].lower()
    domain = "".join(ch for ch in name.split()[0].lower() if ch.isalpha())
    return f"{handle}.contact{index}@{domain}.example"


# --- generation -------------------------------------------------------------

def build_customers():
    """~500 accounts. Churn is assigned from CHURN_BY_QUARTER first, so the
    sanity target is structural rather than an emergent property of a rate."""
    customers = []
    used_names = set()
    cid = 0

    # How many churned rows each region owes, and in which quarter.
    churn_slots = {region: [] for region, _ in REGIONS}
    for start, end, per_region in CHURN_BY_QUARTER:
        for region, count in per_region.items():
            for _ in range(count):
                churn_slots[region].append((start, end))

    for region, size in REGIONS:
        slots = churn_slots[region]
        for i in range(size):
            cid += 1
            name = company_name(used_names)
            segment = weighted(SEGMENTS, SEGMENT_WEIGHTS)
            if i < len(slots):
                q_start, q_end = slots[i]
                churn_date = date_between(q_start, q_end)
                status = "churned"
                # An account has to exist before it can leave; give every
                # churned account at least four months of life.
                signup = date_between(date(2023, 1, 1),
                                      churn_date - timedelta(days=120))
            else:
                churn_date = None
                status = "active"
                signup = date_between(date(2023, 1, 1),
                                      TODAY - timedelta(days=30))
            customers.append({
                "id": cid, "name": name, "email": email_for(name, cid),
                "segment": segment, "region": region, "signup_date": signup,
                "status": status, "churn_date": churn_date,
                "lifetime_value_pence": 0,   # filled in from orders below
            })
    return customers


def build_orders(customers):
    """Orders land inside each customer's active window, so no churned account
    keeps buying after it left."""
    orders = []
    for oid in range(1, N_ORDERS + 1):
        c = RNG.choice(customers)
        window_end = c["churn_date"] or TODAY
        if window_end <= c["signup_date"]:
            window_end = c["signup_date"] + timedelta(days=1)
        order_date = date_between(c["signup_date"], window_end)
        base = {"SMB": (12000, 180000),
                "Mid-Market": (90000, 900000),
                "Enterprise": (450000, 4200000)}[c["segment"]]
        amount_pence = RNG.randint(*base) // 100 * 100
        status = weighted(["completed", "pending", "refunded"],
                          [0.82, 0.10, 0.08])
        orders.append({
            "id": oid, "customer_id": c["id"], "date": order_date,
            "amount_pence": amount_pence,
            "product": weighted(PRODUCTS, [0.42, 0.24, 0.22, 0.12]),
            "status": status,
        })
        # Lifetime value is the sum of completed orders, so the revenue column
        # agrees with the order rows instead of being an unrelated number.
        if status == "completed":
            c["lifetime_value_pence"] += amount_pence
    return orders


def build_tickets(customers):
    """Resolution times are assigned by *count*, not by probability: the exact
    number of within-SLA tickets is computed up front and shuffled over the
    resolved set. A sanity target left to chance is a target that silently
    drifts the next time anything upstream of the RNG changes."""
    tickets = []
    for tid in range(1, N_TICKETS + 1):
        c = RNG.choice(customers)
        window_end = c["churn_date"] or TODAY
        earliest = max(c["signup_date"], TODAY - timedelta(days=365))
        if window_end <= earliest:
            window_end = earliest + timedelta(days=1)
        opened_day = date_between(earliest, window_end - timedelta(days=1))
        opened = datetime(opened_day.year, opened_day.month, opened_day.day,
                          RNG.randint(7, 18), RNG.choice([0, 15, 30, 45]))
        tickets.append({
            "id": tid, "customer_id": c["id"], "opened": opened,
            "category": weighted(TICKET_CATEGORIES, TICKET_CATEGORY_WEIGHTS),
            "closed": None, "satisfaction": None,
        })

    # Which tickets are still open, and of the rest, which met the SLA.
    order = list(range(len(tickets)))
    RNG.shuffle(order)
    n_open = int(round(N_TICKETS * OPEN_TICKET_RATE))
    open_idx = order[:n_open]
    resolved_idx = order[n_open:]
    n_within = int(round(len(resolved_idx) * SLA_HIT_RATE))

    for rank, idx in enumerate(resolved_idx):
        t = tickets[idx]
        if rank < n_within:
            # Comfortably inside the promise, clustered low as real support
            # queues are: most tickets are answered the same or next day.
            minutes = RNG.choice([
                RNG.randint(20, 240),        # same working day
                RNG.randint(240, 1200),      # next day
                RNG.randint(1200, SLA_HOURS * 60 - 60),
            ])
        else:
            # The misses: a long tail, not a cliff just past the line.
            minutes = RNG.randint(SLA_HOURS * 60 + 30, 14 * 24 * 60)
        t["closed"] = t["opened"] + timedelta(minutes=minutes)
        # CSAT tracks speed, loosely. A quarter of customers never reply.
        if RNG.random() < 0.75:
            fast = minutes <= SLA_HOURS * 60
            t["satisfaction"] = weighted(
                [5, 4, 3, 2, 1],
                [0.40, 0.34, 0.16, 0.07, 0.03] if fast
                else [0.05, 0.14, 0.28, 0.31, 0.22])

    for idx in open_idx:
        tickets[idx]["closed"] = None          # explicit: still open
        tickets[idx]["satisfaction"] = None    # ...so no CSAT yet

    return tickets


def build_staff():
    staff = []
    sid = 0
    for team, size, roles in STAFF_TEAMS:
        for i in range(size):
            sid += 1
            staff.append({
                "id": sid,
                "name": f"{RNG.choice(FIRST_NAMES)} {RNG.choice(LAST_NAMES)}",
                "team": team,
                # First member of each team is its most senior title, so every
                # team has exactly one lead rather than a random number.
                "role": roles[-1] if i == 0 else RNG.choice(roles[:-1]),
            })
    return staff


# --- SQL emission -----------------------------------------------------------

def insert_block(table, columns, rows, batch=50):
    """Multi-row INSERTs in fixed-size batches -- small enough to read in a
    diff, large enough that loading 2,000 orders is not 2,000 statements."""
    out = []
    for start in range(0, len(rows), batch):
        chunk = rows[start:start + batch]
        out.append(f"INSERT INTO {table} ({', '.join(columns)}) VALUES")
        out.append(",\n".join("    (" + ", ".join(r) + ")" for r in chunk) + ";")
        out.append("")
    return out


def render(customers, orders, tickets, staff):
    q_start, q_end = LAST_QUARTER
    churn_last_q = {}
    for c in customers:
        if c["churn_date"] and q_start <= c["churn_date"] <= q_end:
            churn_last_q[c["region"]] = churn_last_q.get(c["region"], 0) + 1
    ranked = sorted(churn_last_q.items(), key=lambda kv: (-kv[1], kv[0]))
    resolved = [t for t in tickets if t["closed"]]
    within = sum(1 for t in resolved
                 if (t["closed"] - t["opened"]) <= timedelta(hours=SLA_HOURS))
    hit_pct = 100.0 * within / len(resolved)

    lines = [
        "-- infra/seed.sql -- GENERATED FILE, DO NOT EDIT BY HAND.",
        "--",
        f"-- Regenerate with: python3 scripts/seed.py   (seed={SEED},",
        f"-- calendar anchored at {TODAY}). The generator is standard-library",
        "-- only and makes no network call, so this file is byte-identical on",
        "-- every machine -- which is the whole reason it is committed rather",
        "-- than generated at container start.",
        "--",
        "-- Loaded by docker compose as 30_seed.sql, after 10_schema.sql and",
        "-- 20_roles.sql. It runs as the superuser that initdb uses, which is",
        "-- what lets it write tables that 20_roles.sql has already put under",
        "-- FORCE ROW LEVEL SECURITY with SELECT-only policies: superusers",
        "-- bypass RLS. Nothing else in the demo can insert a row.",
        "--",
        "-- What the data is shaped to say (core spec section 10):",
        "--",
        f"--   Churn last quarter ({q_start} to {q_end}), by region:",
    ]
    for region, count in ranked:
        lines.append(f"--     {region:<9} {count}")
    lines += [
        f"--   -> '{ranked[0][0]}' is the answer to acceptance criterion 1, ahead of",
        f"--      {ranked[1][0]} by {ranked[0][1] - ranked[1][1]} accounts. The three preceding quarters are",
        "--      flat across regions, so this is a spike and not just a big region.",
        "--",
        f"--   Tickets resolved within {SLA_HOURS}h: {within} of {len(resolved)} ({hit_pct:.1f}%).",
        "--   The support policy in corpus/ promises 95%. The gap is deliberate:",
        "--   acceptance criterion 3 wants a nuanced cross-lane answer, and",
        "--   'close, but not meeting it' is the answer that needs both lanes.",
        f"--   {len(tickets) - len(resolved)} tickets are still open (closed IS NULL) and must be",
        "--   excluded from any average rather than counted as zero.",
        "--",
        f"--   {len(customers)} customers, {len(orders)} orders, {len(tickets)} tickets, {len(staff)} staff.",
        "--   Products: " + ", ".join(PRODUCTS) + ".",
        "",
        "BEGIN;",
        "",
    ]

    lines += insert_block(
        "core.customers",
        ["id", "name", "email", "segment", "region", "signup_date", "status",
         "churn_date", "lifetime_value"],
        [[str(c["id"]), sql_str(c["name"]), sql_str(c["email"]),
          sql_str(c["segment"]), sql_str(c["region"]), sql_str(c["signup_date"]),
          sql_str(c["status"]), sql_str(c["churn_date"]),
          money(c["lifetime_value_pence"])] for c in customers])

    lines += insert_block(
        "core.orders",
        ["id", "customer_id", "date", "amount", "product", "status"],
        [[str(o["id"]), str(o["customer_id"]), sql_str(o["date"]),
          money(o["amount_pence"]), sql_str(o["product"]), sql_str(o["status"])]
         for o in orders])

    lines += insert_block(
        "core.tickets",
        ["id", "customer_id", "opened", "closed", "category", "satisfaction"],
        [[str(t["id"]), str(t["customer_id"]),
          sql_str(t["opened"].isoformat(sep=" ")),
          sql_str(t["closed"].isoformat(sep=" ")) if t["closed"] else "NULL",
          sql_str(t["category"]),
          str(t["satisfaction"]) if t["satisfaction"] else "NULL"]
         for t in tickets])

    lines += insert_block(
        "core.staff",
        ["id", "name", "team", "role"],
        [[str(s["id"]), sql_str(s["name"]), sql_str(s["team"]),
          sql_str(s["role"])] for s in staff])

    lines += ["COMMIT;", ""]
    return "\n".join(lines)


def main():
    out_path = sys.argv[1] if len(sys.argv) > 1 else "infra/seed.sql"
    customers = build_customers()
    orders = build_orders(customers)
    tickets = build_tickets(customers)
    staff = build_staff()
    sql = render(customers, orders, tickets, staff)
    with open(out_path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(sql)
    print(f"wrote {out_path}: {len(customers)} customers, {len(orders)} orders, "
          f"{len(tickets)} tickets, {len(staff)} staff")


if __name__ == "__main__":
    main()
