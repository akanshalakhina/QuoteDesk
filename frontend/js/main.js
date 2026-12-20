import { api, esc, I, $, $$, onOffline, onSignedOut, stageOf, isDraft, toast } from './ui.js';
import { overview, bindOverview, profileMarkup } from './views/overview.js';
import { watchSession, openTab, clearTab, remember, recall } from './session.js';
import { newQuote, restoreDraft } from './views/newquote.js';
import { review } from './views/review.js';
import { quotes } from './views/quotes.js';
import { detail } from './views/detail.js';
import { settings, publicPricing } from './views/settings.js';
import { templateView } from './views/templates.js';
import { history } from './views/history.js';
import { admin, staffReview } from './views/admin.js';
import { reminders } from './views/reminders.js';
import { login, personalPortal } from './views/login.js';
import { showWorkspace, watchWorkspaceForms, offerReminderWorkspace } from './workspaces.js';

// The CSP blocks inline style attributes. Data-driven sizes (progress bars) and
// chart segments are set through the CSSOM from numeric data attributes only.
const percentOf = (value) => Math.max(0, Math.min(100, Number(value) || 0));
function applyGeometry(node) {
  if (!node || typeof node.querySelectorAll !== 'function' || !node.dataset) return;
  for (const el of [node, ...node.querySelectorAll('[data-w],[data-ring]')]) {
    if (el.dataset.w !== undefined) el.style.width = `${percentOf(el.dataset.w)}%`;
    if (el.dataset.ring !== undefined) {
      const ends = el.dataset.ring.split(',').filter(Boolean).map(percentOf);
      let start = 0;
      const stops = ends.map((end, i) => {
        const stop = `var(--slice-${i}) ${start}% ${end}%`;
        start = end;
        return stop;
      });
      el.style.background = stops.length ? `conic-gradient(${stops.join(',')})` : 'var(--ov-track)';
    }
  }
}
if (typeof MutationObserver === 'function') {
  new MutationObserver((records) => records.forEach((r) => r.addedNodes.forEach(applyGeometry)))
    .observe(document.body, { childList: true, subtree: true });
}
applyGeometry(document.body);

const view = $('#view');
watchWorkspaceForms(view);
let rateCard = null;
let team = null;
let current = null; // view handle with optional tick()

// ---------- static chrome ----------
const NAV = { overview: [I.overview, 'Overview'], review: [I.inbox, 'Review desk'], archive: [I.archive, 'Archive'], quotes: [I.file, 'Quotes'], history: [I.clock, 'History'], reminders: [I.bell, 'Reminders'], settings: [I.sliders, 'Rate card'], admin: [I.shield, 'Admin'], invite: [I.member, 'Staff workspaces'] };
$$('.nav a').forEach((a) => { const [ic, label] = NAV[a.dataset.nav]; a.innerHTML = `${ic}<span>${label}</span>${a.dataset.nav === 'reminders' ? '<span class="count" data-reminder-count></span>' : a.dataset.nav === 'review' ? '<span class="count" data-count></span>' : a.dataset.nav === 'archive' ? '<span class="count" data-archive-count></span>' : ''}`; });
$('.newbtn').innerHTML = `${I.plus}New quote`;
$('#openNav').innerHTML = I.menu;
$('#closeNav').innerHTML = I.x;
$('#mNew').innerHTML = I.plus;
$('[data-signout]').innerHTML = `${I.logout}Sign out`;
$('[data-signout]').addEventListener('click', async () => {
  try {
    if (team?.workspace !== 'guest') await api('/api/team/logout', { method: 'POST' });
    // An intentional sign-out must not remember a private page as an idle
    // timeout when this tab receives the cross-tab sign-out notification.
    stopSession();
    takeReturn();
    clearTab();
    location.replace('/');
  } catch (ex) { toast(ex.message, 'err'); }
});

const side = $('#side'), scrim = $('#scrim');
const setNav = (open) => { side.classList.toggle('open', open); scrim.hidden = !open; };
$('#openNav').addEventListener('click', () => setNav(true));
$('#closeNav').addEventListener('click', () => setNav(false));
scrim.addEventListener('click', () => setNav(false));
side.addEventListener('click', event => {
  if (side.classList.contains('open') && event.target.closest('a')) setNav(false);
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && side.classList.contains('open')) setNav(false); });

