// The owner's mark, "n8builds.dev" with its monogram. Two files, because the light-background monogram
// has a navy 8 that would vanish on a dark page: the theme picks one (see .brand in app.css). Both are
// 96 px, 64-color PNGs made from the originals (about 1.7 kB each).

import darkIcon from "../assets/n8builds-dark-96.png";
import lightIcon from "../assets/n8builds-light-96.png";

export const BRAND_NAME = "n8builds.dev";

export function BrandIcon({ size = 20 }: { size?: number }) {
  return (
    <span className="brand-icon" style={{ width: size, height: size }} aria-hidden="true">
      <img className="on-light" src={lightIcon} alt="" width={size} height={size} />
      <img className="on-dark" src={darkIcon} alt="" width={size} height={size} />
    </span>
  );
}

export function Brand({ size = 20 }: { size?: number }) {
  return (
    <span className="brand">
      <BrandIcon size={size} />
      <span>{BRAND_NAME}</span>
    </span>
  );
}
