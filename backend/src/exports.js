// Only these report columns may leave the workspace. The browser selects rows,
// never supplies cell values, file names or document templates.
const { digest } = require('./operations');
const db = require('./db');
const { csvCell, bad } = require('./security');
const { balanceOf } = require('./payments');
const { createPdf } = require('./pdf');

const mime = {
  pdf: 'application/pdf', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv; charset=utf-8', json: 'application/json; charset=utf-8',
};
const titles = {
  history: 'Sales history', quotes: 'Quotes', archive: 'Archive', review: 'Review desk', reminders: 'Payment reminders',
};
const clientFields = [['client', 'Client', 28], ['company', 'Company', 28]];
const numbers = [['quote', 'Quote', 20], ['invoice', 'Invoice', 20]];
const received = ['receivedINR', 'Received (INR)', 21];
const balance = ['balanceINR', 'Balance due (INR)', 24];
const columns = {
  history: [
    ['time', 'Time (ISO)', 29], ['type', 'Type', 16], ...numbers, ...clientFields,
    ['details', 'Details', 48], ['reference', 'Reference', 28], ['amountINR', 'Amount (INR)', 20],
  ],
  quotes: [
    ...numbers, ...clientFields, ['status', 'Status', 20], ['created', 'Created (ISO)', 29],
    ['quotedINR', 'Quoted (INR)', 20], received, balance,
  ],
  reminders: [
    ['invoice', 'Invoice', 20], ...clientFields, ['issued', 'Issued (ISO)', 29],
    ['totalINR', 'Total (INR)', 20], received, balance, ['remainingPct', 'Remaining (%)', 20],
    ['status', 'Payment status', 26], ['nextINR', 'Next instalment (INR)', 27],
    ['milestone', 'Milestone', 30], ['when', 'When', 38],
    ['dueOn', 'Collect by (IST)', 20], ['followUpOn', 'Internal follow-up (IST)', 29],
  ],
};
const group = kind => Object.hasOwn(columns, kind) ? kind : 'quotes';
const reminderLabel = { collect: 'Next instalment', verify: 'Verify payment first', progress: 'Payment in progress' };
function values(kind, row) {
  if (kind === 'history') return [row.at, row.type, row.number, row.invoice, row.client, row.company,
    row.text, row.ref || '', row.amount];
  if (kind === 'reminders') return [row.invoice, row.client, row.company, row.issued,
    row.total, row.paid, row.balance, row.remainingPct, reminderLabel[row.state],
    row.state === 'collect' ? row.amount : null, row.milestone, row.when, row.dueOn || '', row.followUpOn || ''];
  return [row.number, row.invoiceNumber || '', row.client.name, row.client.company || '', row.status,
    row.createdAt, row.pricing.total, row.paidAmount || 0, row.invoiceNumber ? balanceOf(row) : null];
}

// Keys bind the exact displayed version, even for multiple payments on the
// same invoice. The occurrence counter distinguishes otherwise identical events.
function eachRow(kind, rows, visit) {
  const counts = new Map();
  for (const row of rows) {
    const cells = values(kind, row);
    const hash = digest(db.workspaceId(), group(kind), row.quoteId || row.id, cells).slice(0, 24);
    const occurrence = counts.get(hash) || 0;
    counts.set(hash, occurrence + 1);
    visit(`${hash}-${occurrence}`, row, cells);
  }
}
function identify(kind, snapshots) {
  eachRow(kind, snapshots, (key, row) => { row.exportKey = key; });
  return snapshots;
}