// rows that link somewhere: click or Enter
view.addEventListener('click', (e) => {
  if (e.target.closest('a,button,input,select,textarea,label')) return;
  const tr = e.target.closest('[data-href]');
  if (tr) location.hash = tr.dataset.href.slice(1);
});
view.addEventListener('keydown', (e) => {
  const tr = e.target.closest('[data-href]');
  if (e.target.closest('a,button,input,select,textarea,label')) return;
  if (tr && e.key === 'Enter') location.hash = tr.dataset.href.slice(1);
});

// ---------- offline banner + reconnect ----------
let offline = false, retry;
onOffline((isOff) => {
  if (isOff === offline) return;
  offline = isOff;
  $('#offline').hidden = !isOff;
  clearInterval(retry);
  if (isOff && team?.workspace === 'team') retry = setInterval(() => {
    if (!document.hidden && !locked.on) api('/api/stats').then(() => route(true)).catch(() => {});
  }, 15000);
});

// ---------- sidebar counts ----------
async function refreshNav(records) {
  if (team?.workspace !== 'team') return;
  try {
    const qs = Array.isArray(records) ? records : await api('/api/quotes');
    if (team?.workspace !== 'team') return;
    if (team.admin) $('[data-reminder-count]').textContent = qs.filter(q => q.status === 'accepted' && q.invoiceNumber && q.balance > 0).length || '';
    const open = qs.filter(q => isDraft(q) && q.reviewBucket !== 'archive');
    $('[data-archive-count]').textContent = qs.filter(q => q.reviewBucket === 'archive').length || '';
    const risk = open.some((q) => stageOf(q) !== 'on_track');
    const c = $('[data-count]');
    c.textContent = open.length || '';
    c.classList.toggle('risk', risk);
    c.title = risk ? 'Some drafts are past the 40 minute alert' : '';
    return qs;
  } catch { /* offline banner covers it */ }
}

// Public navigation uses the real shell. Never request business data for a guest,
// never imply that an unverified total is zero, and never mint a session here.
function guestView(name) {
  const pages = {
    archive: ['Archive', 'High-value enquiries awaiting manual approval are visible to the verified team.'],
    review: ['Review desk', 'Review reasons and suggested costs are private to the team.'],
    quotes: ['Quotes', 'Quotations and invoices are private. Sign in to view the records you can access.'],
    quote: ['Quote details', 'Use the link in your invoice email, or verify your account to view this record.'],
    history: ['History', 'Sales history, payments and transaction references are private.'],
    new: ['New quote', 'Only the owner and approved staff can create quotes.'],
  };
  const [title, description] = pages[name] || ['Workspace', 'Choose a section in the sidebar.'];
  view.innerHTML = `<div class="head"><div><h1>${title}</h1><p>Guest workspace</p></div></div>
    <p class="muted">${description}</p>`;
  document.title = `${title} · QuoteDesk`;
}

// Each Overview request renders off-screen first. A slow sync cannot replace
// a page the user has since opened, or restore the previous user's content.
let routeVersion = 0;
async function showOverview(version, soft) {
  const account = team;
  const mount = document.createElement('div');
  const active = () => !locked.on && account === team && routeVersion === version;
  if (!soft) {
    document.title = 'Overview · QuoteDesk';
    view.innerHTML = '<div class="ov-loading" role="status">Loading overview…</div>';
  }
  try {
    let records;
    if (account.workspace === 'guest') await publicPricing(mount, { overview: true });
    else if (account.workspace === 'personal') await personalPortal(mount, account, 'overview');
    else records = await overview(mount, { account, canManage: account.admin === true });
    if (!active()) return;
    const previous = soft ? $('[data-ov-list]', view)?.value : recall('overviewList');
    const keepSetup = soft ? $('details[data-ov-setup]', view)?.open : undefined;
    const focus = soft && view.contains(document.activeElement) ? document.activeElement?.dataset?.ovFocus : null;
    view.replaceChildren(mount);
    if (records) refreshNav(records);
    bindOverview(mount, () => route(true), previous);
    const setup = $('details[data-ov-setup]', mount);
    if (setup) {
      const open = keepSetup ?? recall('setupOpen');
      if (open !== undefined) setup.open = open;
      setup.ontoggle = () => { if (setup.isConnected) remember('setupOpen', setup.open); };
    }
    if (focus) $(`[data-ov-focus="${focus}"]`, mount)?.focus({ preventScroll: true });
    if (!soft) {
      view.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    }
  } catch (error) {
    if (!active()) return;
    if (soft) return toast('Could not sync. Still showing the previous overview.', 'err');
    view.innerHTML = `<div class="card"><div class="empty"><b>Could not load overview</b><span>${esc(error.message)}</span><button class="btn" data-retry>Try again</button></div></div>`;
    $('[data-retry]', view)?.addEventListener('click', route);
  }
}

