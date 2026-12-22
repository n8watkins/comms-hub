# Your own line icons

With two or more phone lines, each one can show its own icon in the emails, the Hub and the Android app.
Your icons stay on your computer: `brand/local/` is gitignored, and `scripts/check-open-source-safe.mjs` fails if anything in it is ever committed.

1. Pick a short set name: lowercase letters, digits and dashes, for example `shop`.
2. Put three square PNG files in `brand/local/line-icons/`: `shop-tile-24.png`, `shop-tile-48.png` and `shop-tile-72.png`, each as many pixels wide and high as its name says.
   Give the tile its own background color, because the same image is shown on light and on dark pages.
3. Name the set on the line: `pass-env run -- node scripts/line-set.mjs second --icon shop`.
4. Deploy the Worker and build the Android app from a checkout that has the folder.
   Both builds print the icons they found.

A file that is missing never breaks anything.
The Worker serves the generic Comms Hub tile in its place, and the Android app shows the first letter of the line's name.
The Worker's copy may be cached for a day, so a replaced icon can take that long to show in the emails and the Hub.
