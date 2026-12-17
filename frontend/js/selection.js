import { $, $$, esc, inr, api, openDialog, toast } from './ui.js';

export function copyForClient(q) {
  const custom = q.extraction.custom || [];
  openDialog({ title: `Copy ${q.number} for another client`, confirm: 'Create review draft',
    body: `<div class="fields"><p>Copies service quantities, complexity and delivery using current rates. No recipient, payments or prior approval will be reused.</p>
      <label class="f">New client name<input class="in" name="name" maxlength="80" autocomplete="off" required></label>
      <label class="f">Email (optional)<input class="in" type="email" name="email" placeholder="client@example.com"></label>
      <label class="f">Company (optional)<input class="in" name="company" maxlength="120"></label>
      ${q.adjustment ? '<label class="check"><input type="checkbox" name="includeDiscount"> Also apply the previous admin discount</label>' : ''}
      ${custom.length ? `<div>Custom items: ${custom.map(c => `${esc(c.description)} · ${inr(c.amount)}`).join('; ')}</div>
        <label class="check"><input type="checkbox" name="confirmCustom" required> These descriptions and amounts are suitable for the new client.</label>` : ''}</div>`,
    onSubmit: async (fd, form) => {
      if (!form.reportValidity()) throw new Error('Check the client details.');
      const draft = await api(`/api/quotes/${encodeURIComponent(q.id)}/copy`, {method:'POST', body:{
        ...Object.fromEntries(fd), includeDiscount: fd.has('includeDiscount'), confirmCustom: fd.has('confirmCustom'),
      }});
      toast(`${draft.number} created for review. No email sent.`);
      location.hash = `quote-${draft.id}`;
    },
  });
}

const selectionOf = rows => rows.map(q => ({ id: q.id, number: q.number, status: q.status, total: q.pricing.total }));

function moveQuotes(rows, restore, after) {
  const count = `${rows.length} draft${rows.length === 1 ? '' : 's'}`;
  const action = restore ? 'Restore' : 'Move to Discarded';
  openDialog({
    title: restore ? `Restore ${count}?` : `Move ${count} to Discarded?`,
    confirm: action, danger: !restore,
    body: `<p>${rows.map(q => esc(q.number)).join(', ')}</p><p>${restore ? 'These drafts will return to the review desk. They will not be sent.' : 'Restore eligible drafts from Quotes → Discarded. Nothing is permanently deleted.'}</p>`,
    onSubmit: async () => {
      await api('/api/admin/delete-quotes', { method: 'POST', body: {
        mode: restore ? 'restore' : 'discard', records: selectionOf(rows),
      } });
      toast(restore ? 'Drafts restored for review.' : 'Drafts moved to Discarded.');
      after();
    },
  });
}

export async function deleteQuotes(rows, after) {
  let windowOpen;
  try {
    const result = await api('/api/admin/delete-window');
    windowOpen = result.until > Date.now() + 5000;
  } catch (e) { return toast(e.message, 'err'); }
  openDialog({ title: `Permanently delete ${rows.length} unbilled quote${rows.length === 1 ? '' : 's'}?`, danger: true, confirm: 'Delete forever',
    body: `<p>${rows.map(q => esc(q.number)).join(', ')}</p><p>Only unsent quotes can be deleted. This cannot be undone.</p>
      ${windowOpen ? '<p class="notice">Deletion permission was recently verified on this device. You must still confirm this selection.</p>' : `
        <label class="f">Admin password<input class="in" name="current" type="password" autocomplete="current-password" required></label>
        <label class="check"><input name="remember" type="checkbox"> Allow deletion confirmations without retyping for ten minutes on this device</label>`}`,
    onSubmit: async (fd, form) => {
      if (!form.reportValidity()) throw new Error('Enter the administrator password.');
      await api('/api/admin/delete-quotes', {method:'POST', body:{
        current:fd.get('current'), remember:fd.has('remember'), useWindow:windowOpen,
        mode:'permanent', records:selectionOf(rows),
      }});
      toast('Selected quotations deleted.');
      after();
    },
  });
}

