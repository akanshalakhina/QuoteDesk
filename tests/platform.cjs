// Optional local integration checks: in-memory PostgreSQL and a fresh browser profile.
// No hosted database, real payment, real email, browser history or account data is used.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
process.chdir(root);
for (const key of Object.keys(process.env)) {
  if (/^(ADMIN_|AUTH0_|TEAM_|VERCEL|RAILWAY_|SUPABASE_|KV_REST_|UPSTASH_|REDIS_|RESEND_|EMAIL_|UPI_|RAZORPAY_|OPENROUTER_|GOOGLE_|PUBLIC_URL|ANTHROPIC_|COMPANY_|INTAKE_|TRUST_PROXY|DATA_DIR|QD_(?!CHROME_PATH$))/i.test(key)) {
    delete process.env[key];
  }
}
const { PGlite } = require('@electric-sql/pglite');
const assert = require('node:assert/strict');
async function main() {
  const pg = new PGlite();
  const scratch = fs.mkdtempSync(path.join(root, '.audit-test-platform-'));
  Object.assign(process.env, { TMP: scratch, TEMP: scratch, TMPDIR: scratch, DATA_DIR: scratch });
  try {
    await pg.exec('create role anon; create role authenticated; create role service_role bypassrls;');
    const schema = fs.readFileSync('backend/supabase.sql','utf8');
    await pg.exec(schema);
    await pg.exec(schema);
    await pg.exec('set role service_role');
    const rpc = async (action, data = {}, scope = 'catalog-test') => {
      const out = await pg.query('select public.quotedesk_store($1,$2,$3) as output', [scope, action, JSON.stringify(data)]);
      return out.rows[0].output;
    };
    const crypto = require('node:crypto');
    const code = () => crypto.randomBytes(32).toString('hex');
    const key = 'sb_secret_' + code();
    Object.assign(process.env, {
      QD_STORAGE: 'supabase', SUPABASE_URL: 'https://offlinefixture.supabase.co', SUPABASE_SECRET_KEY: key,
      REDIS_PREFIX: 'offline', ADMIN_EMAIL: 'owner@fixture.invalid', ADMIN_PASSWORD: code() + 'a1',
      ADMIN_EMAIL_OTP_ENABLED: 'false', NODE_ENV: 'test',
    });
    if (process.argv[2] === 'browser') {
      process.env.OPENROUTER_API_KEY = code();
      process.env.QD_PRICE_SEARCH = 'openrouter';
    }
    let requests = 0;
    const errors = [];
    global.fetch = async (url, init) => {
      assert.equal(url, 'https://offlinefixture.supabase.co/rest/v1/rpc/quotedesk_store');
      assert.equal(init.headers.apikey, key);
      requests++;
      const body = JSON.parse(init.body);
      try {
        return Response.json(await rpc(body.p_action, body.p_data, body.p_scope));
      } catch (error) {
        errors.push(error.message);
        throw error;
      }
    };
    const db = require('../backend/src/db');
    assert.equal(db.storage, 'supabase');
    if (process.argv[2] === 'database') {
      const writer = async (id, delay = 0) => db.requestScope(async () => {
        await db.init({ lock: true });
        try {
          const store = db.load();
          store.quotes.push({ id, number: db.nextQuoteNumber(), status: 'ready', pricing: { total: 0 } });
          await new Promise(resolve => setTimeout(resolve, delay));
          db.save();
          await db.settle();
        } finally {
          await db.release();
        }
      });
      await Promise.all([writer('first', 60), writer('second')]);
      assert.equal((await db.readCatalogCard()).catalog.length, 60);
      await db.requestScope(async () => {
        await db.init();
        assert.equal(new Set(db.load().quotes.map(q => q.number)).size, 2);
        await writer('third');
        db.save();
        await db.settle();
      });
      await db.requestScope(async () => {
        await db.init();
        assert.equal(db.load().quotes.length, 3);
      });
      const source = code();
      assert.equal(await db.allow('scope', source, 1, 2, 60), true);
      assert.equal(await db.allow('scope', source, 1, 2, 60), false);
      assert.equal(await db.allow('scope', code(), 1, 2, 60), true);
      assert.equal(await db.allow('scope', code(), 1, 2, 60), false);
      const fixture = code();
      const portal = await db.putCustomer(fixture, null, 'auth0');
      assert.deepEqual(await db.getCustomer(fixture, 'auth0'), portal);
      await db.dropCustomer(fixture);
      assert.equal(await db.getCustomer(fixture, 'auth0'), null);
      const fields = [code(), code(), code()];
      assert.equal(await db.reserveOtp(...fields, 'test'), true);
      assert.equal(await db.consumeOtp(...fields, 'test'), true);
      assert.equal(await db.reserveOtp(...fields, 'change'), true);
      await db.cancelOtp(fields[0], 'change');
      const { pack, verifyArchive } = await import('../frontend/js/backup.js');
      const phrase = code();
      const contents = { version: 2, quotes: [], journal: [], rateCard: { catalog: [] }, counters: { quote: 0, invoice: 0 },
        manifest: { quotes: 0, invoices: 0, events: 0, services: 0, payments: 0, billed: 0, paid: 0, head: null }, at: new Date().toISOString() };
      const archive = await pack(contents, phrase);
      const bytes = Buffer.from(await archive.arrayBuffer()).toString('base64');
      const ids = [];
      for (let i = 0; i < 8; i++) ids.push(await db.saveArchive(bytes));
      const saved = await db.listArchives();
      assert.equal(saved.length, 7);
      assert.equal(saved[0].id, ids.at(-1));
      assert.ok(!saved.some(item => item.id === ids[0]));
      const file = new Blob([Buffer.from(await db.readArchive(saved[0].id), 'base64')]);
      assert.equal((await verifyArchive(file, phrase)).reconciled, true);
      const { execute } = require('../scripts/archive.cjs');
      const { readArchive } = await import('../frontend/js/backup.js');
      await db.requestScope(async () => {
        await db.init({ lock: true });
        const s = db.load();
        s.settings.archivePolicy = 'prune';
        const discard = days => ({ type:'discarded', at: new Date(Date.now() - days * 86400000).toISOString() });
        Object.assign(s.quotes[0], { status:'discarded', events:[discard(31)] });
        Object.assign(s.quotes[1], { status:'discarded', events:[discard(2)] });
        Object.assign(s.quotes[2], { status:'accepted', invoiceNumber: db.nextInvoiceNumber(), acceptedAt:new Date().toISOString() });
        db.save();
        await db.settle();
      });
      Object.assign(process.env, { QD_ARCHIVE_PASSPHRASE: phrase, QD_ARCHIVE_TARGET: 'database', QD_PRUNE_DISCARDED:'0' });
      assert.equal((await execute()).eligible, 1);
      await assert.rejects(execute({apply:true}), /operator permission/);
      process.env.QD_PRUNE_DISCARDED = '1';
      const archived = await execute({apply:true});
      assert.equal(archived.removed,1);
      assert.equal((await execute({apply:true})).applied,false);
      const latest = (await db.listArchives())[0];
      const full = await readArchive(new Blob([Buffer.from(await db.readArchive(latest.id),'base64')]),phrase);
      assert.equal(full.summary.quotes,3);
      assert.equal(full.summary.invoices,1);
      await db.requestScope(async () => {
        await db.init();
        const s = db.load();
        assert.equal(s.quotes.length,2);
        assert.ok(s.quotes.some(q=>q.invoiceNumber && q.status === 'accepted'));
        assert.equal(s.archiveRun.digest,archived.digest);
      });
      console.log('Verified scheduled database archive before eligible cleanup; protected invoice and recent discard retained.');
      assert.deepEqual(await rpc('archive-list', {}, 'different'), []);
      await db.requestScope(async () => {
        await db.init({ lock:true });
        db.track({ started:new Date().toISOString(), operator:true, action:'quote edit', actor:'Admin', record:'fixture' });
        db.beginBusiness();
        db.load().quotes.length = 0;
        db.save();
        db.cancelBusiness();
        await db.settle(409);
      });
      await db.requestScope(async () => {
        await db.init();
        assert.equal(db.load().quotes.length, 2);
        assert.equal(db.load().activity[0].outcome, 'Not completed');
      });
      console.log('Rejected edit recorded separately from the original two records.');
      // Upgrade an existing single-business snapshot in place. Both projections
      // share a write lease, but catalogues, codes and archive retention do not.
      const account = { email: process.env.ADMIN_EMAIL, sub: 'fixture-db-user' };
      process.env.GOOGLE_OWNER_EMAIL = account.email;
      const business = await db.requestScope(async () => {
        await db.init({ lock: true });
        try {
          const entry = db.addWorkspace(account, 'Separate Store');
          db.selectWorkspace(entry.id, account);
          assert.equal(db.load().quotes.length, 0);
          assert.deepEqual(await db.listArchives(), []);
          await assert.rejects(db.readArchive(latest.id), /not available/);
          db.saveRateCard({ ...db.getRateCard(), gstPercent: 13 });
          const archiveId = await db.saveArchive(bytes);
          assert.equal(await db.reserveOtp(...fields, 'test'), true);
          await db.settle();
          return { id: entry.id, archiveId };
        } finally {
          await db.release();
        }
      });
      await db.requestScope(async () => {
        await db.init();
        assert.equal(db.load().quotes.length, 2);
        assert.notEqual(db.getRateCard().gstPercent, 13);
        assert.equal((await db.listArchives())[0].id, latest.id);
        assert.equal(await db.consumeOtp(...fields, 'test'), false);
        db.selectWorkspace(business.id, account);
        assert.equal(db.load().settings.company.name, 'Separate Store');
        assert.equal(db.load().quotes.length, 0);
        assert.equal(db.getRateCard().gstPercent, 13);
        assert.deepEqual((await db.listArchives()).map(item => item.id), [business.archiveId]);
        assert.equal(await db.consumeOtp(...fields, 'test'), true);
      });
      console.log('Verified workspace migration and isolated archives, codes and rate cards.');
      assert.deepEqual(errors, []);
      console.log('PostgreSQL integration verified:', requests, 'offline database calls, retained archives:', saved.length);
      return;
    }
    if (process.argv[2] !== 'browser' || !process.env.QD_CHROME_PATH) {
      throw new Error('Choose database or browser. Browser checks require QD_CHROME_PATH.');
    }
    const { chromium } = require('playwright-core');
    const browser = await chromium.launch({ executablePath: process.env.QD_CHROME_PATH, headless: true,
      timeout: 25000, args: ['--disable-background-networking', '--disable-component-update'] });
    const http = require('node:http');
    const { once } = require('node:events');
    const fixtureDb = global.fetch;
    const sent = [];
    let priceLookups = 0;
    process.env.UPI_ID = 'studio@fixture';
    process.env.RESEND_API_KEY = code();
    process.env.EMAIL_FROM = 'studio@fixture.invalid';
    process.env.ADMIN_EMAIL_OTP_ENABLED = 'true';
    require('node:dns').promises.resolveMx = async () => [{ exchange: 'mx.fixture.invalid', priority: 1 }];
    global.fetch = async (url, options) => {
      if (url === 'https://openrouter.ai/api/v1/chat/completions') {
        const body = JSON.parse(options.body);
        assert.equal(body.tools[0].type, 'openrouter:web_search');
        priceLookups++;
        const annotations = [12500, 13900].map((price, i) => ({
          type:'url_citation', url_citation:{ url:`https://studio${i}.example/prices`,
            content:`Telemetry mapping per module ₹${price} + GST` },
        }));
        return Response.json({ choices:[{ message:{ annotations } }] });
      }
      if (url === 'https://api.resend.com/emails') {
        sent.push(JSON.parse(options.body));
        return Response.json({ id: 'mail-' + sent.length });
      }
      return fixtureDb(url, options);
    };
    const fixture = require('./owner-fixture.cjs');
    const identity = fixture.install(process.env.ADMIN_EMAIL);
    const realTime = Date.now;
    let offset = 0;
    Date.now = () => realTime() + offset;
    const nextCode = () => {
      offset += 65000;
      return fixture.appCode();
    };
    const server = http.createServer(require('../backend/server'));
    const browserErrors = [];
    const appIssues = [];
    const latestCode = () => sent.at(-1).text.match(/\b\d{6}\b/)[0];
    const stage = label => console.log('UI:',label);
    let page;
    try {
      server.listen(0,'127.0.0.1');
      await once(server,'listening');
      const origin = 'http://127.0.0.1:' + server.address().port;
      process.env.PUBLIC_URL = origin;
      async function openContext(mobile, email = process.env.ADMIN_EMAIL) {
        const context = await browser.newContext({ viewport: mobile ? {width:390, height:844} : {width:1366,height:840},
          isMobile:mobile, hasTouch:mobile, acceptDownloads:true });
        await context.exposeFunction('fixtureGoogle', nonce => identity.credential(nonce, email));
        await context.route('**/*', route => {
          const url = new URL(route.request().url());
          if (url.href === 'https://accounts.google.com/gsi/client') {
            return route.fulfill({ contentType: 'application/javascript', body: `
              window.google = { accounts: { id: {
                initialize(config) { this.config = config; },
                renderButton(target, options) {
                  const button = document.createElement('button');
                  button.type = 'button';
                  button.textContent = 'Sign in with Google';
                  button.style.width = options.width + 'px';
                  button.style.height = '40px';
                  button.onclick = async () => this.config.callback({ credential: await fixtureGoogle(this.config.nonce) });
                  target.append(button);
                }
              } } };
            ` });
          }
          if (url.origin === origin || ['data:', 'blob:'].includes(url.protocol)) return route.continue();
          return route.abort();
        });
        const tab = await context.newPage();
        tab.setDefaultTimeout(10000);
        tab.on('pageerror', error => browserErrors.push(error.message.slice(0,120)));
        tab.on('response', response => {
          const path = new URL(response.url()).pathname;
          if (response.status() >= 400 && path.startsWith('/api/')) appIssues.push([path,response.status()]);
        });
        return tab;
      }
      const fits = async () => {
        const [used,available] = await page.evaluate(() => [document.documentElement.scrollWidth,window.innerWidth]);
        if (used > available + 2) throw new Error('Page exceeded viewport: ' + used + ' of ' + available);
      };
      const sizes = [320, 344, 360, 375, 390, 412, 430, 540, 640, 768, 820, 960, 1024, 1200, 1366, 1536];
      async function checkWidths(label) {
        const previous = page.viewportSize();
        for (const width of sizes) {
          await page.setViewportSize({ width, height: 844 });
          const used = await page.evaluate(() => document.documentElement.scrollWidth);
          if (used > width) {
            const overflow = await page.evaluate(limit => Array.from(document.querySelectorAll('body *'))
              .filter(node => node.getBoundingClientRect().right > limit + 1 ||
                (node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).overflowX === 'visible'))
              .map(node => [node.tagName, String(node.className).slice(0, 30), Math.round(node.getBoundingClientRect().right)])
              .slice(0, 18), width);
            console.error('Layout overflow:', label, width, used, overflow);
          }
          assert.ok(used <= width, `${label} used ${used}px at ${width}px`);
        }
        await page.setViewportSize(previous);
        stage(`${label} fits ${sizes.length} widths, ${sizes[0]}–${sizes.at(-1)}px`);
      }
      const visit = async path => page.goto(origin + path,{waitUntil:'domcontentloaded'});
      const clientName = 'Oak & Pine, Studio';
      async function downloadReport(format, expectedScope, changeTo) {
        const menu = page.locator('#dlg.export-flyout[open]');
        const scope = menu.locator('[data-export-scope]');
        assert.equal(await scope.inputValue(), expectedScope);
        if (changeTo) await scope.selectOption(changeTo);
        const choice = menu.locator(`[data-format="${format}"]`);
        await choice.click();
        assert.ok(await choice.locator('input').isChecked());
        const downloading = page.waitForEvent('download');
        await menu.locator('[data-download]').click();
        const file = await downloading;
        assert.ok(file.suggestedFilename().endsWith('.' + format));
        await menu.waitFor({state:'detached'});
        return fs.readFileSync(await file.path());
      }
      async function checkPrintable(linkName, heading) {
        const link = page.getByRole('link', { name: linkName, exact: true });
        const target = new URL(await link.getAttribute('href'), origin);
        assert.equal(target.origin, origin);
        const preview = await page.context().newPage();
        try {
          const response = await preview.goto(target.href);
          assert.equal(response.status(), 200);
          assert.equal(response.headers()['cache-control'], 'no-store');
          assert.equal(await preview.locator('h1').innerText(), heading);
          assert.equal(new URL(preview.url()).search, '');
          assert.ok((await preview.locator('body').innerText()).includes(clientName));
          // The document's nonce permits its print handler. Do not open a print dialog.
          assert.equal(await preview.locator('#print').evaluate(node => typeof node.onclick), 'function');
          const pdf = preview.getByRole('link', { name: 'Download PDF', exact: true });
          const downloading = preview.waitForEvent('download');
          await pdf.click();
          const file = await downloading;
          assert.ok(file.suggestedFilename().endsWith('.pdf'));
          const bytes = fs.readFileSync(await file.path());
          assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
        } finally {
          await preview.close();
        }
      }
      const publicFlow = async mobile => {
        page = await openContext(mobile);
        await visit('/?view=dashboard#overview');
        await page.locator('.ov-metrics').waitFor();
        assert.equal(await page.locator('.ov-metric').count(), 4);
        assert.match(await page.locator('.ov-metrics').innerText(), /Developer/);
        assert.equal(await page.locator('[data-ov-list]').count(), 0);
        assert.equal(await page.locator('.ov-cta').getAttribute('href'), '/?access=account');
        assert.equal(await page.locator('[data-nav=reminders]').isVisible(), false);
        assert.equal(await page.locator('[data-enquiry]').count(), 0);
        await fits();
        await page.close();
      };
      await publicFlow(true);
      await publicFlow(false);
      const verifyEntry = async label => {
        const layout = page.locator('#login .login-layout');
        const story = layout.locator('.entry-story');
        const entry = layout.locator('.login-entry');
        const action = entry.getByRole('button', { name: label, exact: true });
        await action.waitFor();
        await page.evaluate(() => document.fonts.ready);
        assert.equal(await layout.locator('button, input, select, a').count(), 1);
        assert.equal(await story.locator('.brand').innerText(), 'QuoteDesk');
        assert.equal(await story.locator('h2').innerText(), 'From enquiry\nto final payment.');
        assert.equal(await entry.locator('h1').innerText(), 'Sign in to QuoteDesk');
        assert.equal(await page.locator('#login .workspace-dock, #login form').count(), 0);
        assert.doesNotMatch(await layout.innerText(), /@fixture|@demo|Switch workspace|Admin password/i);
        assert.equal(await page.isVisible('#shell'), false);
        const card = await layout.boundingBox();
        const brand = await story.boundingBox();
        const panel = await entry.boundingBox();
        const button = await action.boundingBox();
        const { width, height } = page.viewportSize();
        assert.ok(Math.abs(card.x + card.width / 2 - width / 2) <= 2);
        assert.ok(Math.abs(card.y + card.height / 2 - height / 2) <= 2);
        if (width > 680) {
          assert.ok(Math.abs(brand.x + brand.width - panel.x) <= 1);
          assert.ok(await story.locator('.entry-steps').isVisible());
        } else {
          assert.ok(Math.abs(brand.y + brand.height - panel.y) <= 1);
        }
        assert.ok(Math.abs(button.x + button.width / 2 - (panel.x + panel.width / 2)) <= 1);
        assert.ok(button.width >= panel.width * .7 && button.width < panel.width);
      };
      page = await openContext(true);
      await visit('/?view=dashboard#admin');
      await verifyEntry('Sign in with Google');
      await checkWidths('Branded sign-in with one Google button');
      await page.click('[data-google] button');
      await page.locator('[data-owner]').waitFor();
      assert.equal(await page.locator('[name=email], [name=password], [name=next]').count(), 0);
      offset += 11 * 60000;
      await page.reload();
      await page.getByRole('button', { name: 'Start again with Google' }).click();
      await page.click('[data-google] button');
      await page.locator('[data-owner]').waitFor();
      assert.equal(new URL(page.url()).hash, '#admin');
      stage('expired owner setup returns to Google and retains the requested page');
      await page.click('[data-owner] button');
      await page.locator('.owner-qr').waitFor();
      await checkWidths('Owner authenticator');
      await page.fill('[data-owner] [name=appCode]', fixture.appCode());
      await page.click('[data-owner] button');
      await page.locator('[data-owner] [name=next]').waitFor();
      await page.reload();
      await page.fill('[data-owner] [name=next]', process.env.ADMIN_PASSWORD);
      await page.fill('[data-owner] [name=repeat]', process.env.ADMIN_PASSWORD);
      await page.click('[data-owner] button');
      await page.locator('[data-owner] [name=code]').waitFor();
      await page.fill('[data-owner] [name=code]', latestCode());
      await page.click('[data-owner] button');
      await page.locator('[name=qrSeconds]').waitFor();
      await fits();
      stage('Google owner, authenticator, password setup and extra email verification');
      assert.equal(await page.inputValue('[name=qrMode]'), 'upi');
      assert.match(await page.innerText('[data-qr-mode]'), /Manual UPI QR/);
      await checkWidths('Manual UPI status');
      await page.selectOption('[name=qrSeconds]','30');
      await page.click('[data-form] [type=submit]');
      await page.fill('#dlg [name=current]',process.env.ADMIN_PASSWORD);
      await page.fill('#dlg [name=appCode]', nextCode());
      await page.click('#dlg [data-ok]');
      await page.locator('#dlg [name=code]').waitFor();
      await page.fill('#dlg [name=code]', latestCode());
      await page.click('#dlg [data-ok]');
      await page.locator('#dlg[open]').waitFor({ state:'detached' });
      assert.equal(await page.inputValue('[name=qrSeconds]'),'30');
      stage('QR duration saved');
      // These two examples are now submitted from the owner workspace, not a public form.
      const records = [
        { name: 'Local Fixture', email: 'small@fixture.invalid', autoSend: false,
          items: [{ id: 'web_pages', qty: 3 }, { id: 'identity', qty: 1 }, { id: 'supabase', qty: 1 }] },
        { name: clientName, email: 'large@fixture.invalid', items: [{ id: 'web_pages', qty: 3 }] },
      ];
      for (const record of records) {
        const status = await page.evaluate(async body => {
          const { api } = await import('/js/ui.js');
          return (await api('/api/inquiries', { method: 'POST', body: { ...body, mode: 'catalog' } })).status;
        }, record);
        assert.ok(record.autoSend === false ? ['ready', 'needs_review'].includes(status) : status === 'sent');
      }
      await visit('/?view=dashboard#quotes');
      await page.locator('[data-select-group]').waitFor();
      await page.locator('[data-select-all]').check();
      assert.equal(await page.locator('[data-select-row]:checked').count(),2);
      await page.selectOption('[data-select-group]','0');
      assert.equal(await page.locator('[data-select-row]:checked').count(),1);
      await page.selectOption('[data-select-group]','invert');
      assert.equal(await page.locator('[data-select-row]:checked').count(),1);
      await fits();
      await page.click('[data-export]');
      const chosen = JSON.parse(await downloadReport('json', 'selected'));
      assert.equal(chosen.length, 1);
      assert.equal(typeof chosen[0].quotedINR, 'number');
      await page.click('[data-export]');
      await page.keyboard.press('Escape');
      await page.locator('#dlg[open]').waitFor({ state: 'detached' });
      assert.equal(await page.locator('[data-export]').getAttribute('aria-expanded'), 'false');
      stage('filtered multi-select, invert and selected quotes export');
      await visit('/?view=dashboard#new');
      await page.locator('[data-recent-source]').waitFor();
      assert.equal(await page.inputValue('[data-recent-source]'), 'quoted');
      const frequent = page.locator('.nq-tile[data-add-item="web_pages"]');
      assert.match(await frequent.innerText(), /2 quotes/);
      await frequent.click();
      await page.locator('.nq-chip[data-add-item="web_pages"]').click();
      await page.locator('[data-go]:enabled').waitFor();
      assert.equal(await page.locator('[data-line]').count(), 1);
      assert.equal(await page.inputValue('[data-qty]'), '2');
      await page.fill('[data-filter]', 'website');
      assert.equal(await page.locator('[data-shortcuts]').isVisible(), false);
      await page.click('[data-reset-search]');
      await page.click('[data-view-quote]');
      await page.click('[data-step="-1"]');
      assert.equal(await page.inputValue('[data-qty]'), '1');
      await page.locator('[data-go]:enabled').waitFor();
      await fits();
      await page.click('[data-clear]');
      assert.equal(await page.locator('[data-line]').count(), 0);
      assert.equal(await page.locator('[data-net]').textContent(), '₹0');
      stage('frequent services, one-tap repeat, filtered catalog and mobile quote cart');
      await page.selectOption('[name=discountKind]','p10');
      assert.equal(await page.locator('[name=discountValue]').isVisible(),false);
      await page.selectOption('[name=discountKind]','fixed');
      assert.equal(await page.locator('[name=discountValue]').isVisible(),true);
      await fits();
      stage('mobile discount presets and custom amount');
      // End the previous example without leaving a half-entered discount
      // in the unsaved, same-tab quote.
      await page.selectOption('[name=discountKind]', 'none');
      const adminPage = page;
      page = await openContext(true);
      const sample = sent.find(message => message.to.includes('large@fixture.invalid') && message.html.includes('Accept quotation'));
      assert.ok(sample, 'Expected the synthetic quotation email');
      await page.setContent(sample.html);
      await page.getByRole('link',{name:'Accept quotation'}).first().click();
      await page.getByRole('button', { name: 'Accept quotation' }).waitFor();
      assert.equal(new URL(page.url()).search, '');
      await page.reload();
      await checkPrintable('View full quotation', 'Quotation');
      await page.getByRole('button',{name:'Accept quotation'}).click();
      await checkPrintable('View or download invoice', 'Tax invoice');
      stage('client quotation and invoice open, print and download directly as PDFs');
      await page.getByRole('link',{name:/Pay .* by UPI/}).click();
      await page.locator('#make').waitFor();
      assert.equal(new URL(page.url()).search, '');
      await page.click('#make');
      await page.locator('#live img').waitFor();
      const codeBeforeRefresh = await page.textContent('#ref');
      const uriBeforeRefresh = await page.getAttribute('#applink','href');
      await page.reload();
      await page.locator('#live img').waitFor();
      assert.equal(await page.textContent('#ref'), codeBeforeRefresh);
      assert.equal(await page.getAttribute('#applink','href'), uriBeforeRefresh);
      assert.equal(new URL(page.url()).search,'');
      stage('payment refresh preserves the same QR, recipient and reference');
      await fits();
      assert.equal(await page.locator('#paycard input').count(),0);
      await page.click('#report');
      await page.locator('#message').filter({hasText:'Payment reported'}).waitFor();
      assert.equal(await page.locator('#make').isVisible(),false);
      assert.equal(await page.locator('#live img').count(),0);
      stage('quote accepted and QR hidden on report; no client reference or second QR');
      const payerView = page;
      page = adminPage;
      await visit('/?view=dashboard#reminders');
      await page.locator('.rem-row').waitFor();
      assert.equal(await page.locator('[data-nav=history] + [data-nav=reminders]').count(), 1);
      assert.equal(await page.locator('.rem-row').count(), 1);
      assert.match(await page.locator('.rem-row').innerText(), /Verify payment first/);
      await checkWidths('Owner reminders');
      assert.match(await page.innerText('.rem-delivery'), /Automatic email reminders/);
      await page.click('[data-email-setup]');
      const connections = page.locator('[data-connections]');
      await connections.waitFor();
      assert.equal(await connections.locator('input, textarea').count(), 0);
      for (const setting of ['RESEND_API_KEY', 'EMAIL_FROM', 'CRON_SECRET', 'GOOGLE_CLIENT_ID', 'RAZORPAY_KEY_ID']) {
        assert.ok((await connections.innerText()).includes(setting));
      }
      await checkWidths('Admin connection instructions');
      await connections.getByRole('link', { name: 'Review reminders' }).click();
      await page.click('[data-rem-preview]');
      assert.match(await page.innerText('.rem-preview-body'), /Verify payment first/);
      assert.doesNotMatch(await page.innerText('.rem-preview-body'), /Collect by|Follow up by|Due today/);
      await checkWidths('Automatic reminder preview');
      await page.click('#dlg [data-ok]');
      await page.click('[data-export]');
      const reminders = JSON.parse(await downloadReport('json', 'all'));
      assert.equal(reminders.length, 1);
      assert.equal(reminders[0].nextINR, null);
      assert.equal(reminders[0].status, 'Verify payment first');
      await page.fill('[data-rem-search]', 'No such company');
      assert.equal(await page.locator('.rem-row').count(), 0);
      assert.ok(await page.locator('[data-export]').isDisabled());
      await page.fill('[data-rem-search]', 'Oak');
      await page.reload();
      await page.locator('.rem-row').click();
      await page.waitForURL(/#quote-\w+$/);
      stage('reminders after History, search, reload and linked invoice');
      await visit('/?view=dashboard#overview');
      await page.locator('[data-ov-list]').waitFor();
      assert.equal(await page.locator('#view h1').textContent(), 'Overview');
      assert.equal(await page.locator('[data-ov-charts], [data-ov-classic]').count(), 0);
      assert.equal(await page.locator('#shell.ov-inline').count(), 1);
      assert.equal(await page.locator('.ov-metric').count(), 4);
      assert.equal(await page.locator('.ov-panels .ov-card').count(), 3);
      assert.equal(await page.locator('.ov-track').count() > 0, true);
      assert.equal(await page.locator('.ov-ring strong').textContent(), '2');
      assert.equal(await page.locator('.ov-records tr[data-href]:visible').count(), 2);
      assert.equal(await page.locator('.ov-cta').getAttribute('href'), '#new');
      await checkWidths('Overview with inline charts');
      await page.click('[data-ov-bell]');
      await page.locator('.ov-attention:focus').waitFor();
      await page.selectOption('[data-ov-list]', 'dues');
      assert.equal(await page.locator('.ov-records tr[data-href]:visible').count(), 1);
      await page.click('[data-ov-mode="dark"]');
      const previousSync = await page.locator('[data-ov-sync]').elementHandle();
      await previousSync.click();
      await previousSync.waitForElementState('hidden');
      await page.locator('.ov-dark [data-ov-mode="dark"][aria-pressed="true"]').waitFor();
      assert.equal(await page.inputValue('[data-ov-list]'), 'dues');
      await page.click('[data-ov-mode="light"]');
      await page.selectOption('[data-ov-list]', 'activity');
      await page.locator('.ov-records .ov-message').first().waitFor();
      await fits();
      stage('guest rates and team overview: charts, notifications, theme, records, sync');
      await visit('/?view=dashboard#new');
      await page.locator('[data-recent-source]').waitFor();
      assert.equal(await page.inputValue('[data-recent-source]'), 'sold');
      assert.equal(await page.locator('.nq-chip').count(), 1);
      assert.equal(await page.locator('.nq-chip').getAttribute('data-add-item'), 'web_pages');
      await checkWidths('New quote');
      await page.selectOption('[data-recent-source]', 'quoted');
      assert.ok(await page.locator('.nq-chip').count() > 1);
      stage('recently sold shows only invoiced services; quoted includes unsold work');
      await visit('/?view=dashboard#quotes-accepted');
      await page.locator('[data-table] tr[data-href] .c-num span').first().click();
      await page.locator('[data-verify][data-ok]').click();
      await page.fill('#dlg [name=bankRef]','STATEMENT-4733');
      await page.click('#dlg [data-ok]');
      await page.locator('#dlg[open]').waitFor({state:'detached'});
      await page.locator('.kv').filter({hasText:'STATEMENT-4733'}).first().waitFor();
      await fits();
      await db.requestScope(async () => {
        await db.init();
        const invoice = db.load().quotes.find(q=>q.invoiceNumber);
        assert.equal(invoice.payments.length,1);
        assert.equal(invoice.paidAmount,invoice.payments[0].amount);
        assert.equal(invoice.payRequests[0].status,'paid');
      });
      await payerView.locator('#paycard .note').filter({hasText:'Payment confirmed'}).waitFor({timeout:18000});
      assert.equal(await payerView.locator('#live img').count(),0);
      await payerView.close();
      stage('administrator matched one deposit; customer status updated automatically; exactly one receipt in PostgreSQL');
      // Manual direct UPI without a bank connector. The exception must stay
      // separate from income, be findable and clear only after a bank return.
      const paymentUrl = page.url();
      const openOverview = async () => {
        await visit('/?view=dashboard#overview-charts');
        await page.locator('[data-ov-list]').waitFor();
        return page.locator('.ov-metrics strong').allTextContents();
      };
      const salesBefore = await openOverview();
      await page.goto(paymentUrl);
      await page.click('[data-extra-credit]');
      await page.fill('#dlg [name=amount]', '20.50');
      await page.fill('#dlg [name=bankRef]', 'CREDIT-8842');
      await page.check('#dlg [name=confirmed]');
      await page.click('#dlg [data-ok]');
      await page.locator('[data-bank-return]').waitFor();
      await fits();
      assert.deepEqual(await openOverview(), salesBefore);
      const creditLabel = page.locator('.ov-attention .ov-message').filter({ hasText:'Review ₹20.50 credit' });
      await creditLabel.waitFor();
      await page.selectOption('[data-ov-list]', 'credits');
      const reviewRows = page.locator('[data-ov-section="credits"] tbody tr');
      assert.equal(await reviewRows.count(), 1);
      assert.match(await reviewRows.innerText(), /₹20\.50/);
      await checkWidths('Bank credits');
      await visit('/?view=dashboard#overview');
      await creditLabel.waitFor();
      await page.selectOption('[data-ov-list]', 'credits');
      await reviewRows.click();
      await page.waitForURL(paymentUrl);
      await page.reload();
      await page.click('[data-bank-return]');
      const statement = await page.locator('#dlg .credit-summary').innerText();
      assert.match(statement, /CREDIT-8842/);
      assert.match(statement, /₹20\.50/);
      await page.fill('#dlg [name=refundId]', 'RETURN-8842');
      await page.check('#dlg [name=confirmed]');
      await page.click('#dlg [data-ok]');
      await page.locator('.payment-alert.ok').filter({ hasText: 'RETURN-8842' }).waitFor();
      assert.deepEqual(await openOverview(), salesBefore);
      await page.selectOption('[data-ov-list]', 'credits');
      assert.equal(await reviewRows.count(), 0);
      assert.equal(await creditLabel.count(), 0);
      await db.requestScope(async () => {
        await db.init();
        const invoice = db.load().quotes.find(q => q.invoiceNumber);
        assert.equal(invoice.payments.length, 1);
        const [credit] = invoice.duplicateCharges;
        assert.equal(credit.amount, 20.5);
        assert.equal(credit.status, 'processed');
        assert.equal(credit.refundId, 'RETURN-8842');
      });
      stage('manual UPI exception and completed return survive reload with unchanged financial cards');
      await visit('/?view=dashboard#history');
      await page.selectOption('[data-filter-type]', 'payment');
      await page.locator('[data-select-all]').check();
      await page.click('[data-export-selected]');
      assert.equal(await page.locator('.export-kind').count(), 4);
      assert.equal(await page.locator('[data-export-scope] option').count(), 3);
      await checkWidths('Export dropdown');
      const csv = await downloadReport('csv', 'selected');
      const lines = csv.toString().trim().split(/\r?\n/);
      assert.equal(lines.length, 2);
      assert.ok(lines[1].includes(',"payment",'));
      assert.ok(lines[1].includes(`,"${clientName}",`));
      assert.ok(lines[1].includes(',"STATEMENT-4733",'));
      await page.click('[data-clear-selection]');
      await page.click('[data-export]');
      const pdf = (await downloadReport('pdf', 'filtered')).toString('latin1');
      assert.match(pdf, /^%PDF-/);
      assert.match(pdf, /%%EOF\s*$/);
      await page.click('[data-export]');
      const xlsx = await downloadReport('xlsx', 'filtered');
      assert.equal(xlsx.subarray(0,2).toString(), 'PK');
      assert.ok(xlsx.includes('xl/worksheets/sheet1.xml'));
      await page.click('[data-export]');
      const history = JSON.parse(await downloadReport('json', 'filtered', 'all'));
      assert.ok(history.length > 1);
      assert.equal(history.filter(r => r.type === 'payment').length, 1);
      assert.equal(history.find(r => r.type === 'payment').reference, 'STATEMENT-4733');
      assert.equal(history.some(r => 'quoteId' in r || 'email' in r || 'exportKey' in r), false);
      stage('owner reports: one selected CSV receipt, filtered PDF and Excel, explicit all-history JSON');
      await visit('/?view=dashboard#admin-security');
      await page.locator('tr').filter({ hasText:'credit returned' }).filter({ hasText:'₹20.50' }).waitFor();
      await page.locator('[data-test-mail]').click();
      await page.fill('#dlg [name=current]',process.env.ADMIN_PASSWORD);
      await page.click('#dlg [data-ok]');
      await page.locator('#dlg [name=code]').waitFor();
      assert.equal(await page.locator('#dlg [name=current]').isDisabled(),true);
      assert.equal(await page.inputValue('#dlg [name=current]'),'');
      await page.fill('#dlg [name=code]',latestCode());
      await page.click('#dlg [data-ok]');
      await page.locator('#dlg[open]').waitFor({state:'detached'});
      await fits();
      stage('verification with a cleared and disabled password field');
      const phrase = code();
      await page.click('[data-export-business]');
      await page.selectOption('#dlg [name=destination]','database');
      await page.fill('#dlg [name=current]',process.env.ADMIN_PASSWORD);
      await page.fill('#dlg [name=phrase]',phrase);
      await page.fill('#dlg [name=repeat]',phrase);
      const localDownload = page.waitForEvent('download');
      await page.click('#dlg [data-ok]');
      const device = await localDownload;
      const first = fs.readFileSync(await device.path());
      await page.click('[data-database-files]');
      await page.locator('#dlg [name=archive]').waitFor();
      const dbDownload = page.waitForEvent('download');
      await page.click('#dlg [data-ok]');
      const retrieved = await dbDownload;
      const stored = fs.readFileSync(await retrieved.path());
      assert.ok(stored.equals(first));
      await page.click('[data-check-business]');
      await page.locator('#dlg [name=file]').setInputFiles({ name:'synthetic.qdb', mimeType:'application/octet-stream', buffer:stored });
      await page.fill('#dlg [name=phrase]',phrase);
      await page.click('#dlg [data-ok]');
      await page.locator('#dlg[open]').waitFor({state:'detached'});
      const { verifyArchive } = await import('../frontend/js/backup.js');
      const checked = await verifyArchive(new Blob([stored]),phrase);
      assert.equal(checked.quotes,2);
      assert.equal(checked.invoices,1);
      assert.equal(checked.payments,1);
      assert.equal(checked.reconciled,true);
      stage('mobile database backup, byte-identical download and local totals check');
      await page.click('[data-export-business]');
      await page.selectOption('#dlg [name=destination]','drive');
      await page.fill('#dlg [name=current]',process.env.ADMIN_PASSWORD);
      await page.fill('#dlg [name=phrase]',phrase);
      await page.fill('#dlg [name=repeat]',phrase);
      await page.click('#dlg [data-ok]');
      await page.locator('#dlg [data-ok]').filter({hasText:'Choose destination'}).waitFor();
      await page.click('#dlg [data-cancel]');
      stage('Drive or Files option ready; no external share performed');
      await visit('/?view=dashboard#overview');
      await page.locator('[data-quick-service="web_pages"]').click();
      await page.waitForURL(/#new$/);
      assert.equal(await page.inputValue('[data-qty]'),'1');
      assert.equal(await page.locator('.nq-enquiry').count(), 0);
      await page.fill('#nq [name=name]', 'New Estimate');
      await page.fill('#nq [name=email]', 'estimate@fixture.invalid');
      await page.selectOption('#nq [name=documentMode]', 'provisional');
      assert.equal(await page.locator('#nq [name=sendMode]').isDisabled(), true);
      await page.locator('[data-go]:enabled').click();
      await page.waitForURL(/#quote-/);
      await page.locator('[data-check-price]').waitFor({ state:'attached' });
      await page.locator('details:has([data-check-price]) summary').click();
      await page.fill('[data-check-price] [name=service]', 'Meta API');
      await page.click('[data-check-price] button');
      await page.locator('[data-comparison]').filter({ hasText:'Which Meta product?' }).waitFor();
      assert.equal(priceLookups, 0);
      await db.requestScope(async () => {
        await db.init({ lock:true });
        const reader = require('../backend/src/extractor');
        for (let i = 0; i < 21 && !reader.aiBudget().available; i++) await reader.extract('Need a simple 2 page website');
        assert.ok(reader.aiBudget().available);
        db.save();
        await db.settle();
      });
      await page.fill('[data-check-price] [name=service]', 'Telemetry mapping');
      await page.selectOption('[data-check-price] [name=unit]', 'module');
      await page.click('[data-check-price] button');
      await page.locator('[data-research]').waitFor();
      assert.equal(priceLookups, 0);
      await page.click('[data-research]');
      await page.locator('[data-comparison]').filter({ hasText:'₹12,500 – ₹13,900' }).waitFor();
      assert.equal(priceLookups, 1);
      const offer = page.locator('[data-suggested]').first();
      assert.equal(await offer.isDisabled(), true);
      await page.locator('[data-checked-source]').first().check();
      await offer.click();
      assert.equal(await page.inputValue('#dlg [name=amount]'), '12500');
      await page.click('#dlg [data-cancel]');
      assert.ok(!(await page.locator('[data-sheet]').innerText()).includes('Telemetry mapping'));
      stage('opt-in search: fixture citations, explicit source check, no price applied on cancellation');
      await fits();
      await page.locator('[data-act=approve]').click();
      const confirm = page.locator('#dlg[open] [data-ok]');
      if (await confirm.count()) await confirm.click();
      await page.locator('[data-provisional=accept]').waitFor();
      await page.locator('[data-provisional=accept]').click();
      await page.click('#dlg [data-ok]');
      await page.locator('[data-provisional=finalize]').waitFor();
      await fits();
      stage('top invoiced service to reviewed working estimate, unpriced gap and 48-hour target');
      await visit('/?view=dashboard#overview-charts');
      await page.selectOption('[data-ov-list]','recent');
      await page.locator('[data-copy-quote]:visible').first().click();
      assert.equal(await page.inputValue('#dlg [name=name]'), '');
      await page.fill('#dlg [name=name]', 'Fresh client');
      await page.click('#dlg [data-ok]');
      await page.waitForURL(/#quote-/);
      await page.locator('h1').filter({hasText:'Fresh client'}).waitFor();
      await page.locator('[data-act=discard]').waitFor();
      assert.equal(await page.locator('[data-act=delete]').count(), 0);
      await fits();
      stage('copy to new client is editable without old contact details');
      await visit('/?view=dashboard#admin-business');
      await page.locator('[data-profile]').waitFor();
      await page.fill('[data-profile] [name=prior]', '20000');
      await page.fill('[data-profile] [name=spent]', '15000');
      await page.fill('[data-profile] [name=losses]', '1000');
      await page.fill('[data-profile] [name=cost]', '30000');
      await page.click('[data-add-ref]');
      await page.fill('[data-prop=name]', 'Signal mapping');
      await page.fill('[data-prop=amount]', '7800');
      await page.fill('[data-prop=provider]', 'Local sample');
      await page.fill('[data-prop=observed]',new Date().toISOString().slice(0,10));
      await page.click('[data-profile] [type=submit]');
      await page.fill('#dlg [name=appCode]', nextCode());
      await page.fill('#dlg [name=current]',process.env.ADMIN_PASSWORD);
      await page.click('#dlg [data-ok]');
      await page.locator('#dlg [name=code]').waitFor();
      await page.fill('#dlg [name=code]',latestCode());
      await page.click('#dlg [data-ok]');
      await page.locator('.owner-comparison').filter({hasText:'₹4,000'}).waitFor();
      assert.equal(await page.locator('.owner-logic').count(), 0);
      await fits();
      await visit('/?view=dashboard#admin-workspace');
      await page.fill('[data-staff-add] [name=staff]', 'operator@fixture.invalid');
      await page.click('[data-staff-add] button');
      assert.equal(await page.isChecked('[data-invoices]'), false);
      await page.check('[data-invoices]');
      assert.equal(await page.inputValue('[data-staff-email]'), 'own:1');
      assert.equal(await page.locator('[data-staff-email] option').count(), 2);
      await checkWidths('Workspace access rules');
      await fits();
      await page.click('[data-members-save]');
      await page.fill('#dlg [name=current]', process.env.ADMIN_PASSWORD);
      await page.fill('#dlg [name=appCode]', nextCode());
      await page.click('#dlg [data-ok]');
      await page.locator('#dlg [name=code]').waitFor();
      await page.fill('#dlg [name=code]', latestCode());
      await page.click('#dlg [data-ok]');
      await page.locator('#dlg[open]').waitFor({ state: 'detached' });
      const ownerTab = page;
      page = await openContext(false, 'operator@fixture.invalid');
      await visit('/?access=staff#overview');
      await page.click('[data-google] button');
      await page.locator('.ov-metrics').waitFor();
      assert.equal(await page.locator('#view h1').textContent(), 'My workspace');
      assert.equal(await page.locator('.ov-records tr[data-href]').count(), 0);
      assert.equal(await page.locator('[data-nav=admin]').isVisible(), false);
      assert.equal(await page.locator('[data-nav=reminders]').isVisible(), false);
      await checkWidths('Staff workspace');
      await visit('/?view=dashboard#history');
      await page.locator('[data-filter-type]').waitFor({ state: 'attached' });
      assert.equal(await page.locator('[data-export],[data-export-selected]').count(), 0);
      await page.close();
      page = ownerTab;
      stage('staff has its own empty workspace and no owner tabs');
      await visit('/?view=dashboard#admin-activity');
      await page.fill('[data-activity-form] input','admin owner');
      await page.click('[data-activity-form] button');
      await page.locator('[data-activity-rows] tr').filter({hasText:'admin owner'}).first().waitFor();
      await fits();
      stage('private business setup, staff scope selector and 30-day activity');
      await visit('/?view=dashboard#settings-catalog');
      await page.selectOption('[data-variant]','2');
      await page.fill('#dlg [name=fixedPrice]', '9900');
      await page.click('#dlg [data-ok]');
      await page.locator('[data-edit]').filter({hasText:'Static dashboard'}).waitFor();
      await fits();
      stage('review-only static dashboard variant with a fixed base');
      await visit('/?view=dashboard#new');
      await page.click('[data-new-item]');
      await page.fill('#dlg [name=description]', 'Proof sheet');
      await page.fill('#dlg [name=unitPrice]', '1,250');
      await page.fill('#dlg [name=qty]', '2');
      assert.match(await page.innerText('[data-line-base]'), /2,500/);
      assert.equal(await page.isChecked('#dlg [name=saveItem]'), false);
      await checkWidths('Add item dialog');
      await page.click('#dlg [data-ok]');
      await page.locator('[data-line] [data-edit-item]').waitFor();
      await page.locator('[data-go]:enabled').waitFor();
      assert.equal(await page.inputValue('[name=sendMode]'), 'review');
      assert.match(await page.innerText('[data-line] [data-amount]'), /2,500/);
      await page.click('[data-line] [data-edit-item]');
      await page.fill('#dlg [name=unitPrice]', '1500');
      await page.click('#dlg [data-ok]');
      await page.locator('[data-go]:enabled').waitFor();
      assert.match(await page.innerText('[data-line] [data-amount]'), /3,000/);
      await page.selectOption('[name=discountKind]', 'fixed');
      await page.fill('[name=discountValue]', '450');
      await page.locator('[data-go]:enabled').waitFor();
      assert.match(await page.innerText('[data-totals]'), /450/);
      await checkWidths('Manual rate and discount');
      await page.fill('#nq [name=name]', 'Custom item client');
      const beforeReload = await page.textContent('[data-net]');
      await page.waitForTimeout(100);
      assert.equal(await page.evaluate(() => Object.values(sessionStorage).join('').includes('Custom item client')), false);
      await page.reload();
      await page.locator('[data-go]:enabled').waitFor();
      assert.equal(new URL(page.url()).hash, '#new');
      assert.equal(await page.inputValue('#nq [name=name]'), 'Custom item client');
      assert.equal(await page.inputValue('[name=discountValue]'), '450');
      assert.equal(await page.textContent('[data-net]'), beforeReload);
      assert.equal(await page.inputValue('[name=sendMode]'), 'review');
      stage('same-tab encrypted draft restores price, quantities, customer, discount and total, never auto-sends');
      const expectedTotal = await page.textContent('[data-net]');
      await page.click('[data-go]');
      await page.waitForURL(/#quote-/);
      await page.locator('[data-sheet]').waitFor();
      assert.ok((await page.innerText('[data-sheet]')).includes(expectedTotal));
      await visit('/?view=dashboard#new');
      await page.click('.nq-catalog[data-add-item="web_pages"]');
      await page.locator('[data-go]:enabled').waitFor();
      const originalUnit = await page.innerText('[data-unit]');
      await page.click('[data-edit-item]');
      await page.fill('#dlg [name=unitPrice]', '3300');
      await page.click('#dlg [data-ok]');
      await page.locator('[data-go]:enabled').waitFor();
      assert.match(await page.innerText('[data-unit]'), /3,300/);
      await page.click('[data-edit-item]');
      await page.click('[data-use-rate]');
      assert.equal(await page.innerText('[data-unit]'), originalUnit);
      await page.click('[data-clear]');
      await page.click('[data-new-item]');
      await page.fill('#dlg [name=description]', 'Printed insert');
      await page.fill('#dlg [name=unitPrice]', '125');
      await page.check('#dlg [name=saveItem]');
      await page.fill('#dlg [name=hours]', '1');
      await fits();
      await page.click('#dlg [data-ok]');
      await page.locator('[data-line="printed_insert"]').waitFor();
      await visit('/?view=dashboard#new');
      await page.locator('.nq-catalog[data-add-item="printed_insert"]').waitFor();
      assert.equal(await page.locator('.nq-catalog:has-text("Proof sheet")').count(), 0);
      stage('manual quote-only item, pricing, discount, saved draft, rate reset and explicit catalog save');
      await visit('/?view=dashboard#quotes');
      await page.click('[href="#admin-business-static"]');
      await page.locator('[data-owner-service]').waitFor();
      assert.equal(await page.inputValue('[data-owner-service] [name=serviceName]'), 'Static website');
      await page.fill('[data-owner-service] [name=serviceName]', 'Static website');
      await page.fill('[data-owner-service] [name=fee]', '18000');
      await page.fill('[data-owner-service] [name=effort]', '18');
      await page.fill('[data-owner-service] [name=scopeNote]', '5 pages. Hosting excluded.');
      await checkWidths('Owner onboarding');
      await page.click('[data-owner-service] [type=submit]');
      await page.click('[data-start-rate="static_website"]');
      await page.locator('[data-line="static_website"]').waitFor();
      await page.locator('[data-go]:enabled').waitFor();
      assert.match(await page.innerText('[data-line="static_website"] [data-amount]'), /18,000/);
      await page.locator('[data-select-contact]').waitFor();
      assert.equal(await page.inputValue('#nq [name=email]'),'');
      await page.selectOption('[data-select-contact]','0');
      assert.ok(await page.inputValue('#nq [name=name]'));
      assert.equal(await page.inputValue('#nq [name=discountKind]'),'none');
      await page.selectOption('[data-select-contact]','');
      assert.equal(await page.inputValue('#nq [name=name]'),'');
      await page.fill('#nq [name=name]', 'Website buyer');
      await page.click('.nq-more > summary');
      await page.fill('#nq [name=buyerGstin]', '27ABCDE1234F1Z5');
      await page.fill('#nq [name=billingAddress]', 'Pune 411001');
      await checkWidths('New quote client details');
      await page.click('[data-go]');
      await page.locator('.client-kv').filter({hasText:'Pune 411001'}).waitFor();
      await visit('/?view=dashboard#admin-security');
      await page.locator('[data-storage-status]').waitFor();
      await page.selectOption('[data-retention] [name=policy]', 'daily');
      await fits();
      await page.selectOption('[data-retention] [name=policy]', 'weekly');
      await checkWidths('Backup status');
      stage('owner rate to quote, opt-in recent contact, GSTIN, archive frequency choices');

      await visit('/?view=dashboard#quotes');
      await page.locator('[data-seller="static_website"]').waitFor();
      await visit('/?view=dashboard#overview');
      await page.locator('[data-quick-service="static_website"]').waitFor();
      assert.match(await page.innerText('[data-quick-service="static_website"]'), /Saved rate/);
      await visit('/?view=dashboard#quotes');
      assert.match(await page.innerText('[data-seller="static_website"]'), /18,000/);
      assert.equal(await page.locator('[data-seller="web_pages"]').count(), 1);
      await page.click('[data-quote-recent] summary');
      assert.equal(await page.locator('.recent-sale').count(),5);
      await checkWidths('Top sellers and recent invoices');
      await page.click('[data-seller="static_website"]');
      await page.locator('[data-line="static_website"]').waitFor();
      assert.equal(await page.inputValue('#nq [name=name]'), '');
      await page.click('[data-clear]');
      await visit('/?view=dashboard#quotes-accepted');
      await page.fill('[data-q]', 'Oak');
      await page.locator('[data-table] .quote-invoice').waitFor();
      await page.waitForTimeout(90);
      await page.reload();
      await page.locator('[data-table] .quote-invoice').waitFor();
      assert.equal(await page.inputValue('[data-q]'), 'Oak');
      assert.equal(new URL(page.url()).hash, '#quotes-accepted');
      await page.fill('[data-q]', '');
      await page.selectOption('[data-filter-status]', 'drafts');
      await page.locator('[data-f=drafts][aria-pressed=true]').waitFor({state:'attached'});
      await page.selectOption('[data-select-group]', 'eligible');
      const count = await page.locator('[data-select-row]:checked').count();
      assert.ok(count >= 2);
      await page.click('[data-delete-selected]');
      assert.equal(await page.locator('#dlg input').count(), 0);
      await page.click('#dlg [data-ok]');
      await page.locator('#dlg[open]').waitFor({state:'detached'});
      await page.locator('[data-select-row]:checked').first().waitFor({state:'detached'});
      await page.selectOption('[data-filter-status]', 'discarded');
      await page.locator('[data-permanent]').waitFor();
      await page.selectOption('[data-select-group]','eligible');
      assert.equal(await page.locator('[data-select-row]:checked').count(), count);
      await page.click('[data-delete-selected]');
      assert.equal(await page.locator('#dlg input').count(), 0);
      await page.click('#dlg [data-ok]');
      await page.locator('[data-delete-selected]').waitFor({state:'detached'});
      stage('static website quick add, retained search, invoice links, password-free multi-draft discard and restore');
      await visit('/?view=dashboard#admin-transactions');
      const events = page.locator('[data-activity-rows] tr');
      await events.filter({hasText:'payment recorded'}).first().waitFor();
      await events.filter({hasText:'credit returned'}).first().waitFor();
      await checkWidths('Transactions');
      // Advance only the synthetic verification clock, before starting the short QR.
      offset += 65000;
      const firstDevice = page;
      page = await openContext(false);
      await visit('/?view=dashboard#admin');
      await verifyEntry('Sign in with Google');
      await page.click('[data-google] button');
      await page.locator('[data-owner] [name=password]').waitFor();
      assert.doesNotMatch(await page.innerText('#login'), /@fixture|Switch workspace|Your workspace|From quote/i);
      await page.reload();
      await verifyEntry('Log in');
      await page.click('[data-resume]');
      await page.fill('[data-owner] [name=password]', process.env.ADMIN_PASSWORD);
      await page.fill('[data-owner] [name=appCode]', fixture.appCode());
      await page.click('[data-owner] button');
      await page.locator('[data-owner] [name=code]').waitFor();
      await page.fill('[data-owner] [name=code]', latestCode());
      await page.click('[data-owner] button');
      await page.locator('[name=qrSeconds]').waitFor();
      const otherDevice = page;
      await visit('/?view=dashboard#admin-security');
      await page.locator('.account-panel').waitFor();
      assert.equal(await page.locator('.account-event').filter({hasText:'Signed in'}).count(), 2);
      await visit('/?view=dashboard#admin');
      await page.fill('[name=upiId]', 'replacement@fixture');
      offset += 65000;
      page = firstDevice;
      await page.goto(paymentUrl);
      await page.click('[data-act=qr]');
      await page.locator('#dlg .qrpop img').waitFor();
      assert.match(await page.innerText('#dlg'),/studio@fixture/);
      const originalRef = await page.textContent('#dlg .mono');
      page = otherDevice;
      await page.click('[data-form] [type=submit]');
      await page.fill('#dlg [name=appCode]', fixture.appCode());
      await page.fill('#dlg [name=current]',process.env.ADMIN_PASSWORD);
      await page.click('#dlg [data-ok]');
      await page.locator('#dlg [name=code]').waitFor();
      await page.fill('#dlg [name=code]',latestCode());
      await page.click('#dlg [data-ok]');
      await page.locator('#dlg[open]').waitFor({state:'detached'});
      assert.equal(await page.inputValue('[name=upiId]'),'replacement@fixture');
      await visit('/?view=dashboard#overview');
      await page.locator('.ov-attention').filter({hasText:'UPI receiving account changed'}).waitFor();
      await page.click('[data-signout]');
      await page.waitForURL(origin + '/');
      page = firstDevice;
      await page.reload();
      await page.locator('#dlg .qrpop img').waitFor();
      assert.match(await page.innerText('#dlg'),/studio@fixture/);
      assert.equal(await page.textContent('#dlg .mono'), originalRef);
      await page.click('#dlg [data-ok]');
      await page.locator('[data-verify][data-ok]').click();
      await page.fill('#dlg [name=bankRef]','STATEMENT-4734');
      await page.click('#dlg [data-ok]');
      await page.locator('.kv').filter({hasText:'STATEMENT-4734'}).waitFor();
      await page.click('[data-act=qr]');
      await page.locator('#dlg .qrpop img').waitFor();
      assert.match(await page.innerText('#dlg'),/replacement@fixture/);
      assert.notEqual(await page.textContent('#dlg .mono'), originalRef);
      await page.click('#dlg [data-ok]');
      await visit('/?view=dashboard#admin-security');
      await page.locator('.account-panel').filter({hasText:'UPI receiving account changed'}).waitFor();
      assert.equal(await page.locator('.account-event').filter({hasText:'Signed in'}).count(), 1);
      stage('two logins, verified UPI change and alert, one sign-out, original QR restored, next QR switched');
      // The same two people now own different businesses. Test the real
      // sidebar, locked setup gate, member editor and mobile drawer together.
      async function chooseWorkspace(id, role) {
        if (await page.isVisible('#openNav')) await page.click('#openNav');
        await page.selectOption('#side [data-switch-space]', id);
        await page.locator('#side .workspace-current small').filter({ hasText: role }).waitFor();
        await page.locator('.ov-metrics').waitFor();
        assert.equal(await page.inputValue('#side [data-switch-space]'), id);
        for (const nav of ['admin', 'invite', 'reminders']) {
          assert.equal(await page.locator(`[data-nav=${nav}]`).evaluate(el => el.hidden), role === 'Staff');
        }
      }
      async function saveMembers(password) {
        await page.click('[data-members-save]');
        await page.fill('#dlg [name=current]', password);
        await page.fill('#dlg [name=appCode]', nextCode());
        await page.click('#dlg [data-ok]');
        await page.locator('#dlg [name=code]').waitFor();
        await page.fill('#dlg [name=code]', latestCode());
        await page.click('#dlg [data-ok]');
        await page.locator('#dlg[open]').waitFor({ state: 'detached' });
        await page.locator('.member-id small').filter({ hasText: 'Activity ID' }).waitFor();
      }
      // The preceding account changes have used the owner’s 15-minute
      // verification budget. Begin the next simulated work session later.
      offset += 16 * 60000;
      const operator = await openContext(false, 'operator@fixture.invalid');
      page = operator;
      await visit('/?access=staff#overview');
      await page.click('[data-google] button');
      await page.locator('.ov-metrics').waitFor();
      assert.equal(await page.textContent('#side .workspace-current small'), 'Staff');
      assert.equal(await page.isVisible('[data-nav=invite]'), false);
      assert.equal(await page.locator('[data-create-space], [data-switch-space]').count(), 0);
      assert.equal(await page.locator('[data-workspace-dock] + .side-user [data-signout]').count(), 1);
      page = firstDevice;
      await visit('/#invite');
      await page.locator('[data-review-space]').waitFor();
      assert.match(await page.innerText('.member-state'), /Signed in/);
      const mainStaff = (await page.getAttribute('[data-review-space]', 'href')).slice('#invite-'.length);
      assert.match(mainStaff, /^staff_[a-f0-9]{24}$/);
      await page.click('[data-review-space]');
      await page.locator('.staff-review').waitFor();
      assert.match(await page.innerText('.staff-review'), /No records yet/);
      await page.click('.staff-review-head a');
      await page.click('[data-invite-staff]');
      await page.fill('#dlg [name=current]', process.env.ADMIN_PASSWORD);
      await page.fill('#dlg [name=appCode]', nextCode());
      await page.click('#dlg [data-ok]');
      await page.locator('#dlg [name=code]').waitFor();
      await page.fill('#dlg [name=code]', latestCode());
      await page.click('#dlg [data-ok]');
      await page.locator('#dlg[open]').waitFor({ state: 'detached' });
      assert.deepEqual(sent.at(-1).to, ['operator@fixture.invalid']);
      assert.match(sent.at(-1).text, /sign in with the Google account/);
      stage('private staff workspace, admin review, separate invitation email and no Staff self-enrollment');
      await page.selectOption('[data-member-role]', 'admin');
      await saveMembers(process.env.ADMIN_PASSWORD);
      page = operator;
      await page.reload();
      await page.locator('[data-owner]').waitFor();
      assert.equal(await page.locator('[data-create-space]').count(), 0);
      await page.click('[data-owner] button');
      await page.locator('.owner-qr').waitFor();
      await page.fill('[data-owner] [name=appCode]', nextCode());
      await page.click('[data-owner] button');
      const studioPassword = code() + 'A1';
      await page.fill('[data-owner] [name=next]', studioPassword);
      await page.fill('[data-owner] [name=repeat]', studioPassword);
      await page.click('[data-owner] button');
      await page.locator('[data-owner] [name=code]').waitFor();
      await page.fill('[data-owner] [name=code]', latestCode());
      await page.click('[data-owner] button');
      await page.locator('.ov-metrics').waitFor();
      assert.equal(await page.textContent('#side .workspace-current small'), 'Admin');
      await page.click('[data-create-space]');
      await page.fill('#dlg [name=name]', 'North & South Studio');
      await page.click('#dlg [data-ok]');
      await page.locator('#side .workspace-current small').filter({hasText:'Owner'}).waitFor();
      const studioId = await page.inputValue('#side [data-switch-space]');
      assert.match(studioId, /^[a-f0-9]{24}$/);
      page = firstDevice;
      await page.selectOption('[data-member-role]', 'staff');
      await page.selectOption('[data-staff-email]', 'own:1');
      await saveMembers(process.env.ADMIN_PASSWORD);
      assert.equal(await page.getAttribute('[data-review-space]', 'href'), '#invite-' + mainStaff);
      page = operator;
      await page.reload();
      await page.locator('.ov-metrics').waitFor();
      assert.equal(await page.textContent('#side .workspace-current strong'), 'North & South Studio');
      assert.equal(await page.locator('.ov-records tr[data-href]').count(), 0);
      assert.equal(await page.isVisible('[data-nav=admin] + [data-nav=invite]'), true);
      await page.click('[data-nav=invite]');
      await page.locator('[data-staff-add]').waitFor();
      assert.equal(new URL(page.url()).hash, '#invite');
      assert.equal(await page.inputValue('[name=newRole]'), 'staff');
      await page.fill('[data-staff-add] [name=staff]', process.env.ADMIN_EMAIL);
      await page.click('[data-staff-add] button');
      await page.selectOption('[data-staff-email]', 'own:0');
      assert.equal(await page.isChecked('[data-invoices]'), false);
      await checkWidths('Invite member shortcut');
      await saveMembers(studioPassword);
      const studioStaff = (await page.getAttribute('[data-review-space]', 'href')).slice('#invite-'.length);
      assert.notEqual(studioStaff, mainStaff);
      stage('only a verified admin created another business; the original owner is read-only staff there');
      // Cancelling keeps the draft. Switching from another screen deliberately
      // clears it, including tabs sharing the session, without signing out.
      await page.click('[data-nav=new]');
      await page.fill('#nq [name=name]', 'Unsubmitted studio client');
      await page.selectOption('#side [data-switch-space]', mainStaff);
      await page.click('#dlg [data-cancel]');
      assert.equal(await page.inputValue('#nq [name=name]'), 'Unsubmitted studio client');
      assert.equal(await page.inputValue('#side [data-switch-space]'), studioId);
      const sibling = await page.context().newPage();
      sibling.setDefaultTimeout(10000);
      sibling.on('pageerror', error => browserErrors.push(error.message.slice(0,120)));
      await sibling.goto(origin + '/#new');
      await sibling.fill('#nq [name=name]', 'Another local draft');
      await page.click('[data-nav=overview]');
      await page.locator('.ov-metrics').waitFor();
      await page.selectOption('#side [data-switch-space]', mainStaff);
      await page.click('#dlg [data-ok]');
      await page.locator('.ov-metrics').waitFor();
      await sibling.getByRole('heading', { name: 'Workspace changed' }).waitFor();
      assert.equal(await sibling.locator('#nq').count(), 0);
      await sibling.click('[data-return]');
      await sibling.locator('.ov-metrics').waitFor();
      assert.equal(await sibling.inputValue('#side [data-switch-space]'), mainStaff);
      await sibling.close();
      await page.locator('#side .workspace-current small').filter({hasText:'Staff'}).waitFor();
      await page.click('[data-nav=new]');
      assert.equal(await page.inputValue('#nq [name=name]'), '');
      stage('cancel preserved a draft; switching cleared both tabs and opened a clean form');
      await chooseWorkspace(studioId, 'Owner');
      const studioDevice = page;
      page = firstDevice;
      // Load a fresh directory after a different account granted access.
      // A hash-only move on the same URL keeps the old document alive.
      await visit('/#overview');
      await page.locator('.ov-metrics').waitFor();
      await page.reload();
      await page.locator('.ov-metrics').waitFor();
      await chooseWorkspace(studioStaff, 'Staff');
      assert.equal(await page.textContent('[data-mobile-business]'), 'North & South Studio');
      assert.equal(await page.textContent('#view h1'), 'My workspace');
      assert.equal(await page.isVisible('#mNew'), false);
      await page.reload();
      await page.locator('.ov-metrics').waitFor();
      assert.equal(await page.textContent('#side .workspace-current small'), 'Staff');
      await chooseWorkspace('main', 'Owner');
      stage('mobile and desktop switches restore only the active role and remember it after reload');
      page = studioDevice;
      await page.click('[data-nav=invite]');
      await page.selectOption('[data-member-role]', 'admin');
      assert.equal(await page.locator('[data-staff-email]').count(), 0);
      await saveMembers(studioPassword);
      page = firstDevice;
      await page.reload();
      await page.locator('.ov-metrics').waitFor();
      await chooseWorkspace(studioId, 'Admin');
      await page.click('#openNav');
      await page.click('[data-nav=invite]');
      await page.locator('[data-staff-add]').waitFor();
      assert.equal(await page.locator('[name=newRole], [data-member-role], [data-remove-staff]').count(), 0);
      assert.equal(await page.textContent('.member-badge'), 'Admin');
      await chooseWorkspace('main', 'Owner');
      stage('explicit Admin invitation unlocks operations, but does not delegate owner role controls');
      await visit('/#reminders-' + studioId);
      await page.locator('[data-open-reminders]').waitFor();
      assert.equal(await page.locator('.rem-row').count(), 0);
      assert.equal(await page.inputValue('#side [data-switch-space]'), 'main');
      await page.click('[data-open-reminders]');
      await page.locator('.rem-delivery').waitFor();
      assert.match(await page.innerText('.rem-delivery'), /operator@fixture\.invalid/);
      assert.match(await page.innerText('.rem-delivery'), /owner@fixture\.invalid/);
      assert.equal(await page.inputValue('#side [data-switch-space]'), studioId);
      stage('reminder link confirms the workspace before showing its verified owner and admin inboxes');
      // Reproduce the legacy client-only session, then use the ordinary
      // Google sign-in with that same address to open a private business.
      offset += 16 * 60000;
      const newOwner = 'independent@fixture.invalid';
      page = await openContext(false, newOwner);
      await visit('/?access=client');
      await page.click('[data-google] button');
      await page.locator('[data-role-label]').filter({ hasText: 'Client account' }).waitFor();
      assert.equal(await page.isVisible('[data-nav=admin]'), false);
      await visit('/');
      await verifyEntry('Sign in with Google');
      await page.click('[data-google] button');
      await page.locator('[data-owner]').waitFor();
      assert.match(await page.innerText('#login'), /You own this workspace/);
      await page.click('[data-owner] button');
      await page.locator('.owner-qr').waitFor();
      await page.fill('[data-owner] [name=appCode]', nextCode());
      await page.click('[data-owner] button');
      const newPassword = code() + 'B2';
      await page.fill('[data-owner] [name=next]', newPassword);
      await page.fill('[data-owner] [name=repeat]', newPassword);
      const beforeVerification = sent.length;
      await page.click('[data-owner] button');
      await page.locator('[data-owner] [name=code]').waitFor();
      assert.equal(sent.length, beforeVerification + 1);
      assert.deepEqual([sent.at(-1).to].flat(), [newOwner]);
      await page.fill('[data-owner] [name=code]', latestCode());
      await page.click('[data-owner] button');
      await page.locator('.ov-metrics').waitFor();
      assert.equal(await page.innerText('[data-role-label]'), 'Owner · Administrator');
      assert.equal(await page.innerText('#side .workspace-current strong'), 'My business');
      assert.equal(await page.locator('.ov-records tr[data-href]').count(), 0);
      for (const name of ['new', 'review', 'quotes', 'history', 'archive', 'reminders', 'settings', 'admin', 'invite']) {
        assert.ok(await page.isVisible(`[data-nav=${name}]`), `Missing owner feature: ${name}`);
      }
      const privateSpace = await page.inputValue('#side [data-switch-space]');
      assert.match(privateSpace, /^[a-f0-9]{24}$/);
      assert.notEqual(privateSpace, studioId);
      await page.click('[data-nav=admin]');
      await page.locator('[name=qrMode]').waitFor();
      assert.equal(await page.inputValue('[name=upiId]'), '');
      await page.click('[data-nav=invite]');
      await page.locator('[data-staff-add]').waitFor();
      assert.equal(await page.locator('[data-member-role]').count(), 0);
      await page.reload();
      await page.locator('[data-staff-add]').waitFor();
      assert.equal(await page.inputValue('#side [data-switch-space]'), privateSpace);
      stage('previous client signed in normally, enrolled and opened a separate full owner dashboard');
      assert.deepEqual(errors, []);
      assert.deepEqual(browserErrors, []);
      assert.deepEqual(appIssues, []);
      console.log('Browser exceptions: none. API errors: none. Local database calls:', requests);
    } catch(error) {
      console.error('Browser exception count:', browserErrors.length, 'API failures:', appIssues, 'DB failures:', errors.length);
      throw error;
    } finally {
      Date.now = realTime;
      await browser.close();
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  } finally {
    await pg.close();
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 });
  }
}
main().catch(error => {
  // Avoid printing URLs, input values or synthetic challenges in test reports.
  console.error('Platform check failed:', error.name, error.stack?.split('\n').find(line => line.includes('platform.cjs:')) || '');
  process.exitCode = 1;
});
