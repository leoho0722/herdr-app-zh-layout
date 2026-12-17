// Git provider settings and remote detection for the PR review page.
// Pure functions: no Herdr imports, so they can be tested outside the app.

import { cleanKeychainItem } from "./pr-keychain-parse.js";

export const KINDS = {
  github: { label: "GitHub", term: "PR", sign: "#" },
  gitlab: { label: "GitLab", term: "MR", sign: "!" },
  gitea: { label: "Gitea", term: "PR", sign: "#" },
};
export const KIND_ORDER = ["github", "gitlab", "gitea"];

// Hosts that work without any settings (a token may still come from a CLI).
const BUILT_IN = {
  "github.com": "github",
  "gitlab.com": "gitlab",
  "gitea.com": "gitea",
};

const trimPath = path => path.replace(/^\/+/, "").replace(/\/+$/, "").replace(/\.git$/i, "").replace(/\/+$/, "");

/** Parses a Git remote URL: scp-like SSH, ssh://, git://, http(s)://. Null for local paths. */
export function parseRemote(raw) {
  const url = String(raw ?? "").trim();
  if (!url) return null;
  const full = /^([a-z][a-z0-9+.-]*):\/\/(?:[^@/]*@)?(\[[^\]]+\]|[^:/]+)(?::(\d*))?(\/.*)?$/i.exec(url);
  if (full) {
    const scheme = full[1].toLowerCase();
    if (scheme === "file") return null;
    const path = trimPath(decodeSafe(full[4] ?? ""));
    if (!path) return null;
    return { scheme, host: full[2].toLowerCase(), port: full[3] || null, path };
  }
  // user@host:path (no scheme); a single letter before the colon is a Windows drive.
  const scp = /^(?:[^@/]+@)?([^:/\\]+):(?!\/\/)(.+)$/.exec(url);
  if (scp && scp[1].length > 1) {
    const path = trimPath(scp[2]);
    if (!path) return null;
    return { scheme: "ssh", host: scp[1].toLowerCase(), port: null, path };
  }
  return null;
}

function decodeSafe(text) {
  try { return decodeURIComponent(text); } catch { return text; }
}

