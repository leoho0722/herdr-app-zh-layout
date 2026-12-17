// Localized for herdr-zh from Herdr App 0.1.21.
import { View, div, svg } from "gpui-kit";
import { Button, v_flex, h_flex, InputState, Input, Scrollbar } from "gpui-base";
import { spaces, panes, focused, exec, readTextFile, watchFolder, theme, window, props, layout, run, settings, appHome, shared } from "herdr";
import { git, gitError, headRef, repositoryInfo, changeGroups, diffArgs, applyStats } from "./git.js";
import { GitGraph } from "./graph.js";
import { patchLines, prepareDiff, renderDiff } from "./diff-preview.js";
import { PrReview } from "./pr-review.js";

// The panels share data in one VM, but their host tasks belong to separate copies.
const scans = globalThis[Symbol.for("herdr.repoStatus.v2")] ??= new Map();

async function repoStatus(root, on, { after, visiting, urgent, allowInactive }, cx, current) {
  const repo = JSON.stringify([on, root]), now = Date.now();
  for (const [key, scan] of scans) {
    if (scan.pollAt <= now || (!scan.pollAt && scan.task.is_done())) scans.delete(key);
  }
  while (current()) {
    let scan = scans.get(repo);
    const pending = scan && !scan.pollAt && !scan.task.is_done();
    const reusable = scan?.status?.code === 0 && Date.now() < scan.pollAt
      && (scan.started >= after || (!urgent && Date.now() < scan.watchAt));
    if (!reusable && (!pending || (visiting && scan.started !== undefined && scan.started < after))) {
      if (!allowInactive && window()?.active === false) return null;
      const next = {};
      next.task = cx.spawn(async cx => {
        await cx.sleep(25); // Let both listeners for a watch batch join before starting Git.
        if (!allowInactive && window()?.active === false) return;
        next.started = Date.now();
        try {
          next.status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd: root, on });
        } catch (error) {
          next.error = error;
        } finally {
          const finished = Date.now(), duration = finished - next.started;
          const delay = duration < 500 ? 0 : Math.min(60000, 5 * duration);
          next.watchAt = finished + delay;
          next.pollAt = finished + Math.max(10000, delay);
          if (next.status?.code !== 0 && scans.get(repo) === next) scans.delete(repo);
        }
      });
      scans.set(repo, next);
      scan = next;
    }
    // Resume through our own host task, so another copy's close cannot cancel our follow-up work.
    while (current() && !scan.pollAt && !scan.task.is_done()) await cx.sleep(50);
    if (!current()) return null;
    if (!scan.pollAt) continue; // The scanning copy closed or reloaded.
    return scan;
  }
  return null;
}

function location() {
  const space = spaces().find((s) => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on, space: space?.id };
}
const key = () => JSON.stringify(location());
const countLines = (text) => text ? text.split("\n").length - Number(text.endsWith("\n")) : 0;

function findLayoutNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findLayoutNode(child, id);
    if (found) return found;
  }
  return null;
}

