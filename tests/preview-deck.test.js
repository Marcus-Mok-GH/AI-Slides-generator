/**
 * Tests for src/lib/previewDeck.js — the signed-out preview that is carried
 * across the page load into the account form.
 *
 * The module talks to `sessionStorage` directly, so the tests install a small
 * Map-based stub before exercising the real functions. What is under test:
 *  - the save → read round trip returns the cleaned deck (no storage
 *    bookkeeping leaks out),
 *  - a deck stored longer than PREVIEW_MAX_AGE_MS reads as absent — a restored
 *    tab must never present yesterday's preview as "Your preview",
 *  - the claim → take handoff still works and clears the storage,
 *  - slides without renderable HTML are dropped on save.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

let store

function fakeSessionStorage() {
  return {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => {
      store.set(key, String(value))
    },
    removeItem: (key) => {
      store.delete(key)
    },
    clear: () => store.clear(),
  }
}

const renderable = (title) => ({
  title,
  html: `<div class="slide"><h1>${title}</h1></div>`,
  css: '.slide { color: black; }',
  speakerNotes: 'Say this out loud.',
})

beforeEach(() => {
  store = new Map()
  globalThis.sessionStorage = fakeSessionStorage()
})

afterEach(() => {
  delete globalThis.sessionStorage
})

describe('previewDeck', () => {
  it('round-trips a deck through save and read without leaking savedAt', async () => {
    const { savePreviewDeck, readPreviewDeck } = await import('../src/lib/previewDeck.js')
    savePreviewDeck({
      title: 'Workshop deck',
      subtitle: 'A practical session',
      prompt: 'Workshop on prompt engineering for marketers',
      theme: { name: 'Aurora', primary: '#7c5cff' },
      slides: [renderable('Slide one'), renderable('Slide two')],
    })

    const deck = readPreviewDeck()
    expect(deck).not.toBeNull()
    expect(deck.id).toBe('preview')
    expect(deck.label).toBe('Your preview')
    expect(deck.title).toBe('Workshop deck')
    expect(deck.prompt).toBe('Workshop on prompt engineering for marketers')
    expect(deck.slides).toHaveLength(2)
    expect(deck.slides[0].speakerNotes).toBe('Say this out loud.')
    // Storage bookkeeping must not reach callers.
    expect(deck.savedAt).toBeUndefined()
    // But it must be on the stored record, since expiry is judged from it.
    const raw = JSON.parse(store.get('slideai:previewDeck'))
    expect(Number.isFinite(raw.savedAt)).toBe(true)
  })

  it('treats a deck older than six hours as absent', async () => {
    const { savePreviewDeck, readPreviewDeck } = await import('../src/lib/previewDeck.js')
    savePreviewDeck({ title: 'Old deck', slides: [renderable('Old slide')] })

    // Rewrite the stored record as if it had been saved hours ago.
    const raw = JSON.parse(store.get('slideai:previewDeck'))
    raw.savedAt = Date.now() - 7 * 60 * 60 * 1000
    store.set('slideai:previewDeck', JSON.stringify(raw))

    expect(readPreviewDeck()).toBeNull()
  })

  it('treats a record with no readable stamp as absent', async () => {
    const { readPreviewDeck } = await import('../src/lib/previewDeck.js')
    store.set(
      'slideai:previewDeck',
      JSON.stringify({ title: 'Unstamped deck', slides: [renderable('Slide')] }),
    )
    // Written by an older build of the app: no savedAt, so it cannot prove it
    // is this visit's build.
    expect(readPreviewDeck()).toBeNull()
  })

  it('claim → take hands the preview to the account and clears the storage', async () => {
    const {
      claimPreviewForAccount,
      takePreviewForAccount,
    } = await import('../src/lib/previewDeck.js')
    const { savePreviewDeck } = await import('../src/lib/previewDeck.js')
    savePreviewDeck({ title: 'Fresh deck', slides: [renderable('Slide one')] })
    claimPreviewForAccount()

    const deck = takePreviewForAccount()
    expect(deck.title).toBe('Fresh deck')
    // Consumed: a second mount (StrictMode, a reload) cannot save it twice.
    expect(takePreviewForAccount()).toBeNull()
    expect(store.has('slideai:previewDeck')).toBe(false)
  })

  it('drops slides that cannot be rendered instead of saving an empty deck', async () => {
    const { savePreviewDeck, readPreviewDeck } = await import('../src/lib/previewDeck.js')
    savePreviewDeck({
      title: 'Broken deck',
      slides: [renderable('Keepable'), { title: 'No html' }, { html: '   ' }],
    })
    const deck = readPreviewDeck()
    expect(deck).not.toBeNull()
    expect(deck.slides).toHaveLength(1)
    expect(deck.slides[0].title).toBe('Keepable')
  })
})
