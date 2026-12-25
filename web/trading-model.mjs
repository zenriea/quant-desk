// Which rows the trading pages show, and in what order. No page here, so node can test it.
export function pickTrades(trades, { result = "all", symbol = "", sort = "new" } = {}) {
  const listed = trades.filter((x) => !symbol || x.symbol === symbol);
  const won = listed.filter((x) => x.pnl > 0), lost = listed.filter((x) => x.pnl < 0);
  const rows = [...(result === "won" ? won : result === "lost" ? lost : listed)];
  if (sort !== "new") rows.sort((a, b) => sort === "gain" ? b.pnl - a.pnl : a.pnl - b.pnl);
  return { rows, all: listed.length, won: won.length, lost: lost.length, total: rows.reduce((sum, x) => sum + x.pnl, 0) };
}
