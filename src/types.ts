/** What the server answers when a path does not exist. */
export type Fallback = 'index' | 'routes' | '404';

export interface DeployOptions {
  /** Path the site is served under, such as `/docs/`. Read from the build when missing. */
  base?: string | undefined;
  /** Folders of the old build that stay on the server after the deploy. */
  keep?: string[] | undefined;
  /** `auto` picks `404` for a build with a 404.html or several pages, and `index` otherwise. */
  fallback?: Fallback | 'auto' | undefined;
}

export interface GoneFile {
  /** Path inside the build folder. */
  file: string;
  /** Old files that mention it. */
  usedBy: string[];
}

export interface Comparison {
  oldFiles: number;
  newFiles: number;
  identical: boolean;
  /** Gone files that an open tab of the old build may still ask for. */
  onDemand: GoneFile[];
  /** Gone files that every page loads up front, so an open tab already has them. */
  upFront: string[];
  /** Gone files that nothing in the old build seems to mention. */
  unreferenced: string[];
  /** Gone HTML pages. */
  pages: string[];
  /** Loaded on demand, same name in both builds, different content. */
  changedInPlace: string[];
}

export interface MissingFile {
  file: string;
  /** What asked for it: script, style, image, font, fetch, prefetch... */
  kind: string;
  status: number;
  /** The server sent an HTML page instead of the file. */
  gotHtml: boolean;
}

/**
 * - `works`: the old code handled the click
 * - `page-load`: a normal link, the browser loaded the new page
 * - `recovered`: the old code failed or noticed the deploy, and loaded the new build by itself
 * - `page-gone`: a normal link to a page the new build no longer has
 * - `breaks`: anything else
 * - `untested`: the link could not be tried
 */
export type Outcome = 'works' | 'page-load' | 'recovered' | 'page-gone' | 'breaks' | 'untested';

export interface LinkResult {
  /** Path the link leads to. */
  to: string;
  /** Page the tab was open on. */
  from: string;
  outcome: Outcome;
  /** Why it breaks, or why it was not tested. */
  reasons: string[];
  missing: MissingFile[];
  errors: string[];
  /** Whether a manual reload brings the page back. Only set when it breaks. */
  reloadFixes?: boolean;
}

export interface WalkOptions extends DeployOptions {
  /** Where the tab is opened. Default `/`. */
  start?: string | undefined;
  /** Default 20. */
  maxLinks?: number | undefined;
  /** Longest wait, in ms, for the page to calm down after a click. Default 8000. */
  timeout?: number | undefined;
  onResult?: ((result: LinkResult) => void) | undefined;
}

export interface WalkReport {
  base: string;
  fallback: Fallback;
  comparison: Comparison;
  links: LinkResult[];
  /** Links that were found but not tried because of `maxLinks`. */
  notTried: number;
  /** On-demand files that no tested click asked for. */
  notReached: string[];
}
