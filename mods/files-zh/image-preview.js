import { Buffer } from "buffer";
import { randomUUID } from "crypto";
import { mkdir, unlink, writeFile } from "fs/promises";
import { appHome, exec, settings, window } from "herdr";

// Herdr caps exec output at 8 MiB. Remote stdout is wrapped in another layer of base64.
const MIB = 1024 * 1024;
const DIRECTORY = "data/files-zh-previews";
const JPEG = /^ffd8ff/;
const TIFF = /^(49492[ab]00|4d4d002[ab])/;
const SIGNATURES = new Map([
  ["png", /^89504e470d0a1a0a/],
  ["jpg", JPEG], ["jpeg", JPEG], ["jpe", JPEG],
  ["gif", /^474946383[79]61/],
  ["webp", /^52494646[\da-f]{8}57454250/],
  ["bmp", /^424d/],
  ["tif", TIFF], ["tiff", TIFF],
  ["ico", /^00000100/],
  ["svg", null],
]);

export const isImageExtension = extension => SIGNATURES.has(extension);

function readWindows(path, on, limit) {
  const literal = "'" + path.replace(/['‘’‚‛]/g, "$&$&") + "'";
  const script = `
    $ErrorActionPreference = 'Stop'
    $path = ${literal}
    if (-not (Test-Path -LiteralPath $path)) { exit 3 }
    $reader = [IO.BinaryReader]::new([IO.File]::OpenRead($path))
    try {
      $bytes = $reader.ReadBytes(${limit + 1})
      [Console]::Write([Convert]::ToBase64String($bytes))
    } finally {
      $reader.Dispose()
    }
  `;
  return exec("powershell", ["-NoProfile", "-Command", script], { on });
}

async function readImage(path, on, limit) {
  let result;
  if (!on && window()?.platform === "windows" && !settings()?.wsl) {
    result = await readWindows(path, on, limit);
  } else {
    const script = `[ -e "$1" ] || exit 3; [ -f "$1" ] && [ -r "$1" ] || exit 1; head -c ${limit + 1} "$1" | base64`;
    try {
      result = await exec("sh", ["-c", script, "files-image", path], { on });
    } catch (error) {
      if (!on || !String(error).includes("cannot start sh: program not found")) throw error;
      result = await readWindows(path, on, limit);
    }
  }
  if (result.code === 3) return null;
  if (result.code !== 0) throw new Error(result.stderr);
  return Buffer.from(result.stdout.replace(/\s/g, ""), "base64");
}

export async function loadImagePreview(path, extension, on, current) {
  const maxMiB = on ? 4 : 5;
  const limit = maxMiB * MIB;
  const bytes = await readImage(path, on, limit);
  if (!current()) return null;
  if (bytes === null) return { error: "找不到此檔案" };
  if (bytes.length > limit) return { error: `圖片超過 ${maxMiB} MiB，無法預覽。` };
  const signature = SIGNATURES.get(extension);
  const valid = signature ? signature.test(Buffer.from(bytes.subarray(0, 12)).toString("hex"))
    : /<(?:[\w.-]+:)?svg(?=[\s/>])/.test(bytes.toString("utf8"));
  if (!valid) return { error: "無法預覽此圖片。檔案可能已損毀，或內容與副檔名不符。" };

  // image() loads assets relative to the Herdr app directory. Use a fresh path
  // for each preview so reopening a changed file does not reuse a decoded image.
  const root = appHome();
  const source = `${DIRECTORY}/${randomUUID()}.${extension}`;
  const asset = `${root}/${source}`;
  const release = () => unlink(asset).catch(() => {});
  await mkdir(`${root}/${DIRECTORY}`, { recursive: true });
  if (!current()) return null;
  try {
    await writeFile(asset, bytes);
  } catch (error) {
    await release();
    throw error;
  }
  return { source, release };
}
