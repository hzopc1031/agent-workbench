import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

// The local Maitian installation owns the account routing, profile validation,
// editor text reader and cleanup. Load it only for an inconclusive draft check.
const source = process.env.MAITIAN_REPO
  ? pathToFileURL(path.join(path.resolve(process.env.MAITIAN_REPO), 'src') + path.sep)
  : new URL('../../AI自媒体工作台/repo/src/', import.meta.url);

async function waitFor(check, message) {
  for (let i = 0; i < 24; i++) {
    const value = await check();
    if (value) return value;
    await delay(400);
  }
  throw Error(message);
}

// This function runs inside an owned, account-checked X drafts page.
function draftRow(prefix, open) {
  if (location.href !== 'https://x.com/compose/post/unsent/drafts') return null;
  const rows = [...document.querySelectorAll('[role="dialog"] button[role="button"]')]
    .filter(row => row.getClientRects().length && getComputedStyle(row).visibility === 'visible'
      && row.innerText.replace(/\s+/gu, '').startsWith(prefix));
  if (rows.length !== 1) return { matches: rows.length };
  const row = rows[0];
  if (open) {
    row.scrollIntoView({ block: 'center' });
    const box = row.getBoundingClientRect();
    if (!row.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))) return null;
    row.click();
  }
  return { matches: 1, previewLength: [...row.innerText].length };
}

export async function readMaitianXDraft({ account, manuscript, imageCount = 0 }) {
  return inspectDrafts(account, async (page, identity, editorView) => {
    const prefix = [...manuscript.replace(/\s+/gu, '')].slice(0, 48).join('');
    if ([...prefix].length < 16) throw Error('稿件过短，无法用摘要唯一定位');
    const candidate = await waitFor(async () => {
      const row = await page.evaluate(draftRow, prefix, false);
      if (row?.matches > 1) throw Error('有多个草稿摘要与本篇相同');
      return row?.matches === 1 && row;
    }, '草稿箱没有唯一匹配的摘要');
    const opened = await page.evaluate(draftRow, prefix, true);
    if (opened?.matches !== 1) throw Error('草稿候选发生变化');
    await waitFor(() => identity('https://x.com/compose/post'), '重开草稿后的账号或页面未核实');
    const view = await waitFor(async () => {
      const state = await page.evaluate(editorView, '[data-testid="tweetTextarea_0"]',
        'input[type="file"][data-testid="fileInput"]', null, manuscript, imageCount);
      return state?.ready && state.textMatches === true && state.imageCount === imageCount && state;
    }, '重开草稿后的正文或附件与麦田稿件不符');
    return { account, textMatches: view.textMatches, imageCount: view.imageCount,
      previewLength: candidate.previewLength, checkedAt: new Date().toISOString() };
  });
}

export async function verifyMaitianXDraftRetained({ account, manuscript }) {
  return inspectDrafts(account, async page => {
    await waitFor(async () => {
      const matches = await page.evaluate(expected => {
        const rows = [...document.querySelectorAll('[role="dialog"] button,[role="dialog"] [role="button"]')]
          .filter(row => row.getClientRects().length && getComputedStyle(row).visibility === 'visible');
        return rows.filter(row => {
          const preview = renderedXText(row).trim();
          if (preview === expected) return true;
          const prefix = preview.match(/^([\s\S]{64,}?)(?:…|\.{3})$/u)?.[1]?.trimEnd();
          return !!prefix && expected.startsWith(prefix);
        }).length;
      }, manuscript.trim());
      if (matches > 1) throw Error('草稿箱有多个相同预览');
      return matches === 1;
    }, '草稿保存回执后，未在新开的 X 草稿箱找到本篇');
    return { account, retained: true, checkedAt: new Date().toISOString() };
  });
}

async function inspectDrafts(account, inspect) {
  const load = name => import(new URL(name, source));
  const [{ sharedXRoute }, { connectDedicatedBrowser, editorView }, { withOwnedXPage }, { visibleXIdentity }] =
    await Promise.all(['x-shared-routes.mjs','x-draft-editor.mjs','x-shared-browser.mjs','l1-x-dom.mjs'].map(load));
  const route = sharedXRoute('peanut');
  if (account !== 'PeanutPair' || route.handle !== account || route.port !== 9336) throw Error('麦田的 Peanut 专用入口未核实');
  const browser = await connectDedicatedBrowser(route.profile, route.port);
  try {
    return await withOwnedXPage(browser, async page => {
      async function identity(url) {
        const actual = await page.evaluate(visibleXIdentity);
        if (actual.login || (actual.handle && actual.handle.replace(/^@/, '').toLowerCase() !== account.toLowerCase()))
          throw Error('草稿核验窗口的当前账号不符');
        return actual.url === url && actual.handle;
      }
      const home = 'https://x.com/home', drafts = 'https://x.com/compose/post/unsent/drafts';
      await page.goto(home);
      await waitFor(() => identity(home), '未核实 Peanut 登录身份');
      await page.goto(drafts);
      await waitFor(() => identity(drafts), '未核实 Peanut 草稿箱');
      return inspect(page, identity, editorView);
    });
  } finally { browser.close(); }
}
