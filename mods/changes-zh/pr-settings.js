import { div } from "gpui-kit";
import { Input, InputState, h_flex, v_flex } from "gpui-base";
import { KINDS, KIND_ORDER, cleanProvider } from "./pr-remote.js";
import { KEYCHAIN_SERVICE, keychainAvailable } from "./pr-keychain.js";
import { ITEM_KINDS, cleanKeychainItem, describeKeychainItem } from "./pr-keychain-parse.js";
import { prButton } from "./pr-ui.js";

const TOKEN_HELP = {
  github: "權杖需要 Pull requests 讀寫權限（classic 權杖勾選 repo）。",
  gitlab: "權杖需要 api 範圍。",
  gitea: "權杖需要 repository 讀寫權限與 user 讀取權限。",
};

/**
 * The add/edit form for one Git provider. Its text states are made here: open it from an event.
 * The token comes from one of two places: typed in ("input"), or an existing Keychain item ("item").
 */
export class ProviderForm {
  constructor({ provider, detected, mode }) {
    this.original = provider ?? null;
    this.keychain = keychainAvailable();
    this.kind = provider?.kind ?? detected?.kind ?? null;
    this.mode = this.keychain && (mode === "item" || (!mode && provider?.tokenIn === "keychain-item")) ? "item" : "input";
    this.url = InputState.new({ value: provider?.url ?? detected?.url ?? "", placeholder: "https://git.example.com" });
    // In the Keychain the token never comes back into a field: leaving it empty keeps it.
    const kept = this.keychain ? provider?.tokenIn === "keychain" || Boolean(provider?.token) : false;
    this.hasToken = kept;
    this.token = InputState.new({
      value: this.keychain ? "" : provider?.token ?? "",
      placeholder: kept ? "已存入鑰匙圈，留空則保留" : "貼上存取權杖",
    });
    this.token.set_masked(true);
    this.masked = true;
    const item = provider?.keychainItem;
    this.itemKind = item?.kind ?? "generic";
    this.itemPort = item?.port ?? null;
    this.itemService = InputState.new({ value: item?.service ?? "", placeholder: "服務名稱，或網際網路密碼的伺服器" });
    this.itemAccount = InputState.new({ value: item?.account ?? "", placeholder: "帳號（選填）" });
    this.aliases = InputState.new({ value: (provider?.aliases ?? detected?.aliases ?? []).join(", "), placeholder: "例如 github-work，以逗號分隔" });
    for (const state of this.states()) {
      state.on("change", (_e, cx) => { this.error = null; this.result = null; cx.notify(); });
    }
    this.found = null;
    if (mode === "input") this.token.focus();
    else if (mode !== "item") this.url.focus();
  }

  states() { return [this.url, this.token, this.itemService, this.itemAccount, this.aliases]; }

  /** The Keychain item the fields name, or null. */
  item() {
    return cleanKeychainItem({ kind: this.itemKind, service: this.itemService.value(), account: this.itemAccount.value(), port: this.itemPort });
  }

  values() {
    const base = { id: this.original?.id, kind: this.kind, url: this.url.value(), aliases: this.aliases.value() };
    if (this.mode === "item") return { ...base, token: "", tokenIn: "keychain-item", keychainItem: this.item() };
    return { ...base, token: this.token.value() };
  }

  /** The token typed into the form, if any (input mode only). */
  typedToken() { return this.mode === "input" ? this.token.value().trim() : ""; }

  /** The cleaned provider, or null with `error` set for the form to show. */
  check() {
    if (this.mode === "item" && !this.item()) {
      this.error = "請從搜尋結果選擇鑰匙圈項目，或輸入服務名稱";
      return null;
    }
    const { provider, error } = cleanProvider(this.values());
    this.error = error ?? null;
    return provider ?? null;
  }

  pick(item, cx) {
    this.itemKind = item.kind;
    this.itemPort = item.port ?? null;
    this.itemService.set_value(item.service);
    this.itemAccount.set_value(item.account);
    this.error = null;
    this.result = null;
    cx.notify();
  }

  release() {
    for (const state of this.states()) state.release();
  }

