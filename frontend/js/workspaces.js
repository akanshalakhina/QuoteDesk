import { $, api, esc, I, openDialog, KEEP_DIALOG_OPEN, toast } from './ui.js';
import { clearTab, recall } from './session.js';

const badges = { owner: 'Owner', admin: 'Admin', staff: 'Staff' };
const active = me => me.workspaces?.find(space => space.id === me.workspaceId);
let changedForm = null;
const hasEdits = () => !!(changedForm?.isConnected || recall('draft'));

// Quote drafts survive navigation. Check them even if the person is now
// on another screen. Other unsaved forms only matter while still connected.
export function watchWorkspaceForms(view) {
  view.addEventListener('input', event => {
    if (event.target.matches('input[type=search]')) return;
    const form = event.target.closest('.staff-panel, form');
    if (form) changedForm = form;
  });
  view.addEventListener('click', event => {
    if (event.target.closest('[data-remove-staff]')) changedForm = event.target.closest('.staff-panel');
  }, true);
  view.addEventListener('change', event => {
    if (event.target.closest('.staff-rule')) changedForm = event.target.closest('.staff-panel');
  });
}

export function picker(me, canCreate = me.admin === true) {
  const space = active(me);
  if (!space) return '';
  const multiple = me.workspaces.length > 1;
  const enabled = multiple || canCreate;
  const title = multiple ? 'Switch workspace' : space.role === 'staff' ? 'My workspace' : 'Business';
  return `<div class="workspace-title"><label ${enabled ? 'for="workspaceChoice"' : ''}>${title}</label>
      ${canCreate ? `<button type="button" data-create-space aria-label="Create a separate business" title="Create a separate business">${I.plus}</button>` : ''}</div>
    <div class="workspace-choice">
      <span class="workspace-symbol" aria-hidden="true">${space.role === 'staff' ? I.shield : I.building}</span>
      <span class="workspace-current"><strong>${esc(space.name)}</strong><small>${badges[space.role]}</small></span>
      ${enabled ? `${I.down}
      <select id="workspaceChoice" data-switch-space title="${esc(space.name)} · ${badges[space.role]}">
        ${me.workspaces.map(row => `<option value="${esc(row.id)}" ${row.id === me.workspaceId ? 'selected' : ''}>${esc(row.name)} · ${badges[row.role]}</option>`).join('')}
        ${canCreate ? '<option value="new">＋ Create separate business…</option>' : ''}
      </select>` : ''}
    </div>`;
}

async function enter(body, destination = '#overview') {
  const create = Object.hasOwn(body, 'name');
  const result = await api(create ? '/api/workspaces' : '/api/workspaces/switch', { method: 'POST', body });
  if (!result.ok) throw new Error('Could not open this workspace. Refresh and try again.');
  clearTab();
  try {
    sessionStorage.removeItem('quotedesk-return');
  } catch { /* Private browsing. */ }
  document.body.classList.add('checking-session');
  window.history.replaceState(null, '', '/' + destination);
  location.reload();
}

// Never let an emailed link silently change the workspace in other tabs.
export function offerReminderWorkspace(host, me, id) {
  const next = me.workspaces?.find(row => row.id === id && ['admin', 'owner'].includes(row.role));
  const title = next ? `Reminders for ${esc(next.name)}` : 'Workspace unavailable';
  const prompt = next ? 'Switch to this workspace to check its live payment balances.' :
    'Open this link with the account that received the email.';
  host.innerHTML = `<section class="card"><h1>${title}</h1><p>${prompt}</p>
    ${next ? `<p class="muted">Switching clears unsaved drafts in this browser.</p>
      <button type="button" class="primary" data-open-reminders>Switch &amp; view reminders</button>` :
      '<a href="#overview">Back to overview</a>'}</section>`;
  const button = $('[data-open-reminders]', host);
  if (button) button.onclick = async () => {
    button.disabled = true;
    try {
      await enter({ id: next.id }, '#reminders');
    } catch (error) {
      button.disabled = false;
      toast(error.message, 'err');
    }
  };
}

function confirmCreate() {
  openDialog({
    title: 'Create a separate business', confirm: 'Create & open',
    body: `<p class="muted">This starts an independent business with a fresh rate card. To create a private workspace for a staff member, use Staff workspaces instead.</p>
      <label class="f">Business name<input class="in" name="name" maxlength="80" required autocomplete="off" placeholder="e.g. Studio North"></label>
      <p class="help">You’ll be the owner. You can rename the workspace later in Admin.</p>
      ${hasEdits() ? '<p class="notice">Unsaved edits and drafts in this tab will be discarded.</p>' : ''}`,
    onSubmit: async (values, form) => {
      if (!form.reportValidity()) return KEEP_DIALOG_OPEN;
      const name = values.get('name').trim();
      if (!name) throw new Error('Enter a name for the workspace.');
      await enter({ name });
    },
  });
}

export function bindPicker(host, me) {
  const select = $('[data-switch-space]', host);
  if (!select) return;
  const create = $('[data-create-space]', host);
  if (create) create.onclick = confirmCreate;
  select.onchange = async () => {
    const id = select.value;
    select.value = me.workspaceId;
    if (id === 'new' && me.admin && create) return confirmCreate();
    const next = me.workspaces.find(row => row.id === id);
    if (!next || id === me.workspaceId) return;
    if (hasEdits()) {
      return openDialog({ title: 'Switch workspace?', confirm: 'Discard & switch',
        body: `<p>Unsaved edits and drafts in this tab will be lost. Open <strong>${esc(next.name)}</strong>?</p>`,
        onSubmit: () => enter({ id }) });
    }
    select.disabled = true;
    try {
      await enter({ id });
    } catch (error) {
      select.disabled = false;
      toast(error.message, 'err');
    }
  };
}

export function showWorkspace(me) {
  const host = $('[data-workspace-dock]');
  const space = active(me);
  host.hidden = !space;
  host.innerHTML = picker(me);
  $('[data-business-name]').textContent = space?.name || 'Workspace';
  $('[data-mobile-business]').textContent = space?.name || 'QuoteDesk';
  if (space) bindPicker(host, me);
}
