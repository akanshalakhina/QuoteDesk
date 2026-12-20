// One read-only calculation for Reminders, its report and automatic admin mail.
const crypto = require('node:crypto');
const db = require('./db');
const { nameOf, roleOf } = require('./workspaces');
const payments = require('./payments');
const mail = require('./admin-mfa');
const { suppression } = require('./emailcheck');
const { digest, audit } = require('./operations');

const DAY = 86400000;
const indiaDay = now => new Date(now + 330 * 60000).toISOString().slice(0, 10);
const plusDays = (date, days) => new Date(Date.parse(date) + days * DAY).toISOString().slice(0, 10);
const dateFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric',
});
const dateLabel = iso => dateFormat.format(new Date(iso));
const money = n => '₹' + n.toLocaleString('en-IN');
const open = q => q.status === 'accepted' && !!q.invoiceNumber && payments.balanceOf(q) > 0;
const count = store => store.quotes.reduce((n, q) => n + Number(open(q)), 0);
const line = value => String(value || '').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0, 100);
const cronReady = () => (process.env.CRON_SECRET || '').trim().length >= 16;
let scheduled = false;

function authorized(header) {
  if (!cronReady() || typeof header !== 'string') return false;
  const expected = Buffer.from('Bearer ' + process.env.CRON_SECRET);
  const actual = Buffer.from(header);
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

// Both a grant in this business and verified account enrollment are required.
// An invitation alone, a revoked grant or owning another business is not enough.
function audience(store) {
  const space = db.directory().find(row => row.id === db.workspaceId());
  const members = new Set([space.owner.email]);
  for (const profile of store.settings.staff || []) {
    if (profile.role === 'admin' && store.settings.googleMembers?.includes(profile.email)) {
      members.add(profile.email);
    }
  }
  const recipients = [];
  let pending = 0, paused = 0;
  for (const email of members) {
    const person = store.googleBindings?.find(row => row.email === email);
    if (!mail.validAddress(email) || !['owner', 'admin'].includes(roleOf(space, person)) ||
        !db.verifiedAdministrator(person)) {
      pending++;
    } else if (suppression(email)) {
      paused++;
    } else {
      recipients.push(email);
    }
  }
  return { recipients, pending, paused };
}
function delivery(store) {
  const { recipients, pending, paused } = audience(store);
  const last = store.reminderDigest;
  const status = !recipients.length ? (paused ? 'suppressed' : 'setup') :
    !mail.policy().mailReady ? 'mail' : !scheduled && !cronReady() ? 'scheduler' : 'configured';
  return {
    status, recipients, pending, paused, simulated: process.env.NODE_ENV === 'test' && process.env.QD_DEMO_MAIL === 'preview',
    last: last ? { at: last.at, day: last.day, state: last.state, accepted: last.accepted, attempted: last.attempted } : null,
  };
}

function calendarDate(text) {
  if (typeof text !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(text)) return null;
  const stamp = Date.parse(text);
  return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0, 10) === text ? text : null;
}
function indiaDate(value) {
  const time = Date.parse(value);
  return Number.isFinite(time) ? indiaDay(time) : null;
}
// The invoice freezes its own milestone wording. Do not use today's rate card,
// a provisional finalisation deadline, or estimated project delivery as a debt date.
function datedTerm(when, issued) {
  const text = String(when || '').trim().toLowerCase().replace(/\s+/g, ' ').replace(/\.$/, '');
  const literal = text.replace(/^(?:due |payable )?(?:(?:on|by) )?/, '');
  const explicit = calendarDate(literal);
  if (explicit) return explicit;
  const indian = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/.exec(literal);
  if (indian) return calendarDate(`${indian[3]}-${indian[2].padStart(2, '0')}-${indian[1].padStart(2, '0')}`);
  const named = /^(\d{1,2}) ([a-z]{3,9}) (\d{4})$/.exec(literal);
  if (named) {
    const months = ['january', 'february', 'march', 'april', 'may', 'june', 'july',
      'august', 'september', 'october', 'november', 'december'];
    const index = months.findIndex(month => month === named[2] || month.slice(0, 3) === named[2]);
    if (index >= 0) return calendarDate(`${named[3]}-${String(index + 1).padStart(2, '0')}-${named[1].padStart(2, '0')}`);
  }
  if (!issued) return null;
  if (/^(?:due now|on receipt|on acceptance|on invoice(?: date)?|immediately|on issue|invoice date|to start work)$/.test(text)) return issued;
  const relative = /^(?:net\s*|(?:due |payable )?(?:within |in )?)(\d{1,3})(?: (?:calendar )?days?(?: (?:after|from|of) (?:the )?(?:invoice(?: date| issue)?|acceptance|issue))?)?$/.exec(text);
  if (relative && (/^net/.test(text) || /\bdays?\b/.test(text))) return plusDays(issued, Number(relative[1]));
  return null;
}
// Customer-facing documents may use a contractual date, never the internal
// follow-up that the admin digest computes for an event-based milestone.
function dueDate(q, milestone) {
  const issued = indiaDate(q.acceptedAt || q.createdAt);
  const term = payments.termsOf(q).milestones.find(m => m.key === milestone?.key);
  return calendarDate(term?.dueDate) || datedTerm(milestone?.when, issued) ||
    calendarDate(q.paymentDueDate) || calendarDate(q.dueDate);
}
function timing(q, milestone, day) {
  const dueOn = dueDate(q, milestone);
  if (dueOn) {
    const timing = dueOn < day ? 'overdue' : dueOn === day ? 'today' : 'upcoming';
    const title = { overdue: 'Overdue · due', today: 'Due today ·', upcoming: 'Collect by' }[timing];
    return { dueOn, followUpOn: null, timing, dateText: `${title} ${dateLabel(dueOn)}` };
  }
  // Event-based terms (for example, on go-live) need an internal review date,
  // not a fabricated customer deadline. After seven days keep the follow-up current.
  let anchor = indiaDate(q.acceptedAt || q.createdAt);
  for (const receipt of q.payments || []) {
    const paid = indiaDate(receipt.at || receipt.recordedAt);
    if (paid && (!anchor || paid > anchor)) anchor = paid;
  }
  const review = anchor && plusDays(anchor, 7);
  const followUpOn = review && review > day ? review : day;
  return { dueOn: null, followUpOn, timing: 'follow-up', dateText: `Follow up by ${dateLabel(followUpOn)}` };
}
function item(q, day) {
  const balance = payments.balanceOf(q), total = q.pricing.total;
  const milestone = payments.nextDue(q);
  const pending = payments.unresolved(payments.displaySnapshot(q));
  const state = !pending ? 'collect' : pending.status === 'open' || pending.status === 'creating' ? 'progress' : 'verify';
  return {
    id: q.id, invoice: q.invoiceNumber, client: q.client?.name || q.client?.company || 'Client',
    company: q.client?.company || '', issued: q.acceptedAt || q.createdAt,
    total, paid: q.paidAmount || 0, balance, remainingPct: Math.round(balance * 1000 / total) / 10,
    milestone: milestone?.label || 'Balance', when: milestone?.when || '', amount: milestone?.due ?? balance, state,
    ...(state === 'collect' ? timing(q, milestone, day) : { dueOn: null, followUpOn: null, timing: 'hold', dateText: '' }),
  };
}
function list(store, now = Date.now()) {
  const day = indiaDay(now);
  const target = row => row.dueOn || row.followUpOn || '9999-12-31';
  const rows = store.quotes.filter(open).map(q => item(q, day)).sort((a, b) =>
    target(a).localeCompare(target(b)) || String(a.issued).localeCompare(String(b.issued)) || a.invoice.localeCompare(b.invoice));
  const sum = (all, field) => all.reduce((total, row) => total + row[field], 0);
  const collect = rows.filter(row => row.state === 'collect');
  return { day, rows, balance: sum(rows, 'balance'), next: sum(collect, 'amount'),
    checking: rows.length - collect.length, delivery: delivery(store) };
}
function message(snapshot, base) {
  const { day, rows, balance, next, checking } = snapshot;
  const current = db.directory().find(space => space.id === db.workspaceId());
  const name = line(nameOf(current));
  const text = [
    `QuoteDesk · ${name} · ${dateLabel(day)} (IST)`, '',
    `${rows.length} outstanding invoice${rows.length === 1 ? '' : 's'} · ${money(balance)} remaining in total.`,
    `Next instalments: ${money(next)}. Payments to check first: ${checking}.`, '',
  ];
  for (const r of rows.slice(0, 100)) {
    const pct = r.remainingPct < 0.1 ? '<0.1' : String(r.remainingPct);
    const fraction = r.balance * 2 === r.total ? 'Half the payment is pending (50%)' : `${pct}% pending`;
    text.push(`${line(r.client)} · ${line(r.invoice)}`,
      `${money(r.balance)} left of ${money(r.total)} · ${money(r.paid)} received · ${fraction}.`);
    if (r.state === 'collect') {
      const term = r.when ? ` · ${line(r.when)}` : '';
      text.push(`${r.dateText} — ${money(r.amount)} (${line(r.milestone)})${term}.`);
      if (!r.dueOn) text.push('Internal follow-up only. Confirm the milestone before collecting.');
    } else {
      text.push(r.state === 'progress' ? 'Payment in progress — do not collect again.' : 'Verify payment first — do not collect again.');
    }
    text.push('');
  }
  if (rows.length > 100) text.push(`${rows.length - 100} more in Reminders.`);
  text.push('Check live balances before contacting clients:', `${base}/#reminders-${current.id}`, '',
    'Private payment reminder for workspace administrators. No client has been contacted.');
  return { subject: `${name} · Payment reminders · ${money(balance)} outstanding · ${dateLabel(day)}`, text: text.join('\n') };
}

