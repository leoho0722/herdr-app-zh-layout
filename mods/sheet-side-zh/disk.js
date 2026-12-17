import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec, window } from "herdr";

async function readDisk() {
  const windows = window()?.platform === "windows";
  const result = windows
    ? await exec("powershell", ["-NoProfile", "-Command",
      '$d = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($HOME)); "$($d.TotalSize) $($d.AvailableFreeSpace)"'], { timeout: 5000 })
    : await exec("sh", ["-c", 'LC_ALL=C df -Pk "$HOME"'], { timeout: 5000 });
  if (result.code !== 0) return null;
  const match = windows
    ? /^(\d+) (\d+)$/.exec(result.stdout.trim())
    : /\s+(\d+)\s+\d+\s+(\d+)\s+\d+%\s/.exec(result.stdout);
  if (!match) return null;
  const unit = windows ? 1 : 1024;
  const total = Number(match[1]) * unit;
  const free = Number(match[2]) * unit;
  // APFS volumes share free space. Include space occupied by sibling volumes.
  return total > 0 && free <= total ? { total, free, used: total - free } : null;
}

function capacity(bytes) {
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let i = 0;
  while (bytes >= 1000 && i < units.length - 1) {
    bytes /= 1000;
    i++;
  }
  return bytes.toFixed(i ? 1 : 0) + " " + units[i];
}

export class DiskUsage {
  constructor(cx, live) {
    if (!live) return;
    const refresh = cx => {
      if (this.pending) return;
      this.pending = true;
      cx.spawn(async cx => {
        this.data = await readDisk().catch(() => null);
        this.pending = false;
        cx.notify();
      });
    };
    refresh(cx);
    cx.timer.every(30000, refresh);
  }

  render(t, narrow) {
    const box = v_flex().id("sidebar-disk").flex_1().min_h(0).justify_center().gap(5)
      .border_t(1).border_color(t.border).px(narrow ? 4 : 12).text_size(11).text_color(t.muted);
    const data = this.data;
    if (!data) {
      const message = data === null ? "無法讀取本機磁碟" : "正在讀取本機磁碟…";
      return box.items_center().tooltip(message).child(narrow ? "—" : message);
    }
    const usage = Math.round(data.used / data.total * 100);
    const percent = usage + "%";
    const barColor = usage >= 90 ? "#ef4444" : usage >= 70 ? "#eab308" : "#22c55e";
    const labels = ["總空間", "已使用", "未使用"];
    const values = [data.total, data.used, data.free].map(capacity);
    const hint = labels.map((label, i) => label + " " + values[i]).join("\n");
    return box.tooltip("本機磁碟\n" + hint)
      .child(h_flex().items_center().justify_between().text_color(t.foreground)
        .when(!narrow, el => el.child("本機磁碟"))
        .child(div().when(narrow, el => el.flex_1().text_center()).child(percent)))
      .child(div().w_full().h(5).rounded(3).bg(t.border)
        .child(div().h_full().w(percent).rounded(3).bg(barColor)))
      .when(!narrow, el => el.child(h_flex().justify_between()
        .children(labels.map((label, i) => v_flex().min_w(0)
          .child(label).child(div().truncate().text_color(t.foreground).child(values[i]))))));
  }
}
