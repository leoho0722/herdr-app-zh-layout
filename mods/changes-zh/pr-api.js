// REST clients for pull/merge request reviews on GitHub, GitLab and Gitea.
// Every provider answers with the same shapes:
//   pull    { number, title, body, author, head: { ref, sha }, base: { ref, sha }, mergeBase, state, draft, url, updated, diffRefs? }
//           (mergeBase: the commit the diff's old side shows, when the provider says; else null)
//   file    { path, oldPath, status, add, del, lines: string[] | null, binary, note? }
//   thread  { id, path, anchor: { side, line, old?, new? } | null, outdated, resolved, replyTo, comments, sha?, review? }
//           (outdated: the provider says the line is not in the current diff any more;
//            sha: the head the anchor's line numbers belong to, when the provider does not move them itself;
//            whether a thread still matters is `resolved`, never a later push;
//            canResolve: whether this user may resolve or reopen it; resolveNote: why not, when not;
//            review: the id of the review it was opened in, matching that review event's `review`;
//            hunk: the diff text the provider kept with it, ending at the commented line, or null)
//   comment { id, author, body, created, url? }
//   event   { kind: "review" | "comment", author, state?, body, created, review? }
// A posted comment is edited or deleted by { id, where }: "thread" for a comment in a thread,
// "timeline" for one in the PR's conversation.
// Only global fetch is used, so this file runs in Herdr and in Node for tests.

import { apiBase } from "./pr-remote.js";
import { parseUnifiedDiff, countChanges } from "./pr-diff.js";

export const EVENTS = {
  COMMENT: { label: "留言", done: "已送出審查留言" },
  APPROVE: { label: "核准", done: "已核准" },
  REQUEST_CHANGES: { label: "要求變更", done: "已要求變更" },
};

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const enc = encodeURIComponent;
const MAX_PAGES = 30;

function query(params) {
  const entries = Object.entries(params ?? {}).filter(([, value]) => value !== undefined && value !== null);
  return entries.length ? `?${entries.map(([key, value]) => `${enc(key)}=${enc(String(value))}`).join("&")}` : "";
}

function serverMessage(text) {
  let data;
  try { data = JSON.parse(text); } catch { return String(text ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 300); }
  const parts = [];
  const add = value => {
    if (!value) return;
    if (typeof value === "string") parts.push(value);
    else if (Array.isArray(value)) value.forEach(add);
    else if (typeof value === "object") {
      if (value.message || value.code) add(value.message ?? `${value.field ?? ""} ${value.code}`.trim());
      else for (const [key, item] of Object.entries(value)) add(Array.isArray(item) ? `${key} ${item.join(", ")}` : `${key}: ${item}`);
    }
  };
  add(data?.message);
  add(data?.error_description ?? data?.error);
  add(data?.errors);
  return [...new Set(parts)].join("；").slice(0, 600);
}

function statusHint(status) {
  if (status === 401) return "驗證失敗，請確認存取權杖是否正確或已過期";
  if (status === 403) return "權限不足或已達 API 速率上限";
  if (status === 404) return "找不到資源，或權杖沒有這個儲存庫的存取權限";
  if (status === 409) return "目前狀態不允許這項操作";
  if (status === 422) return "伺服器拒絕了這項要求";
  if (status >= 500) return "伺服器發生錯誤，請稍後再試";
  return `HTTP ${status}`;
}

function authHeaders(kind, token) {
  if (!token) return {};
  if (kind === "github") return { Authorization: `Bearer ${token}` };
  if (kind === "gitlab") return { "PRIVATE-TOKEN": token };
  return { Authorization: `token ${token}` };
}

const userName = user => user?.login ?? user?.username ?? user?.name ?? "未知使用者";
const time = value => value || null;