export default class Changes extends View {
  init(_props, cx) {
    this.diff = prepareDiff([]); this.message = ""; this.handle = cx.focus_handle();
    this.page = "changes";
    this.input = InputState.new({ placeholder: "提交訊息" });
    this.input.on("change", (_e, cx) => {
      const hadMessage = Boolean(this.message.trim());
      this.message = this.input.value();
      if (hadMessage !== Boolean(this.message.trim())) cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.commit(cx));
    this.input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    this.pr = new PrReview();
    this.refresh(cx);
    cx.timer.every(500, cx => this.refreshIfDue(cx));
  }

  refreshIfDue(cx) {
    const active = window()?.active !== false, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (!active || this.loading || this.operation?.context === context) return;
    const now = Date.now();
    if (context.catchUp || (context.dirtyAt && now >= context.watchAt) || now >= context.pollAt) this.refresh(cx);
  }

  watch(root, context, cx) {
    if (context.on || context.watch?.root === root) return;
    context.watch?.pending?.cancel();
    const watch = { root };
    context.watch = watch;
    cx.spawn(async cx => {
      try {
        while (this.context === context && context.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (paths.length && context.watch === watch && this.current(context)) {
            context.dirtyAt = Date.now() + 1;
            this.refreshIfDue(cx);
          }
        }
      } catch {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  // One visit to a folder: results from an earlier visit to the same folder are stale too.
  current(context) {
    return this.context === context && key() === context.key;
  }

  refresh(cx, force = false) {
    const place = location(), { cwd, on } = place, next = JSON.stringify(place);
    const visiting = next !== this.context?.key;
    if (visiting) {
      this.context?.watch?.pending?.cancel();
      this.context = { key: next, cwd, on, dirtyAt: 0 }; this.root = null; this.info = null; this.changes = null; this.open = null;
      this.diff = prepareDiff([]); this.message = ""; this.input.set_value(""); this.error = null; this.note = null; this.closed = false; this.chooser = null;
      this.graph = new GitGraph();
      this.loading = false;
    }
    // A load left behind in another folder (a slow git, a read that never ends) must not hold this one.
    const context = this.context;
    const now = Date.now();
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading || this.operation?.context === context) return;
    if (force || (context.catchUp && !context.dirtyAt)) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting,
      urgent: force || visiting || context.catchUp,
      allowInactive: force || visiting,
    };
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const top = await git(cwd, on, ["rev-parse", "--show-toplevel"]);
        if (!this.current(context)) return;
        if (top.code !== 0) {
          if (/not a git repository|must be run in a work tree/i.test(top.stderr)) {
            if (this.root) this.graph = new GitGraph();
            this.root = null; this.info = null; this.changes = null; this.open = null;
            this.diff = prepareDiff([]); this.error = "目前資料夾沒有 Git 工作樹";
            return;
          }
          throw gitError(top);
        }
        const root = top.stdout.replace(/\r?\n$/, ""), read = args => git(root, on, args);
        this.watch(root, context, cx);
        const scan = await repoStatus(root, on, request, cx, () => this.context === context);
        if (!scan || !this.current(context)) return;
        const { status, started, pollAt, watchAt } = scan;
        context.lastStatus = started;
        context.pollAt = pollAt;
        context.watchAt = watchAt;
        // A failed scan still answers the edit that asked for it: retrying at once would spin.
        if (context.dirtyAt <= started) context.dirtyAt = 0;
        if (scan.error) throw scan.error;
        if (status.code !== 0) throw gitError(status);
        if (request.urgent && request.after > started) context.catchUp = true;
        const changes = changeGroups(status.stdout);
        const stats = async (files, staged) => {
          if (!files.some(file => !file.fresh)) return;
          const result = await read(diffArgs(staged, ["--numstat", "-z"]));
          if (result.code !== 0) throw gitError(result);
          applyStats(files, result.stdout);
        };
        const [info] = await Promise.all([
          repositoryInfo(read), stats(changes.staged, true), stats(changes.working, false),
        ]);
        if (!this.current(context)) return;
        const files = [...changes.staged, ...changes.working];
        const old = this.open;
        const selected = files.find(file => file.id === old?.id) ?? files.find(file => file.path === old?.path);
        if (this.root && this.root !== root) this.graph = new GitGraph();
        this.root = root; this.info = info; this.changes = changes; this.error = null;
        if (this.page === "graph") this.refreshGraph(cx, force);
        if (this.page === "pr") this.pr.sync(root, on, info, cx);
        this.open = this.closed ? null : selected ?? files[0] ?? null;
        if (!this.open || this.open.id !== old?.id) this.diff = prepareDiff([]);
        if (this.open && this.page === "changes") await this.load(this.open, context);
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally {
        if (this.context === context) this.loading = false;
        cx.notify();
      }
    });
  }

  async load(file, context) {
    if (!this.current(context) || this.open !== file) return;
    const { path } = file, root = this.root, { on } = context;
    const request = this.preview = {};
    let lines;
    try {
      if (file.fresh) {
        const text = await readTextFile(`${root}/${path}`, { on }).catch(() => null);
        if (text === null) lines = ["無法預覽此檔案（二進位檔、檔案過大或無法讀取）"];
        else if (text.includes("\0")) lines = ["二進位檔案 · 沒有文字差異"];
        else if (!text) lines = ["空白檔案"];
        else {
          file.add = countLines(text);
          lines = [`@@ -0,0 +1,${file.add} @@`, ...text.slice(0, 400000).replace(/\n$/, "").split("\n").slice(0, 1500).map(l => `+${l}`)];
        }
      } else {
        const result = await git(root, on, diffArgs(file.staged, ["--", path]));
        if (result.code !== 0) throw gitError(result);
        lines = patchLines(result.stdout, file.binary ? "二進位檔案已變更" : undefined);
      }
    } catch (error) {
      lines = [`無法預覽此差異。${error.message ?? error}`];
    }
    if (this.current(context) && this.open === file && this.preview === request) {
      this.diff = prepareDiff(lines);
    }
  }

  pick(file, cx) {
    this.open = this.open === file ? null : file; this.diff = prepareDiff([]);
    this.closed = !this.open;
    const context = this.context;
    if (this.open) cx.spawn(async (cx) => {
      await this.load(file, context);
      cx.notify();
    });
    cx.notify();
  }

  commit(cx) {
    const message = this.message.trim();
    if (!message || !this.changes?.stagedCount || this.changes.conflicts) return;
    this.perform("提交", ["commit", "-m", message], cx, { message });
  }

  perform(label, args, cx, { timeout, message } = {}) {
    const { root, context, info } = this;
    if (!root || !info || this.loading || this.operation || this.error || !this.current(context)) return;
    const read = args => git(root, context.on, args);
    this.operation = { label, context };
    this.note = null;
    this.chooser = null;
    cx.spawn(async (cx) => {
      try {
        const ref = await headRef(read);
        if (!this.current(context)) return;
        if (ref !== info.ref) throw new Error("目前分支已變更，請確認後再試。");
        const result = await git(root, context.on, args, { read: false, timeout });
        if (result.code !== 0) throw gitError(result);
        if (this.current(context)) {
          if (message && this.message.trim() === message) { this.message = ""; this.input.set_value(""); }
          this.note = { text: `${label}完成` };
        }
      } catch (error) {
        if (this.current(context)) this.note = { text: `${label}失敗：${error.message ?? error}`, error: true };
      } finally {
        this.operation = null;
        this.refresh(cx, true);
        cx.notify();
      }
    });
    cx.notify();
  }

  stageFile(file, cx) {
    if (!file.staged) {
      this.perform(file.status === "U" ? "標記已解決" : "暫存", ["add", "-A", "--", file.path], cx);
    } else {
      const args = this.info.hasHead ? ["restore", "--staged"] : ["rm", "--cached", "-f"];
      this.perform("取消暫存", [...args, "--", file.path], cx);
    }
  }

  push(remote, cx, upstream) {
    const { ref } = this.info;
    const target = upstream ?? ref;
    this.perform(upstream ? "推送" : "發布分支", ["push", "--no-follow-tags", "--recurse-submodules=no",
      ...(upstream ? [] : ["--set-upstream"]), "--", remote, `${ref}:${target}`], cx, { timeout: 120000 });
  }

  toggleChooser(name, cx) {
    this.chooser = this.chooser === name ? null : name;
    cx.notify();
  }

  refreshGraph(cx, force) {
    if (this.root && this.info && this.current(this.context)) this.graph.refresh(this.root, this.context.on, this.info.hasHead, cx, force);
  }

  showPage(page, cx) {
    if (this.page === page) return;
    this.page = page;
    if (page === "graph") this.refreshGraph(cx, false);
    else if (page === "pr") { if (this.root && this.info) this.pr.sync(this.root, this.context.on, this.info, cx); }
    else if (this.open) cx.spawn(async cx => { await this.load(this.open, this.context); cx.notify(); });
    cx.notify();
  }

  pages(t) {
    return h_flex().h(34).flex_none().px(7).gap(4).items_center().border_b(1).border_color(t.border)
      .children([["changes", "變更"], ["graph", "Git Graph"], ["pr", "PR 審查"]].map(([page, label]) => {
        const active = this.page === page;
        return Button.new(`git-page-${page}`).h(25).px(8).rounded(6).text_size(12)
          .text_color(active ? t.foreground : t.muted).when(active, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
          .focus(s => s.bg(t.selected)).cursor_pointer().on_click((_e, cx) => this.showPage(page, cx)).child(label);
      }));
  }

  control(t, id, text, hint, enabled, action, primary = false) {
    return Button.new(id).h(26).px(8).flex_none().flex().items_center().rounded(6).text_size(11.5)
      .accessibility_label(hint).tooltip(hint)
      .bg(enabled && primary ? t.solid : t.raised)
      .text_color(enabled ? primary ? t.solid_foreground : t.foreground : t.dim)
      .when(enabled, el => el.cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground)).focus(s => s.bg(t.selected).text_color(t.foreground))
        .on_click((_e, cx) => { cx.stop_propagation(); action(cx); }))
      .child(text);
  }

