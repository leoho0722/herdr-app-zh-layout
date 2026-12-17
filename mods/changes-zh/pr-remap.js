// Moves pending review comments to the right lines after a PR is updated, using the local
// repository: `git diff -U0` between the version a comment was written against and the
// current one. No Herdr imports: the git runner is passed in, so this runs in tests too.

import { diffRows, findRow, lineMapper, rowAnchor } from "./pr-diff.js";

const DIFF = ["diff", "-U0", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames"];
const SHA = /^[0-9a-f]{7,64}$/i;

/**
 * Fetches commits without touching any ref: no FETCH_HEAD, and an empty refmap so
 * remote-tracking branches stay as they are. `specs` are refs or commit ids.
 */
export async function fetchObjects(run, remote, specs) {
  const args = ["fetch", "--no-tags", "--quiet", "--refmap=", "--no-write-fetch-head", "--", remote, ...specs];
  let result = await run(args, { read: false, timeout: 120000 });
  // Git before 2.29 has no --no-write-fetch-head; FETCH_HEAD is harmless there.
  if (result.code !== 0 && /no-write-fetch-head/.test(result.stderr)) {
    result = await run(args.filter(arg => arg !== "--no-write-fetch-head"), { read: false, timeout: 120000 });
  }
  if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim() || `git fetch 結束代碼 ${result.code}`);
}

/** What a new pending comment remembers about the version it was written against. */
export function versionOf(pull) {
  return { sha: pull?.head?.sha || null, baseSha: pull?.base?.sha || null, mergeBase: pull?.mergeBase || null };
}

export function isStale(item, pull) {
  const head = pull?.head?.sha;
  return Boolean(item?.sha && head && item.sha !== head);
}

/** Stale, and not already tried against this head (a failed try waits for the next push). */
export function needsRemap(item, pull) {
  return isStale(item, pull) && item.remapHead !== pull.head.sha;
}

/**
 * Remaps the stale items among `items` onto `pull`'s current diff.
 *   run(args, options) → Promise<{ code, stdout, stderr }>: git in the repository
 *   fetch(missing: string[]) → Promise<void>: brings missing commits in (may throw)
 * Resolves with { items, moved, failed }: `items` holds the updated copies (same ids, same order);
 * a moved item gets the new anchor and version and `movedFrom`; a failed one keeps its anchor and
 * version and gets `remapError` and `remapHead` (not tried again until the PR moves on).
 */
export async function remapPending({ items, pull, files, run, fetch }) {
  const head = pull.head.sha;
  const stale = items.filter(item => needsRemap(item, pull));
  if (!stale.length) return { items, moved: 0, failed: 0 };

  const known = new Map();
  const has = async sha => {
    if (!sha || !SHA.test(sha)) return false;
    if (!known.has(sha)) known.set(sha, (await run(["rev-parse", "--verify", "--quiet", `${sha}^{commit}`])).code === 0);
    return known.get(sha);
  };
  const needs = new Set([head]);
  for (const item of stale) {
    if (item.replyTo) continue;
    needs.add(item.sha);
    if (item.anchor?.side === "old") [item.baseSha, item.mergeBase, pull.base.sha, pull.mergeBase].forEach(sha => sha && needs.add(sha));
  }
  const missing = [];
  for (const sha of needs) if (!(await has(sha))) missing.push(sha);
  let fetchError = null;
  if (missing.length) {
    try { await fetch(missing); } catch (error) { fetchError = error?.message ?? String(error); }
    for (const sha of missing) known.delete(sha);
  }

  const bases = new Map();
  const mergeBase = async (given, tip, sha) => {
    if (given) return (await has(given)) ? given : null;
    if (!tip || !sha) return null;
    const key = `${tip}\0${sha}`;
    if (!bases.has(key)) {
      const ok = (await has(tip)) && (await has(sha));
      const result = ok ? await run(["merge-base", tip, sha]) : null;
      bases.set(key, result?.code === 0 ? result.stdout.trim() : null);
    }
    return bases.get(key);
  };
  const mappers = new Map();
  const mapper = async (from, to, path) => {
    const key = `${from}\0${to}\0${path}`;
    if (!mappers.has(key)) {
      const result = await run([...DIFF, from, to, "--", path]);
      if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim() || `git diff 結束代碼 ${result.code}`);
      mappers.set(key, lineMapper(result.stdout));
    }
    return mappers.get(key);
  };
  const newBase = await mergeBase(pull.mergeBase, pull.base.sha, head);
  const version = { sha: head, baseSha: pull.base.sha || null, mergeBase: newBase ?? pull.mergeBase ?? null };

  let moved = 0, failed = 0;
  const updated = new Map();
  for (const item of stale) {
    // A reply follows its thread, not a line.
    if (item.replyTo) { updated.set(item.id, { ...item, ...version, remapError: null }); moved++; continue; }
    const fail = reason => { updated.set(item.id, { ...item, remapError: reason, remapHead: head }); failed++; };
    try {
      const anchor = item.anchor;
      if (!anchor?.line) { fail("沒有行號可以對應"); continue; }
      let line, side = anchor.side === "old" ? "old" : "new";
      if (side === "new") {
        if (!(await has(item.sha)) || !(await has(head))) { fail(fetchError ? `本機缺少提交，擷取失敗：${fetchError}` : "本機缺少這則留言所在版本的提交"); continue; }
        line = (await mapper(item.sha, head, item.path))(anchor.line);
      } else {
        const oldBase = await mergeBase(item.mergeBase, item.baseSha, item.sha);
        if (!oldBase || !newBase) { fail(fetchError ? `本機缺少提交，擷取失敗：${fetchError}` : "無法判斷原本差異的基準提交"); continue; }
        line = oldBase === newBase ? anchor.line : (await mapper(oldBase, newBase, item.oldPath || item.path))(anchor.line);
      }
      if (line === null) { fail("這一行在 PR 更新後已被修改或刪除"); continue; }
      const file = files.find(entry => entry.path === item.path);
      if (!file) { fail("這個檔案已不在 PR 的差異中"); continue; }
      const view = file.view ??= diffRows(file.lines ?? []);
      const index = findRow(view.rows, { side, line });
      if (index < 0) { fail("對應到的行不在目前的差異範圍內"); continue; }
      const next = rowAnchor(view.rows[index]);
      updated.set(item.id, { ...item, ...version, anchor: next, oldPath: file.oldPath, movedFrom: anchor.side === next.side && anchor.line === next.line ? item.movedFrom ?? null : anchor, remapError: null });
      moved++;
    } catch (error) {
      fail(`git 對應失敗：${error?.message ?? error}`);
    }
  }
  return { items: items.map(item => updated.get(item.id) ?? item), moved, failed };
}
