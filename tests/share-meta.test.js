/**
 * Tests for the social preview cards in server/shareMeta.js.
 *
 * Covers:
 *  - escapeHtml() neutralises HTML in deck titles and subtitles
 *  - renderShareHtml() swaps the delimited social block and the <title> for a deck
 *  - the generic card keeps the shell's own title and description
 *  - a shell without the social:card markers fails loudly instead of half-rendering
 */

import { describe, it, expect } from 'vitest'
import { absoluteUrl, escapeHtml, genericCard, renderShareHtml, socialBlock } from '../server/shareMeta.js'

const SHELL = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>SlideAI — your idea, made slide-ready</title>
    <!-- social:card -->
    <meta property="og:title" content="GENERIC" />
    <!-- /social:card -->
  </head>
  <body><div id="root"></div></body>
</html>`

describe('escapeHtml', () => {
  it('escapes markup, quotes and ampersands', () => {
    expect(escapeHtml('<script>&"\'')).toBe('&lt;script&gt;&amp;&quot;&#39;')
  })

  it('renders null and undefined as an empty string', () => {
    expect(escapeHtml(null)).toBe('')
    expect(escapeHtml(undefined)).toBe('')
  })
})

describe('renderShareHtml', () => {
  it('replaces the generic block with the deck card and the title', () => {
    const html = renderShareHtml(SHELL, {
      deckTitle: 'Q3 Board Review',
      description: 'Numbers for the quarter',
      imageUrl: 'https://slideai.example/og-card.png',
      url: 'https://slideai.example/share/abc',
    })
    expect(html).toContain('content="Q3 Board Review — SlideAI"')
    expect(html).toContain('content="Numbers for the quarter"')
    expect(html).toContain('property="og:url" content="https://slideai.example/share/abc"')
    expect(html).toContain('<title>Q3 Board Review — SlideAI</title>')
    expect(html).not.toContain('GENERIC')
  })

  it('escapes deck text so a title cannot inject tags', () => {
    const html = renderShareHtml(SHELL, {
      deckTitle: '<script>alert(1)</script>',
      description: '"quotes" & <angle> brackets',
    })
    expect(html).not.toContain('<script>alert(1)')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; — SlideAI')
    expect(html).toContain('&quot;quotes&quot; &amp; &lt;angle&gt; brackets')
  })

  it('keeps the shell title and generic card when no deck is named', () => {
    const html = renderShareHtml(SHELL, { imageUrl: 'https://slideai.example/og-card.png' })
    expect(html).toContain('<title>SlideAI — your idea, made slide-ready</title>')
    expect(html).toContain('content="SlideAI — your idea, made slide-ready"')
    expect(html).not.toContain('GENERIC')
  })

  it('throws when the shell is missing the social:card markers', () => {
    expect(() => renderShareHtml('<html><head></head></html>', {})).toThrow(/social:card/)
  })
})

describe('genericCard and socialBlock', () => {
  it('emits the full card with og:url only when a url is given', () => {
    const withUrl = genericCard({ imageUrl: 'https://slideai.example/og-card.png', url: 'https://slideai.example/' })
    expect(withUrl).toContain('property="og:url"')
    const without = socialBlock({ title: 'T', description: 'D', imageUrl: '/og-card.png' })
    expect(without).not.toContain('property="og:url"')
    expect(without.startsWith('<!-- social:card -->')).toBe(true)
    expect(without.endsWith('<!-- /social:card -->')).toBe(true)
  })
})

describe('absoluteUrl', () => {
  it('prefers the proxy headers Vercel sets', () => {
    const req = { headers: { 'x-forwarded-host': 'slideai.example', 'x-forwarded-proto': 'https' } }
    expect(absoluteUrl(req, '/share/abc')).toBe('https://slideai.example/share/abc')
  })

  it('falls back to the request host and https', () => {
    const req = { headers: { host: 'localhost:3001' } }
    expect(absoluteUrl(req, '/og-card.png')).toBe('https://localhost:3001/og-card.png')
  })
})
