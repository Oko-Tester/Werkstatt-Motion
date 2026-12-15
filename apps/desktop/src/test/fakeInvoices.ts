import { localDateKey } from "../appointments";
import { formatCents } from "../money";
import type {
  ApiError,
  Customer,
  CustomerVehicle,
  InvoiceCatalogEntry,
  InvoiceCheck,
  InvoiceDetail,
  InvoiceDoc,
  InvoiceItem,
  InvoiceRecipientSuggestion,
  InvoiceSettings,
  InvoiceSettingsView,
  InvoiceSummary,
  InvoiceTotals,
  Payment,
  Vehicle,
  VehicleReportDetail,
  VehicleReportDoc,
  VehicleReportPhoto,
  VehicleReportSummary,
} from "../types";

/**
 * Nachbildung der Rechnungen aus dem Rust-Backend für Frontend-Tests: Entwürfe,
 * Stellen mit Nummernkreis, Storno, Bezahlt und die Kopplung an die offenen
 * Zahlungen. Die echten Rechenregeln, das PDF und die Vorschau werden in Rust
 * getestet; die Vorschau ist hier nur ein Platzhalterbild mit Titel.
 */

export const DEFAULT_INVOICE_SETTINGS: InvoiceSettings = {
  companyName: "",
  companyExtra: "",
  street: "",
  zip: "",
  city: "",
  phone: "",
  email: "",
  website: "",
  taxNumber: "",
  taxOffice: "",
  vatId: "",
  smallBusiness: false,
  pricesIncludeTax: true,
  defaultTaxRateBp: 1900,
  accountHolder: "",
  iban: "",
  bic: "",
  bankName: "",
  giroCode: true,
  numberFormat: "RE-{JJJJ}-{NNNN}",
  paymentTermDays: 14,
  introText: "Vielen Dank für Ihren Auftrag. Wir berechnen Ihnen folgende Leistungen:",
  closingText: "Vielen Dank für Ihr Vertrauen und allzeit gute Fahrt!",
  footerNote: "",
  accentColor: "#2b6cb0",
  autoDraftOnDone: false,
};

/** Vollständige Betriebsangaben, mit denen sich Rechnungen stellen lassen. */
export const COMPLETE_INVOICE_SETTINGS: Partial<InvoiceSettings> = {
  companyName: "Kfz-Werkstatt Müller",
  street: "Hauptstraße 12",
  zip: "83022",
  city: "Rosenheim",
  taxNumber: "156/123/45678",
  iban: "DE89370400440532013000",
};

export interface FakeInvoice {
  summary: InvoiceSummary;
  doc: InvoiceDoc;
  /** Eingefrorene Betriebsangaben; `null` bei Entwürfen. */
  issuer: InvoiceSettings | null;
  discarded: boolean;
  cancelsId: string | null;
  series: string | null;
  counter: number | null;
}

/** Dateien und Dialoge der Rechnungen im Fake; Tests stellen sie vor dem Rendern ein. */
export interface FakeInvoiceFiles {
  /** Ablageordner; `null`, solange keiner eingerichtet ist. */
  exportDir: string | null;
  /** Ordner, den der Ordner-Dialog beim nächsten Mal liefert. */
  nextDir: string;
  /** Bild, das der Datei-Dialog für das Logo beim nächsten Mal liefert. */
  nextLogo: string;
  /** Grund, aus dem die automatische Ablage scheitert; `null`: gelingt. */
  exportError: string | null;
  /** Im PDF-Programm geöffnete Rechnungen (Dateinamen). */
  opened: string[];
  /** Über den Speichern-Dialog gespeicherte Rechnungen (Dateinamen). */
  saved: string[];
  /** Automatisch abgelegte Rechnungen (Pfade). */
  exported: string[];
}

export interface FakeInvoices {
  list: FakeInvoice[];
  /** Die aktuellen Einstellungen; `state.settings` wird beim Speichern ersetzt. */
  state: { settings: InvoiceSettings; logo: string | null };
  catalog: InvoiceCatalogEntry[];
  files: FakeInvoiceFiles;
  /** Bearbeitet einen Rechnungsbefehl; `undefined` heißt: kein Rechnungsbefehl. */
  handle: (cmd: string, args: Record<string, unknown>) => { result: unknown } | undefined;
  /** Stand zum Sichern und Wiederherstellen. */
  snapshot: () => unknown;
  restore: (snapshot: unknown) => void;
  /** Simuliert eingehende Fotos vom Handy in einer laufenden QR-Sitzung. */
  simulateReportPhonePhotos: (captions: string[], finish?: boolean) => void;
}

interface Deps {
  vehicles: Vehicle[];
  payments: Payment[];
  customers: Customer[];
  customerVehicles: CustomerVehicle[];
  nextId: (prefix: string) => string;
  nextTimestamp: () => string;
  /** Verbraucht einen geplanten Abbruch eines Dialogs. */
  takeCancel: (cmd: string) => boolean;
  settings?: Partial<InvoiceSettings>;
}

function validation(field: string, message: string): ApiError {
  return { code: "validation", message, field };
}

function notFound(message = "Rechnung nicht gefunden"): ApiError {
  return { code: "not_found", message };
}

function cleanLine(value: unknown, max = 120): string {
  return String(value ?? "")
    .split(/\s+/)
    .filter(Boolean)
    .join(" ")
    .slice(0, max)
    .trimEnd();
}

function cleanText(value: unknown, max = 1500): string {
  return String(value ?? "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.split(/\s+/).filter(Boolean).join(" "))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, max);
}

function isValidDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (match === null) return false;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12);
  return localDateKey(date) === value;
}

function addDays(value: string, days: number): string {
  const [year, month, day] = value.split("-").map(Number);
  return localDateKey(new Date(year, month - 1, day + days, 12));
}

/** Kaufmännisch gerundete Division ganzer Zahlen (wie im Rust-Backend). */
function divRound(numerator: bigint, denominator: bigint): number {
  const doubled = numerator * 2n;
  const quotient =
    doubled >= 0n
      ? (doubled + denominator) / (denominator * 2n)
      : (doubled - denominator) / (denominator * 2n);
  return Number(quotient);
}

function lineTotal(item: InvoiceItem): number {
  return divRound(BigInt(item.quantityMilli) * BigInt(item.unitPriceCents), 1000n);
}

function isBlank(item: InvoiceItem): boolean {
  return item.description === "" && item.unitPriceCents === 0;
}

export function fakeInvoiceTotals(items: InvoiceItem[], settings: InvoiceSettings): InvoiceTotals {
  const lineTotals = items.map(lineTotal);
  const sum = lineTotals.reduce((total, value) => total + value, 0);
  if (settings.smallBusiness) {
    return { lineTotals, netCents: sum, taxCents: 0, grossCents: sum, taxLines: [] };
  }
  const groups = new Map<number, number>();
  items.forEach((item, index) => {
    groups.set(item.taxRateBp, (groups.get(item.taxRateBp) ?? 0) + lineTotals[index]);
  });
  const taxLines = [...groups.entries()]
    .sort((left, right) => right[0] - left[0])
    .map(([rateBp, groupSum]) => {
      const taxCents = settings.pricesIncludeTax
        ? divRound(BigInt(groupSum) * BigInt(rateBp), BigInt(10_000 + rateBp))
        : divRound(BigInt(groupSum) * BigInt(rateBp), 10_000n);
      return {
        rateBp,
        netCents: settings.pricesIncludeTax ? groupSum - taxCents : groupSum,
        taxCents,
      };
    });
  const netCents = taxLines.reduce((total, line) => total + line.netCents, 0);
  const taxCents = taxLines.reduce((total, line) => total + line.taxCents, 0);
  return { lineTotals, netCents, taxCents, grossCents: netCents + taxCents, taxLines };
}

