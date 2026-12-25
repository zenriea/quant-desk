// What the search finds, in which order, and which letters it marks.
import { strict as assert } from "node:assert";
import { test } from "node:test";

import { fold, match, pieces, remember, search } from "../web/search-model.mjs";

const titles = (items, query) => search(items.map((title) => ({ group: "g", title })), query).flatMap(([, found]) => found.map(({ item }) => item.title));
const marked = (title, query) => pieces(title, match({ title }, query).marks).map(([text, on]) => on ? `[${text}]` : text).join("");

test("Turkish letters are found from any keyboard, in both directions", () => {
  for (const [query, title] of [["gunluk", "Günlük"], ["GÜNLÜK", "günlük"], ["ISLEM", "işlem"], ["işlem", "İŞLEM"], ["islem", "ISLEM"], ["ısı", "Isı"], ["cokus", "Çöküş testi"], ["ı", "Limits"]])
    assert.ok(match({ title }, query), `${query} finds ${title}`);
  assert.equal(match({ title: "Günlük" }, "gunluz"), null);
});

test("the matched letters are marked in the original text", () => {
  assert.equal(marked("Günlük kayıtları", "gunluk"), "[Günlük] kayıtları");
  assert.equal(marked("İşlem salonu", "salon isl"), "[İşl]em [salon]u");
  assert.equal(marked("NVDA", "nvd"), "[NVD]A");
});

test("a start beats a word, a word beats the middle, and the exact title comes first", () => {
  assert.deepEqual(titles(["Backtest range", "Range test", "Arrange", "Range"], "range"), ["Range", "Range test", "Backtest range", "Arrange"]);
});

test("every word has to be somewhere: title, keywords or the line under it", () => {
  const item = { group: "ideas", title: "Weekend crypto breakouts", keywords: "#14", sub: "Missed gates" };
  for (const query of ["#14", "crypto missed", "break week", "gates"]) assert.ok(match(item, query), query);
  assert.equal(match(item, "crypto passed"), null);
});

test("the group with the best match comes first", () => {
  const items = [{ group: "pages", title: "Orders", sub: "Every order, NVDA too" }, { group: "symbols", title: "NVDA" }, { group: "symbols", title: "NVDX" }];
  assert.deepEqual(search(items, "nvda").map(([group, found]) => [group, found.length]), [["symbols", 1], ["pages", 1]]);
});

test("recent searches are few, newest first, and never twice", () => {
  assert.deepEqual(remember(["a", "Günlük", "c", "d", "e"], "gunluk"), ["gunluk", "a", "c", "d", "e"]);
  assert.equal(remember(["1", "2", "3", "4", "5"], "6").length, 5);
});

test("folding never loses its place", () => {
  const { text, at } = fold("aİ😀ß");
  assert.equal(at.length, text.length + 1);
  assert.equal(at.at(-1), "aİ😀ß".length);
});
