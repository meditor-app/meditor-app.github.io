// Undo and redo of the source, a history per open document (tabs, #80).
//
// meditor used the browser's own undo (edits go through execCommand to stay on it). But Chrome
// keeps one undo stack per page, not per text field: with a textarea per tab, Ctrl+Z in one
// tab undid the typing of another, or, that one being hidden, did nothing and lost it. So
// meditor keeps a history of its own for each document, and Ctrl+Z, Ctrl+Shift+Z, Ctrl+Y and
// the browser's Undo and Redo (menus: 'historyUndo' and 'historyRedo' input events) go to it.
//
// Pure: the text before and after each edit in, the edits to make out. An edit is kept as
// the text it removed and the text it put in at one place; typing at one place is one step
// until a pause or a new word, as is deleting with Backspace or Delete.

/** @typedef {{at: number, del: string, ins: string, kind: string, t: number}} Step */

/**
 * The edit that makes `a` into `b`: the one span that differs (the longest common prefix,
 * then the longest common suffix of what is left).
 *
 * `hint`, if given, is where in `b` the edit probably ends: the caret after typing, pasting
 * or deleting (#132). The text after it is then compared as a whole, natively (=== on
 * slices: a memcmp, not a loop of charCodeAt in JavaScript), and so is the text well before
 * it, and only the few characters around the caret one by one. A wrong hint costs a compare
 * or two more, and the result is the same as without one: each guess is checked before it
 * is used, and the full scan is the fallback.
 */
export function diffSpan(a, b, hint) {
  const n = Math.min(a.length, b.length);
  const d = b.length - a.length;
  let p = -1;
  let s = -1;
  if (Number.isInteger(hint) && hint >= 0 && hint <= b.length && hint - d >= 0 && hint - d <= a.length
    && a.slice(hint - d) === b.slice(hint)) {
    // everything from the caret on is the same: the suffix is at least that long
    s = b.length - hint;
    // and before it, the prefix: the same up to some way back (a window that grows), then
    // char by char
    const edge = Math.min(hint, hint - d);
    for (let w = 64; p < 0; w *= 16) {
      const q = Math.max(0, edge - w);
      if (q === 0 || a.slice(0, q) === b.slice(0, q)) {
        p = q;
        while (p < n && a.charCodeAt(p) === b.charCodeAt(p)) p++;
      }
    }
  } else {
    p = 0;
    while (p < n && a.charCodeAt(p) === b.charCodeAt(p)) p++;
  }
  // (a suffix of length s that matches means every shorter one does: start there, at most
  // up to the prefix)
  s = Math.max(0, Math.min(s, n - p));
  while (s < n - p && a.charCodeAt(a.length - 1 - s) === b.charCodeAt(b.length - 1 - s)) s++;
  return { at: p, del: a.slice(p, a.length - s), ins: b.slice(p, b.length - s) };
}

const WORD_END = /\s$/;
const WORD_START = /^\S/;

export class UndoHistory {
  /**
   * `limit`: the steps kept; `chars`: at most so many characters in them in all (the oldest
   * go first); `pause`: typing after so long a pause is a step of its own (ms).
   */
  constructor({ limit = 1000, chars = 4e6, pause = 1000, now = () => Date.now() } = {}) {
    Object.assign(this, { limit, chars, pause, now });
    this.reset('');
  }

  /** Forgets the history: `text` is the document as it starts (opened, replaced). */
  reset(text) {
    this.text = text;
    /** @type {Step[]} */ this.done = [];
    /** @type {Step[]} */ this.undone = [];
    this.size = 0;
  }

  get canUndo() { return this.done.length > 0; }
  get canRedo() { return this.undone.length > 0; }

  /**
   * The text is `text` now (an edit was made): the step from the text before. `kind`: the
   * input event's inputType ('insertText', 'deleteContentBackward'…), '' for meditor's own
   * edits, which are steps of their own. `hint`: where the edit probably ends in `text` (the
   * caret), for diffSpan.
   */
  record(text, kind = '', hint) {
    if (text === this.text) return;
    const d = diffSpan(this.text, text, hint);
    this.text = text;
    this.undone = [];
    const step = { ...d, kind, t: this.now() };
    const last = this.done.at(-1);
    if (last && this.#merge(last, step)) return;
    this.done.push(step);
    this.size += step.del.length + step.ins.length;
    this.#trim();
  }

