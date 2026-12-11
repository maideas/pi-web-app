// Pure project-relative path / URL helpers.

// Encode a project-relative path for use in a URL path (/raw/<token>/...,
// /download/...): per segment, so '/' separators survive but '?', '#'
// and '%' in file names don't break the URL (encodeURI leaves ?/#
// intact and would truncate the path server-side).
export function encPath(p) {
  return String(p).split('/').map(encodeURIComponent).join('/')
}

// URL for a file served through the /raw/<token>/ endpoint, or '' while
// no raw token is known. Per-process secret prefix so remote web pages
// cannot guess /raw/ URLs.
export function rawUrl(rawToken, p) {
  return rawToken ? `/raw/${rawToken}/${encPath(p)}` : ''
}

// Markdown hrefs may be percent-encoded by the author (my%20file.png);
// decode before re-encoding with encPath or the % would double-encode.
// Raw filesystem paths from the API must NOT go through this.
export function decodeHref(href) {
  try {
    return decodeURIComponent(href)
  } catch {
    return href // malformed escape: use as-is
  }
}

// Resolve relative markdown link/image paths so they cannot navigate
// the SPA away to an invalid endpoint; instead they are loaded in the
// viewer, resolved against the markdown file's own directory.
export function normalizePath(p) {
  const parts = []
  for (const seg of p.split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') parts.pop()
    else parts.push(seg)
  }
  return parts.join('/')
}