// Selection is scoped to the filtered view. Hidden rows can never be exported by mistake.
export function selectRows(view, data, canManage, kind = 'quotes', reload) {
  const table = $('.list', view);
  if (!table || !canManage || !data.length) return;
  const history = kind === 'history';
  const restoring = !history && data.every(item => item.status === 'discarded');
  const rows = $$('tbody tr', table);
  const groups = [...new Set(data.map(item => history ? item.type : item.status))];
  const bar = document.createElement('div');
  bar.className = 'selection-tools';
  bar.innerHTML = `<label class="check"><input type="checkbox" data-select-all> Select all ${rows.length}</label>
    <select class="in" data-select-group aria-label="Choose records on this page">
      <option value="">Choose records…</option><option value="invert">Invert selection</option>
      ${!history ? '<option value="eligible">Eligible drafts only</option>' : ''}
      ${groups.map((key, i) => `<option value="${i}">Only ${esc(key.replaceAll('_', ' '))}</option>`).join('')}
    </select>
    <span class="help" data-count-selected role="status">No records selected</span>
    <button type="button" class="btn sm" data-clear-selection hidden>Clear</button>
    ${!history && reload ? `<button type="button" class="btn sm ${restoring ? '' : 'danger'}" data-delete-selected disabled>${restoring ? 'Restore selected' : 'Delete selected'}</button>
    ${restoring ? '<button type="button" class="btn sm danger" data-permanent disabled>Delete permanently</button>' : ''}` : ''}
    <button type="button" class="btn sm" data-export-selected disabled>Export selected</button>`;
  table.closest('.tablecard').prepend(bar);
  $('thead tr', table).insertAdjacentHTML('afterbegin', '<th scope="col" class="select-cell"><span class="sr-only">Select</span></th>');
  const all = $('[data-select-all]', bar);
  const clear = $('[data-clear-selection]', bar);
  const download = $('[data-export-selected]', bar);
  const selected = new Set();
  const remove = $('[data-delete-selected]', bar);
  const permanent = $('[data-permanent]', bar);
  const selection = () => [...selected].map(i => data[i]);
  if (remove) remove.onclick = () => moveQuotes(selection(), restoring, reload);
  if (permanent) permanent.onclick = () => deleteQuotes(selection(), reload);
  function refresh() {
    all.indeterminate = selected.size > 0 && selected.size < rows.length;
    all.checked = selected.size === rows.length;
    clear.hidden = !selected.size;
    download.disabled = !selected.size;
    if (remove) {
      remove.disabled = !selected.size || selected.size > 100 || [...selected].some(i => !data[i].canRemove);
      if (permanent) permanent.disabled = remove.disabled;
      remove.title = remove.disabled ? 'Select up to 100 unsent quotes with no payments or queued emails.' : '';
    }
    const amounts = new Map();
    for (const i of selected) {
      const key = history ? data[i].type : 'quoted';
      const amount = history ? data[i].amount : data[i].pricing.total;
      amounts.set(key, (amounts.get(key) || 0) + amount);
    }
    // Do not add a quote, its invoice and its payments together as revenue.
    const totals = [...amounts].map(([type, total]) => `${type}: ${inr(total)}`).join(' · ');
    $('[data-count-selected]', bar).textContent = selected.size ? `${selected.size} selected · ${totals}` : 'No records selected';
  }
  const boxes = rows.map((row, i) => {
    const label = `${data[i].number} ${history ? data[i].type + ' ' + data[i].at : data[i].client.name}`;
    row.insertAdjacentHTML('afterbegin', `<td class="select-cell"><label><input type="checkbox" data-select-row aria-label="Select ${esc(label)}"></label></td>`);
    const box = $('[data-select-row]', row);
    box.onchange = () => {
      if (box.checked) selected.add(i);
      else selected.delete(i);
      row.classList.toggle('chosen', box.checked);
      refresh();
    };
    return box;
  });
  function choose(predicate) {
    boxes.forEach((box, i) => {
      box.checked = predicate(data[i], selected.has(i));
      rows[i].classList.toggle('chosen', box.checked);
      if (box.checked) selected.add(i);
      else selected.delete(i);
    });
    refresh();
  }
  all.onchange = () => choose(() => all.checked);
  clear.onclick = () => choose(() => false);
  $('[data-select-group]', bar).onchange = event => {
    const selection = event.target.value;
    if (selection === 'eligible') choose(item => !!item.canRemove);
    else if (selection === 'invert') choose((item, before) => !before);
    else if (selection !== '') choose(item => (history ? item.type : item.status) === groups[Number(selection)]);
    event.target.value = '';
  };
  download.onclick = () => {
    const header = history ? ['Time (ISO)', 'Type', 'Quote', 'Invoice', 'Client', 'Company', 'Details', 'Reference', 'Amount (INR)']
      : ['Quote', 'Invoice', 'Client', 'Company', 'Status', 'Created (ISO)', 'Quoted (INR)', 'Received (INR)', 'Balance due (INR)'];
    const cells = data.filter((_, i) => selected.has(i)).map(row => history
      ? [row.at, row.type, row.number, row.invoice, row.client, row.company, row.text, row.ref, row.amount]
      : [row.number, row.invoiceNumber, row.client.name, row.client.company, row.status, row.createdAt, row.pricing.total, row.paidAmount || 0, row.balance]);
    const csv = [header, ...cells].map(row => row.map(csvField).join(',')).join('\r\n');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }));
    link.download = `quotedesk-${kind}-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };
}
// Match the full history export's text handling, but quote every cell in a
// selection. Normalise only for the prefix check, not the displayed name.
export function csvField(value) {
  const raw = String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b\u202a-\u202e\u2066-\u2069]/g, '');
  const text = /^[\s\p{Cf}]*[=+@\-\t\r\n]/u.test(raw.normalize('NFKC')) ? "'" + raw : raw;
  return `"${text.replaceAll('"', '""')}"`;
}