export function createClient({ kind, url, token, path }) {
  const api = apiBase(kind, url);
  if (!api) throw new Error("Provider 網址無效");
  const headers = {
    Accept: kind === "github" ? "application/vnd.github+json" : "application/json",
    "User-Agent": "herdr-zh-pr-review",
    ...(kind === "github" ? { "X-GitHub-Api-Version": "2022-11-28" } : {}),
    ...authHeaders(kind, token),
  };
  const http = async (method, route, { body, params, accept, raw } = {}) => {
    const options = { method, headers: { ...headers, ...(accept ? { Accept: accept } : {}) } };
    if (body !== undefined) {
      options.headers["Content-Type"] = "application/json";
      options.body = JSON.stringify(body);
    }
    let response;
    try {
      response = await fetch(`${/^https?:\/\//.test(route) ? "" : api}${route}${query(params)}`, options);
    } catch (error) {
      throw new ApiError(0, `無法連線至 ${api}：${error?.message ?? error}`);
    }
    const text = await response.text();
    if (!response.ok) {
      const detail = serverMessage(text);
      throw new ApiError(response.status, detail ? `${statusHint(response.status)}（${detail}）` : statusHint(response.status));
    }
    if (raw) return text;
    if (!text) return null;
    try { return JSON.parse(text); } catch { throw new ApiError(response.status, "伺服器回應不是有效的 JSON"); }
  };
  const pages = async (route, params, perPage, pageKey = "per_page") => {
    const items = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const batch = await http("GET", route, { params: { ...params, [pageKey]: perPage, page } });
      const list = Array.isArray(batch) ? batch : [];
      items.push(...list);
      if (list.length < perPage) break;
    }
    return items;
  };
  const make = PROVIDERS[kind];
  if (!make) throw new Error(`不支援的 Provider：${kind}`);
  // Keep the adapter object itself: Gitea sets canReply on it once it knows the server version.
  return Object.assign(make({ http, pages, path, api, authed: Boolean(token) }), { kind, api, path });
}

// ---------------------------------------------------------------- GitHub

