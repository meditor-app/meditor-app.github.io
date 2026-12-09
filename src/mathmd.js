// TeX as Markdown maths, for what is pasted (htmlmd.js) and what is copied from the rendered
// page (src/ui/previewevents.js). A module of its own: a copy needs it at once, while
// htmlmd.js is loaded only when something formatted is first pasted. Pure (no DOM).

/**
 * TeX as Markdown maths: `$tex$` inline, `$$` lines around it for display. In Markdown, TeX that
 * `$…$` cannot hold (a `$` in it, a `\` last) is `` $`…`$ `` (GitHub's other spelling), and
 * display TeX with `$$` in it a math fence; a deck (jimbeamer) has `$…$` only. The TeX is
 * not escaped: maths is not Markdown.
 */
export function mathMarkdown(tex, display = false, deck = false) {
  tex = String(tex).replace(/\r\n?/g, '\n').trim();
  if (display) {
    tex = tex.replace(/\n[ \t]*(?=\n)/g, ''); // a blank line would end the maths
    if (deck || !tex.includes('$$')) return `$$\n${tex}\n$$`;
    const runs = tex.match(/^[ \t]*`{3,}/gm) || [];
    const fence = '`'.repeat(Math.max(3, ...runs.map((r) => r.trim().length + 1)));
    return `${fence}math\n${tex}\n${fence}`;
  }
  // on one line: TeX's comments (to the end of a line) go first
  if (tex.includes('\n')) tex = tex.replace(/((?:^|[^\\])(?:\\\\)*)%.*$/gm, '$1').replace(/\s+/g, ' ').trim();
  if (deck || !(tex.includes('$') || tex.endsWith('\\'))) return `$${tex}$`;
  const ticks = '`'.repeat(Math.max(0, ...(tex.match(/`+/g) || []).map((r) => r.length)) + 1);
  const pad = tex.startsWith('`') || tex.endsWith('`') ? ' ' : '';
  return `$${ticks}${pad}${tex}${pad}${ticks}$`;
}
