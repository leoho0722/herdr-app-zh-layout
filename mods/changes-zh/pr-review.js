import { div } from "gpui-kit";
import { Input, InputState, ScrollHandle, TextareaState, h_flex, v_flex } from "gpui-base";
import { exec, settings } from "herdr";
import { git, gitError } from "./git.js";
import { KINDS, parseRemote, matchRemote, pickRemote, loadProviders, guessKind, hostOf, normalizeUrl, parseBaseUrl } from "./pr-remote.js";
import { createClient, EVENTS } from "./pr-api.js";
import { diffRows, rowAnchor, sameAnchor, findRow, placeThreads, anchorLabel, hunkSnippet, rowsEndingAt } from "./pr-diff.js";
import { ProviderForm } from "./pr-settings.js";
import { fetchObjects, isStale, needsRemap, remapPending, versionOf } from "./pr-remap.js";
import { keychainAvailable, keychainRead, keychainReadItem, keychainSearch, keychainWrite, keychainDelete } from "./pr-keychain.js";
import { describeKeychainItem } from "./pr-keychain-parse.js";
import { prButton, chip, ago, scrollArea, markdown, markdownEditor } from "./pr-ui.js";

const PROVIDERS_KEY = "pr-review.providers";
const REMOTES_KEY = "pr-review.remotes";
const DRAFTS_KEY = "pr-review.drafts";
const MAX_DRAFTS = 30;
const DIFF_SIZE = 11.5;

const STATUS = { added: ["A", "ansi2"], removed: ["D", "ansi1"], renamed: ["R", "accent"], modified: ["M", "blocked"] };
const REVIEW_STATES = {
  APPROVED: ["已核准", "ansi2"],
  CHANGES_REQUESTED: ["要求變更", "ansi1"],
  COMMENTED: ["已審查", "muted"],
  DISMISSED: ["已撤銷", "dim"],
};
const PULL_STATES = { open: ["開啟中", "ansi2"], merged: ["已合併", "accent"], closed: ["已關閉", "ansi1"] };
const SOURCES = { keychain: "macOS 鑰匙圈", "keychain-item": "鑰匙圈項目", settings: "設定", gh: "gh", glab: "glab" };
const cliName = kind => (kind === "github" ? "gh" : kind === "gitlab" ? "glab" : null);