function github({ http, pages, path, api, authed }) {
  const [owner, name] = path.split("/");
  // REST has no "resolved" for review threads; GraphQL does, and needs a token.
  const graphqlUrl = /\/api\/v3$/.test(api) ? api.replace(/\/v3$/, "/graphql") : `${api}/graphql`;
  const graphql = async (text, variables) => {
    const data = await http("POST", graphqlUrl, { body: { query: text, variables } });
    if (data?.errors?.length) throw new ApiError(200, data.errors.map(error => error?.message).filter(Boolean).join("；") || "GraphQL 要求失敗");
    return data?.data;
  };
  const THREADS = `query($owner: String!, $name: String!, $number: Int!, $after: String) {
    repository(owner: $owner, name: $name) { pullRequest(number: $number) {
      reviewThreads(first: 100, after: $after) {
        nodes { id isResolved viewerCanResolve viewerCanUnresolve comments(first: 1) { nodes { databaseId } } }
        pageInfo { hasNextPage endCursor }
      }
    } } }`;
  /** Root comment id → { id, resolved, canResolve }. */
  const threadStates = async number => {
    const states = new Map();
    if (!authed) return states;
    let after = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const threads = (await graphql(THREADS, { owner, name, number, after }))?.repository?.pullRequest?.reviewThreads;
      if (!threads) break;
      for (const thread of threads.nodes ?? []) {
        const root = thread?.comments?.nodes?.[0]?.databaseId;
        if (root) states.set(root, { id: thread.id, resolved: Boolean(thread.isResolved), canResolve: Boolean(thread.viewerCanResolve || thread.viewerCanUnresolve) });
      }
      if (!threads.pageInfo?.hasNextPage) break;
      after = threads.pageInfo.endCursor;
    }
    return states;
  };
  const repo = `/repos/${enc(owner)}/${enc(name)}`;
  const pull = data => ({
    number: data.number, title: data.title ?? "", body: data.body ?? "", author: userName(data.user),
    head: { ref: data.head?.ref ?? "", sha: data.head?.sha ?? "", repo: data.head?.repo?.full_name ?? null },
    base: { ref: data.base?.ref ?? "", sha: data.base?.sha ?? "" }, mergeBase: null,
    state: data.merged_at ? "merged" : data.state, draft: Boolean(data.draft), url: data.html_url, updated: time(data.updated_at),
  });
  const commentOf = c => ({ id: c.id, author: userName(c.user), body: c.body ?? "", created: time(c.created_at), url: c.html_url });
  const side = s => (s === "LEFT" ? "old" : "new");
  return {
    async me() { return userName(await http("GET", "/user")); },
    async listPulls() {
      const list = await http("GET", `${repo}/pulls`, { params: { state: "open", sort: "updated", direction: "desc", per_page: 50 } });
      return list.map(pull);
    },
    async getPull(number) { return pull(await http("GET", `${repo}/pulls/${number}`)); },
    async files(pr) {
      const list = await pages(`${repo}/pulls/${pr.number}/files`, {}, 100);
      return list.map(f => ({
        path: f.filename, oldPath: f.previous_filename ?? f.filename,
        status: f.status === "removed" ? "removed" : f.status === "added" ? "added" : f.status === "renamed" ? "renamed" : "modified",
        add: f.additions ?? 0, del: f.deletions ?? 0,
        lines: f.patch ? f.patch.replace(/\n$/, "").split("\n") : null,
        binary: !f.patch && (f.changes ?? 0) === 0,
        note: !f.patch && (f.changes ?? 0) > 0 ? "差異太大，請在瀏覽器檢視" : null,
      }));
    },
    async threads(pr) {
      const [list, states] = await Promise.all([
        pages(`${repo}/pulls/${pr.number}/comments`, {}, 100),
        threadStates(pr.number).catch(() => new Map()),
      ]);
      const roots = new Map(), order = [];
      for (const c of list) {
        const rootId = c.in_reply_to_id ?? c.id;
        if (!roots.has(rootId)) {
          const root = list.find(item => item.id === rootId) ?? c;
          const line = root.line ?? null;
          const fileLevel = root.subject_type === "file";
          roots.set(rootId, {
            id: `gh-${rootId}`, path: root.path, replyTo: rootId, review: root.pull_request_review_id ?? null,
            hunk: fileLevel ? null : root.diff_hunk || null,
            resolved: Boolean(states.get(rootId)?.resolved),
            resolveId: states.get(rootId)?.id ?? null, canResolve: Boolean(states.get(rootId)?.canResolve),
            resolveNote: !authed ? "需要權杖才能解決對話" : states.get(rootId)?.canResolve ? null : "你沒有變更這段對話狀態的權限",
            outdated: !fileLevel && line === null,
            anchor: fileLevel ? null : { side: side(root.side), line: line ?? root.original_line ?? null },
            comments: [],
          });
          order.push(rootId);
        }
        roots.get(rootId).comments.push(commentOf(c));
      }
      return order.map(id => roots.get(id));
    },
    async timeline(pr) {
      const [reviews, comments] = await Promise.all([
        pages(`${repo}/pulls/${pr.number}/reviews`, {}, 100),
        pages(`${repo}/issues/${pr.number}/comments`, {}, 100),
      ]);
      return [
        ...reviews.filter(r => r.state !== "PENDING").map(r => ({ kind: "review", id: `r${r.id}`, review: r.id, author: userName(r.user), state: r.state, body: r.body ?? "", created: time(r.submitted_at) })),
        ...comments.map(c => ({ kind: "comment", ...commentOf(c) })),
      ];
    },
    async submitReview(pr, { event, body, comments, sent = () => {} }) {
      const inline = comments.filter(c => !c.replyTo), replies = comments.filter(c => c.replyTo);
      const payload = {
        commit_id: pr.head.sha, event,
        comments: inline.map(c => ({ path: c.path, body: c.body, line: c.anchor.line, side: c.anchor.side === "old" ? "LEFT" : "RIGHT" })),
      };
      if (body) payload.body = body;
      // Replies can't ride along in a review, so they go one by one first.
      for (const reply of replies) {
        await http("POST", `${repo}/pulls/${pr.number}/comments/${reply.replyTo}/replies`, { body: { body: reply.body } });
        sent(reply);
      }
      if (inline.length || body || event !== "COMMENT") await http("POST", `${repo}/pulls/${pr.number}/reviews`, { body: payload });
      inline.forEach(sent);
      if (body) sent("body");
      return {};
    },
    async comment(pr, c) {
      if (c.replyTo) return http("POST", `${repo}/pulls/${pr.number}/comments/${c.replyTo}/replies`, { body: { body: c.body } });
      return http("POST", `${repo}/pulls/${pr.number}/comments`, {
        body: { body: c.body, commit_id: pr.head.sha, path: c.path, line: c.anchor.line, side: c.anchor.side === "old" ? "LEFT" : "RIGHT" },
      });
    },
    editComment(pr, c, body) {
      return http("PATCH", `${repo}/${c.where === "thread" ? "pulls" : "issues"}/comments/${c.id}`, { body: { body } });
    },
    deleteComment(pr, c) {
      return http("DELETE", `${repo}/${c.where === "thread" ? "pulls" : "issues"}/comments/${c.id}`);
    },
    async resolve(pr, thread, resolved) {
      if (!thread.resolveId) throw new Error("需要權杖才能解決對話");
      const field = resolved ? "resolveReviewThread" : "unresolveReviewThread";
      await graphql(`mutation($id: ID!) { ${field}(input: { threadId: $id }) { thread { isResolved } } }`, { id: thread.resolveId });
    },
    pullRef: number => `refs/pull/${number}/head`,
    canReply: true,
    selfReviewBlocked: true,
  };
}

