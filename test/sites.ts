import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { chromium, type Browser } from 'playwright';
import { build, type InlineConfig } from 'vite';

export type Files = Record<string, string>;

export function tempFolder(): { path: string; remove: () => void } {
  const path = mkdtempSync(join(tmpdir(), 'pao-dormido-'));
  return { path, remove: () => rmSync(path, { recursive: true, force: true }) };
}

export function write(folder: string, files: Files): string {
  for (const [name, content] of Object.entries(files)) {
    const file = join(folder, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  return folder;
}

export async function viteBuild(folder: string, files: Files, config: InlineConfig = {}): Promise<string> {
  write(folder, files);
  await build({ root: folder, configFile: false, logLevel: 'silent', ...config });
  return join(folder, 'dist');
}

/** Playwright's own Chromium in CI, the installed browser elsewhere. */
export async function openBrowser(): Promise<Browser> {
  const channel = process.env.PAO_DORMIDO_CHANNEL ?? (process.env.CI ? undefined : process.platform === 'win32' ? 'msedge' : 'chrome');
  return chromium.launch(channel ? { channel } : {});
}

/** A small Vite app with a router, three lazy pages and one page in the main bundle. */
export function app(version: string, options: { recover?: boolean; pages?: string[] } = {}): Files {
  const pages = options.pages ?? ['about', 'settings', 'charts'];
  const files: Files = {
    'index.html': '<!doctype html><title>app</title><div id="app"></div><script type="module" src="/main.js"></script>',
    'main.js': `
      const lazy = { ${pages.map((page) => `'/${page}': () => import('./pages/${page}.js')`).join(', ')} };
      const nav = '<nav><a href="/">Home</a> <a href="/help">Help</a> ${pages.map((page) => `<a href="/${page}">${page}</a>`).join(' ')}</nav>';
      const root = document.querySelector('#app');
      async function show() {
        const path = location.pathname;
        if (lazy[path]) root.innerHTML = nav + (await lazy[path]()).default;
        else root.innerHTML = nav + (path === '/help' ? 'Help ${version}' : 'Home ${version}');
      }
      document.addEventListener('click', (event) => {
        const link = event.target.closest('a');
        if (!link) return;
        event.preventDefault();
        history.pushState(null, '', link.href);
        show();
      });
      ${options.recover ? "addEventListener('vite:preloadError', () => location.reload());" : ''}
      show();
    `,
  };
  for (const page of pages) files[`pages/${page}.js`] = `export default 'Page ${page} ${version}';`;
  return files;
}