  toolbar(t, ready) {
    const { branch, detached, branches, remotes, upstream, tracking, ahead, behind, hasHead } = this.info;
    const summary = upstream ? ahead === undefined ? "上游狀態未知" : `↑ ${ahead}   ↓ ${behind}` : "尚未設定上游分支";
    const otherBranches = branches.filter(name => name !== branch);
    const fetchArgs = tracking ? ["--", tracking.remote] : ["--all"];
    const pullHint = tracking ? `從 ${upstream} 拉取（僅限快轉）` : "設定遠端上游後即可拉取";
    const pushHint = tracking ? `推送目前分支至 ${upstream}` : "選擇發布分支的遠端";
    const canPublish = Boolean(branch && hasHead && !upstream && remotes.length);
    return v_flex().flex_none().px(10).pt(4).pb(8).gap(6).border_b(1).border_color(t.border)
      .child(h_flex().gap(7).min_w(0).items_center()
        .child(svg("mods/workspace-chrome/branch.svg").size(14).flex_none().text_color(t.accent))
        .child(div().flex_1().min_w(0).truncate().font_medium().tooltip(branch || `HEAD 分離 · ${detached}`)
          .child(branch || `HEAD 分離 · ${detached}`))
        .child(this.control(t, "git-branches", this.chooser === "branches" ? "關閉分支" : "切換分支", "切換本機分支",
          ready && otherBranches.length > 0, cx => this.toggleChooser("branches", cx))))
      .child(h_flex().gap(8).min_w(0).items_center().text_size(11).text_color(t.muted)
        .when(Boolean(upstream), el => el.child(div().flex_1().min_w(0).truncate().tooltip(upstream).child(upstream)))
        .child(div().flex_none().child(summary)))
      .child(h_flex().gap(6).items_center()
        .child(this.control(t, "git-fetch", "擷取", tracking ? `從 ${tracking.remote} 擷取` : "擷取所有遠端", ready && remotes.length > 0,
          cx => this.perform("擷取", ["fetch", ...fetchArgs], cx, { timeout: 120000 })))
        .child(this.control(t, "git-pull", "拉取", pullHint, ready && Boolean(tracking),
          cx => this.perform("拉取", ["pull", "--ff-only", "--no-rebase", "--no-squash", "--no-autostash", "--", tracking.remote, tracking.remoteRef], cx, { timeout: 120000 })))
        .child(this.control(t, "git-push", canPublish ? "發布分支" : "推送", canPublish || tracking ? pushHint : "設定遠端上游後即可推送",
          ready && Boolean(tracking || canPublish), cx => tracking ? this.push(tracking.remote, cx, tracking.remoteRef) : this.toggleChooser("remotes", cx))))
      .when(Boolean(this.chooser), el => el.child(this.chooser === "branches"
        ? this.choiceList(t, "切換至", otherBranches, ready, (name, cx) => this.perform("切換分支", ["switch", "--no-guess", "--", name], cx))
        : this.choiceList(t, "發布至", remotes, ready, (name, cx) => this.push(name, cx))));
  }

