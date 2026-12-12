import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { appHome, layout, readTextFile, run, settings, shared } from "herdr";

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
}

export class PanelWidth {
  start(id, event, cx) {
    this.resetRequest = null;
    const node = findNode(layout(), id);
    if (!node || node.hidden) return;
    cx.stop_propagation();
    if (event.click_count === 2) {
      this.finish(cx);
      this.reset(id, cx);
      return;
    }
    const width = this.width ?? node.size?.px;
    if (!Number.isFinite(width)) return;
    this.drag = {
      id, x: event.position.x, width, zoom: settings().zoom, last: Math.round(width),
      min: node.min ?? 1, max: node.max ?? Infinity,
    };
    cx.notify();
  }

  reset(id, cx) {
    const name = shared("layout");
    if (!name) return;
    const request = this.resetRequest = {};
    cx.spawn(async () => {
      // The live layout reports the resized width. Read the default from its source.
      const node = await readTextFile(`${appHome()}/layouts/${name}.json`)
        .then(text => findNode(JSON.parse(text), id)).catch(() => null);
      if (!node || this.resetRequest !== request || shared("layout") !== name) return;
      run("layout.resize", Number.isFinite(node.size?.px) ? { id, px: node.size.px } : { id, weight: node.size?.weight ?? 1 });
    });
  }

  move(x) {
    const drag = this.drag;
    if (!drag) return;
    const width = Math.round(drag.width + (drag.x - x) / drag.zoom);
    const px = Math.max(drag.min, Math.min(drag.max, width));
    if (px === drag.last) return;
    drag.last = px;
    run("layout.resize", { id: drag.id, px });
  }

  finish(cx) {
    if (!this.drag) return;
    this.drag = null;
    cx.notify();
  }

  render(t, body, id) {
    return h_flex().id("files-docked-panel").size_full().min_w(0).min_h(0)
      .on_size_change(({ width }) => { this.width = width > 0 ? width / settings().zoom : undefined; })
      .on_window_mouse_move((event, cx) => {
        if (event.pressed_button === "left") this.move(event.position.x);
        else this.finish(cx);
      })
      .on_window_mouse_up("left", (event, cx) => {
        this.move(event.position.x);
        this.finish(cx);
      })
      .child(div().id("files-panel-width-grip").w(9).h_full().flex_none().relative().flex().items_center().justify_center()
        .cursor_ew_resize().accessibility_label("調整檔案面板寬度").tooltip("左右拖拉調整寬度，點兩下恢復預設")
        .hover(s => s.bg(t.hover)).when(Boolean(this.drag), el => el.bg(t.selected))
        .on_mouse_down("left", (event, cx) => this.start(id, event, cx))
        .child(div().absolute().left(4).top(0).bottom(0).w(1).bg(t.border))
        .child(div().relative().w(3).h(30).rounded(2).bg(this.drag ? t.accent : t.muted)))
      .child(body.flex_1().min_w(0));
  }
}
