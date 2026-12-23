import type { Comparison, Fallback, LinkResult, WalkReport } from './types.js';

const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

const LABEL: Record<LinkResult['outcome'], string> = {
  works: 'ok    ', 'page-load': 'ok    ', recovered: 'ok    ', 'page-gone': 'gone  ', breaks: 'BREAKS', untested: '????  ',
};
const NOTE: Partial<Record<LinkResult['outcome'], string>> = {
  recovered: 'loads the new build by itself',
  'page-gone': 'the new build has no such page',
};

export const FALLBACKS: Record<Fallback, string> = {
  index: 'index.html with status 200, for any missing path',
  routes: 'index.html for missing pages, 404 for missing files',
  '404': 'status 404 for any missing path',
};

export function formatLink(link: LinkResult): string {
  const lines = [`  ${LABEL[link.outcome]}  ${link.to}`];
  if (link.outcome === 'breaks' || link.outcome === 'untested') lines[0] += `  (from ${link.from})`;
  const note = NOTE[link.outcome];
  if (note) lines[0] += `  ${note}`;
  const detail = [...link.reasons];
  if (link.outcome === 'breaks') {
    for (const { file, kind, status, gotHtml } of link.missing.slice(0, 5)) {
      detail.push(`${kind} ${file} is gone, the server sent ${gotHtml ? `an HTML page (${status})` : status}`);
    }
    if (link.missing.length > 5) detail.push(`and ${link.missing.length - 5} more missing files`);
    for (const error of link.errors.slice(0, 3)) detail.push(`uncaught: ${error.length > 200 ? `${error.slice(0, 200)}...` : error}`);
    detail.push(link.reloadFixes ? 'a reload fixes it' : 'a reload does not fix it');
  }
  return [...lines, ...detail.map((line) => `          ${line}`)].join('\n') + '\n';
}

export function formatWalkSummary(report: WalkReport): string {
  const having = (...outcomes: LinkResult['outcome'][]): number => report.links.filter((link) => outcomes.includes(link.outcome)).length;
  const parts = [`${having('works', 'page-load', 'recovered')} ok`, `${having('breaks')} broken`];
  if (having('page-gone')) parts.push(`${having('page-gone')} gone`);
  if (having('untested')) parts.push(`${having('untested')} could not be tested`);
  const lines = [`${count(report.links.length, 'link')}: ${parts.join(', ')}`];
  if (report.notTried) lines.push(`${count(report.notTried, 'more link was', 'more links were')} found and not tried (--max-links)`);
  if (report.notReached.length) {
    lines.push(`${count(report.notReached.length, 'on-demand file is', 'on-demand files are')} gone, but no click asked for ${report.notReached.length === 1 ? 'it' : 'them'} (--static lists all)`);
  }
  return `\n${lines.join('\n')}\n`;
}

export function formatComparison(comparison: Comparison): string {
  const { onDemand, upFront, unreferenced, pages, changedInPlace } = comparison;
  const lines: string[] = [];
  const list = (title: string, items: string[]): void => {
    if (items.length === 0) return;
    lines.push(title, ...items.map((item) => `  ${item}`), '');
  };
  list('Gone, and an open tab may still ask for it:', onDemand.map(({ file, usedBy }) =>
    `${file}  <- ${usedBy.slice(0, 2).join(', ')}${usedBy.length > 2 ? ` and ${usedBy.length - 2} more` : ''}`));
  list('Same name, new content, loaded on demand (old code will get the new file):', changedInPlace);
  list('Pages that are gone:', pages);
  list('Gone, no mention found in the old build:', unreferenced);
  const gone = onDemand.length + upFront.length + unreferenced.length;
  lines.push(comparison.identical
    ? `Both builds are identical (${count(comparison.oldFiles, 'file')}). Open tabs are not affected.`
    : `${count(gone, 'file')} of the old build ${gone === 1 ? 'is' : 'are'} gone: ${onDemand.length} on demand, ${upFront.length} already loaded with the page, ${unreferenced.length} not mentioned`);
  return `${lines.join('\n')}\n`;
}
