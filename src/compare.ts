import { posix } from 'node:path';
import { type Build, cleanKeep, digest, isHtml, isKept, read, readPair } from './build.js';
import type { Comparison, GoneFile } from './types.js';

interface Links {
  /** Fetched together with the file that mentions them. */
  upFront: Set<string>;
  all: Set<string>;
}

const READABLE = /\.(?:html?|[cm]?js|css|json|webmanifest)$/i;
/** It changes on every build, and the browser updates it by itself. */
const SERVICE_WORKER = /(?:^|\/)(?:sw|service-?worker)\.js$/i;
const looksHashed = (part: string): boolean =>
  /^[\w-]{6,}$/.test(part) && (/\d/.test(part) || (/[a-z]/.test(part) && /[A-Z]/.test(part)));

/**
 * The names a file can be mentioned by. webpack and VitePress glue file names together
 * at runtime, so the whole name is never in the code. The hash is.
 */
function hashesOf(file: string): string[] {
  const parts = posix.basename(file).split('.').slice(0, -1);
  return parts.flatMap((part) => [part, part.slice(part.lastIndexOf('-') + 1)]).filter(looksHashed);
}

class Finder {
  private readonly byName = new Map<string, string[]>();
  private readonly byHash = new Map<string, string[]>();

  constructor(private readonly build: Build) {
    for (const file of build.files) {
      if (file.endsWith('.map')) continue;
      push(this.byName, posix.basename(file), file);
      for (const hash of new Set(hashesOf(file))) push(this.byHash, hash, file);
    }
  }

  /** The files that a word found inside `from` can mean. */
  resolve(word: string, from: string): string[] {
    const path = word.replace(/[?#].*$/, '');
    const named = this.byName.get(posix.basename(path));
    if (named) {
      const relative = posix.join(posix.dirname(from), path);
      if (this.build.files.has(relative)) return [relative];
      const tail = path.replace(/^(?:\.{0,2}\/)+/, '');
      const matches = named.filter((file) => file === tail || file.endsWith(`/${tail}`) || tail.endsWith(`/${file}`));
      if (matches.length > 0) return matches;
      // "/some-base/app.js" for "app.js"
      return named.length === 1 && tail === posix.basename(tail) ? named : [];
    }
    return this.byHash.get(path) ?? [];
  }

  linksOf(file: string): Links {
    const links: Links = { upFront: new Set(), all: new Set() };
    if (!READABLE.test(file)) return links;
    const text = read(this.build, file).toString('utf8').replaceAll('\\/', '/').replaceAll('\\u002F', '/');
    const add = (to: Set<string>, word: string) => {
      for (const found of this.resolve(decode(word), file)) if (found !== file) to.add(found);
    };
    for (const [word] of text.matchAll(/[\w@~$%+./[\]()-]{5,}/g)) {
      add(links.all, word);
      // url(font.woff2) and import(./x.js) without quotes
      if (/[()]/.test(word)) for (const part of word.split(/[()]/)) if (part.length > 4) add(links.all, part);
    }
    if (isHtml(file)) {
      for (const [tag] of text.matchAll(/<(?:script|link|img|source)\b[^>]*>/gi)) {
        if (/^<link/i.test(tag) && !/\brel=["']?(?:stylesheet|modulepreload|preload|icon|manifest)/i.test(tag)) continue;
        const url = /\s(?:src|href)=(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(tag);
        if (url) add(links.upFront, url[1] ?? url[2] ?? url[3] ?? '');
      }
    }
    if (isHtml(file) || /js$/i.test(file)) {
      for (const [, word] of text.matchAll(/(?:\bfrom|\bimport)\s*["']([^"'\n]+)["']/g)) add(links.upFront, word!);
    }
    for (const link of links.upFront) links.all.add(link);
    return links;
  }
}

function push(map: Map<string, string[]>, key: string, value: string): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

function decode(word: string): string {
  try {
    return decodeURIComponent(word);
  } catch {
    return word;
  }
}

function reach(from: Iterable<string>, next: (file: string) => Iterable<string>): Set<string> {
  const seen = new Set(from);
  for (const file of seen) for (const other of next(file)) seen.add(other);
  return seen;
}

export function compareBuilds(before: Build, after: Build, keep: string[]): Comparison {
  const finder = new Finder(before);
  const cache = new Map<string, Links>();
  const linksOf = (file: string): Links => {
    let links = cache.get(file);
    if (!links) cache.set(file, (links = finder.linksOf(file)));
    return links;
  };

  const onDemand = new Set<string>();
  const upFront = new Set<string>();
  for (const page of before.files) {
    if (!isHtml(page)) continue;
    const loaded = reach([page], (file) => linksOf(file).upFront);
    for (const file of loaded) upFront.add(file);
    // Other pages are loaded as documents, from the new build. Do not look through them.
    const wanted = reach(loaded, (file) => [...linksOf(file).all].filter((other) => !isHtml(other)));
    for (const file of wanted) if (!loaded.has(file)) onDemand.add(file);
  }

  const usedBy = (file: string): string[] =>
    [...cache].filter(([user, links]) => user !== file && links.all.has(file)).map(([user]) => user).sort();
  const result: Comparison = {
    oldFiles: before.files.size,
    newFiles: after.files.size,
    identical: false,
    onDemand: [],
    upFront: [],
    unreferenced: [],
    pages: [],
    changedInPlace: [],
  };
  let changed = false;
  for (const file of [...before.files].sort()) {
    if (after.files.has(file)) {
      if (digest(before, file) === digest(after, file)) continue;
      changed = true;
      if (onDemand.has(file) && !SERVICE_WORKER.test(file) && /\.(?:[cm]?js|css|json)$/i.test(file)) result.changedInPlace.push(file);
      continue;
    }
    changed = true;
    if (isKept(file, keep) || file.endsWith('.map')) continue;
    if (isHtml(file)) result.pages.push(file);
    else if (onDemand.has(file)) result.onDemand.push({ file, usedBy: usedBy(file) } satisfies GoneFile);
    else if (upFront.has(file)) result.upFront.push(file);
    else result.unreferenced.push(file);
  }
  result.identical = !changed && before.files.size === after.files.size;
  return result;
}

/** Lists what the old build may still ask for and the new one no longer has. No browser. */
export function compare(oldDir: string, newDir: string, options: { keep?: string[] | undefined } = {}): Comparison {
  const [before, after] = readPair(oldDir, newDir);
  return compareBuilds(before, after, cleanKeep(options.keep, before));
}
