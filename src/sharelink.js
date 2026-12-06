// Sharing a file: the links that open it, in meditor and on github.com, and what the share
// menu offers (src/ui/share.js shows it), the link with the text itself among them (sharetext.js).

import { formatFragment, githubUrl, basename } from './links.js';
import { exposure } from './backup.js';
import { linkSize } from './sharetext.js';

/**
 * The address that opens `loc` in meditor: the page's own address (`base`: origin and path,
 * so that a development server or the forwarding page link to themselves) and the fragment
 * the router reads. The branch is left out when it is the repository's default one, so that
 * the link follows it; `line` (1-based) puts the caret there.
 */
export function meditorLink(base, loc, { defaultBranch = null, line = 0 } = {}) {
  const b = String(base).replace(/#.*$/, '');
  const at = { owner: loc.owner, name: loc.name, path: loc.path };
  if (loc.ref && loc.ref !== defaultBranch) at.ref = loc.ref;
  if (line > 1) at.line = line;
  return b + formatFragment(at);
}

/**
 * The file on github.com: at `line` (1-based; a Markdown file is shown rendered, so as its
 * source, `?plain=1`), or at the heading `slug` (in the rendered page).
 */
export function githubLink(loc, { line = 0, slug = '', markdown = false } = {}) {
  const url = githubUrl(loc, loc.path);
  if (slug) return `${url}#${encodeURIComponent(slug)}`;
  if (line > 0) return `${url}${markdown ? '?plain=1' : ''}#L${line}`;
  return url;
}

/** The heading the 0-based `line` is in the section of (an outline() item), or null. */
export function headingAt(headings, line) {
  let h = null;
  for (const x of headings) {
    if (x.line > line) break;
    h = x;
  }
  return h;
}

/**
 * What the share menu offers for the open document: `items` ({label, title, url, disabled,
 * text}) and `note` (who the links work for, or ''). A repository's file (`loc`, in `repo`, its
 * slimRepo; `committed`: on GitHub, not a new file) has links to it, in meditor and on GitHub,
 * the caret on the 0-based `line`, under the heading `heading` (an outline() item, or null;
 * Markdown only). Any document has the link with its text in it, `text` (sharetext.js
 * textLink's), if given.
 */
export function shareMenu({ base, loc = null, committed = true, repo = null, line = 0, heading = null, markdown = false, text = null }) {
  const items = [];
  const links = !!loc && committed;
  if (links) {
    const defaultBranch = repo?.defaultBranch ?? null;
    const name = basename(loc.path);
    items.push({ label: 'meditor link', title: `a link that opens ${name} in meditor`, url: meditorLink(base, loc, { defaultBranch }) });
    if (line > 0) {
      items.push({ label: `meditor link to line ${line + 1}`, title: `a link that opens ${name} in meditor, the caret on line ${line + 1}`, url: meditorLink(base, loc, { defaultBranch, line: line + 1 }) });
    }
    items.push({ label: 'GitHub link', title: `${name} on github.com`, url: githubLink(loc) });
    if (markdown && heading?.slug) {
      items.push({ label: `GitHub link to “${heading.text}”`, title: `${name} on github.com, at the heading “${heading.text}”`, url: githubLink(loc, { slug: heading.slug }) });
    } else if (line > 0) {
      items.push({ label: `GitHub link to line ${line + 1}`, title: `${name} on github.com, at line ${line + 1}${markdown ? ' of its source' : ''}`, url: githubLink(loc, { line: line + 1, markdown }) });
    }
  }
  if (text) {
    const size = linkSize(text.length);
    items.push({
      label: `link with this text (${size})`,
      title: text.tooLong ? `the text is too long for a link (${size}): browsers do not open links this long`
        : `a link with the text itself in it, as it is now: it opens in a tab of its own, in meditor${text.long ? `. Some chat apps and mail may cut a link this long (${size})` : ''}`,
      url: text.url,
      disabled: text.tooLong,
      text: true,
    });
  }
  const who = loc ? exposure(repo) : 'public';
  const full = loc && (repo?.full || `${loc.owner}/${loc.name}`);
  let note = '';
  if (who === 'private' || who === 'internal') {
    const readers = who === 'private' ? 'people who can read it' : 'members of its enterprise';
    note = links ? `${full} is ${who}: ${text ? 'its links' : 'these links'} work only for ${readers}.` : '';
    if (text) note += `${note ? ' The' : `${full} is ${who}, but the`} link with this text holds the text itself: anyone with the link can read it.`;
  }
  return { items, note };
}
