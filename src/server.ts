import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname } from 'node:path';
import { type Build, cleanKeep, findBase, isHtml, isKept, read, readPair } from './build.js';
import type { DeployOptions, Fallback } from './types.js';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.cjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.map': 'application/json',
  '.webmanifest': 'application/manifest+json', '.wasm': 'application/wasm', '.xml': 'application/xml',
  '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.avif': 'image/avif', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
  '.otf': 'font/otf', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.pdf': 'application/pdf',
};

export interface ServedRequest {
  /** Path as the browser asked for it. */
  path: string;
  /** Path inside the build, without the base. `null` when it is outside the base. */
  file: string | null;
  /** The browser's `Sec-Fetch-Dest`: document, script, style, image, font, or empty for fetch. `prefetch` for a hint. */
  kind: string;
  status: number;
  /** The path does not exist and the server sent something else, or a 404. */
  missing: boolean;
  /** The old build has this file. */
  inOld: boolean;
  /** An HTML page was sent in place of the missing path. */
  gotHtml: boolean;
  /** That page is the app itself, so a missing route still opens. */
  gotApp: boolean;
}

export interface DeployServer {
  /** Address of the site, with the base. */
  url: string;
  base: string;
  fallback: Fallback;
  /** Every request since the last `deploy()` or `rollback()`. */
  requests: ServedRequest[];
  /** Replaces the old build with the new one, as a deploy does. */
  deploy(): void;
  /** Puts the old build back. */
  rollback(): void;
  close(): Promise<void>;
}

/** Serves the old build until `deploy()` is called, then the new one, at the same address. */
export async function serveDeploy(oldDir: string, newDir: string, options: DeployOptions = {}): Promise<DeployServer> {
  const [before, after] = readPair(oldDir, newDir);
  return serveBuilds(before, after, options);
}

/** One index.html and nothing else is an app with its own router. Anything more is a site of pages. */
function pickFallback(...builds: Build[]): Fallback {
  return builds.every((build) => build.files.has('index.html') && [...build.files].filter(isHtml).length === 1) ? 'index' : '404';
}

export async function serveBuilds(before: Build, after: Build, options: DeployOptions): Promise<DeployServer> {
  const base = findBase(before, after, options.base);
  const keep = cleanKeep(options.keep, before);
  const wanted = options.fallback ?? 'auto';
  const fallback = wanted === 'auto' ? pickFallback(before, after) : wanted;
  let deployed = false;

  const lookUp = (file: string): Build | null => {
    const live = deployed ? after : before;
    if (live.files.has(file)) return live;
    return deployed && before.files.has(file) && isKept(file, keep) ? before : null;
  };

  const handle = (request: IncomingMessage, response: ServerResponse): void => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    let path = url.pathname;
    try {
      path = decodeURIComponent(path);
    } catch {
      // Keep it as it came.
    }
    const purpose = String(request.headers['sec-purpose'] ?? request.headers.purpose ?? '');
    const kind = purpose.includes('prefetch') ? 'prefetch' : String(request.headers['sec-fetch-dest'] ?? 'empty');
    const file = path.startsWith(base) ? path.slice(base.length) : null;

    const send = (status: number, from: Build | null, name: string, extra: Partial<ServedRequest> = {}): void => {
      server.requests.push({
        path, file, kind, status, missing: false, gotHtml: false, gotApp: false,
        inOld: file !== null && before.files.has(file), ...extra,
      });
      response.statusCode = status;
      // Most static hosts ask the browser to check every time unless told otherwise.
      response.setHeader('Cache-Control', 'no-cache');
      response.setHeader('Content-Type', from ? (TYPES[extname(name).toLowerCase()] ?? 'application/octet-stream') : 'text/plain');
      response.end(request.method === 'HEAD' ? undefined : from ? read(from, name) : 'Not found');
    };

    if (file !== null) {
      const names = file === '' || file.endsWith('/') ? [`${file}index.html`] : [file, `${file}.html`];
      for (const name of names) {
        const from = lookUp(name);
        if (from) return send(200, from, name);
      }
      if (file !== '' && !file.endsWith('/') && lookUp(`${file}/index.html`)) {
        response.writeHead(301, { Location: `${url.pathname}/${url.search}` }).end();
        return;
      }
    } else if (`${path}/` === base) {
      response.writeHead(301, { Location: base }).end();
      return;
    }

    const live = deployed ? after : before;
    const isRoute = file !== null && !/\.[a-z0-9]+$/i.test(file);
    if (file !== null && live.files.has('index.html') && (fallback === 'index' || (fallback === 'routes' && isRoute))) {
      return send(200, live, 'index.html', { missing: true, gotHtml: true, gotApp: true });
    }
    if (file !== null && live.files.has('404.html')) {
      // GitHub Pages apps ship a copy of index.html as 404.html.
      const gotApp = live.files.has('index.html') && read(live, '404.html').equals(read(live, 'index.html'));
      return send(404, live, '404.html', { missing: true, gotHtml: true, gotApp });
    }
    send(404, null, '', { missing: true });
  };

  const http = createServer((request, response) => {
    try {
      handle(request, response);
    } catch (error) {
      response.statusCode = 500;
      response.end(String(error));
    }
  });
  await new Promise<void>((done, fail) => http.once('error', fail).listen(0, '127.0.0.1', done));

  const server: DeployServer = {
    url: `http://127.0.0.1:${(http.address() as AddressInfo).port}${base}`,
    base,
    fallback,
    requests: [],
    deploy() {
      deployed = true;
      server.requests = [];
    },
    rollback() {
      deployed = false;
      server.requests = [];
    },
    close: () =>
      new Promise((done) => {
        http.close(() => done());
        http.closeAllConnections();
      }),
  };
  return server;
}
