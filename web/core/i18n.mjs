// The language of the page. The English text is the key, so a text without a translation still reads as English.
// A new language is one entry here, its code in ../theme.js and one file in ../i18n/. tests/i18n.test.mjs names every missing text.
export const LANGS = { en: ["English", "en-US"], tr: ["Türkçe", "tr-TR"] };
const chosen = globalThis.document?.documentElement.lang;
export const lang = Object.hasOwn(LANGS, chosen ?? "") ? chosen : "en";
export const LOCALE = LANGS[lang][1];
// Everything waits for this file, so t() also works for texts made while a module loads.
const words = lang === "en" ? {} : (await import(`../i18n/${lang}.mjs`)).default;

const fill = (text, values) => values ? text.replace(/\{(\w+)\}/g, (whole, key) => values[key] ?? whole) : text;
// Values go in as they are, like in a template literal: escape them first when the result is HTML.
export const t = (text, values) => fill(Object.hasOwn(words, text) ? words[text] : text, values);
// shortcut: two forms, enough for English and Turkish; a language with more needs Intl.PluralRules here.
export const plural = (n, one, many, values) => t(n === 1 ? one : many, { n, ...values });

// The texts written in index.html, once, before the page is shown. An element with data-t is translated as a whole.
export function translatePage(root = document.body) {
  if (lang === "en") return;
  for (const el of root.querySelectorAll("[data-t]")) el.innerHTML = t(el.innerHTML.trim());
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node; (node = walk.nextNode());) { const text = node.data.trim(); if (text) node.data = node.data.replace(text, () => t(text)); }
  for (const name of ["aria-label", "title", "placeholder"]) for (const el of root.querySelectorAll(`[${name}]`)) el.setAttribute(name, t(el.getAttribute(name)));
}
