# Notes for agents working in this repository

## Cursor Cloud specific instructions

### Testing evidence

- Do not record the screen or take screenshots just to have a record. Test output is enough evidence.
- Open a page in a browser, record or take a screenshot only when it is needed to build or check the thing itself: page code that no test runs, a layout that has to be read by eye, or an image that is itself the deliverable.

### Running the event tests

From `services/api`, with the repository's own binaries (not `npx`):

```
../../node_modules/.bin/tsx --test tests/event*.test.ts tests/btc*.test.ts tests/sports*.test.ts tests/onchain*.test.ts
```

This is the same set the `event-tests.yml` workflow runs.
