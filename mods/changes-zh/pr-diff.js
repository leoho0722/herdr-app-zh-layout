// Unified diff parsing and line anchors for PR review comments.
// Pure functions: no Herdr imports, so they can be tested outside the app.

export const MAX_FILE_ROWS = 2500;
const MAX_LINE = 2000;

function untab(text) {
  return text.replace(/[^\t]*\t/g, part => {
    const prefix = part.slice(0, -1);
    return prefix.padEnd(prefix.length + 4 - prefix.length % 4);
  });
}

// Git quotes unusual paths C-style, with UTF-8 bytes as octal escapes.
export function unquotePath(text) {
  if (!text.startsWith("\"") || !text.endsWith("\"") || text.length < 2) return text;
  const chars = Array.from(text.slice(1, -1)), bytes = [];
  const simple = { n: 10, t: 9, r: 13, b: 8, f: 12, v: 11, a: 7, "\\": 92, "\"": 34 };
  for (let i = 0; i < chars.length; i++) {
    const char = chars[i];
    if (char !== "\\") {
      for (const hex of encodeURIComponent(char).split("%")) {
        if (hex.length === 2) bytes.push(parseInt(hex, 16));
        else for (const plain of hex) bytes.push(plain.charCodeAt(0));
      }
      continue;
    }
    const next = chars[i + 1] ?? "";
    if (/[0-7]/.test(next)) {
      let octal = "";
      while (octal.length < 3 && /[0-7]/.test(chars[i + 1 + octal.length] ?? "")) octal += chars[i + 1 + octal.length];
      bytes.push(parseInt(octal, 8) & 0xff);
      i += octal.length;
    } else if (next in simple) {
      bytes.push(simple[next]);
      i++;
    } else bytes.push(92);
  }
  try { return decodeURIComponent(bytes.map(byte => `%${byte.toString(16).padStart(2, "0")}`).join("")); }
  catch { return String.fromCharCode(...bytes); }
}

function headerPath(text) {
  const value = text.replace(/\t.*$/, "");
  if (value === "/dev/null") return null;
  const path = unquotePath(value);
  return /^[ab]\//.test(path) ? path.slice(2) : path;
}

// `diff --git a/x b/x`: split where both halves name the same path, else at " b/".
function gitHeaderPaths(rest) {
  if (rest.startsWith("\"")) {
    const quoted = /^("(?:[^"\\]|\\.)*")\s+(.+)$/.exec(rest);
    if (quoted) return [headerPath(quoted[1]), headerPath(quoted[2])];
  }
  if ((rest.length - 5) % 2 === 0) {
    const half = (rest.length - 5) / 2, path = rest.slice(2, 2 + half);
    if (rest === `a/${path} b/${path}`) return [path, path];
  }
  const split = rest.indexOf(" b/");
  if (split > 0) return [headerPath(rest.slice(0, split)), headerPath(rest.slice(split + 1))];
  return [null, null];
}

/** Splits `git diff` output into files with their hunk lines (from the first `@@`). */
export function parseUnifiedDiff(text) {
  const files = [];
  let file = null;
  const finish = () => {
    if (!file) return;
    file.path ??= file.oldPath;
    file.oldPath ??= file.path;
    if (!file.status) file.status = file.oldPath !== file.path ? "renamed" : "modified";
    if (!file.lines.length) file.lines = null;
    files.push(file);
  };
  for (const line of String(text ?? "").replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n")) {
    if (line.startsWith("diff --git ")) {
      finish();
      const [oldPath, path] = gitHeaderPaths(line.slice(11));
      file = { path, oldPath, status: null, add: 0, del: 0, lines: [], binary: false, inHunk: false };
      continue;
    }
    if (!file) continue;
    if (!file.inHunk) {
      if (line.startsWith("new file mode")) file.status = "added";
      else if (line.startsWith("deleted file mode")) file.status = "removed";
      else if (line.startsWith("rename from ")) { file.oldPath = unquotePath(line.slice(12)); file.status = "renamed"; }
      else if (line.startsWith("rename to ")) { file.path = unquotePath(line.slice(10)); file.status = "renamed"; }
      else if (line.startsWith("--- ")) { const path = headerPath(line.slice(4)); if (path) file.oldPath = path; else file.status = "added"; }
      else if (line.startsWith("+++ ")) { const path = headerPath(line.slice(4)); if (path) file.path = path; else file.status = "removed"; }
      else if (line.startsWith("Binary files ") || line === "GIT binary patch") file.binary = true;
      else if (line.startsWith("@@")) file.inHunk = true;
      if (!file.inHunk) continue;
    }
    if (line.startsWith("+")) file.add++;
    else if (line.startsWith("-")) file.del++;
    file.lines.push(line);
  }
  finish();
  for (const item of files) delete item.inHunk;
  return files;
}

export function countChanges(lines) {
  let add = 0, del = 0, inHunk = false;
  for (const line of lines ?? []) {
    if (line.startsWith("@@")) { inHunk = true; continue; }
    if (!inHunk) continue;
    if (line.startsWith("+")) add++;
    else if (line.startsWith("-")) del++;
  }
  return { add, del };
}

