// Which phone line a call came in on, and how that line is shown: its name and its brand icon.
//
// The owner may run more than one business line through the same receptionist (n8builds.dev now,
// TechForPros later). The line is found from the number that was called (`calls.to_number`); any
// number not listed in LINE_BY_NUMBER is the default line. To add a line: add an entry to LINES,
// add its number to LINE_BY_NUMBER, and (optionally) its icon files to ICONS.
//
// Icons are small PNGs served by this Worker at /brand/<file>. Email clients fetch them over HTTPS
// (Gmail through its image proxy); when images are off, the line's name still identifies it, so the
// icon is never the only signal.
//
// Which icon where:
// - Emails show the square tile (navy tile, white n, blue 8). Gmail's dark mode recolors the email's
//   light backgrounds to dark but never touches images, and it does not reliably honor
//   prefers-color-scheme, so one image has to read on white and on Gmail's dark gray. The tile carries
//   its own dark background, so it does; the transparent mark's navy 8 would vanish on dark.
// - Pages (the call page and the owner pages) follow the device theme exactly, so they show the
//   transparent mark (cyan n, navy 8) in light and the tile in dark, through <picture>.

export type LineId = "n8builds" | "techforpros";

export interface LineIcon {
  /** For the emails: the tile at 3x, drawn at ICON_SIZE. */
  email: string;
  /** For light pages: 1x, 2x and 3x of the transparent mark. */
  light: readonly [string, string, string];
  /** For dark pages: 1x, 2x and 3x of the tile. */
  dark: readonly [string, string, string];
}

export interface Line {
  id: LineId;
  /** The name shown beside the icon, as the business writes it (its web address). */
  name: string;
  /**
   * A color pair for places that show the line as a chip (the Hub app): must keep 4.5:1 contrast. The
   * emails and pages show the name in the normal ink beside the icon instead.
   */
  chipBg: string;
  chipFg: string;
  icon: LineIcon | null;
}

/** The brand icon is drawn at this size (px) in emails and pages. */
export const ICON_SIZE = 24;

export const LINES: Record<LineId, Line> = {
  n8builds: {
    id: "n8builds",
    name: "n8builds.dev",
    // The navy of the N8 Builds monogram.
    chipBg: "#000924",
    chipFg: "#ffffff",
    icon: {
      email: "n8-tile-72.png",
      light: ["n8-mark-24.png", "n8-mark-48.png", "n8-mark-72.png"],
      dark: ["n8-tile-24.png", "n8-tile-48.png", "n8-tile-72.png"],
    },
  },
  techforpros: {
    id: "techforpros",
    name: "techforpros.com",
    // A placeholder until the TechForPros mark exists: a distinct teal, text only.
    chipBg: "#0b5e5a",
    chipFg: "#ffffff",
    icon: null,
  },
};

export const DEFAULT_LINE: LineId = "n8builds";

/**
 * Called number (E.164) to line. Empty while n8builds.dev is the only line: every call is n8builds.dev.
 * When the TechForPros number is set up, add it here, for example `"+15555550123": "techforpros"`.
 */
export const LINE_BY_NUMBER: Readonly<Record<string, LineId>> = {};

/** The line a call came in on, from the number that was called; the default line for anything unknown. */
export function lineFor(toNumber: string | null | undefined, byNumber: Readonly<Record<string, LineId>> = LINE_BY_NUMBER): Line {
  const id = typeof toNumber === "string" ? byNumber[toNumber.trim()] : undefined;
  return LINES[id ?? DEFAULT_LINE];
}

// -- The icon files -------------------------------------------------------------------------------

export const BRAND_PATH = "/brand";

/** The Listen and Read transcript icons in the emails: drawn at this size (px), the files are 3x. */
export const BUTTON_ICON_SIZE = 18;

/** The button icons: blue for outlined buttons, white for filled ones. */
export const BUTTON_ICONS = {
  listen: { blue: "icon-listen-blue.png", white: "icon-listen-white.png" },
  transcript: { blue: "icon-transcript-blue.png", white: "icon-transcript-white.png" },
} as const;