// ---------------------------------------------------------------- GitLab

function gitlab({ http, pages, path }) {
  const project = `/projects/${enc(path)}`;
  const pull = data => ({
    number: data.iid, title: data.title ?? "", body: data.description ?? "", author: userName(data.author),
    head: { ref: data.source_branch ?? "", sha: data.diff_refs?.head_sha ?? data.sha ?? "" },
    base: { ref: data.target_branch ?? "", sha: data.diff_refs?.start_sha ?? "" }, mergeBase: data.diff_refs?.base_sha ?? null,
    state: data.state === "opened" ? "open" : data.state, draft: Boolean(data.draft ?? data.work_in_progress),
    url: data.web_url, updated: time(data.updated_at), diffRefs: data.diff_refs ?? null,
  });
  const noteOf = n => ({ id: n.id, author: userName(n.author), body: n.body ?? "", created: time(n.created_at) });
  const position = (pr, c) => {
    const refs = pr.diffRefs;
    if (!refs?.base_sha || !refs?.head_sha || !refs?.start_sha) throw new Error("缺少 MR 的 diff_refs，請重新整理後再試");
    const base = { position_type: "text", base_sha: refs.base_sha, head_sha: refs.head_sha, start_sha: refs.start_sha, new_path: c.path, old_path: c.oldPath ?? c.path };
    if (c.anchor.old !== undefined) base.old_line = c.anchor.old;
    if (c.anchor.new !== undefined) base.new_line = c.anchor.new;
    return base;
  };
  const discussions = pr => pages(`${project}/merge_requests/${pr.number}/discussions`, {}, 100);
  const post = (pr, c) => c.replyTo
    ? http("POST", `${project}/merge_requests/${pr.number}/discussions/${enc(c.replyTo)}/notes`, { body: { body: c.body } })
    : http("POST", `${project}/merge_requests/${pr.number}/discussions`, { body: { body: c.body, position: position(pr, c) } });
  return {
    async me() { return userName(await http("GET", "/user")); },
    async listPulls() {
      const list = await http("GET", `${project}/merge_requests`, { params: { state: "opened", order_by: "updated_at", sort: "desc", per_page: 50 } });
      return list.map(pull);
    },
    async getPull(number) { return pull(await http("GET", `${project}/merge_requests/${number}`)); },
    async files(pr) {
      let list;
      try {
        list = await pages(`${project}/merge_requests/${pr.number}/diffs`, {}, 100);
      } catch (error) {
        if (error.status !== 404) throw error;
        list = (await http("GET", `${project}/merge_requests/${pr.number}/changes`))?.changes ?? [];
      }
      return list.map(f => {
        const text = f.diff ?? "";
        const binary = /^Binary files /m.test(text);
        const lines = text && !binary ? text.replace(/\n$/, "").split("\n") : null;
        const counts = countChanges(lines);
        return {
          path: f.new_path, oldPath: f.old_path,
          status: f.new_file ? "added" : f.deleted_file ? "removed" : f.renamed_file ? "renamed" : "modified",
          ...counts, lines, binary,
          note: f.too_large || f.collapsed ? "差異太大，請在瀏覽器檢視" : null,
        };
      });
    },
    async threads(pr) {
      const list = await discussions(pr);
      return list.flatMap(d => {
        const notes = (d.notes ?? []).filter(n => !n.system);
        const first = notes[0];
        if (!first?.position || first.type !== "DiffNote") return [];
        const p = first.position;
        const anchor = p.position_type === "text"
          ? (p.new_line ? { side: "new", line: p.new_line, new: p.new_line, old: p.old_line ?? undefined } : { side: "old", line: p.old_line, old: p.old_line })
          : null;
        return [{
          id: `gl-${d.id}`, path: p.new_path ?? p.old_path, replyTo: d.id, review: null, hunk: null, anchor,
          outdated: Boolean(pr.diffRefs?.head_sha && p.head_sha && p.head_sha !== pr.diffRefs.head_sha),
          resolved: Boolean(first.resolved), canResolve: Boolean(first.resolvable),
          resolveNote: first.resolvable ? null : "這段討論不能標記為已解決",
          comments: notes.map(noteOf),
        }];
      });
    },
    async timeline(pr) {
      const [list, approvals] = await Promise.all([
        discussions(pr),
        http("GET", `${project}/merge_requests/${pr.number}/approvals`).catch(() => null),
      ]);
      const events = [];
      for (const d of list) {
        for (const n of d.notes ?? []) {
          if (n.type === "DiffNote") continue;
          if (n.system) {
            if (/requested changes|approved this merge request|unapproved/i.test(n.body ?? "")) {
              const state = /requested changes/i.test(n.body) ? "CHANGES_REQUESTED" : /unapproved/i.test(n.body) ? "DISMISSED" : "APPROVED";
              events.push({ kind: "review", id: `n${n.id}`, author: userName(n.author), state, body: "", created: time(n.created_at) });
            }
            continue;
          }
          events.push({ kind: "comment", ...noteOf(n) });
        }
      }
      if (!events.some(e => e.state === "APPROVED")) {
        for (const a of approvals?.approved_by ?? []) events.push({ kind: "review", id: `a${a.user?.id}`, author: userName(a.user), state: "APPROVED", body: "", created: null });
      }
      return events;
    },
    async submitReview(pr, { event, body, comments, sent = () => {} }) {
      const base = `${project}/merge_requests/${pr.number}`;
      const state = event === "REQUEST_CHANGES" ? "requested_changes" : event === "COMMENT" ? "reviewed" : null;
      let drafts = true, warning = null;
      const created = [];
      try {
        for (const c of comments) {
          const payload = c.replyTo ? { note: c.body, in_reply_to_discussion_id: c.replyTo } : { note: c.body, position: position(pr, c) };
          if (drafts) {
            try { created.push((await http("POST", `${base}/draft_notes`, { body: payload }))?.id); continue; }
            catch (error) { if (error.status !== 404 || created.length) throw error; drafts = false; }
          }
          await post(pr, c);
          sent(c);
        }
        if (drafts && (comments.length || state)) {
          try {
            await http("POST", `${base}/draft_notes/bulk_publish`, { body: state ? { reviewer_state: state } : {} });
            created.length = 0;
            comments.forEach(sent);
          } catch (error) {
            if (error.status !== 404 || created.length) throw error;
            if (state === "requested_changes") warning = "這個 GitLab 版本不支援「要求變更」狀態，已改為一般留言";
          }
        }
      } catch (error) {
        // Unpublished drafts would be sent again by the next attempt: take them back.
        await Promise.all(created.filter(Boolean).map(id => http("DELETE", `${base}/draft_notes/${id}`).catch(() => null)));
        throw error;
      }
      if (body) { await http("POST", `${base}/notes`, { body: { body } }); sent("body"); }
      if (event === "APPROVE") await http("POST", `${base}/approve`, { body: pr.head.sha ? { sha: pr.head.sha } : {} });
      return { warning };
    },
    comment(pr, c) { return post(pr, c); },
    async resolve(pr, thread, resolved) {
      await http("PUT", `${project}/merge_requests/${pr.number}/discussions/${enc(thread.replyTo)}`, { params: { resolved } });
    },
    editComment(pr, c, body) {
      return http("PUT", `${project}/merge_requests/${pr.number}/notes/${c.id}`, { body: { body } });
    },
    deleteComment(pr, c) {
      return http("DELETE", `${project}/merge_requests/${pr.number}/notes/${c.id}`);
    },
    pullRef: number => `refs/merge-requests/${number}/head`,
    canReply: true,
    selfReviewBlocked: false,
  };
}