  render(t, { onSave, onCancel, onDelete, onTest, onSearch }) {
    const busy = Boolean(this.busy);
    const field = (label, input, help) => v_flex().gap(4)
      .child(div().text_size(11).text_color(t.muted).child(label))
      .child(input)
      .when(Boolean(help), el => el.child(div().text_size(10.5).text_color(t.dim).child(help)));
    const box = state => Input.new(state).h(29).px(7).rounded(5).border_1().border_color(t.border)
      .bg(t.background).text_color(t.foreground).text_size(12).disabled(busy);
    const setMode = (mode, cx) => {
      this.mode = mode;
      this.error = null;
      this.result = null;
      if (mode === "item" && !this.found && !this.busy) onSearch(cx);
      cx.notify();
    };
    const chosen = this.item();
    return v_flex().gap(9).p(10).rounded(7).border_1().border_color(t.border).bg(t.surface)
      .child(div().font_medium().text_size(12.5).child(this.original ? "編輯 Git Provider" : "新增 Git Provider"))
      .child(field("類型", h_flex().gap(5).flex_wrap()
        .children(KIND_ORDER.map(kind => prButton(t, `pr-kind-${kind}`, KINDS[kind].label, !busy,
          cx => { this.kind = kind; this.error = null; this.result = null; cx.notify(); }, { selected: this.kind === kind })))))
      .child(field("網址", box(this.url).accessibility_label("Provider 網址"), "網站位址，例如 https://github.com 或 https://example.com/gitea"))
      .when(this.keychain, el => el.child(field("權杖來源", h_flex().gap(5)
        .child(prButton(t, "pr-token-mode-input", "手動輸入", !busy, cx => setMode("input", cx), { selected: this.mode === "input" }))
        .child(prButton(t, "pr-token-mode-item", "鑰匙圈項目", !busy, cx => setMode("item", cx), { selected: this.mode === "item" })))))
      .when(this.mode === "input", el => el
        .child(field("存取權杖", h_flex().gap(5).items_center()
          .child(box(this.token).flex_1().min_w(0).accessibility_label("存取權杖"))
          .child(prButton(t, "pr-token-mask", this.masked ? "顯示" : "隱藏", true,
            cx => { this.masked = !this.masked; this.token.set_masked(this.masked); cx.notify(); })),
          [this.kind ? TOKEN_HELP[this.kind] : "",
            this.keychain ? `權杖會存入 macOS 鑰匙圈（服務名稱 ${KEYCHAIN_SERVICE}）。` : "權杖會存在 Herdr 設定目錄的模組資料中，只有目前使用者可以讀取。"]
            .filter(Boolean).join("")))
        .when(this.hasToken, el => el.child(h_flex().gap(6).items_center()
          .child(div().flex_1().min_w(0).text_size(10.5).text_color(this.clearToken ? t.ansi1 : t.muted)
            .child(this.clearToken ? "儲存後會從鑰匙圈移除權杖" : "鑰匙圈中已有這個 Provider 的權杖"))
          .child(prButton(t, "pr-token-clear", this.clearToken ? "保留權杖" : "移除權杖", !busy,
            cx => { this.clearToken = !this.clearToken; cx.notify(); }, { danger: !this.clearToken })))))
      .when(this.mode === "item", el => el.child(this.itemFields(t, box, field, busy, chosen, onSearch)))
      .child(field("其他主機名稱（選填）", box(this.aliases).accessibility_label("其他主機名稱"),
        "遠端使用 SSH 別名或其他網域時，填入後也會對應到這個 Provider"))
      .when(Boolean(this.result), el => el.child(div().text_size(11).text_color(this.result.error ? t.ansi1 : t.ansi2).child(this.result.text)))
      .when(Boolean(this.error), el => el.child(div().text_size(11).text_color(t.ansi1).child(this.error)))
      .child(h_flex().gap(5).items_center().flex_wrap()
        .when(Boolean(this.original), el => el.child(prButton(t, "pr-provider-delete", "刪除", !busy, onDelete, { danger: true })))
        .child(div().flex_1())
        .child(prButton(t, "pr-provider-test", this.busy === "test" ? "測試中…" : "測試連線", !busy, onTest))
        .child(prButton(t, "pr-provider-cancel", "取消", !busy, onCancel))
        .child(prButton(t, "pr-provider-save", this.busy === "save" ? "儲存中…" : "儲存", !busy, onSave, { primary: true })));
  }

  itemFields(t, box, field, busy, chosen, onSearch) {
    const found = this.found;
    const same = item => chosen && item.kind === chosen.kind && item.service === chosen.service && item.account === chosen.account
      && (item.port ?? null) === (chosen.port ?? null);
    return v_flex().gap(8)
      .child(v_flex().gap(4)
        .child(h_flex().gap(6).items_center()
          .child(div().flex_1().min_w(0).text_size(11).text_color(t.muted)
            .child(this.busy === "search" ? "搜尋鑰匙圈中…" : found ? `找到 ${found.length} 個可能的項目` : "鑰匙圈中與這個網址相關的項目"))
          .child(prButton(t, "pr-keychain-search", found ? "重新搜尋" : "搜尋鑰匙圈", !busy, onSearch)))
        .when(Boolean(this.searchError), el => el.child(div().text_size(10.5).text_color(t.ansi1).child(this.searchError)))
        .when(Boolean(found?.length), el => el.child(v_flex().id("pr-keychain-found").max_h(150).overflow_y_scroll().gap(2)
          .children(found.map((item, index) => h_flex().id(`pr-keychain-item-${index}`).min_h(28).px(7).py(3).gap(6).items_center()
            .rounded(5).cursor_pointer().when(same(item), el => el.bg(t.selected)).hover(s => s.bg(t.hover))
            .tooltip(item.keychain).on_click((_e, cx) => this.pick(item, cx))
            .child(div().flex_none().text_size(10).text_color(t.muted).child(ITEM_KINDS[item.kind]))
            .child(div().flex_1().min_w(0).truncate().text_size(11.5).child(item.port ? `${item.service}:${item.port}` : item.service))
            .child(div().flex_none().max_w(120).truncate().text_size(10.5).text_color(t.muted).child(item.account))))))
        .when(Boolean(found) && !found.length, el => el.child(div().text_size(10.5).text_color(t.dim)
          .child("沒有找到相關項目，可以直接輸入下面的服務名稱與帳號。"))))
      .child(field("項目類型", h_flex().gap(5)
        .children(Object.entries(ITEM_KINDS).map(([kind, label]) => prButton(t, `pr-keychain-kind-${kind}`, label, !busy,
          cx => { this.itemKind = kind; this.itemPort = null; this.error = null; this.result = null; cx.notify(); }, { selected: this.itemKind === kind })))))
      .child(field("服務名稱", box(this.itemService).accessibility_label("鑰匙圈服務名稱")))
      .child(field("帳號", box(this.itemAccount).accessibility_label("鑰匙圈帳號"),
        chosen ? `會讀取：${describeKeychainItem(chosen)}。讀取其他 App 建立的項目時，macOS 會先詢問是否允許，選「永遠允許」之後就不再詢問。` : null));
  }
}
