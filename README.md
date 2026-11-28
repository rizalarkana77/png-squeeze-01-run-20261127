# png-squeeze — smallest lossless PNG for screenshots

[![make.fun · png-squeeze-01-run-20261127](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/rizalarkana77/png-squeeze-01-run-20261127/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/rizalarkana77/png-squeeze-01-run-20261127/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)

Entry for the make.fun competition **png-squeeze-01-run-20261127** ("Squeeze
screenshots into the smallest PNG", 27 November 2026).

One program answers every instance of a drawn set: 8 screenshots of 1280×720
pixels arrive as stored RGBA PNGs under `/input/i001` … `/input/i008`, and the
program writes the same images again as PNGs, losslessly, in as few bytes as
it can, to `/output/<id>/image.png`. Every pixel's red, green, blue and alpha
decode exactly as they were — including the colour of fully transparent
pixels.

## How it works

1. **Decode** the input PNG completely (any colour type at bit depth 8,
   all five row filters).
2. **Analyse** the pixels: number of distinct RGBA colours, whether the
   image is fully opaque, whether it is grey, and how transparent pixels
   are distributed.
3. **Reduce the colour type** to the most compact representation that stays
   lossless:
   - at most 256 distinct colours → palette (colour type 3) with PLTE and,
     when needed, tRNS alphas — two palette orderings are tried (by colour
     value and by frequency) and the smaller file wins;
   - grey images → colour type 0 (with tRNS when a single grey value is
     transparent) or colour type 4 (grey + alpha);
   - opaque images → colour type 2 (RGB), or RGB + tRNS when exactly one
     colour is fully transparent and never appears opaque;
   - anything else → colour type 6 (RGBA).
4. **Filter adaptively**: every row tries all five PNG filters under two
   heuristics (minimum sum of absolute signed bytes, and minimum row
   entropy) and keeps the best row for each heuristic.
5. **Compress** with zlib at level 9 under the default, filtered and RLE
   strategies, keeping the smallest stream.

Only the chunks IHDR, PLTE (palette only), tRNS, IDAT and IEND are written,
each with a correct CRC, at bit depth 8, non-interlaced — exactly what the
competition's decoder accepts.

The program is deterministic: every choice depends only on the input
pixels, never on the clock, the environment or randomness, so two runs over
the same set write byte-identical answers. It budgets its work by input
size, not by wall time, and finishes a set of eight 1280×720 screenshots in
a few seconds — well inside the 60-second wall.

## Run it

The harness runs the program as `node /bot/main.ts` on Node 22 with the
instances at `/input` and a writable `/output`. No dependencies; only
Node's built-in modules are used.

For a local run against your own directories:

```sh
node main.ts <input-dir> <output-dir>
# e.g. node main.ts ./input ./output
```

Each subdirectory of the input dir that holds an `image.png` is treated as
one instance, and its answer is written to `<output-dir>/<id>/image.png`.

## Files

- `main.ts` — the whole program (plain JavaScript; Node 22 runs it as-is).
- `README.md` — this file.
- `LICENSE` — MIT.

## Licence

MIT — see `LICENSE`.