/**
 * Rows to draw, each with the old and new line numbers it stands for.
 * kind: "@" hunk header, "+" added, "-" removed, " " context, "" anything else.
 */
export function diffRows(lines) {
  const rows = [];
  let old, next;
  for (const raw of (lines ?? []).slice(0, MAX_FILE_ROWS)) {
    const line = raw.length > MAX_LINE ? `${raw.slice(0, MAX_LINE)}…（行已截斷）` : raw;
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (match) {
      old = +match[1]; next = +match[2];
      rows.push({ kind: "@", text: line });
      continue;
    }
    if (old === undefined || line.startsWith("\\")) { rows.push({ kind: "", text: line }); continue; }
    const kind = line[0] ?? " ";
    const text = untab(line.slice(1));
    if (kind === "-") rows.push({ kind, text, old: old++ });
    else if (kind === "+") rows.push({ kind, text, new: next++ });
    else if (kind === " " || line === "") rows.push({ kind: " ", text, old: old++, new: next++ });
    else rows.push({ kind: "", text: line });
  }
  return { rows, limited: (lines?.length ?? 0) > MAX_FILE_ROWS };
}

/** Up to `count` code rows of one hunk, ending at row `end`, after that hunk's header row. */
export function rowsEndingAt(rows, end, count = 4) {
  if (!(end >= 0 && end < rows.length) || rows[end].kind === "@") return [];
  let start = end;
  while (start > 0 && end - start + 1 < count && rows[start - 1].kind !== "@") start--;
  let header = start - 1;
  while (header >= 0 && rows[header].kind !== "@") header--;
  return [...(header >= 0 ? [rows[header]] : []), ...rows.slice(start, end + 1)];
}

/**
 * The code a review comment points at, from the hunk the provider keeps with it
 * (GitHub and Gitea `diff_hunk`, which ends at the commented line).
 */
export function hunkSnippet(hunk, count = 4) {
  const text = String(hunk ?? "").replace(/\r\n?/g, "\n").replace(/\n+$/, "");
  if (!text) return [];
  const { rows } = diffRows(text.split("\n"));
  let end = rows.length - 1;
  while (end >= 0 && (rows[end].kind === "" || rows[end].kind === "@")) end--;
  return rowsEndingAt(rows, end, count);
}

/** Where a new comment on a row goes: the side, the line, and both numbers for context lines. */
export function rowAnchor(row) {
  if (row.kind === "+") return { side: "new", line: row.new, new: row.new };
  if (row.kind === "-") return { side: "old", line: row.old, old: row.old };
  if (row.kind === " ") return { side: "new", line: row.new, old: row.old, new: row.new };
  return null;
}

export function sameAnchor(a, b) {
  return Boolean(a && b && a.side === b.side && a.line === b.line);
}

/** The row index an anchor points at, or -1 when the line is not in this diff. */
export function findRow(rows, anchor) {
  if (!anchor) return -1;
  if (anchor.side === "old") return rows.findIndex(row => (row.kind === "-" || row.kind === " ") && row.old === anchor.line);
  return rows.findIndex(row => (row.kind === "+" || row.kind === " ") && row.new === anchor.line);
}

/** Attaches threads and drafts to rows; ones whose line is not in the diff are returned apart. */
export function placeThreads(rows, threads) {
  const byRow = new Map(), loose = [];
  for (const thread of threads) {
    const index = thread.anchor ? findRow(rows, thread.anchor) : -1;
    if (index < 0) { loose.push(thread); continue; }
    if (!byRow.has(index)) byRow.set(index, []);
    byRow.get(index).push(thread);
  }
  return { byRow, loose };
}

/**
 * Line numbers across two versions of one file, from `git diff -U0 <from> <to> -- <path>`.
 * The returned function gives a `from` line's number in `to`, or null when that line
 * was changed or removed (only lines outside every hunk are the same line).
 */
export function lineMapper(output) {
  const hunks = [];
  for (const line of String(output ?? "").split("\n")) {
    const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (match) hunks.push({ oldStart: +match[1], oldCount: match[2] === undefined ? 1 : +match[2], newCount: match[4] === undefined ? 1 : +match[4] });
  }
  return line => {
    if (!Number.isInteger(line) || line < 1) return null;
    let delta = 0;
    for (const hunk of hunks) {
      if (hunk.oldCount === 0) {
        // Pure insertion after old line oldStart.
        if (line <= hunk.oldStart) break;
      } else {
        if (line < hunk.oldStart) break;
        if (line < hunk.oldStart + hunk.oldCount) return null;
      }
      delta += hunk.newCount - hunk.oldCount;
    }
    return line + delta;
  };
}

export function anchorLabel(anchor) {
  if (!anchor) return "整個檔案";
  return anchor.side === "old" ? `原第 ${anchor.line} 行` : `第 ${anchor.line} 行`;
}
