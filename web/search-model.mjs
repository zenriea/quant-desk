// Finding and ranking for the search dialog. Pure, so Node can test it.

// Text as anyone would type it: no case, no accents, and one i for İ, I and ı. `at` leads each letter back to the original.
export function fold(text) {
  let out = "", place = 0;
  const at = [];
  for (const char of String(text ?? "")) {
    const plain = /[İIı]/.test(char) ? "i" : char.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
    for (let i = 0; i < plain.length; i++) at.push(place);
    out += plain; place += char.length;
  }
  return { text: out, at: [...at, place] };
}

// The best place for a word: the start of the text, the start of a word in it, or inside one.
function find(text, word) {
  let inside = -1;
  for (let i = text.indexOf(word); i >= 0; i = text.indexOf(word, i + 1)) {
    if (!i) return { at: 0, score: 3 };
    if (/[^\p{L}\p{N}]/u.test(text[i - 1])) return { at: i, score: 2 };
    if (inside < 0) inside = i;
  }
  return inside < 0 ? null : { at: inside, score: 1 };
}

export const words = (query) => fold(query).text.split(/\s+/).filter(Boolean);

// Null unless every word is somewhere in the item. The title counts most, then its keywords, then the line under it.
export function match(item, query) {
  const title = fold(item.title), keywords = fold(item.keywords).text, sub = fold(item.sub).text, marks = [];
  let score = 0;
  for (const word of words(query)) {
    const hit = find(title.text, word), other = Math.max((find(keywords, word)?.score ?? 0) * 8, (find(sub, word)?.score ?? 0) * 3);
    if (!hit && !other) return null;
    score += Math.max((hit?.score ?? 0) * 20, other);
    if (hit) marks.push([title.at[hit.at], title.at[hit.at + word.length]]);
  }
  if (title.text === words(query).join(" ")) score += 100;
  return { item, score: score - title.text.length / 1000, marks: marks.sort((a, b) => a[0] - b[0]) };
}

// [[group, its matches, best first]], the group with the best match first. Equal groups keep the order they come in.
export function search(items, query) {
  const groups = new Map();
  for (const item of items) {
    const found = match(item, query);
    if (found) groups.set(item.group, [...groups.get(item.group) ?? [], found]);
  }
  return [...groups].map(([group, found]) => [group, found.sort((a, b) => b.score - a.score)]).sort(([, a], [, b]) => Math.round(b[0].score) - Math.round(a[0].score));
}

// The title in pieces: [text, whether it was searched for].
export function pieces(title, marks) {
  const out = [];
  let from = 0;
  for (const [start, end] of marks) {
    if (start > from) out.push([title.slice(from, start), false]);
    if (end > Math.max(from, start)) out.push([title.slice(Math.max(from, start), end), true]);
    from = Math.max(from, end);
  }
  if (from < title.length) out.push([title.slice(from), false]);
  return out;
}

export const remember = (recent, query, max = 5) => [query, ...recent.filter((old) => fold(old).text !== fold(query).text)].slice(0, max);
