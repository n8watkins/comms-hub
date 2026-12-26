// Which line a call is on: the line's icon (the tile the Worker serves at /brand), or its name in the line's own
// chip colors when it has no icon. The calls and the keypad show it only when the account has more than one line;
// Settings names the business with it even when there is only one.

import type { ApiLine } from "../api/types";
import { FALLBACK_CHIP, lineWords, useLines } from "../app/lines";

export function LineMark({ line, size = 16, named = false }: { line: ApiLine; size?: number; named?: boolean }) {
  const { byId } = useLines();
  const chip = byId(line.id)?.chip ?? FALLBACK_CHIP;
  const words = lineWords(line);
  if (line.icon) {
    return (
      <span className={`line-mark${named ? " named" : ""}`} title={words}>
        <img className="line-icon" src={line.icon.x1} srcSet={`${line.icon.x1} 1x, ${line.icon.x2} 2x, ${line.icon.x3} 3x`} alt="" width={size} height={size} />
        {named ? <span className="line-name">{line.name}</span> : <span className="sr-only">{line.name}</span>}
      </span>
    );
  }
  return (
    <span className="line-mark line-chip" title={words} style={{ background: chip.bg, color: chip.fg }}>
      {line.name}
    </span>
  );
}
