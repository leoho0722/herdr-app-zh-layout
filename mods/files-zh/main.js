// Localized for herdr-zh from Herdr App 0.1.21.
// A lazy file browser for the focused pane's folder, with bounded read-only previews.
import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex, Button, Editor, EditorState, Input, InputState, Scrollbar, VirtualListScrollHandle, v_virtual_list } from "gpui-base";
import { spaces, panes, focused, exec, readTextFile, watchFolder, notify, theme, settings, window, props } from "herdr";
import { isImageExtension, loadImagePreview } from "./image-preview.js";
import { PanelWidth } from "./panel-width.js";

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
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on, space: space?.id };
}
const key = () => JSON.stringify(location());
const under = (root, path) => `${root.endsWith("/") ? root : root + "/"}${path}`;
const parentOf = path => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const normalize = text => text.normalize("NFC").toLowerCase();
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
const PER_FOLDER = 500, TOTAL = 5000, ROW_HEIGHT = 30, PREVIEW_LIMIT = 400000;
const GIT_LABEL = { A: "新增或未追蹤", M: "已修改", D: "已刪除", U: "有衝突" };
const fileIcon = (name, size, color) => svg(`mods/files-zh/${name}.svg`).size(size).flex_none().text_color(color);
const toolIcon = (name, size, color) => svg(`mods/workspace-chrome/${name}.svg`).size(size).flex_none().text_color(color);

function action(t, id, label, hint, click, { selected = false, disabled = false } = {}) {
  return Button.new(`files-${id}`).h(26).px(7).gap(4).flex_none().flex().items_center().rounded(6).text_size(11.5)
    .accessibility_label(hint).tooltip(hint).disabled(disabled)
    .text_color(disabled ? t.dim : selected ? t.foreground : t.muted)
    .when(selected, el => el.bg(t.selected))
    .when(!disabled, el => el.cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground)).focus(s => s.bg(t.selected)))
    .on_click((_e, cx) => { cx.stop_propagation(); click(cx); })
    .child(label);
}

