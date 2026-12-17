import { div } from "gpui-kit";
import { Button, Scrollbar, Textarea, TextView, h_flex, v_flex } from "gpui-base";

export function prButton(t, id, text, enabled, action, { primary = false, selected = false, danger = false, hint } = {}) {
  return Button.new(id).h(25).px(8).flex_none().flex().items_center().rounded(5).text_size(11)
    .bg(enabled && primary ? t.solid : selected ? t.selected : t.raised)
    .text_color(enabled ? primary ? t.solid_foreground : danger ? t.ansi1 : t.foreground : t.dim)
    .disabled(!enabled).selected(selected)
    .when(selected, el => el.border_1().border_color(t.accent))
    .when(danger && enabled, el => el.border_1().border_color(t.ansi1))
    .when(Boolean(hint), el => el.tooltip(hint).accessibility_label(hint))
    .when(enabled, el => el.cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
      .focus(s => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => { cx.stop_propagation(); action(cx); }))
    .child(text);
}

export function chip(t, text, color) {
  return div().flex_none().px(5).py(1).rounded(4).border_1().border_color(color).text_color(color).text_size(10).child(text);
}

export function ago(value) {
  const at = Date.parse(value ?? "");
  if (!Number.isFinite(at)) return "";
  const minutes = Math.floor((Date.now() - at) / 60000);
  if (minutes < 1) return "剛剛";
  if (minutes < 60) return `${minutes} 分鐘前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小時前`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} 天前`;
  return new Date(at).toISOString().slice(0, 10);
}

/** A vertical scroll area. Give an array to make the rows direct children (for `scroll_to_item`). */
export function scrollArea(id, content, handle = null) {
  const area = v_flex().id(id).absolute().inset_0().overflow_y_scroll().when(Boolean(handle), el => el.track_scroll(handle));
  return div().flex_1().min_h(0).relative()
    .child(Array.isArray(content) ? area.children(content.map(row => row.flex_none())) : area.child(content))
    .child(Scrollbar.vertical(id).absolute().inset_0());
}

/** Markdown as the providers show it: HTML comments (PR templates are full of them) are dropped. */
export function markdown(t, id, text, empty = "沒有內容") {
  const body = String(text ?? "").replace(/<!--[\s\S]*?(?:-->|$)/g, "").trim();
  if (!body) return div().text_size(11.5).text_color(t.dim).child(empty);
  return div().w_full().min_w(0).text_size(12).text_color(t.foreground)
    .child(TextView.markdown(id, body.slice(0, 60000)).selectable(true));
}

/**
 * A Markdown field with a write/preview switch. `state` is a TextareaState made in init;
 * `owner.preview` holds the switch.
 */
export function markdownEditor(t, id, state, owner, { label, busy = false } = {}) {
  const preview = Boolean(owner.preview);
  const toggle = (value, cx) => { owner.preview = value; if (!value) state.focus(); cx.notify(); };
  return v_flex().gap(5)
    .child(h_flex().gap(4).items_center()
      .when(Boolean(label), el => el.child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.muted).child(label)))
      .when(!label, el => el.child(div().flex_1()))
      .child(prButton(t, `${id}-write`, "編輯", !busy, cx => toggle(false, cx), { selected: !preview }))
      .child(prButton(t, `${id}-preview`, "預覽", !busy, cx => toggle(true, cx), { selected: preview })))
    // The wheel over the field scrolls the field only, never the list the field sits in. The field's
    // own scroller is inside this wrapper, so it takes the wheel first and the wrapper stops it there.
    .child(div().on_scroll_wheel((_e, cx) => cx.stop_propagation()).child(preview
      ? div().id(`${id}-preview-box`).min_h(64).max_h(260).overflow_y_scroll().px(8).py(6).rounded(5).border_1().border_color(t.border).bg(t.background)
        .child(markdown(t, `${id}-preview-text`, state.value(), "沒有可預覽的內容"))
      : div().on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(Textarea.new(state).w_full().px(7).py(5).rounded(5).border_1().border_color(t.border)
          .bg(t.background).text_color(t.foreground).text_size(12).disabled(busy))))
    .child(div().text_size(10.5).text_color(t.dim).child("支援 Markdown 語法"));
}
