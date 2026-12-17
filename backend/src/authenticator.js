// Optional app-based verification. Store only authenticated ciphertext and the
// last accepted time step. The caller serializes enrollment / use with other writes.
const crypto = require('node:crypto');
const QRCode = require('qrcode');
const ready = () => /^[a-f\d]{64}$/i.test(process.env.QD_TOTP_KEY || '');
function key() {
  if (!ready()) throw Object.assign(new Error('Authenticator service is unavailable.'), { code: 503 });
  return Buffer.from(process.env.QD_TOTP_KEY, 'hex');
}

async function enroll(email) {
  const secret = crypto.randomBytes(20);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const encrypted = Buffer.concat([iv, cipher.update(secret), cipher.final(), cipher.getAuthTag()]).toString('base64');
  const bits = Array.from(secret, n => n.toString(2).padStart(8, '0')).join('');
  const seed = bits.match(/.{5}/g).map(x => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'[parseInt(x, 2)]).join('');
  const label = 'QuoteDesk:' + encodeURIComponent(email);
  const image = await QRCode.toDataURL(`otpauth://totp/${label}?secret=${seed}&issuer=QuoteDesk`, { width: 264, margin: 4 });
  return { image, encrypted };
}

function verify(record, value, time = Date.now()) {
  if (typeof value !== 'string' || !/^\d{6}$/.test(value)) return false;
  const bytes = Buffer.from(record.encrypted, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key(), bytes.subarray(0, 12));
  decipher.setAuthTag(bytes.subarray(-16));
  let secret;
  try {
    secret = Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]);
  } catch {
    throw Object.assign(new Error('Authenticator service is unavailable.'), { code: 503 });
  }
  const current = Math.floor(time / 30000);
  for (const step of [current, current - 1, current + 1]) {
    if (step <= (record.used ?? -1)) continue;
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(step));
    const mac = crypto.createHmac('sha1', secret).update(counter).digest();
    const number = (mac.readUInt32BE(mac.at(-1) & 15) & 0x7fffffff) % 1000000;
    if (crypto.timingSafeEqual(Buffer.from(String(number).padStart(6, '0')), Buffer.from(value))) {
      record.used = step;
      return true;
    }
  }
  return false;
}
module.exports = { ready, enroll, verify };
