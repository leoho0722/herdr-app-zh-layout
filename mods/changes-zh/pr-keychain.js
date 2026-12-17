// Provider tokens in the macOS Keychain, through /usr/bin/security.
// Tokens typed into the settings are generic passwords: service KEYCHAIN_SERVICE, account = the
// provider's URL. A provider can instead point at any existing item (keychainReadItem).
import { exec, window } from "herdr";
import os from "os";
import { KEYCHAIN_SERVICE, parseKeychainDump, keychainCandidates } from "./pr-keychain-parse.js";

export { KEYCHAIN_SERVICE };
const SECURITY = "/usr/bin/security";
const NOT_FOUND = 44; // errSecItemNotFound, as security(1) reports it

export function keychainAvailable() {
  const shown = window()?.platform;
  return shown ? shown === "macos" : os.platform() === "darwin";
}

const failure = (verb, result) => new Error(`無法${verb}鑰匙圈：${(result.stderr || result.stdout).trim() || `結束代碼 ${result.code}`}`);

async function find(account) {
  try {
    const result = await exec(SECURITY, ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account, "-w"], { timeout: 20000 });
    const token = result.code === 0 ? result.stdout.replace(/\r?\n$/, "") : "";
    return token && !/\s/.test(token) ? token : null;
  } catch {
    return null;
  }
}

/** The token saved for a provider URL (or, if someone saved it by host name, for its host). */
export async function keychainRead(url, host) {
  if (!keychainAvailable()) return null;
  return (await find(url)) ?? (host && host !== url ? await find(host) : null);
}

export async function keychainWrite(url, token) {
  const result = await exec(SECURITY, ["add-generic-password", "-U", "-s", KEYCHAIN_SERVICE, "-a", url,
    "-l", `Herdr PR 審查（${url}）`, "-w", token], { timeout: 20000 });
  if (result.code !== 0) throw failure("寫入", result);
}

/** Items (attributes only) that may hold a token for these hosts. Reads no secret. */
export async function keychainSearch(hosts, port = null) {
  const result = await exec(SECURITY, ["dump-keychain"], { timeout: 30000 });
  if (result.code !== 0) throw failure("讀取", result);
  return keychainCandidates(parseKeychainDump(result.stdout), hosts, 30, port);
}

/**
 * The secret of an existing item. macOS asks the person first when another app made it.
 * Throws with a readable reason: not there, access refused, or anything else security(1) says.
 */
export async function keychainReadItem(item) {
  const args = item.kind === "internet"
    ? ["find-internet-password", "-s", item.service]
    : ["find-generic-password", "-s", item.service];
  if (item.account) args.push("-a", item.account);
  if (item.kind === "internet" && item.port) args.push("-P", String(item.port));
  const result = await exec(SECURITY, [...args, "-w"], { timeout: 120000 });
  if (result.code === NOT_FOUND) throw new Error("鑰匙圈中找不到這個項目");
  if (result.code !== 0) {
    const detail = (result.stderr || result.stdout).trim();
    if (/cancel|denied|not allowed|interaction/i.test(detail)) throw new Error("鑰匙圈拒絕了讀取要求（可能按了「拒絕」或鑰匙圈已鎖定）");
    throw failure("讀取", result);
  }
  const token = result.stdout.replace(/\r?\n$/, "");
  if (!token || /\s/.test(token)) throw new Error("這個鑰匙圈項目的內容不是權杖");
  return token;
}

/** Removes the provider's item. An item that isn't there counts as removed; anything else throws. */
export async function keychainDelete(url) {
  const result = await exec(SECURITY, ["delete-generic-password", "-s", KEYCHAIN_SERVICE, "-a", url], { timeout: 20000 });
  if (result.code !== 0 && result.code !== NOT_FOUND) throw failure("移除", result);
}
