import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { settings } from "herdr";
import { DEFAULT_SIDEBAR_WIDTH, MIN_EXPANDED_SIDEBAR_WIDTH, resizeSidebar } from "./sidebar.js";

function boundedWidth(width, min, max) {
  return Math.max(min, Math.min(max, Math.round(width)));
}

export class SidebarWidth {
  start(node, event, cx) {
    cx.stop_propagation();
    const min = Math.max(MIN_EXPANDED_SIDEBAR_WIDTH, node?.min ?? 0);
    const max = node?.max ?? Infinity;
    if (event.click_count === 2) {
      this.finish(cx);
      resizeSidebar(boundedWidth(DEFAULT_SIDEBAR_WIDTH, min, max));
      return;
    }
    const width = this.width ?? node?.size?.px ?? DEFAULT_SIDEBAR_WIDTH;
    this.drag = {
      x: event.position.x, width, zoom: settings().zoom, min, max,
      last: boundedWidth(width, min, max),
    };
    cx.notify();
  }

  move(x) {
    const drag = this.drag;
    if (!drag) return;
    const px = boundedWidth(drag.width + (x - drag.x) / drag.zoom, drag.min, drag.max);
    if (px === drag.last) return;
    drag.last = px;
    resizeSidebar(px);
  }

  finish(cx) {
    if (!this.drag) return;
    this.drag = null;
    cx.notify();
  }

  render(t, body, node, part) {
    return h_flex().id(`sidebar-width-${part}`).size_full().min_w(0).min_h(0)
      .on_size_change(({ width }) => { this.width = width > 0 ? width / settings().zoom : undefined; })
      .on_window_mouse_move((event, cx) => {
        if (event.pressed_button === "left") this.move(event.position.x);
        else this.finish(cx);
      })
      .on_window_mouse_up("left", (event, cx) => {
        this.move(event.position.x);
        this.finish(cx);
      })
      .child(body.flex_1().min_w(0))
      .child(div().id(`sidebar-width-grip-${part}`).w(9).h_full().flex_none().relative().flex().justify_center()
        .cursor_ew_resize().accessibility_label("調整左側欄寬度").tooltip("左右拖拉調整寬度，點兩下恢復預設")
        .hover(s => s.bg(t.hover)).when(Boolean(this.drag), el => el.bg(t.selected))
        .on_mouse_down("left", (event, cx) => this.start(node, event, cx))
        .child(div().absolute().left(4).top(0).bottom(0).w(1).bg(t.border))
        .when(part === "agents", el => el.child(div().relative().mt(8).w(3).h(30).rounded(2)
          .bg(this.drag ? t.accent : t.muted))));
  }
}
