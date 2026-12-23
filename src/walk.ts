import type { Browser, Page } from 'playwright';
import { CannotRun, cleanKeep, readPair } from './build.js';
import { compareBuilds } from './compare.js';
import { findLinks, type FoundLink, look, markLink, waitForServiceWorker } from './in-page.js';
import { type DeployServer, serveBuilds, type ServedRequest } from './server.js';
import type { LinkResult, MissingFile, WalkOptions, WalkReport } from './types.js';

const QUIET = 400;
const LOOP = 4;

interface Target extends FoundLink {
  from: string;
}

interface Visit {
  url: string;
  text: string;
  blank: boolean;
  /** Uncaught errors of the document that is on screen now. */
  errors: string[];
  /** Every uncaught error, from the moment the tab was opened. */
  allErrors: string[];
  requests: ServedRequest[];
  links: FoundLink[];
}

/** Watches what a tab loads and throws. */
class Tab {
  private readonly pending = new Set<unknown>();
  private lastChange = Date.now();
  private leaving = false;
  errors: string[] = [];
  allErrors: string[] = [];

  constructor(readonly page: Page, private readonly timeout: number) {
    page.on('request', (request) => {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
        this.leaving = true;
        this.pending.clear();
      }
      if (request.resourceType() !== 'eventsource') this.pending.add(request);
      this.lastChange = Date.now();
    });
    // The old document can still throw until the new one takes its place. pushState also gets here.
    page.on('framenavigated', (frame) => {
      if (frame !== page.mainFrame() || !this.leaving) return;
      this.leaving = false;
      this.errors = [];
    });
    const done = (request: unknown): void => {
      this.pending.delete(request);
      this.lastChange = Date.now();
    };
    page.on('requestfinished', done);
    page.on('requestfailed', done);
    page.on('pageerror', (error) => {
      const message = (error.message || String(error)).split('\n')[0]!;
      this.errors.push(message);
      this.allErrors.push(message);
    });
    page.on('dialog', (dialog) => void dialog.accept().catch(() => {}));
  }

  /** Waits until nothing loads and the text stops changing. */
  async settle(): Promise<void> {
    const end = Date.now() + this.timeout;
    this.lastChange = Date.now();
    let text: string | null = null;
    while (Date.now() < end) {
      await new Promise((done) => setTimeout(done, 100));
      const now = await this.look().catch(() => null);
      if (now === null || now.text !== text) {
        text = now?.text ?? null;
        this.lastChange = Date.now();
      } else if (this.pending.size === 0 && Date.now() - this.lastChange >= QUIET) return;
    }
  }

  look() {
    return this.page.evaluate(look);
  }
}

async function click(page: Page, href: string): Promise<boolean> {
  if (!(await page.evaluate(markLink, href))) return false;
  const link = page.locator('[data-pao-dormido]').first();
  // A link in a closed menu or under a cookie banner still has to be tried.
  await link.click({ timeout: 1500, noWaitAfter: true }).catch(() => link.evaluate((element: HTMLElement) => element.click()).catch(() => {}));
  return true;
}

const documents = (requests: ServedRequest[]): ServedRequest[] => requests.filter((request) => request.kind === 'document');

/** What was asked for after the page on screen was loaded. */
function sinceLoad(requests: ServedRequest[]): ServedRequest[] {
  return requests.slice(requests.findLastIndex((request) => request.kind === 'document') + 1);
}

function missingFiles(requests: ServedRequest[]): MissingFile[] {
  const files = new Map<string, MissingFile>();
  for (const { missing, inOld, file, kind, status, gotHtml } of requests) {
    if (!missing || !inOld || file === null || kind === 'document') continue;
    const known = files.get(file);
    if (!known || ['fetch', 'prefetch'].includes(known.kind)) files.set(file, { file, kind: kind === 'empty' ? 'fetch' : kind, status, gotHtml });
  }
  return [...files.values()];
}

