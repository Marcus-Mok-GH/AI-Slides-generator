/**
 * Social preview cards for shared deck links.
 *
 * Chat apps and social sites unfurl links from static HTML only — they do not
 * run the React app — so `/share/:id` is answered by the server with the real
 * shell plus meta tags naming that deck. Everything the route needs lives
 * here; `server/app.js` only supplies the shell and the request's base URL.
 */

/** Escape a value for use inside a double-quoted HTML attribute. */
export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

const DEFAULT_TITLE = 'SlideAI — your idea, made slide-ready'
const DEFAULT_DESCRIPTION =
  'SlideAI turns one sentence into a designed, editable slide deck — with speaker notes, exports and share links.'

/**
 * The full delimited social block for one unfurl. `imageUrl` and `url` must be
 * absolute when the caller knows the host (share links); the static shell
 * ships a relative image because scrapers resolve it against the page URL.
 */
export function socialBlock({ title, description, imageUrl, url }) {
  const lines = [
    '<!-- social:card -->',
    '<meta property="og:type" content="website" />',
    '<meta property="og:site_name" content="SlideAI" />',
    `<meta property="og:title" content="${escapeHtml(title)}" />`,
    `<meta property="og:description" content="${escapeHtml(description)}" />`,
    `<meta property="og:image" content="${escapeHtml(imageUrl)}" />`,
    '<meta property="og:image:width" content="1200" />',
    '<meta property="og:image:height" content="630" />',
  ]
  if (url) lines.push(`<meta property="og:url" content="${escapeHtml(url)}" />`)
  lines.push(
    '<meta name="twitter:card" content="summary_large_image" />',
    `<meta name="twitter:title" content="${escapeHtml(title)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(description)}" />`,
    `<meta name="twitter:image" content="${escapeHtml(imageUrl)}" />`,
    '<!-- /social:card -->',
  )
  return lines.join('\n    ')
}

/** The generic landing card, for requests that cannot name a deck. */
export function genericCard({ imageUrl, url } = {}) {
  return socialBlock({ title: DEFAULT_TITLE, description: DEFAULT_DESCRIPTION, imageUrl, url })
}

/**
 * Splice one unfurl into the shell's social block. The shell's own block (the
 * generic card shipped in `index.html`) is replaced wholesale, so a deck page
 * never inherits the generic title. When `deckTitle` is set the `<title>`
 * matches the client-side `document.title` in SharedDeckPage.jsx, so browser
 * tabs, history entries and unfurls all carry the same name.
 */
export function renderShareHtml(shellHtml, { deckTitle, description, imageUrl, url } = {}) {
  const isDeck = Boolean(deckTitle)
  const block = socialBlock({
    title: isDeck ? `${deckTitle} — SlideAI` : DEFAULT_TITLE,
    description: description || DEFAULT_DESCRIPTION,
    imageUrl: imageUrl || '/og-card.png',
    url,
  })

  const OPEN = '<!-- social:card -->'
  const CLOSE = '<!-- /social:card -->'
  const start = shellHtml.indexOf(OPEN)
  const end = shellHtml.indexOf(CLOSE)
  if (start === -1 || end === -1 || end < start) {
    throw new Error('shareMeta: shell HTML is missing the social:card markers')
  }
  let html = shellHtml.slice(0, start) + block + shellHtml.slice(end + CLOSE.length)

  if (isDeck) {
    html = html.replace(/<title>[\s\S]*?<\/title>/, `<title>${escapeHtml(`${deckTitle} — SlideAI`)}</title>`)
  }
  return html
}

/** Absolute base URL for a request, trusting the proxy headers Vercel sets. */
export function absoluteUrl(req, path = '/') {
  const forwardedHost = req.headers['x-forwarded-host']
  const host = (Array.isArray(forwardedHost) ? forwardedHost[0] : forwardedHost) || req.headers.host || 'localhost:3001'
  const forwardedProto = req.headers['x-forwarded-proto']
  const proto = (Array.isArray(forwardedProto) ? forwardedProto[0] : forwardedProto) || 'https'
  return `${proto}://${host}${path}`
}