const errorText = error => error?.message ?? String(error);
function readJson(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key) ?? "null") ?? fallback; } catch { return fallback; }
}
const newId = () => `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

/** The PR review page of the Git panel. Make it in the view's init: it holds text states. */
export class PrReview {
  constructor() {
    this.providers = loadProviders(localStorage.getItem(PROVIDERS_KEY));
    this.tokens = new Map();
    this.logins = new Map();
    this.gen = 0;
    this.view = "list";
    this.pending = [];
    this.submitState = { open: false };
    this.composerUi = { preview: false };
    this.reviewUi = { preview: false };
    this.diffScroll = ScrollHandle.new();
    this.filter = InputState.new({ placeholder: "篩選標題、編號、作者或分支" });
    this.filter.on("change", (_e, cx) => cx.notify());
    this.draft = TextareaState.new({ placeholder: "在這一行留言…" });
    this.draft.set_auto_grow(3, 12);
    this.draft.on("change", (_e, cx) => {
      if (this.composer?.error) { this.composer.error = null; cx.notify(); }
      if (this.composerUi.preview) cx.notify();
    });
    this.summary = TextareaState.new({ placeholder: "審查摘要（選填）" });
    this.summary.set_auto_grow(3, 8);
    this.summary.on("change", (_e, cx) => {
      if (this.submitState.error) { this.submitState.error = null; cx.notify(); }
      // Keep the draft summary without writing on every keystroke.
      this.summaryTimer ??= cx.timer.after(800, () => { this.summaryTimer = null; this.saveDrafts(); });
    });
    this.summary.on("blur", () => this.saveDrafts());
  }

  // ------------------------------------------------------------ repository and provider

  /** Follows the Git panel's repository. Cheap when nothing changed. */
  sync(root, on, info, cx) {
    if (!root) return;
    this.branch = info?.branch ?? null;
    const signature = JSON.stringify([root, on, info?.remotes ?? []]);
    if (signature === this.signature) return;
    const moved = this.repo?.root !== root || this.repo?.on !== on;
    this.signature = signature;
    if (moved) this.reset();
    this.detect(root, on, cx);
  }

  reset() {
    this.gen++;
    this.closePull();
    this.repo = null;
    this.list = null;
    this.remoteMenu = false;
    this.note = null;
    if (this.view === "detail") this.view = "list";
  }

  detect(root, on, cx) {
    const gen = this.gen;
    cx.spawn(async cx => {
      const remotes = [];
      let error = null;
      try {
        const result = await git(root, on, ["remote", "-v"]);
        if (result.code !== 0) throw gitError(result);
        for (const line of result.stdout.split(/\r?\n/)) {
          const match = /^(\S+)\s+(.+?) \(fetch\)$/.exec(line);
          if (match && !remotes.some(remote => remote.name === match[1])) remotes.push({ name: match[1], url: match[2] });
        }
      } catch (e) {
        error = `無法讀取遠端設定。${errorText(e)}`;
        this.signature = null; // The panel's next refresh tries again.
      }
      if (gen !== this.gen) return;
      const previous = this.repo?.remote;
      const saved = readJson(REMOTES_KEY, {})[this.remoteKey(root, on)];
      const preferred = previous ?? saved ?? (remotes.some(remote => remote.name === "upstream") ? "upstream" : null);
      this.repo = { root, on, remotes, remote: pickRemote(remotes, preferred), error };
      if (this.view !== "settings" && (!this.list || previous !== this.repo.remote)) this.loadList(cx);
      cx.notify();
    });
  }

  remoteKey(root, on) { return `${on ?? ""}|${root}`; }

  chooseRemote(name, cx) {
    if (!this.repo) return;
    this.remoteMenu = false;
    if (this.repo.remote === name) { cx.notify(); return; }
    const saved = readJson(REMOTES_KEY, {});
    saved[this.remoteKey(this.repo.root, this.repo.on)] = name;
    localStorage.setItem(REMOTES_KEY, JSON.stringify(saved));
    this.gen++;
    this.closePull();
    this.repo.remote = name;
    this.list = null;
    this.view = "list";
    this.loadList(cx);
  }

  /** Where PRs come from right now, or why there is no answer. */
  target() {
    const repo = this.repo;
    if (!repo) return { state: "detecting", text: "偵測遠端儲存庫中…" };
    if (repo.error) return { state: "error", text: repo.error };
    if (!repo.remotes.length) return { state: "none", text: "這個儲存庫沒有設定遠端，無法查詢 PR。" };
    const remote = repo.remotes.find(item => item.name === repo.remote) ?? repo.remotes[0];
    const parsed = parseRemote(remote.url);
    if (!parsed) return { state: "none", remote, text: `遠端 ${remote.name} 不是網路位址，無法查詢 PR。` };
    const match = matchRemote(parsed, this.providers);
    if (!match) return { state: "unconfigured", remote, parsed };
    const { label } = KINDS[match.provider.kind];
    if (!match.valid) return { state: "invalid", remote, parsed, match, text: `無法從遠端網址判斷 ${label} 的儲存庫名稱（${match.path}）。` };
    return { state: "ready", remote, parsed, match, key: `${match.provider.id}|${match.path}` };
  }

  /**
   * The token for a provider. A Keychain item the person picked is the only source then (its failure
   * comes back as `error`). Otherwise: the token typed in (kept in the macOS Keychain, or in the
   * settings elsewhere), then the provider CLI's login (gh, glab). Null without one.
   */
  auth(provider, { cache = true, keychain = true } = {}) {
    if (cache && this.tokens.has(provider.id)) return this.tokens.get(provider.id);
    const host = hostOf(provider);
    const cli = cliName(provider.kind);
    const found = (async () => {
      if (provider.keychainItem) {
        if (!keychainAvailable()) return { token: null, source: "keychain-item", error: "只有 macOS 可以讀取鑰匙圈項目" };
        try { return { token: await keychainReadItem(provider.keychainItem), source: "keychain-item" }; }
        catch (error) { return { token: null, source: "keychain-item", error: errorText(error) }; }
      }
      const saved = keychain ? await keychainRead(provider.url, host) : null;
      if (saved) return { token: saved, source: "keychain" };
      if (provider.token) return { token: provider.token, source: "settings" };
      if (!cli) return null;
      try {
        const args = cli === "gh" ? ["auth", "token", "--hostname", host] : ["config", "get", "token", "--host", host];
        const result = await exec(cli, args, { timeout: 15000 });
        const token = result.code === 0 ? result.stdout.trim() : "";
        return token && !/\s/.test(token) ? { token, source: cli } : null;
      } catch {
        return null;
      }
    })();
    if (cache) this.tokens.set(provider.id, found);
    return found;
  }

  async client(match) {
    const auth = await this.auth(match.provider);
    const client = createClient({ kind: match.provider.kind, url: match.provider.url, token: auth?.token ?? null, path: match.path });
    const key = `${match.provider.id}|${auth?.source ?? "none"}`;
    if (!this.logins.has(key)) this.logins.set(key, auth?.token ? client.me().catch(() => null) : Promise.resolve(null));
    return { client, auth, me: this.logins.get(key) };
  }

  forget() {
    this.tokens.clear();
    this.logins.clear();
  }

  // ------------------------------------------------------------ list

  loadList(cx, force = false) {
    const target = this.target();
    if (target.state !== "ready") return;
    if (force) this.forget();
    const gen = this.gen, request = this.listRequest = {};
    const old = this.list?.key === target.key ? this.list : null;
    this.list = { key: target.key, items: old?.items ?? [], me: old?.me, auth: old?.auth, loaded: old?.loaded, loading: true, error: null };
    cx.spawn(async cx => {
      let next, auth = old?.auth;
      try {
        const session = await this.client(target.match);
        auth = session.auth;
        const [items, me] = await Promise.all([session.client.listPulls(), session.me]);
        next = { key: target.key, items, me, auth, loaded: true, loading: false, error: null };
      } catch (error) {
        next = { ...this.list, auth, loading: false, error: errorText(error) };
      }
      if (gen === this.gen && this.listRequest === request) this.list = next;
      cx.notify();
    });
    cx.notify();
  }

  // ------------------------------------------------------------ one PR

  openPull(number, cx) {
    const target = this.target();
    if (target.state !== "ready") return;
    this.closePull();
    this.note = null;
    this.view = "detail";
    this.pull = { key: target.key, match: target.match, number, tab: "overview", file: null, loading: true };
    const draft = readJson(DRAFTS_KEY, {})[this.draftKey()];
    this.pending = Array.isArray(draft?.comments) ? draft.comments.filter(item => item?.path && item.body) : [];
    this.summary.set_value(draft?.summary ?? "");
    this.submitState = { open: Boolean(this.pending.length || draft?.summary?.trim()) };
    this.loadPull(cx);
  }

  closePull() {
    if (this.pull) {
      this.saveDrafts();
      this.summary.set_value("");
      this.draft.set_value("");
    }
    this.pull = null;
    this.pending = [];
    this.composer = null;
    this.submitState = { open: false };
  }

  loadPull(cx) {
    const pull = this.pull;
    if (!pull) return;
    const gen = this.gen, request = pull.request = {};
    const current = () => gen === this.gen && this.pull === pull && pull.request === request;
    pull.loading = true;
    pull.error = null;
    cx.spawn(async cx => {
      try {
        const session = await this.client(pull.match);
        const data = await session.client.getPull(pull.number);
        let warning = null;
        const partial = label => error => { warning = `${label}載入失敗：${errorText(error)}`; return []; };
        const [files, threads, timeline, me] = await Promise.all([
          session.client.files(data),
          session.client.threads(data).catch(partial("留言")),
          session.client.timeline(data).catch(partial("對話")),
          session.me,
        ]);
        if (!current()) return;
        Object.assign(pull, { data, files, threads, timeline, me, warning, auth: session.auth, client: session.client, loading: false });
        if (pull.file !== null) {
          const index = files.findIndex(file => file.path === pull.filePath);
          pull.file = index >= 0 ? index : null;
        }
        this.remap(pull, cx);
      } catch (error) {
        if (current()) {
          pull.loading = false;
          pull.error = errorText(error);
        }
      }
      cx.notify();
    });
    cx.notify();
  }

  showFile(index, cx) {
    const pull = this.pull;
    if (!pull?.files) return;
    pull.tab = "files";
    pull.file = index;
    pull.filePath = index === null ? null : pull.files[index]?.path;
    cx.notify();
  }

  draftKey() { return this.pull ? `${this.pull.key}|${this.pull.number}` : null; }

  saveDrafts() {
    const key = this.draftKey();
    if (!key) return;
    const all = readJson(DRAFTS_KEY, {});
    const summary = this.summary.value();
    if (!this.pending.length && !summary.trim()) delete all[key];
    else all[key] = { comments: this.pending, summary, at: Date.now() };
    const keys = Object.keys(all).sort((a, b) => (all[b].at ?? 0) - (all[a].at ?? 0));
    for (const old of keys.slice(MAX_DRAFTS)) delete all[old];
    localStorage.setItem(DRAFTS_KEY, JSON.stringify(all));
  }

  /** Drops a sent comment (or "body", the summary) from a PR's stored draft. */
  dropDraft(key, item) {
    const all = readJson(DRAFTS_KEY, {}), entry = all[key];
    if (!entry) return;
    if (item === "body") entry.summary = "";
    else entry.comments = (entry.comments ?? []).filter(comment => comment.id !== item.id);
    if (!entry.comments?.length && !entry.summary?.trim()) delete all[key];
    localStorage.setItem(DRAFTS_KEY, JSON.stringify(all));
  }

  // ------------------------------------------------------------ inline comments

  /** Whether the open comment box holds text that would be lost by closing it. */
  composerDirty() {
    const open = this.composer, text = this.draft.value().trim();
    if (!open || !text) return false;
    return !(open.editComment && text === String(open.original ?? "").trim());
  }

  openComposer(spec, cx) {
    const open = this.composer;
    if (open?.busy) return false;
    if (open && this.composerDirty()) {
      this.showComposer(cx, "請先送出或取消目前正在編輯的留言");
      return false;
    }
    this.composer = { ...spec, error: null, busy: null };
    this.composerUi.preview = false;
    this.reveal = true;
    this.draft.set_value(spec.body ?? "");
    this.draft.focus();
    cx.notify();
  }

  /** Brings the open comment box into view (it may be in another file) with a message. */
  showComposer(cx, message) {
    const open = this.composer, pull = this.pull;
    open.error = message;
    this.note = { text: message, error: true };
    const index = pull?.files?.findIndex(file => file.path === open.path) ?? -1;
    if (index >= 0) {
      pull.tab = "files";
      pull.file = index;
      pull.filePath = open.path;
    }
    this.reveal = true;
    cx.notify();
  }

  closeComposer(cx) {
    if (!this.composer || this.composer.busy) return false;
    this.composer = null;
    this.draft.set_value("");
    this.draft.blur();
    cx.notify();
    return true;
  }

  toggleComposerAt(file, anchor, cx) {
    const open = this.composer;
    if (open && !open.threadId && !open.editId && !open.editComment && open.path === file.path && sameAnchor(open.anchor, anchor)) {
      if (!this.draft.value().trim()) this.closeComposer(cx);
      return;
    }
    this.openComposer({ path: file.path, oldPath: file.oldPath, anchor }, cx);
  }

  addPending(cx) {
    const composer = this.composer, body = this.draft.value().trim();
    if (!composer || composer.busy) return;
    if (!body) { composer.error = "請輸入留言內容"; cx.notify(); return; }
    if (composer.editId) {
      const item = this.pending.find(entry => entry.id === composer.editId);
      if (item) item.body = body;
    } else {
      const { path, oldPath, anchor, replyTo = null, threadId = null } = composer;
      this.pending.push({ id: newId(), path, oldPath, anchor, replyTo, threadId, body, ...versionOf(this.pull?.data) });
    }
    this.saveDrafts();
    this.composer = null;
    this.draft.set_value("");
    this.note = { text: `已加入審查，待送出 ${this.pending.length} 則留言` };
    cx.notify();
  }

  postNow(cx) {
    const composer = this.composer, pull = this.pull, body = this.draft.value().trim();
    if (!composer || composer.busy || !pull?.client) return;
    if (!body) { composer.error = "請輸入留言內容"; cx.notify(); return; }
    composer.busy = "送出中…";
    composer.error = null;
    cx.spawn(async cx => {
      try {
        const { path, oldPath, anchor, replyTo } = composer;
        await pull.client.comment(pull.data, { path, oldPath, anchor, replyTo, body });
        if (this.pull === pull) {
          if (composer.editId) { this.pending = this.pending.filter(item => item.id !== composer.editId); this.saveDrafts(); }
          if (this.composer === composer) { this.composer = null; this.draft.set_value(""); }
          this.note = { text: "已送出留言" };
          this.loadPull(cx);
        }
      } catch (error) {
        composer.busy = null;
        composer.error = `送出失敗：${errorText(error)}`;
      }
      cx.notify();
    });
    cx.notify();
  }

  removePending(id, cx) {
    this.pending = this.pending.filter(item => item.id !== id);
    if (this.composer?.editId === id) { this.composer = null; this.draft.set_value(""); }
    this.saveDrafts();
    cx.notify();
  }

  // ------------------------------------------------------------ PR updates

  /**
   * Moves line numbers onto the PR's current head with the local repository (`git diff -U0`),
   * fetching the commits it lacks: Gitea threads (their lines belong to the head their review
   * saw) and pending comments written before the PR moved on.
   */
  remap(pull, cx) {
    const data = pull.data, repo = this.repo, key = this.draftKey();
    if (!data || !pull.client || pull.remapping === data) return;
    const threads = (pull.threads ?? []).filter(thread => thread.sha && thread.sha !== data.head.sha && thread.anchor?.line);
    const pendingStale = this.pending.some(item => needsRemap(item, data));
    if (!threads.length && !pendingStale) return;
    if (!repo) {
      for (const thread of threads) thread.lost = "找不到本機儲存庫，無法對應到目前的版本";
      return;
    }
    pull.remapping = data;
    for (const thread of threads) thread.placing = true;
    if (pendingStale) this.note = { text: "PR 已更新，正在用本機 git 對應待送出留言的行號…" };
    const { root, on, remote } = repo;
    cx.spawn(async cx => {
      const run = (args, options) => git(root, on, args, options);
      const fetch = async missing => {
        const refs = [pull.client.pullRef(data.number), ...(data.base.ref ? [`refs/heads/${data.base.ref}`] : [])];
        let error = null;
        try { await fetchObjects(run, remote, refs); } catch (e) { error = e; }
        const still = [];
        for (const sha of missing) if ((await run(["rev-parse", "--verify", "--quiet", `${sha}^{commit}`])).code !== 0) still.push(sha);
        // Commits no ref reaches any more (a force-push) can only come by id, if the server allows it.
        if (still.length) await fetchObjects(run, remote, still).catch(e => { throw error ?? e; });
      };
      try {
        if (threads.length) await this.placeThreads(pull, data, threads, run, fetch);
        if (pendingStale) await this.remapPendingItems(pull, data, key, run, fetch);
      } finally {
        if (pull.remapping === data) pull.remapping = null;
        cx.notify();
      }
    });
  }

  /** A thread whose line still reads the same gets its current line; one whose line changed says so. */
  async placeThreads(pull, data, threads, run, fetch) {
    const items = threads.map(thread => ({
      id: thread.id, path: thread.path, anchor: thread.anchor, sha: thread.sha,
      oldPath: pull.files.find(file => file.path === thread.path)?.oldPath ?? thread.path,
      // The old side: what the reviewed head shares with today's base, against what the current head does.
      baseSha: data.base.sha || null, mergeBase: null,
    }));
    try {
      const result = await remapPending({ items, pull: data, files: pull.files, run, fetch });
      const placed = new Map(result.items.map(item => [item.id, item]));
      for (const thread of threads) {
        const item = placed.get(thread.id);
        if (!item || item.remapError) { thread.lost = item?.remapError ?? "無法對應到目前的版本"; continue; }
        thread.movedFrom = item.movedFrom ?? null;
        thread.anchor = item.anchor;
        thread.sha = data.head.sha;
      }
    } catch (error) {
      for (const thread of threads) thread.lost = `無法對應到目前的版本：${errorText(error)}`;
    } finally {
      for (const thread of threads) thread.placing = false;
    }
  }

  async remapPendingItems(pull, data, key, run, fetch) {
    try {
      const result = await remapPending({ items: this.pending, pull: data, files: pull.files, run, fetch });
      if (this.pull !== pull || pull.data !== data || this.draftKey() !== key) return;
      const updated = new Map(result.items.map(item => [item.id, item]));
      // Keep edits and deletions made while git ran.
      this.pending = this.pending.map(item => updated.has(item.id) ? { ...updated.get(item.id), body: item.body } : item);
      this.saveDrafts();
      this.note = result.failed
        ? { text: `PR 已更新：${result.moved} 則待送出的留言已對應到新版本，${result.failed} 則無法自動對應，請確認位置`, error: true }
        : { text: `PR 已更新：已將 ${result.moved} 則待送出的留言對應到新版本` };
    } catch (error) {
      if (this.pull === pull) this.note = { text: `無法對應待送出留言的行號：${errorText(error)}`, error: true };
    }
  }

  /** Whether a posted comment is the signed-in user's own, so it may be edited or deleted here. */
  ownComment(pull, comment) {
    return Boolean(pull.client?.editComment && pull.me && comment?.author && pull.me.toLowerCase() === comment.author.toLowerCase());
  }

  /** Opens the comment box on a posted comment, holding its current text. */
  editPosted(ref, comment, cx, where = {}) {
    this.openComposer({ ...where, editComment: ref, original: comment.body, body: comment.body }, cx);
  }

  saveEdit(cx) {
    const composer = this.composer, pull = this.pull, body = this.draft.value().trim();
    if (!composer?.editComment || composer.busy || !pull?.client) return;
    if (!body) { composer.error = "留言內容不能是空的；要移除請按「刪除」"; cx.notify(); return; }
    if (body === String(composer.original ?? "").trim()) { this.closeComposer(cx); return; }
    composer.busy = "儲存中…";
    composer.error = null;
    cx.notify();
    cx.spawn(async cx => {
      try {
        await pull.client.editComment(pull.data, composer.editComment, body);
        const found = this.postedComment(pull, composer.editComment);
        if (found) found.body = body;
        if (this.composer === composer) { this.composer = null; this.draft.set_value(""); }
        if (this.pull === pull) this.note = { text: "已更新留言" };
      } catch (error) {
        composer.error = `無法更新留言：${errorText(error)}`;
      } finally {
        composer.busy = null;
        cx.notify();
      }
    });
  }

  postedComment(pull, ref) {
    if (ref.where === "timeline") return (pull.timeline ?? []).find(event => event.kind === "comment" && event.id === ref.id) ?? null;
    for (const thread of pull.threads ?? []) {
      const found = thread.comments.find(comment => comment.id === ref.id);
      if (found) return found;
    }
    return null;
  }

  /** The first press asks; the second, on 「確認刪除」, deletes. */
  askDelete(ref, cx) {
    if (!this.pull) return;
    this.pull.confirmDelete = `${ref.where}:${ref.id}`;
    cx.notify();
  }

  deletePosted(ref, cx) {
    const pull = this.pull, key = `${ref.where}:${ref.id}`;
    if (!pull?.client || pull.deleting) return;
    pull.deleting = key;
    cx.notify();
    cx.spawn(async cx => {
      try {
        await pull.client.deleteComment(pull.data, ref);
        if (ref.where === "timeline") pull.timeline = (pull.timeline ?? []).filter(event => !(event.kind === "comment" && event.id === ref.id));
        else {
          for (const thread of pull.threads ?? []) thread.comments = thread.comments.filter(comment => comment.id !== ref.id);
          pull.threads = (pull.threads ?? []).filter(thread => thread.comments.length);
        }
        if (this.composer?.editComment && `${this.composer.editComment.where}:${this.composer.editComment.id}` === key) {
          this.composer = null;
          this.draft.set_value("");
        }
        if (this.pull === pull) {
          this.note = { text: "已刪除留言" };
          // A thread whose first comment went may now be answered through another one: ask the provider again.
          if (ref.where === "thread") this.loadPull(cx);
        }
      } catch (error) {
        if (this.pull === pull) this.note = { text: `無法刪除留言：${errorText(error)}`, error: true };
      } finally {
        pull.deleting = null;
        if (pull.confirmDelete === key) pull.confirmDelete = null;
        cx.notify();
      }
    });
  }

  /** 編輯 / 刪除 for one's own posted comment; 刪除 asks once more before it goes. */
  commentActions(t, pull, ref, comment, where = {}) {
    if (!this.ownComment(pull, comment)) return null;
    const key = `${ref.where}:${ref.id}`, confirming = pull.confirmDelete === key, deleting = pull.deleting === key;
    const editing = this.composer?.editComment && `${this.composer.editComment.where}:${this.composer.editComment.id}` === key;
    const idle = !pull.deleting && !this.composer?.busy;
    const row = h_flex().flex_none().gap(4).items_center();
    if (confirming || deleting) {
      return row
        .child(prButton(t, `pr-comment-cancel-${key}`, "取消", !deleting, cx => { pull.confirmDelete = null; cx.notify(); }))
        .child(prButton(t, `pr-comment-confirm-${key}`, deleting ? "刪除中…" : "確認刪除", !deleting, cx => this.deletePosted(ref, cx),
          { danger: true, hint: "從伺服器刪除這則留言，無法復原" }));
    }
    if (editing) return null;
    return row
      .child(prButton(t, `pr-comment-edit-${key}`, "編輯", idle, cx => this.editPosted(ref, comment, cx, where), { hint: "編輯這則留言" }))
      .child(prButton(t, `pr-comment-delete-${key}`, "刪除", idle, cx => this.askDelete(ref, cx), { danger: true, hint: "刪除這則留言" }));
  }

  /** Marks a thread resolved or open again on the provider. */
  resolveThread(thread, resolved, cx) {
    const pull = this.pull;
    if (!pull?.client?.resolve || pull.resolving) return;
    pull.resolving = thread.id;
    cx.notify();
    cx.spawn(async cx => {
      try {
        await pull.client.resolve(pull.data, thread, resolved);
        thread.resolved = resolved;
        pull.expanded?.delete(thread.id);
        if (this.pull === pull) this.note = { text: resolved ? "已解決對話" : "已重新開啟對話" };
      } catch (error) {
        if (this.pull === pull) this.note = { text: `${resolved ? "無法解決對話" : "無法重新開啟對話"}：${errorText(error)}`, error: true };
      } finally {
        pull.resolving = null;
        cx.notify();
      }
    });
  }

  /** Where a thread sits in the current version, in words; `away` when it cannot sit beside its line. */
  threadPlace(pull, thread) {
    const head = pull.data?.head?.sha, at = anchorLabel(thread.anchor);
    const why = thread.lost ?? (thread.placing ? "正在對應到目前的版本…"
      : thread.outdated ? "這一行在 PR 更新後已修改或刪除"
      : thread.sha && head && thread.sha !== head ? "尚未對應到目前的版本" : null);
    if (why) return { away: true, label: `原本在${at} · ${why}` };
    return { away: false, label: thread.movedFrom ? `${at} · 更新前在${anchorLabel(thread.movedFrom)}` : at };
  }

  /** Opens the thread's file and scrolls to the thread. */
  showThread(thread, cx) {
    const pull = this.pull;
    const index = pull?.files?.findIndex(file => file.path === thread.path) ?? -1;
    if (index < 0) return;
    if (thread.resolved) (pull.expanded ??= new Set()).add(thread.id);
    this.revealing = thread.id;
    this.showFile(index, cx);
  }

  toggleThread(thread, cx) {
    const pull = this.pull;
    if (!pull) return;
    pull.expanded ??= new Set();
    if (pull.expanded.has(thread.id)) pull.expanded.delete(thread.id);
    else pull.expanded.add(thread.id);
    cx.notify();
  }

  // ------------------------------------------------------------ review

  submitReview(event, cx) {
    const pull = this.pull, state = this.submitState;
    if (!pull?.client || state.busy) return;
    const body = this.summary.value().trim();
    const comments = [...this.pending];
    const stale = comments.filter(item => this.stale(item)).length;
    if (stale) {
      state.error = `有 ${stale} 則留言無法對應到 PR 的新版本，請先刪除，或在正確的行重新加入`;
      cx.notify();
      return;
    }
    if (event !== "APPROVE" && !body && !comments.length) {
      state.error = "請輸入審查摘要，或先在差異中加入留言";
      cx.notify();
      return;
    }
    state.busy = event;
    state.error = null;
    // Sent items must leave the draft even if the PR is closed (or reopened) meanwhile.
    const key = this.draftKey();
    cx.spawn(async cx => {
      try {
        const result = await pull.client.submitReview(pull.data, {
          event, body, comments,
          sent: item => {
            if (this.draftKey() !== key) { this.dropDraft(key, item); return; }
            if (item === "body") this.summary.set_value("");
            else this.pending = this.pending.filter(entry => entry.id !== item.id);
          },
        });
        if (this.pull === pull) {
          state.open = false;
          this.reviewUi.preview = false;
          this.note = { text: result?.warning ?? EVENTS[event].done, error: Boolean(result?.warning) };
          this.loadPull(cx);
        }
      } catch (error) {
        if (this.pull === pull) state.error = `${EVENTS[event].label}失敗：${errorText(error)}`;
      } finally {
        state.busy = null;
        if (this.draftKey() === key) this.saveDrafts();
        cx.notify();
      }
    });
    cx.notify();
  }

  // ------------------------------------------------------------ settings

  openSettings(cx, form) {
    if (this.view !== "settings") this.back = this.view;
    this.view = "settings";
    if (form) this.openForm(form.provider ?? null, form.detected ?? null, cx, form.mode);
    cx.notify();
  }

  closeSettings(cx) {
    if (this.form?.busy) return;
    this.closeForm(cx);
    // Changed providers can point the open PR elsewhere or give it another token.
    if (this.providersChanged && this.pull) {
      if (this.target().key === this.pull.key) this.pull.match = this.target().match;
      else this.closePull();
    }
    this.view = this.back === "detail" && this.pull ? "detail" : "list";
    if (this.view === "list") this.loadList(cx, true);
    else if (this.providersChanged) this.loadPull(cx);
    this.providersChanged = false;
    cx.notify();
  }

  openForm(provider, detected, cx, mode) {
    this.form?.release();
    this.form = new ProviderForm({ provider, detected, mode });
    if (this.form.mode === "item") this.searchKeychain(cx);
    cx.notify();
  }

  /** Lists Keychain items that may hold a token for the form's URL and other host names. */
  searchKeychain(cx) {
    const form = this.form;
    if (!form || form.busy) return;
    const base = parseBaseUrl(normalizeUrl(form.url.value()));
    const hosts = [base?.host, ...form.aliases.value().split(/[\s,，]+/)].filter(Boolean);
    const port = base ? Number(base.port || (base.scheme === "http" ? 80 : 443)) : null;
    form.busy = "search";
    form.searchError = null;
    cx.spawn(async cx => {
      try {
        form.found = await keychainSearch(hosts, port);
      } catch (error) {
        form.found = [];
        form.searchError = errorText(error);
      } finally {
        form.busy = null;
        cx.notify();
      }
    });
    cx.notify();
  }

  closeForm(cx) {
    if (this.form?.busy) return false;
    this.form?.release();
    this.form = null;
    cx.notify();
    return true;
  }

  storeProviders(list) {
    this.providers = list;
    this.providersChanged = true;
    localStorage.setItem(PROVIDERS_KEY, JSON.stringify(list));
    this.forget();
    this.list = null;
  }

  saveForm(cx) {
    const form = this.form;
    if (!form || form.busy) return;
    const provider = form.check();
    if (!provider) { cx.notify(); return; }
    // Saving a URL that already has a provider updates that one: Keychain items are per URL.
    const original = (form.original?.builtIn ? null : form.original) ?? this.providers.find(item => item.url === provider.url) ?? null;
    provider.id = original?.id ?? `provider-${newId()}`;
    const typed = form.typedToken();
    form.busy = "save";
    cx.spawn(async cx => {
      try {
        if (provider.tokenIn === "keychain-item") {
          // The picked item is the token now: a typed one kept for this provider goes.
          if (original?.tokenIn === "keychain") await keychainDelete(original.url);
        } else if (keychainAvailable()) {
          // The token goes to the Keychain only; the record keeps where it is, not what it is.
          const hadKeychain = original?.tokenIn === "keychain";
          provider.token = "";
          provider.tokenIn = null;
          if (form.clearToken) {
            if (original) await keychainDelete(original.url);
            await keychainDelete(provider.url);
          } else if (typed) {
            await keychainWrite(provider.url, typed);
            provider.tokenIn = "keychain";
            if (hadKeychain && original.url !== provider.url) await keychainDelete(original.url);
          } else if (hadKeychain || original?.token) {
            const kept = hadKeychain ? await keychainRead(original.url) : original.token;
            if (kept) {
              if (!hadKeychain || original.url !== provider.url) await keychainWrite(provider.url, kept);
              if (hadKeychain && original.url !== provider.url) await keychainDelete(original.url);
              provider.tokenIn = "keychain";
            }
          }
        } else {
          if (form.clearToken) provider.token = "";
          else if (!typed && original?.token) provider.token = original.token;
          provider.tokenIn = provider.token ? "settings" : null;
        }
        if (this.form !== form) return;
        const index = this.providers.findIndex(item => item.id === original?.id);
        const others = this.providers.filter(item => item.id !== original?.id && item.url !== provider.url);
        this.storeProviders(index >= 0 ? [...others.slice(0, index), provider, ...others.slice(index)] : [...others, provider]);
        form.busy = null;
        this.closeForm(cx);
        const where = provider.tokenIn === "keychain" ? "，權杖已存入鑰匙圈"
          : provider.tokenIn === "keychain-item" ? `，權杖讀取自${describeKeychainItem(provider.keychainItem)}` : "";
        this.note = { text: `已儲存 ${KINDS[provider.kind].label} · ${provider.url}${where}` };
      } catch (error) {
        form.busy = null;
        form.error = `儲存失敗：${errorText(error)}`;
      }
      cx.notify();
    });
    cx.notify();
  }

  deleteProvider(cx) {
    const form = this.form;
    if (!form?.original || form.busy) return;
    const original = form.original;
    form.busy = "delete";
    cx.spawn(async cx => {
      try {
        if (original.tokenIn === "keychain") await keychainDelete(original.url);
      } catch (error) {
        // Left in the Keychain, the token would still be found: keep the provider so it can be retried.
        form.busy = null;
        form.error = `刪除失敗：${errorText(error)}`;
        cx.notify();
        return;
      }
      form.busy = null;
      this.storeProviders(this.providers.filter(item => item.id !== original.id));
      this.closeForm(cx);
      this.note = { text: `已刪除 ${original.url}${original.tokenIn === "keychain" ? "，並移除鑰匙圈中的權杖" : ""}` };
      cx.notify();
    });
    cx.notify();
  }

  testForm(cx) {
    const form = this.form;
    if (!form || form.busy) return;
    const provider = form.check();
    if (!provider) { cx.notify(); return; }
    const typed = form.typedToken();
    form.busy = "test";
    form.result = null;
    cx.spawn(async cx => {
      try {
        // What would be used after saving: the typed token, else what auth() finds.
        const lookup = { ...provider, token: form.clearToken ? "" : provider.token };
        const auth = typed && !form.clearToken ? { token: typed, source: "form" }
          : await this.auth(lookup, { cache: false, keychain: !form.clearToken });
        const cli = cliName(provider.kind);
        if (auth?.error) throw new Error(auth.error);
        if (!auth?.token) throw new Error(cli ? `請輸入存取權杖，或先用 ${cli} 登入` : "請輸入存取權杖");
        const login = await createClient({ kind: provider.kind, url: provider.url, token: auth.token, path: "-/-" }).me();
        // Half-width spaces only next to Latin text, as elsewhere in the layout.
        const label = SOURCES[auth.source], pad = (text, edge) => (edge.test(text) ? " " : "");
        const via = auth.source === "form" ? "" : `（使用${pad(label, /^[A-Za-z0-9]/)}${label}${pad(label, /[A-Za-z0-9]$/)}中的權杖）`;
        form.result = { text: `連線成功：@${login}${via}` };
      } catch (error) {
        form.result = { text: `連線失敗：${errorText(error)}`, error: true };
      } finally {
        form.busy = null;
        cx.notify();
      }
    });
    cx.notify();
  }

  detectedProvider(target) {
    const parsed = target.parsed;
    if (!parsed) return null;
    const web = /^https?$/.test(parsed.scheme);
    const isHostName = parsed.host.includes(".") || parsed.host === "localhost" || parsed.host.startsWith("[");
    const url = web ? `${parsed.scheme}://${parsed.host}${parsed.port ? `:${parsed.port}` : ""}` : isHostName ? `https://${parsed.host}` : "";
    return { kind: guessKind(parsed.host), url, aliases: !web && !isHostName ? [parsed.host] : [] };
  }

  tokenForm(target) {
    const provider = target.match?.provider;
    if (!provider) return { detected: this.detectedProvider(target) };
    return provider.builtIn ? { detected: { kind: provider.kind, url: provider.url, aliases: [] } } : { provider };
  }

  // ------------------------------------------------------------ keys

  escape(cx) {
    if (this.composer && !this.composer.busy && !this.composerDirty()) return this.closeComposer(cx);
    if (this.remoteMenu) { this.remoteMenu = false; cx.notify(); return true; }
    if (this.view === "settings") {
      if (this.form) return this.closeForm(cx);
      this.closeSettings(cx);
      return true;
    }
    if (this.view === "detail" && this.pull?.tab === "files" && this.pull.file !== null && !this.composer) {
      this.showFile(null, cx);
      return true;
    }
    return false;
  }

  // ------------------------------------------------------------ rendering

  render(t) {
    const target = this.target();
    const body = this.view === "settings" ? this.renderSettings(t, target)
      : this.view === "detail" && this.pull ? this.renderDetail(t)
        : this.renderList(t, target);
    return v_flex().flex_1().min_h(0).overflow_hidden().text_size(12).child(body);
  }

  noteLine(t) {
    return div().id("pr-note").flex_none().max_h(60).overflow_y_scroll().px(10).py(4).text_size(11)
      .text_color(this.note?.error ? t.ansi1 : t.muted).child(this.note?.text ?? "");
  }

  message(t, text, action) {
    return v_flex().p(12).gap(8).items_start()
      .child(div().text_color(t.dim).child(text))
      .when(Boolean(action), el => el.child(action));
  }

  repoBar(t, target) {
    const kind = target.match?.provider.kind;
    const name = target.match?.path ?? target.parsed?.path ?? target.remote?.url ?? "PR 審查";
    const remotes = this.repo?.remotes ?? [];
    return v_flex().flex_none().border_b(1).border_color(t.border)
      .child(h_flex().h(34).px(8).gap(6).items_center().text_size(11.5)
        .when(Boolean(kind), el => el.child(chip(t, KINDS[kind]?.label ?? "", t.accent)))
        .child(div().flex_1().min_w(0).truncate().font_medium().tooltip(target.remote?.url ?? name).child(name))
        .when(remotes.length > 1, el => el.child(prButton(t, "pr-remote", `${this.repo.remote} ▾`, true,
          cx => { this.remoteMenu = !this.remoteMenu; cx.notify(); }, { hint: "切換要查詢 PR 的遠端", selected: this.remoteMenu })))
        .child(prButton(t, "pr-open-settings", "設定", true, cx => this.openSettings(cx), { hint: "Git Provider 設定" }))
        .when(target.state === "ready", el => el.child(prButton(t, "pr-reload", this.list?.loading ? "載入中…" : "重新整理",
          !this.list?.loading, cx => this.loadList(cx, true), { hint: "重新讀取 PR 清單" }))))
      .when(this.remoteMenu, el => el.child(v_flex().id("pr-remote-menu").mx(8).mb(6).p(4).gap(2).rounded(6).bg(t.raised).max_h(140).overflow_y_scroll()
        .children(remotes.map(remote => h_flex().id(`pr-remote-${remote.name}`).h(26).px(6).gap(8).items_center().rounded(5).cursor_pointer()
          .when(remote.name === this.repo.remote, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
          .on_click((_e, cx) => this.chooseRemote(remote.name, cx))
          .child(div().flex_none().font_medium().child(remote.name))
          .child(div().flex_1().min_w(0).truncate().text_size(10.5).text_color(t.muted).tooltip(remote.url).child(remote.url))))));
  }

  renderList(t, target) {
    const list = this.list?.key === target.key ? this.list : null;
    const root = v_flex().flex_1().min_h(0).child(this.repoBar(t, target));
    if (target.state === "unconfigured") {
      return root.child(this.message(t, `尚未設定 ${target.parsed.host} 的 Git Provider。設定類型與存取權杖後，就能在這裡審查 PR。`,
        prButton(t, "pr-setup", "設定 Git Provider", true, cx => this.openSettings(cx, { detected: this.detectedProvider(target) }), { primary: true })))
        .when(Boolean(this.note), el => el.child(this.noteLine(t)));
    }
    if (target.state !== "ready") return root.child(this.message(t, target.text));
    const query = this.filter.value().trim().toLowerCase();
    const branch = this.branch;
    const items = (list?.items ?? [])
      .filter(item => !query || [`${item.number}`, item.title, item.author, item.head.ref, item.base.ref].some(text => String(text).toLowerCase().includes(query)))
      .sort((a, b) => Number(b.head.ref === branch) - Number(a.head.ref === branch));
    const { sign } = KINDS[target.match.provider.kind];
    const noToken = Boolean(list && !list.loading && !list.auth?.token);
    const tokenProblem = list?.auth?.error ? `無法讀取鑰匙圈項目：${list.auth.error}` : "找不到存取權杖：只能讀取公開資料，無法送出審查。";
    return root
      .when(noToken, el => el.child(v_flex().flex_none().mx(8).mt(6).px(8).py(6).gap(6).rounded(6).border_1().border_color(t.border).bg(t.background).text_size(11)
        .child(div().text_color(t.blocked).child(tokenProblem))
        .child(h_flex().gap(5).justify_end()
          .when(keychainAvailable(), el => el.child(prButton(t, "pr-token-keychain", "從鑰匙圈選擇", true,
            cx => this.openSettings(cx, { ...this.tokenForm(target), mode: "item" }))))
          .child(prButton(t, "pr-token-input", "輸入權杖", true,
            cx => this.openSettings(cx, { ...this.tokenForm(target), mode: "input" }), { primary: true })))))
      .child(div().flex_none().px(8).pt(7).pb(5)
        .child(Input.new(this.filter).h(28).px(7).rounded(5).border_1().border_color(t.border).bg(t.background)
          .text_color(t.foreground).text_size(12).accessibility_label("篩選 PR")))
      .when(Boolean(list?.error), el => el.child(div().flex_none().px(10).py(4).text_size(11).text_color(t.ansi1).child(list.error)))
      .when(!items.length && !list?.error, el => el.child(div().px(10).py(6).text_color(t.dim)
        .child(list?.loading || !list ? "載入 PR 中…" : query ? "沒有符合篩選的 PR" : "沒有開啟中的 PR")))
      .when(items.length > 0, el => el.child(scrollArea(`pr-list-${target.key}`, v_flex().p(5).gap(2)
        .children(items.map(item => {
          const current = Boolean(branch) && item.head.ref === branch;
          return v_flex().id(`pr-item-${item.number}`).px(7).py(6).gap(3).rounded(6).cursor_pointer()
            .hover(s => s.bg(t.hover)).when(current, el => el.bg(t.selected))
            .accessibility_label(`${sign}${item.number} ${item.title}`)
            .on_click((_e, cx) => this.openPull(item.number, cx))
            .child(h_flex().gap(6).items_center().min_w(0)
              .child(div().flex_none().text_size(11).text_color(t.muted).child(`${sign}${item.number}`))
              .child(div().flex_1().min_w(0).truncate().font_medium().tooltip(item.title).child(item.title || "（無標題）")))
            .child(h_flex().gap(5).items_center().min_w(0).text_size(10.5).text_color(t.muted)
              .when(current, el => el.child(chip(t, "目前分支", t.accent)))
              .when(item.draft, el => el.child(chip(t, "草稿", t.dim)))
              .child(div().flex_1().min_w(0).truncate().tooltip(`${item.head.ref} → ${item.base.ref}`)
                .child(`${item.author} · ${item.head.ref} → ${item.base.ref}${item.updated ? ` · ${ago(item.updated)}` : ""}`)));
        })))))
      .when(Boolean(this.note), el => el.child(this.noteLine(t)));
  }

  renderDetail(t) {
    const pull = this.pull, data = pull.data;
    const { sign, term } = KINDS[pull.match.provider.kind];
    const header = h_flex().flex_none().px(8).py(6).gap(6).items_start().border_b(1).border_color(t.border)
      .child(prButton(t, "pr-back", "‹ 返回", !this.submitState.busy && !this.composer?.busy, cx => {
        this.closePull();
        this.view = "list";
        this.loadList(cx);
      }, { hint: `返回 ${term} 清單` }))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().font_semibold().text_size(12.5).child(data?.title || `${term} ${sign}${pull.number}`))
        .child(div().min_w(0).truncate().text_size(10.5).text_color(t.muted)
          .child(data ? `${sign}${data.number} · ${data.author} · ${data.head.ref} → ${data.base.ref}` : `${sign}${pull.number}`))
        .when(Boolean(data), el => el.child(this.statusChips(t, pull))))
      .child(prButton(t, "pr-detail-reload", pull.loading ? "載入中…" : "重新整理", !pull.loading, cx => this.loadPull(cx)))
      .when(Boolean(data?.url && /^https?:\/\//.test(data.url)), el => el.child(prButton(t, "pr-open-web", "開啟", true,
        cx => cx.open_url(data.url), { hint: "在瀏覽器開啟" })));
    const root = v_flex().flex_1().min_h(0).child(header);
    if (!data) {
      return root.child(this.message(t, pull.error ? `無法載入 ${term}。${pull.error}` : `載入 ${term} 中…`,
        pull.error ? prButton(t, "pr-detail-retry", "重試", true, cx => this.loadPull(cx)) : null));
    }
    const tab = (id, label) => {
      const active = pull.tab === id;
      return prButton(t, `pr-tab-${id}`, label, true, cx => {
        if (id === "files" && pull.tab === "files") this.showFile(null, cx);
        pull.tab = id;
        cx.notify();
      }, { selected: active });
    };
    const threadsCount = pull.threads?.length ?? 0;
    return root
      .child(h_flex().h(34).flex_none().px(8).gap(5).items_center().border_b(1).border_color(t.border)
        .child(tab("overview", "概要"))
        .child(tab("files", `檔案 ${pull.files.length}`))
        .child(div().flex_1())
        .when(threadsCount > 0, el => el.child(div().text_size(10.5).text_color(t.muted).child(`${threadsCount} 段討論`))))
      .when(Boolean(pull.error || pull.warning), el => el.child(div().flex_none().px(10).py(4).text_size(11).text_color(t.ansi1)
        .child(pull.error ? `重新載入失敗：${pull.error}` : pull.warning)))
      .child(pull.tab === "overview" ? this.overview(t, pull)
        : pull.file === null ? this.fileList(t, pull) : this.fileView(t, pull, pull.files[pull.file]))
      .when(Boolean(this.note), el => el.child(this.noteLine(t)))
      .child(this.submitPanel(t, pull));
  }

  overview(t, pull) {
    const data = pull.data;
    const threads = pull.threads ?? [];
    // Each thread sits under the review it was opened in, like the provider's own conversation page;
    // threads with no such review (GitLab, or a review not listed) stand on their own by date.
    const reviews = new Set((pull.timeline ?? []).filter(event => event.kind === "review" && event.review != null).map(event => event.review));
    const byReview = new Map(), alone = [];
    for (const thread of threads) {
      if (thread.review != null && reviews.has(thread.review)) {
        if (!byReview.has(thread.review)) byReview.set(thread.review, []);
        byReview.get(thread.review).push(thread);
      } else alone.push({ kind: "thread", id: `t-${thread.id}`, thread, created: thread.comments[0]?.created ?? null });
    }
    const events = [...(pull.timeline ?? []), ...alone]
      .map(event => event.kind === "review" ? { ...event, threads: byReview.get(event.review) ?? [] } : event)
      // A comment-only review with nothing to show (GitHub files each reply as one) is noise.
      .filter(event => !(event.kind === "review" && event.state === "COMMENTED" && !event.body?.trim() && !event.threads.length))
      .sort((a, b) => String(a.created ?? "").localeCompare(String(b.created ?? "")));
    const section = (title, content) => v_flex().gap(6)
      .child(div().text_size(11).font_medium().text_color(t.muted).child(title))
      .child(content);
    return scrollArea(`pr-overview-${pull.key}-${pull.number}`, v_flex().p(10).gap(12)
      .child(section("說明", markdown(t, `pr-body-${pull.key}-${data.number}`, data.body, "沒有說明")))
      .child(section(events.length ? `對話 · ${events.length}` : "對話", events.length
        ? v_flex().gap(7).children(events.map(event => event.kind === "thread"
          ? this.threadCard(t, pull, this.fileOf(pull, event.thread), event.thread, this.repliesOf(event.thread), { overview: true })
          : this.eventCard(t, pull, event)))
        : div().text_size(11.5).text_color(t.dim).child("還沒有審查或留言"))));
  }

  /** The PR's state, each reviewer's latest verdict and the open discussions, for the title. */
  statusChips(t, pull) {
    const data = pull.data;
    const latest = new Map();
    const events = [...(pull.timeline ?? [])].sort((a, b) => String(a.created ?? "").localeCompare(String(b.created ?? "")));
    for (const event of events) {
      if (event.kind === "review" && !event.dismissed && (event.state === "APPROVED" || event.state === "CHANGES_REQUESTED" || event.state === "DISMISSED")) {
        latest.set(event.author, event.state);
      }
    }
    const open = (pull.threads ?? []).filter(thread => !thread.resolved).length;
    const [stateLabel, stateColor] = PULL_STATES[data.state] ?? [data.state, "muted"];
    return h_flex().pt(3).gap(4).flex_wrap().items_center()
      .child(chip(t, stateLabel, t[stateColor] ?? t.muted))
      .when(data.draft, el => el.child(chip(t, "草稿", t.dim)))
      .children([...latest].filter(([, state]) => state !== "DISMISSED").map(([author, state]) => {
        const [label, color] = REVIEW_STATES[state];
        return chip(t, `${author} ${label}`, t[color]);
      }))
      .when(open > 0, el => el.child(chip(t, `${open} 段討論未解決`, t.blocked)));
  }

  fileOf(pull, thread) {
    return pull.files?.find(file => file.path === thread.path) ?? null;
  }

  repliesOf(thread) {
    return this.pending.filter(item => item.threadId === thread.id && item.replyTo);
  }

  eventCard(t, pull, event) {
    const state = event.kind === "review" ? REVIEW_STATES[event.state] : null;
    const threads = event.threads ?? [];
    const open = threads.filter(thread => !thread.resolved).length;
    const ref = event.kind === "comment" ? { id: event.id, where: "timeline" } : null;
    const editing = Boolean(ref && this.composer?.editComment?.where === "timeline" && this.composer.editComment.id === event.id);
    return v_flex().gap(6).px(8).py(7).rounded(6).border_1().border_color(t.border)
      .child(h_flex().gap(6).items_center().text_size(11)
        .child(div().font_medium().child(event.author))
        .when(Boolean(state), el => el.child(chip(t, `${state[0]}${event.dismissed ? " · 已失效" : ""}`, event.dismissed ? t.dim : t[state[1]])))
        .when(threads.length > 0, el => el.child(open
          ? chip(t, `${open} 段未解決`, t.blocked)
          : chip(t, threads.length > 1 ? `${threads.length} 段討論都已解決` : "討論已解決", t.ansi2)))
        .child(div().flex_1())
        .child(div().text_color(t.muted).child(ago(event.created)))
        .when(Boolean(ref) && !editing, el => el.child(this.commentActions(t, pull, ref, event) ?? div())))
      .when(editing, el => el.child(this.composerCard(t, pull, "編輯留言", true)))
      .when(!editing && Boolean(event.body?.trim()), el => el.child(markdown(t, `pr-event-${pull.number}-${event.id}`, event.body)))
      .children(threads.map(thread => this.threadCard(t, pull, this.fileOf(pull, thread), thread, this.repliesOf(thread), { overview: true })));
  }

  fileCounts(pull, file) {
    const threads = (pull.threads ?? []).filter(thread => thread.path === file.path).length;
    const pending = this.pending.filter(item => item.path === file.path).length;
    return { threads, pending };
  }

  fileList(t, pull) {
    return scrollArea(`pr-files-${pull.key}-${pull.number}`, v_flex().p(5).gap(2)
      .child(div().px(5).pb(3).text_size(10.5).text_color(t.dim).child("點選檔案檢視差異；在差異中點選任一行即可留言。"))
      .when(!pull.files.length, el => el.child(div().px(5).text_color(t.dim).child("沒有變更的檔案")))
      .children(pull.files.map((file, index) => {
        const [glyph, color] = STATUS[file.status] ?? STATUS.modified;
        const { threads, pending } = this.fileCounts(pull, file);
        const name = file.status === "renamed" && file.oldPath !== file.path ? `${file.oldPath} → ${file.path}` : file.path;
        return h_flex().id(`pr-file-${index}`).h(28).px(6).gap(7).items_center().rounded(6).cursor_pointer()
          .hover(s => s.bg(t.hover)).tooltip(name).accessibility_label(`檢視 ${file.path} 的差異`)
          .on_click((_e, cx) => this.showFile(index, cx))
          .child(div().w(12).flex_none().text_size(11).text_color(t[color]).child(glyph))
          .child(div().flex_1().min_w(0).truncate().child(name))
          .when(threads + pending > 0, el => el.child(div().flex_none().text_size(10).text_color(pending ? t.accent : t.muted)
            .child(pending ? `留言 ${threads}＋${pending}` : `留言 ${threads}`)))
          .when(file.add > 0, el => el.child(div().flex_none().text_size(10).text_color(t.ansi2).child(`+${file.add}`)))
          .when(file.del > 0, el => el.child(div().flex_none().text_size(10).text_color(t.ansi1).child(`−${file.del}`)));
      })));
  }

  fileView(t, pull, file) {
    const index = pull.file, total = pull.files.length;
    const view = file.view ??= diffRows(file.lines ?? []);
    const { rows } = view;
    const threads = (pull.threads ?? []).filter(thread => thread.path === file.path);
    // A thread goes beside its line once that line is known in the current version; whether it
    // still matters is its resolved state, not a later push.
    const away = thread => this.threadPlace(pull, thread).away;
    const { byRow, loose } = placeThreads(rows, threads.filter(thread => !away(thread)));
    loose.push(...threads.filter(away));
    const pendingByRow = new Map(), pendingReplies = new Map(), pendingLoose = [];
    for (const item of this.pending.filter(entry => entry.path === file.path)) {
      if (item.threadId && item.replyTo) {
        if (!pendingReplies.has(item.threadId)) pendingReplies.set(item.threadId, []);
        pendingReplies.get(item.threadId).push(item);
        continue;
      }
      // A comment not yet moved to this version would sit beside other code: keep it apart.
      const row = this.stale(item) ? -1 : findRow(rows, item.anchor);
      if (row < 0) { pendingLoose.push(item); continue; }
      if (!pendingByRow.has(row)) pendingByRow.set(row, []);
      pendingByRow.get(row).push(item);
    }
    const composer = this.composer;
    // A new comment's box goes under its line; a reply's or an edit's sits inside its thread instead.
    const composerRow = composer && composer.path === file.path && !composer.threadId && !composer.editId && !composer.editComment ? findRow(rows, composer.anchor) : -1;
    const { font_family: font } = settings();
    const digits = Math.max(3, String(rows.reduce((max, row) => Math.max(max, row.new ?? row.old ?? 0), 0)).length);
    const gutter = Math.ceil(digits * DIFF_SIZE * 0.62) + 2;
    const children = [];
    let composerAt = -1, threadAt = -1;
    const addComposer = label => { composerAt = children.length; children.push(this.composerCard(t, pull, label)); };
    // A thread card holds its own reply composer: reveal the card then.
    const addThread = (thread, inDiff = false) => {
      if (composer?.threadId === thread.id || (composer?.editComment?.where === "thread" && thread.comments.some(c => c.id === composer.editComment.id))) composerAt = children.length;
      if (this.revealing === thread.id) threadAt = children.length;
      children.push(this.threadCard(t, pull, file, thread, pendingReplies.get(thread.id) ?? [], { inDiff }));
    };
    if (loose.length || pendingLoose.length) {
      children.push(div().px(8).pt(8).pb(2).text_size(11).font_medium().text_color(t.muted).child("不在目前差異中的留言"));
      for (const thread of loose) addThread(thread);
      for (const item of pendingLoose) {
        if (composer?.editId === item.id) addComposer("編輯待送出的留言");
        else children.push(this.pendingCard(t, item, this.stale(item)
          ? `原本在${anchorLabel(item.anchor)} · ${item.remapError ?? "正在對應新版本"}` : anchorLabel(item.anchor)));
      }
    }
    if (!file.lines) {
      children.push(div().p(10).text_size(11.5).text_color(t.dim)
        .child(file.note ?? (file.binary ? "二進位檔案 · 沒有文字差異" : file.status === "renamed" ? "只有更名，沒有內容變更" : "沒有文字差異")));
    }
    rows.forEach((row, i) => {
      children.push(this.diffLine(t, file, row, i, gutter, font));
      for (const thread of byRow.get(i) ?? []) addThread(thread, true);
      for (const item of pendingByRow.get(i) ?? []) {
        if (composer?.editId === item.id) addComposer("編輯待送出的留言");
        else children.push(this.pendingCard(t, item));
      }
      if (i === composerRow) addComposer(`新增留言 · ${anchorLabel(composer.anchor)}`);
    });
    if (this.revealing && threadAt >= 0) {
      // Opened from the overview: show that thread, not an open comment box elsewhere.
      this.revealing = null;
      this.reveal = false;
      this.diffScroll.scroll_to_item(threadAt);
    } else if (this.reveal && composerAt >= 0) {
      this.reveal = false;
      this.diffScroll.scroll_to_item(composerAt);
    }
    if (view.limited) children.push(div().px(10).py(6).text_size(11).text_color(t.dim).child("差異太長，僅顯示前 2,500 行"));
    const [glyph, color] = STATUS[file.status] ?? STATUS.modified;
    return v_flex().flex_1().min_h(0)
      .child(h_flex().h(32).flex_none().px(8).gap(5).items_center().border_b(1).border_color(t.border)
        .child(prButton(t, "pr-file-back", "所有檔案", true, cx => this.showFile(null, cx)))
        .child(div().flex_none().text_size(11).text_color(t[color]).child(glyph))
        .child(div().flex_1().min_w(0).truncate().font_medium().tooltip(file.path).child(file.path))
        .child(prButton(t, "pr-file-prev", "‹", index > 0, cx => this.showFile(index - 1, cx), { hint: "上一個檔案" }))
        .child(div().flex_none().text_size(10.5).text_color(t.muted).child(`${index + 1}/${total}`))
        .child(prButton(t, "pr-file-next", "›", index < total - 1, cx => this.showFile(index + 1, cx), { hint: "下一個檔案" })))
      .child(scrollArea(`pr-diff-${pull.key}-${pull.number}-${file.path}`, [...children, div().h(12).flex_none()], this.diffScroll));
  }

  diffLine(t, file, row, i, gutter, font) {
    const anchor = rowAnchor(row);
    return this.codeRow(t, row, gutter, font).id(`pr-line-${i}`)
      .when(Boolean(anchor), el => el.cursor_pointer().hover(s => s.bg(t.hover)).accessibility_label(`在${anchorLabel(anchor)}留言`)
        .on_click((_e, cx) => this.toggleComposerAt(file, anchor, cx)));
  }

  /** One diff row: line number, +/− and the code, on the row's colour. */
  codeRow(t, row, gutter, font) {
    const background = row.kind === "+" ? `${t.ansi2}40` : row.kind === "-" ? `${t.ansi1}40` : row.kind === "@" ? t.raised : null;
    const number = row.kind === "-" ? row.old : row.new;
    return h_flex().w_full().min_h(18).items_start().gap(5).px(4).py(1)
      .font_family(font ?? "JetBrains Mono").text_size(DIFF_SIZE).line_height("16px")
      .when(Boolean(background), el => el.bg(background))
      .child(div().w(gutter).flex_none().text_right().text_color(t.dim).child(number === undefined ? "" : String(number)))
      .child(div().w(9).flex_none().text_center().font_semibold().text_color(row.kind === "+" ? t.ansi2 : row.kind === "-" ? t.ansi1 : t.dim)
        .child(row.kind === "+" || row.kind === "-" ? row.kind : ""))
      .child(div().flex_1().min_w(0).text_color(row.kind === "@" || row.kind === "" ? t.dim : t.foreground).child(row.text || " "));
  }

  /**
   * The code a thread points at, for where the thread does not sit under its line: the hunk the
   * provider kept with the comment, or else the rows above the line in the current diff.
   */
  threadCode(t, pull, file, thread) {
    if (!thread.anchor) return null;
    let rows = hunkSnippet(thread.hunk);
    if (!rows.length && file?.lines && !this.threadPlace(pull, thread).away) {
      const view = file.view ??= diffRows(file.lines);
      rows = rowsEndingAt(view.rows, findRow(view.rows, thread.anchor));
    }
    if (!rows.length) return null;
    const { font_family: font } = settings();
    const digits = Math.max(3, String(rows.reduce((max, row) => Math.max(max, row.new ?? row.old ?? 0), 0)).length);
    const gutter = Math.ceil(digits * DIFF_SIZE * 0.62) + 2;
    return v_flex().border_b(1).border_color(t.border).children(rows.map(row => this.codeRow(t, row, gutter, font)));
  }

  /**
   * One discussion: a header, the opening comment, then its replies indented beneath it.
   * A resolved one folds to its header until opened; that, not a later push, is what ends a discussion.
   */
  threadCard(t, pull, file, thread, replies, { inDiff = false, overview = false } = {}) {
    const composer = this.composer;
    const replying = composer?.threadId === thread.id && !composer.editId;
    const client = pull.client, canReply = Boolean(client?.canReply);
    // Without a reply API, a new comment on the same line is the closest thing, and only on a line that is still in the diff.
    const sameLine = !canReply && Boolean(thread.anchor) && inDiff;
    const why = client?.replyNote ?? "這個 Provider 無法回覆討論";
    const hint = canReply ? "回覆這段討論"
      : sameLine ? `${why}，會在同一行另開一段留言`
      : overview && thread.anchor ? `${why}；請按「檢視差異」在這一行留言`
      : thread.anchor ? `${why}；這一行已不在目前的差異中，請到網頁上回覆` : "這個 Provider 無法回覆整個檔案的留言";
    const editingHere = composer?.editComment?.where === "thread" && thread.comments.some(c => c.id === composer.editComment.id);
    const folded = thread.resolved && !pull.expanded?.has(thread.id) && !replying && !replies.length && !editingHere;
    const busy = pull.resolving === thread.id;
    const canResolve = Boolean(client?.resolve && thread.canResolve) && !pull.resolving;
    const [first, ...rest] = thread.comments;
    const comment = (c, reply) => {
      const ref = { id: c.id, where: "thread" };
      const editing = composer?.editComment?.where === "thread" && composer.editComment.id === c.id;
      return v_flex().px(8).py(reply ? 5 : 7).gap(3)
        .child(h_flex().gap(6).items_center().text_size(11)
          .child(div().font_medium().child(c.author))
          .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(ago(c.created)))
          .when(!editing, el => el.child(this.commentActions(t, pull, ref, c, { path: thread.path, oldPath: file?.oldPath ?? thread.path, anchor: thread.anchor }) ?? div())))
        .child(editing ? this.composerCard(t, pull, "編輯留言", true) : markdown(t, `pr-comment-${thread.id}-${c.id}`, c.body));
    };
    const place = this.threadPlace(pull, thread).label;
    const where = overview ? `${thread.path} · ${place}` : place;
    const inFiles = overview && pull.files?.some(entry => entry.path === thread.path);
    const header = h_flex().id(`pr-thread-head-${thread.id}`).px(8).py(4).gap(5).items_center().bg(t.raised)
      .when(!folded, el => el.border_b(1).border_color(t.border)).text_size(10.5).text_color(t.muted)
      .child(div().flex_none().font_medium().child("討論"))
      .child(div().flex_1().min_w(0).truncate().tooltip(where).child(where))
      .when(thread.resolved, el => el.child(chip(t, "已解決", t.ansi2)))
      .when(rest.length > 0, el => el.child(div().flex_none().child(`${rest.length} 則回覆`)))
      .when(thread.resolved, el => el.cursor_pointer().hover(s => s.bg(t.hover))
        .accessibility_label(folded ? "展開已解決的討論" : "收合已解決的討論")
        .on_click((_e, cx) => this.toggleThread(thread, cx))
        .child(div().flex_none().text_color(t.foreground).child(folded ? "展開" : "收合")));
    const card = v_flex().when(!overview, el => el.mx(6).my(7)).rounded(6).border_1().border_color(t.border).bg(t.surface).overflow_hidden().child(header);
    if (folded) return card;
    // Beside its line the code is right above; elsewhere show what the comment points at.
    const code = overview || !inDiff ? this.threadCode(t, pull, file, thread) : null;
    return card
      .when(Boolean(code), el => el.child(code))
      .when(Boolean(first), el => el.child(comment(first, false)))
      .when(rest.length + replies.length > 0, el => el.child(v_flex().ml(12).mr(8).mb(7).border_l(2).border_color(t.border)
        .children(rest.map(c => comment(c, true)))
        .children(replies.map(item => composer?.editId === item.id
          ? this.composerCard(t, pull, "編輯待送出的回覆")
          : this.pendingCard(t, item, null, true)))))
      .when(replying, el => el.child(this.composerCard(t, pull, `回覆 ${thread.comments[0]?.author ?? ""}`.trim())))
      .when(!replying, el => el.child(h_flex().px(8).py(5).gap(5).border_t(1).border_color(t.border)
        .child(prButton(t, `pr-reply-${thread.id}`, canReply ? "回覆" : "在這行留言",
          !composer?.busy && (canReply || sameLine), cx => this.answer(file, thread, cx), { hint }))
        .when(overview, el => el.child(prButton(t, `pr-thread-show-${thread.id}`, "檢視差異", inFiles, cx => this.showThread(thread, cx),
          { hint: inFiles ? "在檔案差異中顯示這段討論" : "這個檔案已不在 PR 的差異中" })))
        .child(div().flex_1())
        .child(prButton(t, `pr-resolve-${thread.id}`, busy ? "處理中…" : thread.resolved ? "重新開啟對話" : "解決對話",
          canResolve, cx => this.resolveThread(thread, !thread.resolved, cx),
          { hint: canResolve || busy ? (thread.resolved ? "把這段討論標回未解決" : "把這段討論標為已解決並收合")
            : thread.resolveNote ?? (client?.resolve ? "無法變更這段對話的狀態" : "這個 Provider 不支援解決對話") }))));
  }

  /** Replies to a thread, or (with no reply API) opens a new comment on its line. */
  answer(file, thread, cx) {
    const where = { path: thread.path, oldPath: file?.oldPath ?? thread.path, anchor: thread.anchor };
    this.openComposer(this.pull?.client?.canReply
      ? { ...where, threadId: thread.id, replyTo: thread.replyTo, replyAuthor: thread.comments[0]?.author }
      : where, cx);
  }

  pendingCard(t, item, label = null, nested = false) {
    return v_flex().when(!nested, el => el.mx(6).my(5).rounded(6).border_1().border_color(t.accent))
      .when(nested, el => el.border_t(1).border_color(t.border))
      .px(8).py(6).gap(4).bg(t.surface)
      .child(h_flex().gap(5).items_center().text_size(10.5)
        .child(chip(t, "待送出", t.accent))
        .when(this.stale(item), el => el.child(chip(t, "PR 已更新", t.blocked)
          .tooltip(item.remapError ? `無法自動對應：${item.remapError}` : "這則留言是在 PR 更新前加入的，行號可能已改變")))
        .when(!this.stale(item) && Boolean(item.movedFrom), el => el.child(chip(t, "行號已更新", t.muted)
          .tooltip(`PR 更新後，從${anchorLabel(item.movedFrom)}移到${anchorLabel(item.anchor)}`)))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).when(Boolean(label), el => el.tooltip(label)).child(label ?? ""))
        .child(prButton(t, `pr-pending-edit-${item.id}`, "編輯", !this.composer?.busy,
          cx => this.openComposer({ ...item, editId: item.id }, cx)))
        .child(prButton(t, `pr-pending-delete-${item.id}`, "刪除", !this.submitState.busy, cx => this.removePending(item.id, cx), { danger: true })))
      .child(markdown(t, `pr-pending-${item.id}`, item.body));
  }

  composerCard(t, pull, label, bare = false) {
    const composer = this.composer, busy = Boolean(composer.busy);
    const replying = Boolean(composer.threadId);
    if (composer.editComment) {
      return v_flex().when(!bare, el => el.mx(6).my(5)).p(8).gap(6).rounded(6).border_1().border_color(t.accent).bg(t.surface)
        .child(markdownEditor(t, "pr-composer", this.draft, this.composerUi, { label, busy }))
        .when(Boolean(composer.error), el => el.child(div().text_size(11).text_color(t.ansi1).child(composer.error)))
        .child(h_flex().gap(5).justify_end().items_center().flex_wrap()
          .child(prButton(t, "pr-composer-cancel", "取消", !busy, cx => this.closeComposer(cx)))
          .child(prButton(t, "pr-composer-save", composer.busy ?? "儲存變更", !busy && Boolean(pull.client), cx => this.saveEdit(cx),
            { primary: true, hint: "更新伺服器上的這則留言" })));
    }
    return v_flex().mx(6).my(5).p(8).gap(6).rounded(6).border_1().border_color(t.accent).bg(t.surface)
      .child(markdownEditor(t, "pr-composer", this.draft, this.composerUi, { label, busy }))
      .when(Boolean(composer.error), el => el.child(div().text_size(11).text_color(t.ansi1).child(composer.error)))
      .child(h_flex().gap(5).justify_end().items_center().flex_wrap()
        .child(prButton(t, "pr-composer-cancel", "取消", !busy, cx => this.closeComposer(cx)))
        .when(!composer.editId, el => el.child(prButton(t, "pr-composer-now", composer.busy ?? (replying ? "立即回覆" : "立即留言"),
          !busy && Boolean(pull.client), cx => this.postNow(cx), { hint: "不等審查，直接送出這則留言" })))
        .child(prButton(t, "pr-composer-add", composer.editId ? "更新留言" : "加入審查", !busy, cx => this.addPending(cx),
          { primary: true, hint: "先保留，提交審查時一起送出" })));
  }

  stale(item) {
    return isStale(item, this.pull?.data);
  }

  /** Pending items with nowhere to show: their file left the PR, or their thread is gone. */
  orphans(pull) {
    const files = new Set((pull.files ?? []).map(file => file.path));
    const threads = new Set((pull.threads ?? []).map(thread => thread.id));
    return this.pending.filter(item => !files.has(item.path) || (item.threadId && item.replyTo && !threads.has(item.threadId)));
  }

  submitPanel(t, pull) {
    const state = this.submitState, count = this.pending.length, data = pull.data;
    const busy = Boolean(state.busy);
    const orphans = this.orphans(pull), stale = this.pending.filter(item => this.stale(item)).length;
    if (!state.open) {
      return h_flex().flex_none().px(10).py(7).gap(7).items_center().border_t(1).border_color(t.border)
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(orphans.length || stale ? t.blocked : count ? t.accent : t.muted)
          .child(count ? `待送出 ${count} 則留言${orphans.length ? `（${orphans.length} 則不在目前差異中）` : stale ? `（${stale} 則需要確認位置）` : ""}` : "尚無待送出的留言"))
        .child(prButton(t, "pr-review-open", "提交審查…", Boolean(pull.client), cx => {
          state.open = true;
          this.summary.focus();
          cx.notify();
        }, { primary: true }));
    }
    const own = Boolean(pull.client?.selfReviewBlocked && pull.me && data.author && pull.me.toLowerCase() === data.author.toLowerCase());
    const closed = data.state !== "open";
    const action = (event, options = {}) => prButton(t, `pr-submit-${event}`, state.busy === event ? "送出中…" : EVENTS[event].label,
      !busy && Boolean(pull.client) && !(own && event !== "COMMENT") && !(closed && event !== "COMMENT"), cx => this.submitReview(event, cx), options);
    return v_flex().flex_none().px(10).py(8).gap(7).border_t(1).border_color(t.border)
      .child(h_flex().gap(6).items_center()
        .child(div().font_medium().text_size(12).child("提交審查"))
        .child(div().flex_1().min_w(0).truncate().text_size(10.5).text_color(t.muted).child(count ? `連同 ${count} 則待送出的留言` : ""))
        .child(prButton(t, "pr-review-close", "收合", !busy, cx => { state.open = false; this.saveDrafts(); cx.notify(); })))
      .child(markdownEditor(t, "pr-summary", this.summary, this.reviewUi, { busy }))
      .when(stale > 0, el => el.child(div().text_size(10.5).text_color(t.blocked)
        .child(`${stale} 則留言無法自動對應到更新後的 PR，請在檔案的「不在目前差異中的留言」刪除，或在正確的行重新加入。`)))
      .when(orphans.length > 0, el => el.child(v_flex().id("pr-orphans").max_h(120).overflow_y_scroll().gap(3)
        .child(div().text_size(10.5).text_color(t.blocked).child(`${orphans.length} 則待送出的留言已不在目前的差異或討論中，送出可能失敗：`))
        .children(orphans.map(item => h_flex().gap(6).items_center().text_size(10.5)
          .child(div().flex_1().min_w(0).truncate().text_color(t.muted).tooltip(item.body)
            .child(`${item.path} · ${item.threadId && item.replyTo ? "回覆" : anchorLabel(item.anchor)} · ${item.body.replace(/\s+/g, " ")}`))
          .child(prButton(t, `pr-orphan-delete-${item.id}`, "刪除", !busy, cx => this.removePending(item.id, cx), { danger: true }))))))
      .when(own, el => el.child(div().text_size(10.5).text_color(t.muted).child("這是你建立的 PR，只能留言，無法核准或要求變更。")))
      .when(closed, el => el.child(div().text_size(10.5).text_color(t.muted).child("這個 PR 已經關閉或合併，只能留言。")))
      .when(Boolean(state.error), el => el.child(div().id("pr-submit-error").max_h(64).overflow_y_scroll().text_size(11).text_color(t.ansi1).child(state.error)))
      .child(h_flex().gap(6).justify_end().items_center().flex_wrap()
        .child(action("COMMENT", { hint: "只送出留言，不表示核准" }))
        .child(action("REQUEST_CHANGES", { danger: true, hint: "要求作者修改後再合併" }))
        .child(action("APPROVE", { primary: true, hint: "核准這個 PR" })));
  }

  renderSettings(t, target) {
    const configured = this.providers;
    const detected = target.state === "unconfigured" ? this.detectedProvider(target) : null;
    const providerRow = provider => h_flex().id(`pr-provider-${provider.id}`).min_h(34).px(8).py(5).gap(7).items_center().rounded(6)
      .border_1().border_color(t.border)
      .child(chip(t, KINDS[provider.kind].label, t.accent))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().truncate().tooltip(provider.url).child(provider.url))
        .child(div().truncate().text_size(10.5).text_color(t.muted)
          .child([provider.tokenIn === "keychain-item" ? `讀取${describeKeychainItem(provider.keychainItem)}`
            : provider.tokenIn === "keychain" ? "權杖存於鑰匙圈" : provider.token ? "已設定權杖"
            : cliName(provider.kind) ? `未設定權杖，改用 ${cliName(provider.kind)} 登入` : "未設定權杖",
            ...(provider.aliases.length ? [`也對應 ${provider.aliases.join("、")}`] : [])].join(" · "))))
      .child(prButton(t, `pr-provider-edit-${provider.id}`, "編輯", !this.form?.busy, cx => this.openForm(provider, null, cx)));
    const current = target.match ? `${target.remote.name} → ${KINDS[target.match.provider.kind].label} · ${target.match.path}${target.match.provider.builtIn ? "（內建）" : ""}`
      : target.remote ? `${target.remote.name} → ${target.remote.url}（尚未對應）` : target.text ?? "";
    return v_flex().flex_1().min_h(0)
      .child(h_flex().h(34).flex_none().px(8).gap(6).items_center().border_b(1).border_color(t.border)
        .child(prButton(t, "pr-settings-back", "‹ 返回", !this.form?.busy, cx => this.closeSettings(cx)))
        .child(div().flex_1().min_w(0).truncate().font_medium().child("Git Provider 設定")))
      .child(scrollArea("pr-settings", v_flex().p(10).gap(10)
        .child(v_flex().gap(3)
          .child(div().text_size(11).text_color(t.muted).child("目前的儲存庫"))
          .child(div().text_size(11.5).child(current || "沒有偵測到遠端")))
        .when(Boolean(this.form), el => el.child(this.form.render(t, {
          onSave: cx => this.saveForm(cx),
          onCancel: cx => this.closeForm(cx),
          onDelete: cx => this.deleteProvider(cx),
          onTest: cx => this.testForm(cx),
          onSearch: cx => this.searchKeychain(cx),
        })))
        .child(v_flex().gap(5)
          .child(h_flex().gap(6).items_center()
            .child(div().flex_1().text_size(11).text_color(t.muted).child(configured.length ? `已設定 ${configured.length} 個 Provider` : "尚未設定任何 Provider"))
            .when(!this.form, el => el.child(prButton(t, "pr-provider-add", "新增 Provider", true,
              cx => this.openForm(null, detected ?? (target.match?.provider.builtIn ? { kind: target.match.provider.kind, url: target.match.provider.url } : null), cx),
              { primary: !configured.length }))))
          .children(configured.map(providerRow)))
        .child(div().text_size(10.5).text_color(t.dim)
          .child(keychainAvailable()
            ? "github.com、gitlab.com 與 gitea.com 不需設定即可使用。權杖可以手動輸入（存入 macOS 鑰匙圈），或直接讀取鑰匙圈中既有的項目；都沒有設定時，GitHub 與 GitLab 會改用 gh 或 glab 的登入權杖。"
            : "github.com、gitlab.com 與 gitea.com 不需設定即可使用。GitHub 與 GitLab 未設定權杖時，會改用 gh 或 glab 的登入權杖。權杖儲存在 Herdr 設定目錄的模組資料中，只有目前使用者可以讀取。"))))
      .when(Boolean(this.note), el => el.child(this.noteLine(t)));
  }
}

