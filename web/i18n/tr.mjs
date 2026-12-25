// Turkish. One file per part of the desk; the English text is the key.
import shell from "./tr/shell.mjs";
import trading from "./tr/trading.mjs";
import research from "./tr/research.mjs";
import rooms from "./tr/rooms.mjs";
import journal from "./tr/journal.mjs";
import summary from "./tr/summary.mjs";
import server from "./tr/server.mjs";
export default { ...shell, ...trading, ...research, ...rooms, ...journal, ...summary, ...server };
export { server };
