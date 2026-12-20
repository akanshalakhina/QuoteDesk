// Both report and document exports use the same embedded fonts (including ₹)
// and write only to the HTTP response. No temporary customer files on disk.
function createPdf(title, layout = 'portrait') {
  const PDFDocument = require('pdfkit');
  const doc = new PDFDocument({
    autoFirstPage: false, font: null, size: 'A4', layout, margin: 0,
    info: { Title: title, Author: 'QuoteDesk' },
  });
  doc.registerFont('body', require.resolve('@expo-google-fonts/noto-sans-devanagari/400Regular/NotoSansDevanagari_400Regular.ttf'));
  doc.registerFont('bold', require.resolve('@expo-google-fonts/noto-sans-devanagari/600SemiBold/NotoSansDevanagari_600SemiBold.ttf'));
  const chunks = [];
  const result = new Promise((resolve, reject) => {
    doc.on('data', chunk => chunks.push(chunk));
    doc.once('error', reject);
    doc.once('end', () => resolve(Buffer.concat(chunks)));
  });
  return { doc, finish() { doc.end(); return result; } };
}

// Input is the same customer-facing projection used by the print view. Never
// reprice a historical invoice or take totals, markup or URLs from the browser.
function documentPdf(data, inr) {
  const { doc, finish } = createPdf(`${data.title} · ${data.number}`);
  const ink = '#18385a', muted = '#53667b', blue = '#205ac8', line = '#dbe3ec';
  const left = 38, width = 519, right = left + width, bottom = 782;
  let page = 0, y = 0;

  function text(value, x, top, size = 10, colour = ink, bold = false, alignRight = false) {
    doc.font(bold ? 'bold' : 'body').fontSize(size).fillColor(colour);
    doc.text(value, alignRight ? x - doc.widthOfString(value) : x, top, { lineBreak: false });
  }
  // Measure and draw with identical font metrics, including wrapped addresses,
  // long item names and notes. Only break pages between table rows.
  function block(value, w, size = 10, bold = false, colour = ink) {
    const font = bold ? 'bold' : 'body';
    const options = { width: w, lineGap: 1 };
    const height = value ? doc.font(font).fontSize(size).heightOfString(value, options) : 0;
    return {
      height,
      draw(x, top) {
        if (height) doc.font(font).fontSize(size).fillColor(colour).text(value, x, top, options);
      },
    };
  }
  function rule(top) {
    doc.rect(left, top, width, .7).fill(line);
  }
  function newPage() {
    doc.addPage();
    page++;
    doc.roundedRect(left, 34, 4, 45, 2).fill(blue);
    text(data.title, left + 15, 29, 21, ink, true);
    text(data.number, left + 15, 61, 10.5, blue, true);
    text(data.issued, right, 36, 11, ink, true, true);
    text(data.reference, right, 57, 9, muted, false, true);
    rule(95);
    rule(795);
    text(`${data.number}   /   Amounts in INR`, left, 805, 8.5, muted);
    text(`Page ${page}`, right, 805, 8.5, muted, true, true);
    y = 111;
  }
  function reserve(height) {
    if (height > bottom - 111) {
      throw Object.assign(new Error('A section is too long for PDF. Use the print view instead.'), { code: 413 });
    }
    if (y + height > bottom) newPage();
  }
  function paragraph(value, colour = muted) {
    if (!value) return;
    const content = block(value, width, 9.5, false, colour);
    reserve(content.height);
    content.draw(left, y);
    y += content.height + 12;
  }
  function party(label, lines, x) {
    text(label, x, y, 8.5, blue, true);
    const name = block(lines[0] || '—', 245, 11.5, true);
    const address = block(lines.slice(1).join('\n'), 245, 9.3, false, muted);
    name.draw(x, y + 16);
    address.draw(x, y + 34 + Math.max(0, name.height - 16));
    return 18 + name.height + address.height;
  }
  function table(headers, widths, rows) {
    let first = true;
    for (const cells of rows) {
      const height = 14 + Math.max(...cells.map(parts => parts.reduce((sum, part) => sum + part.height, 0)));
      if (first || y + height > bottom) {
        reserve(height + 26);
        doc.roundedRect(left, y, width, 26, 4).fill(ink);
        let x = left;
        headers.forEach((label, i) => {
          text(label, i ? x + widths[i] - 10 : x + 10, y + 7, 9, '#ffffff', true, i > 0);
          x += widths[i];
        });
        y += 26;
        first = false;
      }
      let x = left;
      cells.forEach((parts, i) => {
        let top = y + 7;
        for (const part of parts) {
          part.draw(x + 10, top);
          top += part.height;
        }
        x += widths[i];
      });
      y += height;
      rule(y);
    }
    y += 14;
  }
  function number(value, w, bold = false, size = 9.5) {
    const face = bold ? 'bold' : 'body';
    const options = { width: w - 20, align: 'right', lineGap: 1 };
    const height = doc.font(face).fontSize(size).heightOfString(value, options);
    return {
      height,
      draw(x, top) { doc.font(face).fontSize(size).fillColor(bold ? ink : muted).text(value, x, top, options); },
    };
  }

  newPage();
  y += Math.max(party('BILLED BY', data.seller, left), party('BILL TO', data.buyer, left + 274)) + 19;
  paragraph(data.summary, ink);
  const itemWidths = [239, 106, 53, 121];
  const items = data.items.map(item => [
    [block(item.name, itemWidths[0] - 20, 10, true), block(item.note, itemWidths[0] - 20, 8.7, false, muted)],
    [number(item.quantity, itemWidths[1]), ...(item.unitPrice == null ? [] : [number(`@ ${inr(item.unitPrice)}`, itemWidths[1], false, 8.5)])],
    [number(item.hours, itemWidths[2])],
    [number(inr(item.amount), itemWidths[3], true)],
  ]);
  table(['Item', 'Quantity', 'Hours', 'Amount'], itemWidths, items);

  const totals = [...data.costs, [data.totalLabel, data.total]];
  if (data.isTax) totals.push(['Received', data.paid], ['Balance due', data.balance]);
  const due = data.milestones.find(m => m.due > 0);
  const next = data.isTax && due && !data.note;
  const message = data.note || (next ? [due.label, due.term].filter(Boolean).join(' · ') : 'All payments recorded.');
  const detail = block(message, 206, 9.2, false, muted);
  const boxHeight = detail.height + (next ? 68 : 45);
  const totalsHeight = 20 * totals.length + 10;
  reserve(Math.max(boxHeight, totalsHeight) + 14);
  doc.roundedRect(left, y, 230, boxHeight, 6).fill('#eff5fc');
  const status = !data.isTax ? 'TERMS' : data.note ? 'PAYMENT STATUS' : next ? 'NEXT INSTALMENT' : 'PAID IN FULL';
  text(status, left + 12, y + 11, 8.5, blue, true);
  if (next) text(inr(due.due), left + 12, y + 26, 15, ink, true);
  detail.draw(left + 12, y + (next ? 51 : 28));
  const totalsLeft = left + 255;
  totals.forEach(([label, amount], i) => {
    const final = i === totals.length - 1;
    const top = y + i * 20;
    const value = `${amount < 0 ? '−' : ''}${inr(Math.abs(amount))}`;
    if (final) doc.roundedRect(totalsLeft, top, width - 255, 27, 4).fill('#e9f1ff');
    const colour = final ? blue : ink;
    const bold = final || label === data.totalLabel;
    text(label, totalsLeft + 10, top + (final ? 6 : 2), final ? 10.5 : 9.5, colour, bold);
    text(value, right - 10, top + (final ? 6 : 2), final ? 10.5 : 9.5, colour, bold, true);
  });
  y += Math.max(boxHeight, totalsHeight) + 16;

  const stages = data.isTax ? [210, 103, 103, 103] : [380, 139];
  const schedule = data.milestones.map(m => [
    [block(`${m.label} · ${m.pct}%`, stages[0] - 20, 9.5, true), block(m.term, stages[0] - 20, 8.7, false, muted)],
    [number(inr(m.amount), stages[1])],
    ...(data.isTax ? [[number(inr(m.paid), stages[2])], [number(inr(m.due), stages[3], true)]] : []),
  ]);
  table(data.isTax ? ['Milestone', 'Amount', 'Received', 'Pending'] : ['Milestone', 'Amount'], stages, schedule);
  paragraph(data.effort);
  return finish();
}

module.exports = { createPdf, documentPdf };