// ---------------------------------------------------------------- Gitea

/**
 * What this Gitea version's API can do with review threads: resolving came in 1.26
 * (`POST /pulls/comments/{id}/resolve`), replying in 1.27 (`POST /pulls/{index}/comments/{id}/replies`).
 * Forgejo reports "x.y.z+gitea-1.22.0" and is judged by that Gitea version.
 */
export function giteaFeatures(version) {
  const text = String(version ?? "");
  const match = /\+gitea-(\d+)\.(\d+)/.exec(text) ?? /^v?(\d+)\.(\d+)/.exec(text);
  const [major, minor] = match ? [Number(match[1]), Number(match[2])] : [0, 0];
  const atLeast = wanted => major > 1 || (major === 1 && minor >= wanted);
  return { reply: atLeast(27), resolve: atLeast(26) };
}

function gitea({ http, pages, path }) {
  const [owner, name] = path.split("/");
  const repo = `/repos/${enc(owner)}/${enc(name)}`;
  const pull = data => ({
    number: data.number, title: data.title ?? "", body: data.body ?? "", author: userName(data.user),
    head: { ref: data.head?.ref ?? "", sha: data.head?.sha ?? "" },
    base: { ref: data.base?.ref ?? "", sha: data.base?.sha ?? "" }, mergeBase: data.merge_base || null,
    state: data.merged ? "merged" : data.state, draft: Boolean(data.draft) || /^(wip|\[wip\])[:\s]/i.test(data.title ?? ""),
    url: data.html_url, updated: time(data.updated_at),
  });
  const commentOf = c => ({ id: c.id, author: userName(c.user), body: c.body ?? "", created: time(c.created_at), url: c.html_url });
  const STATES = { APPROVED: "APPROVED", REQUEST_CHANGES: "CHANGES_REQUESTED", COMMENT: "COMMENTED" };
  const reviewsOf = pr => pages(`${repo}/pulls/${pr.number}/reviews`, {}, 50, "limit");
  const inline = c => ({ path: c.path, body: c.body, new_position: c.anchor?.side === "new" ? c.anchor.line : 0, old_position: c.anchor?.side === "old" ? c.anchor.line : 0 });
  const event = name => (name === "APPROVE" ? "APPROVED" : name);
  const reply = (pr, c) => http("POST", `${repo}/pulls/${pr.number}/comments/${c.replyTo}/replies`, { body: { body: c.body } });
  let featureCheck = null;
  const features = () => featureCheck ??= http("GET", "/version")
    .then(data => giteaFeatures(data?.version))
    .catch(() => { featureCheck = null; return giteaFeatures(""); });
  const adapter = {
    async me() { return userName(await http("GET", "/user")); },
    async listPulls() {
      const list = await http("GET", `${repo}/pulls`, { params: { state: "open", sort: "recentupdate", limit: 50 } });
      return list.map(pull);
    },
    async getPull(number) { return pull(await http("GET", `${repo}/pulls/${number}`)); },
    async files(pr) {
      const text = await http("GET", `${repo}/pulls/${pr.number}.diff`, { accept: "text/plain", raw: true });
      return parseUnifiedDiff(text);
    },
    async threads(pr) {
      const [reviews, can] = await Promise.all([reviewsOf(pr), features()]);
      adapter.canReply = can.reply;
      const lists = await Promise.all(reviews.filter(r => r.comments_count > 0)
        .map(r => http("GET", `${repo}/pulls/${pr.number}/reviews/${r.id}/comments`)
          .then(list => list.map(c => ({ ...c, review: r.id, reviewed: r.commit_id || null })))));
      // Like Gitea's conversation view: a thread is one review's comments on one line.
      // Replies join the review they answer, so a later review on the same line starts its own thread.
      const threads = new Map();
      for (const c of lists.flat().sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || a.id - b.id)) {
        const anchor = c.position > 0 ? { side: "new", line: c.position } : c.original_position > 0 ? { side: "old", line: c.original_position } : null;
        const key = `${c.review}\0${c.path}\0${anchor?.side}\0${anchor?.line}`;
        // Line numbers belong to the head the review saw; the panel moves them to the current one with git.
        // Resolving needs write access or authorship; the server says no (403) otherwise.
        if (!threads.has(key)) threads.set(key, { id: `gt-${c.id}`, path: c.path, anchor, replyTo: c.id, review: c.review, hunk: c.diff_hunk || null, outdated: false, sha: c.reviewed, resolved: false,
          canResolve: can.resolve, resolveNote: can.resolve ? null : adapter.resolveNote, comments: [] });
        const thread = threads.get(key);
        thread.resolved ||= Boolean(c.resolver);
        thread.comments.push(commentOf(c));
      }
      return [...threads.values()];
    },
    async timeline(pr) {
      const [reviews, comments] = await Promise.all([reviewsOf(pr), pages(`${repo}/issues/${pr.number}/comments`, {}, 50, "limit")]);
      return [
        // A comment-only review shows when it says something: a summary or code comments.
        ...reviews.filter(r => STATES[r.state] && (r.body || r.state !== "COMMENT" || r.comments_count > 0)).map(r => ({
          // A later push does not undo a review; only dismissing it does.
          kind: "review", id: `r${r.id}`, review: r.id, author: userName(r.user), state: STATES[r.state], dismissed: Boolean(r.dismissed),
          body: r.body ?? "", created: time(r.submitted_at),
        })),
        ...comments.map(c => ({ kind: "comment", ...commentOf(c) })),
      ];
    },
    async submitReview(pr, { event: name, body, comments, sent = () => {} }) {
      const lines = comments.filter(c => !c.replyTo), replies = comments.filter(c => c.replyTo);
      for (const c of replies) {
        await reply(pr, c);
        sent(c);
      }
      if (lines.length || body || name !== "COMMENT") {
        await http("POST", `${repo}/pulls/${pr.number}/reviews`, {
          body: { event: event(name), body: body ?? "", commit_id: pr.head.sha, comments: lines.map(inline) },
        });
      }
      lines.forEach(sent);
      if (body) sent("body");
      return {};
    },
    // Code comments go through the issue comment endpoints as well.
    editComment(pr, c, body) {
      return http("PATCH", `${repo}/issues/comments/${c.id}`, { body: { body } });
    },
    deleteComment(pr, c) {
      return http("DELETE", `${repo}/issues/comments/${c.id}`);
    },
    async resolve(pr, thread, resolved) {
      // Gitea keeps the state on the conversation's first comment.
      await http("POST", `${repo}/pulls/comments/${thread.replyTo}/${resolved ? "resolve" : "unresolve"}`);
    },
    comment(pr, c) {
      if (c.replyTo) return reply(pr, c);
      return http("POST", `${repo}/pulls/${pr.number}/reviews`, { body: { event: "COMMENT", body: "", commit_id: pr.head.sha, comments: [inline(c)] } });
    },
    pullRef: number => `refs/pull/${number}/head`,
    // Set by threads(): only Gitea 1.27 and later can reply to a review comment.
    canReply: false,
    replyNote: "Gitea 1.27 以上才能回覆討論",
    resolveNote: "Gitea 1.26 以上才能解決對話",
    selfReviewBlocked: true,
  };
  return adapter;
}

const PROVIDERS = { github, gitlab, gitea };
