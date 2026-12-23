import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { app, tempFolder, viteBuild, write } from './sites.js';

const temp = tempFolder();
afterAll(temp.remove);
let before: string;
let after: string;
beforeAll(async () => {
  before = await viteBuild(join(temp.path, 'a'), app('one'));
  after = await viteBuild(join(temp.path, 'b'), app('two'));
});

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
function run(...args: string[]) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
  return { status, stdout, stderr };
}

test('exits with 1 when a click breaks, 0 when the old files stay', () => {
  const broken = run(before, after, '--max-links', '2');
  expect(broken.status).toBe(1);
  expect(broken.stdout).toMatch(/BREAKS {2}\/about {2}\(from \/\)/);
  expect(broken.stdout).toMatch(/2 links: 1 ok, 1 broken/);
  expect(run(before, after, '--keep', 'assets', '--max-links', '2').status).toBe(0);
});

test('--static needs no browser and uses the same exit codes', () => {
  expect(run(before, after, '--static')).toMatchObject({ status: 1 });
  expect(run(before, after, '--static', '--keep', 'assets')).toMatchObject({ status: 0 });
});

test('--json prints only JSON', () => {
  const report = JSON.parse(run(before, after, '--json', '--max-links', '2').stdout);
  expect(report.links.map((link: { outcome: string }) => link.outcome)).toEqual(['works', 'breaks']);
});

test('identical builds pass and say so', () => {
  const copy = write(join(temp.path, 'copy1'), { 'index.html': 'x' });
  const same = write(join(temp.path, 'copy2'), { 'index.html': 'x' });
  expect(run(copy, same)).toMatchObject({ status: 0, stdout: expect.stringMatching(/identical/) });
});

test.each([[['only-one']], [['a', 'b', '--fallback', 'x']], [['a', 'b', '--max-links', '0']], [['a', 'b', '--nope']], [['missing-a', 'missing-b']]])(
  'exits with 2 for %j', (args) => {
    const result = run(...args);
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/^pao-dormido: /);
  });