  #merge(last, s) {
    if (!s.kind || last.sealed || s.kind !== last.kind || s.t - last.t > this.pause) return false;
    let merged = null;
    if (s.kind === 'insertText' && !s.del && !last.del && s.at === last.at + last.ins.length) {
      // a new word starts a new step: undo goes back a word at a time
      if (WORD_END.test(last.ins) && WORD_START.test(s.ins)) return false;
      merged = { ins: last.ins + s.ins };
    } else if (s.kind === 'deleteContentBackward' && !s.ins && !last.ins && s.at + s.del.length === last.at) {
      merged = { at: s.at, del: s.del + last.del };
    } else if (s.kind === 'deleteContentForward' && !s.ins && !last.ins && s.at === last.at) {
      merged = { del: last.del + s.del };
    }
    if (!merged) return false;
    Object.assign(last, merged, { t: s.t });
    this.size += s.del.length + s.ins.length;
    this.#trim();
    return true;
  }

  /**
   * A point in the history that squash() joins the steps after into one (a vim command and
   * the typing of the insert mode it began: one step, as in Vim).
   */
  mark() {
    // (what is typed next must not join the step before)
    const last = this.done.at(-1);
    if (last) last.sealed = true;
    return { n: this.done.length, step: this.done.at(-1) ?? null, text: this.text, history: this.done, trimmed: this.trimmed };
  }

  /** The steps since mark `m` become one, if the history still goes through it (no undo past it, no reset, nothing trimmed). */
  squash(m) {
    if (!m || m.history !== this.done || m.trimmed !== this.trimmed || this.done.length - m.n < 2) return;
    if ((this.done[m.n - 1] ?? null) !== m.step) return;
    const steps = this.done.splice(m.n);
    for (const s of steps) this.size -= s.del.length + s.ins.length;
    const step = { ...diffSpan(m.text, this.text), kind: '', t: this.now() };
    if (!step.del && !step.ins) return;
    this.done.push(step);
    this.size += step.del.length + step.ins.length;
  }

  #trim() {
    while (this.done.length > 1 && (this.done.length > this.limit || this.size > this.chars)) {
      const s = this.done.shift();
      this.size -= s.del.length + s.ins.length;
      this.trimmed = (this.trimmed || 0) + 1;
    }
  }

  /**
   * Undoes the last step: returns the edit to make ({at, remove, insert}: replace `remove`
   * characters at `at` with `insert}) and the selection after it ([start, end]: the text put
   * back, selected), or null when there is nothing to undo.
   */
  undo() {
    const s = this.done.pop();
    if (!s) return null;
    this.size -= s.del.length + s.ins.length;
    this.undone.push(s);
    this.text = this.text.slice(0, s.at) + s.del + this.text.slice(s.at + s.ins.length);
    return { at: s.at, remove: s.ins.length, insert: s.del, select: [s.at, s.at + s.del.length], text: this.text };
  }

  /** Makes the last step undone again: as undo(), the caret after what it put in. */
  redo() {
    const s = this.undone.pop();
    if (!s) return null;
    this.done.push(s);
    this.size += s.del.length + s.ins.length;
    this.text = this.text.slice(0, s.at) + s.ins + this.text.slice(s.at + s.del.length);
    const end = s.at + s.ins.length;
    return { at: s.at, remove: s.del.length, insert: s.ins, select: [end, end], text: this.text };
  }
}

/**
 * Whether the key `k` is undo or redo in a text field: 'undo', 'redo' or null. Ctrl+Z,
 * Ctrl+Shift+Z and Ctrl+Y; ⌘Z and ⇧⌘Z on a Mac.
 */
export function undoShortcut(k, mac = false) {
  const cmd = mac ? k.metaKey && !k.ctrlKey : k.ctrlKey && !k.metaKey;
  if (!cmd || k.altKey) return null;
  // the letter the layout gives, or (a layout without Latin letters) the key's place
  const key = /^[a-z]$/i.test(k.key) ? k.key.toLowerCase() : (/^Key([A-Z])$/.exec(k.code || '')?.[1] || '').toLowerCase();
  if (key === 'z') return k.shiftKey ? 'redo' : 'undo';
  if (!mac && !k.shiftKey && key === 'y') return 'redo';
  return null;
}
