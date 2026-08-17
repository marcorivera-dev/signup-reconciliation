# signup-reconciliation

Reconciles a signup-form export against the complete customer list pulled from a POS API, in both
directions — who's in the form but missing from the POS, and who's in the POS but never came through
the form.

> No real signup or customer data — `sample-data/` is fabricated (fictional names, `@example.com`
> emails) and only demonstrates the mechanism. The finding described below is real; the data that
> reproduces it here is not.
>
> The original analysis ran as a one-off ad hoc script, not a maintained tool, and that script no
> longer exists. `reconcile.js` is a clean reimplementation of the same logic, written from the
> finding itself and published here with fictional data.

## The finding

Signups arrived through two channels — an external form and a website — and both were supposed to
land in the same POS customer database. Nobody had ever actually verified that they did, and everyone
who filled out the form had been promised a cash bonus.

What I asked first: what's the join key, and how reliable is it — email, in this case, which meant
normalizing case and whitespace before anything else. And am I comparing against the *complete*
customer list, or a sample? I pulled the full paginated list from the POS API rather than eyeballing
one page of results, because a reconciliation run against a sample is worse than not running one at
all — it produces a number people will trust anyway.

**Result: 98.4% matched.** That number mattered for more than this reconciliation alone — it confirmed
that a separately-measured low customer-identification rate elsewhere in the system was real, not an
artifact of some uncounted parallel customer base. It validated the analysis built on top of it.

The interesting part was in the 1.6%: **6 people who were promised a bonus and never received it**,
one of them pending for over six months. And the reconciliation surfaced something nobody expected:
**85% of the customer base came from the channel nobody considered primary** — the external form, not
the website signup flow everyone assumed was the main one.

## How it works

```
reconcile.js
  ├─ parseFormCsv()      reads the form export (name, email, submitted_at)
  ├─ dedupeByEmail()     normalizes + collapses to one entry per unique email
  ├─ getAllPosCustomers() pulls the COMPLETE customer list, paginated, read-only
  └─ reconcile()          set difference in both directions + match rate + channel share
```

`getAllPosCustomers()` is the only function that talks to the POS, and the only call it makes is
`GET /customers` — nothing is ever written back.

## Run it

```bash
npm install
npm run demo          # runs against the bundled sample-data/, no credentials needed
```

For a real run:

```bash
cp .env.example .env  # set LOYVERSE_TOKEN
node reconcile.js path/to/your-form-export.csv
```

The CSV needs at least a `name` and `email` column — see `sample-data/signups.sample.csv` for the
expected shape.

| Variable | What it's for |
|---|---|
| `LOYVERSE_TOKEN` | Authenticates against the POS API (read-only: fetching the full customer list) |
