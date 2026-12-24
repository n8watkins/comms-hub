// The app's mark: the Comms Hub tile (a rounded teal square with a white ring and dot) and its name. The tile
// carries its own background, so one drawing reads on a light and on a dark page. This is the app, not a business:
// the account's own lines are drawn by LineMark.

export const BRAND_NAME = "Comms Hub";

export function BrandIcon({ size = 20 }: { size?: number }) {
  return (
    <span className="brand-icon" style={{ width: size, height: size }} aria-hidden="true">
      <svg viewBox="0 0 64 64" width={size} height={size} focusable="false">
        <rect width="64" height="64" rx="14" fill="#0b5e5a" />
        <circle cx="32" cy="32" r="16" fill="none" stroke="#fff" strokeWidth="6" />
        <circle cx="32" cy="32" r="5.4" fill="#fff" />
      </svg>
    </span>
  );
}
