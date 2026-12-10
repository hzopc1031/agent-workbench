export const xDraftsUrl = 'https://x.com/compose/post/unsent/drafts';

// Runs in the owned drafts page. The new UI places a transparent button over
// each list item, as a sibling of the text rather than its parent.
export function xDraftList(expected = null, locate = false) {
  if (location.origin !== 'https://x.com' || location.pathname !== '/compose/post/unsent/drafts') return null;
  const visible = node => node.getClientRects().length && getComputedStyle(node).visibility === 'visible';
  const dialogs = [...document.querySelectorAll('[role="dialog"]')].filter(dialog =>
    visible(dialog) && dialog.querySelector('a[href="/compose/post/unsent/drafts"]'));
  if (dialogs.length !== 1) return null;
  const [dialog] = dialogs;
  const rows = [...dialog.querySelectorAll('li, button[role="button"]')].flatMap(row => {
    if (!visible(row)) return [];
    const body = row.matches('li') ? row.querySelector('.line-clamp-4.whitespace-pre-wrap') : row;
    const button = row.matches('li') ? row.querySelector(':scope > div > button.absolute.inset-0') : row;
    if (!body || !button || !visible(body) || !visible(button)) return [];
    const preview = renderedXText(body).replace(/\r\n?/g, '\n').trim();
    const draft = row.matches('li') || preview.length >= 12 ||
      (expected !== null && !/^(编辑|完成|删除|全选|Edit|Done|Delete|Select all)$/i.test(preview));
    return preview && draft ? [{ preview, button }] : [];
  });
  if (expected === null) {
    const empty = dialog.querySelector('[data-testid="emptyState"]');
    const heading = empty?.querySelector('[data-testid="empty_state_header_text"]')?.innerText.trim();
    const explicitEmpty = !!(empty && visible(empty) && /^(保留想法|hold that thought|save your ideas|no drafts)$/i.test(heading ?? '') ||
      (dialog.innerText || '').split('\n').some(line => /^(还没有草稿|暂无草稿|No drafts)[。.!]?$/.test(line.trim())));
    return rows.length || explicitEmpty ? { rows: rows.map(({ preview }) => ({ preview: preview.slice(0, 220) })), explicitEmpty } : null;
  }
  const wanted = expected.replace(/\r\n?/g, '\n').trim();
  const matches = rows.filter(({ preview }) => {
    if (preview === wanted) return true;
    const prefix = preview.match(/^([\s\S]{64,}?)(?:…|\.{3})$/u)?.[1].trimEnd();
    return prefix && wanted.startsWith(prefix);
  });
  if (matches.length !== 1) return { matches: matches.length, rows: rows.length };
  const [{ button, preview }] = matches;
  const result = { matches: 1, rows: rows.length, previewLength: [...preview].length };
  if (!locate) return result;
  button.scrollIntoView({ block: 'center', behavior: 'instant' });
  const box = button.getBoundingClientRect();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  return button.contains(document.elementFromPoint(x, y)) ? { ...result, point: { x, y } } : result;
}
