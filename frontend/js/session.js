// Timers only hide the UI. Server clocks decide when a session ends. No cookie,
// provider token, form field or account identifier is shared between tabs.
const WARNING = 120000;
const SAMPLE = 60000;
const channelName = 'quotedesk-session-change';

export function notifySessionChange() {
  if (!window.BroadcastChannel) return;
  const events = new window.BroadcastChannel(channelName);
  events.postMessage('recheck');
  events.close();
}

export function watchSession(me, request, endSession, notify = () => {}, refreshChoices = () => {}) {
  if (!me?.session) return () => {};
  const notice = document.querySelector('#session-notice');
  const message = notice.querySelector('span');
  const stay = notice.querySelector('button');
  const events = window.BroadcastChannel ? new window.BroadcastChannel(channelName) : null;
  const listeners = new AbortController();
  const signal = listeners.signal;
  const role = me.session.role;
  let deadline = 0, maximum = 0, timer, checking = false, pending = false;
  let lastSample = Date.now();

  function stop() {
    clearTimeout(timer);
    listeners.abort();
    events?.close();
    notice.hidden = true;
    document.body.classList.remove('checking-session');
  }
  function end(reason) {
    if (signal.aborted) return;
    stop();
    endSession(reason);
  }
  function schedule() {
    clearTimeout(timer);
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      document.body.classList.add('checking-session');
      sync(false);
      return;
    }
    notice.hidden = remaining > WARNING;
    const fixed = maximum - Date.now() <= WARNING;
    if (!notice.hidden) {
      message.textContent = fixed
        ? 'Your sign-in expires in less than two minutes. Save your work and sign in again.'
        : 'Your session is about to expire due to inactivity. Save your work or stay signed in.';
      stay.hidden = fixed;
    }
    timer = setTimeout(schedule, notice.hidden ? remaining - WARNING : remaining);
  }
  function update(clock, start) {
    if (clock?.role !== role || !(clock.expiresInMs > 0) || !(clock.maximumInMs > 0)) return end();
    maximum = start + clock.maximumInMs;
    deadline = Math.min(maximum, start + clock.expiresInMs);
    if (deadline <= Date.now()) return end();
    document.body.classList.remove('checking-session');
    schedule();
  }
  async function sync(activity) {
    if (signal.aborted) return;
    if (checking) {
      if (!activity) pending = true;
      return;
    }
    const start = Date.now();
    checking = true;
    stay.disabled = true;
    try {
      const result = await request(activity ? '/api/session/activity' : '/api/team/me', {
        ...(activity ? { method: 'POST', body: { role } } : {}),
        keepSession: true, signal: AbortSignal.timeout(10000),
      });
      if (signal.aborted) return;
      if (!activity && result.email === me.email && result.workspaceId && me.workspaceId &&
          result.workspaceContext !== me.workspaceContext) return end('workspace');
      if (!activity && (result.email !== me.email || result.workspace !== me.workspace ||
          result.workspaceId !== me.workspaceId || result.workspaceRole !== me.workspaceRole ||
          result.workspaceContext !== me.workspaceContext || result.portalView !== me.portalView || result.viewTag !== me.viewTag || result.scope !== me.scope ||
          result.canDraft !== me.canDraft || result.canSeeInvoices !== me.canSeeInvoices)) return end();
      if (!activity && JSON.stringify(result.workspaces) !== JSON.stringify(me.workspaces)) {
        me.workspaces = result.workspaces;
        refreshChoices(me);
      }
      if (!activity && result.lastChange && result.lastChange.at !== me.lastChange?.at) {
        me.lastChange = result.lastChange;
        notify(result.lastChange.text + ' · Admin → Security');
      }
      if (activity) lastSample = start;
      update(result.session, start);
    } catch (err) {
      // An offline tab cannot enlarge its locally confirmed lifetime.
      if (signal.aborted) return;
      if (err.status === 401 || err.status === 403 || Date.now() >= deadline) return end();
      if (document.body.classList.contains('checking-session')) {
        // A network or server hiccup is not a sign-out. Keep the workspace hidden
        // until the server confirms the session again, then reveal it.
        message.textContent = 'Connection lost. Reconnecting…';
        stay.hidden = true;
        notice.hidden = false;
        clearTimeout(timer);
        timer = setTimeout(() => sync(false), 3000);
        return;
      }
      if (activity) lastSample = Date.now() - SAMPLE + 15000;
    } finally {
      checking = false;
      stay.disabled = false;
      if (pending && !signal.aborted) {
        pending = false;
        sync(false);
      }
    }
  }
  function activity(event) {
    if (!event.isTrusted || document.hidden || event.target === stay || checking) return;
    if (Date.now() >= deadline) return schedule();
    if (Date.now() - lastSample >= SAMPLE) sync(true);
  }
  function recheck() {
    document.body.classList.add('checking-session');
    sync(false);
  }
  for (const type of ['pointerdown', 'keydown', 'wheel', 'input']) {
    document.addEventListener(type, activity, { signal, passive: true, capture: true });
  }
  stay.addEventListener('click', () => sync(true), { signal });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) document.body.classList.add('checking-session');
    else recheck();
  }, { signal });
  window.addEventListener('pagehide', () => document.body.classList.add('checking-session'), { signal });
  window.addEventListener('pageshow', e => { if (e.persisted) recheck(); }, { signal });
  window.addEventListener('focus', () => { if (Date.now() >= deadline) recheck(); }, { signal });
  if (events) events.onmessage = recheck;
  if (role === 'admin' || role === 'team') {
    const changes = setInterval(() => { if (!document.hidden && !checking) sync(false); }, SAMPLE);
    signal.addEventListener('abort', () => clearInterval(changes), { once: true });
  }
  update(me.session, Date.now());
  // Opening or reloading the page is a deliberate user action, so it keeps an
  // active session alive. Background polling still never counts.
  const entry = performance.getEntriesByType?.('navigation')?.[0];
  if (!entry || ['navigate', 'reload', 'back_forward'].includes(entry.type)) sync(true);
  return stop;
}

