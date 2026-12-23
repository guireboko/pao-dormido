# pao-dormido

**Test what a deploy does to the tabs that are already open.**

Someone has your site open. You deploy. Their next click asks for a file from the old build, such as `assets/Login-DHipCf2E.js`, and the server no longer has it. The console says `Failed to fetch dynamically imported module` or `ChunkLoadError`. On screen, often nothing happens at all.

Your tests do not see this, because a fresh page always gets files from one build. The bug only exists between two.

pao-dormido takes the old build and the new build. It opens the old one in a real browser, swaps in the new one under the open tab, clicks the links, and tells you what broke.

*Pão dormido* is Portuguese for day-old bread. Literally, "bread that slept".

This is a young project, at its first version.

## Quick start

Needs Node.js 22 or later. Not on npm yet. Install the packaged release from GitHub:

```sh
npm install --save-dev https://github.com/guireboko/pao-dormido/releases/download/v0.1.0/pao-dormido-0.1.0.tgz playwright
npx pao-dormido dist-old dist-new
```

`dist-old` and `dist-new` are the folders you upload to your host, built from two versions of your code. To get them from git:

```sh
npm run build && mv dist dist-new
git switch --detach HEAD~1
npm ci && npm run build && mv dist dist-old
git switch -
```

It uses Playwright's Chromium, or the Chrome or Edge you already have when that is missing.

## Example