async function directory(path, on) {
  const windowsDirectory = async () => {
    // Windows PowerShell otherwise uses the console code page; exec decodes UTF-8.
    // Links keep directory attributes even when dangling; check their target.
    // Other reparse points (OneDrive's folders) have no LinkType and are folders.
    // PowerShell reads curly single quotes as quotes too, so they're doubled like '.
    const r = await exec("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; dir=($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) } }) | ConvertTo-Json -Compress } '" + path.replace(/['‘’‚‛]/g, "$&$&") + "'"], { on });
    if (r.code !== 0) throw new Error(r.stderr || "無法列出此資料夾");
    const result = JSON.parse(r.stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };
  if (!on && window()?.platform === "windows" && !settings()?.wsl) return windowsDirectory();
  const script = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  let r;
  try { r = await exec("sh", ["-c", script, "files", path], { on }); }
  catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || "無法列出此資料夾");
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  return out;
}

export default class Files extends View {
  init(_props, cx) {
    this.saved = new Map();
    this.panelWidth = new PanelWidth();
    this.handle = cx.focus_handle();
    this.treeScroll = VirtualListScrollHandle.new();
    this.filterScroll = VirtualListScrollHandle.new();
    this.wrap = true;
    this.input = InputState.new({ placeholder: "篩選已載入的檔案…" });
    this.input.on("change", (_e, cx) => {
      this.selected = null;
      if (this.filter) this.filterScroll.scroll_to_item(0);
      cx.notify();
    });
    this.input.on("submit", (_e, cx) => {
      const rows = this.visibleRows();
      this.openRow(rows.find(row => row.path === this.selected) ?? rows[0], cx);
    });
    this.input.on("focus", (_e, cx) => { this.inputFocused = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.inputFocused = false; cx.notify(); });
    this.refresh(cx);
    cx.timer.every(500, cx => this.refreshIfDue(cx));
  }

  refreshIfDue(cx) {
    const active = window()?.active !== false, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (!active || this.loading) return;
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

  current(context) {
    return this.context === context && key() === context.key;
  }

  loadFolder(path, context, cx) {
    if (path && !this.folders.has(path)) return;
    if (this.pending.has(path)) return this.pending.get(path);
    const { on, cwd } = context;
    const current = () => this.current(context) && this.pending.get(path) === request;
    const request = directory(path ? under(cwd, path) : cwd, on).then(entries => {
      if (!current()) return;
      const used = [...this.entries.values()].reduce((n, entries) => n + entries.length, 0) - (this.entries.get(path)?.length ?? 0);
      const capacity = Math.max(0, Math.min(PER_FOLDER, TOTAL - used));
      const visible = entries.slice(0, capacity).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
      this.entries.set(path, visible);
      this.folderErrors.delete(path);
      if (entries.length > capacity) this.limited.add(path);
      else this.limited.delete(path);
      const children = new Set(visible.filter(entry => entry.dir).map(entry => entry.name));
      for (const open of this.folders) {
        if (parentOf(open) === path && !children.has(open.slice(path ? path.length + 1 : 0))) this.collapse(open);
      }
    }).catch(error => {
      if (current()) this.folderErrors.set(path, String(error));
    }).finally(() => {
      if (this.context === context && this.pending.get(path) === request) this.pending.delete(path);
      cx.notify();
    });
    this.pending.set(path, request);
    return request;
  }

  refresh(cx, manual = false) {
    const locationNow = location();
    const { cwd, on } = locationNow, next = JSON.stringify(locationNow);
    const visiting = next !== this.context?.key;
    if (visiting) {
      if (this.context) {
        this.saved.set(this.context.key, { folders: this.folders, file: this.preview?.path, filter: this.input.value(), selected: this.selected });
        this.context.watch?.pending?.cancel();
      }
      const saved = this.saved.get(next);
      this.context = { key: next, cwd, on, dirtyAt: 0 };
      this.root = cwd;
      this.on = on;
      this.entries = new Map();
      this.folders = new Set(saved?.folders);
      this.pending = new Map();
      this.folderErrors = new Map();
      this.limited = new Set();
      this.marks = {};
      const filter = saved?.filter ?? "";
      if (this.input.value() !== filter) this.input.set_value(filter);
      this.selected = saved?.selected ?? null;
      this.loading = this.manualRefresh = false;
      this.show(saved?.file, cx);
    }
    const context = this.context;
    const now = Date.now();
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading) return;
    if (context.catchUp && !context.dirtyAt) context.dirtyAt = now + 1;
    const request = {
      after: visiting || manual ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting,
      urgent: visiting || manual || context.catchUp,
      allowInactive: visiting || manual,
    };
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    this.loading = true;
    this.manualRefresh = manual;
    cx.spawn(async cx => {
      try {
        this.watch(cwd, context, cx);
        const dirtyAtListing = context.dirtyAt;
        for (const path of ["", ...this.folders]) {
          if (!this.current(context)) return;
          await this.loadFolder(path, context, cx);
          if (!path && this.folderErrors.has("")) return;
        }
        if (!this.current(context)) return;
        if (visiting && !this.preview) {
          const rows = this.visibleRows();
          if (rows.length) this.scroll().scroll_to_item(Math.max(0, rows.findIndex(row => row.path === this.selected)));
        }
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
        if (!this.current(context)) return;
        const marks = {};
        let covered = dirtyAtListing;
        if (top?.code === 0) {
          const root = top.stdout.trim();
          const scan = await repoStatus(root, on, request, cx, () => this.context === context);
          if (!scan || !this.current(context)) return;
          const { status, started, pollAt, watchAt } = scan;
          context.lastStatus = started;
          context.pollAt = pollAt;
          context.watchAt = watchAt;
          covered = Math.min(dirtyAtListing, started);
          if (request.urgent && request.after > started) context.catchUp = true;
          if (status?.code === 0) for (const entry of status.stdout.split("\0").filter(Boolean).slice(0, TOTAL)) {
            const xy = entry.slice(0, 2);
            marks[under(root, entry.slice(3))] = xy === "??" || xy.includes("A") ? "A" : xy.includes("U") ? "U" : xy.includes("D") ? "D" : "M";
          }
        } else {
          context.watchAt = Date.now();
        }
        if (!this.current(context)) return;
        if (context.dirtyAt <= covered) context.dirtyAt = 0;
        this.marks = marks;
      } finally {
        if (this.context === context) this.loading = this.manualRefresh = false;
        cx.notify();
      }
    });
  }

  collapse(path) {
    for (const folder of this.folders) {
      if (path && folder !== path && !folder.startsWith(path + "/")) continue;
      this.folders.delete(folder);
      this.entries.delete(folder);
      this.pending.delete(folder);
      this.folderErrors.delete(folder);
      this.limited.delete(folder);
    }
  }

  expand(path, cx) {
    if (this.folders.has(path)) return;
    this.folders.add(path);
    const context = this.context;
    cx.spawn(cx => this.loadFolder(path, context, cx));
  }

  show(path, cx) {
    this.preview?.code?.release();
    const released = this.preview?.image?.release();
    this.preview = path ? { path } : null;
    if (!path) return released;
    const preview = this.preview;
    const context = this.context, root = this.root, on = this.on;
    const current = () => this.preview === preview && this.current(context);
    const name = path.split("/").pop();
    const ext = name.includes(".") ? name.split(".").pop().toLowerCase() : "txt";
    preview.isImage = isImageExtension(ext);
    cx.spawn(async cx => {
      try {
        const absolute = under(root, path);
        if (preview.isImage) {
          const result = await loadImagePreview(absolute, ext, on, current);
          if (!result) return;
          if (!current()) { await result.release?.(); return; }
          if (result.error) preview.error = result.error;
          else preview.image = result;
          return;
        }
        const text = await readTextFile(absolute, { on });
        if (!current()) return;
        if (text === null) { preview.error = "找不到此檔案"; return; }
        if (text.includes("\0")) { preview.error = "二進位檔案無法預覽"; return; }
        if (text.length === 0) { preview.empty = true; return; }
        const t = theme();
        preview.truncated = text.length > PREVIEW_LIMIT;
        preview.code = EditorState.new({ language: LANG[ext] ?? ext, readonly: true, soft_wrap: this.wrap,
          value: preview.truncated ? text.slice(0, PREVIEW_LIMIT) : text,
          syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 } });
      } catch {
        if (current()) preview.error = preview.isImage ? "無法讀取此圖片的預覽。"
          : "無法預覽此檔案。檔案可能過大、無法讀取，或編碼不支援。";
      }
      finally { cx.notify(); }
    });
  }

  close() {
    return this.show(null);
  }

  visibleRows() {
    const rows = [], query = normalize(this.filter);
    const walk = (parent, depth) => {
      if (depth > 40) return;
      for (const entry of this.entries.get(parent) ?? []) {
        const path = parent ? `${parent}/${entry.name}` : entry.name;
        const open = entry.dir && this.folders.has(path);
        if (!query || normalize(path).includes(query)) rows.push({ ...entry, path, parent, open, depth });
        if (open) walk(path, depth + 1);
      }
    };
    walk("", 0);
    return rows;
  }

  get filter() {
    return this.input.value().trim();
  }

  scroll() {
    return this.filter ? this.filterScroll : this.treeScroll;
  }

  selectRow(rows, index) {
    const row = rows[index];
    if (!row) return;
    this.selected = row.path;
    const scroll = this.scroll(), top = scroll.offset().y, height = scroll.viewport_size().height;
    if (index * ROW_HEIGHT < top || (index + 1) * ROW_HEIGHT > top + height) scroll.scroll_to_item(index, "center");
  }

  clearFilter() {
    this.input.set_value("");
    this.selected = null;
  }

  openRow(row, cx) {
    if (!row) return;
    this.input.blur();
    this.handle.focus();
    if (!row.dir) {
      this.selected = row.path;
      this.show(row.path, cx);
    } else if (this.filter) {
      this.clearFilter();
      this.expand(row.path, cx);
      const rows = this.visibleRows();
      this.selectRow(rows, rows.findIndex(item => item.path === row.path));
    } else {
      this.selected = row.path;
      if (row.open) this.collapse(row.path);
      else this.expand(row.path, cx);
    }
    cx.notify();
  }

  back(cx) {
    this.show(null);
    this.handle.focus();
    const rows = this.visibleRows();
    this.selectRow(rows, rows.findIndex(row => row.path === this.selected));
    cx.notify();
  }

  onKey(event, cx) {
    const { key, keystroke } = event;
    if (keystroke === "escape" && this.preview) {
      cx.stop_propagation();
      this.back(cx);
      return;
    }
    if (this.preview || (!this.handle.is_focused() && !this.inputFocused)) return;
    if ((keystroke === "cmd-f" || keystroke === "ctrl-f") && this.root) {
      cx.stop_propagation();
      this.input.focus();
      return;
    }
    if (keystroke === "escape" && this.input.value()) {
      cx.stop_propagation();
      this.clearFilter();
      cx.notify();
      return;
    }
    if (keystroke !== key || !["up", "down", "left", "right", "enter"].includes(key)) return;
    if (this.inputFocused && !["up", "down"].includes(key)) return;
    if (this.filter && (key === "left" || key === "right")) return;
    const rows = this.visibleRows();
    if (!rows.length) return;
    const index = rows.findIndex(row => row.path === this.selected);
    const row = rows[index];
    cx.stop_propagation();
    if (key === "enter") {
      this.openRow(row ?? rows[0], cx);
    } else if (key === "up" || key === "down") {
      this.selectRow(rows, index < 0 ? 0 : Math.max(0, Math.min(rows.length - 1, index + (key === "up" ? -1 : 1))));
    } else if (key === "right" && row?.dir) {
      if (!row.open) this.expand(row.path, cx);
      else if (rows[index + 1]?.parent === row.path) this.selectRow(rows, index + 1);
    } else if (key === "left" && row) {
      if (row.open) this.collapse(row.path);
      else this.selectRow(rows, rows.findIndex(item => item.path === row.parent));
    }
    cx.notify();
  }

  row(t, row, filtering) {
    const { dir, path, parent, open, depth, name } = row;
    const mark = this.marks[under(this.root, path)];
    const error = open && this.folderErrors.get(path);
    const status = error ? "讀取失敗" : open && this.pending.has(path) && !this.entries.has(path) ? "載入中…" :
      open && this.entries.get(path)?.length === 0 && !this.limited.has(path) ? "空資料夾" : "";
    const hint = [path, GIT_LABEL[mark], error || status].filter(Boolean).join(" · ");
    const selected = this.selected === path;
    const markColor = mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : t.blocked;
    return h_flex().id(path).w_full().min_w(0).h(ROW_HEIGHT).items_center().px(7).gap(6).rounded(6)
      .pl(filtering ? 7 : 7 + Math.min(depth, 7) * 13).cursor_pointer().hover(s => s.bg(t.hover))
      .role(filtering ? "list_box_option" : "tree_item").aria_selected(selected)
      .when(selected, el => el.bg(t.selected).aria_active_descendant())
      .accessibility_label(hint).tooltip(hint)
      .when(!filtering, el => el.child(dir ? fileIcon(`chevron-${open ? "down" : "right"}`, 12, t.muted) : div().w(12).flex_none()))
      .child(fileIcon(dir ? "folder" : "file", 14, dir ? t.accent : t.muted))
      .child(div().flex_1().min_w(0).truncate().when(dir, el => el.font_medium()).child(name))
      .when(filtering && Boolean(parent), el => el.child(div().min_w(0).max_w(100).truncate().text_size(11).text_color(t.muted).child(parent)))
      .when(Boolean(status), el => el.child(div().flex_none().text_size(11).text_color(error ? t.ansi1 : t.muted).child(status)))
      .when(Boolean(mark), el => el.child(div().w(18).h(18).flex_none().flex().items_center().justify_center().rounded(4)
        .bg(t.raised).text_size(10.5).font_semibold().text_color(markColor).child(mark)));
  }

  tree(t) {
    const rows = this.visibleRows(), filtering = Boolean(this.filter), context = this.context;
    const id = filtering ? "files-results" : "files-tree";
    const error = this.folderErrors.get("");
    const loading = this.pending.has("") && !this.entries.has("");
    const empty = !this.root ? "切換至有工作資料夾的窗格" : error ? "無法讀取工作資料夾" :
      loading || !this.entries.has("") ? "載入檔案中…" : filtering ? "找不到符合的項目" : "這個資料夾是空的";
    return v_flex().flex_1().min_h(0).min_w(0)
      .when(Boolean(error) && rows.length > 0, el => el.child(div().flex_none().px(12).py(4).truncate()
        .text_size(11.5).text_color(t.ansi1).tooltip(error).child("重新整理失敗 · 顯示上次讀取的清單")))
      .child(rows.length ? div().flex_1().min_h(0).min_w(0).relative().overflow_hidden().mx(6).mt(5)
        .role(filtering ? "list_box" : "tree").accessibility_label(filtering ? "篩選結果" : "檔案清單")
        .child(v_virtual_list(id, rows.length, ROW_HEIGHT, index => rows[index].path,
          range => rows.slice(range.start, range.end).map(row => this.row(t, row, filtering)))
          .track_scroll(this.scroll()).on_item_click((path, cx) => {
            if (!this.current(context) || this.preview) return;
            this.openRow(rows.find(row => row.path === path), cx);
          }).size_full())
        .child(Scrollbar.vertical(id).viewport_from_layout().absolute().inset_0())
        : this.message(t, empty, error, error ? cx => this.reload(cx) : null))
      .when(this.entries.has(""), el => el.child(h_flex().h(27).flex_none().px(12).gap(8).items_center().border_t(1).border_color(t.border)
        .text_size(11).text_color(t.muted)
        .child(div().flex_1().min_w(0).truncate().child(filtering ? `${rows.length} 筆結果` : `${rows.length} 個項目`))
        .when(this.manualRefresh, el => el.child("重新整理中…"))
        .when(this.limited.size > 0, el => el.child(div().flex_none()
          .tooltip("每個資料夾最多顯示 500 個項目，合計最多 5,000 個項目").child("已達顯示上限")))));
  }

  message(t, title, detail, retry) {
    return v_flex().flex_1().min_w(0).min_h(0).items_center().justify_center().gap(7).p(12).overflow_hidden()
      .child(toolIcon("file-text", 22, t.muted))
      .child(div().max_w_full().text_color(t.muted).text_center().child(title))
      .when(Boolean(detail), el => el.child(div().max_w_full().truncate().text_size(11).text_color(t.dim).tooltip(detail).child(detail)))
      .when(Boolean(retry), el => el.child(action(t, "retry", "重試", title, retry)));
  }

  reload(cx) {
    this.refresh(cx, true);
    cx.notify();
  }

  browser(t, header) {
    const root = this.root;
    const label = root?.split(/[\\/]/).filter(Boolean).pop() ?? root;
    return v_flex().flex_1().min_w(0).min_h(0)
      .child(header.child(div().flex_1().font_semibold().child("檔案"))
        .when(Boolean(root), el => el
          .child(action(t, "collapse", "收合全部", "收合所有資料夾", cx => {
            this.collapse(""); cx.notify();
          }, { disabled: !this.folders.size }))
          .child(action(t, "refresh", "重新整理", "重新讀取檔案清單", cx => this.reload(cx), { disabled: this.loading }))))
      .when(Boolean(root), el => el.child(v_flex().flex_none().min_w(0).px(10).pt(3).pb(8).gap(8).border_b(1).border_color(t.border)
        .child(h_flex().min_w(0).gap(7).items_center().tooltip(root)
          .child(fileIcon("folder", 16, t.accent))
          .child(v_flex().flex_1().min_w(0).gap(2)
            .child(div().truncate().font_medium().child(label))
            .child(div().truncate().text_size(11).text_color(t.muted).child(root))))
        .child(h_flex().id("files-filter").h(30).min_w(0).px(7).gap(6).items_center().rounded(6).bg(t.raised).border_1()
          .border_color(this.inputFocused ? t.accent : t.border)
          .child(toolIcon("search", 13, t.muted))
          .child(Input.new(this.input).flex_1().min_w(0).h_full().text_size(12).text_color(t.foreground).accessibility_label("篩選已載入的檔案"))
          .when(Boolean(this.input.value()), el => el.child(action(t, "clear", toolIcon("x", 12, t.muted), "清除篩選", cx => {
            this.clearFilter();
            this.input.focus();
            cx.notify();
          }))))))
      .child(this.tree(t));
  }

  filePreview(t, header) {
    const { path, code, error, empty, truncated, image: picture, isImage } = this.preview;
    const absolute = under(this.root, path);
    const fullPath = /^(?:[A-Z]:[\\/]|\\\\)/i.test(this.root) ? absolute.replaceAll("/", "\\") : absolute;
    const name = path.split("/").pop();
    return v_flex().flex_1().min_w(0).min_h(0)
      .child(header.child(action(t, "back", h_flex().gap(3).items_center()
        .child(toolIcon("chevron-left", 13, t.muted)).child("檔案"), "返回檔案清單（Esc）", cx => this.back(cx)))
        .child(div().flex_1())
        .when(!isImage, el => el.child(action(t, "wrap", "自動換行", this.wrap ? "關閉自動換行" : "開啟自動換行", cx => {
          this.wrap = !this.wrap;
          code.set_soft_wrap(this.wrap);
          cx.notify();
        }, { selected: Boolean(code) && this.wrap, disabled: !code })))
        .child(action(t, "copy-path", "複製路徑", "複製完整檔案路徑", cx => {
          cx.write_to_clipboard(fullPath);
          notify({ title: "已複製檔案路徑" });
        })))
      .child(h_flex().flex_none().min_w(0).px(12).pt(4).pb(9).gap(8).items_center().border_b(1).border_color(t.border)
        .child(fileIcon("file", 17, t.accent))
        .child(v_flex().flex_1().min_w(0).gap(2).tooltip(fullPath)
          .child(div().truncate().font_semibold().child(name))
          .child(div().truncate().text_size(11).text_color(t.muted).child(parentOf(path) || this.root)))
        .child(div().flex_none().text_size(11).text_color(t.muted).child("唯讀")))
      .child(picture ? v_flex().flex_1().min_w(0).min_h(0).p(12).overflow_hidden()
        .child(image(picture.source).id(picture.source).w_full().flex_1().min_h(0))
        : code ? Editor.new(code).font_family(settings().font_family).text_size(settings().font_size).flex_1().min_w(0).min_h(0)
        : this.message(t, error ?? (empty ? "這個檔案沒有內容" : "載入預覽中…"), null, error ? cx => { this.show(path, cx); cx.notify(); } : null))
      .when(truncated, el => el.child(div().flex_none().px(12).py(4).border_t(1).border_color(t.border)
        .text_size(11).text_color(t.muted).child("僅預覽檔案開頭的 400,000 個字元")));
  }

  render(cx) {
    if (key() !== this.context?.key) this.refresh(cx);
    else this.refreshIfDue(cx);
    const t = theme(), { bare: isBare, resize_panel: resizePanel } = props() ?? {};
    const bare = isBare === true;
    const header = h_flex().h(bare ? 34 : 42).flex_none().min_w(0).px(10).gap(4).items_center();
    const body = v_flex().id("files").size_full().min_w(0).min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .track_focus(this.handle).tab_stop(true).on_key_down((event, cx) => this.onKey(event, cx))
      .child(this.preview ? this.filePreview(t, header) : this.browser(t, header));
    return resizePanel ? this.panelWidth.render(t, body, resizePanel) : body;
  }
}