// ---------- router ----------
// #overview  #new  #review  #quotes[-filter]  #quote-<id>  #settings[-catalog]
async function route(soft = false) {
  if (soft instanceof Event) soft = false;
  const version = ++routeVersion;
  const h = (location.hash || '#overview').slice(1);
  const [name, ...rest] = h.split('-');
  const sub = rest.join('-');
  // Older #overview-charts bookmarks open the same Overview, with no second dashboard.
  // Every role uses the administrator's Overview layout inside the usual shell.
  $('#shell').classList.toggle('is-overview', false);
  $('#shell').classList.toggle('ov-inline', name === 'overview');
  const key = name === 'quote' ? 'quotes' : name === 'new' ? 'new' : name;
  $$('.nav a, .newbtn').forEach((a) => a.classList.toggle('on', a.dataset.nav === key));
  const label = NAV[key]?.[1] || (name === 'new' ? 'New quote' : 'Overview');
  $('[data-page-name]').textContent = name === 'quote' ? 'Quote detail' : label;
  if (!soft) setNav(false);
  current?.dispose?.();
  current = null;
  if (name === 'overview') return showOverview(version, soft);
  const y = window.scrollY;
  if (name === 'reminders' && sub && team?.workspace === 'team' && sub !== team.workspaceId) {
    document.title = 'Reminders · QuoteDesk';
    return offerReminderWorkspace(view, team, sub);
  }
  if (['admin', 'invite', 'reminders'].includes(name) && !team?.admin) {
    if (team?.workspace === 'guest') location.replace('/?access=account#' + name);
    else location.replace('#overview');
    return;
  }
  if (name === 'invite' && sub) {
    const mount = document.createElement('div');
    view.replaceChildren(mount);
    document.title = 'Staff workspace · QuoteDesk';
    await staffReview(mount, sub);
    if (!soft && mount.isConnected) {
      view.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    }
    return;
  }
  if (name === 'reminders') {
    const mount = document.createElement('div');
    view.replaceChildren(mount);
    document.title = 'Reminders · QuoteDesk';
    current = reminders(mount, number => {
      if (!locked.on && version === routeVersion) $('[data-reminder-count]').textContent = number || '';
    });
    if (!soft) {
      view.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    }
    return;
  }
  if (name === 'settings' && sub === 'templates') {
    const mount = document.createElement('div');
    view.replaceChildren(mount);
    document.title = 'Dynamic templates · QuoteDesk';
    await templateView(mount, { internal: team?.workspace === 'team', canManage: team?.admin === true });
    return;
  }
  if (name === 'settings' && ['guest', 'personal'].includes(team?.workspace)) {
    // Isolate a slow pricing request from navigation to the next tab.
    const mount = document.createElement('div');
    view.replaceChildren(mount);
    document.title = 'Rate card · QuoteDesk';
    await publicPricing(mount, { sub });
    return;
  }
  if (team?.workspace === 'guest') {
    guestView(name);
    if (!soft) view.focus({ preventScroll: true });
    return;
  }
  if (team?.workspace === 'personal') {
    if (['overview', 'quotes', 'history', 'quote'].includes(name)) {
      await personalPortal(view, team, name);
    } else {
      const title = NAV[name]?.[1] || 'Workspace';
      view.innerHTML = `<div class="head"><div><h1>${esc(title)}</h1></div></div><section class="card"><p>This section is restricted to the internal team.</p><a class="btn" href="#overview">Back to my overview</a></section>`;
    }
    document.title = `${NAV[name]?.[1] || 'Quotes'} · QuoteDesk`;
    if (!soft) view.focus({ preventScroll: true });
    return;
  }
  if (!soft) view.innerHTML = '<div class="u-w-30pc_h-28px skel"></div><div class="u-w-60pc skel"></div>';
  try {
    if (!rateCard || (name === 'new' && (team.admin || team.canDraft))) rateCard = await api('/api/ratecard');
    const ctx = { canManage: team?.admin === true, canDraft: team?.admin || team?.canDraft, sub, id: sub, rateCard, refreshNav, setRateCard: (rc) => { rateCard = rc; } };
    if (locked.on || version !== routeVersion) return;
    if (name === 'new' && !ctx.canManage && !team.canDraft) {
      view.innerHTML = '<div class="head"><div><h1>New quote</h1><p>Ask your admin for permission to create drafts.</p></div></div>';
      document.title = 'New quote · QuoteDesk';
      return;
    }
    // Use the same quote snapshot for the sidebar and service shortcuts.
    if (name === 'new') newQuote(view, { ...ctx, history: refreshNav() });
    else if (name === 'review' || name === 'archive') await review(view, { ...ctx, archive: name === 'archive' });
    else if (name === 'quotes') await quotes(view, ctx);
    else if (name === 'quote' && sub) {
      const mounted = await detail(view, ctx);
      if (locked.on || version !== routeVersion) {
        mounted?.dispose?.();
        return;
      }
      current = mounted;
    }
    else if (name === 'settings') await settings(view, ctx);
    else if (name === 'history') await history(view, ctx);
    else if (name === 'admin' || name === 'invite') {
      await admin(view, { ...ctx, sub: name === 'invite' ? 'invite' : sub });
    }
    else { location.hash = 'overview'; return; }
    if (locked.on || version !== routeVersion) return;
    document.title = `${{ new: 'New quote', review: 'Review desk', archive: 'Archive', quotes: 'Quotes', quote: 'Quote', history: 'History', settings: 'Rate card', admin: 'Admin', invite: 'Staff workspaces' }[name] || 'Overview'} · QuoteDesk`;
  } catch (e) {
    view.innerHTML = `<div class="card"><div class="empty"><b>Could not load this page</b><span>${esc(e.message)}</span><button class="u-mt-8px btn" data-retry>Try again</button></div></div>`;
    $('[data-retry]', view)?.addEventListener('click', route);
  }
  if (soft) window.scrollTo(0, y);
  else { view.focus({ preventScroll: true }); window.scrollTo(0, 0); }
  if (name !== 'new') refreshNav();
}
window.addEventListener('hashchange', () => { if (!locked.on) route(); });