  choiceList(t, label, choices, ready, choose) {
    return v_flex().gap(4).rounded(6).bg(t.raised).p(5)
      .child(div().px(6).text_size(11).text_color(t.muted).child(label))
      .child(v_flex().id(`git-choose-${this.chooser}`).max_h(104).overflow_y_scroll()
        .children(choices.map(name => div().id(name).h(25).px(6).flex_none().rounded(5).truncate()
          .accessibility_label(`${label} ${name}`).tooltip(name)
          .when(ready, el => el.cursor_pointer().hover(s => s.bg(t.hover)).on_click((_e, cx) => choose(name, cx)))
          .child(name))));
  }

  fileGroup(t, staged, ready) {
    const changes = this.changes;
    const files = staged ? changes.staged : changes.working;
    const count = staged ? changes.stagedCount : changes.workingCount;
    const label = staged ? "已暫存" : "未暫存";
    return v_flex().gap(2)
      .child(h_flex().h(28).px(5).gap(6).items_center()
        .child(div().text_size(11.5).font_medium().child(label))
        .child(div().text_size(11).text_color(t.muted).child(String(count)))
        .child(div().flex_1())
        .when(!staged && count > 0, el => el.child(this.control(t, "git-stage-all", "全部暫存",
          changes.conflicts ? "請先處理衝突" : "暫存所有變更", ready && !changes.conflicts,
          cx => this.perform("全部暫存", ["add", "-A"], cx)))))
      .when(count === 0, el => el.child(div().px(5).pb(5).text_size(11).text_color(t.dim).child(`沒有${label}的變更`)))
      .children(files.map(file => {
        const glyph = file.status === "U" ? "!" : file.status;
        const statusColor = file.status === "D" || file.status === "U" ? t.ansi1 : file.status === "A" || file.fresh ? t.ansi2 : t.blocked;
        const hint = file.status === "U" ? `將 ${file.path} 標記為已解決` : `${staged ? "取消暫存" : "暫存"} ${file.path}`;
        return h_flex().h(28).gap(4).items_center()
          .child(h_flex().id(file.id).flex_1().min_w(0).h_full().px(6).gap(7).items_center().rounded(6).cursor_pointer()
            .when(this.open === file, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).tooltip(file.path)
            .on_click((_e, cx) => this.pick(file, cx))
            .child(div().w(12).flex_none().text_size(11).text_color(statusColor).child(glyph))
            .child(div().flex_1().min_w(0).truncate().child(file.path))
            .when(file.add > 0, el => el.child(div().text_size(10).text_color(t.ansi2).child(`+${file.add}`)))
            .when(file.del > 0, el => el.child(div().text_size(10).text_color(t.ansi1).child(`−${file.del}`))))
          .child(this.control(t, `action-${file.id}`, staged ? "−" : "+", hint, ready, cx => this.stageFile(file, cx)));
      }));
  }

