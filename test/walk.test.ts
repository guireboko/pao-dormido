import { join } from 'node:path';
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { CannotRun, type LinkResult, walk, type WalkOptions } from '../src/index.js';
import { app, type Files, openBrowser, tempFolder, viteBuild, write } from './sites.js';

const temp = tempFolder();
let browser: Browser;
let vite: { old: string; next: string; recoverOld: string; recoverNext: string };
let folders = 0;

beforeAll(async () => {
  browser = await openBrowser();
  vite = {
    old: await viteBuild(join(temp.path, 'a'), app('one')),
    next: await viteBuild(join(temp.path, 'b'), app('two')),
    recoverOld: await viteBuild(join(temp.path, 'c'), app('one', { recover: true })),
    recoverNext: await viteBuild(join(temp.path, 'd'), app('two', { recover: true })),
  };
});

afterAll(async () => {
  await browser?.close();
  temp.remove();
});

const folder = (files: Files): string => write(join(temp.path, `site-${folders++}`), files);
const html = (body: string): string => `<!doctype html><title>t</title><body>${body}`;

async function run(before: string, after: string, options: WalkOptions = {}): Promise<Record<string, LinkResult>> {
  const report = await walk(browser, before, after, options);
  return Object.fromEntries(report.links.map((link) => [link.to, link]));
}

describe('a Vite app', () => {
  test('breaks on lazy pages and not on the page in the main bundle', async () => {
    const report = await walk(browser, vite.old, vite.next);
    const links = Object.fromEntries(report.links.map((link) => [link.to, link]));
    expect(Object.fromEntries(report.links.map((link) => [link.to, link.outcome]))).toEqual({
      '/help': 'works', '/about': 'breaks', '/settings': 'breaks', '/charts': 'breaks',
    });
    expect(links['/about']).toMatchObject({ reloadFixes: true, missing: [{ kind: 'script', status: 200, gotHtml: true }] });
    expect(links['/about']!.missing[0]!.file).toMatch(/^assets\/about-.+\.js$/);
    expect(links['/about']!.errors.join()).toMatch(/dynamically imported module/);
    expect(report.notReached).toEqual([]);
  });

  test('passes when the old assets stay on the server', async () => {
    const links = await run(vite.old, vite.next, { keep: ['./assets/'] });
    expect(Object.values(links).map((link) => link.outcome)).toEqual(['works', 'works', 'works', 'works']);
  });

  test('passes when the app reloads itself', async () => {
    const links = await run(vite.recoverOld, vite.recoverNext);
    expect(links['/about']!.outcome).toBe('recovered');
    expect(links['/help']!.outcome).toBe('works');
  });

  test('breaks when the app reloads itself but the host answers 404 for its routes', async () => {
    const links = await run(vite.recoverOld, vite.recoverNext, { fallback: '404' });
    expect(links['/about']).toMatchObject({ outcome: 'breaks', reloadFixes: false });
    expect(links['/about']!.reasons.join()).toMatch(/answers 404/);
  });

  test('--fallback routes answers 404 for the file and still opens the route', async () => {
    const links = await run(vite.old, vite.next, { fallback: 'routes', maxLinks: 2 });
    expect(links['/about']).toMatchObject({ outcome: 'breaks', reloadFixes: true, missing: [{ status: 404, gotHtml: false }] });
  });

  test('works under a base path, read from the build', async () => {
    const config = { base: '/docs/' };
    const fix = (files: Files): Files => ({
      ...files,
      'main.js': files['main.js']!.replaceAll('href="/', 'href="/docs/').replace('location.pathname', "location.pathname.replace('/docs', '')"),
    });
    const before = await viteBuild(join(temp.path, 'e'), fix(app('one')), config);
    const after = await viteBuild(join(temp.path, 'f'), fix(app('two')), config);
    const report = await walk(browser, before, after);
    expect(report.base).toBe('/docs/');
    expect(report.links.map((link) => `${link.to} ${link.outcome}`)).toEqual([
      '/docs/help works', '/docs/about breaks', '/docs/settings breaks', '/docs/charts breaks',
    ]);
  });

  test('says how many links it left out', async () => {
    const report = await walk(browser, vite.old, vite.next, { maxLinks: 1 });
    expect(report.links).toHaveLength(1);
    expect(report.notTried).toBe(3);
    expect(report.notReached).toHaveLength(3);
  });
});

describe('a site of plain pages', () => {
  test('page loads pass, removed pages are listed apart', async () => {
    const before = folder({
      'index.html': html('<a href="/a/">a</a> <a href="/b.html">b</a> <a href="/dead/">dead</a>'),
      'a/index.html': html('A'), 'b.html': html('B'),
    });
    const after = folder({ 'index.html': html('new'), 'a/index.html': html('A new') });
    const links = await run(before, after);
    expect(links['/a/']!.outcome).toBe('page-load');
    expect(links['/b.html']!.outcome).toBe('page-gone');
    expect(links['/dead/']!.outcome).toBe('untested');
  });
});

