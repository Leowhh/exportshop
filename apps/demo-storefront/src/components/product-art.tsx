import { cx } from "@exportshop/storefront-kit"

export function ProductArt({ handle, title }: { handle: string; title: string }) {
  const shape = handle.includes("lamp")
    ? "lamp"
    : handle.includes("table")
      ? "table"
      : handle.includes("vessel")
        ? "vessel"
        : "archive"
  return (
    <div className={cx("product-art", `product-art-${shape}`)} role="img" aria-label={`Abstract illustration for ${title}`}>
      <span className="art-grid" aria-hidden="true" />
      <span className="art-object" aria-hidden="true">
        <span className="art-object-inner" />
      </span>
      <span className="art-index" aria-hidden="true">ES / 01</span>
    </div>
  )
}
