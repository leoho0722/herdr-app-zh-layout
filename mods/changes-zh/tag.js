import { div } from "gpui-kit";
import { Button, Input, InputState, h_flex, v_flex } from "gpui-base";
import { changeTag, syncTag } from "./tag-refs.js";

const ACTIONS = {
  create: { title: "新增標籤", verb: "建立", local: "建立標籤", synced: "建立並推送", question: "要一起推送到遠端嗎？", sync: "一起推送" },
  rename: { title: "編輯標籤", verb: "更名", local: "儲存新名稱", synced: "更名並同步", question: "要同步遠端標籤名稱嗎？", sync: "同步更名" },
  delete: { title: "刪除標籤", verb: "刪除", local: "刪除標籤", synced: "刪除本機與遠端", question: "要一起刪除遠端標籤嗎？", sync: "同步刪除" },
};

export function tagButton(t, id, text, enabled, action, primary = false, selected = false) {
  return Button.new(id).h(25).px(8).flex_none().flex().items_center().rounded(5).text_size(11)
    .bg(enabled && primary ? t.solid : selected ? t.selected : t.raised)
    .text_color(enabled ? primary ? t.solid_foreground : t.foreground : t.dim)
    .disabled(!enabled).selected(selected)
    .when(selected, el => el.border_1().border_color(t.accent))
    .when(enabled, el => el.cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
      .focus(s => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => action(cx)))
    .child(text);
}

export class TagForm {
  constructor({ action, commit, old, root, on, onChanged, onSuccess }) {
    this.action = action;
    this.labels = ACTIONS[action];
    this.commit = commit;
    this.old = old;
    this.root = root;
    this.on = on;
    this.onChanged = onChanged;
    this.onSuccess = onSuccess;
    this.remotes = [];
    this.push = false;
    if (action !== "delete") {
      this.input = InputState.new({ value: old?.name ?? "", placeholder: "例如 v1.2.0" });
      this.input.on("change", (_e, cx) => {
        if (!this.busy) this.error = null;
        cx.notify();
      });
      this.input.on("submit", (_e, cx) => this.submit(cx));
      this.input.focus();
      if (old) this.input.set_selected_range({ start: 0, end: old.name.length });
    }
  }

  get name() { return this.applied?.name ?? this.input?.value().trim() ?? null; }

  get remoteName() {
    if (!this.push) return null;
    if (this.remotes.length === 1) return this.remotes[0];
    return this.remotes.includes(this.remote) ? this.remote : null;
  }

  get canSubmit() {
    const valid = this.action === "delete" || (this.name && this.name !== this.old?.name);
    return Boolean(!this.busy && valid && (!this.push || this.remoteName));
  }

  localSummary(name) {
    if (this.action === "delete") return `已在本機刪除 ${this.old.name}`;
    if (this.action === "rename") return `已在本機將 ${this.old.name} 更名為 ${name}`;
    return `已在本機建立 ${name}`;
  }

  submit(cx) {
    if (!this.canSubmit) return;
    const { name, remoteName: remote, root, on, commit, old, labels } = this;
    const summary = this.localSummary(name);
    this.error = null;
    this.busy = this.applied ? "同步中…" : `${labels.verb}中…`;
    cx.spawn(async cx => {
      try {
        if (!this.applied) {
          await changeTag(root, on, commit, old, name);
          this.applied = { name };
          this.onChanged(cx);
        }
        if (remote) {
          this.busy = "同步中…";
          cx.notify();
          await syncTag(root, on, commit, old, name, remote);
        }
        this.onSuccess(remote ? `${summary}，並同步至 ${remote}` : summary);
      } catch (error) {
        const failure = this.action === "create" ? "推送失敗" : "同步遠端失敗";
        const prefix = this.applied ? `${summary}。${failure}` : `${labels.verb}標籤失敗`;
        this.error = `${prefix}：${error.message ?? error}`;
      } finally {
        this.busy = null;
        cx.notify();
      }
    });
    cx.notify();
  }

  render(t, remotes, close) {
    this.remotes = remotes;
    const { labels, old, applied } = this;
    const editable = !this.busy && !applied;
    const deleting = this.action === "delete";
    const submit = applied ? "重試同步" : this.push ? labels.synced : labels.local;
    const fields = v_flex().id("git-tag-fields").flex_initial().min_h(0).max_h(186).overflow_y_scroll().gap(6)
      .when(Boolean(old), el => el.child(div().text_size(12).font_medium().truncate().tooltip(old.name)
        .child(deleting ? `要刪除 ${old.name} 嗎？` : `原名稱：${old.name}`)))
      .when(Boolean(applied?.name), el => el.child(div().text_size(12).font_medium().truncate().tooltip(applied.name).child(applied.name)))
      .when(Boolean(this.input) && !applied, el => el
        .child(div().text_size(11).text_color(t.muted).child(old ? "新名稱" : "標籤名稱"))
        .child(Input.new(this.input).h(29).px(7).rounded(5).border_1().border_color(t.border)
          .bg(t.background).text_color(t.foreground).text_size(12).disabled(Boolean(this.busy)).accessibility_label(old ? "新標籤名稱" : "標籤名稱")))
      .when(!applied, el => el
        .child(div().text_size(11).text_color(t.muted).child(labels.question))
        .child(h_flex().gap(5).items_center()
          .child(tagButton(t, "git-tag-local", "僅在本機", editable, cx => { this.push = false; cx.notify(); }, false, !this.push))
          .child(tagButton(t, "git-tag-with-push", labels.sync, editable && remotes.length > 0, cx => { this.push = true; cx.notify(); }, false, this.push)))
        .when(!remotes.length, el => el.child(div().text_size(11).text_color(t.muted).child("尚未設定遠端"))))
      .when(this.push && remotes.length > 0, el => el
        .child(div().text_size(11).text_color(t.muted).child(this.remoteName ? `遠端：${this.remoteName}` : "選擇要同步的遠端"))
        .when(remotes.length > 1, el => el.child(v_flex().id("git-tag-remotes").max_h(64).overflow_y_scroll().gap(3)
          .children(remotes.map(name => tagButton(t, `git-tag-remote-${name}`, name, !this.busy,
            cx => { this.remote = name; cx.notify(); }, false, this.remote === name))))))
      .when(Boolean(this.error), el => el.child(div().text_size(11).text_color(t.ansi1).child(this.error)));
    return v_flex().flex_initial().min_h(0).gap(5).px(9).pb(7).border_t(1).border_color(t.border)
      .child(h_flex().h(27).flex_none().items_center().gap(7).text_size(11)
        .child(div().font_medium().child(labels.title))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).tooltip(this.commit.hash).child(this.commit.short)))
      .child(fields)
      .child(h_flex().h(29).flex_none().gap(5).justify_end().items_center()
        .child(tagButton(t, "git-tag-close", applied ? "關閉" : "取消", !this.busy, close))
        .child(tagButton(t, "git-tag-submit", this.busy ?? submit, this.canSubmit, cx => this.submit(cx), !deleting)
          .when(deleting && this.canSubmit, el => el.border_1().border_color(t.ansi1))));
  }
}