// One tab, one signed-in workspace. A draft is not a saved quote. Never store
// credentials, verification forms, bank references, grant URLs or selections.
const tabSlot = 'quotedesk-active-view-v1';
let viewKey = null;
let memory = {};
let revision = 0;
const encodeBytes = bytes => {
  let raw = '';
  for (const value of bytes) raw += String.fromCharCode(value);
  return btoa(raw);
};
const decodeBytes = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));

export function clearTab() {
  revision++;
  viewKey = null;
  memory = {};
  try { sessionStorage.removeItem(tabSlot); } catch { /* ephemeral browsing */ }
}

export async function openTab(me) {
  if (me.workspace !== 'team' || !me.viewSeed || !me.viewTag || !globalThis.crypto?.subtle) {
    clearTab();
    return;
  }
  const current = ++revision;
  memory = {};
  viewKey = null;
  try {
    const key = await crypto.subtle.importKey('raw', decodeBytes(me.viewSeed), 'AES-GCM', false, ['encrypt', 'decrypt']);
    if (current !== revision) return;
    viewKey = { key, tag: me.viewTag };
    const saved = JSON.parse(sessionStorage.getItem(tabSlot) || 'null');
    if (!saved) return;
    if (saved.tag !== me.viewTag) {
      sessionStorage.removeItem(tabSlot);
      return;
    }
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decodeBytes(saved.iv) }, key, decodeBytes(saved.data));
    if (current === revision) memory = JSON.parse(new TextDecoder().decode(plain));
  } catch {
    if (current === revision) {
      try { sessionStorage.removeItem(tabSlot); } catch { /* use only in-memory state */ }
    }
  } finally {
    delete me.viewSeed;
  }
}

export const recall = name => memory[name];
export async function remember(name, value) {
  if (value === undefined) delete memory[name];
  else memory[name] = value;
  if (!viewKey) return;
  const version = ++revision;
  const { key, tag } = viewKey;
  try {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const bytes = new TextEncoder().encode(JSON.stringify(memory));
    const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes);
    if (version === revision) sessionStorage.setItem(tabSlot, JSON.stringify({
      tag, iv: encodeBytes(iv), data: encodeBytes(new Uint8Array(sealed)),
    }));
  } catch {
    if (version === revision) {
      try { sessionStorage.removeItem(tabSlot); } catch { /* private tab */ }
    }
  }
}
