import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';

/** A problem with the input. The check could not run. */
export class CannotRun extends Error {}

export interface Build {
  dir: string;
  /** Paths inside the folder, with forward slashes. */
  files: Set<string>;
}

export function readBuild(dir: string): Build {
  const root = resolve(dir);
  let names: string[];
  try {
    names = readdirSync(root, { recursive: true, encoding: 'utf8' });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') throw new CannotRun(`no such folder: ${dir}`);
    if (code === 'ENOTDIR') throw new CannotRun(`not a folder: ${dir}`);
    throw error;
  }
  const files = new Set<string>();
  for (const name of names) {
    if (statSync(join(root, name), { throwIfNoEntry: false })?.isFile()) files.add(name.split(sep).join('/'));
  }
  if (![...files].some(isHtml)) {
    throw new CannotRun(`${dir} has no HTML file. Give the folder you upload to your host`);
  }
  return { dir: root, files };
}

export const isHtml = (file: string): boolean => /\.html?$/i.test(file);

export const read = (build: Build, file: string): Buffer => readFileSync(join(build.dir, file));

export const digest = (build: Build, file: string): string =>
  createHash('sha1').update(read(build, file)).digest('hex');

export function readPair(oldDir: string, newDir: string): [Build, Build] {
  const before = readBuild(oldDir);
  const after = readBuild(newDir);
  if (before.dir === after.dir) throw new CannotRun('both folders are the same one, so there is no deploy to test');
  return [before, after];
}

/** Whether `file` is inside one of the folders the user said stay on the server. */
export function isKept(file: string, keep: string[]): boolean {
  return keep.some((folder) => folder === '' || file === folder || file.startsWith(`${folder}/`));
}

/** Turns `./assets/` into `assets`, and refuses folders the old build does not have. */
export function cleanKeep(keep: string[] | undefined, before: Build): string[] {
  return (keep ?? []).map((entry) => {
    const folder = entry.replaceAll('\\', '/').replace(/^\.?\/+/, '').replace(/^\.$/, '').replace(/\/+$/, '');
    if (![...before.files].some((file) => isKept(file, [folder]))) {
      throw new CannotRun(`--keep ${entry}: the old build has nothing there`);
    }
    return folder;
  });
}

/** Works out the public path from the absolute URLs in the HTML. */
function guessBase(build: Build): string | null {
  const pages = [...build.files].filter(isHtml).sort((a, b) => a.length - b.length);
  for (const page of pages.slice(0, 5)) {
    const html = read(build, page).toString('utf8');
    for (const [, url] of html.matchAll(/\s(?:src|href)=["']?(\/[^"'\s>?#]+)/g)) {
      if (!url || url.startsWith('//')) continue;
      const parts = url.slice(1).split('/');
      if (!/\.[a-z0-9]+$/i.test(url)) continue;
      for (let cut = 0; cut < parts.length; cut++) {
        if (build.files.has(parts.slice(cut).join('/'))) return `/${parts.slice(0, cut).map((p) => `${p}/`).join('')}`;
      }
    }
  }
  return null;
}

export function findBase(before: Build, after: Build, given: string | undefined): string {
  if (given !== undefined) return `/${given.replace(/^\/+|\/+$/g, '')}/`.replace('//', '/');
  const [a, b] = [guessBase(before), guessBase(after)];
  if (a && b && a !== b) {
    throw new CannotRun(`the old build is made for ${a} and the new one for ${b}. Build both the same way, or set --base`);
  }
  return a ?? b ?? '/';
}
