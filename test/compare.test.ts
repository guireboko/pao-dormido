import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { compare } from '../src/index.js';
import { app, type Files, tempFolder, viteBuild, write } from './sites.js';

const temp = tempFolder();
afterAll(temp.remove);
let folders = 0;
const folder = (files: Files): string => write(join(temp.path, `site-${folders++}`), files);
const names = (list: { file: string }[]): string[] => list.map(({ file }) => file);
const PAGE = '<script type="module" src="/assets/main-AbCd1234.js"></script>';

describe('compare', () => {
  test('tells lazy chunks of a real Vite build from the entry', async () => {
    const before = await viteBuild(join(temp.path, 'a'), app('one'));
    const after = await viteBuild(join(temp.path, 'b'), app('two'));
    const result = compare(before, after);
    expect(names(result.onDemand).map((file) => file.replace(/-[^/]+$/, ''))).toEqual(['assets/about', 'assets/charts', 'assets/settings']);
    expect(result.onDemand[0]!.usedBy).toEqual(result.upFront.filter((file) => /index-/.test(file)));
    expect(compare(before, after, { keep: ['assets'] }).onDemand).toEqual([]);
  });

  test('follows a lazy chunk to what it imports, and leaves what is loaded with the page', () => {
    const before = folder({
      'index.html': PAGE,
      'assets/main-AbCd1234.js': 'import"./vendor-Aa11Bb22.js";import("./page-Cc33Dd44.js")',
      'assets/vendor-Aa11Bb22.js': '',
      'assets/page-Cc33Dd44.js': 'import{a}from"./shared-Ee55Ff66.js";import"./vendor-Aa11Bb22.js"',
      'assets/shared-Ee55Ff66.js': '',
      'assets/orphan-Gg77Hh88.js': '',
    });
    const result = compare(before, folder({ 'index.html': 'new' }));
    expect(names(result.onDemand)).toEqual(['assets/page-Cc33Dd44.js', 'assets/shared-Ee55Ff66.js']);
    expect(result.upFront).toEqual(['assets/main-AbCd1234.js', 'assets/vendor-Aa11Bb22.js']);
    expect(result.unreferenced).toEqual(['assets/orphan-Gg77Hh88.js']);
  });

  test('finds names that webpack builds at runtime', () => {
    const before = folder({
      'index.html': '<script src="/static/js/main.0011aabb.js"></script>',
      'static/js/main.0011aabb.js': 'r.u=e=>"static/js/"+e+"."+{787:"5a6b7c8d"}[e]+".chunk.js"',
      'static/js/787.5a6b7c8d.chunk.js': '',
    });
    expect(names(compare(before, folder({ 'index.html': 'new' })).onDemand)).toEqual(['static/js/787.5a6b7c8d.chunk.js']);
  });

  test('finds fonts and images in CSS', () => {
    const before = folder({
      'index.html': '<link rel="stylesheet" href="/a.css">',
      'a.css': '@font-face{src:url(/fonts/one-1.woff2)}b{background:url("img/two.png")}',
      'fonts/one-1.woff2': '', 'img/two.png': '',
    });
    expect(names(compare(before, folder({ 'index.html': 'new' })).onDemand)).toEqual(['fonts/one-1.woff2', 'img/two.png']);
  });

  test('lists files that keep their name and change', () => {
    const files = { 'index.html': '<script type="module">import("./page.js")</script>', 'page.js': 'export const a = 1' };
    const result = compare(folder(files), folder({ ...files, 'page.js': 'export const b = 1' }));
    expect(result).toMatchObject({ onDemand: [], changedInPlace: ['page.js'], identical: false });
  });

  test('knows when nothing changed', () => {
    const files = { 'index.html': PAGE };
    expect(compare(folder(files), folder(files)).identical).toBe(true);
    expect(compare(folder(files), folder({ ...files, 'more.txt': '' })).identical).toBe(false);
  });

  test('refuses input it cannot check', () => {
    const site = folder({ 'index.html': '' });
    expect(() => compare(join(temp.path, 'nope'), site)).toThrow(/no such folder/);
    expect(() => compare(folder({ 'a.js': '' }), site)).toThrow(/no HTML file/);
    expect(() => compare(site, site)).toThrow(/same one/);
    expect(() => compare(site, folder({ 'index.html': 'b' }), { keep: ['assets'] })).toThrow(/has nothing there/);
  });
});
