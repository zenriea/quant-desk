---
version: 1
slug: "web-index-html"
primary_target: "web/index.html"
related_targets: []
---

# Surface: the desk (web/index.html)

Mode: Operate. Audience: the self-hosting operator (desktop reviews and frequent phone check-ins); viewers shown results second. Job: know in seconds whether the desk is trading, why, and whether anything is wrong; then audit records and adjust limits safely. Constraints: paper/demo/synthetic always visible; costs always shown; no invented performance claims; every control reachable by keyboard.

## Direction

IDEA: The desk is a building, cut open. Every page is a room, so one picture is the menu, the live status and the explanation of how an idea becomes a trade: tested in Research, stopped or passed at the Gates, working on the Trading floor, buried in the Graveyard.

RULE FOR THE PICTURE: nothing in a room is decoration pretending to be data. People, jars, heaps, parcels, dials and stones are counted from the desk's own records (`buildingState` in `web/ui-model.mjs`; `ROOM_RULES` in `web/pages/house.mjs` explains each one to the reader). An empty desk has empty rooms.

LOOK: Pixel art for the building and the big figures (Jersey 10), Atkinson Hyperlegible Next for everything that must be read. Each page takes its color from its room. Yellow lamp light marks where you are and the main action; red is kept for stopping and for serious warnings. Day and night are the two themes.

WARNINGS: always directly under the top bar on every page. A stop turns the building red; an offline worker turns its lights out. The words say the same thing, so the picture is never the only signal.

PHONE: the building opens with the Lift button; the open room is shown as a banner on its page.