function missingFields(settings: InvoiceSettings): string[] {
  const missing: string[] = [];
  if (settings.companyName === "") missing.push("Name des Betriebs");
  if (settings.street === "" || settings.zip === "" || settings.city === "") {
    missing.push("Anschrift");
  }
  if (settings.taxNumber === "" && settings.vatId === "") {
    missing.push("Steuernummer oder USt-IdNr.");
  }
  return missing;
}

function invoiceChecks(
  doc: InvoiceDoc,
  settings: InvoiceSettings,
  totals: InvoiceTotals,
): InvoiceCheck[] {
  const checks: InvoiceCheck[] = [];
  const missing = missingFields(settings);
  if (missing.length > 0) {
    checks.push({
      field: "settings",
      message: `In den Einstellungen fehlt noch: ${missing.join(", ")}.`,
      blocking: true,
    });
  }
  if (doc.recipient.name === "") {
    checks.push({ field: "recipient.name", message: "Kunde angeben", blocking: true });
  }
  const filled = doc.items.filter((item) => !isBlank(item));
  if (filled.length === 0) {
    checks.push({ field: "items", message: "Mindestens eine Position eintragen", blocking: true });
  }
  for (const item of filled) {
    if (item.description === "") {
      checks.push({
        field: `items.${item.id}.description`,
        message: "Bezeichnung angeben",
        blocking: true,
      });
    } else if (item.quantityMilli === 0) {
      checks.push({ field: `items.${item.id}.quantity`, message: "Menge angeben", blocking: true });
    }
  }
  if (filled.length > 0 && totals.grossCents <= 0) {
    checks.push({
      field: "items",
      message: "Der Rechnungsbetrag muss größer als 0 sein",
      blocking: true,
    });
  }
  const hasAddress =
    doc.recipient.street !== "" && doc.recipient.zip !== "" && doc.recipient.city !== "";
  if (totals.grossCents > 25_000 && !hasAddress) {
    checks.push({
      field: "recipient.street",
      message: "Über 250 € gehört die Anschrift des Kunden auf die Rechnung.",
      blocking: false,
    });
  }
  if (doc.paymentMethod === "transfer" && settings.iban === "") {
    checks.push({
      field: "settings.iban",
      message: "Ohne IBAN in den Einstellungen steht keine Bankverbindung auf der Rechnung.",
      blocking: false,
    });
  }
  return checks;
}

/** Setzt Jahr und Zählerstand in das Nummernformat ein. */
function renderNumber(format: string, year: number, counter: number): string {
  return format
    .replace("{JJJJ}", String(year).padStart(4, "0"))
    .replace("{JJ}", String(year % 100).padStart(2, "0"))
    .replace(/\{(N+)\}/, (_match, digits: string) => String(counter).padStart(digits.length, "0"));
}

function numberSeries(format: string, year: number): string {
  return /\{JJ(JJ)?\}/.test(format) ? String(year).padStart(4, "0") : "";
}

function isValidNumberFormat(format: string): boolean {
  return (
    (format.match(/\{N{1,9}\}/g) ?? []).length === 1 &&
    /^[\p{L}\p{N}\-/_.]*$/u.test(format.replace(/\{(JJJJ|JJ|N{1,9})\}/g, ""))
  );
}

