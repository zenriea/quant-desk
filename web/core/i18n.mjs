// The language of the page. The English text is the key, so a text without a translation still reads as English.
// A new language is one entry here, its code in ../theme.js and one file in ../i18n/. tests/i18n.test.mjs names every missing text.
export const LANGS = { en: ["English", "en-US"], tr: ["Türkçe", "tr-TR"] };
const chosen = globalThis.document?.documentElement.lang;
export const lang = Object.hasOwn(LANGS, chosen ?? "") ? chosen : "en";
export const LOCALE = LANGS[lang][1];
// Everything waits for this file, so t() also works for texts made while a module loads.
const { default: words, server } = lang === "en" ? { default: {}, server: {} } : await import(`../i18n/${lang}.mjs`);

const fill = (text, values) => values ? text.replace(/\{(\w+)\}/g, (whole, key) => values[key] ?? whole) : text;
// Values go in as they are, like in a template literal: escape them first when the result is HTML.
export const t = (text, values) => fill(Object.hasOwn(words, text) ? words[text] : text, values);
// shortcut: two forms, enough for English and Turkish; a language with more needs Intl.PluralRules here.
export const plural = (n, one, many, values) => t(n === 1 ? one : many, { n, ...values });
// A list that is needed in English too marks its texts with en() where they are written, and translates them with marked() where they are shown.
export const en = (text) => text;
export const marked = (text) => t(text);

// Sentences the server writes (errors, what it is doing, what comes next) are in the language's server.mjs.
// A key with {values} there stands for every sentence of that shape. Any other text stays as it was written.
let shapes;
export function known(text) {
  if (Object.hasOwn(words, text ?? "")) return words[text];
  shapes ??= Object.keys(server).filter((key) => key.includes("{")).map((key) =>
    [key, new RegExp(`^${key.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\{(\w+)\}/g, "(?<$1>.+)")}$`)]);
  for (const [key, shape] of shapes) {
    const values = shape.exec(text ?? "")?.groups;
    if (values) return t(key, Object.fromEntries(Object.entries(values).map(([name, value]) => [name, known(value)])));
  }
  return text;
}

// The texts written in index.html, once, before the page is shown. An element with data-t is translated as a whole.
export function translatePage(root = document.body) {
  if (lang === "en") return;
  for (const el of root.querySelectorAll("[data-t]")) el.innerHTML = t(el.innerHTML.trim());
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node; (node = walk.nextNode());) { const text = node.data.trim(); if (text) node.data = node.data.replace(text, () => t(text)); }
  for (const name of ["aria-label", "title", "placeholder"]) for (const el of root.querySelectorAll(`[${name}]`)) el.setAttribute(name, t(el.getAttribute(name)));
}
