/**
 * Tests for the host-footer collision guard (retireObscuredFooter).
 *
 * The helper runs inside the slide iframe, so there is no layout engine in the
 * test runner. These tests drive it with minimal stand-ins for the DOM APIs it
 * touches (querySelector / createRange / createTreeWalker / getBoundingClientRect)
 * and assert the decisions it makes:
 *   - footer is retired when slide text reaches into its box
 *   - footer is kept when slide text clears it
 *   - the footer's own text never counts as colliding content
 *   - a previously retired footer is restored when the slide no longer collides
 */

import { describe, it, expect } from 'vitest'
import {
  buildSlideDocument,
  retireObscuredFooter,
} from '../src/lib/slideDocument.js'

const FOOTER_ZONE = { left: 0, top: 672, right: 1280, bottom: 720, width: 1280, height: 48 }
const rect = (left, top, width, height) => ({
  left,
  top,
  right: left + width,
  bottom: top + height,
  width,
  height,
})

function textNode(value, lineRects = []) {
  return { nodeValue: value, lineRects }
}

/** A footer whose own text lives inside FOOTER_ZONE, like the real one. */
function fakeFooter(classes = []) {
  const footerText = textNode('My deck 2 / 3', [rect(32, 690, 180, 16)])
  const set = new Set(classes)
  const footer = {
    classList: {
      add: (c) => set.add(c),
      remove: (c) => set.delete(c),
      contains: (c) => set.has(c),
    },
    getBoundingClientRect: () => FOOTER_ZONE,
    contains: (node) => node === footerText,
    _textNode: footerText,
    _classes: set,
  }
  return footer
}

/** A slide whose root holds the given text nodes. */
function fakeSlide(textNodes) {
  return { _children: textNodes }
}

function fakeDoc({ footer, slide } = {}) {
  const body = {
    querySelector: (sel) => {
      if (sel === '.__page-footer') return footer || null
      if (sel === '.slide') return slide || null
      return null
    },
    _children: slide ? slide._children : footer ? [footer._textNode] : [],
  }
  const doc = {
    body,
    createRange: () => {
      let current = null
      return {
        selectNodeContents(n) {
          current = n
        },
        getClientRects() {
          return current?.lineRects || []
        },
      }
    },
    createTreeWalker: (root) => {
      const nodes = root._children || []
      let i = -1
      return {
        nextNode() {
          i += 1
          return i < nodes.length ? nodes[i] : null
        },
      }
    },
  }
  return doc
}

describe('retireObscuredFooter', () => {
  it('retires the footer when slide text reaches into the footer band', () => {
    const footer = fakeFooter()
    const caption = textNode('INVARIANT — never infer paid from request sent.', [
      rect(64, 676, 520, 22),
    ])
    const doc = fakeDoc({
      footer,
      slide: fakeSlide([textNode('Headline', [rect(64, 80, 600, 60)]), caption]),
    })

    expect(retireObscuredFooter(doc)).toBe(true)
    expect(footer.classList.contains('is-retired')).toBe(true)
  })

  it('keeps the footer when slide text clears the band', () => {
    const footer = fakeFooter()
    const body = textNode('Body copy', [rect(64, 80, 600, 60)])
    const lastLine = textNode('Last line', [rect(64, 620, 400, 26)]) // bottom 646 < 672
    const doc = fakeDoc({ footer, slide: fakeSlide([body, lastLine]) })

    expect(retireObscuredFooter(doc)).toBe(false)
    expect(footer.classList.contains('is-retired')).toBe(false)
  })

  it('ignores empty text nodes and non-rendered lines', () => {
    const footer = fakeFooter()
    const blank = textNode('   ', [rect(0, 680, 1280, 40)])
    const hidden = textNode('sr-only', []) // no line boxes
    const doc = fakeDoc({ footer, slide: fakeSlide([blank, hidden]) })

    expect(retireObscuredFooter(doc)).toBe(false)
  })

  it("never treats the footer's own text as colliding content", () => {
    const footer = fakeFooter()
    // No .slide root → the walker falls back to <body>, which also holds the
    // footer's text node. That text sits inside the footer box by definition.
    const doc = fakeDoc({ footer })
    expect(retireObscuredFooter(doc)).toBe(false)
    expect(footer.classList.contains('is-retired')).toBe(false)
  })

  it('restores a previously retired footer once the collision is gone', () => {
    const footer = fakeFooter(['is-retired'])
    const doc = fakeDoc({
      footer,
      slide: fakeSlide([textNode('Clear', [rect(64, 80, 300, 30)])]),
    })

    expect(retireObscuredFooter(doc)).toBe(false)
    expect(footer.classList.contains('is-retired')).toBe(false)
  })

  it('is a no-op without a document, a footer, or a measurable footer box', () => {
    expect(retireObscuredFooter(null)).toBe(false)
    expect(retireObscuredFooter({})).toBe(false)

    const footer = fakeFooter()
    footer.getBoundingClientRect = () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 })
    const doc = fakeDoc({
      footer,
      slide: fakeSlide([textNode('Text', [rect(0, 0, 100, 100)])]),
    })
    expect(retireObscuredFooter(doc)).toBe(false)
  })
})

describe('slide document footer CSS', () => {
  it('defines a hidden state for the host footer', () => {
    const doc = buildSlideDocument(
      { html: '<div class="slide"><h1>Hi</h1></div>', css: '' },
      {},
      { index: 0, total: 3, deckTitle: 'Deck' },
    )
    expect(doc).toContain('.__page-footer.is-retired { display: none; }')
  })
})