// Dedicated JSON schema: only bounded, opaque report keys are accepted. No
// change to the much smaller array limits used by ordinary editing forms.
function validate({ kind, format, keys, ...extra }) {
  if (Object.keys(extra).length || typeof kind !== 'string' || !Object.hasOwn(titles, kind) ||
      typeof format !== 'string' || !Object.hasOwn(mime, format)) throw bad('Choose a report and file type.');
  if (!Array.isArray(keys) || !keys.length) throw bad('Select at least one record.');
  const max = format === 'pdf' ? 1000 : 10000;
  if (keys.length > max) throw bad(`Limit this ${format.toUpperCase()} export to ${max.toLocaleString('en-IN')} rows. Narrow the filters and retry.`, 413);
  if (!keys.every(k => typeof k === 'string' && /^[a-f0-9]{24}-\d{1,6}$/.test(k)) || new Set(keys).size !== keys.length) {
    throw bad('Invalid selection. Refresh the list and choose the records again.');
  }
  return { kind, format, keys };
}
function prepare({ kind, format, keys }, source) {
  const wanted = new Set(keys), found = new Map();
  eachRow(kind, source, (key, row, cells) => {
    if (wanted.has(key)) found.set(key, cells);
  });
  if (found.size !== keys.length) throw bad('Records have changed. Refresh the list and select the records again.', 409);
  return {
    kind, format, title: titles[kind], type: mime[format], columns: columns[group(kind)],
    rows: keys.map(key => found.get(key)),
  };
}

function csv(head, rows) {
  const lines = [head.map(([, label]) => label), ...rows];
  return Buffer.from('\uFEFF' + lines.map(cells => cells.map(v => csvCell(v, true)).join(',')).join('\r\n'));
}
function json(head, rows) {
  const records = rows.map(cells => Object.fromEntries(head.map(([key], i) => [key, cells[i]])));
  return Buffer.from(JSON.stringify(records, null, 2) + '\n');
}
function spreadsheet({ title, columns, rows }) {
  const write = require('write-excel-file/node').default;
  const header = columns.map(([, label]) => ({
    value: label, fontWeight: 'bold', backgroundColor: '#193354', color: '#ffffff', height: 26, alignVertical: 'center',
  }));
  const data = rows.map((cells, i) => cells.map((value, j) => {
    const style = { backgroundColor: i % 2 ? '#f0f5fb' : '#ffffff', alignVertical: 'center' };
    // Only amounts/percentages are numeric. Never interpret client text as an Excel formula.
    if (typeof value === 'number') return { ...style, value, type: Number,
      format: columns[j][0] === 'remainingPct' ? '0.0"%"' : '#,##0.00' };
    return { ...style, value: String(value ?? ''), type: String, wrap: true };
  }));
  return write([header, ...data], {
    sheet: title, stickyRowsCount: 1, columns: columns.map(([, , width]) => ({ width })),
    orientation: 'landscape', autoFilter: { from: { row: 1, column: 1 }, to: { row: data.length + 1, column: columns.length } },
  }).toBuffer();
}

const indiaTime = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
const dated = value => Number.isFinite(Date.parse(value)) ? indiaTime.format(new Date(value)) : String(value || '');
const amount = n => n == null ? '—' : n.toLocaleString('en-IN', { maximumFractionDigits: 2 });
const label = value => value.replaceAll('_', ' ').replace(/^./, first => first.toUpperCase());

