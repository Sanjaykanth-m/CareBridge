export function formatVisitSummary({ title, sections, labels }) {
  const lines = [title];
  for (const { key, items } of sections) {
    if (!items.length) continue;
    lines.push('', labels[key] ?? key, ...items.map(({ text }) => `• ${text}`));
  }
  return lines.join('\n') + '\n';
}

export function downloadVisitSummary(text, filename = 'carebridge-visit-summary.txt') {
  const file = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function shareVisitSummary({ title, text }) {
  const data = { title, text };
  try {
    if (typeof navigator.share === 'function' && (!navigator.canShare || navigator.canShare(data))) {
      await navigator.share(data);
      return 'shared';
    }
  } catch (error) {
    if (error?.name === 'AbortError') return 'canceled';
  }

  try {
    if (typeof navigator.clipboard?.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return 'copied';
    }
  } catch {
    return 'manual-copy';
  }
  return 'manual-copy';
}
