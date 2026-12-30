export function BrandWordmark({ className }: { className?: string }) {
  return (
    <span
      className={className ? `brand-wordmark ${className}` : "brand-wordmark"}
    >
      ARG
    </span>
  );
}

// The project's existing brand glyph (assets/brand/arg-wechat.svg): black
// shaft and dot on a transparent field, so it reads on light surfaces.
export function BrandMark({
  size = 28,
  className,
}: {
  size?: number;
  className?: string;
}) {
  return (
    <svg
      className={className ? `brand-glyph ${className}` : "brand-glyph"}
      width={size}
      height={size}
      viewBox="0 0 144 144"
      fill="currentColor"
      aria-hidden="true"
    >
      <g transform="translate(0.45 0.4)">
        <path d="M95.779523 35.478261 L38.220477 80.448316 L72.979085 82.226087 L95.779523 108.521739 Z" />
        <circle cx="64.428921" cy="99.756522" r="8.765217" />
      </g>
    </svg>
  );
}
