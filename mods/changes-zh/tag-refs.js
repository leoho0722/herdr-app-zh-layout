import { git, gitError } from "./git.js";

const tagRef = name => `refs/tags/${name}`;
const stale = (result, ref) => result.stdout.split(/\r?\n/).some(line => {
  const [flag, refspec, summary] = line.split("\t");
  return flag === "!" && refspec?.endsWith(`:${ref}`) && summary === "[rejected] (stale info)";
});

export async function commitTags(root, on, hash) {
  const result = await git(root, on, ["tag", "--list", "--no-column", "--points-at", hash,
    "--format=%(refname)%09%(objectname)%09%(symref)"]);
  if (result.code !== 0) throw gitError(result);
  return result.stdout.split(/\r?\n/).filter(Boolean).map(line => {
    const [ref, oid, symbolic] = line.split("\t");
    return { ref, name: ref.slice("refs/tags/".length), oid, symbolic: Boolean(symbolic) };
  });
}

// Use Git's shell to send both ref operations to one transaction. Ref names are
// passed as arguments and Git validates the new name before building commands.
const RENAME = '!f() { printf "option no-deref\\ncreate %s %s\\noption no-deref\\ndelete %s %s\\n" "$1" "$3" "$2" "$3" | git update-ref --stdin; }; f';

export async function changeTag(root, on, commit, old, name) {
  if (old?.symbolic) throw new Error("此標籤為符號參照。");
  let args = ["tag", "--", name, commit.hash];
  if (old && !name) args = ["update-ref", "--no-deref", "-d", old.ref, old.oid];
  if (old && name) {
    const ref = tagRef(name);
    const valid = await git(root, on, ["check-ref-format", ref]);
    if (valid.code !== 0 || name.startsWith("-")) throw new Error("標籤名稱不符合 Git 命名規則。");
    args = ["-c", `alias.herdr-rename-tag=${RENAME}`, "herdr-rename-tag", ref, old.ref, old.oid];
  }
  const result = await git(root, on, args, { read: false });
  if (result.code !== 0) throw gitError(result);
}

export async function syncTag(root, on, commit, old, name, remote) {
  const target = await git(root, on, ["remote", "get-url", "--push", "--", remote]);
  if (target.code !== 0) throw gitError(target);

  const ref = name && tagRef(name);
  if (ref) {
    const revision = old ? ref : `${ref}^{commit}`;
    const current = await git(root, on, ["rev-parse", "--verify", "--end-of-options", revision]);
    if (current.code !== 0 || current.stdout.trim() !== (old?.oid ?? commit.hash)) throw new Error("本機標籤的指向已變更。");
  }

  const push = expected => {
    const leases = old ? [`--force-with-lease=${old.ref}:${expected}`] : [];
    if (old && ref) leases.push(`--force-with-lease=${ref}:`);
    const refs = ref ? [`${old?.oid ?? ref}:${ref}`] : [];
    if (old) refs.push(`:${old.ref}`);
    return git(root, on, ["push", "--porcelain", "--no-follow-tags", "--recurse-submodules=no",
      ...(old && ref ? ["--atomic"] : []), ...leases, "--", remote, ...refs], { read: false, timeout: 120000 });
  };

  let result = await push(old?.oid);
  if (result.code === 0) return;
  // An unpublished or already deleted tag can be absent. A second lease that
  // requires absence lets a rename publish its new name without replacing a ref.
  if (old && stale(result, old.ref)) {
    result = await push("");
    if (result.code === 0) return;
    if (stale(result, old.ref)) throw new Error(`遠端的 ${old.name} 與本機原標籤指向不同。`);
  }
  if (old && ref && stale(result, ref)) throw new Error(`遠端已存在同名標籤 ${name}。`);
  throw gitError(result);
}
