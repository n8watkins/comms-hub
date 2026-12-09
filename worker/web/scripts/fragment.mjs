// Turns the single-file preview into the fragment its host expects: no doctype, html, head or body, and
// no charset or viewport tags (the host wraps the page and sets those), with the title and the meta tags
// first, then the inline styles and scripts, the app's root element, and the app's module script last.

/** @param {string} html @param {{ title: string, metas?: string[] }} opts */
export function toFragment(html, opts) {
  const metas = [...html.matchAll(/<meta\b[^>]*>/gi)]
    .map((m) => m[0])
    .filter((m) => !/charset=|name="viewport"/i.test(m));
  const styles = [...html.matchAll(/<style\b[^>]*>[\s\S]*?<\/style>/gi)].map((m) => m[0]);
  const scripts = [...html.matchAll(/<script\b[^>]*>[\s\S]*?<\/script>/gi)].map((m) => m[0]);
  const classic = scripts.filter((s) => !/type="module"/i.test(s.slice(0, s.indexOf(">"))));
  const modules = scripts.filter((s) => /type="module"/i.test(s.slice(0, s.indexOf(">"))));
  return [`<title>${opts.title}</title>`, ...(opts.metas ?? []), ...metas, ...classic, ...styles, '<div id="root"></div>', ...modules, ""].join("\n");
}
