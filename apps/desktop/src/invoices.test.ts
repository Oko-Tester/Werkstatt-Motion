import { describe, expect, it } from "vitest";
import {
  formatInvoiceDate,
  formatQuantity,
  formatTaxRate,
  invoiceState,
  invoiceTitle,
  lineTotalCents,
  parseQuantity,
  parseSignedEuro,
} from "./invoices";
import type { InvoiceSummary } from "./types";

function invoice(overrides: Partial<InvoiceSummary> = {}): InvoiceSummary {
  return {
    id: "inv-1",
    status: "issued",
    kind: "invoice",
    number: "RE-2026-0012",
    customerName: "Müller",
    vehicleName: "VW Golf",
    licensePlate: "M-AB 1",
    vehicleId: null,
    invoiceDate: "2026-11-19",
    dueDate: "2026-12-03",
    grossCents: 48650,
    paidAt: null,
    cancelledByNumber: null,
    cancelsNumber: null,
    createdAt: "2026-11-19T10:00:00.000Z",
    updatedAt: "2026-11-19T10:00:00.000Z",
    issuedAt: "2026-11-19T10:00:00.000Z",
    ...overrides,
  };
}

describe("Zustand einer Rechnung", () => {
  it("leitet ihn aus Status, Zahlung, Storno und Fälligkeit ab", () => {
    expect(invoiceState(invoice({ status: "draft", number: null }), "2026-11-20")).toBe("draft");
    expect(invoiceState(invoice(), "2026-11-20")).toBe("open");
    // Am Fälligkeitstag ist die Rechnung noch nicht überfällig, erst am Tag danach.
    expect(invoiceState(invoice(), "2026-12-03")).toBe("open");
    expect(invoiceState(invoice(), "2026-12-04")).toBe("overdue");
    expect(invoiceState(invoice({ paidAt: "2026-12-10T08:00:00.000Z" }), "2026-12-24")).toBe(
      "paid",
    );
    // Storniert schlägt alles andere, auch eine schon erhaltene Zahlung.
    expect(
      invoiceState(
        invoice({ cancelledByNumber: "RE-2026-0013", paidAt: "2026-12-10T08:00:00.000Z" }),
        "2026-12-24",
      ),
    ).toBe("cancelled");
    expect(
      invoiceState(invoice({ kind: "cancellation", cancelsNumber: "RE-2026-0012", dueDate: null })),
    ).toBe("cancellation");
    // Bar bezahlt: ohne Fälligkeit nie überfällig.
    expect(invoiceState(invoice({ dueDate: null }), "2030-01-01")).toBe("open");
  });

  it("benennt Rechnung, Storno und Entwurf", () => {
    expect(invoiceTitle(invoice())).toBe("Rechnung RE-2026-0012");
    expect(invoiceTitle(invoice({ kind: "cancellation", number: "RE-2026-0013" }))).toBe(
      "Stornorechnung RE-2026-0013",
    );
    expect(invoiceTitle(invoice({ number: null }))).toBe("Rechnung (Entwurf)");
  });
});

describe("Schreibweisen", () => {
  it("schreibt Datum, Menge und Steuersatz deutsch", () => {
    expect(formatInvoiceDate("2026-11-09")).toBe("09.11.2026");
    expect(formatInvoiceDate(null)).toBe("–");
    expect(formatInvoiceDate("kein Datum")).toBe("–");
    expect(formatQuantity(1000)).toBe("1");
    expect(formatQuantity(1500)).toBe("1,5");
    expect(formatQuantity(250)).toBe("0,25");
    expect(formatQuantity(1_234_000)).toBe("1.234");
    expect(formatQuantity(-2000)).toBe("-2");
    expect(formatTaxRate(1900)).toBe("19 %");
    expect(formatTaxRate(700)).toBe("7 %");
    expect(formatTaxRate(0)).toBe("0 %");
    expect(formatTaxRate(1070)).toBe("10,7 %");
  });

  it("liest Mengen mit Komma, Punkt und Tausenderpunkt", () => {
    expect(parseQuantity("1")).toBe(1000);
    expect(parseQuantity("1,5")).toBe(1500);
    expect(parseQuantity(" 4,25 ")).toBe(4250);
    expect(parseQuantity("0,125")).toBe(125);
    expect(parseQuantity("1.5")).toBe(1500);
    expect(parseQuantity("0.25")).toBe(250);
    // Drei Stellen nach dem Punkt sind Tausender, wie bei Beträgen.
    expect(parseQuantity("1.250")).toBe(1_250_000);
    expect(parseQuantity("1.250,5")).toBe(1_250_500);
    expect(parseQuantity("-2")).toBe(-2000);
    for (const invalid of ["", "abc", "1,2345", "1,,5", "1,5 Std", "12345678"]) {
      expect(parseQuantity(invalid), invalid).toBeNull();
    }
  });

  it("liest Beträge auch mit Minus davor", () => {
    expect(parseSignedEuro("486,50")).toBe(48650);
    expect(parseSignedEuro("-10")).toBe(-1000);
    expect(parseSignedEuro(" -1.234,56 € ")).toBe(-123456);
    expect(parseSignedEuro("-0")).toBe(0);
    expect(parseSignedEuro("--5")).toBeNull();
    expect(parseSignedEuro("")).toBeNull();
  });

  it("rechnet die Zeilensumme kaufmännisch gerundet", () => {
    expect(lineTotalCents(1000, 8900)).toBe(8900);
    expect(lineTotalCents(1500, 9500)).toBe(14250);
    expect(lineTotalCents(4250, 1899)).toBe(8071);
    expect(lineTotalCents(335, 100)).toBe(34);
    expect(lineTotalCents(333, 100)).toBe(33);
    expect(lineTotalCents(-1000, 2500)).toBe(-2500);
    expect(lineTotalCents(-335, 100)).toBe(-34);
    expect(lineTotalCents(0, 99999)).toBe(0);
  });
});