// One write lease per recipient: verify their current membership just before the
// send, and never hold a lease across a sequence of provider requests. An inbox
// failure must not duplicate mail sent to a different administrator.
async function run(base, now, email) {
  const store = db.load(), day = indiaDay(now);
  const snapshot = list(store, now);
  if (snapshot.delivery.status !== 'configured') return 'not-configured';
  if (!snapshot.delivery.recipients.includes(email)) return 'skipped';
  const previous = store.reminderDigest?.day === day ? store.reminderDigest : null;
  const key = digest('payment-summary', db.workspaceId(), email, day);
  const entries = previous?.entries || {};
  const owner = db.directory().find(space => space.id === db.workspaceId()).owner;
  // Keep a legacy same-day owner receipt on upgrade; never replay it as new mail.
  if (previous && !previous.entries) {
    const ownerKey = digest('payment-summary', db.workspaceId(), owner.email, day);
    entries[ownerKey] = { state: previous.state, fingerprint: previous.fingerprint };
  }
  const entry = entries[key];
  if (entry?.state === 'accepted') return 'already-sent';
  if (!snapshot.rows.length) return 'empty';
  const { subject, text } = message(snapshot, base);
  const fingerprint = digest(email, subject, text, process.env.EMAIL_FROM);
  if (entry && entry.fingerprint !== fingerprint) return 'changed';
  entries[key] = { state: 'pending', fingerprint };
  const saveState = () => {
    const current = snapshot.delivery.recipients.map(address => entries[digest('payment-summary', db.workspaceId(), address, day)]);
    const accepted = current.filter(row => row?.state === 'accepted').length;
    const state = accepted === current.length ? 'accepted' :
      current.some(row => row?.state === 'unconfirmed') ? 'unconfirmed' : 'pending';
    store.reminderDigest = { day, at: new Date(now).toISOString(), entries, accepted, attempted: current.length, state };
    db.save();
  };
  saveState();
  await db.flush();
  const sent = await mail.sendDigest(email, subject, text, 'qd-reminder-' + key);
  entries[key].state = sent ? 'accepted' : 'unconfirmed';
  audit(store, 'reminders', sent ? 'Admin payment reminder accepted for sending' : 'Admin payment reminder delivery unconfirmed');
  saveState();
  return entries[key].state;
}

