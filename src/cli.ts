#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import type { Browser } from 'playwright';
import { CannotRun } from './build.js';
import { compare } from './compare.js';
import { FALLBACKS, formatComparison, formatLink, formatWalkSummary } from './format.js';
import type { Fallback } from './types.js';
import { walk } from './walk.js';

const HELP = `Usage: pao-dormido <old build> <new build> [options]

Opens the old build in a browser, deploys the new build under the open tab,
clicks through the links and reports what breaks.

Options:
      --static             only compare the files, without a browser
      --keep <folder>      old files in this folder stay on the server (can be repeated)
      --fallback <mode>    what the server sends for a missing path:
                             index   index.html, for any path
                             routes  index.html for pages, 404 for files
                             404     404.html or a plain 404
                           (default: 404 if the build has a 404.html or several pages, else index)
      --base <path>        path the site is served under (default: read from the build)
      --start <path>       page the tab is opened on (default: /)
      --max-links <n>      stop after this many links (default: 20)
      --timeout <ms>       longest wait for a page to calm down (default: 8000)
      --channel <name>     use an installed browser, such as chrome or msedge
      --json               print the report as JSON
  -h, --help               show this help
  -v, --version            show the version

Exit codes: 0 nothing breaks, 1 something breaks, 2 the check could not run.`;

class UsageError extends Error {}

function readArgs() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        static: { type: 'boolean', default: false },
        keep: { type: 'string', multiple: true },
        fallback: { type: 'string', default: 'auto' },
        base: { type: 'string' },
        start: { type: 'string' },
        'max-links': { type: 'string', default: '20' },
        timeout: { type: 'string', default: '8000' },
        channel: { type: 'string' },
        json: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' },
      },
    });
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
}

function wholeNumber(name: string, value: string): number {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) throw new UsageError(`--${name} must be a whole number of 1 or more`);
  return number;
}

async function launch(channel: string | undefined): Promise<Browser> {
  const playwright = await import('playwright').catch(() => {
    throw new CannotRun('playwright is not installed. Run: npm install --save-dev playwright (or use --static)');
  });
  if (channel) return playwright.chromium.launch({ channel });
  try {
    return await playwright.chromium.launch();
  } catch (error) {
    if (!/Executable doesn't exist/i.test(String(error))) throw error;
    for (const installed of ['chrome', 'msedge']) {
      const browser = await playwright.chromium.launch({ channel: installed }).catch(() => null);
      if (browser) return browser;
    }
    throw new CannotRun('no browser found. Run: npx playwright install chromium (or use --static)');
  }
}

async function main(): Promise<number> {
  const { values, positionals } = readArgs();
  if (values.help) {
    console.log(HELP);
    return 0;
  }
  if (values.version) {
    const manifest = readFileSync(new URL('../package.json', import.meta.url), 'utf8');
    console.log((JSON.parse(manifest) as { version: string }).version);
    return 0;
  }
  const [oldDir, newDir] = positionals;
  if (!oldDir || !newDir || positionals.length !== 2) throw new UsageError('give two folders: the old build and the new build');
  if (!['auto', 'index', 'routes', '404'].includes(values.fallback)) {
    throw new UsageError(`--fallback must be index, routes or 404, got "${values.fallback}"`);
  }
  const maxLinks = wholeNumber('max-links', values['max-links']);
  const timeout = wholeNumber('timeout', values.timeout);

  const comparison = compare(oldDir, newDir, { keep: values.keep });
  if (values.static || comparison.identical) {
    if (values.json) console.log(JSON.stringify({ comparison }, null, 2));
    else process.stdout.write(formatComparison(comparison));
    return comparison.onDemand.length > 0 ? 1 : 0;
  }

  const browser = await launch(values.channel);
  try {
    const report = await walk(browser, oldDir, newDir, {
      keep: values.keep, base: values.base, start: values.start, maxLinks, timeout,
      fallback: values.fallback as Fallback | 'auto',
      onResult: (link) => {
        if (!values.json) process.stdout.write(formatLink(link));
      },
    });
    if (values.json) console.log(JSON.stringify(report, null, 2));
    else {
      process.stdout.write(formatWalkSummary(report));
      console.log(`Server: ${FALLBACKS[report.fallback]} (--fallback ${report.fallback})`);
    }
    return report.links.some((link) => link.outcome === 'breaks') ? 1 : 0;
  } finally {
    await browser.close();
  }
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(`pao-dormido: ${error instanceof Error ? error.message : String(error)}`);
  if (error instanceof UsageError) console.error('Run "pao-dormido --help" for the options.');
  process.exitCode = 2;
}
