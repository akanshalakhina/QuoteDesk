// Only this layer and the store adapter see the directory. Membership is evaluated
// against the selected business on every request, never copied from another one.
const { randomBytes } = require('node:crypto');
const { digest } = require('./operations');

const PRIMARY = 'main';
const newId = () => randomBytes(12).toString('hex');
const validId = id => typeof id === 'string' && (id === PRIMARY || /^[a-f0-9]{24}$/.test(id));
const invalid = (message, code = 400) => Object.assign(new Error(message), { code });
const unavailable = () => invalid('This workspace is not available to this account.', 403);
const samePerson = (a, b) => !!a?.email && !!a?.sub && a.email === b?.email && a.sub === b?.sub;
const normalized = name => name.normalize('NFKC').toLowerCase();

function nameOf(space) {
  return space.store.settings.company?.name ||
    (space.id === PRIMARY && process.env.COMPANY_NAME?.trim()) || 'Main workspace';
}
function primaryOwner(store, designated) {
  if (store.admin?.googleSub) return { email: store.admin.email, sub: store.admin.googleSub };
  return { email: designated, sub: store.googleBindings?.find(row => row.email === designated)?.sub };
}
function roleOf(space, person) {
  if (!person?.email || !person.sub) return null;
  const { owner, store } = space;
  // An external email verified by Google identifies its own Google subject,
  // but cannot redeem someone else's grant based on the mailbox alone.
  if (person.authoritative === false && !samePerson(owner, person)) return null;
  const pin = store.googleBindings?.find(row => row.email === person.email);
  if (pin && pin.sub !== person.sub) return null;
  if (person.email === owner.email) {
    if (space.id === PRIMARY && !owner.sub) return 'owner'; // designated, not yet enrolled
    return samePerson(owner, person) ? 'owner' : null;
  }
  if (!store.settings.googleMembers?.includes(person.email)) return null;
  const grant = store.settings.staff?.find(row => row.email === person.email);
  return grant?.role === 'admin' ? 'admin' : 'staff';
}
// A staff workspace is a private partition of the business, not a separate
// company. The server assigns its identity when an administrator saves access.
// Re-use original IDs so existing staff drafts remain attached to their author.
function staffId(space, email) {
  const profile = space.store.settings.staff?.find(row => row.email === email);
  if (profile?.id) return profile.id;
  return (space.id === PRIMARY ? digest('original staff', email) :
    digest('original staff', space.id, email)).slice(0, 24);
}
function workspaceKey(space, email, role) {
  return role === 'staff' ? 'staff_' + staffId(space, email) : space.id;
}
function available(spaces, person) {
  const choices = [];
  for (const space of spaces) {
    const role = roleOf(space, person);
    if (role) choices.push({ id: workspaceKey(space, person.email, role), name: nameOf(space), role });
  }
  return choices;
}
function choose(spaces, person, id) {
  if (!validId(id) && !(typeof id === 'string' && /^staff_[a-f0-9]{24}$/.test(id))) throw unavailable();
  for (const space of spaces) {
    const role = roleOf(space, person);
    if (role && workspaceKey(space, person.email, role) === id) return { space, role };
  }
  throw unavailable();
}
// This path is only for a freshly verified Google identity. A normal sign-in
// always opens a business the person owns. An invitation can instead select an
// existing grant, but cannot supply an owner, business id or role.
function forGoogle(spaces, person, invitation, initStore) {
  if (!person?.email || !person.sub) throw unavailable();
  const mine = available(spaces, person);
  const grant = invitation && (mine.find(item => item.role === 'staff') || mine.find(item => item.role === 'admin'));
  const target = grant || mine.find(item => item.role === 'owner');
  if (target) return choose(spaces, person, target.id);

  // Avoid using a private email address as a public company name. The owner
  // can rename their business in Admin before sending any client documents.
  const names = new Set(mine.map(item => normalized(item.name)));
  let name = 'My business';
  for (let number = 2; names.has(normalized(name)); number++) name = `My business ${number}`;
  return { space: newBusiness(person, name, initStore), role: 'owner', created: true };
}
function create(spaces, person, raw, initStore) {
  if (typeof raw !== 'string' || !raw.trim() || raw.trim().length > 80 || /[<>\p{C}]/u.test(raw)) {
    throw invalid('Enter a workspace name of 1–80 characters.');
  }
  const name = raw.trim().replace(/\s+/gu, ' ');
  if (/^[=+@|%\-]/.test(name)) throw invalid('Start the name with a letter or number.');
  const mine = available(spaces, person);
  // Creating additional businesses still requires a current administrator.
  if (!mine.some(item => item.role === 'owner' || item.role === 'admin')) throw unavailable();
  if (mine.some(item => normalized(item.name) === normalized(name))) {
    throw invalid('Choose a different name from your other workspaces.', 409);
  }
  if (mine.filter(item => item.role === 'owner').length >= 10) {
    throw invalid('Workspace limit reached. Contact the deployment operator.', 409);
  }
  return newBusiness(person, name, initStore);
}
function newBusiness(person, name, initStore) {
  const id = newId();
  const owner = { email: person.email, sub: person.sub };
  const store = initStore();
  store.googleBindings = [{ ...owner }];
  store.settings.company = { name };
  return { id, owner, store };
}
function pin(space, person) {
  const bindings = space.store.googleBindings ||= [];
  const known = bindings.find(row => row.email === person.email);
  if (known && !samePerson(known, person)) throw unavailable();
  if (!known) bindings.push({ email: person.email, sub: person.sub });
}

// A public document can route itself without changing the operator's workspace.
// Its random private token (or the short-lived document grant) is still required.
function quoteId(spaceId) {
  if (!validId(spaceId)) throw unavailable();
  const prefix = spaceId === PRIMARY ? '' : `w${spaceId}_`;
  return prefix + randomBytes(6).toString('hex');
}
function documentSpace(id) {
  return /^w([a-f0-9]{24})_[a-f0-9]{12}$/.exec(id)?.[1] || PRIMARY;
}
function namespace(prefix, id, subject = '') {
  if (id === PRIMARY && !subject) return prefix;
  return 'qd_' + digest('workspace', prefix, id, subject);
}

module.exports = {
  PRIMARY, validId, nameOf, primaryOwner, samePerson, roleOf, available, choose,
  forGoogle, create, pin, quoteId, documentSpace, namespace, staffId, workspaceKey,
};
