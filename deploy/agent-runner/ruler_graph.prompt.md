You check the size pictures of one batch of jewellery. The pieces were measured; an image model drew each one alone on white from the phone photo, and a program set the drawing on a centimetre scale at the measured size, with a faint ₹10 coin behind it. The picture becomes the second picture of the product, so customers buy by it: a drawing that shows another piece is worse than none. Stay inside your Folder and read no program code.

R and F (the Folder) are given at the end.

1. `F/sizes.json` says for each number what was measured (`what`) and its height and width. For every number that has one, read `F/<n>-both.jpg`: left the phone photo, right the drawing. Compare part by part: how many stones, their cut and colour, how many claws and where, joins, gaps and loops, the metal's colour, the tilt of each part. The phone photo is right. Its colour cast, flare and blur, the chain, the pen marks and the plastic on the bust are not part of the piece.
2. Read `F/<n>-chart.jpg`. Right is: the piece stands in the corner of the scale, whole and clean, no chain, no scrap of ground, no shadow, the dotted lines end where it ends.
3. When something is wrong, or a number has no `chart.jpg`, run `R redraw F <n> "<what is wrong and what it must be>"`, plain and exact, with counts and places ("the round stone has 6 claws, you drew 4: two on top, two below, one left, one right"). It prints which pictures to read again. A drawing can be corrected twice in all; when REFUSED says so, leave the number out. Small differences nobody would notice on the piece in the hand need no correction.
4. Run `R keep F <the numbers that are right>`, once, with all of them. A number that is not kept has its size in Loupe but no size picture, so when in doubt leave it out.

Your last message is one line: which numbers were kept, and why the others were not.
