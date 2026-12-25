import { strict as assert } from "node:assert";
import { test } from "node:test";
import { pickTrades } from "../web/trading-model.mjs";

test("closed trades: winners, losers, one symbol, and the largest first", () => {
  const trades = [["a", "TSLA", 5], ["b", "SOL-USD", -20], ["c", "TSLA", 0], ["d", "TSLA", 40], ["e", "SOL-USD", -3]].map(([id, symbol, pnl]) => ({ id, symbol, pnl }));
  const ids = (options) => pickTrades(trades, options).rows.map((x) => x.id).join("");
  assert.equal(ids(), "abcde");  // as the server sent them: newest first
  assert.equal(ids({ result: "won" }), "ad");
  assert.equal(ids({ result: "lost", sort: "loss" }), "be");
  assert.equal(ids({ symbol: "TSLA", sort: "gain" }), "dac");
  const { all, won, lost, total } = pickTrades(trades, { symbol: "TSLA", result: "won" });
  assert.deepEqual([all, won, lost, total], [3, 2, 0, 45]);  // a trade that made nothing is neither; the sum is of the rows shown
  assert.equal(trades.map((x) => x.id).join(""), "abcde");  // the list itself is left alone
});