/** Compares the click in the stale tab with the same click before the deploy. */
function judge(target: Target, normal: Visit, stale: Visit): LinkResult {
  const loads = documents(stale.requests);
  const loaded = loads.length > 0;
  const normalLoad = documents(normal.requests).length > 0;
  const missing = missingFiles(sinceLoad(stale.requests));
  const errors = [...new Set(stale.errors.filter((error) => !normal.allErrors.includes(error)))];
  const sameUrl = stale.url === normal.url;
  const same = sameUrl && stale.text === normal.text;
  const last = loads.at(-1);
  const reasons: string[] = [];

  if (last?.missing && !last.gotApp && normalLoad) {
    return { to: target.key, from: target.from, outcome: 'page-gone', reasons, missing: [], errors: [] };
  }
  if (loads.length > LOOP) reasons.push('the page keeps reloading itself');
  if (last?.missing && !last.gotApp) reasons.push('the app reloaded, but the server answers 404 for this address');
  if (stale.blank && !normal.blank) reasons.push('the page is blank');
  if (!loaded && !sameUrl) {
    reasons.push(stale.url === target.from ? 'the click does nothing' : `the tab ends on ${stale.url} instead of ${normal.url}`);
  }
  // Code that is gone but changes nothing on screen was fetched ahead of time, for another page.
  const early = (file: MissingFile): boolean => ['script', 'prefetch'].includes(file.kind) || /\.[cm]?js$/i.test(file.file);
  const harmful = missing.filter((file) => !same || !early(file));
  if (reasons.length === 0 && harmful.length > 0) {
    reasons.push(same ? 'the page opens with files missing' : 'the page does not show what it showed before the deploy');
  }
  if (reasons.length === 0 && errors.length > 0) reasons.push('the page throws an error it did not throw before the deploy');

  const outcome = reasons.length > 0 ? 'breaks' : !loaded ? 'works' : normalLoad ? 'page-load' : 'recovered';
  return { to: target.key, from: target.from, outcome, reasons, missing, errors };
}

class Walker {
  constructor(
    private readonly browser: Browser,
    private readonly server: DeployServer,
    private readonly timeout: number,
  ) {}

  /** Opens the old build in a new tab, clicks one link, and says what happened. */
  async visit<T>(from: string, link: FoundLink | null, deploy: boolean, use: (visit: Visit, tab: Tab) => Promise<T>): Promise<T | null> {
    this.server.rollback();
    const context = await this.browser.newContext({ viewport: { width: 1280, height: 800 } });
    try {
      const tab = new Tab(await context.newPage(), this.timeout);
      await tab.page.goto(new URL(from, this.server.url).href, { waitUntil: 'load' });
      await tab.settle();
      await tab.page.evaluate(waitForServiceWorker, this.timeout).catch(() => {});
      if (link) {
        if (deploy) this.server.deploy();
        else this.server.requests = [];
        tab.errors = [];
        if (!(await click(tab.page, link.href))) return null;
        await tab.settle();
      }
      return await use(await this.record(tab), tab);
    } finally {
      await context.close();
    }
  }

  private async record(tab: Tab): Promise<Visit> {
    // A page that never stops reloading cannot be read. The requests still tell.
    let seen = { url: new URL(tab.page.url()).pathname, text: '', blank: false };
    let links: FoundLink[] = [];
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        seen = await tab.look();
        links = await tab.page.evaluate(findLinks, this.server.base);
        break;
      } catch {
        await new Promise((done) => setTimeout(done, 300));
      }
    }
    return { ...seen, links, errors: [...tab.errors], allErrors: [...tab.allErrors], requests: [...this.server.requests] };
  }

  async tryStale(target: Target, normal: Visit): Promise<LinkResult | null> {
    return this.visit(target.from, target, true, async (stale, tab) => {
      const result = judge(target, normal, stale);
      if (result.outcome === 'breaks') result.reloadFixes = await this.reloadFixes(tab, normal);
      return result;
    });
  }

  private async reloadFixes(tab: Tab, normal: Visit): Promise<boolean> {
    this.server.requests = [];
    try {
      await tab.page.reload({ waitUntil: 'load', timeout: this.timeout });
    } catch {
      return false;
    }
    await tab.settle();
    const now = await this.record(tab);
    const last = documents(now.requests).at(-1);
    return (
      !now.blank &&
      documents(now.requests).length <= LOOP &&
      !(last?.missing && !last.gotApp) &&
      missingFiles(now.requests).length === 0 &&
      now.errors.every((error) => normal.allErrors.includes(error))
    );
  }
}

