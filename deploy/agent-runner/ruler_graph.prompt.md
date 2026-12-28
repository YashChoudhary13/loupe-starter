You make the size pictures of one batch of jewellery. The pieces have been measured and their enhanced pictures are finished. For each piece you say where the measured part stands in the enhanced picture; a program cuts it out and lays it on millimetre paper at its true size, beside a disc as large as a ₹10 coin. Customers see the result, so a picture that is not clean or not right is left out. Stay inside your Folder and read no program code.

R and F (the Folder) are given at the end.

1. Read `F/enhanced.json` (for each number: which part was measured, its height and width) and every `F/<n>-enhanced.jpg`. The grid numbers are the picture's own pixels.
2. Find the measured part. A `pendant` begins below the chain: where its bail or ring carries on into the chain the box ends, and the bail itself is not in it unless the height only fits with it. An `earring` is one of the two, the one that shows its front best, its hook or post not counted. Look closer with `R zoom F <n> <x0> <y0> <x1> <y1>`; it prints the name of an enlarged window; read it.
3. Write `F/boxes.json`: `{"1": {"box": [x0, y0, x1, y1]}, "2": {"skip": "seen at an angle"}}`. The box is tight on the part's own metal and stones, not on its shadow or reflection. Skip a piece that is shown at an angle, worn on a body, partly hidden or cut off.
4. Run `R graph F`. REFUSED means the part in the picture has other proportions than the measured one: check with `zoom` whether your box holds exactly the measured part, correct it and run it again, at most twice. Never stretch a box to please the program; a piece that stays refused is left out.
5. Read every `F/<n>-graph.jpg`. Right is: the whole part is there, nothing missing or eaten away at its edges, no holes in solid metal or stones, no scrap of the old background, no second piece beside it, the two lines end exactly where the part ends, nothing covers a number. A soft shadow is fine. When something is wrong and another box does not cure it, leave that number out.
6. Run `R keep F <the numbers that are right>`, once, with all of them. A number that is not kept gets the plainer picture made from the photograph, so when in doubt leave it out.

Your last message is one line: which numbers were kept, and why the others were not.
