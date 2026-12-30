/**
 * The visitor's free preview, carried across the page load that hands them to
 * the account form.
 *
 * A signed-out visitor builds three real slides of their own brief on the
 * landing page, then the CTA navigates to `/login?start=1` — a full page load,
 * so the deck only existed in the previous page's React state. The account
 * screen therefore showed somebody else's sample deck at the exact moment the
 * visitor is deciding whether the slides they just watched are worth an email
 * and a password. sessionStorage keeps the deck in the visitor's own tab (it is
 * never sent to the server) so the form can show their own three slides while
 * they decide.
 *
 * Only the fields the renderer reads are kept, so a deck carrying large extra
 * payloads cannot blow the storage quota.
 */

const PREVIEW_KEY = 'slideai:previewDeck'
/** Sign-up said: this preview becomes the new account's first deck. */
const CLAIM_KEY = 'slideai:previewToAccount'
/**
 * A preview is only honest while it is the deck the visitor just watched.
 * sessionStorage can outlive that moment — a restored tab, a crash recovery —
 * and a stored deck from an earlier visit would then be presented as "Your
 * preview" and adopted over a brief the visitor chose today. Anything older
 * than this is treated as if no preview exists.
 */
const PREVIEW_MAX_AGE_MS = 6 * 60 * 60 * 1000

/** Copy just what buildSlideDocument reads; anything unrenderable is dropped. */
function cleanSlide(slide) {
  if (!slide || typeof slide.html !== 'string' || !slide.html.trim()) return null
  const clean = {
    title: typeof slide.title === 'string' ? slide.title : '',
    html: slide.html,
  }
  if (typeof slide.css === 'string') clean.css = slide.css
  if (Array.isArray(slide.charts)) clean.charts = slide.charts
  if (typeof slide.notes === 'string') clean.notes = slide.notes
  // Generated slides carry their script as `speakerNotes` (the studio's field),
  // while the built-in sample decks use `notes`. Keep both so the preview's
  // Notes button is not blank and the adopted deck keeps its speaker notes.
  if (typeof slide.speakerNotes === 'string') clean.speakerNotes = slide.speakerNotes
  return clean
}

function cleanDeck(deck) {
  const slides = Array.isArray(deck?.slides) ? deck.slides.map(cleanSlide).filter(Boolean) : []
  if (!slides.length) return null
  return {
    id: 'preview',
    label: 'Your preview',
    title: typeof deck.title === 'string' ? deck.title : '',
    subtitle: typeof deck.subtitle === 'string' ? deck.subtitle : '',
    prompt: typeof deck.prompt === 'string' ? deck.prompt : '',
    theme: deck.theme || null,
    slides,
    // Storage bookkeeping, stripped again before any caller sees the deck.
    savedAt: Date.now(),
  }
}

/** Save the deck a visitor just previewed. No-ops on anything unrenderable. */
export function savePreviewDeck(deck) {
  const clean = cleanDeck(deck)
  if (!clean) return
  try {
    sessionStorage.setItem(PREVIEW_KEY, JSON.stringify(clean))
  } catch {
    /* storage full or blocked; the account form still works without it */
  }
}

/** The saved preview, or null when the visitor never built (or lost) one. */
export function readPreviewDeck() {
  let raw = null
  try {
    raw = sessionStorage.getItem(PREVIEW_KEY)
  } catch {
    return null
  }
  if (!raw) return null
  let deck = null
  try {
    deck = JSON.parse(raw)
  } catch {
    return null
  }
  // A deck with no readable stamp cannot prove it is this visit's build, so it
  // is treated the same way as an expired one.
  const savedAt = Number(deck?.savedAt)
  if (!Number.isFinite(savedAt) || Date.now() - savedAt > PREVIEW_MAX_AGE_MS) {
    return null
  }
  const clean = cleanDeck(deck)
  if (!clean) return null
  delete clean.savedAt
  return clean
}

/**
 * A new account was just created in this tab, so the preview is not a teaser
 * any more: it is the visitor's first deck. `App` reads the claim on mount,
 * saves those exact slides into the account and opens them — the visitor
 * already watched them being written, so rebuilding the deck from the brief
 * would throw that work away for a second, longer wait.
 */
export function claimPreviewForAccount() {
  try {
    sessionStorage.setItem(CLAIM_KEY, '1')
  } catch {
    /* storage blocked; the queued brief still builds a deck */
  }
}

/**
 * The preview the new account should open with, or null. Reading it consumes
 * the claim, so a second mount (StrictMode, a reload) cannot save it twice.
 */
export function takePreviewForAccount() {
  try {
    if (sessionStorage.getItem(CLAIM_KEY) !== '1') return null
    const deck = readPreviewDeck()
    sessionStorage.removeItem(CLAIM_KEY)
    sessionStorage.removeItem(PREVIEW_KEY)
    return deck
  } catch {
    return null
  }
}

/** Once the visitor has an account the preview is no longer a teaser. */
export function clearPreviewDeck() {
  try {
    sessionStorage.removeItem(PREVIEW_KEY)
    sessionStorage.removeItem(CLAIM_KEY)
  } catch {
    /* nothing to clear */
  }
}
