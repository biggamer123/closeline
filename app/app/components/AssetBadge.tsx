import { BADGE } from "@/lib/ui";

export function AssetBadge({ assetId, size = 36 }: { assetId: string; size?: number }) {
  const b = BADGE[assetId] ?? { text: assetId.slice(0, 3), bg: "#1a252d", fg: "#e7eef3" };
  return (
    <span
      className="font-display inline-flex shrink-0 items-center justify-center rounded-full font-semibold"
      style={{ width: size, height: size, background: b.bg, color: b.fg, fontSize: size * (b.text.length > 2 ? 0.3 : 0.38) }}
      aria-hidden="true"
    >
      {b.text}
    </span>
  );
}
