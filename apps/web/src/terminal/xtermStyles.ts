/**
 * The two style helpers xterm.js calls in place of its own (see build/xtermCsp.ts). The
 * page's Content-Security-Policy stays `style-src 'self'`: nothing here parses a `<style>`
 * element or a `style` attribute. Both write through the CSS object model, which the policy
 * leaves to scripts it already trusts.
 */

/**
 * Stands in for a `<style>` element: text set on it goes to a stylesheet adopted by the
 * page, and removing it takes the stylesheet away. The element itself is an empty
 * `<template>`, because even an empty `<style>` is reported as a violation.
 */
export const styleElement = (): HTMLElement => {
  const element = document.createElement("template")
  const sheet = new CSSStyleSheet()
  let text = ""
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
  Object.defineProperty(element, "textContent", {
    get: () => text,
    set: (value: string | null) => {
      text = value ?? ""
      sheet.replaceSync(text)
    },
  })
  Object.defineProperty(element, "remove", {
    value: () => {
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== sheet)
      Element.prototype.remove.call(element)
    },
  })
  return element
}

/** Adds one declaration, such as `color:#01c803`, to an element. */
export const addStyle = (element: HTMLElement, declaration: string): void => {
  element.style.cssText += `${declaration};`
}
