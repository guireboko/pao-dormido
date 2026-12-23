// These functions run inside the page, so each one must be self-contained.

export interface FoundLink {
  href: string;
  /** What makes two links lead to the same place. */
  key: string;
}

export function findLinks(base: string): FoundLink[] {
  const found = new Map<string, FoundLink>();
  for (const link of document.querySelectorAll<HTMLAnchorElement>('a[href]')) {
    if (link.hasAttribute('download') || (link.target && link.target !== '_self')) continue;
    if (link.origin !== location.origin || !`${link.pathname}/`.startsWith(base)) continue;
    if (/\.(?!html?$)[a-z][a-z0-9]{1,5}$/i.test(link.pathname)) continue;
    const route = /^#!?\//.test(link.hash) ? link.hash : '';
    const here = /^#!?\//.test(location.hash) ? location.hash : '';
    if (link.pathname === location.pathname && route === here) continue;
    const key = link.pathname + route;
    if (!found.has(key)) found.set(key, { href: link.href, key });
  }
  return [...found.values()];
}

/** Marks the link to click. Returns false when the page does not have it. */
export function markLink(href: string): boolean {
  const links = [...document.querySelectorAll<HTMLAnchorElement>('a[href]')].filter((link) => link.href === href);
  const link = links.find((one) => one.checkVisibility({ visibilityProperty: true, opacityProperty: true })) ?? links[0];
  link?.setAttribute('data-pao-dormido', '');
  return link !== undefined;
}

export function look(): { url: string; text: string; blank: boolean } {
  const text = (document.body?.innerText ?? '').replace(/\s+/g, ' ').trim();
  const seen = [...document.querySelectorAll('img, svg, canvas, video, iframe, input, button')].some((element) => {
    const box = element.getBoundingClientRect();
    return box.width > 1 && box.height > 1;
  });
  return { url: location.pathname + location.hash, text, blank: text === '' && !seen };
}

/** An offline-ready app is only ready once its service worker has stored the files. */
export async function waitForServiceWorker(limit: number): Promise<void> {
  const registration = await navigator.serviceWorker?.getRegistration();
  if (!registration || registration.active) return;
  await Promise.race([navigator.serviceWorker.ready, new Promise((done) => setTimeout(done, limit))]);
}
