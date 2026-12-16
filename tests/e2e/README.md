# End-to-end tests

Real browser tests (Playwright) against the app running on a throw-away Postgres database.
Supabase is replaced by [PostgREST](https://postgrest.org) plus a small stand-in for sign-in (`gateway.js`).
They run on GitHub Actions for every push to `uat` and every pull request (`.github/workflows/ci.yml`).

## Run on your own machine

Needs Node 22, `psql`, and a Postgres 16 you can create databases on.

```bash
export PGHOST=localhost PGPORT=5432 PGUSER=postgres PGPASSWORD=postgres
npm run test:e2e:setup         # new database kitchen_test, PostgREST, auth stand-in, writes .env.local
npm run build && npx next start -p 3000 &
npx playwright install chromium
PGDATABASE=kitchen_test npm run test:e2e
```

`setup.sh` overwrites `.env.local` — move your own one away first, and don't commit the test one.

## Files

| File | What it is |
| --- | --- |
| `stub.sql` | Roles, `auth` and `storage` stand-ins that `supabase/schema.sql` expects |
| `seed.sql` | Test owner login: `owner@test.com` / `secret123` |
| `gateway.js` | `/rest/v1` → PostgREST, `/auth/v1` password sign-in with test JWTs |
| `keys.js` | Writes `.env.local` with test anon / service-role keys |
| `*.test.js` | The tests, run in name order by `run.sh` |

## Adding a test

Copy an existing `NN-name.test.js`, use `sql`, `check`, `login` and `finish` from `lib.js`.
Each test should set up the data it needs (the sample menu from `schema.sql` is always there).
