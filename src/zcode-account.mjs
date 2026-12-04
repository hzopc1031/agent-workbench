import path from 'node:path';
import {homedir} from 'node:os';
import {statSync} from 'node:fs';

// Only compare file metadata to the last successful CLI login. File existence
// alone cannot identify a provider or establish successful authentication.
export function zcodeFileStamp(base = process.env.ZCODE_DATA_BASE_DIR || homedir()) {
  try {
    const st = statSync(path.join(base,'.zcode','v2','credentials.json'));
    return st.isFile() ? st.mtimeMs + '/' + st.size : null;
  } catch { return null; }
}

export function zcodeAccount(program, receipt, attempt, stamp = zcodeFileStamp) {
  if (!program) return {status:'unavailable'};
  const match = receipt?.program === program;
  const last = match ? {region:receipt.region,verifiedAt:receipt.verifiedAt} : {};
  if (['starting','waiting'].includes(attempt.phase)) return {status:'pending',region:attempt.region};
  if (!match || !receipt.stamp || receipt.stamp !== stamp()) return {status:'unverified',...last};
  return {status:'confirmed',...last};
}
