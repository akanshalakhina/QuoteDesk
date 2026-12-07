// Public enquiry form (kept in a file so the page can run under a strict Content Security Policy)
const f = document.getElementById('f'), err = document.getElementById('err'), go = document.getElementById('go');
f.addEventListener('submit', async (e) => {
  e.preventDefault();
  err.textContent = '';
  const data = Object.fromEntries(new FormData(f));
  if (!data.name.trim()) return (err.textContent = 'Please add your name.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email.trim())) return (err.textContent = 'Please check your email address.');
  if (data.text.trim().length < 10) return (err.textContent = 'Please describe what you need in a sentence or two.');
  go.disabled = true; go.textContent = 'Preparing your quotation…';
  try {
    const r = await fetch('/api/public/enquiry', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    const out = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(out.error || 'Something went wrong. Please try again.');
    document.getElementById('doneText').textContent = out.status === 'sent'
      ? `Quotation ${out.number} has been emailed to ${out.email}.`
      : `We have your requirement (${out.number}). Our team is checking the scope and will email your quotation to ${out.email} within the hour.`;
    f.hidden = true; document.getElementById('done').hidden = false;
  } catch (ex) {
    err.textContent = ex.message; go.disabled = false; go.textContent = 'Send my requirement';
  }
});