// Kept as base64 so the Worker needs no asset binding. Every file is a 64-color (icons 32-color) PNG:
// - n8-mark-*: the cyan and navy N8 monogram (1254 px original, transparent), trimmed to the letters
//   and resized with Lanczos.
// - n8-tile-*: the Flow N8 Blue monogram tile (1254 px original), its black corners made transparent
//   along the rounded border, resized with Lanczos.
// - icon-*: drawn for these emails (a play symbol in a ring, a page with lines), #2f7ae5 or white.
//   #2f7ae5 keeps over 4:1 on white and on Gmail's dark surfaces.
// - n8builds-20.png and n8builds-40.png: the chip icon of the emails sent before this design, kept so
//   those emails still show it.
const ICONS: Record<string, string> = {
  "n8-tile-24.png":
    "iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAMAAADXqc3KAAAAwFBMVEUACSQAAhcAPYcAQYz9/PwJFC8BNnQBl/YBuP4AAAAAiP8BqfkBJk0BWLoBi8xWXG0BHUcBd9UBxP/l5ugAf38AerYAdO8Bhu8C1P4BR28CWYoBZqUAd/W2ucHGw8gAgrdnbX0BX7ABW8AAaZgBbNEMktAoIzIwN01GTF9fZHRtcYB/g5CNk56WmaSeoaqytb3P0NXb3eEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADRgPUcAAAAQHRSTlP+/v79//////8AV///zP///////wL/gv//////////////0P///////////////////wAAAAAAAAAAAAAAAAAAYxrI7gAAAPlJREFUeNp1kolugzAMhm1wDgiEkJZyt93a3ff7v9zCpQIbvxRF0ec/dmLDPghjf6U4DPYQHDjgSsAPAYQc4Y+QhxDDv4rBWxiGm9zuLwGWJ10bnIEhELPCSqsinABC8vH5yrAsFI8ymU0A2ZGcfh4vRYUYSe1CvR58ER1bt6pCM6xkOjrwiegN8UyUaCu0ElMOTGjHXAE7OmdSqgF4N8CofbCCm1rlbOFg71q6ShFTwXHugJOVjXHPuYEXos4h5bVJI3MncjOC5++2c+gSGiWc/DH57AdZnedp14cl6BC4iqAH/qpPw9GVu9Go++3Wbg5DPz7eQv34/AL1bw0xtT2UaQAAAABJRU5ErkJggg==",
  "n8-tile-48.png":
    "iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAMAAABg3Am1AAAAwFBMVEWTk51PUmQuNEkAZOcAf/8Ai/+6vMPIvb/f3+MACSQAAxkBEzYAdO/8/PwBtvwAqPgAAAAAiPkAlvwBw/4BJk/n5+kAqv8DN3ABZ7ABZs+0trwHQ28BWI0BeswBHEgBLGoAhP8Ah/8Ahv8ENFkBRo4AavcAe/sAi/8Bg/+lqLABPIMBeLPMxsnT1NgAAP8AXNABhs0BlsxobHsAV8o9QVVWWGh6fYoDUH0BVq0BZpYBff8BhLoAkf8Bo9wB0f8nLkR8fXVZAAAAQHRSTlP///8HUgv////+/v/9////AP////7/A/7//////////o+3VP/+/wVh2P/+////AQv/////////////3f9i////1hu+RQAAAkdJREFUeNqVlul6qjAQhuPp2ZhgNlGggFTB3bbu3U5P7/+uOgm4YYvw/Yrwvc8MMyYTIoToiMd/PfuKeqNHcYNmIsRQ9Mf+tEtL5Uz9cR+tgjx0xJ3tQAXF9p3oPBD0+xZYFQSWJojo29X8hvgpyK9Xp6Ififh1SEbryn4k/BHpuXWAaY/Y3TqAYxOblgFZQY8/u+UAWEn48hIcHUDLALBC3kIxHlYCgC7RzBjnrLX4FjhNefmfsT3iwZcAWB+N7YYaBELtXwbJE0eCZ909B4Du7puo9u1GP3pvsdabDkgV4yy8BKDxt7kXAXAYZkOzWBgiugBg2zwRAQcD8OxN8BUAP5pnalj4tcxkDjMEvAvgt/HNd6uJWbStN0xpqXdWyLnibgHIA6z0R27aerl1TEVns4UuUlQsK+yyzHFJYaXXE3hiRmjnC3oBmEQ+ssdUh7iHJDNreVDsNNzqvGneEd2OP8ZvGKV4dBWYBzobtgiSINJEsUpFYO7y7C+k5SGhsgp/A7TniU6G5bWxpJIqLAEoCbipT5zXxkPAL4vgcNODQWXgPfMP1vmXSinVcxlgEhoMbJma/YQBpHKvAe7atqXyXDeN0C9z2xGY604fgBYLINaJGOFCTot9WE0mE7LfqrMZVh3Sg1vK54s9fXZgZUsIFM+BFKqcS/g6jNAdpV2odJDpSBZOKwsqnnwn2dUACrg+jOse9/UGStojI7/myBqO4+pD0R3f1By7faEH+6DWYDdXh7jG1SG/nLhXLifdw+WkzvWng+ZPmFJ2+o+W9mgAAAAASUVORK5CYII=",
  "n8-tile-72.png":
    "iVBORw0KGgoAAAANSUhEUgAAAEgAAABICAMAAABiM0N1AAAAwFBMVEWZnKZYXG0AZdXW19oAefYBhLsAgf8A//8BN40UTG8Aar8BdqoAXvl+gY4lK0EDb+cB0v9COEq6u8IACSQAABUAhv38/PwBtfwARJMBp/sAAAAAlvwATKIBxv4GEy8Aevrj4+UZIzsBV4oBJlMBR3MAZdAAqv8AVK8BdvEBaK4AaPUAAP8AefcAg/8BN2vHyM0BddQpKDsAffsBldIAGkUBevg0NUkBiMt2eogBK2UBWsUBZZgBNlwAVbYBo9sAVf8ynmimAAAAQHRSTlP//xD/o/+cAf3/DP////9V/////v79///+/wD//v/+/f////3//gP9VP/+AZTV/v///wP//nz////9/v//DP8DHM+ncgAAA7FJREFUeNqtmGd72jAQgAWEpEmaLp3wimXwYM+wIbT//19VlmQjg03wuA/wAPbLbZ8OmVy6pnnqP05ILpmM+y/81lAQf/1n1tcT4gQ9PYf0AodM1h/s5gg0+jD7hBz2GHIKnQaE9M2PkQAxzpgEKwCcVxjLG5IxJyFz1DUfiF4AI1i4Rx7M7oiBukyfbwUxHKUznbom6jL/6CU4jNQjP80ueqqToBSHydCpPyFzTVYlQbAnaxOdSK+sQhgC54T6xCsPmpI+enRwaQHqjNHkABWQggkqGfs4A3KCRI1df/2eC8QInU/f/6RXqHwgoMelptm2pi2fMRQGAT5yiJDlJxQEQedvTNE0Q9NcKASCjqZwGMnQfCikkdTHtoV5BhMKX4HCAFOKlTjD8RfXyF66vtsUHO31CxBAp4Zm7XZ7hmrRn1LpZ5+n0dTgJEWlNBAsULsVSXvH4ww+x9jSLTAVKvm3QLBrJWS2YT/DK7drG10J25CkHW+AALUupQbsRg6KIw4uV2mggJwkKIXTam0Amheg4xUoqVEqp9Wg0rRmfOWWO1vPAsGmlSpIOluTdSEtM7ws0+BP7OLa5sfzWT2KZT5PeRNxOcbYZuXRWaGaaDuLhvy8A1cWyNZ1WQsIMRajZoHQOU6ywGRGzQAvbVmsIq1Z8AeZtQazyCVXSdUButTOEB6y7DZC20mFQpXOGTBIYAzLy2wj8V1UuaIRsQd2kmMZbpZpsJD1pYAiaxfc2aFn+JsVikpK1SgF9DvmbF3fH1iSNIWcoI0rQ2aINkIHgkTobRC+AC1ijnQw87wgnQN+B6i98GVz1WJTgBIOmkNaiaQ6u9E6c5QMhEFoGbMN7vQRRhtZr4amDpqgW3xkX8GdGkVNNuQMU0DevSB4jjjW9+EhYdoNjdJMM+yYM3TiqgBPcJy78wj/lY1oyDjOXPoW8FyAeulRywYZh5DjkLnHE9KTHDLNC/JWDgMRljxz3dcDS3LmGN8CNVTQUrRq5gPOsXiZRee1PdwEqZkdOnvJfAxYchSMOp9fNP/a2263e6upfcZt+uKhvYo4Vgrn6ilyPWrGH4HOjQQn+YC+fNLeHP10cgYFHpQYRvF0MOfR6nklhlE5H9PVKhzBys3ZkR9x2YH9Br5S0HtFh5pJUNExa1zVwa+v1F6po+gLOVRwOCan8LjuVXJcr2KB4JD6E19pvJddafTNrliy6BUsWapb+8hFlFcElVhExasxL/dqDO8Tq7Fyy7q6sqwrvD58VNaH/wH8+rtp35iaMwAAAABJRU5ErkJggg==",
  "n8-mark-24.png":
    "iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAMAAADXqc3KAAAAwFBMVEUAAAAGFzYCFzIGFjQNtvkFFjMFFjQFFjUb1PwAAFUFFjQA//8UyPoFFTQEvfok2P0ABDEKqvEKq/kAAH8PuPIAf78WyfcAAP8IpPYUyPgd4/8FDSoAf38Af/8HnfcGnvEYzPEYyfcd2vka2PghyvYEDiwAHBwAJEgASG0RaokLZ5EUhK0bnMMAqqoAqv8Av78QvPUfz/Qf3PsX0PUA/wAkttoiyvAi2vsh4P8AAAAAAAAAAAAAAAAAAAAAAAAAAAD1pnxJAAAAQHRSTlMA+hIs+k9zy/sDswL2kAn5CSr4AigEFwF2y//8AgIOJk6pbIH4zQkHB0r1/vgDAwRNMEmgAQe+1/8AAAAAAAAAR46AlQAAARdJREFUeNqNUtlygzAMlG2MDRgDhnCkudP7vtv//7JKNmSmbTrTfRDMrrysLAD+iZJKclTi/Bh7HivGlIT6ZzfShPi7Ww0pGyECs7QZIgFBzUJizT1/H+RLyBlL8SUOD8ig3e13z2+wyKmVg/RCtnzd6/n8s/jYEIPulCCm/pe5RhRF8eRDpVRolo022mwHfVq8+68TJMZdDMYMLcy2qFydjYLCE9YY8wgtNKa49bPJOMRtoihqsofM6ptg4uOyMghgob0+IYGXSSl8uAqFCmYgPI9xLnxqDpVzQUB7vKq0BKH8gGvnXBCkb2VqvMS1I6s74AK3l7Pp2mtY9X2/gm5cqEQ3lYtfi5o2Sz2dtbY70En9578w4QuSSQ5fXd2m6QAAAABJRU5ErkJggg==",
  "n8-mark-48.png":
    "iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAMAAABg3Am1AAAAwFBMVEUVqeAfzewh2fsqf38Av78f1/cAAAAGFjUWyPkAAFUb1PoNt/oAADgJqfgFFTIFFTIj1PoFFTMA//8DFTEFFTMFFjMFFjQAqPshzPcRyvIJpu4AAP8Af/8EvfgPt+4PtvMKqPIAf38Aqqoc4v8EDCkInewUttQVxvETxPYb1/gk4f8AAH8AmNgYyPIWyfUc1/cWq9ISvvMZ1vUhz/Uh1vgDBSEAJCQKL08LOVkASG0AVX8JXIYAZpkPc5wUirQAkbaS2pV0AAAAQHRSTlPxHFsGBIgA+/oD+vsF9zFP+o8BFm+wzwT6DzQBAgcuT08CA//8OAxz0NL/AgtMsKoUdFqszooH++oHBv8F+/oHbwdpqAAAAlNJREFUeNrVltl24jAMht1ORybBdRJngUDDTCjDUrYus6/v/1Yjr3EIcOhldcPJ6f/ll2xFKoFXBnl7QMD0L3uFQ8q5lAcXAKjhSUEx8iy9wCEAnlMXmfYg5/QR9SNRBLlYbzzOOHB6GPycwxryDpCjBTldsE094pFlUzgDJFoTqUf3wHxgLIQY2wdWmKNhAV7zV1t2A6BY/Q6q2i+Zq7NkxiJpAKmuy7KcKtYHwAOcg7iDx+f9KgzD1f76CuAOO8hlrSoqWjXg359X9/eoD+P4IX4/h6mtIcfXY8c2fkTp53ulVgAin6/gpz2YRBWk6UJfnBDzldVbopzWJidaZJlhMSN5ceNBvbP6HsZQEi/wu9NKmN5aOghYGKlGhpKIt/DOJuX06pMgNZQ9Je/1dovtYmmQF/hxaKEPjFRooPVb+YJqp4lhCRk92t4Cllr/AcpKlDBfSmAYX3/pNKsputL6JVTSoYSnUDl8d6lnmWt01a0TDTwJBUyFfI7Jt5k5VO7dg+6lSa+PgRnd6EtHICR05t4ZMMZsoxTKoW+AgQYe++Ffr06mmy+zPIFRCxDo8GdGvaRbA4E7oG+AKUx+NfoG4KeAoD0sUjtZowsBV0PequEWgY9tIHEKPCRXAs4ZBG5lHACZleh7yKg3NT4dAbAHUnfTSVJQ6n1AXQD7mHUnqyp5fQSIErUYgsPPQfdeB2iWU4eIzLgfEUWM5Ow4iKjwtkPqFsq/zWCw2RzfWJEquFAbKzAry0zT8XECJ1rKoNmJ0kHOYDE+McSD1vJ9m/86dOI/CbZXH8MpHGUAAAAASUVORK5CYII=",
  "n8-mark-72.png":
    "iVBORw0KGgoAAAANSUhEUgAAAEgAAABICAMAAABiM0N1AAAAwFBMVEUe0/IZzPQTpdsDFycILEwLTnMSc5oTsN4VsuMAABMVkr0PuvMA/38kyOwAAAAGFjUWyPkb1PkNt/kKqvkAAFUi1PoAADkFFTIBvv0FFDEA//8FFTMCFC4hzfgFFTIFFTQFFTIJpfEAf70Aqv8AAH8JpuwXx+oECycGnOoPtesPtfEAv78d4/8Ot+sa0/MAf/8AqqoVx/Uj4v8AAP8TxPESxfAZ0O0b1vch1PUPYYcAf38Tps4Xs9USvfMOyckIxvGNlDm/AAAAQHRSTlNlsxMU+/3qSutC+4MCDgD8+vr7+gP6BU8FMAGuFPpvz49xBAMCUi77UEd0BP8rjQIDyv8Bdog30qj6Ag0RswcR0V90gAAAA35JREFUeNrtmGt3ojAQhqPdbru3IBiDCQhULb2u1d7v/f//aidASAKJorvftnN6epTTPLwzmUtShP+RoU/Q/wAiVH6ifwMiBYExFsfy2y4gWBiHWeoVFiVMR6GtOFRSKhbbUVHoNS3ZCZR5bcukd6i7X5HnWUl0KxC16im9I1uACE48l8VbKWJOThWmbqC5I0CaJNTNMV0QZCILIyNKtDNIWxe2fI26xyjWOYQSUbrM9A11EhS20sbIB9YRpK+JbRvJ4F1NEOfjwji/sYUo1fmp5m4DtOTalzFvgyL9r50gDivf7xFaLBYI5c/lA7ei2BEjsSpfPPiXwq5H/sPiHh46Y6TnFtVBsOS+51/60kaj69FjXuCpVmiJ2jVTpgTN8OvC12xUGird03KGYUgjkUehNbNnOH+4tICuH38CyZbZoWeEqAItce6bNqpJeNyotSzcM2pNq/4r/OG3TJIQyCXOtmb0Iz7rrxRgMIAfsMlkUqJyEDyPUxcnVB2S4zvJ0E2Cepiv6WyJ6tmc56Cipvj1r0klSjhHHaQ6HZDYsZ7S4q9u8/FrfitRpaQZwY4oZWquXeHfyh3/rl8V2kppmvyCenDFKIolaIxvlVt3olbBPvCLRjrAzBlrL5W7xnGvFrTC/Ll8wTs+G9Qk9G1N64eOUOQRxy/KszN8geuaeauT4OuJqSGK0taIREstRIdT1c7G/FxynnROmsTFESlqpCSaVT4IewMdSlH5fDTZP2nGlhDzSCFyAF2IBUFhgx8QedVWCqV+8MXgyBMf0Qs5gglagIIKdK6ByqzwDw0OOEFsMwpkoqkbFAz87448bkxNaCRORUvcD/zGdnnMGFKJXrgAOg5soBm49nRi7RgSFGogugZ0sN/kpHs7gKjl6NlQlOijFoJdg4KNoFDbtLkakNWuKdDRJlCkdk3v42IeVaDhOlCU6cGwCBJHlAI0LMwFysyxBnONUGqUSDH7p/i0Ag3toMTIYXnW14s2paVrp8M1oJSJqZoZ5R+GSdTagg2giBZBidc3tvlGRUl5kSK2HWwOSDcoAc1zudfuSSsHJOyaFQTxZHrWZOs5bkW4cdW0k9L6ZdBq7dvfvkWEqe3eR+oBeTM9PSrtuL/hQpsYqHIM7HCDFO9mWTmJUriQUMN3AZqWR+vx1U2XyzqO4zhuX/y3vfdTmRCUfP6T5RNU2x+vSU5hv70l7gAAAABJRU5ErkJggg==",
  "icon-listen-blue.png":
    "iVBORw0KGgoAAAANSUhEUgAAADYAAAA2CAMAAAC7m5rvAAAAYFBMVEUzmf8AAAAueuYygvQ6ffgueuU/f78ueuYueeUAAP8ueuUve+cAf/8ue+dVVf9Vqv8A//8Af38vd9ouaNBVVaoAVaoeetYud98/P38td99/f/8AAH8A/wAqVdQud98ziO5gbJQeAAAAIHRSTlMFAPv+B3QEjFEBL9ACqwMDAQIRBwMDCCUESAICAQZiD6cdgFAAAALySURBVHjavVaJjtwgDI25rwSSzOz27v//ZTkMgUlmd1RVRdqVwvDws/2wPcFfremfwsJNsLjEsr4Oc0x3X2LRL8C0T6eYUTwuZVhG6s9gS/wz0hJC8yLEShOJ+g9hwcFPbkk63hYllu8Q1uewO4CyPaQiLX8w2MMEbHMFUVpZls/5Hdg1TIBBU/H/LFNI5Jw/8pbq7U0d6mt1Zla/6y4zEoGExyMnWEMRaXLumIgZvyckAik/eFbYDQx6H0H+yLC+R2oGXVY5Px0sOGaL6zuwB0EFBt9lwRlwA2yBfCGV0C7s1eaA55+tu/UwDypvz+CLKT/KSe+Q7dEalgILW6Zo3w7F30ccK3QIC6HBRDFG3gvDBXhSRRh4akY6cxm2gi2OlQCzyCgFVPQ4VtwjDDTCavBZcN0JuaVfDpqumFP5tglvL/HoL6aEf+mZiv5UggVIWqRK+5EPtapj6pDTDj8yLAArHCGMsLjm7UikzhEoKZ/Stik5c3CCZaaYFWSpUuCmdCqFv8VxgPVM0WXeYMfnGZaYGjiyG68XCEPj4gmMEsmCjs6o4syLsGiPreEM+5gkRZLLI8lPQ+KLb0NIWgLuVwmIGmuaGxKwYrrf4ATL/GrBKmJq6W7p18uVuPSDuLYkpulIvzxJeYdvrpMyL1JeUMpLezhrB0v8+rridjs+HAj+/EzVQ38SyDxzrEWhbGE9S0VhhbGRrm4jpGYNYTqUl2vh6KNjCYK9liDtzgVPwq6vCl48xrHg+aG86hm3b+5iABBZjrEism+6h2E9y2WZPXbqGChOsJjfxtax4H2p/4HoLLoYAlb8or+aYqbjylJiY5ZTGkScSRbPUg52/rxR5Sw0+ZrDmuG1xV62xfzoW8e1kqu4eBw16mPgvWamwXVju5aP/1q3ZM8GDJ9CdjVgEPk2doRxnHEaNmnpWICKr+7D4SmFW822m0tmxa5Uc1YEwBYnNRkXzmp+fWEw1H6YkxYRXh1DtRNlLhFO/4eh97P1B2JMI3CoP/E+AAAAAElFTkSuQmCC",
  "icon-listen-white.png":
    "iVBORw0KGgoAAAANSUhEUgAAADYAAAA2CAMAAAC7m5rvAAAAYFBMVEUAAAD///////////////////////////////8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAw2ciRAAAAIHRSTlMA/ARzjFEv0KsAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAGfeA3wAAAHcSURBVHjazVaJjsQgCHUAqf//xUsVFfHodJNN1swkLfXxuERC+AcL2nqF2b6dMcARZUWGIntEyZ/p+rR10Q2FB6oAaDCKRDgSyqc4gQrwQCg602ezEu9wELhTJbpDQkZNXOMgxIaJbQcwVSmucB1FbPJ9P9IeJxaq9zxkOD9y2tgpX4tfaY71nRUl9HGBUBTSMtACxGKKqzt1LFUqxyivNLtXTbTKJlwxx9JVMjVdTEJPKNsnOghXcUwtFItyQEfv0dHV4FdJ2UFj4Ve6ngT1N1VBVTwWvt9VbYzgYJ8rGkIAtam5AsN7h+Xsd+0l3Nxg7NmxF363VK2MDRZtHB2sW6piDDZwJiMjLB/RhXpHPsPuZNz1XGDpe1hawn5p5C9DckoA7RNwSLepaC2mlu76vi6uqeC7dhqc25Uyel9WBydxWHUAkyeVDMc0uvPdjqk5EyoyTQE2TYFsU1DZFXYtKKxaUOtBtGl4PUquwegVhcv7D6pa116bmbktz828JpJn26OpCxhB9bZcXjmxtwEzmMgjni+4VonEXcxtBMDH61TGCoyy0Iwa+NXl7WcFPo4KuEYRnCaafHHOjMSPc5D8YrLIPDY8Tl1tUiNZOqu9mPFeDoZuCn0zh/7Z+gFq8gpfcWFa2gAAAABJRU5ErkJggg==",
  "icon-transcript-blue.png":
    "iVBORw0KGgoAAAANSUhEUgAAADYAAAA2CAMAAAC7m5rvAAAAYFBMVEUAAAAueuYygvQueuU2fPEAf/8/f78ueeUA//8ueeUte+QueuUueORVVf8AAP8ff98we9UAf39Vqv8tddwqatQved8zmf8/P78zZplVVaoAAAAAAAAAAAAAAAAAAAAAAACbhwg+AAAAIHRSTlMA+/51CgIEnAHVKLtHAwEICwIDJQZBBQQFAwAAAAAAADv+CxQAAAFZSURBVHja7ZbNdoQgDIUjBgXFFH86bd//RQuMZ86gBBk2s2jvSsEPYq6SALxPskNOkoXUlF1yTo+74cG0nAYHpinbN4JVM64pbibUoslINEOCk1uecpy2Sh2oDtpAsTH6ud49dtgMwmaay4j2nD6mWoENgSCXftyn5QEL4xrwu0sJYfTBDAxGnNeUxcLNFH9WS3j1S+z0EVEJpuAzTqJxQ5eYN/CgHuQVRrsTkdAtVoGtgFdBLlVB+kvTR2qlogIDUpYXYID240l2o3+7/4Td2/0gqbQbXrR7ewT8kt3jJqkMi3wTBpY6rCsM8tlujYrKU/KwG0GV+0bRn1Zu94J7vVClvtWWjuVrSunG7XbPu2XbklBOT0V/3ouwYTSGVW/AlXymSxDpkk8zXjUY7kxR8/nXWJuKdsZzY6Z5EnqFZCvnlhranpMB+GFaPJVvNtmZCTtGOL2xO/4Fm2Yad6RtdroAAAAASUVORK5CYII=",
  "icon-transcript-white.png":
    "iVBORw0KGgoAAAANSUhEUgAAADYAAAA2CAMAAAC7m5rvAAAAYFBMVEUAAAD///////////////////////////////8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAw2ciRAAAAIHRSTlMA/AR1nNUnR7sAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAO4ge8AAAD8SURBVHja7ZbbDgIhDESHcv3/L5bUoCItBaLZl50no06LPbgd4DrRRBPTvKTyPpCy15T4C5KLgpuoJMlXTx/dXIJvweXiOBiCd6YCRhs3i9pEotiuzoPrqQjax6ItqsBRpKE0G8lwarWpjZkK18roxq+E62PbCF83LHMps5sXcFm2+lNGzHa3BnC4jH85JI8kdPI2bhHAGjcIj5Eb9437F90+cL9LbE2yvB6ne7gzVm04snWHjMuH7HBvjYS6f9oJ7lVup6vjaFHpa/G5bIel35ZwVlTEbXq88hcChhOSFyG5/TjDvjINM0kLXUg+aMpKVLOCIegohtJ16fgBdT8MYlZ2xVEAAAAASUVORK5CYII=",
  "n8builds-20.png":
    "iVBORw0KGgoAAAANSUhEUgAAABQAAAAUCAMAAAC6V+0/AAAAwFBMVEUACSUAAhgANHUHFDH6+fkBtvsBO4EAlvMApf/q6uwBXcQBW5ACyf8AAAABJU4Be7ABjPgBSJIBeuEEltkBTHsBSZ0BV7kCZpQAa64Bd9EBg9gEo9pNWm2eoKqmpq8BJ2sAZu8Anv8Bp/8C1f8mJjcqL0QvNEgqW3tTZnxtc4KOhI20t760xdDFx83T1Nje3+IAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACelf0FAAAAQHRSTlP//v7////4/yL/sv//AP///+r////dt/////////////8l//////////////////8AAAAAAAAAAAAAAAAAAAAA1w2fUQAAAMxJREFUeNptkQcOgzAMRe04gxFGoQNo6d7z/rerAwhB1S8rkV7syP6GyAu0GEgHXgS7CeBINPNgDggjIQUgBswl8qkHEClMFoSAooH8zkFLq6yhDuKpfr9uuDhMcapCbCCepdM9sYRxDx+yPq58eVF5aEzcQvIlIa7lNbdKVQAd9Pn39TNXIU32BQ7gaqlKbjNLqYVSMiys2cYYp1lX/nGZSbIxpkyNbsuBiOdxTVdppvuJmiFdUHOJkSGtYWzIX+u8X5OBTeZ1iN91fAHmJgkuHpigtwAAAABJRU5ErkJggg==",
  "n8builds-40.png":
    "iVBORw0KGgoAAAANSUhEUgAAACgAAAAoCAMAAAC7IEhfAAAAwFBMVEUACSQAARcAZdP8/PwBuPwHFDABqPkBmPoAAAAAiPrk5OYBO2gAiP8Cxf4AJUwCSHIBG0cBRJIEWIwAdekBhv8Af/8BePQAiv8BW6oAZ/AAAP8BNVoBaLABd9XV1dkBXMMBh9QAqv8zOU0bIjkAlM09Q1dTVmepp666vMPGu7wBPIQMYZMBgv9qa3mQkp2ssbnDxcsBLmcAO6YEdq4Ai/8B0f8A//8mK0F2eYd/go+GgY6foasAAAAAAAAAAAAAAADviwFJAAAAQHRSTlP+/v7///7//wD///+U/////v//9XcC3Cj/+wH///////8D/////////////6P/////////H/8B//////8AAAAAICGONAAAAdZJREFUeNqNlYly4jAMhiUn8tHcCZCEo6XAQmm3x97X+7/Xykm34C6G/JPMeMZfJFm2/4Ceftd1PBFeTeJaj7WG6ViPxH0OXuVFNdLjKdzqjzeA6Ad5TsT6FvTo5gz1ioqRhlrARSG0XyG+xwFkEUNFQ8B8AsJf2fEShQ9EpFmUAl4CcbYJWZsMz4NYJknY6QH/B7GXHWXfmJGK3zDC9yD++Lm7e/61shOS40UAmZRy+Q5EeAp6PXGBSZjY6rAMpezb9wbSS/BPd5hxQLJfRwymDoi74KDf1EdEnEup6Dg1frDAy3a1vbaD9SYJZUZUco1zp0b806VkkSUfU9sZKflZkrsYO71CAsJHHj3jF2Y6RW4f6SoIruitiF3Wh5NKKbePLrh/sJ2ez9KSQZXjaXAV7EvLlbbiiMHGA273meUW3TQulFqcTg3UxVOfe3CuTEWnI3adUa2wRxHBGOOJiFHC621b09h7ygGNr8aI46VtZdSyaQxzxt1rbvh1D85C3oxPxjbGYqZwd4bWa3o9lymn5L5IhzucnsON65dL5cKYqknx8i0EoiNPEv577TrXOdCRgEk+0FLiYqBJ1S1cJJGqujNSHGKkg63Zmn1VDDB7zf+GIb+PvxHGHHZqF7R6AAAAAElFTkSuQmCC",
};