  startPanelResize(id, event, cx) {
    this.panelReset = null;
    const node = findLayoutNode(layout(), id);
    if (!node || node.hidden) return;
    cx.stop_propagation();
    if (event.click_count === 2) {
      this.finishPanelResize(cx);
      this.resetPanelWidth(id, cx);
      return;
    }
    const width = this.panelWidth ?? node.size?.px;
    if (!Number.isFinite(width)) return;
    this.panelDrag = { id, x: event.position.x, width, zoom: settings().zoom, last: Math.round(width), min: node.min ?? 1, max: node.max ?? Infinity };
    cx.notify();
  }

  resetPanelWidth(id, cx) {
    const name = shared("layout");
    if (!name) return;
    const request = this.panelReset = {};
    cx.spawn(async () => {
      // The live layout includes the resized width; the source holds its default.
      const node = await readTextFile(`${appHome()}/layouts/${name}.json`)
        .then(text => findLayoutNode(JSON.parse(text), id)).catch(() => null);
      if (!node || this.panelReset !== request || shared("layout") !== name) return;
      run("layout.resize", Number.isFinite(node.size?.px) ? { id, px: node.size.px } : { id, weight: node.size?.weight ?? 1 });
    });
  }

  resizePanel(x) {
    const drag = this.panelDrag;
    if (!drag) return;
    const width = Math.round(drag.width + (drag.x - x) / drag.zoom);
    const px = Math.max(drag.min, Math.min(drag.max, width));
    if (px === drag.last) return;
    drag.last = px;
    run("layout.resize", { id: drag.id, px });
  }

  finishPanelResize(cx) {
    if (!this.panelDrag) return;
    this.panelDrag = null;
    cx.notify();
  }

  dockedPanel(t, body, id) {
    return h_flex().id("git-docked-panel").size_full().min_w(0).min_h(0)
      .on_size_change(({ width }) => { this.panelWidth = width > 0 ? width / settings().zoom : undefined; })
      .on_window_mouse_move((event, cx) => {
        if (event.pressed_button === "left") this.resizePanel(event.position.x);
        else this.finishPanelResize(cx);
      })
      .on_window_mouse_up("left", (event, cx) => {
        this.resizePanel(event.position.x);
        this.finishPanelResize(cx);
      })
      .child(div().id("git-panel-width-grip").w(9).h_full().flex_none().relative().flex().items_center().justify_center()
        .cursor_ew_resize().accessibility_label("調整 Git 面板寬度").tooltip("左右拖拉調整寬度，點兩下恢復預設")
        .hover(s => s.bg(t.hover)).when(Boolean(this.panelDrag), el => el.bg(t.selected))
        .on_mouse_down("left", (event, cx) => this.startPanelResize(id, event, cx))
        .child(div().absolute().left(4).top(0).bottom(0).w(1).bg(t.border))
        .child(div().relative().w(3).h(30).rounded(2).bg(this.panelDrag ? t.accent : t.muted)))
      .child(body.flex_1().min_w(0));
  }