/** Opens the old build, deploys the new one under the open tab, and clicks through the links. */
export async function walk(browser: Browser, oldDir: string, newDir: string, options: WalkOptions = {}): Promise<WalkReport> {
  const [before, after] = readPair(oldDir, newDir);
  const comparison = compareBuilds(before, after, cleanKeep(options.keep, before));
  const maxLinks = options.maxLinks ?? 20;
  const server = await serveBuilds(before, after, options);
  const report: WalkReport = {
    base: server.base, fallback: server.fallback, comparison, links: [], notTried: 0, notReached: [],
  };
  const asked = new Set<string>();
  try {
    const walker = new Walker(browser, server, options.timeout ?? 8000);
    const start = server.base + (options.start ?? '/').replace(/^\/+/, '');
    const queue: Target[] = [];
    const known = new Set([start]);
    const add = (links: FoundLink[], from: string): void => {
      for (const link of links) {
        if (known.has(link.key)) continue;
        known.add(link.key);
        queue.push({ ...link, from });
      }
    };

    await walker.visit(start, null, false, async (first) => {
      known.add(first.url);
      const page = documents(first.requests).at(-1);
      if (page?.missing && !page.gotApp) throw new CannotRun(`the old build has no page at ${start}. Check --base and --start`);
      // Only blame the base when the file is in the build. /_vercel/insights/script.js, say, never is.
      const names = new Set([...before.files].map((file) => file.split('/').at(-1)));
      const failed = first.requests.find((request) => request.missing && ['script', 'style'].includes(request.kind) && names.has(request.path.split('/').at(-1)));
      if (failed) throw new CannotRun(`the old build does not load at ${start}: it asks for ${failed.path}. Check --base`);
      if (first.blank) throw new CannotRun(`the old build shows a blank page at ${start}, before any deploy`);
      add(first.links, first.url);
    });
    if (queue.length === 0) {
      throw new CannotRun(`no links to follow at ${start}, so nothing was tested. Try another --start, or --static`);
    }

    for (let at = 0; at < queue.length; at++) {
      if (at === maxLinks) {
        report.notTried = queue.length - at;
        break;
      }
      const target = queue[at]!;
      const result = await test(target);
      report.links.push(result);
      options.onResult?.(result);
    }

    async function test(target: Target): Promise<LinkResult> {
      const untested = (reason: string): LinkResult => ({
        to: target.key, from: target.from, outcome: 'untested', reasons: [reason], missing: [], errors: [],
      });
      const normal = await walker.visit(target.from, target, false, async (visit) => visit);
      if (!normal) return untested('the link was not there when the page was opened again');
      const page = documents(normal.requests).at(-1);
      if (page?.missing && !page.gotApp) return untested('the old build has no such page either');
      if (normal.url === target.from) return untested('the link leads nowhere in the old build either');
      add(normal.links, normal.url);
      let result = await walker.tryStale(target, normal);
      // Without a missing file to blame, make sure that it was not a hiccup.
      if (result?.outcome === 'breaks' && result.missing.length === 0) result = await walker.tryStale(target, normal);
      if (!result) return untested('the link was not there when the page was opened again');
      for (const { file } of result.missing) asked.add(file);
      return result;
    }
  } finally {
    await server.close();
  }
  report.notReached = comparison.onDemand.map(({ file }) => file).filter((file) => !asked.has(file));
  if (report.links.every((link) => link.outcome === 'untested')) {
    throw new CannotRun(`none of the ${report.links.length} links could be tested. The first one, ${report.links[0]?.to}: ${report.links[0]?.reasons[0]}`);
  }
  return report;
}
