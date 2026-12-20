// Test-only identity provider and RFC 6238 test device. The application still
// verifies a signed Google token and performs its ordinary enrollment and login.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const device = Buffer.from('12345678901234567890');

function appCode(now = Date.now()) {
  const time = Buffer.alloc(8);
  time.writeBigUInt64BE(BigInt(Math.floor(now / 30000)));
  const mac = crypto.createHmac('sha1', device).update(time).digest();
  return String((mac.readUInt32BE(mac.at(-1) & 15) & 0x7fffffff) % 1000000).padStart(6, '0');
}
function testDevice() {
  assert.match(process.env.DATA_DIR || '', /\.audit-test-/);
  process.env.QD_TOTP_KEY = crypto.randomBytes(32).toString('hex');
  const authenticator = require('../backend/src/authenticator');
  const enroll = authenticator.enroll;
  // Supply a known synthetic device only for the synchronous creation of the
  // enrollment seed. Keys, IVs, challenges, passwords and sessions stay random.
  authenticator.enroll = email => {
    const original = crypto.randomBytes;
    crypto.randomBytes = size => size === device.length ? Buffer.from(device) : original(size);
    try { return enroll(email); } finally { crypto.randomBytes = original; }
  };
}
function install(ownerEmail) {
  testDevice();
  process.env.GOOGLE_CLIENT_ID = 'fixture.apps.googleusercontent.com';
  process.env.GOOGLE_OWNER_EMAIL = ownerEmail;
  const keys = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const localServices = global.fetch;
  global.fetch = async (url, opts) => {
    if (String(url) !== 'https://www.googleapis.com/oauth2/v3/certs') return localServices(url, opts);
    return Response.json({ keys: [{ ...keys.publicKey.export({ format: 'jwk' }), kid: 'fixture', alg: 'RS256' }] });
  };
  async function credential(nonce, email = ownerEmail, subject = 'fixture-' + email) {
    const { SignJWT } = await import('jose');
    return new SignJWT({ nonce, email, hd: 'fixture.invalid', email_verified: true })
      .setProtectedHeader({ alg: 'RS256', kid: 'fixture' }).setIssuedAt().setExpirationTime('5m')
      .setSubject(subject).setIssuer('https://accounts.google.com')
      .setAudience(process.env.GOOGLE_CLIENT_ID).sign(keys.privateKey);
  }
  async function google(post, email, subject, access) {
    const { nonce } = await post('/api/team/google/start', {});
    return post('/api/team/google/verify', { credential: await credential(nonce, email, subject), access });
  }
  return { google, credential };
}
async function enroll(post, password) {
  const start = await post('/api/auth/setup', { action: 'start' });
  assert.equal(start.step, 'verify');
  assert.ok(start.image.startsWith('data:image/png;base64,'));
  const verified = await post('/api/auth/setup', { action: 'verify', appCode: appCode() });
  assert.equal(verified.step, 'password');
  return post('/api/auth/setup', { action: 'finish', next: password });
}
module.exports = { install, testDevice, appCode, enroll };
