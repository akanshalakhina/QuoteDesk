import { $, I, api, esc } from './ui.js';

const formats = [
  ['pdf', 'PDF', 'Print or share a page-by-page report'],
  ['xlsx', 'Excel', 'Sort and calculate in a workbook'],
  ['csv', 'CSV', 'Import into a spreadsheet'],
  ['json', 'JSON', 'Use structured data in another app'],
];
const allLabels = {
  history: 'All history', quotes: 'All active quotes', discarded: 'All discarded quotes',
  reminders: 'All outstanding invoices', review: 'All review drafts', archive: 'All archived drafts',
};

// Rebind after a search so the menu always refers to the rows on this screen.
export function exportMenu(view, { kind, visible, all = visible, selected = () => [], label = kind }) {
  const target = $('[data-report-actions]', view) || $('.head', view);
  let button = $('[data-export]', target);
  if (!button) {
    button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn export-trigger';
    button.dataset.export = '';
    button.innerHTML = `${I.download}Export${I.down}`;
    target.append(button);
  }
  button.disabled = !visible.length;
  button.title = visible.length ? 'Choose a file type and records' : 'No records to export';
  function bind(trigger) {
    trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.setAttribute('aria-controls', 'dlg');
    trigger.onclick = () => {
      const picked = selected();
      const choices = [];
      if (picked.length) choices.push(['selected', 'Selected rows', picked]);
      if (visible.length < all.length) choices.push(['filtered', 'Filtered results', visible]);
      choices.push(['all', allLabels[label], all]);
      openExport(trigger, kind, choices);
    };
  }
  bind(button);
  const pickedButton = $('[data-export-selected]', view);
  if (pickedButton) bind(pickedButton);
}

function openExport(trigger, kind, choices) {
  const dialog = $('#dlg');
  if (dialog.open) return;
  const controller = new AbortController();
  const { signal } = controller;
  dialog.classList.add('export-flyout');
  dialog.setAttribute('aria-labelledby', 'export-title');
  dialog.innerHTML = `<form class="export-options">
    <header><h2 id="export-title">Export records</h2>
      <button type="button" class="ghostbtn" aria-label="Close export" data-cancel>${I.x}</button></header>
    <label class="f">Records<select name="scope" class="in" data-export-scope>
      ${choices.map(([value, caption, rows]) => `<option value="${value}">${esc(caption)} (${rows.length.toLocaleString('en-IN')})</option>`).join('')}
    </select></label>
    <fieldset><legend>File type</legend>
      ${formats.map(([ext, name, hint], i) => `<label class="export-kind" data-format="${ext}">
        <span class="export-sheet" aria-hidden="true">${ext.toUpperCase()}</span>
        <span><strong>${name}</strong><small>${hint}</small></span>
        <input type="radio" name="format" value="${ext}" ${i === 0 ? 'checked' : ''} aria-label="${name}">
      </label>`).join('')}
    </fieldset>
    <div role="alert" class="ferr" data-err hidden></div>
    <button type="submit" class="primary" data-download>${I.download}<span aria-live="polite"></span></button>
  </form>`;
  const form = $('form', dialog), submit = $('[data-download]', form), error = $('[data-err]', form);
  const scope = form.elements.scope, fileType = form.elements.format;
  const text = $('span', submit);
  function update() {
    error.hidden = true;
    const [, name] = formats.find(([ext]) => ext === fileType.value);
    text.textContent = `Download ${name}`;
  }
  function position() {
    if (window.matchMedia('(max-width: 599px)').matches) return;
    const rect = trigger.getBoundingClientRect();
    const { offsetWidth: w, offsetHeight: h } = dialog;
    const top = rect.bottom + h + 20 <= innerHeight ? rect.bottom + 8 : rect.top - h - 8;
    const y = top >= 12 ? top : Math.max(12, innerHeight - h - 12);
    const x = Math.max(12, Math.min(rect.right - w, innerWidth - w - 12));
    dialog.style.setProperty('--export-x', `${x}px`);
    dialog.style.setProperty('--export-y', `${y}px`);
  }
  const close = () => dialog.close();
  $('[data-cancel]', dialog).onclick = close;
  dialog.addEventListener('click', e => {
    if (e.target === dialog) close();
  }, { signal });
  window.addEventListener('hashchange', close, { signal });
  window.addEventListener('resize', position, { signal });
  dialog.addEventListener('close', () => {
    controller.abort();
    trigger.setAttribute('aria-expanded', 'false');
    dialog.classList.remove('export-flyout');
    dialog.style.removeProperty('--export-x');
    dialog.style.removeProperty('--export-y');
    dialog.removeAttribute('aria-labelledby');
    form.remove();
  }, { once: true });
  form.onchange = () => { update(); position(); };
  form.onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled) return;
    const format = fileType.value;
    const rows = choices.find(([value]) => value === scope.value)[2];
    const controls = $('fieldset', form);
    error.hidden = true;
    controls.disabled = scope.disabled = submit.disabled = true;
    text.textContent = 'Preparing file…';
    try {
      const file = await api('/api/admin/export', {
        method: 'POST', signal, download: true, body: { kind, format, keys: rows.map(row => row.exportKey) },
      });
      if (!dialog.open || !form.isConnected || !trigger.isConnected || signal.aborted) return;
      const link = document.createElement('a');
      link.href = URL.createObjectURL(file);
      link.download = `quotedesk-${kind}-${new Date().toISOString().slice(0, 10)}.${format}`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
      close();
    } catch (ex) {
      if (signal.aborted) return;
      controls.disabled = scope.disabled = submit.disabled = false;
      update();
      error.textContent = ex.message;
      error.hidden = false;
      position();
    }
  };
  update();
  trigger.setAttribute('aria-expanded', 'true');
  dialog.showModal();
  position();
  scope.focus({ preventScroll: true });
}
