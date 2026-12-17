// Checks a client email before we send to it, so made-up or mistyped addresses do not bounce.
// Bounces hurt the sender reputation, and Resend limits accounts with a high bounce rate.
//  1. format   2. common typos (gmial.com)   3. throwaway inbox services
//  4. the domain must accept mail (DNS MX record)   5. never again after a hard bounce or spam complaint
const dns = require('dns').promises;
const db = require('./db');
const { digest } = require('./operations');

const TYPOS = {
  'gmial.com': 'gmail.com', 'gmai.com': 'gmail.com', 'gamil.com': 'gmail.com', 'gnail.com': 'gmail.com', 'gmail.co': 'gmail.com',
  'gmail.con': 'gmail.com', 'gmaill.com': 'gmail.com', 'gmal.com': 'gmail.com', 'gmail.cm': 'gmail.com', 'gmail.in': 'gmail.com',
  'yaho.com': 'yahoo.com', 'yahooo.com': 'yahoo.com', 'yahoo.co': 'yahoo.com', 'yahoo.con': 'yahoo.com', 'yhoo.com': 'yahoo.com',
  'hotmial.com': 'hotmail.com', 'hotmai.com': 'hotmail.com', 'hotmail.co': 'hotmail.com', 'hotmail.con': 'hotmail.com',
  'outlok.com': 'outlook.com', 'outlook.co': 'outlook.com', 'outlook.con': 'outlook.com', 'rediffmail.co': 'rediffmail.com', 'redifmail.com': 'rediffmail.com',
  'icloud.co': 'icloud.com', 'iclod.com': 'icloud.com',
};
const THROWAWAY = new Set(['mailinator.com', 'guerrillamail.com', 'guerrillamail.net', '10minutemail.com', 'tempmail.com', 'temp-mail.org', 'yopmail.com',
  'throwawaymail.com', 'trashmail.com', 'getnada.com', 'sharklasers.com', 'dispostable.com', 'maildrop.cc', 'fakeinbox.com', 'mintemail.com',
  'mohmal.com', 'emailondeck.com', 'tempail.com', 'tempr.email', 'discard.email', 'mailnesia.com', 'spamgourmet.com', 'moakt.com', 'example.com', 'test.com']);

const FORMAT = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/;
const cache = new Map();

async function domainTakesMail(domain) {
  const hit = cache.get(domain);
  if (hit && hit.until > Date.now()) return hit.value;
  const timeout = new Promise((ok) => setTimeout(() => ok('unknown'), 3000));
  const look = (async () => {
    try {
      const mx = await dns.resolveMx(domain);
      if (mx.length === 1 && (mx[0].exchange === '' || mx[0].exchange === '.')) return 'no'; // "null MX": domain says it takes no mail
      return mx.length ? 'yes' : 'no';
    } catch (e) {
      if (['ENOTFOUND', 'ENODATA', 'NXDOMAIN'].includes(e.code)) {
        // No MX: mail can still go to the domain's own address record
        try { const a = await dns.resolve4(domain); return a.length ? 'yes' : 'no'; } catch { return 'no'; }
      }
      return 'unknown'; // DNS trouble on our side: do not block the client
    }
  })();
  const r = await Promise.race([look, timeout]);
  if (r !== 'unknown') {
    if (cache.size >= 4096) cache.delete(cache.keys().next().value);
    cache.set(domain, { value: r, until: Date.now() + 3600000 });
  }
  return r;
}

// Returns { ok, email, reason, suggestion }
async function checkEmail(raw) {
  const email = String(raw || '').trim().toLowerCase();
  if (!email) return { ok: false, email, reason: 'Email address is missing' };
  if (!FORMAT.test(email) || email.includes('..')) return { ok: false, email, reason: 'That email address does not look right' };
  const domain = email.split('@')[1];
  if (TYPOS[domain]) return { ok: false, email, reason: `Did you mean ${email.split('@')[0]}@${TYPOS[domain]}?`, suggestion: `${email.split('@')[0]}@${TYPOS[domain]}` };
  if (THROWAWAY.has(domain)) return { ok: false, email, reason: 'Please use a permanent email address, not a temporary inbox' };
  const blocked = suppression(email);
  if (blocked) return { ok: false, email, reason: `Emails to this address ${blocked.why === 'complaint' ? 'were marked as spam' : 'bounced'} earlier, so we do not send to it` };
  const mx = await domainTakesMail(domain);
  if (mx === 'no') return { ok: false, email, reason: `${domain} does not accept email. Check the spelling.` };
  return { ok: true, email, checked: mx === 'yes' ? 'mail server found' : 'format only, DNS did not answer' };
}

// Suppression is independent of event receipt expiry. Keep the first
// complaint even when a later event describes a lower-priority bounce.
const mailboxKey = email => digest('mailbox', String(email).trim().toLowerCase());
function suppression(email) {
  const key = mailboxKey(email);
  return db.load().suppressed.find(row => row.key === key || (row.email && mailboxKey(row.email) === key));
}
function suppress(email, why) {
  const address = String(email || '').trim().toLowerCase();
  if (!address || address.length > 254 || !address.includes('@')) return false;
  const store = db.load();
  const previous = suppression(address);
  if (previous && (previous.why === 'complaint' || previous.why === why)) return false;
  const key = mailboxKey(address);
  const row = { key, why, at: new Date().toISOString() };
  store.suppressed = [row, ...store.suppressed.filter(item => item !== previous)];
  db.save();
  return true;
}

module.exports = { checkEmail, suppression, suppress };
