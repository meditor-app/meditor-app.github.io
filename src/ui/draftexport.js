// The drafts exported to a file, and imported from one.

import { escapeHtml } from '../markdown.js';
import { bytesToBase64, base64ToBytes } from '../github.js';
import { textSize } from '../history.js';
import {
  exportData, exportName, parseImport, planImport, planSummary, applyImport, MAX_FILE, IMAGE_TYPES,
} from '../transfer.js';
import { diffHtml } from './commit.js';
import { $, K, store, toast, el } from './context.js';
import { docId } from './document.js';
import { asStored, toBin, reopenDoc, toggleButton } from './drafthistory.js';
import { idbDo } from './idb.js';
import { saveDraftNow } from './keepdrafts.js';
import { imageId } from './paste.js';
import { renderTree } from './tree.js';
import { setHtml } from './html.js';

// ---------------------------------------------------------------- export and import
//
// Every draft, the scratchpad and the pasted images, in one JSON file (transfer.js), to carry
// to another browser or keep aside; nothing of the sign-in. Importing one shows what it holds
// beside what is here, and takes a draft that differs from the one here only if the user
// ticks it, putting the one here into the bin.

/** The drafts stored in this browser, as {key, text, sha, at}. */
function storedDrafts() {
  const out = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k.startsWith(K.draft)) continue;
      const d = asStored(store.get(k));
      if (d) out.push({ key: k, text: d.text, sha: d.sha, at: d.at });
    }
  } catch { /* no storage */ }
  return out;
}

async function blobBase64(blob) {
  return bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
}

export async function exportDrafts() {
  saveDraftNow();
  const list = storedDrafts();
  const scratch = asStored(store.get(K.scratch));
  const recs = await idbDo('readonly', (s) => s.getAll()).catch(() => []);
  const images = [];
  for (const r of recs) {
    if (!r.blob || !IMAGE_TYPES.includes(r.blob.type)) continue;
    images.push({ doc: r.doc, path: r.path, rel: r.rel, type: r.blob.type, base64: await blobBase64(r.blob), at: r.at });
  }
  const now = Date.now();
  const data = exportData({ drafts: list, scratch, images }, now);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }));
  a.download = exportName(now);
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  const n = data.drafts.length;
  const parts = [`${n} draft${n === 1 ? '' : 's'}`];
  if (data.scratch) parts.push('the scratchpad');
  if (data.images.length) parts.push(`${data.images.length} image${data.images.length === 1 ? '' : 's'}`);
  toast(`Exported ${parts.join(', ')} to ${escapeHtml(a.download)} (nothing of your sign-in).`, 8000);
}

let importRows = null;

export async function importDrafts(file) {
  $('signinDlg').close();
  if (file.size > MAX_FILE) {
    toast(`${escapeHtml(file.name)} is too large to be meditor’s drafts.`, 8000, { error: true });
    return;
  }
  const r = parseImport(await file.text());
  if (r.error) {
    toast(`${escapeHtml(file.name)}: ${escapeHtml(r.error)}`, 10000, { error: true });
    return;
  }
  saveDraftNow();
  const local = {
    drafts: new Map(storedDrafts().map((d) => [d.key, d])),
    scratch: asStored(store.get(K.scratch)),
    images: new Set(await idbDo('readonly', (s) => s.getAllKeys()).catch(() => [])),
  };
  importRows = planImport(r.data, local);
  $('importFrom').textContent = file.name;
  renderImport();
  $('importError').hidden = true;
  $('importDlg').showModal();
}

function renderImport() {
  const rows = importRows;
  $('importSummary').textContent = rows.length
    ? `It holds ${rows.length} draft${rows.length === 1 ? '' : 's'}: ${planSummary(rows)}.`
    : 'It holds no drafts.';
  const ul = $('importList');
  ul.replaceChildren();
  for (const row of rows) {
    const li = el('li');
    const what = el('span', 'what');
    const imgs = row.images.length ? `${row.images.length} image${row.images.length === 1 ? '' : 's'}` : '';
    const state = { new: 'new here', same: 'identical to yours: nothing to do', differs: 'different from yours' }[row.status];
    what.append(el('b', 'mono', row.path),
      el('span', 'note', [row.where, state, textSize(row.incoming.text), imgs].filter(Boolean).join(' · ')));
    li.append(what);
    if (row.status !== 'same') {
      const label = el('label', 'toggle');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = row.take;
      box.addEventListener('change', () => { row.take = box.checked; });
      label.append(box, row.status === 'new' ? ' import' : ' replace yours (yours goes to the bin)');
      li.append(label);
    }
    if (row.status === 'differs') {
      const pre = el('pre', 'diff');
      pre.hidden = true;
      const show = toggleButton('changes', pre, () => { setHtml(pre, diffHtml(row.mine.text, row.incoming.text, [], '')); });
      show.title = 'how the imported draft differs from yours';
      li.append(show, pre);
    }
    ul.append(li);
  }
  $('importGo').disabled = !rows.some((r) => r.status !== 'same' || r.images.length);
}

export async function doImport() {
  const plan = applyImport(importRows, Date.now());
  const open = docId();
  saveDraftNow();
  for (const b of plan.bin) await toBin(b.key, b.draft, 'replaced by an import').catch(() => {});
  const failed = [];
  for (const p of plan.put) if (!store.set(p.key, p.value)) failed.push(p.key);
  if (plan.images.length) {
    await idbDo('readwrite', (s) => {
      for (const i of plan.images) {
        s.put({ id: imageId(i.doc, i.path), doc: i.doc, path: i.path, rel: i.rel, blob: new Blob([base64ToBytes(i.base64)], { type: i.type }), at: i.at });
      }
    }).catch(() => failed.push('images'));
  }
  $('importDlg').close();
  importRows = null;
  renderTree();
  // the open document's draft was imported: it is opened again, and offered as on opening
  if (plan.put.some((p) => p.key === open && !failed.includes(p.key))) reopenDoc();
  const n = plan.put.length - failed.filter((k) => k !== 'images').length;
  const binned = plan.bin.length ? ` ${plan.bin.length} of yours went to the bin (draft history…).` : '';
  toast(failed.length
    ? `Imported ${n} of ${plan.put.length} drafts: this browser’s storage is full.${binned}`
    : `Imported ${n} draft${n === 1 ? '' : 's'}${plan.images.length ? ` and ${plan.images.length} image${plan.images.length === 1 ? '' : 's'}` : ''}.${binned}`, 10000, { error: failed.length > 0 });
}
