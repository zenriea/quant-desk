// Runs before the first paint, so the page never flashes the wrong theme, corners, language or room.
// Day by day, night by night, unless a theme was chosen. components/look.mjs changes these choices.
(() => {
  const root = document.documentElement, saved = (key) => { try { return localStorage.getItem(`qd-${key}`); } catch { return null; } };
  const room = location.hash.slice(1), rooms = "time market journal research pipeline floor performance strategies orders limits system graveyard".split(" ");
  root.dataset.room = rooms.includes(room) ? room : "overview";
  const theme = saved("theme"), hour = new Date().getHours();
  root.dataset.theme = theme === "light" || theme === "dark" ? theme : hour >= 7 && hour < 19 ? "light" : "dark";
  root.dataset.corners = saved("corners") === "round" ? "round" : "square";
  if (saved("holiday") === "on") root.dataset.holiday = "on";
  root.lang = saved("lang") === "tr" ? "tr" : "en";  // the languages of core/i18n.mjs
  if (root.lang !== "en") document.head.append(Object.assign(document.createElement("link"), { rel: "modulepreload", href: `/static/i18n/${root.lang}.mjs` }));
})();
