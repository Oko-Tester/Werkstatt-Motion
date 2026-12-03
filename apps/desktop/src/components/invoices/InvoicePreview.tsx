import { INVOICE_STATE_LABELS, previewSource } from "../../invoices";
import type { InvoiceState } from "../../invoices";

interface InvoicePreviewProps {
  /** Die Seiten als SVG (Base64) – derselbe Satz wie im PDF. */
  pages: string[];
  /** Wofür die Vorschau steht, z. B. „Rechnung RE-2026-0012“. */
  label: string;
}

/** Zeigt die gesetzten Seiten untereinander, wie sie gedruckt werden. */
export function InvoicePreview({ pages, label }: InvoicePreviewProps) {
  return (
    <section className="invoice-preview" aria-label={`Vorschau: ${label}`}>
      {pages.length === 0 ? (
        <p className="invoice-preview-empty">Vorschau wird erstellt …</p>
      ) : (
        pages.map((page, index) => (
          <img
            key={index}
            className="invoice-page"
            src={previewSource(page)}
            alt={
              pages.length === 1
                ? `Vorschau ${label}`
                : `Vorschau ${label}, Seite ${index + 1} von ${pages.length}`
            }
            draggable={false}
          />
        ))
      )}
    </section>
  );
}

/** Kleines Schild mit dem Zustand einer Rechnung. */
export function InvoiceStateBadge({ state }: { state: InvoiceState }) {
  return <span className={`invoice-badge is-${state}`}>{INVOICE_STATE_LABELS[state]}</span>;
}
