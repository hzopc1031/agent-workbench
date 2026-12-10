import path from 'node:path';
import { pathToFileURL } from 'node:url';

// The local Maitian installation owns the account routing, profile validation,
// editor text reader and cleanup. Load it only for an inconclusive draft check.
const source = process.env.MAITIAN_REPO
  ? pathToFileURL(path.join(path.resolve(process.env.MAITIAN_REPO), 'src') + path.sep)
  : new URL('../maitian/src/', import.meta.url);

export async function readMaitianXDraft({ account, manuscript, imageCount = 0 }) {
  return inspectDrafts(account, { text: manuscript, imageCount });
}

export async function verifyMaitianXDraftRetained({ account, manuscript }) {
  return inspectDrafts(account, { text: manuscript, retainedOnly: true });
}

async function inspectDrafts(account, options) {
  const load = name => import(new URL(name, source));
  const [{ sharedXRoute }, { connectDedicatedBrowser, verifySavedXDraft }] =
    await Promise.all(['x-shared-routes.mjs','x-draft-editor.mjs'].map(load));
  const route = sharedXRoute('peanut');
  if (account !== 'PeanutPair' || route.handle !== account || route.port !== 9336) throw Error('麦田的 Peanut 专用入口未核实');
  const browser = await connectDedicatedBrowser(route.profile, route.port);
  try { return await verifySavedXDraft(browser, { account, ...options }); }
  finally { browser.close(); }
}
