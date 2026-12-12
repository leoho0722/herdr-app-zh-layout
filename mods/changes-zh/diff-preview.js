import { div } from "gpui-kit";
import { h_flex, v_flex, Scrollbar } from "gpui-base";
import { settings } from "herdr";

const MAX_ROWS = 1500;
const MAX_LINE = 4000;
const wideGlyph = /[\p{Ideographic}\p{Emoji_Presentation}\p{Extended_Pictographic}\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\ufe10-\ufe19\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6]/gu;
const rowHeight = size => Math.ceil(size * 1.8), charWidth = size => size * 0.64;

// Keep room for wide glyphs and expand tabs to four-column stops.
function displayColumns(text) {
  let columns = text.length;
  for (const glyph of text.match(wideGlyph) ?? []) {
    if (glyph.length === 1) columns++;
  }
  return columns;
}
function untab(text) {
  return text.replace(/[^\t]*\t/g, part => {
    const prefix = part.slice(0, -1);
    return prefix.padEnd(prefix.length + 4 - prefix.length % 4);
  });
}

export function patchLines(output, fallback = "沒有可用的文字差異") {
  const lines = output.replace(/\n$/, "").split("\n");
  const first = lines.findIndex(line => line.startsWith("@@"));
  if (first >= 0) return lines.slice(first);
  const metadata = lines.filter(line => /^(old mode |new mode |new file mode |deleted file mode )/.test(line));
  if (lines.some(line => line.startsWith("Binary files "))) return [...metadata, "二進位檔案 · 沒有文字差異"];
  return metadata.length ? metadata : [fallback];
}

// Interpret prefixes only within a hunk so messages and metadata stay literal.
export function prepareDiff(lines) {
  let old, next;
  const rows = lines.slice(0, MAX_ROWS).map(raw => {
    const line = raw.length > MAX_LINE ? raw.slice(0, MAX_LINE) + "…（行已截斷）" : raw;
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (match) { old = +match[1]; next = +match[2]; return { kind: "@", text: line }; }
    if (line.startsWith("diff --git ")) { old = undefined; next = undefined; }
    if (old === undefined) return { kind: "", text: line };
    const kind = line[0];
    const text = untab(line.slice(1)) || " ";
    if (kind === "-") return { kind, number: old++, text };
    if (kind === "+") return { kind, number: next++, text };
    if (kind === " ") { old++; return { kind, number: next++, text }; }
    return { kind: "", text: line };
  });
  if (lines.length > MAX_ROWS) rows.push({ kind: "", text: "僅顯示前 1,500 行差異" });
  return {
    rows,
    columns: Math.max(0, ...rows.map(row => displayColumns(row.text))),
    gutterChars: Math.max(4, String(Math.max(0, ...rows.map(row => row.number ?? 0))).length),
  };
}

function diffRow({ kind, number, text }, t, size, gutter) {
  const height = rowHeight(size);
  if (kind === "@") return div().w_full().px(12).h(height).flex_none().whitespace_nowrap().bg(t.raised).text_color(t.dim).child(text);
  const marker = kind === "+" || kind === "-" ? kind : "";
  return h_flex().w_full().h(height).flex_none().gap(10)
    .when(kind === "+", el => el.bg(t.ansi2 + "70"))
    .when(kind === "-", el => el.bg(t.ansi1 + "70"))
    .child(div().w(gutter).flex_none().text_right().text_color(t.dim).child(number === undefined ? "" : String(number)))
    .child(div().w(Math.ceil(charWidth(size))).flex_none().text_center().font_semibold().child(marker))
    .child(div().flex_none().whitespace_nowrap().child(text));
}

export function renderDiff(t, id, diff, hint = null) {
  const { font_size: size, font_family: font } = settings();
  const gutter = Math.ceil(diff.gutterChars * charWidth(size)) + 2;
  const width = (diff.columns + 1) * charWidth(size) + gutter + 34;
  return div().flex_1().min_h(0).min_w(0).relative().font_family(font ?? "JetBrains Mono").text_size(size)
    .child(div().id(id).absolute().inset_0().overflow_scroll()
      .child(v_flex().w_full().min_w(width).flex_none().pb(10).pr(10)
        .children(diff.rows.map(row => diffRow(row, t, size, gutter)))))
    .child(Scrollbar.new(id).mode("always").absolute().inset_0())
    .when(Boolean(hint), el => el.child(div().absolute().top(6).px(10).text_size(11).text_color(t.dim).child(hint)));
}
