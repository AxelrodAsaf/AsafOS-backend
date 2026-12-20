import { createHmac, randomBytes } from "node:crypto";

const apiRoot = "https://api.discogs.com";
const collectionCollator = new Intl.Collator("en", { sensitivity: "base", numeric: true });

function oauthHeader(url, method, credentials) {
  const params = {
    oauth_consumer_key: credentials.consumerKey,
    oauth_nonce: randomBytes(16).toString("hex"),
    oauth_signature_method: "HMAC-SHA1",
    oauth_timestamp: Math.floor(Date.now() / 1000).toString(),
    oauth_token: credentials.accessToken,
    oauth_version: "1.0"
  };
  const normalized = [...url.searchParams.entries(), ...Object.entries(params)]
    .sort(([leftKey, leftValue], [rightKey, rightValue]) =>
      leftKey.localeCompare(rightKey) || leftValue.localeCompare(rightValue))
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join("&");
  const base = [method.toUpperCase(), encodeURIComponent(url.origin + url.pathname),
    encodeURIComponent(normalized)].join("&");
  const key = `${encodeURIComponent(credentials.consumerSecret)}&${encodeURIComponent(credentials.accessSecret)}`;
  params.oauth_signature = createHmac("sha1", key).update(base).digest("base64");
  return `OAuth ${Object.entries(params).map(([k,v]) => `${encodeURIComponent(k)}="${encodeURIComponent(v)}"`).join(", ")}`;
}

export async function fetchDiscogsCollection(credentials, username, limit = 100) {
  if (!username) throw new Error("DISCOGS_USERNAME is missing.");
  if (!credentials.personalToken && (!credentials.consumerKey || !credentials.consumerSecret ||
      !credentials.accessToken || !credentials.accessSecret)) {
    throw new Error("Set DISCOGS_TOKEN or supply complete Discogs OAuth credentials.");
  }

  const releases = [];
  const perPage = 100;
  const totalLimit = Math.min(Math.max(limit, 1), 100);
  const authorization = credentials.personalToken
    ? `Discogs token=${credentials.personalToken}`
    : null;

  for (let page = 1; releases.length < totalLimit; page += 1) {
    const url = new URL(`/users/${encodeURIComponent(username)}/collection/folders/0/releases`, apiRoot);
    url.search = new URLSearchParams({
      per_page: String(perPage),
      page: String(page),
      sort: "artist",
      sort_order: "asc"
    });
    const headers = {
      "User-Agent": "AsafOS/1.0",
      Authorization: authorization ?? oauthHeader(url, "GET", credentials)
    };
    const response = await fetch(url, { headers, signal: AbortSignal.timeout(12000) });
    if (!response.ok) throw new Error(`Discogs API returned HTTP ${response.status}.`);
    const data = await response.json();
    const batch = data.releases ?? [];
    releases.push(...batch);
    if (batch.length === 0 || releases.length >= (data.pagination?.items ?? 0)) break;
  }

  return releases.slice(0, totalLimit).map(item => {
    const release = item.basic_information ?? {};
    return {
      title: release.title ?? "",
      artist: release.artists?.map(value => value.name.replace(/\s+\(\d+\)$/, "")).join(", ") ?? "",
      year: release.year ?? null,
      dateAdded: item.date_added ?? "",
      format: release.formats?.map(value => value.name).join(", ") ?? "",
      cover: release.cover_image || release.thumb || "",
      url: release.id ? `https://www.discogs.com/release/${release.id}` : ""
    };
  }).filter(item => item.title && item.url)
    .sort((a, b) => collectionCollator.compare(
      a.artist.replace(/^the\s+/i, ""), b.artist.replace(/^the\s+/i, "")
    ) ||
      collectionCollator.compare(a.title, b.title));
}