function encodeSvg(svg: string): string {
  const bytes = new TextEncoder().encode(svg);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function escapeXml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Dekodiert eine Vorschauseite des Fakes zurück in ihren SVG-Text. */
export function decodeFakePreview(page: string): string {
  const binary = atob(page);
  return new TextDecoder().decode(Uint8Array.from(binary, (character) => character.charCodeAt(0)));
}

export function createFakeInvoices(deps: Deps): FakeInvoices {
  const { vehicles, payments, customers, customerVehicles, nextId, nextTimestamp, takeCancel } =
    deps;
  const list: FakeInvoice[] = [];
  const reports: Array<{
    summary: VehicleReportSummary;
    doc: VehicleReportDoc;
    photos: VehicleReportPhoto[];
    discarded: boolean;
  }> = [];
  let activePhotoSession: {
    sessionId: string;
    reportId: string;
    state: "waiting" | "done" | "expired" | "cancelled";
    receivedCount: number;
    pending: Array<{ caption: string; dataUrl: string }>;
  } | null = null;
  const state = {
    settings: { ...DEFAULT_INVOICE_SETTINGS, ...deps.settings } as InvoiceSettings,
    logo: null as string | null,
  };
  const counters = new Map<string, number>();
  const catalog: InvoiceCatalogEntry[] = [];
  const files: FakeInvoiceFiles = {
    exportDir: null,
    nextDir: "/home/werkstatt/Rechnungen",
    nextLogo: "data:image/png;base64,iVBORw0KGgo=",
    exportError: null,
    opened: [],
    saved: [],
    exported: [],
  };

  const today = () => localDateKey(new Date());

  function emptyItem(): InvoiceItem {
    return {
      id: nextId("pos"),
      description: "",
      quantityMilli: 1000,
      unit: "",
      unitPriceCents: 0,
      taxRateBp: state.settings.defaultTaxRateBp,
    };
  }

  function itemFromPayment(payment: Payment): InvoiceItem {
    const rate = state.settings.defaultTaxRateBp;
    const net =
      !state.settings.smallBusiness && !state.settings.pricesIncludeTax
        ? divRound(BigInt(payment.amountCents) * 10_000n, BigInt(10_000 + rate))
        : payment.amountCents;
    return {
      id: nextId("pos"),
      description: payment.note === "" ? "Werkstattleistung" : payment.note,
      quantityMilli: 1000,
      unit: "",
      unitPriceCents: net,
      taxRateBp: rate,
      sourcePaymentId: payment.id,
    };
  }

  function normalizeDoc(input: InvoiceDoc): InvoiceDoc {
    if (!isValidDate(input.invoiceDate)) {
      throw validation("invoiceDate", "Rechnungsdatum fehlt oder ist kein gültiges Datum");
    }
    const serviceDate = String(input.serviceDate ?? "").trim();
    if (serviceDate !== "" && !isValidDate(serviceDate)) {
      throw validation("serviceDate", "Leistungsdatum ist kein gültiges Datum");
    }
    if (input.items.length > 200) {
      throw validation("items", "Eine Rechnung fasst höchstens 200 Positionen");
    }
    const seen = new Set<string>();
    return {
      recipient: {
        name: cleanLine(input.recipient.name),
        extra: cleanLine(input.recipient.extra),
        street: cleanLine(input.recipient.street),
        zip: cleanLine(input.recipient.zip, 12),
        city: cleanLine(input.recipient.city),
      },
      vehicle: {
        name: cleanLine(input.vehicle.name),
        licensePlate: cleanLine(input.vehicle.licensePlate, 20).toUpperCase(),
        vin: String(input.vehicle.vin ?? "").replace(/\s+/g, "").toUpperCase().slice(0, 25),
        firstRegistration: cleanLine(input.vehicle.firstRegistration, 12),
        mileage: cleanLine(input.vehicle.mileage, 20),
      },
      invoiceDate: input.invoiceDate,
      serviceDate: serviceDate === "" ? input.invoiceDate : serviceDate,
      paymentMethod: input.paymentMethod,
      paymentTermDays: Math.min(365, Math.max(0, Math.trunc(input.paymentTermDays))),
      intro: cleanText(input.intro),
      closing: cleanText(input.closing),
      items: input.items.map((item) => {
        let id = item.id;
        if (!/^[A-Za-z0-9_-]{1,64}$/.test(id) || seen.has(id)) id = nextId("pos");
        seen.add(id);
        const normalized: InvoiceItem = {
          id,
          description: cleanLine(item.description, 400),
          quantityMilli: Math.trunc(item.quantityMilli),
          unit: cleanLine(item.unit, 12),
          unitPriceCents: Math.trunc(item.unitPriceCents),
          taxRateBp:
            item.taxRateBp >= 0 && item.taxRateBp <= 10_000
              ? item.taxRateBp
              : state.settings.defaultTaxRateBp,
        };
        if (item.sourcePaymentId) normalized.sourcePaymentId = item.sourcePaymentId;
        return normalized;
      }),
    };
  }

  function linkedPayment(invoiceId: string): Payment | undefined {
    return payments.find((entry) => entry.invoiceId === invoiceId && entry.archivedAt === null);
  }

  function summaryOf(invoice: FakeInvoice): InvoiceSummary {
    const settings = invoice.issuer ?? state.settings;
    const cancelledBy = list.find(
      (entry) => entry.cancelsId === invoice.summary.id && entry.summary.status === "issued",
    );
    const cancels = list.find((entry) => entry.summary.id === invoice.cancelsId);
    return {
      ...invoice.summary,
      grossCents:
        invoice.summary.status === "draft"
          ? fakeInvoiceTotals(invoice.doc.items, settings).grossCents
          : invoice.summary.grossCents,
      paidAt: linkedPayment(invoice.summary.id)?.paidAt ?? null,
      cancelledByNumber: cancelledBy?.summary.number ?? null,
      cancelsNumber: cancels?.summary.number ?? null,
    };
  }

  function detailOf(invoice: FakeInvoice): InvoiceDetail {
    const settings = invoice.issuer ?? state.settings;
    const totals = fakeInvoiceTotals(invoice.doc.items, settings);
    return {
      ...summaryOf(invoice),
      doc: JSON.parse(JSON.stringify(invoice.doc)) as InvoiceDoc,
      totals,
      checks: invoice.summary.status === "draft" ? invoiceChecks(invoice.doc, settings, totals) : [],
      pricesIncludeTax: !settings.smallBusiness && settings.pricesIncludeTax,
      smallBusiness: settings.smallBusiness,
    };
  }

  function find(id: unknown, includeDiscarded = false): FakeInvoice {
    const invoice = list.find((entry) => entry.summary.id === id);
    if (!invoice || (invoice.discarded && !includeDiscarded)) throw notFound();
    return invoice;
  }

  function requireDraft(invoice: FakeInvoice) {
    if (invoice.summary.status !== "draft") {
      throw validation("status", "Diese Rechnung ist gestellt und lässt sich nicht mehr ändern");
    }
  }

  function syncColumns(invoice: FakeInvoice) {
    invoice.summary.customerName = invoice.doc.recipient.name;
    invoice.summary.vehicleName = invoice.doc.vehicle.name;
    invoice.summary.licensePlate = invoice.doc.vehicle.licensePlate;
    invoice.summary.invoiceDate = invoice.doc.invoiceDate;
  }

  function nextNumber(year: number): { number: string; series: string; counter: number } {
    const format = state.settings.numberFormat;
    const series = numberSeries(format, year);
    const used = Math.max(
      0,
      ...list.filter((entry) => entry.series === series).map((entry) => entry.counter ?? 0),
    );
    let counter = Math.max(counters.get(series) ?? 0, used) + 1;
    while (list.some((entry) => entry.summary.number === renderNumber(format, year, counter))) {
      counter += 1;
    }
    return { number: renderNumber(format, year, counter), series, counter };
  }

  function recipients(): InvoiceRecipientSuggestion[] {
    const seen = new Set<string>();
    const result: InvoiceRecipientSuggestion[] = [];
    for (const customer of customers.filter((entry) => entry.archivedAt === null)) {
      const key = customer.name.toLocaleLowerCase("de-DE");
      if (customer.name === "" || seen.has(key)) continue;
      seen.add(key);
      result.push({
        name: customer.name,
        extra: customer.extra,
        street: customer.street,
        zip: customer.zip,
        city: customer.city,
      });
    }
    const ordered = list
      .filter((entry) => !entry.discarded && entry.summary.kind === "invoice")
      .slice()
      .sort((left, right) => right.summary.updatedAt.localeCompare(left.summary.updatedAt));
    for (const entry of ordered) {
      const recipient = entry.doc.recipient;
      const key = recipient.name.toLocaleLowerCase("de-DE");
      if (recipient.name === "" || (recipient.street === "" && recipient.city === "")) continue;
      if (seen.has(key)) continue;
      seen.add(key);
      result.push({ ...recipient });
    }
    return result;
  }

  function settingsView(): InvoiceSettingsView {
    const year = Number(today().slice(0, 4));
    const next = isValidNumberFormat(state.settings.numberFormat)
      ? nextNumber(year)
      : { number: "", counter: 1 };
    return {
      settings: { ...state.settings },
      logoDataUrl: state.logo,
      nextNumber: next.number,
      nextCounter: next.counter,
      missing: missingFields(state.settings),
      exportDir: files.exportDir,
    };
  }

  function fileName(invoice: FakeInvoice): string {
    const { number, kind, customerName } = invoice.summary;
    const label =
      number === null ? "Rechnung Entwurf" : kind === "cancellation" ? `Storno ${number}` : number;
    return `${`${label} ${customerName}`.replace(/[\\/:*?"<>|]/g, "-").trim()}.pdf`;
  }

  function previewPage(invoice: FakeInvoice): string {
    const detail = detailOf(invoice);
    const kind = detail.kind === "cancellation" ? "Stornorechnung" : "Rechnung";
    const title = [
      detail.number === null ? `${kind} (Entwurf)` : `${kind} ${detail.number}`,
      detail.customerName,
      formatCents(detail.totals.grossCents),
    ]
      .filter(Boolean)
      .join(" · ");
    return encodeSvg(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 595.28 841.89"><title>${escapeXml(
        title,
      )}</title><rect width="595.28" height="841.89" fill="#ffffff"/></svg>`,
    );
  }

  /** Legt das PDF einer gestellten Rechnung im Ablageordner ab, falls einer eingerichtet ist. */
  function issued(invoice: FakeInvoice) {
    if (files.exportDir === null) {
      return { invoice: detailOf(invoice), exportedPath: null, exportError: null };
    }
    if (files.exportError !== null) {
      return { invoice: detailOf(invoice), exportedPath: null, exportError: files.exportError };
    }
    const path = `${files.exportDir}/${invoice.summary.invoiceDate.slice(0, 4)}/${fileName(invoice)}`;
    files.exported.push(path);
    return { invoice: detailOf(invoice), exportedPath: path, exportError: null };
  }

  function insertPayment(invoice: FakeInvoice, paid: boolean) {
    const timestamp = nextTimestamp();
    payments.push({
      id: nextId("p"),
      vehicleId: invoice.summary.vehicleId,
      customerName: invoice.doc.recipient.name,
      vehicleName: invoice.doc.vehicle.name,
      licensePlate: invoice.doc.vehicle.licensePlate,
      amountCents: invoice.summary.grossCents,
      note: "",
      createdAt: timestamp,
      updatedAt: timestamp,
      paidAt: paid ? timestamp : null,
      archivedAt: null,
      invoiceId: invoice.summary.id,
      invoiceNumber: invoice.summary.number,
    });
  }

  function handle(cmd: string, args: Record<string, unknown>): { result: unknown } | undefined {
    switch (cmd) {
      case "list_invoices":
        return {
          result: list
            .filter((entry) => !entry.discarded)
            .slice()
            .sort((left, right) => {
              const leftDraft = left.summary.status === "draft" ? 0 : 1;
              const rightDraft = right.summary.status === "draft" ? 0 : 1;
              return (
                leftDraft - rightDraft ||
                (right.summary.issuedAt ?? right.summary.updatedAt).localeCompare(
                  left.summary.issuedAt ?? left.summary.updatedAt,
                ) ||
                (right.counter ?? 0) - (left.counter ?? 0)
              );
            })
            .map(summaryOf),
        };
      case "get_invoice":
        return { result: detailOf(find(args.id)) };
      case "create_invoice_draft": {
        const input = (args.input ?? {}) as Record<string, string | undefined>;
        const doc: InvoiceDoc = {
          recipient: { name: "", extra: "", street: "", zip: "", city: "" },
          vehicle: { name: "", licensePlate: "", vin: "", firstRegistration: "", mileage: "" },
          invoiceDate: today(),
          serviceDate: today(),
          paymentMethod: "transfer",
          paymentTermDays: state.settings.paymentTermDays,
          intro: state.settings.introText,
          closing: state.settings.closingText,
          items: [],
        };
        let vehicleId: string | null = null;
        if (input.copyOf) {
          const source = find(input.copyOf);
          if (source.summary.kind === "cancellation") {
            throw validation("copyOf", "Eine Stornorechnung lässt sich nicht kopieren");
          }
          vehicleId = source.summary.vehicleId;
          Object.assign(doc, JSON.parse(JSON.stringify(source.doc)) as InvoiceDoc, {
            invoiceDate: today(),
            serviceDate: today(),
          });
          doc.items = doc.items.map((item) => ({
            ...item,
            id: nextId("pos"),
            sourcePaymentId: undefined,
          }));
        } else if (input.paymentId) {
          const payment = payments.find((entry) => entry.id === input.paymentId);
          if (!payment) throw { code: "not_found", message: "Zahlung nicht gefunden" };
          if (payment.invoiceNumber !== null) {
            throw validation(
              "paymentId",
              `Zu diesem Betrag gibt es schon die Rechnung ${payment.invoiceNumber}`,
            );
          }
          if (payment.paidAt !== null || payment.archivedAt !== null) {
            throw validation("paymentId", "Dieser Betrag ist nicht mehr offen");
          }
          const existing = list.find(
            (entry) =>
              entry.summary.status === "draft" &&
              !entry.discarded &&
              entry.doc.items.some((item) => item.sourcePaymentId === payment.id),
          );
          if (existing) return { result: detailOf(existing) };
          const vehicle = vehicles.find((entry) => entry.id === payment.vehicleId);
          doc.recipient.name = payment.customerName;
          doc.vehicle.name = vehicle?.vehicleName ?? payment.vehicleName;
          doc.vehicle.licensePlate = vehicle?.licensePlate ?? payment.licensePlate;
          vehicleId = payment.vehicleId;
          doc.items.push(itemFromPayment(payment));
        } else if (input.vehicleId) {
          const vehicle = vehicles.find((entry) => entry.id === input.vehicleId);
          if (!vehicle) throw { code: "not_found", message: "Fahrzeug nicht gefunden" };
          const existing = list.find(
            (entry) =>
              entry.summary.status === "draft" &&
              !entry.discarded &&
              entry.summary.vehicleId === vehicle.id,
          );
          if (existing) return { result: detailOf(existing) };
          doc.recipient.name = vehicle.customerName;
          doc.vehicle.name = vehicle.vehicleName;
          doc.vehicle.licensePlate = vehicle.licensePlate;
          vehicleId = vehicle.id;
          doc.items = payments
            .filter(
              (entry) =>
                entry.vehicleId === vehicle.id &&
                entry.paidAt === null &&
                entry.archivedAt === null &&
                entry.invoiceId === null,
            )
            .map(itemFromPayment);
        } else if (input.customerVehicleId) {
          const vehicle = customerVehicles.find(
            (entry) => entry.id === input.customerVehicleId && entry.archivedAt === null,
          );
          if (!vehicle) throw { code: "not_found", message: "Fahrzeug nicht gefunden" };
          const customer = customers.find(
            (entry) => entry.id === vehicle.customerId && entry.archivedAt === null,
          );
          if (!customer) throw { code: "not_found", message: "Kunde nicht gefunden" };
          doc.recipient = {
            name: customer.name,
            extra: customer.extra,
            street: customer.street,
            zip: customer.zip,
            city: customer.city,
          };
          doc.vehicle = {
            name: vehicle.vehicleName,
            licensePlate: vehicle.licensePlate,
            vin: vehicle.vin,
            firstRegistration: vehicle.firstRegistration,
            mileage: "",
          };
        } else if (input.customerId) {
          const customer = customers.find(
            (entry) => entry.id === input.customerId && entry.archivedAt === null,
          );
          if (!customer) throw { code: "not_found", message: "Kunde nicht gefunden" };
          doc.recipient = {
            name: customer.name,
            extra: customer.extra,
            street: customer.street,
            zip: customer.zip,
            city: customer.city,
          };
          const owned = customerVehicles.filter(
            (entry) => entry.customerId === customer.id && entry.archivedAt === null,
          );
          if (owned.length === 1) {
            doc.vehicle = {
              name: owned[0].vehicleName,
              licensePlate: owned[0].licensePlate,
              vin: owned[0].vin,
              firstRegistration: owned[0].firstRegistration,
              mileage: "",
            };
          }
        }
        if (!input.copyOf && doc.recipient.name !== "") {
          const known = recipients().find(
            (entry) =>
              entry.name.toLocaleLowerCase("de-DE") ===
              doc.recipient.name.toLocaleLowerCase("de-DE"),
          );
          if (known) doc.recipient = { ...known, name: doc.recipient.name };
        }
        if (doc.items.length === 0) doc.items.push(emptyItem());
        const timestamp = nextTimestamp();
        const invoice: FakeInvoice = {
          summary: {
            id: nextId("inv"),
            status: "draft",
            kind: "invoice",
            number: null,
            customerName: "",
            vehicleName: "",
            licensePlate: "",
            vehicleId,
            invoiceDate: doc.invoiceDate,
            dueDate: null,
            grossCents: 0,
            paidAt: null,
            cancelledByNumber: null,
            cancelsNumber: null,
            createdAt: timestamp,
            updatedAt: timestamp,
            issuedAt: null,
          },
          doc: normalizeDoc(doc),
          issuer: null,
          discarded: false,
          cancelsId: null,
          series: null,
          counter: null,
        };
        syncColumns(invoice);
        list.push(invoice);
        return { result: detailOf(invoice) };
      }
      case "update_invoice_draft": {
        const invoice = find(args.id);
        requireDraft(invoice);
        invoice.doc = normalizeDoc(args.doc as InvoiceDoc);
        invoice.summary.updatedAt = nextTimestamp();
        syncColumns(invoice);
        return { result: detailOf(invoice) };
      }
      case "discard_invoice_draft": {
        const invoice = find(args.id);
        requireDraft(invoice);
        invoice.discarded = true;
        return { result: null };
      }
      case "restore_invoice_draft": {
        const invoice = find(args.id, true);
        requireDraft(invoice);
        invoice.discarded = false;
        return { result: detailOf(invoice) };
      }
      case "issue_invoice": {
        const invoice = find(args.id);
        requireDraft(invoice);
        const settings = state.settings;
        const blocking = invoiceChecks(
          invoice.doc,
          settings,
          fakeInvoiceTotals(invoice.doc.items, settings),
        ).find((check) => check.blocking);
        if (blocking) throw validation(blocking.field, blocking.message);

        const sources: string[] = [];
        invoice.doc.items = invoice.doc.items
          .filter((item) => !isBlank(item))
          .map((item) => {
            if (item.sourcePaymentId && !sources.includes(item.sourcePaymentId)) {
              sources.push(item.sourcePaymentId);
            }
            const rest: InvoiceItem = { ...item };
            delete rest.sourcePaymentId;
            return rest;
          });
        const totals = fakeInvoiceTotals(invoice.doc.items, settings);
        const next = nextNumber(Number(invoice.doc.invoiceDate.slice(0, 4)));
        counters.set(next.series, next.counter);
        const timestamp = nextTimestamp();
        const paid = invoice.doc.paymentMethod !== "transfer";
        Object.assign(invoice.summary, {
          status: "issued",
          number: next.number,
          grossCents: totals.grossCents,
          dueDate: paid ? null : addDays(invoice.doc.invoiceDate, invoice.doc.paymentTermDays),
          issuedAt: timestamp,
          updatedAt: timestamp,
        });
        invoice.series = next.series;
        invoice.counter = next.counter;
        invoice.issuer = { ...settings };
        syncColumns(invoice);

        // Der erste noch offene Quellbetrag wird zur Zahlung der Rechnung, weitere
        // gehen darin auf. Ohne Quelle entsteht eine neue Zahlung.
        const openSources = sources
          .map((source) =>
            payments.find(
              (entry) =>
                entry.id === source &&
                entry.paidAt === null &&
                entry.archivedAt === null &&
                entry.invoiceId === null,
            ),
          )
          .filter((entry) => entry !== undefined);
        const [first, ...absorbed] = openSources;
        if (first === undefined) {
          insertPayment(invoice, paid);
        } else {
          // Die Notizen aller aufgegangenen Beträge bleiben an der Zahlung stehen.
          const notes: string[] = [];
          for (const payment of openSources) {
            const note = payment.note.trim();
            if (note !== "" && !notes.includes(note)) notes.push(note);
          }
          Object.assign(first, {
            invoiceId: invoice.summary.id,
            invoiceNumber: next.number,
            vehicleId: invoice.summary.vehicleId ?? first.vehicleId,
            customerName: invoice.doc.recipient.name,
            vehicleName: invoice.doc.vehicle.name,
            licensePlate: invoice.doc.vehicle.licensePlate,
            amountCents: totals.grossCents,
            note: notes.join(" · "),
            updatedAt: timestamp,
            paidAt: paid ? timestamp : null,
          });
          for (const payment of absorbed) payment.archivedAt = timestamp;
        }

        for (const item of invoice.doc.items) {
          if (item.description === "" || item.unitPriceCents < 0 || item.quantityMilli < 0) continue;
          const known = catalog.find(
            (entry) =>
              entry.description.toLocaleLowerCase("de-DE") ===
              item.description.toLocaleLowerCase("de-DE"),
          );
          const entry = {
            description: item.description,
            unit: item.unit,
            unitPriceCents: item.unitPriceCents,
            taxRateBp: item.taxRateBp,
          };
          if (known) Object.assign(known, entry, { useCount: known.useCount + 1 });
          else catalog.push({ ...entry, useCount: 1 });
        }

        // Kunde (und noch leere Anschriftsfelder) sowie Fahrzeug im Kundenverzeichnis merken.
        const rName = invoice.doc.recipient.name.trim();
        if (rName !== "") {
          let owner = customers.find(
            (entry) =>
              entry.archivedAt === null &&
              entry.name.trim().toLocaleLowerCase("de-DE") === rName.toLocaleLowerCase("de-DE"),
          );
          if (!owner) {
            owner = {
              id: nextId("c"),
              name: rName,
              extra: invoice.doc.recipient.extra,
              street: invoice.doc.recipient.street,
              zip: invoice.doc.recipient.zip,
              city: invoice.doc.recipient.city,
              phone: "",
              email: "",
              note: "",
              createdAt: timestamp,
              updatedAt: timestamp,
              archivedAt: null,
            };
            customers.push(owner);
          } else {
            let changed = false;
            if (owner.extra === "" && invoice.doc.recipient.extra !== "") {
              owner.extra = invoice.doc.recipient.extra;
              changed = true;
            }
            if (owner.street === "" && invoice.doc.recipient.street !== "") {
              owner.street = invoice.doc.recipient.street;
              changed = true;
            }
            if (owner.zip === "" && invoice.doc.recipient.zip !== "") {
              owner.zip = invoice.doc.recipient.zip;
              changed = true;
            }
            if (owner.city === "" && invoice.doc.recipient.city !== "") {
              owner.city = invoice.doc.recipient.city;
              changed = true;
            }
            if (changed) owner.updatedAt = timestamp;
          }
          const vName = invoice.doc.vehicle.name.trim();
          const vPlate = invoice.doc.vehicle.licensePlate.trim().toUpperCase();
          if (vName !== "" || vPlate !== "") {
            const match = customerVehicles.find((cv) => {
              if (cv.customerId !== owner.id || cv.archivedAt !== null) return false;
              if (vPlate !== "" && cv.licensePlate !== "") {
                return cv.licensePlate.toUpperCase() === vPlate;
              }
              return (
                vName !== "" &&
                cv.vehicleName.toLocaleLowerCase("de-DE") === vName.toLocaleLowerCase("de-DE") &&
                cv.licensePlate.toUpperCase() === vPlate
              );
            });
            if (match) {
              if (match.vehicleName === "" && vName !== "") match.vehicleName = vName;
              if (match.vin === "" && invoice.doc.vehicle.vin !== "") match.vin = invoice.doc.vehicle.vin;
              if (match.firstRegistration === "" && invoice.doc.vehicle.firstRegistration !== "") {
                match.firstRegistration = invoice.doc.vehicle.firstRegistration;
              }
              match.updatedAt = timestamp;
            } else {
              customerVehicles.push({
                id: nextId("cv"),
                customerId: owner.id,
                vehicleName: vName,
                licensePlate: vPlate,
                vin: invoice.doc.vehicle.vin,
                firstRegistration: invoice.doc.vehicle.firstRegistration,
                note: "",
                createdAt: timestamp,
                updatedAt: timestamp,
                archivedAt: null,
              });
            }
          }
        }
        return { result: issued(invoice) };
      }
      case "cancel_invoice": {
        const original = find(args.id);
        if (original.summary.status !== "issued") {
          throw validation("status", "Ein Entwurf wird nicht storniert, sondern verworfen");
        }
        if (original.summary.kind !== "invoice") {
          throw validation("kind", "Eine Stornorechnung lässt sich nicht stornieren");
        }
        const already = summaryOf(original).cancelledByNumber;
        if (already !== null) {
          throw validation("status", `Diese Rechnung ist bereits storniert (${already})`);
        }
        const issuer = original.issuer ?? state.settings;
        const doc = JSON.parse(JSON.stringify(original.doc)) as InvoiceDoc;
        doc.items = doc.items.map((item) => ({ ...item, quantityMilli: -item.quantityMilli }));
        const [year, month, day] = original.summary.invoiceDate.split("-");
        doc.intro = `Hiermit stornieren wir die Rechnung ${original.summary.number} vom ${day}.${month}.${year} vollständig.`;
        doc.closing = "";
        doc.invoiceDate = today();
        const next = nextNumber(Number(doc.invoiceDate.slice(0, 4)));
        counters.set(next.series, next.counter);
        const timestamp = nextTimestamp();
        const cancellation: FakeInvoice = {
          summary: {
            ...original.summary,
            id: nextId("inv"),
            kind: "cancellation",
            number: next.number,
            invoiceDate: doc.invoiceDate,
            dueDate: null,
            grossCents: fakeInvoiceTotals(doc.items, issuer).grossCents,
            paidAt: null,
            cancelledByNumber: null,
            cancelsNumber: original.summary.number,
            createdAt: timestamp,
            updatedAt: timestamp,
            issuedAt: timestamp,
          },
          doc,
          issuer: { ...issuer },
          discarded: false,
          cancelsId: original.summary.id,
          series: next.series,
          counter: next.counter,
        };
        list.push(cancellation);
        const payment = linkedPayment(original.summary.id);
        if (payment && payment.paidAt === null) payment.archivedAt = timestamp;
        return { result: issued(cancellation) };
      }
      case "set_invoice_paid": {
        const invoice = find(args.id);
        if (invoice.summary.status !== "issued" || invoice.summary.kind !== "invoice") {
          throw validation(
            "status",
            "Nur gestellte Rechnungen lassen sich als bezahlt markieren",
          );
        }
        if (summaryOf(invoice).cancelledByNumber !== null) {
          throw validation("status", "Diese Rechnung ist storniert");
        }
        const payment = linkedPayment(invoice.summary.id);
        if (payment) payment.paidAt = args.paid === true ? nextTimestamp() : null;
        else insertPayment(invoice, args.paid === true);
        return { result: detailOf(invoice) };
      }
      case "preview_invoice":
        return { result: [previewPage(find(args.id))] };
      case "preview_invoice_sample":
        return {
          result: [
            encodeSvg(
              `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 595.28 841.89"><title>Muster · ${escapeXml(
                state.settings.companyName || "Ihr Betrieb",
              )} · ${escapeXml(state.settings.accentColor)}</title></svg>`,
            ),
          ],
        };
      case "save_invoice_pdf": {
        const invoice = find(args.id);
        if (takeCancel(cmd)) return { result: { saved: false, path: null } };
        files.saved.push(fileName(invoice));
        return { result: { saved: true, path: `/home/werkstatt/Dokumente/${fileName(invoice)}` } };
      }
      case "open_invoice_pdf": {
        const invoice = find(args.id);
        files.opened.push(fileName(invoice));
        return { result: `/data/rechnungen/${fileName(invoice)}` };
      }
      case "get_invoice_settings":
        return { result: settingsView() };
      case "update_invoice_settings": {
        const input = args.settings as InvoiceSettings;
        const iban = String(input.iban ?? "").replace(/\s+/g, "").toUpperCase();
        // Die echte Prüfziffer rechnet Rust; hier genügt die Form.
        if (iban !== "" && !/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) {
          throw validation(
            "iban",
            "Die IBAN stimmt nicht (Prüfziffer). Bitte noch einmal prüfen.",
          );
        }
        const format = String(input.numberFormat ?? "").trim();
        if (!isValidNumberFormat(format)) {
          throw validation(
            "numberFormat",
            "Das Nummernformat braucht genau eine fortlaufende Zahl, z. B. {NNNN}",
          );
        }
        const previous = state.settings;
        state.settings = {
          ...input,
          companyName: cleanLine(input.companyName),
          companyExtra: cleanLine(input.companyExtra),
          street: cleanLine(input.street),
          zip: cleanLine(input.zip, 12),
          city: cleanLine(input.city),
          phone: cleanLine(input.phone),
          email: cleanLine(input.email),
          website: cleanLine(input.website),
          taxNumber: cleanLine(input.taxNumber, 30),
          taxOffice: cleanLine(input.taxOffice),
          vatId: String(input.vatId ?? "").replace(/\s+/g, "").toUpperCase(),
          accountHolder: cleanLine(input.accountHolder),
          iban,
          bic: String(input.bic ?? "").replace(/\s+/g, "").toUpperCase(),
          bankName: cleanLine(input.bankName),
          numberFormat: format,
          paymentTermDays: Math.min(365, Math.max(0, Math.trunc(input.paymentTermDays))),
          introText: cleanText(input.introText),
          closingText: cleanText(input.closingText),
          footerNote: cleanText(input.footerNote, 300),
          accentColor: /^#[0-9a-fA-F]{6}$/.test(input.accentColor)
            ? input.accentColor.toLowerCase()
            : DEFAULT_INVOICE_SETTINGS.accentColor,
        };
        const modeChanged =
          previous.smallBusiness !== state.settings.smallBusiness ||
          previous.pricesIncludeTax !== state.settings.pricesIncludeTax;
        if (modeChanged) catalog.splice(0, catalog.length);
        return { result: settingsView() };
      }
      case "choose_invoice_logo":
        if (!takeCancel(cmd)) state.logo = files.nextLogo;
        return { result: settingsView() };
      case "clear_invoice_logo":
        state.logo = null;
        return { result: settingsView() };
      case "set_next_invoice_number": {
        const next = Number(args.next);
        const year = Number(today().slice(0, 4));
        const series = numberSeries(state.settings.numberFormat, year);
        const lowest =
          Math.max(
            0,
            ...list.filter((entry) => entry.series === series).map((entry) => entry.counter ?? 0),
          ) + 1;
        if (!Number.isInteger(next) || next < lowest) {
          throw validation(
            "nextCounter",
            `Die nächste Nummer muss mindestens ${lowest} sein, weil ${lowest - 1} schon vergeben ist.`,
          );
        }
        counters.set(series, next - 1);
        return { result: settingsView() };
      }
      case "choose_invoice_export_dir":
        if (!takeCancel(cmd)) files.exportDir = files.nextDir;
        return { result: settingsView() };
      case "clear_invoice_export_dir":
        files.exportDir = null;
        return { result: settingsView() };
      case "list_invoice_catalog":
        return {
          result: catalog
            .slice()
            .sort((left, right) => right.useCount - left.useCount)
            .map((entry) => ({ ...entry })),
        };
      case "list_invoice_recipients":
        return { result: recipients() };
      case "list_vehicle_reports":
        return {
          result: reports
            .filter((entry) => !entry.discarded)
            .slice()
            .sort((left, right) => right.summary.updatedAt.localeCompare(left.summary.updatedAt))
            .map((entry) => ({ ...entry.summary })),
        };
      case "get_vehicle_report": {
        const id = String(args.id ?? "");
        const report = reports.find((entry) => entry.summary.id === id && !entry.discarded);
        if (!report) throw notFound("Fahrzeugbericht nicht gefunden");
        return {
          result: {
            ...report.summary,
            doc: structuredClone(report.doc),
            photos: report.photos.map((photo) => ({ ...photo })),
          } as VehicleReportDetail,
        };
      }
      case "create_vehicle_report": {
        const input = (args.input ?? {}) as {
          customerId?: string;
          customerVehicleId?: string;
          vehicleId?: string;
          copyOf?: string;
        };
        const timestamp = nextTimestamp();
        const doc: VehicleReportDoc = {
          recipient: { name: "", extra: "", street: "", zip: "", city: "" },
          vehicle: { name: "", licensePlate: "", vin: "", firstRegistration: "", mileage: "" },
          reportDate: today(),
          title: "Fahrzeugbericht",
          body: "",
          roadworthiness: "none",
          showSignature: true,
          examiner: "",
        };
        let vehicleId: string | null = null;
        const copiedPhotos: VehicleReportPhoto[] = [];
        if (input.copyOf) {
          const source = reports.find(
            (entry) => entry.summary.id === input.copyOf && !entry.discarded,
          );
          if (!source) throw notFound("Fahrzeugbericht nicht gefunden");
          vehicleId = source.summary.vehicleId;
          doc.recipient = { ...source.doc.recipient };
          doc.vehicle = { ...source.doc.vehicle };
          doc.title = source.doc.title;
          doc.body = source.doc.body;
          doc.roadworthiness = source.doc.roadworthiness;
          doc.showSignature = source.doc.showSignature;
          doc.examiner = source.doc.examiner;
          for (const photo of source.photos) {
            copiedPhotos.push({ ...photo, id: nextId("rph") });
          }
        } else if (input.vehicleId) {
          const vehicle = vehicles.find((entry) => entry.id === input.vehicleId);
          if (!vehicle) throw notFound("Fahrzeug nicht gefunden");
          vehicleId = vehicle.id;
          doc.recipient.name = vehicle.customerName;
          doc.vehicle.name = vehicle.vehicleName;
          doc.vehicle.licensePlate = vehicle.licensePlate;
        } else if (input.customerVehicleId) {
          const vehicle = customerVehicles.find((entry) => entry.id === input.customerVehicleId);
          if (!vehicle) throw notFound("Fahrzeug nicht gefunden");
          const customer = customers.find((entry) => entry.id === vehicle.customerId);
          if (customer) {
            doc.recipient = {
              name: customer.name,
              extra: customer.extra,
              street: customer.street,
              zip: customer.zip,
              city: customer.city,
            };
          }
          doc.vehicle = {
            name: vehicle.vehicleName,
            licensePlate: vehicle.licensePlate,
            vin: vehicle.vin,
            firstRegistration: vehicle.firstRegistration,
            mileage: "",
          };
        } else if (input.customerId) {
          const customer = customers.find((entry) => entry.id === input.customerId);
          if (!customer) throw notFound("Kunde nicht gefunden");
          doc.recipient = {
            name: customer.name,
            extra: customer.extra,
            street: customer.street,
            zip: customer.zip,
            city: customer.city,
          };
          const owned = customerVehicles.filter(
            (entry) => entry.customerId === customer.id && entry.archivedAt === null,
          );
          if (owned.length === 1) {
            doc.vehicle = {
              name: owned[0].vehicleName,
              licensePlate: owned[0].licensePlate,
              vin: owned[0].vin,
              firstRegistration: owned[0].firstRegistration,
              mileage: "",
            };
          }
        }
        const entry = {
          summary: {
            id: nextId("rep"),
            vehicleId,
            customerName: doc.recipient.name,
            vehicleName: doc.vehicle.name,
            licensePlate: doc.vehicle.licensePlate,
            reportDate: doc.reportDate,
            title: doc.title,
            createdAt: timestamp,
            updatedAt: timestamp,
          },
          doc,
          photos: copiedPhotos,
          discarded: false,
        };
        reports.push(entry);
        return {
          result: {
            ...entry.summary,
            doc: structuredClone(entry.doc),
            photos: entry.photos.map((photo) => ({ ...photo })),
          } as VehicleReportDetail,
        };
      }
      case "update_vehicle_report": {
        const id = String(args.id ?? "");
        const input = args.doc as VehicleReportDoc;
        const report = reports.find((entry) => entry.summary.id === id && !entry.discarded);
        if (!report) throw notFound("Fahrzeugbericht nicht gefunden");
        if (!/^\d{4}-\d{2}-\d{2}$/.test(input.reportDate)) {
          throw validation("reportDate", "Datum fehlt oder ist kein gültiges Datum");
        }
        const normalized: VehicleReportDoc = {
          recipient: {
            name: cleanLine(input.recipient.name),
            extra: cleanLine(input.recipient.extra),
            street: cleanLine(input.recipient.street),
            zip: cleanLine(input.recipient.zip, 12),
            city: cleanLine(input.recipient.city),
          },
          vehicle: {
            name: cleanLine(input.vehicle.name),
            licensePlate: cleanLine(input.vehicle.licensePlate, 20).toUpperCase(),
            vin: String(input.vehicle.vin ?? "")
              .replace(/\s+/g, "")
              .toUpperCase()
              .slice(0, 25),
            firstRegistration: cleanLine(input.vehicle.firstRegistration, 12),
            mileage: cleanLine(input.vehicle.mileage, 20),
          },
          reportDate: input.reportDate,
          title: cleanLine(input.title),
          body: cleanText(input.body, 20_000),
          roadworthiness: input.roadworthiness ?? "none",
          showSignature: input.showSignature ?? true,
          examiner: cleanLine(input.examiner ?? ""),
        };
        report.doc = normalized;
        report.summary = {
          ...report.summary,
          customerName: normalized.recipient.name,
          vehicleName: normalized.vehicle.name,
          licensePlate: normalized.vehicle.licensePlate,
          reportDate: normalized.reportDate,
          title: normalized.title,
          updatedAt: nextTimestamp(),
        };
        return {
          result: {
            ...report.summary,
            doc: structuredClone(report.doc),
            photos: report.photos.map((photo) => ({ ...photo })),
          } as VehicleReportDetail,
        };
      }
      case "discard_vehicle_report": {
        const id = String(args.id ?? "");
        const report = reports.find((entry) => entry.summary.id === id && !entry.discarded);
        if (!report) throw notFound("Fahrzeugbericht nicht gefunden");
        report.discarded = true;
        return { result: null };
      }
      case "restore_vehicle_report": {
        const id = String(args.id ?? "");
        const report = reports.find((entry) => entry.summary.id === id);
        if (!report) throw notFound("Fahrzeugbericht nicht gefunden");
        report.discarded = false;
        return {
          result: {
            ...report.summary,
            doc: structuredClone(report.doc),
            photos: report.photos.map((photo) => ({ ...photo })),
          } as VehicleReportDetail,
        };
      }
      case "preview_vehicle_report": {
        const id = String(args.id ?? "");
        const report = reports.find((entry) => entry.summary.id === id && !entry.discarded);
        if (!report) throw notFound("Fahrzeugbericht nicht gefunden");
        const title = [
          report.doc.title || "Fahrzeugbericht",
          report.doc.recipient.name,
          report.doc.vehicle.licensePlate,
          report.doc.body.slice(0, 40),
        ]
          .filter(Boolean)
          .join(" · ");
        return {
          result: [
            encodeSvg(
              `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 595.28 841.89"><title>${escapeXml(
                title,
              )}</title><rect width="595.28" height="841.89" fill="#ffffff"/></svg>`,
            ),
          ],
        };
      }
      case "save_vehicle_report_pdf": {
        const id = String(args.id ?? "");
        const report = reports.find((entry) => entry.summary.id === id && !entry.discarded);
        if (!report) throw notFound("Fahrzeugbericht nicht gefunden");
        if (takeCancel(cmd)) return { result: { saved: false, path: null } };
        const name = [
          report.doc.title || "Fahrzeugbericht",
          report.doc.vehicle.licensePlate,
          report.doc.recipient.name,
        ]
          .filter(Boolean)
          .join(" ");
        const path = `/saved/${name.replace(/[\\/:*?"<>|]/g, "-").trim()}.pdf`;
        files.saved.push(path);
        return { result: { saved: true, path } };
      }
      case "open_vehicle_report_pdf": {
        const id = String(args.id ?? "");
        const report = reports.find((entry) => entry.summary.id === id && !entry.discarded);
        if (!report) throw notFound("Fahrzeugbericht nicht gefunden");
        const name = [
          report.doc.title || "Fahrzeugbericht",
          report.doc.vehicle.licensePlate,
          report.doc.recipient.name,
        ]
          .filter(Boolean)
          .join(" ");
        const path = `/opened/${name.replace(/[\\/:*?"<>|]/g, "-").trim()}.pdf`;
        files.opened.push(path);
        return { result: path };
      }
      case "choose_vehicle_report_photos": {
        const reportId = String(args.reportId ?? "");
        const report = reports.find((entry) => entry.summary.id === reportId && !entry.discarded);
        if (!report) throw notFound("Fahrzeugbericht nicht gefunden");
        if (!takeCancel(cmd)) {
          report.photos.push({
            id: nextId("rph"),
            caption: "",
            dataUrl: files.nextLogo,
            sortOrder: report.photos.length,
            createdAt: nextTimestamp(),
          });
        }
        return {
          result: {
            ...report.summary,
            doc: structuredClone(report.doc),
            photos: report.photos.map((photo) => ({ ...photo })),
          } as VehicleReportDetail,
        };
      }
      case "update_vehicle_report_photo_caption": {
        const photoId = String(args.photoId ?? "");
        const caption = cleanLine(args.caption, 200);
        for (const report of reports) {
          const found = report.photos.find((photo) => photo.id === photoId);
          if (found) {
            found.caption = caption;
            return { result: { ...found } };
          }
        }
        throw notFound("Foto nicht gefunden");
      }
      case "delete_vehicle_report_photo": {
        const photoId = String(args.photoId ?? "");
        for (const report of reports) {
          const index = report.photos.findIndex((photo) => photo.id === photoId);
          if (index !== -1) {
            report.photos.splice(index, 1);
            return { result: null };
          }
        }
        throw notFound("Foto nicht gefunden");
      }
      case "start_report_photo_session": {
        const reportId = String(args.reportId ?? "");
        const report = reports.find((entry) => entry.summary.id === reportId && !entry.discarded);
        if (!report) throw notFound("Fahrzeugbericht nicht gefunden");
        const sessionId = nextId("rps");
        activePhotoSession = {
          sessionId,
          reportId,
          state: "waiting",
          receivedCount: 0,
          pending: [],
        };
        return {
          result: {
            sessionId,
            qrSvgDataUrl: "data:image/svg+xml;base64,PHN2Zy8+",
            url: `http://192.168.1.10:49152/p/${sessionId}`,
            expiresInSecs: 600,
          },
        };
      }
      case "poll_report_photo_session": {
        const sessionId = String(args.sessionId ?? "");
        if (!activePhotoSession || activePhotoSession.sessionId !== sessionId) {
          return {
            result: { state: "cancelled", receivedCount: 0, newlyAdded: 0, error: null },
          };
        }
        const report = reports.find(
          (entry) => entry.summary.id === activePhotoSession?.reportId && !entry.discarded,
        );
        const pending = activePhotoSession.pending.splice(0);
        let newlyAdded = 0;
        if (report) {
          for (const item of pending) {
            report.photos.push({
              id: nextId("rph"),
              caption: item.caption,
              dataUrl: item.dataUrl,
              sortOrder: report.photos.length,
              createdAt: nextTimestamp(),
            });
            newlyAdded += 1;
          }
        }
        return {
          result: {
            state: activePhotoSession.state,
            receivedCount: activePhotoSession.receivedCount,
            newlyAdded,
            error: null,
          },
        };
      }
      case "cancel_report_photo_session": {
        activePhotoSession = null;
        return { result: null };
      }
      default:
        return undefined;
    }
  }

  return {
    list,
    state,
    catalog,
    files,
    handle,
    simulateReportPhonePhotos: (captions: string[], finish = true) => {
      if (!activePhotoSession) return;
      for (const caption of captions) {
        activePhotoSession.receivedCount += 1;
        activePhotoSession.pending.push({ caption, dataUrl: files.nextLogo });
      }
      if (finish) {
        activePhotoSession.state = "done";
      }
    },
    snapshot: () =>
      JSON.parse(
        JSON.stringify({
          list,
          reports,
          settings: state.settings,
          logo: state.logo,
          counters: [...counters.entries()],
          catalog,
        }),
      ),
    restore: (snapshot) => {
      const copy = JSON.parse(JSON.stringify(snapshot)) as {
        list: FakeInvoice[];
        reports?: typeof reports;
        settings: InvoiceSettings;
        logo: string | null;
        counters: Array<[string, number]>;
        catalog: InvoiceCatalogEntry[];
      };
      list.splice(0, list.length, ...copy.list);
      reports.splice(0, reports.length, ...(copy.reports ?? []));
      state.settings = copy.settings;
      state.logo = copy.logo;
      counters.clear();
      for (const [series, value] of copy.counters) counters.set(series, value);
      catalog.splice(0, catalog.length, ...copy.catalog);
    },
  };
}
