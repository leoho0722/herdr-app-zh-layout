// Reading `security dump-keychain` (attributes only, never secrets) to offer existing
// Keychain items as a provider's token. Pure functions: no Herdr imports.

export const KEYCHAIN_SERVICE = "herdr-zh-pr-review";
export const ITEM_KINDS = { generic: "一般密碼", internet: "網際網路密碼" };

function decodeHex(hex) {
  const bytes = hex.match(/../g) ?? [];
  try { return decodeURIComponent(bytes.map(byte => `%${byte}`).join("")); }
  catch { return null; }
}

// `"acct"<blob>="name"`, `<blob>=0x6E616D65  "name"` (hex when not plain text), or `<blob>=<NULL>`.
function blobValue(raw) {
  const text = raw.trim();
  if (text === "<NULL>") return null;
  const hex = /^0x([0-9A-Fa-f]+)\b/.exec(text);
  if (hex) return decodeHex(hex[1]);
  const quoted = /^"(.*)"$/.exec(text);
  return quoted ? quoted[1] : null;
}

/** Generic and internet passwords in a dump, with the attributes that identify them. */
export function parseKeychainDump(output) {
  const items = [];
  for (const block of String(output ?? "").split(/^keychain: /m).slice(1)) {
    const kind = /^class: "(genp|inet)"/m.exec(block)?.[1];
    if (!kind) continue;
    const attributes = {};
    let port = null;
    for (const line of block.split("\n")) {
      const match = /^\s+(?:"(\w{4})"|(0x00000007))\s*<blob>=(.*)$/.exec(line);
      if (match) attributes[match[1] ?? "labl"] = blobValue(match[3]);
      const number = /^\s+"port"<uint32>=0x([0-9A-Fa-f]+)/.exec(line);
      if (number) port = parseInt(number[1], 16) || null;
    }
    const keychain = /^"([^"]*)"/.exec(block)?.[1] ?? "";
    if (kind === "genp") {
      if (!attributes.svce) continue;
      items.push({ kind: "generic", service: attributes.svce, account: attributes.acct ?? "", label: attributes.labl ?? "", keychain });
    } else {
      if (!attributes.srvr) continue;
      items.push({ kind: "internet", service: attributes.srvr, account: attributes.acct ?? "", label: attributes.labl ?? "", port, keychain });
    }
  }
  return items;
}

/**
 * The items that may hold a token for these hosts, best matches first. With `port`, an internet
 * password for another port of the same host ranks below everything else that matches.
 */
export function keychainCandidates(items, hosts, limit = 30, port = null) {
  const names = [...new Set(hosts.map(host => String(host ?? "").toLowerCase()).filter(Boolean))];
  const score = item => {
    const service = item.service.toLowerCase(), label = item.label.toLowerCase();
    if (item.kind === "internet" && names.includes(service)) return !port || !item.port || item.port === port ? 4 : 0.5;
    if (item.service === KEYCHAIN_SERVICE) return 3;
    if (names.some(name => service === name || service.endsWith(`:${name}`))) return 3;
    if (names.some(name => service.includes(name))) return 2;
    if (names.some(name => label.includes(name) || item.account.toLowerCase().includes(name))) return 1;
    return 0;
  };
  const seen = new Set();
  return items
    .map(item => ({ item, rank: score(item) }))
    .filter(({ item, rank }) => {
      const key = `${item.kind}\0${item.service}\0${item.account}\0${item.port ?? ""}`;
      if (!rank || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => b.rank - a.rank)
    .slice(0, limit)
    .map(({ item }) => item);
}

/** A stored reference to a Keychain item, or null when it isn't one. */
export function cleanKeychainItem(input) {
  if (!input || !ITEM_KINDS[input.kind]) return null;
  const service = String(input.service ?? "").trim();
  if (!service) return null;
  const port = input.kind === "internet" && Number.isInteger(+input.port) && +input.port > 0 ? +input.port : null;
  return { kind: input.kind, service, account: String(input.account ?? "").trim(), ...(port ? { port } : {}) };
}

export function describeKeychainItem(item) {
  if (!item) return "";
  return `${ITEM_KINDS[item.kind]} · ${item.service}${item.port ? `:${item.port}` : ""}${item.account ? ` · ${item.account}` : ""}`;
}