/** Splits a provider's web address into origin, host and path prefix. */
export function parseBaseUrl(raw) {
  const text = String(raw ?? "").trim().replace(/\/+$/, "");
  const match = /^(https?):\/\/(\[[0-9a-f:.]+\]|[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)(?::(\d+))?(\/[^?#\s]*)?$/i.exec(text);
  if (!match) return null;
  const scheme = match[1].toLowerCase(), host = match[2].toLowerCase(), port = match[3] || null;
  const prefix = trimPath(match[4] ?? "");
  const origin = `${scheme}://${host}${port ? `:${port}` : ""}`;
  return { scheme, host, port, prefix, origin, url: prefix ? `${origin}/${prefix}` : origin };
}

export function normalizeUrl(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return null;
  return parseBaseUrl(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`)?.url ?? null;
}

/** A best guess for an unknown host; null when the name says nothing. */
export function guessKind(host) {
  const name = String(host ?? "").toLowerCase();
  if (BUILT_IN[name]) return BUILT_IN[name];
  if (name.endsWith(".ghe.com")) return "github";
  if (name.includes("gitlab")) return "gitlab";
  if (name.includes("gitea")) return "gitea";
  if (name.includes("github")) return "github";
  return null;
}

/** The REST API root for a provider. */
export function apiBase(kind, url) {
  const base = parseBaseUrl(url);
  if (!base) return null;
  if (kind === "github") {
    if (base.host === "github.com" && !base.prefix) return "https://api.github.com";
    if (base.host.endsWith(".ghe.com") && !base.prefix) return `${base.scheme}://api.${base.host}`;
    return `${base.url}/api/v3`;
  }
  if (kind === "gitlab") return `${base.url}/api/v4`;
  if (kind === "gitea") return `${base.url}/api/v1`;
  return null;
}

export function validRepoPath(kind, path) {
  const parts = String(path ?? "").split("/").filter(Boolean);
  if (parts.some(part => part === "." || part === "..")) return false;
  return kind === "gitlab" ? parts.length >= 2 : parts.length === 2;
}

function splitHosts(list) {
  return (Array.isArray(list) ? list : String(list ?? "").split(/[\s,，]+/))
    .map(host => String(host).trim().toLowerCase()).filter(Boolean);
}

/** Cleans what the settings form or storage gives into a provider record, or explains what is wrong. */
export function cleanProvider(input) {
  const kind = KINDS[input?.kind] ? input.kind : null;
  if (!kind) return { error: "請選擇 Provider 類型" };
  const url = normalizeUrl(input.url);
  if (!url) return { error: "請輸入有效的網址，例如 https://git.example.com" };
  const host = parseBaseUrl(url).host;
  const aliases = [...new Set(splitHosts(input.aliases))].filter(alias => alias !== host);
  const token = String(input.token ?? "").trim();
  // Where the token lives: "keychain-item" (an existing Keychain item the person picked),
  // "keychain" (typed in and kept in the Keychain, never in this record), "settings" (the record),
  // or nowhere.
  const keychainItem = input.tokenIn === "keychain-item" ? cleanKeychainItem(input.keychainItem) : null;
  const tokenIn = keychainItem ? "keychain-item" : input.tokenIn === "keychain" ? "keychain" : token ? "settings" : null;
  return {
    provider: {
      id: input.id || `${kind}:${url}`,
      kind, url, token: keychainItem ? "" : token, tokenIn, keychainItem,
      aliases,
    },
  };
}

export function loadProviders(text) {
  let list;
  try { list = JSON.parse(text ?? "[]"); } catch { list = []; }
  if (!Array.isArray(list)) return [];
  return list.map(item => cleanProvider(item).provider).filter(Boolean);
}

export function builtInProvider(host) {
  const kind = BUILT_IN[String(host ?? "").toLowerCase()];
  return kind ? { id: `${kind}:https://${host}`, kind, url: `https://${host}`, token: "", aliases: [], builtIn: true } : null;
}

const webPort = (scheme, port) => port || (scheme === "http" ? "80" : "443");

/**
 * Finds the provider for a remote and the repository path on it.
 * Saved providers win over built-in hosts; the longest matching path prefix wins.
 */
export function matchRemote(remote, providers) {
  if (!remote) return null;
  let best = null;
  for (const provider of providers) {
    const base = parseBaseUrl(provider.url);
    if (!base) continue;
    const hostMatches = base.host === remote.host || provider.aliases?.includes(remote.host);
    if (!hostMatches) continue;
    // Web remotes name the web port; an SSH remote's port is SSH's, so it says nothing here.
    const web = /^https?$/.test(remote.scheme);
    if (web && base.host === remote.host && webPort(remote.scheme, remote.port) !== webPort(base.scheme, base.port)) continue;
    let path = remote.path;
    // Web remotes include the install's sub-path; SSH remotes don't.
    if (base.prefix && (path === base.prefix || path.startsWith(`${base.prefix}/`))) path = trimPath(path.slice(base.prefix.length));
    else if (base.prefix && /^https?$/.test(remote.scheme)) continue;
    const score = base.prefix.length + (base.host === remote.host ? 1 : 0);
    if (!best || score > best.score) best = { provider, path, score };
  }
  if (!best) {
    const provider = builtInProvider(remote.host);
    if (provider) best = { provider, path: remote.path, score: -1 };
  }
  if (!best) return null;
  return { provider: best.provider, path: best.path, valid: validRepoPath(best.provider.kind, best.path) };
}

/** Picks the remote to review against: the branch's upstream, then origin, then the first. */
export function pickRemote(remotes, preferred) {
  const names = remotes.map(remote => remote.name);
  if (preferred && names.includes(preferred)) return preferred;
  if (names.includes("origin")) return "origin";
  return names[0] ?? null;
}

export function hostOf(provider) {
  return parseBaseUrl(provider?.url)?.host ?? "";
}
