# Contributing

You need Node.js 22 or later.

```sh
npm install
npm test
npm run typecheck
```

The tests build small Vite apps and open them in the Edge (Windows) or Chrome (macOS, Linux) you already have. Set `PAO_DORMIDO_CHANNEL` to use another installed browser, or `CI=1` after `npx playwright install chromium` to use Playwright's own Chromium.

- `src/compare.ts` reads both folders and works out what an open tab may still ask for.
- `src/server.ts` serves the old build, then the new one, and records every request.
- `src/walk.ts` clicks each link before and after the deploy. `judge` decides what counts as broken.
- `src/in-page.ts` runs inside the page. Each function there must be self-contained.

For a bug, the two smallest folders that show it are the most useful thing to send. A fix should come with a test that fails without it.
