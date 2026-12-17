# Budget Up test environment

A copy of the app just for testing. It has its own database, fake users and a fake email inbox.
It can't touch the live app, real data or real email.

Run everything from this folder (`cd test-env`).

| Command | What it does |
|---|---|
| `npm test` | Runs all the tests on an empty private database (about 2 minutes) |
| `npm start` | Runs the test copy at http://127.0.0.1:8788 so you can click around |
| `npm run seed` | With `npm start` running: wipes the test copy and fills it with fake users |
| `npm run sync` | Copies the latest real app into `app/` |

## Fake users

They all use the password in `scripts/seed.mjs`.

| Username | What they're for |
|---|---|
| `dana` | Up to 14 months of history (from January 2026), a monthly default, two budgets |
| `yossi` | Shares Dana's main budget; Hebrew name |
| `newbie` | Brand new, nothing entered |
| `nomaaser` | Maaser turned off |
| `awkward` | HTML and Hebrew in the name, a huge amount |
| `removed` | Was removed from the only budget they had |

## The rule: the code adapts to the tests

**Never change a test to make it pass. If an old test fails after a change, the change broke something: fix the code.**

A test may change only when Eli decides the app should behave differently, and that is agreed first.

After every change, run `npm test`. The line `fail 0` means nothing old was spoiled.

## What is tested

| File in `tests/` | What it protects |
|---|---|
| `screen-login` | On screen: sign up, log in, too many wrong passwords, password reset from the email, no internet |
| `screen-entries` | On screen: add, edit, delete, search, the X button, double clicks, slow internet, phone sizes |
| `screen-pages` | On screen: View, categories, defaults, maaser and its %, account, help |
| `screen-sharing` | On screen, with several people: invites, editing the same entry at once, two budgets, removing someone |
| `together` | 30 people in one budget, and people saving at the same instant |
| `calculations` | Maaser and totals, against hand-worked answers and hundreds of made-up entries |
| `accounts`, `login`, `sharing`, `money`, `email` | The rules on the server: who may do what, what is refused, what is emailed |

The `screen-` tests use a hidden Microsoft Edge or Google Chrome with real clicks. Run one file or test by name with
`npm test -- --test-name-pattern="maaser"`.

## Adding tests

Every new feature or fixed bug gets a test. For the screen, copy one in `tests/screen-entries.test.mjs`: `open('dana')` gives you
someone logged in, then `p.click(...)`, `p.fill(...)` and `p.see(...)`. Helpers are in `tests/ui.mjs` and `tests/helpers.mjs`.
Check that the new test fails without the fix.
Put one plain line above every test (`// ...`) saying what it checks, like the ones already there.

## Finding and fixing a bug

1. `npm run sync`, so you test the latest app.
2. Write a test in `tests/` that shows the bug. It should fail.
3. Fix it in `app/` and run `npm test` until it passes.
4. Copy the fix into the real app, then `npm run sync -- --force`.

`sync` won't overwrite edits you made in `app/` unless you add `--force`.

## Test tools

Available only in the test copy (see `test-worker.js`):

- http://127.0.0.1:8788/__test/inbox - the fake inbox: see every email, including password reset codes
- `GET /__test/outbox` - the same emails as raw data
- `POST /__test/clock` `{"at":"2027-01-01T05:00:00Z"}` - move the clock; `{}` puts it back
- `POST /__test/cron` - run the daily job (defaults and summary emails) now
- `POST /__test/email-failure` `{"on":true}` - make sending fail
- `POST /__test/sql` `{"sql":"SELECT * FROM users"}` - look in the database
- `POST /__test/reset` - empty everything
