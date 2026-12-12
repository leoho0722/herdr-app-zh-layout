import { PathBuilder, div } from "gpui-kit";
import { Button, Scrollbar, ScrollHandle, h_flex, v_flex, v_virtual_list } from "gpui-base";
import { settings } from "herdr";
import { git, gitError, commitDiff } from "./git.js";
import { TagForm, tagButton } from "./tag.js";
import { commitTags } from "./tag-refs.js";
import { patchLines, prepareDiff, renderDiff } from "./diff-preview.js";

const PAGE = 150;
const FILE_PAGE = 200;
const LANE = 9;
const COMMIT_HEIGHT = 42;
const EDGE_HEIGHT = 15;
const DETAIL_HEADER = 31;
const DETAIL_DEFAULT = 156;
const DETAIL_MIN = 68;
const DETAIL_DIVIDER = 9;
const HISTORY_MIN = 66;
const HISTORY_FOOTER = 28;
const NOTICE_HEIGHT = 23;
const DETAIL_HEIGHT_KEY = "git-graph-detail-height";
const FORMAT = "%x00%H%x00%h%x00%an%x00%aI%x00%D%x00%P%x00%s";
const COLORS = "red,green,yellow,blue,magenta,cyan";

function graphCells(prefix) {
  const cells = [];
  let column = 0, color = 0;
  for (const token of prefix.match(/\x1b\[[0-9;]*m|./g) ?? []) {
    if (token.startsWith("\x1b")) {
      color = Number(token.slice(2, -1)) - 30;
      continue;
    }
    if (token !== " ") cells.push({ column, color, char: token });
    column++;
  }
  return cells;
}

export function parseHistory(output, limit) {
  const rows = [];
  let count = 0, columns = 1, more = false;
  for (const line of output.split(/\r?\n/)) {
    const [prefix, hash, short, author, date, refs, parents, subject] = line.split("\0");
    const cells = graphCells(prefix);
    if (!cells.length) continue;
    if (hash && count === limit) { more = true; break; }
    if (hash) count++;
    columns = Math.max(columns, cells[cells.length - 1].column + 1);
    const commit = hash ? { hash, short, author, date, refs, parents: parents.split(" ").filter(Boolean), subject } : null;
    rows.push({ cells, commit });
  }
  const heights = rows.map(row => row.commit ? COMMIT_HEIGHT : EDGE_HEIGHT);
  return { rows, heights, columns, count, more };
}

const segments = {
  "|": ["50%", "0%", "50%", "100%"],
  "/": ["100%", "0%", "0%", "100%"],
  "\\": ["0%", "0%", "100%", "100%"],
  "_": ["0%", "100%", "100%", "100%"],
  "-": ["0%", "50%", "100%", "50%"],
  ".": ["0%", "50%", "50%", "100%"],
};
const shape = new Map();

function edge(char, x, color) {
  const segment = segments[char];
  if (!segment) return null;
  if (!shape.has(char)) {
    const [x1, y1, x2, y2] = segment;
    shape.set(char, PathBuilder.stroke(1.5).move_to(x1, y1).line_to(x2, y2).build());
  }
  const width = char === "/" || char === "\\" ? 2 * LANE : LANE;
  return globalThis.window.paint_path(shape.get(char), color).absolute().left(x - width / 2).top(0).w(width).h_full();
}

function lane(t, cells, commit, index) {
  return cells.map(({ column, color, char }) => {
    const x = (column + 1) * LANE;
    const ink = t[`ansi${color}`] ?? t.dim;
    if (char !== "*") return edge(char, x, ink);
    return div().absolute().left(x - 4).top(0).w(8).h_full().flex().items_center().justify_center()
      .when(index > 0 || commit?.parents.length > 0, el => el.child(div().absolute().left(3).w(1.5).bg(t.dim)
        .top(index > 0 ? "0%" : "50%").bottom(commit?.parents.length ? "0%" : "50%")))
      .child(div().size(8).rounded(4).bg(t.accent));
  }).filter(Boolean);
}

function commitRow(t, row, index, width, selected) {
  const { cells, commit } = row;
  const graph = div().relative().flex_none().w(width).h_full().children(lane(t, cells, commit, index));
  if (!commit) return div().h(EDGE_HEIGHT).child(graph);
  const label = commit.subject || "無提交標題";
  return h_flex().h(COMMIT_HEIGHT).w_full().min_w(0).items_center().gap(5).pr(6).rounded(6)
    .when(selected, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
    .cursor_pointer().accessibility_label(`${commit.short} ${label}`).tooltip([label, commit.refs].filter(Boolean).join("\n"))
    .child(graph)
    .child(v_flex().flex_1().min_w(0).items_start().gap(2)
      .child(div().w_full().truncate().font_medium().text_size(12).child(label))
      .child(h_flex().w_full().min_w(0).gap(6).items_center().text_size(10.5)
        .child(div().flex_none().text_color(t.muted).child(commit.short))
        .child(div().flex_1().min_w(0).truncate().text_color(commit.refs ? t.accent : t.muted)
          .child(commit.refs || commit.author))));
}

export class GitGraph {
  constructor() {
    this.limit = PAGE;
    const saved = Number(localStorage.getItem(DETAIL_HEIGHT_KEY));
    if (Number.isFinite(saved) && saved >= DETAIL_MIN) this.detailHeight = saved;
  }

  refresh(root, on, hasHead, cx, force = false) {
    if (this.loading) {
      if (force) this.refreshAgain = true;
      return;
    }
    if (!force && Date.now() < (this.nextRefresh ?? 0)) return;
    this.loading = true;
    this.error = null;
    cx.spawn(async cx => {
      try {
        const result = await git(root, on, ["-c", `log.graphColors=${COLORS}`, "log", "--graph", "--branches", "--remotes", "--tags",
          "--no-patch", "--no-notes", "--no-show-signature", "--color=always", "--decorate=short", "--encoding=UTF-8",
          `--max-count=${this.limit + 1}`, `--format=${FORMAT}`, ...(hasHead ? ["HEAD"] : []), "--"]);
        if (result.code !== 0) throw gitError(result);
        this.history = parseHistory(result.stdout, this.limit);
        if (this.selected) {
          const selectedHash = this.selected.hash;
          this.selected = this.history.rows.find(row => row.commit?.hash === selectedHash)?.commit ?? null;
          if (!this.selected) { this.details = null; this.filePreview = null; }
          else this.loadTags(this.selected, root, on, cx);
        }
      } catch (error) {
        this.error = `無法讀取提交歷史。${error.message ?? error}`;
      } finally {
        this.nextRefresh = Date.now() + 5000;
        this.loading = false;
        if (this.refreshAgain) {
          this.refreshAgain = false;
          this.refresh(root, on, hasHead, cx, true);
        }
        cx.notify();
      }
    });
    cx.notify();
  }

  select(commit, root, on, cx) {
    if (this.selected?.hash === commit.hash || this.tagForm) return;
    this.tagNotice = null;
    this.tags = null;
    this.tagError = null;
    this.selected = commit;
    this.details = null;
    this.filePreview = null;
    this.visibleFiles = FILE_PAGE;
    this.detailsScroll = ScrollHandle.new();
    this.loadTags(commit, root, on, cx);
    cx.spawn(async cx => {
      let details;
      try {
        const [message, files] = await Promise.all([
          git(root, on, ["show", "--no-patch", "--no-notes", "--no-show-signature", "--encoding=UTF-8", "--format=%B", commit.hash, "--"]),
          commitDiff(root, on, commit, ["--name-only", "-z"]),
        ]);
        if (message.code !== 0) throw gitError(message);
        if (files.code !== 0) throw gitError(files);
        details = { message: message.stdout.trim(), paths: files.stdout.split("\0").filter(Boolean) };
      } catch (error) {
        details = { error: `無法讀取提交內容。${error.message ?? error}` };
      }
      if (this.selected?.hash === commit.hash) this.details = details;
      cx.notify();
    });
    cx.notify();
  }

  loadTags(commit, root, on, cx) {
    const request = this.tagRead = {};
    this.tagError = null;
    cx.spawn(async cx => {
      try {
        const tags = await commitTags(root, on, commit.hash);
        if (this.tagRead === request && this.selected?.hash === commit.hash) this.tags = tags;
      } catch (error) {
        if (this.tagRead === request && this.selected?.hash === commit.hash) {
          this.tags = null;
          this.tagError = `無法讀取標籤。${error.message ?? error}`;
        }
      }
      cx.notify();
    });
  }

  beginTag(action, old, commit, root, on, hasHead, cx) {
    this.tagNotice = null;
    this.tagForm = new TagForm({ action, old, commit, root, on,
      onChanged: cx => { this.tags = null; this.tagRead = null; this.refresh(root, on, hasHead, cx, true); },
      onSuccess: message => { this.tagForm = null; this.tagNotice = message; },
    });
    cx.notify();
  }

  cancelTag(cx) {
    if (!this.tagForm || this.tagForm.busy) return false;
    this.tagForm = null;
    cx.notify();
    return true;
  }

  openFileDiff(commit, path, root, on, cx) {
    if (this.selected?.hash !== commit.hash || !this.details?.paths?.includes(path)) return;
    const preview = this.filePreview = { path };
    cx.spawn(async cx => {
      try {
        const result = await commitDiff(root, on, commit, ["--patch"], path);
        if (result.code !== 0) throw gitError(result);
        if (this.filePreview === preview) preview.diff = prepareDiff(patchLines(result.stdout));
      } catch (error) {
        if (this.filePreview === preview) preview.error = `無法讀取此檔案的差異。${error.message ?? error}`;
      }
      if (this.filePreview === preview) cx.notify();
    });
    cx.notify();
  }

  closeFileDiff(cx) {
    if (!this.filePreview) return false;
    this.filePreview = null;
    cx.notify();
    return true;
  }

  detailHeightLimit() {
    const reserved = HISTORY_MIN + DETAIL_DIVIDER + (this.history?.more ? HISTORY_FOOTER : 0) + (this.tagNotice ? NOTICE_HEIGHT : 0);
    return Math.max(DETAIL_HEADER, (this.graphHeight ?? DETAIL_DEFAULT + reserved) - reserved);
  }

  startDetailResize(event, cx) {
    cx.stop_propagation();
    if (event.click_count === 2) {
      this.detailDrag = null;
      this.detailHeight = null;
      localStorage.removeItem(DETAIL_HEIGHT_KEY);
      cx.notify();
      return;
    }
    this.detailDrag = { y: event.position.y, height: this.measuredDetail ?? DETAIL_DEFAULT, zoom: settings().zoom };
    cx.notify();
  }

  resizeDetail(event, cx) {
    const drag = this.detailDrag;
    if (!drag) return;
    if (event.pressed_button !== "left") { this.finishDetailResize(cx); return; }
    const difference = (drag.y - event.position.y) / drag.zoom;
    if (!drag.changed && Math.abs(difference) < 2) return;
    const limit = this.detailHeightLimit();
    if (limit < DETAIL_MIN) return;
    const height = Math.min(limit, Math.max(DETAIL_MIN, Math.round(drag.height + difference)));
    if (!drag.changed && Math.abs(height - drag.height) < 1) return;
    drag.changed = true;
    if (height !== this.detailHeight) { this.detailHeight = height; cx.notify(); }
  }

  finishDetailResize(cx) {
    if (!this.detailDrag) return;
    if (this.detailDrag.changed && this.detailHeight >= DETAIL_MIN) localStorage.setItem(DETAIL_HEIGHT_KEY, String(this.detailHeight));
    this.detailDrag = null;
    cx.notify();
  }

  detailDivider(t) {
    return h_flex().id("git-graph-detail-divider").h(DETAIL_DIVIDER).flex_none().relative()
      .items_center().justify_center().cursor_ns_resize()
      .accessibility_label("調整提交詳細資訊高度").tooltip("上下拖拉調整高度，點兩下恢復預設")
      .hover(s => s.bg(t.hover)).when(Boolean(this.detailDrag), el => el.bg(t.selected))
      .on_mouse_down("left", (event, cx) => this.startDetailResize(event, cx))
      .child(div().absolute().left(0).right(0).top(4).h(1).bg(t.border))
      .child(div().relative().w(30).h(3).rounded(2).bg(this.detailDrag ? t.accent : t.muted));
  }

  render(t, root, on, { hasHead, remotes }) {
    const { history, selected } = this;
    const openTag = (action, old, cx) => this.beginTag(action, old, selected, root, on, hasHead, cx);
    return v_flex().flex_1().min_h(0).overflow_hidden()
      .when(Boolean(this.error), el => el.child(div().px(10).py(6).text_size(11).text_color(t.ansi1).child(this.error)))
      .when(!history?.count && !this.error, el => el.child(div().p(10).text_color(t.dim)
        .child(this.loading || !history ? "載入提交歷史中…" : "尚無提交紀錄")))
      .child(v_flex().id("git-graph-split").flex_1().min_h(0).overflow_hidden()
        .on_size_change(({ height }, cx) => {
          const next = Math.round(height / settings().zoom);
          if (next !== this.graphHeight) { this.graphHeight = next; cx.notify(); }
        })
        .on_window_mouse_move((event, cx) => this.resizeDetail(event, cx))
        .on_window_mouse_up("left", (_event, cx) => this.finishDetailResize(cx))
        .when(Boolean(history?.count), el => el
          .child(this.historyList(t, root, on))
          .when(history.more, el => el.child(h_flex().h(HISTORY_FOOTER).flex_none().px(10).gap(6).items_center().text_size(11)
            .child(div().text_color(t.muted).child(`已顯示 ${history.count} 筆提交`)).child(div().flex_1())
            .child(Button.new("git-history-more").px(7).py(2).rounded(5).bg(t.raised).text_color(t.foreground)
              .when(!this.loading, el => el.cursor_pointer().hover(s => s.bg(t.hover)).on_click((_e, cx) => {
                this.limit += PAGE;
                this.refresh(root, on, hasHead, cx, true);
              })).child(this.loading ? "載入中…" : "載入更多")))))
        .when(Boolean(this.tagNotice), el => el.child(h_flex().h(NOTICE_HEIGHT).flex_none().px(10).items_center().text_size(11)
          .child(div().min_w(0).truncate().text_color(t.muted).tooltip(this.tagNotice).child(this.tagNotice))))
        .when(Boolean(selected) && !this.tagForm, el => el.child(this.detailDivider(t)).child(this.detailPanel(t, selected, openTag,
          cx => { this.loadTags(selected, root, on, cx); cx.notify(); },
          (path, cx) => this.openFileDiff(selected, path, root, on, cx)))))
      .when(Boolean(this.tagForm), el => el.child(this.tagForm.render(t, remotes, cx => this.cancelTag(cx))));
  }

  tagList(t, openTag, retry) {
    const { tags, tagError } = this;
    return v_flex().flex_none().min_h(0).gap(4).pb(5)
      .when(Boolean(tagError), el => el.child(h_flex().gap(6).items_center()
        .child(div().flex_1().min_w(0).truncate().tooltip(tagError).text_size(11).text_color(t.ansi1).child(tagError))
        .child(tagButton(t, "git-tags-retry", "重試", true, retry))))
      .when(Boolean(tags?.length), el => el
        .child(div().flex_none().text_size(11).text_color(t.muted).child(`標籤 · ${tags.length}`))
        .child(v_flex().gap(3)
          .children(tags.map(tag => h_flex().h(27).min_w(0).flex_none().items_center().gap(4)
            .child(div().flex_1().min_w(0).truncate().tooltip(tag.name).text_size(12).child(tag.name))
            .when(tag.symbolic, el => el.child(div().text_size(11).text_color(t.muted).child("符號參照")))
            .when(!tag.symbolic, el => el
              .child(tagButton(t, `git-tag-edit-${tag.name}`, "更名", true, cx => openTag("rename", tag, cx)).accessibility_label(`更名 ${tag.name}`))
              .child(tagButton(t, `git-tag-delete-${tag.name}`, "刪除", true, cx => openTag("delete", tag, cx)).accessibility_label(`刪除 ${tag.name}`)))))));
  }

  historyList(t, root, on) {
    const { rows, heights, columns } = this.history;
    const width = columns * LANE + 8;
    const list = v_virtual_list("git-history", rows.length, heights, index => rows[index].commit?.hash ?? `edge-${index}`,
      range => rows.slice(range.start, range.end).map((row, index) => commitRow(t, row, range.start + index, width,
        this.selected?.hash === row.commit?.hash)))
      .on_item_click((key, cx) => {
        const commit = rows.find(row => row.commit?.hash === key)?.commit;
        if (commit) this.select(commit, root, on, cx);
      });
    return div().flex_1().min_h(0).relative()
      .child(div().id("git-history-x").size_full().overflow_x_scrollbar()
        .child(div().w_full().min_w(width + 156).h_full().child(list.size_full())))
      .child(Scrollbar.vertical("git-history").viewport_from_layout().absolute().inset_0());
  }

  detailPanel(t, commit, openTag, retryTags, openFile) {
    const height = Math.min(this.detailHeight ?? DETAIL_DEFAULT, this.detailHeightLimit()) - DETAIL_HEADER;
    const panel = v_flex().id("git-commit-details").flex_none().min_h(0)
      .on_size_change(({ height }) => { this.measuredDetail = height / settings().zoom; });
    const header = h_flex().h(DETAIL_HEADER).flex_none().px(10).gap(8).items_center().text_size(11);
    const preview = this.filePreview;
    if (preview) {
      return panel.child(header
        .child(tagButton(t, "git-commit-diff-back", "返回", true, cx => this.closeFileDiff(cx)).accessibility_label("返回提交詳細資訊"))
        .child(div().flex_1().min_w(0).truncate().font_medium().tooltip(preview.path).child(preview.path))
        .child(div().flex_none().text_color(t.muted).tooltip(commit.hash).child(commit.short)))
        .when(height > 0, el => el.child(v_flex().h(height).min_h(0).flex_none().border_t(1).border_color(t.border)
          .child(preview.diff ? renderDiff(t, `git-commit-diff-${commit.hash}-${preview.path}`, preview.diff)
            : div().id("git-commit-diff-status").h_full().overflow_y_scroll().p(8).text_size(11)
              .text_color(preview.error ? t.ansi1 : t.muted).child(preview.error ?? "載入檔案差異中…"))));
    }
    return panel.child(header
      .child(div().font_medium().child("提交詳細資訊"))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).tooltip(commit.hash).child(commit.short))
      .child(tagButton(t, "git-new-tag", "新增標籤", true, cx => openTag("create", null, cx))))
      .when(height > 0, el => el.child(this.detailContents(t, commit, height, openTag, retryTags, openFile)));
  }

  detailContents(t, commit, height, openTag, retryTags, openFile) {
    const { details } = this;
    const message = details?.message ?? (commit.subject || "無提交標題");
    const paths = details?.paths ?? [];
    const scrollId = `git-commit-detail-${commit.hash}`;
    const content = v_flex().flex_none().gap(4).px(10).pb(8).text_size(11)
      .when(Boolean(this.tags?.length || this.tagError), el => el.child(this.tagList(t, openTag, retryTags)))
      .child(div().text_color(t.muted).child(`${commit.author} · ${commit.date.replace("T", " ")}`))
      .child(div().child(message.slice(0, 6000)))
      .when(message.length > 6000, el => el.child(div().text_color(t.muted).child("提交訊息已截斷")))
      .when(Boolean(details?.error), el => el.child(div().text_color(t.ansi1).child(details.error)))
      .when(Boolean(details?.paths), el => el.child(div().font_medium().mt(3)
        .child(`${paths.length} 個變更檔案${commit.parents.length > 1 ? " · 相較第一個父提交" : ""}`))
        .children(paths.slice(0, this.visibleFiles).map(path => Button.new(`git-commit-file-${path}`).h(23).min_w(0).px(4).gap(5)
          .flex().items_center().rounded(4).cursor_pointer().tooltip(path).accessibility_label(`查看 ${path} 的差異`)
          .hover(s => s.bg(t.hover)).focus(s => s.bg(t.selected)).on_click((_e, cx) => openFile(path, cx))
          .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(path))
          .child(div().flex_none().text_color(t.muted).child("›"))))
        .when(paths.length > this.visibleFiles, el => el.child(h_flex().items_center().gap(5)
          .child(div().flex_1().text_color(t.muted).child(`已顯示 ${this.visibleFiles}／${paths.length} 個檔案`))
          .child(tagButton(t, "git-commit-files-more", "顯示更多", true, cx => { this.visibleFiles += FILE_PAGE; cx.notify(); })))));
    return div().relative().min_h(0).max_h(height)
      .child(v_flex().id(scrollId).min_h(0).max_h(height).overflow_y_scroll().track_scroll(this.detailsScroll)
        .when(Boolean(this.detailHeight), el => el.h(height)).child(content))
      .child(Scrollbar.vertical(scrollId).mode("hover").absolute().inset_0());
  }
}