/** An app where the click runs `code`. */
const clicker = (code: string, extra: Files = {}): Files => ({
  'index.html': html(`<a href="/x">x</a><p id="out">home</p><script>
    document.querySelector('a').onclick = async (event) => { event.preventDefault(); ${code} };
  </script>`),
  ...extra,
});
const PUSH = "history.pushState(null, '', '/x');";

describe('other ways to break', () => {
  test('a stylesheet that is gone, even when the text is the same', async () => {
    const code = `${PUSH} out.textContent = 'x'; document.head.insertAdjacentHTML('beforeend', '<link rel=stylesheet href=/x-1.css>');`;
    const links = await run(folder(clicker(code, { 'x-1.css': 'p{color:red}' })), folder(clicker(code)));
    expect(links['/x']).toMatchObject({ outcome: 'breaks', missing: [{ file: 'x-1.css', kind: 'style' }] });
  });

  test('a data file that changed shape', async () => {
    const code = `const data = await (await fetch('/data.json')).json(); ${PUSH} out.textContent = data.user.name;`;
    const before = folder(clicker(code, { 'data.json': '{"user":{"name":"Ana"}}' }));
    const after = folder(clicker('', { 'data.json': '{"name":"Ana"}' }));
    const links = await run(before, after);
    expect(links['/x']).toMatchObject({ outcome: 'breaks', missing: [], reloadFixes: true });
    expect(links['/x']!.errors.join()).toMatch(/undefined/);
  });

  test('a blank page', async () => {
    const code = `${PUSH} document.body.innerHTML = ''; document.body.innerHTML = (await import('/x-1.js')).default;`;
    const links = await run(folder(clicker(code, { 'x-1.js': 'export default "x"' })), folder(clicker(code)));
    expect(links['/x']!.reasons).toContain('the page is blank');
  });

  test('a page that reloads for ever', async () => {
    const code = `${PUSH} import('/x-1.js').catch(() => location.reload());`;
    const loop = "<script>if (location.pathname === '/x') location.reload()</script>";
    const before = folder(clicker(code, { 'x-1.js': '' }));
    const links = await run(before, folder({ 'index.html': html(`home${loop}`) }), { timeout: 2500 });
    expect(links['/x']).toMatchObject({ outcome: 'breaks', reloadFixes: false });
    expect(links['/x']!.reasons).toContain('the page keeps reloading itself');
  });
});

describe('no false alarms', () => {
  test('a failed prefetch that changes nothing', async () => {
    const code = `${PUSH} out.textContent = 'x'; import('/later-1.js').catch(() => {});`;
    const links = await run(folder(clicker(code, { 'later-1.js': '' })), folder(clicker(code)));
    expect(links['/x']!.outcome).toBe('works');
  });

  test('a prefetch hint for another page, as Docusaurus adds', async () => {
    const code = `${PUSH} out.textContent = 'x'; document.head.insertAdjacentHTML('beforeend', '<link rel=prefetch href=/later-1.js><link rel=prefetch href=/later-1.css>');`;
    const links = await run(folder(clicker(code, { 'later-1.js': '', 'later-1.css': '' })), folder(clicker(code)));
    expect(links['/x']).toMatchObject({ outcome: 'works', missing: [{ kind: 'prefetch' }, { kind: 'prefetch' }] });
  });

  test('an error that was there before the deploy', async () => {
    const code = `${PUSH} out.textContent = 'x'; throw new Error('old bug');`;
    const links = await run(folder(clicker(code)), folder(clicker(`${code} //`)));
    expect(links['/x']!.outcome).toBe('works');
  });

  test('a service worker that stored the old files', async () => {
    const sw = "oninstall = (e) => e.waitUntil(caches.open('v').then((c) => c.addAll(['/x-1.js']))); onactivate = (e) => e.waitUntil(clients.claim()); onfetch = (e) => e.respondWith(caches.match(e.request).then((r) => r || fetch(e.request)));";
    const code = `${PUSH} out.textContent = (await import('/x-1.js')).default;`;
    const files = clicker(code, { 'x-1.js': 'export default "x"', 'sw.js': sw });
    files['index.html'] += "<script>navigator.serviceWorker.register('/sw.js')</script>";
    const links = await run(folder(files), folder(clicker(code)));
    expect(links['/x']!.outcome).toBe('works');
  });
});

describe('nothing examined is an error', () => {
  const home = { 'index.html': html('no links') };
  test.each([
    ['no links', home, { 'index.html': html('new') }, {}, /no links to follow/],
    ['a blank old build', { 'index.html': html('') }, home, {}, /blank page/],
    ['a start page that does not exist', { ...home, 'a.html': html('a') }, home, { start: '/nope' }, /no page at/],
    ['only dead links', { ...home, 'index.html': html('<a href="/x">x</a>'), '404.html': html('404') }, home, {}, /none of the 1 links/],
    ['a wrong base', { 'index.html': html('<script src="/app/main.js"></script>hi'), 'main.js': '' }, home, { base: '/' }, /Check --base/],
  ] as [string, Files, Files, WalkOptions, RegExp][])('%s', async (_name, before, after, options, message) => {
    const attempt = walk(browser, folder(before), folder(after), options);
    await expect(attempt).rejects.toThrow(message);
    await expect(attempt).rejects.toBeInstanceOf(CannotRun);
  });
});