async function runAll(base) {
  const now = Date.now();
  const targets = await db.requestScope(async () => {
    await db.init();
    const jobs = [];
    for (const space of db.directory()) {
      if (!count(space.store) && space.store.reminderDigest?.day !== indiaDay(now)) continue;
      db.selectWorkspace(space.id);
      const { recipients } = audience(space.store);
      if (!recipients.length) jobs.push({ id: space.id });
      for (const email of recipients) jobs.push({ id: space.id, email });
    }
    return jobs;
  });
  const results = [];
  for (const { id, email } of targets) {
    if (!email) {
      results.push('not-configured');
      continue;
    }
    const result = await db.requestScope(async () => {
      try {
        await db.init({ lock: true });
        db.selectWorkspace(id);
        const status = await run(base, now, email);
        await db.settle();
        return status;
      } finally {
        await db.release();
      }
    });
    results.push(result);
  }
  const failed = results.find(status => ['not-configured', 'changed', 'unconfirmed'].includes(status));
  const status = failed || (results.includes('accepted') ? 'accepted' : results.includes('already-sent') ? 'already-sent' : 'empty');
  return { status };
}

// Only the externally callable cron route needs the scheduler secret. A running
// standalone server uses its own clock and catches up after a same-day restart.
function schedule(getBase) {
  if (process.env.VERCEL || scheduled) return;
  scheduled = true;
  function plan(catchUp) {
    const now = Date.now();
    const today = Date.parse(`${indiaDay(now)}T09:00:00+05:30`);
    const delay = today > now ? today - now : catchUp ? 0 : today + DAY - now;
    setTimeout(async () => {
      try {
        const result = await runAll(getBase());
        if (['changed', 'unconfirmed', 'not-configured'].includes(result.status)) {
          console.error('Automatic admin reminder incomplete. Check Reminders.');
        }
      } catch {
        console.error('Daily reminder job could not complete. Check Reminders.');
      } finally {
        plan(false);
      }
    }, delay).unref();
  }
  plan(true);
}
module.exports = { authorized, count, delivery, dueDate, list, message, runAll, schedule, timing };