// Group related fields into two-line cells instead of scaling a spreadsheet
// down to unreadable print. The numeric columns are never added across events.
const printLayouts = {
  history: {
    headings: [['Date & time', 101], ['Activity', 170], ['Client / company', 166],
      ['Quote / invoice', 120], ['Reference', 121], ['Amount', 100, true]],
    fields: r => [[dated(r.time)], [label(r.type), r.details], [r.client, r.company],
      [r.quote, r.invoice], [r.reference || '—'], [amount(r.amountINR)]],
  },
  quotes: {
    headings: [['Client / company', 199], ['Quote / invoice', 138], ['Status / created', 144],
      ['Quoted', 99, true], ['Received', 99, true], ['Balance due', 99, true]],
    fields: r => [[r.client, r.company], [r.quote, r.invoice], [label(r.status), dated(r.created)],
      [amount(r.quotedINR)], [amount(r.receivedINR)], [amount(r.balanceINR)]],
  },
  reminders: {
    headings: [['Client / company', 164], ['Invoice / issued', 118], ['Payment status', 194],
      ['Total / paid', 101, true], ['Balance due', 101, true], ['Next', 100, true]],
    fields: r => [[r.client, r.company], [r.invoice, dated(r.issued)],
      [r.dueOn ? `Collect by ${r.dueOn}` : r.followUpOn ? `Follow up by ${r.followUpOn}` : r.status,
        r.nextINR == null ? 'Check before collecting' : [r.milestone, r.when].filter(Boolean).join(' · ')],
      [amount(r.totalINR), `${amount(r.receivedINR)} paid`],
      [amount(r.balanceINR), `${r.remainingPct || '<0.1'}% left`], [amount(r.nextINR)]],
  },
};
function pdf({ columns, rows, kind, title }) {
  const { doc, finish } = createPdf(title, 'landscape');
  const { headings, fields } = printLayouts[group(kind)];
  const date = dated(new Date().toISOString());
  const ink = '#193354', muted = '#516681', accent = '#205ac8';
  const left = 32, width = 778, start = 115, bottom = 546;
  let page = 0, y = start;
  function text(str, x, top, size, color, bold = false, right = false) {
    doc.font(bold ? 'bold' : 'body').fontSize(size).fillColor(color);
    doc.text(str, right ? x - doc.widthOfString(str) : x, top, { lineBreak: false });
  }
  function newPage() {
    doc.addPage();
    page++;
    doc.roundedRect(left, 26, 4, 40, 2).fill(accent);
    text('QuoteDesk', left + 14, 24, 10, accent, true);
    text(title, left + 14, 39, 19, ink, true);
    text(`${rows.length.toLocaleString('en-IN')} record${rows.length === 1 ? '' : 's'}`, left + width, 27, 11, ink, true, true);
    text(`Generated ${date} IST`, left + width, 47, 9, muted, false, true);
    doc.roundedRect(left, 83, width, 30, 4).fill(ink);
    let x = left;
    for (const [title, w, right] of headings) {
      text(title, right ? x + w - 9 : x + 9, 92, 9, '#ffffff', true, right);
      x += w;
    }
    doc.rect(left, 555, width, 0.7).fill('#d0dce9');
    text('QuoteDesk    /    Amounts in INR    ·    Times in IST', left, 564, 8.5, muted);
    text(`Page ${page}`, left + width, 564, 8.5, muted, true, true);
    y = start;
  }
  newPage();
  rows.forEach((cells, index) => {
    const record = Object.fromEntries(columns.map(([key], i) => [key, cells[i]]));
    const parts = fields(record).map((cell, i) => {
      const [, w, right] = headings[i];
      const opts = { width: w - 18, align: right ? 'right' : 'left', lineGap: 1 };
      return cell.filter(Boolean).map((value, j) => {
        const face = j ? 'body' : 'bold', size = j ? 8.2 : 9.3;
        const height = doc.font(face).fontSize(size).heightOfString(value, opts);
        return { value, opts, face, size, height, color: j ? muted : ink };
      });
    });
    const height = 15 + Math.max(...parts.map(cell => cell.reduce((sum, item) => sum + item.height + 1, 0)));
    if (height > bottom - start) throw bad('A record is too large to print on one page. Choose Excel or CSV.', 413);
    if (y + height > bottom) newPage();
    if (index % 2) doc.rect(left, y, width, height).fill('#f2f6fb');
    let x = left + 9;
    parts.forEach((cell, i) => {
      let top = y + 8;
      for (const part of cell) {
        doc.font(part.face).fontSize(part.size).fillColor(part.color).text(part.value, x, top, part.opts);
        top += part.height + 1;
      }
      x += headings[i][1];
    });
    y += height;
  });
  return finish();
}

async function encode(report) {
  const { format, columns, rows } = report;
  const bytes = format === 'csv' ? csv(columns, rows) : format === 'json' ? json(columns, rows)
    : format === 'pdf' ? await pdf(report) : await spreadsheet(report);
  if (bytes.length > 4_000_000) throw bad('File exceeds 4 MB. Narrow the results and download in smaller groups.', 413);
  return bytes;
}
module.exports = { identify, validate, prepare, encode };
