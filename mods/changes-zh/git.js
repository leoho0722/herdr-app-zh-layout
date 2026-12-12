import { exec } from "herdr";

// Repository reads must avoid writes that would trigger the panel's folder watch.
const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];
const HEADS = "refs/heads/";

export function git(cwd, on, args, { read = true, timeout, literalPaths = true } = {}) {
  const pathFlag = literalPaths ? "--literal-pathspecs" : "--no-literal-pathspecs";
  return exec("git", [pathFlag, ...(read ? READ : []), ...args], { cwd, on, ...(timeout === undefined ? {} : { timeout }) });
}

export function gitError(result) {
  return new Error((result.stderr || result.stdout).trim() || `Git 結束代碼 ${result.code}`);
}

export async function headRef(run) {
  const result = await run(["symbolic-ref", "--quiet", "HEAD"]);
  if (result.code === 1) return null;
  if (result.code !== 0) throw gitError(result);
  return result.stdout.trim();
}

export async function repositoryInfo(run) {
  const [ref, refs, remotes] = await Promise.all([
    headRef(run),
    run(["for-each-ref", "--format=%(refname)%09%(upstream)%09%(upstream:remotename)%09%(upstream:remoteref)", HEADS]),
    run(["remote"]),
  ]);
  if (refs.code !== 0) throw gitError(refs);
  if (remotes.code !== 0) throw gitError(remotes);
  const records = refs.stdout.split(/\r?\n/).filter(Boolean).map(line => line.split("\t"));
  const branches = records.map(([name]) => name.slice(HEADS.length));
  const current = records.find(([name]) => name === ref);
  const remoteNames = remotes.stdout.split(/\r?\n/).filter(Boolean);
  const info = { ref, branch: ref?.slice(HEADS.length), branches, remotes: remoteNames, hasHead: Boolean(current) };

  if (!ref) {
    const head = await run(["rev-parse", "--verify", "--short", "HEAD"]);
    if (head.code !== 0) throw gitError(head);
    info.detached = head.stdout.trim();
    info.hasHead = true;
  }
  if (current?.[1]) {
    const [, upstream, remote, remoteRef] = current;
    const remoteBranch = remoteRef.startsWith(HEADS) ? remoteRef.slice(HEADS.length) : remoteRef;
    const counts = await run(["rev-list", "--left-right", "--count", `${ref}...${upstream}`]);
    info.upstream = remote === "." ? remoteBranch : `${remote}/${remoteBranch}`;
    if (counts.code === 0) [info.ahead, info.behind] = counts.stdout.trim().split(/\s+/).map(Number);
    if (remoteNames.includes(remote) && remoteRef.startsWith(HEADS)) info.tracking = { remote, remoteRef };
  }
  return info;
}

export function changeGroups(status) {
  const groups = { staged: [], working: [], stagedCount: 0, workingCount: 0, conflicts: false, limited: false };
  let visible = 0;
  for (const entry of status.split("\0")) {
    if (!entry) continue;
    const xy = entry.slice(0, 2), path = entry.slice(3);
    const conflict = xy.includes("U") || xy === "AA" || xy === "DD";
    const fresh = xy === "??";
    const staged = !fresh && !conflict && xy[0] !== " ";
    const working = fresh || conflict || xy[1] !== " ";
    if (conflict) groups.conflicts = true;
    if (staged) groups.stagedCount++;
    if (working) groups.workingCount++;
    if (visible++ >= 1000) { groups.limited = true; continue; }
    if (staged) groups.staged.push({ id: `staged-${path}`, path, status: xy[0], staged: true });
    if (working) groups.working.push({ id: `working-${path}`, path, status: conflict ? "U" : fresh ? "?" : xy[1], fresh });
  }
  return groups;
}

const DIFF_OPTIONS = ["--no-ext-diff", "--no-textconv", "--no-color", "--no-renames"];

export function diffArgs(staged, args) {
  return ["diff", ...(staged ? ["--cached"] : []), ...DIFF_OPTIONS, ...args];
}

export function commitDiff(cwd, on, { hash, parents }, format, path) {
  const command = parents.length ? ["diff"] : ["diff-tree", "--root", "--no-commit-id", "-r"];
  const revisions = parents.length ? [parents[0], hash] : [hash];
  // When a file becomes a directory at the same path, omit the new descendants.
  const paths = path === undefined ? [] : [`:(literal)${path}`, `:(exclude,literal)${path}/`];
  return git(cwd, on, [...command, ...DIFF_OPTIONS, ...format, ...revisions, "--", ...paths], { literalPaths: path === undefined });
}

export function applyStats(files, output) {
  const stats = new Map();
  for (const entry of output.split("\0")) {
    const [add, del, ...path] = entry.split("\t");
    if (path.length) stats.set(path.join("\t"), { add: Number(add) || 0, del: Number(del) || 0, binary: add === "-" });
  }
  for (const file of files) Object.assign(file, stats.get(file.path));
}
