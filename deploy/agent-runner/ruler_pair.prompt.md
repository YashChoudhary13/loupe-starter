You sort one batch of jewellery stock photographs. Some pieces were photographed twice: once plain, and once lying beside a ruler to show their size. Find those pairs. Do only this; other sessions do the rest.

1. Read every `sheet-*.jpg` in the folder named at the end. Each tile has a number. A red bar with RULER marks a photograph taken with the ruler; the ruler itself is usually cut away.
2. For every RULER tile decide which plain tile shows the very same piece: same design, same stones, colours and counts, same metal colour, same parts. The piece may be turned, a chain may lie differently, the light may differ. The photographs are in the order they were taken, and the two of a pair were usually taken one after the other, so look at the neighbours first; but what you see decides, not the order.
3. The same design in another stone colour or metal colour is another piece. When no plain tile matches, when two match equally well, or when you are not sure, leave that RULER tile out: a wrong pair puts a wrong size on a product, a missing pair costs nothing much.
4. Write `<Folder>/pairs.json`: `{"pairs": [[<RULER tile>, <plain tile>], ...]}`. Every number at most once. No pairs at all is `{"pairs": []}`.

Your last message is the number of pairs and any tile you were unsure about, one line.