function decode(base64: string): Uint8Array {
  const bin = atob(base64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** The bytes of an icon file, or null for any other name. */
export function iconBytes(file: string): Uint8Array | null {
  const b64 = Object.prototype.hasOwnProperty.call(ICONS, file) ? ICONS[file] : undefined;
  return b64 ? decode(b64) : null;
}

/** GET /brand/<file>: a public, cacheable icon. Anything else under /brand is a plain 404. */
export function handleBrandAsset(request: Request): Response {
  const { pathname } = new URL(request.url);
  const file = pathname.slice(BRAND_PATH.length + 1);
  const bytes = request.method === "GET" || request.method === "HEAD" ? iconBytes(file) : null;
  if (!bytes) return new Response("not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  return new Response(request.method === "HEAD" ? null : bytes, {
    status: 200,
    headers: {
      "content-type": "image/png",
      "content-length": String(bytes.byteLength),
      // The files never change under the same name; a new icon gets a new name.
      "cache-control": "public, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
      "cross-origin-resource-policy": "cross-origin",
    },
  });
}

/** Absolute URL of an icon file on this Worker, or null when there is no origin to build it from. */
export function iconUrl(origin: string | null | undefined, file: string): string | null {
  if (!origin || !/^https?:\/\/[^/]+$/.test(origin)) return null;
  return `${origin}${BRAND_PATH}/${file}`;
}
