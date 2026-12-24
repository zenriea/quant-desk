// Every text the interface can show has a translation, with the same placeholders. Node reads the sources; no browser needed.
import { strict as assert } from "node:assert";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const web = new URL("../web/", import.meta.url), read = (path) => readFileSync(new URL(path, web), "utf8");
const sources = readdirSync(web, { recursive: true }).map((path) => path.replaceAll("\\", "/")).filter((path) => /\.m?js$/.test(path) && !/^(vendor|i18n)\/|core\/i18n/.test(path));
const STRING = '"(?:[^"\\\\]|\\\\.)*"', text = (literal) => JSON.parse(literal);
const placeholders = (s) => [...new Set(s.match(/\{\w+\}/g) || [])].sort();

function textsOfPage(html) {
  const found = [], decode = (s) => s.replaceAll("&amp;", "&").replaceAll("&lt;", "<").replaceAll("&gt;", ">").trim();
  let body = html.slice(html.indexOf("<body>")).replace(/<(script|svg)[\s\S]*?<\/\1>|<!--[\s\S]*?-->/g, "");
  body = body.replace(/<(\w+)([^>]*\sdata-t(?=[\s>])[^>]*)>([\s\S]*?)<\/\1>/g, (_, tag, attrs, inner) => (found.push(inner.trim()), `<${tag}${attrs}></${tag}>`));
  for (const [, , value] of body.matchAll(/\s(aria-label|title|placeholder)="([^"]+)"/g)) found.push(decode(value));
  for (const [, value] of body.matchAll(/>([^<>]+)</g)) if (/\p{L}/u.test(value)) found.push(decode(value));
  return found;
}
function textsOfModule(path) {
  const code = read(path), found = [];
  for (const [, literal] of code.matchAll(new RegExp(`(?<![\\w.$])t\\(\\s*(${STRING})`, "g"))) found.push(text(literal));
  for (const [, one, many] of code.matchAll(new RegExp(`(?<![\\w.$])plural\\([^"\`;]*?,\\s*(${STRING}),\\s*(${STRING})`, "g"))) found.push(text(one), text(many));
  return found;
}
const used = new Set([...textsOfPage(read("index.html")), ...sources.flatMap(textsOfModule)]);

// Words that are the same everywhere: names, symbols and units.
const SAME = new Set(["QuantDesk", "1D", "1W", "1M"]);
for (const file of readdirSync(new URL("i18n/", web)).filter((name) => name.endsWith(".mjs"))) {
  const words = (await import(new URL(`i18n/${file}`, web))).default;
  test(`${file} has every text of the interface`, () => {
    const missing = [...used].filter((key) => !SAME.has(key) && !Object.hasOwn(words, key));
    assert.deepEqual(missing, [], `${missing.length} texts have no translation`);
  });
  test(`${file} keeps the values of each text`, () => {
    for (const [key, value] of Object.entries(words)) assert.deepEqual(placeholders(value), placeholders(key), key);
  });
  test(`${file} translates nothing that is gone, and nothing twice`, () => {
    // server.mjs holds messages the API writes, so no page has them.
    const parts = readdirSync(new URL(`i18n/${file.slice(0, -4)}/`, web));
    const unused = Object.keys(words).filter((key) => !used.has(key) && !(key in server));
    assert.deepEqual(unused, []);
    const all = parts.flatMap((part) => [...read(`i18n/${file.slice(0, -4)}/${part}`).matchAll(new RegExp(`^  (${STRING}):`, "gm"))].map(([, key]) => text(key)));
    assert.deepEqual(all.filter((key, i) => all.indexOf(key) !== i), [], "the same text in two files");
  });
}
const server = await import(new URL("i18n/tr/server.mjs", web)).then((m) => m.default, () => ({}));

test("texts are written out, so this test can find them", () => {
  // A variable called t would hide the function, and only fail once that line runs.
  for (const path of sources) if (/import \{[^}]*\bt\b[^}]*\} from "[^"]*i18n\.mjs"/.test(read(path))) assert.doesNotMatch(read(path), /\b(?:const|let|function) t\b|\bt =>|[([,] ?t(?:, \w+)*[)\]](?=\s*=>|\)\s*=>)/, path);
  for (const path of sources) for (const [call] of read(path).matchAll(/(?<![\w.$])t\((?!\s*["`)])[^)]{0,60}/g)) assert.fail(`${path}: ${call}`);
  for (const path of sources) {
    const code = read(path), calls = code.match(/(?<![\w.$])plural\(/g)?.length || 0;
    assert.equal(textsOfModule(path).length - (code.match(new RegExp(`(?<![\\w.$])t\\(\\s*${STRING}`, "g"))?.length || 0), calls * 2, `${path}: a plural() this test cannot read`);
  }
});
