import { api, esc, I, $, $$, onOffline, onSignedOut, stageOf, isDraft, toast } from './ui.js';
import { overview } from './views/overview.js';
import { newQuote } from './views/newquote.js';
import { review } from './views/review.js';
import { quotes } from './views/quotes.js';
import { detail } from './views/detail.js';
import { settings, publicPricing } from './views/settings.js';
import { templateView } from './views/templates.js';
import { history } from './views/history.js';
import { admin } from './views/admin.js';
import { login, adminLogin, personalPortal } from './views/login.js';

const view = $('#view');
let rateCard = null;
let team = null;
let current = null; // view handle with optional tick()

// ---------- static chrome ----------
const NAV = { overview: [I.overview, 'Overview'], review: [I.inbox, 'Review desk'], archive: [I.inbox, 'Archive'], quotes: [I.file, 'Quotes'], history: [I.clock, 'History'], settings: [I.sliders, 'Rate card'], admin: [I.shield, 'Admin'] };
$$('.nav a').forEach((a) => { const [ic, label] = NAV[a.dataset.nav]; a.innerHTML = `${ic}<span>${label}</span>${a.dataset.nav === 'review' ? '<span class="count" data-count></span>' : a.dataset.nav === 'archive' ? '<span class="count" data-archive-count></span>' : ''}`; });
$('.newbtn').innerHTML = `${I.plus}New quote`;
$('#openNav').innerHTML = I.menu;
$('#closeNav').innerHTML = I.x;
$('#mNew').innerHTML = I.plus;
$('[data-signout]').innerHTML = `${I.logout}Sign out`;
$('[data-signout]').addEventListener('click', async () => { if (team?.workspace === 'guest') { location.replace('/'); return; } try { await api('/api/team/logout', { method: 'POST' }); location.replace('/'); } catch (ex) { toast(ex.message, 'err'); } });

const side = $('#side'), scrim = $('#scrim');
const setNav = (open) => { side.classList.toggle('open', open); scrim.hidden = !open; };
$('#openNav').addEventListener('click', () => setNav(true));
$('#closeNav').addEventListener('click', () => setNav(false));
scrim.addEventListener('click', () => setNav(false));
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && side.classList.contains('open')) setNav(false); });

// rows that link somewhere: click or Enter
view.addEventListener('click', (e) => {
  if (e.target.closest('a,button,input,select,textarea,label')) return;
  const tr = e.target.closest('[data-href]');
  if (tr) location.hash = tr.dataset.href.slice(1);
});
view.addEventListener('keydown', (e) => {
  const tr = e.target.closest('[data-href]');
  if (tr && e.key === 'Enter') location.hash = tr.dataset.href.slice(1);
});

// ---------- offline banner + reconnect ----------
let offline = false, retry;
onOffline((isOff) => {
  if (isOff === offline) return;
  offline = isOff;
  $('#offline').hidden = !isOff;
  clearInterval(retry);
  if (isOff && team?.workspace === 'team') retry = setInterval(() => api('/api/stats').then(() => route(true)).catch(() => {}), 4000);
});

// ---------- sidebar counts ----------
async function refreshNav() {
  if (team?.workspace !== 'team') return;
  try {
    const qs = await api('/api/quotes');
    const open = qs.filter(q => isDraft(q) && q.reviewBucket !== 'archive');
    $('[data-archive-count]').textContent = qs.filter(q => q.reviewBucket === 'archive').length || '';
    const risk = open.some((q) => stageOf(q) !== 'on_track');
    const c = $('[data-count]');
    c.textContent = open.length || '';
    c.classList.toggle('risk', risk);
    c.title = risk ? 'Some drafts are past the 40 minute alert' : '';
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
    new: ['New quote', 'You can send an enquiry without an account. Creating team quotes requires admin access.'],
  };
  const [title, description] = pages[name] || ['Workspace', 'Choose a section in the sidebar.'];
  view.innerHTML = `<div class="head"><div><h1>${title}</h1><p>Guest workspace</p></div></div>
    <p class="muted">${description}</p>`;
  document.title = `${title} · Quote Desk`;
}

