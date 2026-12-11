// Text safety for anything a stranger or an AI model wrote that may reach a client.

// Anyone can type a name, company and requirement into the public form, and those words are repeated
// in an email sent from the business's own domain to the address they entered. Web and email addresses
// in that text are masked, so the form cannot deliver someone else's link with the business's name on it.
const LINKISH = new RegExp(String.raw`\b(?:https?:\/\/|ftp:\/\/|www\.)\S+|[^\s@<>()"']+@[^\s@<>()"']+\.[a-z]{2,24}\b`
  + String.raw`|\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|net|org|in|io|co|info|biz|me|app|dev|site|online|store|shop|link|top|live|xyz|ru|cn|tk|ml|ga|cf|gq|ly|to|gl|gd|cc|us|uk|ai|club|page|click|zip|mov|pro|cloud|website|space|fun|icu|vip|work|buzz|rest|cam|today|support|help|email|services|finance|bank|money|pay|tech|news|blog|art|win|bid|loan|men|review|stream|download|host|press|world|life|digital|network|solutions|agency|global|gov|edu|mobi|tv|ws|su|pw|ink|lol|sbs|cyou|cfd|bond|monster|quest|rocks|run)\b(?:\/\S*)?`, 'gi');
const NOT_LINKS = new Set(['asp.net', 'vb.net', 'ado.net']); // technology names that look like addresses
const noLinks = (s) => String(s ?? '').replace(LINKISH, (m) => (NOT_LINKS.has(m.toLowerCase()) ? m : '[link removed]'));

// Sentences an AI wrote for a client email. They must read as plain courtesy: anything that
// looks like money, an account, a contact route or a link drops the sentence entirely, and the
// standard wording is used instead. (The client's own message can try to steer the AI.)
const RISKY = /₹|\brs\.?\s*\d|\binr\b|\bupi\b|\bpay(ing|ment|ments)?\b|\bbank\b|\botp\b|\bpassword\b|\baccount\b|\bwhatsapp\b|\btelegram\b|\bcall\b|\bdiscount\b|\bfree\b|\bwire\b|\bcrypto\b|\bgift card\b|@/i;
function safeAiSentence(s, max = 350) {
  const t = String(s ?? '').replace(/<[^>]*>/g, ' ').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t || t.length > max || RISKY.test(t) || /\d{4,}/.test(t)) return '';
  return noLinks(t).includes('[link removed]') ? '' : t;
}

// Notes or drafts only the admin reads and can edit: markup and links are removed, length capped.
const adminText = (s, max = 1500) => noLinks(String(s ?? '').replace(/<[^>]*>/g, ' ').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()).slice(0, max);

module.exports = { noLinks, safeAiSentence, adminText };
