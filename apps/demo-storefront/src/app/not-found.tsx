import Link from "next/link"

export default function NotFound() {
  return (
    <div className="page-container">
      <div className="empty-state-large">
        <span className="eyebrow">404 / Not found</span>
        <h1>This page is not in the demo collection.</h1>
        <Link className="button-link button-primary" href="/products">Back to catalog</Link>
      </div>
    </div>
  )
}