// ---------- router ----------
// #overview  #new  #review  #quotes[-filter]  #quote-<id>  #settings[-catalog]
async function route(soft = false) {
  if (soft instanceof Event) soft = false;
  const h = (location.hash || '#overview').slice(1);
  const [name, ...rest] = h.split('-');
  const sub = rest.join('-');
  const key = name === 'quote' ? 'quotes' : name === 'new' ? 'new' : name;
  $$('.nav a, .newbtn').forEach((a) => a.classList.toggle('on', a.dataset.nav === key));
  const label = NAV[key]?.[1] || (name === 'new' ? 'New quote' : 'Overview');
  $('[data-page-name]').textContent = name === 'quote' ? 'Quote detail' : label;
  setNav(false);
  current = null;
  const y = window.scrollY;
  // Render the sign-in flow in its own tab mount. An in-flight verification cannot
  // paint a password form into a different tab after navigation.
  if (name === 'admin' && !team?.admin) {
    const mount = document.createElement('div');
    view.replaceChildren(mount);
    document.title = 'Admin sign in · Quote Desk';
    adminLogin(mount, () => location.reload(), { direct: team?.workspace !== 'team' });
    return;
  }
  if (name === 'settings' && sub === 'templates') {
    const mount = document.createElement('div');
    view.replaceChildren(mount);
    document.title = 'Dynamic templates · Quote Desk';
    await templateView(mount, { internal: team?.workspace === 'team', canManage: team?.admin === true });
    return;
  }
  if ((name === 'settings' && ['guest', 'personal'].includes(team?.workspace)) || (name === 'overview' && team?.workspace === 'guest')) {
    // Isolate a slow pricing request from navigation to the next tab.
    const mount = document.createElement('div');
    view.replaceChildren(mount);
    document.title = `${name === 'overview' ? 'Overview' : 'Rate card'} · Quote Desk`;
    await publicPricing(mount, { sub, overview: name === 'overview' });
    return;
  }
  if (team?.workspace === 'guest') {
    guestView(name);
    if (!soft) view.focus({ preventScroll: true });
    return;
  }
  if (team?.workspace === 'personal') {
    if (['overview', 'quotes', 'history', 'quote', 'new'].includes(name)) {
      await personalPortal(view, team, name);
    } else {
      const title = NAV[name]?.[1] || 'Workspace';
      view.innerHTML = `<div class="head"><div><h1>${esc(title)}</h1></div></div><section class="card"><p>This section is restricted to the internal team.</p><a class="btn" href="#overview">Back to my overview</a></section>`;
    }
    document.title = `${NAV[name]?.[1] || 'Quotes'} · Quote Desk`;
    if (!soft) view.focus({ preventScroll: true });
    return;
  }
  if (!soft) view.innerHTML = '<div class="skel" style="width:30%;height:28px"></div><div class="skel" style="width:60%"></div>';
  try {
    if (!rateCard) rateCard = await api('/api/ratecard');
    const ctx = { canManage: team?.admin === true, sub, id: sub, rateCard, refreshNav, setRateCard: (rc) => { rateCard = rc; } };
    if (locked.on) return;
    if (name === 'new' && !ctx.canManage) {
      view.innerHTML = '<div class="head"><div><h1>New quote</h1><p>Creating a team quote requires admin access.</p></div></div>';
      document.title = 'New quote · Quote Desk';
      return;
    }
    if (name === 'new') newQuote(view, ctx);
    else if (name === 'review' || name === 'archive') await review(view, { ...ctx, archive: name === 'archive' });
    else if (name === 'quotes') await quotes(view, ctx);
    else if (name === 'quote' && sub) current = await detail(view, ctx);
    else if (name === 'settings') await settings(view, ctx);
    else if (name === 'history') await history(view, ctx);
    else if (name === 'admin') await admin(view, ctx);
    else await overview(view, ctx);
    document.title = `${{ new: 'New quote', review: 'Review desk', archive: 'Archive', quotes: 'Quotes', quote: 'Quote', history: 'History', settings: 'Rate card', admin: 'Admin' }[name] || 'Overview'} · Quote Desk`;
  } catch (e) {
    view.innerHTML = `<div class="card"><div class="empty"><b>Could not load this page</b><span>${esc(e.message)}</span><button class="btn" data-retry style="margin-top:8px">Try again</button></div></div>`;
    $('[data-retry]', view)?.addEventListener('click', route);
  }
  if (soft) window.scrollTo(0, y);
  else { view.focus({ preventScroll: true }); window.scrollTo(0, 0); }
  refreshNav();
}
window.addEventListener('hashchange', () => { if (!locked.on) route(); });

// ---------- sign in ----------
function locked() {
  if (locked.on) return;
  locked.on = true;
  team = null;
  rateCard = null;
  current = null;
  view.replaceChildren();
  $('#shell').hidden = true;
  $('#dlg').open && $('#dlg').close();
  login($('#login'), unlocked);
}
function syncRole() {
  $('.newbtn').hidden = !team?.admin;
  $('#mNew').hidden = !team?.admin;
  $('[data-role-label]').textContent = team.admin ? 'Administrator' : team.workspace === 'team' ? 'Team workspace' : team.workspace === 'personal' ? 'Client account' : 'Guest workspace';
  const guest = team.workspace === 'guest';
  $('[data-who]').textContent = guest ? 'Guest workspace' : `${team.email} · ${team.admin ? 'Admin' : team.workspace === 'team' ? 'Team' : 'My account'}`;
  $('[data-signout]').innerHTML = `${I.logout}${guest ? 'Exit' : 'Sign out'}`;
  if (guest) {
    $('[data-count]').textContent = '';
    $('[data-archive-count]').textContent = '';
  }
}
function unlocked(me) {
  team = me;
  locked.on = false;
  $('#shell').hidden = false;
  syncRole();
  route();
}
onSignedOut(locked);
locked();

// keep clocks honest without re-rendering forms
setInterval(() => {
  if (locked.on || team?.workspace !== 'team') return;
  current?.tick?.();
  const name = (location.hash || '#overview').slice(1).split('-')[0];
  if (['overview', 'review', 'archive', 'quotes', ''].includes(name) && !document.querySelector('input:focus') && !$('#dlg').open) route(true);
  else refreshNav();
}, 60000);

// keyboard: N for new quote when not typing
document.addEventListener('keydown', (e) => {
  if (team?.admin && e.key.toLowerCase() === 'n' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.target.closest('input,textarea,select,[contenteditable]') && !$('#dlg').open) {
    location.hash = 'new';
  }
});
window.addEventListener('unhandledrejection', (e) => { toast(e.reason?.message || 'Something went wrong', 'err'); });
