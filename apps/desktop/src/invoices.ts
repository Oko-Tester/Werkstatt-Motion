import { localDateKey } from "./appointments";
import { parseEuroInput } from "./money";
import type { InvoicePaymentMethod, InvoiceSummary } from "./types";

/** Was eine Rechnung gerade ist – abgeleitet, nie eigens gespeichert. */
export type InvoiceState = "draft" | "open" | "overdue" | "paid" | "cancelled" | "cancellation";

export const INVOICE_STATE_LABELS: Record<InvoiceState, string> = {
  draft: "Entwurf",
  open: "Offen",
  overdue: "Überfällig",
  paid: "Bezahlt",
  cancelled: "Storniert",
  cancellation: "Storno",
};

/**
 * Der Zustand einer Rechnung. Überfällig ist eine offene Rechnung, deren
 * Fälligkeitstag vorbei ist; am Fälligkeitstag selbst gilt sie noch als offen.
 */
export function invoiceState(
  invoice: InvoiceSummary,
  today: string = localDateKey(new Date()),
): InvoiceState {
  if (invoice.status === "draft") return "draft";
  if (invoice.kind === "cancellation") return "cancellation";
  if (invoice.cancelledByNumber !== null) return "cancelled";
  if (invoice.paidAt !== null) return "paid";
  if (invoice.dueDate !== null && invoice.dueDate < today) return "overdue";
  return "open";
}

/** „Rechnung RE-2026-0012“, „Stornorechnung …“ oder „Rechnung (Entwurf)“. */
export function invoiceTitle(invoice: Pick<InvoiceSummary, "kind" | "number">): string {
  const kind = invoice.kind === "cancellation" ? "Stornorechnung" : "Rechnung";
  return invoice.number === null ? `${kind} (Entwurf)` : `${kind} ${invoice.number}`;
}

/** `2026-11-19` → `19.11.2026`; ohne Datum ein Strich. */
export function formatInvoiceDate(value: string | null): string {
  const match = value === null ? null : /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return match === null ? "–" : `${match[3]}.${match[2]}.${match[1]}`;
}

const quantityFormat = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 3 });

/** Menge in Tausendsteln als Text: 1500 → „1,5“, 1000 → „1“. */
export function formatQuantity(quantityMilli: number): string {
  return quantityFormat.format(quantityMilli / 1000);
}

/**
 * Liest eine Menge in Tausendstel: „1,5“ → 1500, „2“ → 2000, „1.250“ → 1250000,
 * „0.25“ → 250. Höchstens drei Nachkommastellen. Ungültiges ergibt `null`.
 */
export function parseQuantity(raw: string): number | null {
  let text = raw.replace(/\s+/g, "");
  const negative = text.startsWith("-");
  if (negative) text = text.slice(1);
  if (text.includes(",")) {
    // Punkt = Tausendertrennzeichen, Komma = Dezimaltrennzeichen.
    text = text.replace(/\./g, "").replace(",", ".");
  } else if (/^\d{1,3}(\.\d{3})+$/.test(text)) {
    text = text.replace(/\./g, "");
  }
  const match = /^(\d{1,7})(?:\.(\d{1,3}))?$/.exec(text);
  if (match === null) return null;
  const milli = Number(match[1]) * 1000 + Number((match[2] ?? "").padEnd(3, "0") || "0");
  return negative ? -milli : milli;
}

/** Wie `parseEuroInput`, erlaubt aber ein Minus davor (Nachlass als eigene Position). */
export function parseSignedEuro(raw: string): number | null {
  const text = raw.trim();
  const negative = text.startsWith("-");
  const cents = parseEuroInput(negative ? text.slice(1) : text);
  if (cents === null) return null;
  return negative && cents !== 0 ? -cents : cents;
}

/**
 * Menge mal Einzelpreis in Cent, kaufmännisch gerundet – nur für die sofortige
 * Anzeige beim Tippen. Maßgeblich bleibt, was das Backend nach dem Speichern rechnet.
 */
export function lineTotalCents(quantityMilli: number, unitPriceCents: number): number {
  const doubled = BigInt(quantityMilli) * BigInt(unitPriceCents) * 2n;
  const quotient = doubled >= 0n ? (doubled + 1000n) / 2000n : (doubled - 1000n) / 2000n;
  return Number(quotient);
}

/** Steuersätze zur Auswahl, in Hundertstel Prozent. */
export const TAX_RATE_OPTIONS: readonly number[] = [1900, 700, 0];

/** 1900 → „19 %“, 700 → „7 %“. */
export function formatTaxRate(rateBp: number): string {
  return `${new Intl.NumberFormat("de-DE", { maximumFractionDigits: 2 }).format(rateBp / 100)} %`;
}

export const PAYMENT_METHOD_LABELS: Record<InvoicePaymentMethod, string> = {
  transfer: "Überweisung",
  cash: "Bar bezahlt",
  card: "Mit Karte bezahlt",
};

/** Übliche Einheiten als Vorschlag; jede andere lässt sich frei eintippen. */
export const UNIT_SUGGESTIONS: readonly string[] = ["Stk", "Std", "AW", "l", "m", "Satz", "pauschal"];

/** Adresse für `<img src>` aus einer Vorschauseite (SVG, Base64). */
export function previewSource(page: string): string {
  return `data:image/svg+xml;base64,${page}`;
}
