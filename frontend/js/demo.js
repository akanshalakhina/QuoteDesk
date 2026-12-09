// Public, browser-only fixture. Does not import the app, use storage, or call an API.
const parts = [
  { name: 'Advance', share: '40%', amount: 20000 },
  { name: 'Beta', share: '40%', amount: 20000 },
  { name: 'Go-live', share: '20%', amount: 10000 },
];
const total = parts.reduce((sum, part) => sum + part.amount, 0);
const money = value => '₹' + value.toLocaleString('en-IN');
const el = id => document.getElementById(id);
let accepted = false;
let count = 0;
let events = ['Sample quotation sent.'];

function list(id, values) {
  el(id).replaceChildren(...values.map(value => {
    const item = document.createElement('li');
    item.textContent = value;
    return item;
  }));
}
function render() {
  const received = parts.slice(0, count).reduce((sum, part) => sum + part.amount, 0);
  const done = count === parts.length;
  el('invoiced').textContent = money(accepted ? total : 0);
  el('paid').textContent = money(received);
  el('pending').textContent = money(accepted ? total - received : 0);
  el('status').textContent = !accepted ? 'Quotation sent' : done ? 'Fully paid' : 'DEMO-INV-001';
  el('instruction').textContent = !accepted ? 'Accept the sample quotation to raise a demo invoice.'
    : done ? 'All three instalments are recorded. Reset to try again.' : 'Record the next sample payment to update the balance.';
  el('schedule').hidden = !accepted;
  list('schedule', parts.map((part, index) => `${part.name} (${part.share}): ${money(part.amount)} · ${index < count ? 'Paid' : index === count ? 'Due' : 'Upcoming'}`));
  el('advance').disabled = done;
  el('advance').textContent = !accepted ? 'Accept sample quote' : done ? 'All payments recorded' : `Record sample ${parts[count].name.toLowerCase()} payment`;
  el('reset').disabled = !accepted;
  list('history', events);
}
el('advance').addEventListener('click', () => {
  if (!accepted) {
    accepted = true;
    events = ['Quotation accepted; demo invoice raised.', ...events];
  } else if (count < parts.length) {
    const part = parts[count++];
    events = [`${part.name} payment recorded: ${money(part.amount)}.`, ...events];
  }
  render();
});
el('reset').addEventListener('click', () => {
  accepted = false;
  count = 0;
  events = ['Sample quotation sent.'];
  render();
});
render();
