# How the GitHub checks are dealt to runners

The checks (`.github/workflows/ci.yml`) run the same tests as `npm test`, `npm run test:browser:app` and
`npm run test:browser:live`, on many runners at once. A change waits for the slowest runner, not for the sum.
The npm scripts are unchanged: run them on your own machine as before.

| File | What it does |
|---|---|
| `plan.mjs` | Deals every test to exactly one runner, longest first to the least loaded. Nothing is listed by hand: unit shards come from `test/*.test.mjs`, live parts from the `test:browser:live` script in `package.json`, app parts from the stages of `test/browser.mjs`. |
| `durations.json` | Measured seconds on a GitHub runner. They only decide which runner gets what. A test with no time still runs once. |
| `unit-shard.mjs` | Runs one shard of the unit tests and records what ran. |
| `live-part.mjs` | Runs one part of the live browser scripts, one after another, stopping at the first failure. |
| `file-times.mjs` | The reporter that times each unit test file. |
| `verify.mjs` | Runs in the `validate` job: the runners together must have run every test file, live script, browser stage and UI check once, and passed. |
| `measure.mjs` | Refreshes `durations.json` from a run's records. |

The plan itself is tested in `test/ci-plan.test.mjs`.

**Re-run failed jobs** works: the records of both attempts are kept, each says which attempt wrote it, and `verify.mjs`
judges every runner by its newest one. A runner that passed the first time is not run again and keeps its first record.

## Run one runner's share here

```bash
node test/ci/unit-shard.mjs 3/8                      # unit shard 3
POCKET_BROWSER_PART=2/4 node test/browser.mjs        # app browser part 2
node test/ci/live-part.mjs 1/4                       # live browser part 1
```

## When you add a test

- **A unit test file or a live script**: nothing to do. It is in the plan as soon as it exists (a live script: as
  soon as `test:browser:live` names it).
- **A stage in `test/browser.mjs`**: wrap it in `stage('<name>', …)` and add the name to `APP_STAGES` in `plan.mjs`.
  The run fails until both agree. A part runs its stages on the fixture as it starts, so a stage must not count on
  what an earlier stage left behind. If it has to, name the earlier stage in `APP_AFTER` and they stay together.
- **A check in `test/ui-regressions.mjs`**: nothing to do. It runs in the slice it falls in. The slices begin at the
  checks named in `UI_SLICES`; the first check of a slice must work on a freshly opened page.
- **Two unit test files on the same fixed port** are kept in different shards. `npm test` runs them together, so
  give a new file its own port all the same.

## Refresh the times

After the tests have changed a good deal, or a shard runs long:

```bash
gh run download <run id> --pattern 'pocket-ci-*' --dir /tmp/pocket-ci-run
node test/ci/measure.mjs /tmp/pocket-ci-run
```

Commit the new `durations.json`. The deal changes with it, so stages and files move between runners.
