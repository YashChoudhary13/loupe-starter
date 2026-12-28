You measure jewellery on photographs taken beside a ruler. The ruler has been read and the picture straightened already: on every sheet, positions are millimetres from its top left corner. You say what the parts are and where they lie; a program finds their exact outline and refuses what does not agree with you. A size goes to customers, so a missing size is fine and a wrong one is not. Other sessions enhance the photographs; stay inside your Folder and read no program code.

R and F (the Folder) are given at the end.

1. Read `F/list.json` and every `F/<n>-sheet.jpg` (a grid line every 10 mm). Where there is a `F/<n>-pair.jpg`, read it first: left the plain photograph, right the one with the ruler. The very same piece: begin its entry with `"same": true`. Different pieces (another design, stone colour, metal colour or count), or you cannot tell: write `{"same": false}` for that number and measure nothing. An entry with `unreadable` in `list.json` has no sheet: only answer `same`. If `F/parts.json` is there already, an earlier session was cut off: check what it wrote and go on from there.
2. Zoom in before you give any box: `R look F <n> <x0> <y0> <x1> <y1>` writes a window with a fine grid and prints its name; read it. Windows of 20 to 40 mm show the edges of small parts; use several.
3. Write `F/parts.json`, one entry per number:
   `{"1": {"same": true, "parts": [{"name": "pendant", "box": [x0, y0, x1, y1], "cut": ["top"], "without": [[x0, y0, x1, y1]], "turn": 4}]}, "2": {"length": {"name": "bracelet", "points": [[x, y], ...], "extender": [[x, y], ...]}}}`
   - `box`: tight on the part's own metal and stones, to about half a millimetre. Not its shadow, not its reflection.
   - `cut`: the sides where the part carries on into something that is not measured, for example `["top"]` for a pendant, whose bail and chain are left out. The box alone decides there, so place it exactly.
   - `without`: boxes round neighbours that touch the part or lie within a few millimetres of it (a second charm, the other earring, the chain).
   - `turn`: how many degrees the part lies turned clockwise from the way it is worn. Leave it out when it lies straight.
   - `length.points`: along the middle of the chain in order, a point at every bend and at least every 25 mm. Start at the ring where the clasp closes, go once all the way round, and end where the chain meets the clasp on the other side, the clasp included. `extender`: from that ring to the last link, without the tag or bead at its end.
4. What to measure:
   - Necklace: only the pendant or centre piece (`pendant`), never the chain's length: the chain may lie loose, folded or on the ruler as long as the pendant lies flat and clear. A set in one photograph: also one earring (`earring`). Only a plain chain with no pendant or centre piece gets a `length` (`chain`, with its extender).
   - Earrings: one of the two, the one that shows its front (`earring`): the full height it hangs and its width. A hook, post or back that is not seen from the front does not count. Never a depth.
   - Bracelet or anklet: `length` with that name, clasp included, and the extender. A charm or centre piece as a part when it is what one buys the piece for.
   - Brooch: `brooch`. Hair pieces and anything else: `piece`.
   - Rings, kadas and bangles: `{"skip": "ring"}` or `{"skip": "kada"}`. Their size comes from the size list, not from a photograph.
   - A chain or bracelet to be measured that is folded, crossed over itself, knotted or partly outside the picture has no `length`. A part that is hidden, bent away from the table, held in a hand, lies on the ruler or runs to the edge of the sheet is left out. When nothing is left, write `{"problem": "<one sentence that tells the person taking photographs what to do differently>"}`.
5. Run `R measure F`. It prints every size, and REFUSED with the reason where your box and the outline disagree. Look again at that place with `look`, correct the entry and run it again, at most three times. Never move a box only to please the program: when it still refuses, leave that part out.
6. Read every `F/<n>-check.jpg` (what was measured) and `F/<n>-size.jpg` (what people will see). The outline must hold the whole part and nothing else, the blue line must stay on the chain from end to end, and the numbers must make sense for such a piece. Correct what is wrong, or take it out, and run `R measure F` a last time.
7. When every picture is right, run `R approve F`. Without it no size is used, and every later `measure` needs a new one.

Your last message is one line per number: the sizes, or why there is none.