// ---------- sign in ----------
let stopSession = () => {};
// After a session ends, signing in again returns to the page the user was on.
const RETURN_KEY = 'quotedesk-return';
function rememberReturn() {
  try { sessionStorage.setItem(RETURN_KEY, location.hash || '#overview'); } catch { /* storage disabled */ }
}
function takeReturn() {
  try {
    const hash = sessionStorage.getItem(RETURN_KEY) || '';
    sessionStorage.removeItem(RETURN_KEY);
    return /^#[\w-]{1,80}$/.test(hash) ? hash : '';
  } catch { return ''; }
}
function sessionEnded(reason) {
  if (locked.on) return;
  const adminWasOpen = team?.admin;
  const switched = reason === 'workspace';
  if (switched) takeReturn();
  else rememberReturn();
  locked.on = true;
  stopSession();
  clearTab();
  restoreDraft();
  clearInterval(retry);
  team = null;
  current?.dispose?.();
  current = null;
  rateCard = null;
  $('#shell').hidden = true;
  setNav(false);
  view.replaceChildren();
  $('[data-who]').textContent = '';
  $('[data-ov-profile]').replaceChildren();
  showWorkspace({});
  $('#toasts').replaceChildren();
  const dialog = $('#dlg');
  if (dialog.open) dialog.close();
  dialog.replaceChildren();
  const title = switched ? 'Workspace changed' : 'Session ended';
  document.title = title + ' · QuoteDesk';
  const host = $('#login');
  host.innerHTML = `<section class="card session-ended"><h1>${title}</h1>
    <p>${switched ? 'Your active business or access changed. This tab has been cleared.' : 'Sign in again to open your workspace.'}</p>
    <button class="primary" type="button" data-return>${switched ? 'Open current workspace' : 'Sign in again'}</button></section>`;
  const button = $('[data-return]', host);
  button.onclick = () => {
    const destination = adminWasOpen ? '/?view=dashboard#admin' : '/?access=account';
    window.history.replaceState(null, '', switched ? '/#overview' : destination);
    location.reload();
  };
  button.focus();
}
function locked() {
  if (locked.on) return;
  locked.on = true;
  team = null;
  rateCard = null;
  current?.dispose?.();
  current = null;
  view.replaceChildren();
  $('#shell').hidden = true;
  $('#dlg').open && $('#dlg').close();
  login($('#login'), unlocked);
}
function syncRole() {
  const staff = team.workspace === 'team' && !team.admin;
  showWorkspace(team);
  $('[data-nav="admin"]').hidden = !team.admin;
  $('[data-nav="invite"]').hidden = !team.admin;
  $('[data-nav="reminders"]').hidden = !team.admin;
  $('[data-reminder-count]').textContent = team.admin && team.reminderCount || '';
  $('.nav-label').textContent = staff ? 'Staff workspace' : 'Workspace';
  $('.nav-group').textContent = team.admin ? 'Management' : 'Services';
  $('[data-nav="quotes"] span').textContent = staff ? 'My quotes' : 'Quotes';
  $('.newbtn').innerHTML = I.plus + (staff ? 'New draft' : 'New quote');
  $('#mNew').setAttribute('aria-label', staff ? 'New draft' : 'New quote');
  $('[data-nav="review"] span').textContent = staff ? 'Awaiting review' : 'Review desk';
  for (const key of ['review', 'archive']) $('[data-nav="' + key + '"]').hidden = team.workspace === 'personal';
  $('[data-ov-profile]').innerHTML = profileMarkup(team);
  $('.newbtn').hidden = !(team?.admin || team?.canDraft);
  $('#mNew').hidden = !(team?.admin || team?.canDraft);
  $('[data-role-label]').textContent = team.admin ? (team.workspaceRole === 'owner' ? 'Owner · Administrator' : 'Administrator') : team.workspace === 'team' ? 'Staff · My records' : team.workspace === 'personal' ? 'Client account' : 'Guest workspace';
  const guest = team.workspace === 'guest';
  $('[data-who]').textContent = guest ? 'Guest workspace' : `${team.email} · ${team.admin ? 'Admin' : team.workspace === 'team' ? 'Staff' : 'My account'}`;
  $('[data-signout]').innerHTML = `${I.logout}${guest ? 'Exit' : 'Sign out'}`;
  if (guest) {
    $('[data-count]').textContent = '';
    $('[data-archive-count]').textContent = '';
  }
}
async function unlocked(me) {
  await openTab(me);
  restoreDraft();
  team = me;
  locked.on = false;
  const back = me.workspace !== 'guest' ? takeReturn() : '';
  if (back && location.hash !== back) window.history.replaceState(null, '', location.pathname + location.search + back);
  $('#shell').hidden = false;
  syncRole();
  stopSession();
  stopSession = watchSession(me, api, sessionEnded, toast, showWorkspace);
  if (!locked.on) route();
}
window.addEventListener('quotedesk-workspaces-updated', async () => {
  const currentAccount = team;
  try {
    const listing = await api('/api/workspaces');
    if (team === currentAccount && listing.workspaceContext === team?.workspaceContext) {
      team.workspaces = listing.workspaces;
      showWorkspace(team);
    }
  } catch { /* A status refresh checks membership independently. */ }
});
onSignedOut(sessionEnded);
locked();

// keep clocks honest without re-rendering forms
setInterval(() => {
  if (document.hidden || locked.on || team?.workspace !== 'team') return;
  current?.tick?.();
  const name = (location.hash || '#overview').slice(1).split('-')[0];
  if (name === 'reminders') return;
  if (['overview', 'review', 'archive', 'quotes', ''].includes(name) && !document.querySelector('input:focus, select:focus, textarea:focus, [data-select-row]:checked') && !$('#dlg').open) route(true);
  else refreshNav();
}, 60000);

// keyboard: N for new quote when not typing
document.addEventListener('keydown', (e) => {
  if ((team?.admin || team?.canDraft) && e.key.toLowerCase() === 'n' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.target.closest('input,textarea,select,[contenteditable]') && !$('#dlg').open) {
    location.hash = 'new';
  }
});
window.addEventListener('unhandledrejection', (e) => { toast(e.reason?.message || 'Something went wrong', 'err'); });