This is the output for two commits of [vue3-realworld-example-app](https://github.com/mutoe/vue3-realworld-example-app) (`689960d` and `4125239`), a Vite app with lazy routes, with `--max-links 3`:

```text
  BREAKS  /#/login  (from /#/)
          the click does nothing
          script assets/Login-DHipCf2E.js is gone, the server sent an HTML page (200)
          a reload fixes it
  BREAKS  /#/register  (from /#/)
          the click does nothing
          script assets/Register-JFF-1E7i.js is gone, the server sent an HTML page (200)
          a reload fixes it
  BREAKS  /#/profile/sarahchen  (from /#/)
          the click does nothing
          script assets/Profile-CVLQoK7B.js is gone, the server sent an HTML page (200)
          script assets/use-profile-CrYXi-yV.js is gone, the server sent an HTML page (200)
          a reload fixes it

3 links: 0 ok, 3 broken
23 more links were found and not tried (--max-links)
6 on-demand files are gone, but no click asked for them (--static lists all)
Server: index.html with status 200, for any missing path (--fallback index)
```

With `--keep assets`, which leaves the old files on the server, the same three links pass.

## How it decides

Every link is clicked twice, each time in a new tab: once with the old build on the server, and once with the new build swapped in just before the click. The first click shows what should happen, so an error your site already had is not blamed on the deploy.

| Result | |
| --- | --- |
| `ok` | The click shows the same thing as before the deploy, or loads a page of the new build |
| `ok`, loads the new build by itself | The old code could not go on, and loaded the new build without help |
| `gone` | A normal link to a page the new build does not have. It is listed, but does not fail the run. Add a redirect if people still go there |
| `BREAKS` | A file is missing and the page shows it, the click does nothing, the page is blank, a new uncaught error, or an endless reload |
| `????` | The link could not be tested, with the reason |

For a broken link it also reloads the page and says whether that helps.

## Without a browser

```sh
npx pao-dormido dist-old dist-new --static
```

This only reads the two folders. It lists the files that are gone and that an open tab may still ask for: lazy chunks, what they import, their styles, fonts and images. It leaves out what was already loaded with the page. It is fast and covers code that no link reaches, but it does not know whether your app recovers by itself. Playwright is not needed.

## What to do about it

- **Keep the old files.** Upload the new build without deleting the old assets, and clean up after some weeks. Test it with `--keep assets`, or pass a new folder that already has both.
- **Or reload.** Vite fires [`vite:preloadError`](https://vite.dev/guide/build#load-error-handling), and many routers have an error hook. Run pao-dormido again to see that it works.
- **Answer 404 for missing files.** Many hosts send `index.html` for any missing path, scripts included, which hides the problem from your logs.

## Options

| Option | |
| --- | --- |
| `--static` | Compare the files only |
| `--keep <folder>` | Old files in this folder stay on the server. Can be repeated. `--keep .` keeps them all |
| `--fallback <mode>` | What the server sends for a missing path. `index`: index.html for any path. `routes`: index.html for pages, 404 for files. `404`: your 404.html or a plain 404. The default is `index` for a build with a single HTML file, and `404` otherwise. Set it to what your host does |
| `--base <path>` | Path the site is served under. Read from the build by default |
| `--start <path>` | Page the tab is opened on (default `/`) |
| `--max-links <n>` | Stop after this many links (default 20) |
| `--timeout <ms>` | Longest wait for a page to calm down (default 8000) |
| `--channel <name>` | An installed browser, such as `chrome` or `msedge` |
| `--json` | Print JSON |

Exit codes: `0` nothing breaks, `1` something breaks, `2` the check could not run. A site without links to click is a `2`, not a pass.

## In CI

On a pull request, build the base branch and the change, and compare them:

```yaml
- uses: actions/checkout@v4
  with:
    fetch-depth: 0
- run: npm ci && npm run build && mv dist /tmp/new
- run: git checkout ${{ github.event.pull_request.base.sha }}
- run: npm ci && npm run build && mv dist /tmp/old
- run: git checkout ${{ github.sha }} && npm ci
- run: npx playwright install --with-deps chromium
- run: npx pao-dormido /tmp/old /tmp/new
```

If your host keeps old files, add `--keep` with the folder it keeps. Without it, or code that recovers, most changes to an app with lazy chunks will fail.

## In your own tests

The CLI only follows links. For a dialog, a form or a page behind a login, use the server in a Playwright test:

```ts
import { test, expect } from '@playwright/test';
import { serveDeploy } from 'pao-dormido';

test('the settings dialog opens after a deploy', async ({ page }) => {
  const site = await serveDeploy('dist-old', 'dist-new', { keep: ['assets'] });
  await page.goto(site.url);
  site.deploy();
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await site.close();
});
```

`site.requests` has every request since the deploy, with `missing` and `inOld`. `walk(browser, oldDir, newDir, options)` and `compare(oldDir, newDir, options)` return the same data as the CLI.

## What it does not catch

- **Static output only.** It needs folders with HTML files. It does not run a server-rendered app.
- **Your API.** Requests to other origins go out as they do in the browser. A changed API answer is not simulated.
- **Host rules.** `_redirects`, `_headers`, rewrites and CDN caches are ignored. Files are served with `Cache-Control: no-cache`.
- **One click deep.** Each link is tried from a tab that just opened. Buttons, forms and hover menus are not used.
- **One page per address.** Links that differ only in the query string count as one, and links that open a new tab are skipped.
- **Pages that change by themselves.** A clock or random content can make a harmless missing script look like a broken page.
- **`--static` reads names, not code.** A file name put together in an unusual way ends up under "no mention found".
- **Chromium only.**

It takes a few seconds per link.

## Related tools

- [AssetCarry](https://github.com/terryuuang/assetcarry) is the closest. It lists asset files that would disappear, builds a folder with the old and new assets together, and checks a preview site over HTTP. Use it to do the fix. pao-dormido shows what the person in the old tab sees, in a browser, and whether the app recovers.
- [Deploy Drift Check](https://github.com/nima000006/deploy-drift-check) is a small demo of the same idea as a browser test, on its own sample app.

These handle the problem in a running site:

- [chunk-reload](https://github.com/jeeem/chunk-reload) reloads the tab once when a chunk is missing.
- [react-clear-browser-cache](https://github.com/devmaxxx/react-clear-browser-cache) notices a new React build and reloads or asks.
- [Nuxt Skew Protection](https://github.com/harlan-zw/nuxt-skew-protection) keeps old files and tells users about updates, for Nuxt.
- Some hosts, such as [Netlify](https://www.netlify.com/changelog/skew-protection/) and [AWS Amplify](https://docs.aws.amazon.com/amplify/latest/userguide/skew-protection.html), have skew protection of their own.

## License

[MIT](LICENSE). Built with AI assistance.