  render(cx) {
    if (key() !== this.context?.key) this.refresh(cx);
    else this.refreshIfDue(cx);
    const t = theme();
    const { changes } = this;
    const ready = Boolean(this.root && this.info && !this.error && !this.operation && !this.loading);
    const enabled = Boolean(ready && this.message.trim() && changes?.stagedCount && !changes.conflicts);
    const { bare: isBare, resize_panel: resizePanel } = props() ?? {};
    const bare = isBare === true;
    const operation = this.operation?.context === this.context ? this.operation : null;
    const rows = changes ? changes.staged.length + changes.working.length : 0;
    const empty = this.error ?? (this.loading ? "載入 Git 狀態中…" : "沒有作用中的資料夾");
    const feedback = operation ? `${operation.label}中…` : this.note?.text;
    const previewLabel = this.open ? `${this.open.staged ? "已暫存" : "未暫存"}差異 · ${this.open.path}` : null;
    const body = v_flex().id("changes").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        if (this.page === "graph" && (this.graph.cancelTag(cx) || this.graph.closeFileDiff(cx))) { this.handle.focus(); cx.stop_propagation(); }
        else if (this.page === "pr" && this.pr.escape(cx)) cx.stop_propagation();
        else if (this.typing) { this.typing = false; this.handle.focus(); cx.stop_propagation(); cx.notify(); }
      })
      .child(h_flex().h(bare ? 32 : 42).flex_none().px(10).gap(8).items_center()
        .when(bare, el => el.text_size(12.5))
        .when(!bare, el => el.border_b(1).border_color(t.border))
        .child(div().font_semibold().child("Git"))
        .child(div().flex_1())
        .when(Boolean(this.context.cwd), el => el.child(this.control(t, "git-refresh", "重新整理", "重新讀取 Git 狀態",
          !operation && !this.loading, cx => { this.refresh(cx, true); cx.notify(); }))))
      .when(Boolean(this.info), el => el.child(this.toolbar(t, ready)))
      .when(!changes || Boolean(this.error), el => el.child(div().p(10).text_color(t.dim).child(empty)))
      .when(Boolean(changes), el => el.child(this.pages(t)))
      .when(Boolean(changes) && this.page === "graph", el => el.child(this.graph.render(t, this.root, this.context.on, this.info)))
      .when(Boolean(changes) && this.page === "pr", el => el.child(this.pr.render(t)))
      .when(Boolean(changes) && this.page === "changes", el => el
        .child(div().flex_1().min_h(54).max_h(rows * 30 + 108).relative().border_b(1).border_color(t.border)
          .child(v_flex().id("changes-list").absolute().inset_0().overflow_y_scroll().p(6).gap(5)
            .child(this.fileGroup(t, true, ready)).child(this.fileGroup(t, false, ready)))
          .child(Scrollbar.vertical("changes-list").absolute().inset_0()))
        .when(changes.limited, el => el.child(div().px(10).py(4).text_size(11).text_color(t.dim).child("僅顯示前 1,000 個變更的檔案")))
        .when(Boolean(previewLabel), el => el.child(div().h(26).flex_none().px(10).truncate().text_size(11).text_color(t.muted)
          .tooltip(previewLabel).child(previewLabel)))
        .child(renderDiff(t, `changes-diff-${this.open?.id ?? "empty"}`, this.diff,
          !this.open && rows > 0 ? "選取檔案以檢視差異" : null)))
      .when(Boolean(changes && feedback), el => el.child(div().id("git-feedback").flex_none().max_h(76).overflow_y_scroll().px(10).py(5).text_size(11)
        .text_color(this.note?.error ? t.ansi1 : t.muted).child(feedback)))
      .when(Boolean(changes) && this.page === "changes", el => el
        .child(h_flex().flex_none().p(10).gap(8).border_t(1).border_color(t.border)
          .child(div().id("commit-message").flex_1().min_w(0).h(32).px(8).flex().items_center().rounded(7).border_1()
            .border_color(this.typing ? t.accent : t.border).cursor_text().on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .child(Input.new(this.input).h_full().text_size(12).text_color(t.foreground)))
          .child(div().h(32).flex().items_center().child(this.control(t, "commit", "提交",
            changes.conflicts ? "請先處理衝突" : "提交已暫存的變更", enabled, cx => this.commit(cx), true)))));
    return resizePanel ? this.dockedPanel(t, body, resizePanel) : body;
  }
}
