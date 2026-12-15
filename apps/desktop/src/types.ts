/** Fahrzeug, wie es das Rust-Backend liefert (SQLite). */
export interface Vehicle {
  id: string;
  customerName: string;
  vehicleName: string;
  licensePlate: string;
  note: string;
  tuvRequired: boolean;
  partsOrdered: boolean;
  partsArrived: boolean;
  isDone: boolean;
  /** Lokaler Werkstatttermin im Format YYYY-MM-DD, optional ergänzt um THH:mm. */
  appointmentAt: string | null;
  position: number;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
}

/** Offene Zahlung. Beträge grundsätzlich als Integer in Cent. */
export interface Payment {
  id: string;
  vehicleId: string | null;
  customerName: string;
  vehicleName: string;
  licensePlate: string;
  amountCents: number;
  note: string;
  createdAt: string;
  updatedAt: string;
  paidAt: string | null;
  archivedAt: string | null;
  /**
   * Gestellte Rechnung, zu der dieser Betrag gehört. Kunde und Betrag kommen dann aus
   * der Rechnung und lassen sich bei den Zahlungen nicht ändern.
   */
  invoiceId: string | null;
  invoiceNumber: string | null;
}

/** Statusfelder, die per Ein-Klick umgeschaltet werden. */
export type VehicleStatusField = "tuvRequired" | "partsOrdered" | "partsArrived" | "isDone";

/** Direkt bearbeitbare Textfelder eines Fahrzeugs. */
export type VehicleTextField = "customerName" | "vehicleName" | "licensePlate" | "note";

/** Stabile fachliche IDs der verschiebbaren Fahrzeugspalten. */
export const VEHICLE_COLUMN_IDS = [
  "appointmentAt",
  "customerName",
  "vehicleName",
  "licensePlate",
  "tuvRequired",
  "partsOrdered",
  "partsArrived",
  "isDone",
  "note",
] as const;

export type VehicleColumnId = (typeof VEHICLE_COLUMN_IDS)[number];

/** Direkt bearbeitbare Textfelder einer Zahlung. */
export type PaymentTextField = "customerName" | "note";

/** Strukturierter Fehler aus dem Rust-Backend. */
export interface ApiError {
  code:
    | "validation"
    | "not_found"
    | "database"
    | "crypto"
    | "key_missing"
    | "keystore_unavailable"
    | "backup"
    | "google"
    | "invoice"
    | "scanner";
  message: string;
  field?: string;
}

/** Was in den Terminen bei Google steht: nur das Fahrzeug oder dazu Kunde und Kennzeichen. */
export type GoogleContent = "short" | "full";

/** Ein Termin, wie er im Google Kalender stehen würde. */
export interface GooglePreviewEvent {
  /** YYYY-MM-DD */
  date: string;
  /** HH:mm, ohne Uhrzeit `null` (dann ganztägig) */
  time: string | null;
  endTime: string | null;
  title: string;
}

/** Stand der Verbindung zu Google Kalender. */
export interface GoogleStatus {
  /** Enthält diese Version die Google-Zugangs-ID? Sonst ist die Verbindung nicht verfügbar. */
  configured: boolean;
  connected: boolean;
  email: string | null;
  content: GoogleContent;
  /** Ende des letzten gelungenen Abgleichs (Sekunden seit 1970). */
  lastSyncAt: number | null;
  lastSyncCount: number | null;
  /** Meldung des letzten misslungenen Abgleichs. */
  lastError: string | null;
  /** Der Zugang ist abgelaufen oder widerrufen: neu verbinden. */
  needsReconnect: boolean;
  /** Alle Termine, wie sie bei Google stehen würden, nach Zeit sortiert. */
  events: GooglePreviewEvent[];
}

/**
 * Versteckter Eintrag, wie ihn das Rust-Backend entschlüsselt liefert.
 * In SQLite liegen Name, Betrag und Notiz ausschließlich verschlüsselt.
 */
export interface HiddenEntry {
  id: string;
  name: string;
  amountCents: number;
  note: string;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
}

/** Neue, noch nicht gespeicherte Zeile im versteckten Bereich. */
export interface HiddenEntryDraft {
  draftId: string;
  name: string;
  amountCents: number | null;
  note: string;
}

/** Direkt bearbeitbare Textfelder eines versteckten Eintrags. */
export type HiddenTextField = "name" | "note";

/** Zustand des versteckten Bereichs (Schlüssel geladen oder Fehlerzustand). */
export interface HiddenStatus {
  unlocked: boolean;
  error?: ApiError;
}

/** Unveränderlicher fachlicher Snapshot eines abgeschlossenen Fahrzeugs. */
export interface VehicleHistory {
  id: string;
  sourceVehicleId: string;
  customerName: string;
  vehicleName: string;
  licensePlate: string;
  note: string;
  tuvRequired: boolean;
  partsOrdered: boolean;
  partsArrived: boolean;
  isDone: boolean;
  completedAt: string;
  archivedAt: string | null;
  vehicleCreatedAt: string;
  snapshotCreatedAt: string;
}

/** Entschlüsselte Ansicht eines verschlüsselten Secret-History-Snapshots. */
export interface SecretHistoryEntry {
  id: string;
  sourceHiddenEntryId: string;
  name: string;
  amountCents: number;
  note: string;
  completedOrArchivedAt: string;
  completedAt: string;
  createdAt: string;
}

/** Nicht geheime Kundenvorschläge ausschließlich aus Fahrzeugdaten. */
export interface CustomerSuggestion {
  id: string;
  customerName: string;
  vehicleName: string | null;
  licensePlate: string | null;
  lastUsedAt: string;
}

/** Persistente Oberflächenpräferenzen aus SQLite. */
export interface UiPreferences {
  paymentsPanelCollapsed: boolean;
  paymentsPanelHeight: number;
  vehicleColumnOrder: VehicleColumnId[];
  vehicleHiddenColumns: VehicleColumnId[];
}

/**
 * Neue, noch nicht gespeicherte Fahrzeugzeile. Sie lebt nur im Frontend,
 * bis die Pflichtfelder (Kunde und Fahrzeug oder Kennzeichen) gefüllt sind.
 */
export interface VehicleDraft {
  draftId: string;
  customerName: string;
  vehicleName: string;
  licensePlate: string;
  note: string;
  tuvRequired: boolean;
  partsOrdered: boolean;
  partsArrived: boolean;
  isDone: boolean;
  /** Darf schon vor dem Kunden gewählt werden; wird mit der Zeile gespeichert. */
  appointmentAt: string | null;
}

/** Neue, noch nicht gespeicherte Zahlungszeile. */
export interface PaymentDraft {
  draftId: string;
  vehicleId: string | null;
  vehicleName: string;
  licensePlate: string;
  customerName: string;
  amountCents: number | null;
  note: string;
}

/** Fehlermeldungen je Zeile und Feld, direkt am Eingabefeld angezeigt. */
export type FieldErrors = Record<string, Record<string, string>>;

// ---------- Rechnungen ----------

/** Entwurf (frei änderbar, ohne Nummer) oder gestellt (unveränderlich). */
export type InvoiceStatus = "draft" | "issued";

/** Rechnung oder Stornorechnung zu genau einer Rechnung. */
export type InvoiceKind = "invoice" | "cancellation";

/** Überweisung bleibt offen, bis sie bezahlt ist; bar und Karte gelten sofort als bezahlt. */
export type InvoicePaymentMethod = "transfer" | "cash" | "card";

export interface InvoiceRecipient {
  name: string;
  /** Zweite Zeile, z. B. „z. Hd. Frau Kaya“. */
  extra: string;
  street: string;
  zip: string;
  city: string;
}

export interface InvoiceVehicle {
  name: string;
  licensePlate: string;
  /** Fahrzeug-Identifizierungsnummer. */
  vin: string;
  /** Erstzulassung, wie sie im Fahrzeugschein steht (z. B. „03/2015“). */
  firstRegistration: string;
  mileage: string;
}

/**
 * Eine Position. Mengen in Tausendsteln (1,5 Std = 1500), Preise in Cent, der
 * Steuersatz in Hundertstel Prozent (19 % = 1900).
 */
export interface InvoiceItem {
  id: string;
  description: string;
  quantityMilli: number;
  unit: string;
  unitPriceCents: number;
  taxRateBp: number;
  /** Offener Betrag, aus dem die Position entstanden ist. */
  sourcePaymentId?: string | null;
}

/** Der Inhalt einer Rechnung, den man bearbeitet. */
export interface InvoiceDoc {
  recipient: InvoiceRecipient;
  vehicle: InvoiceVehicle;
  /** YYYY-MM-DD */
  invoiceDate: string;
  /** YYYY-MM-DD */
  serviceDate: string;
  paymentMethod: InvoicePaymentMethod;
  paymentTermDays: number;
  intro: string;
  closing: string;
  items: InvoiceItem[];
}

export interface InvoiceTaxLine {
  rateBp: number;
  netCents: number;
  taxCents: number;
}

/** Summen einer Rechnung; `lineTotals` läuft parallel zu den Positionen. */
export interface InvoiceTotals {
  lineTotals: number[];
  netCents: number;
  taxCents: number;
  grossCents: number;
  taxLines: InvoiceTaxLine[];
}

/** Eine Zeile der Rechnungsliste. */
export interface InvoiceSummary {
  id: string;
  status: InvoiceStatus;
  kind: InvoiceKind;
  /** `null` bei einem Entwurf. */
  number: string | null;
  customerName: string;
  vehicleName: string;
  licensePlate: string;
  vehicleId: string | null;
  invoiceDate: string;
  /** Fällig am; nur bei gestellten Rechnungen mit Überweisung. */
  dueDate: string | null;
  grossCents: number;
  /** Zeitpunkt der Zahlung; `null` heißt offen. */
  paidAt: string | null;
  /** Nummer der Stornorechnung, falls diese Rechnung storniert ist. */
  cancelledByNumber: string | null;
  /** Bei einer Stornorechnung: Nummer der stornierten Rechnung. */
  cancelsNumber: string | null;
  createdAt: string;
  updatedAt: string;
  issuedAt: string | null;
}

/** Hinweis zu einem Entwurf. Sperrende Hinweise verhindern das Stellen. */
export interface InvoiceCheck {
  field: string;
  message: string;
  blocking: boolean;
}

export interface InvoiceDetail extends InvoiceSummary {
  doc: InvoiceDoc;
  totals: InvoiceTotals;
  checks: InvoiceCheck[];
  /** Eingegebene Preise enthalten die Umsatzsteuer. */
  pricesIncludeTax: boolean;
  /** Kleinunternehmer nach § 19 UStG: keine Umsatzsteuer. */
  smallBusiness: boolean;
}

/** Angaben des Betriebs und Regeln für neue Rechnungen. */
export interface InvoiceSettings {
  companyName: string;
  companyExtra: string;
  street: string;
  zip: string;
  city: string;
  phone: string;
  email: string;
  website: string;
  taxNumber: string;
  taxOffice: string;
  vatId: string;
  smallBusiness: boolean;
  pricesIncludeTax: boolean;
  defaultTaxRateBp: number;
  accountHolder: string;
  iban: string;
  bic: string;
  bankName: string;
  giroCode: boolean;
  /** z. B. `RE-{JJJJ}-{NNNN}` */
  numberFormat: string;
  paymentTermDays: number;
  introText: string;
  closingText: string;
  footerNote: string;
  /** `#rrggbb` */
  accentColor: string;
  /** Sobald ein Fahrzeug „Fertig“ ist, legt die App von selbst einen Entwurf an. */
  autoDraftOnDone: boolean;
}

export interface InvoiceSettingsView {
  settings: InvoiceSettings;
  /** Das Logo als `data:`-Adresse; `null` ohne Logo. */
  logoDataUrl: string | null;
  nextNumber: string;
  nextCounter: number;
  /** Fehlende Pflichtangaben des Betriebs. */
  missing: string[];
  /** Ordner, in dem jede gestellte Rechnung zusätzlich als PDF landet. */
  exportDir: string | null;
}

/** Gemerkte Leistung für die Vorschläge beim Tippen. */
export interface InvoiceCatalogEntry {
  description: string;
  unit: string;
  unitPriceCents: number;
  taxRateBp: number;
  useCount: number;
}

/** Anschrift eines Kunden aus früheren Rechnungen. */
export interface InvoiceRecipientSuggestion {
  name: string;
  extra: string;
  street: string;
  zip: string;
  city: string;
}

// ---------- Fahrzeugberichte ----------

export type ReportRoadworthiness = "none" | "roadworthy" | "limited" | "notRoadworthy";

export interface VehicleReportDoc {
  recipient: InvoiceRecipient;
  vehicle: InvoiceVehicle;
  /** Berichtsdatum `YYYY-MM-DD`. */
  reportDate: string;
  /** Überschrift auf dem Dokument (Standard: „Fahrzeugbericht“). */
  title: string;
  /** Freier Berichtstext. */
  body: string;
  /** Optionale Angabe zur Fahrbereitschaft im PDF. */
  roadworthiness: ReportRoadworthiness;
  /** Fester Unterschrifts- und Stempelblock am Ende des PDFs. */
  showSignature: boolean;
  /** Optionaler Aussteller/Prüfer unter der Unterschriftslinie. */
  examiner: string;
}

export interface VehicleReportSummary {
  id: string;
  vehicleId: string | null;
  customerName: string;
  vehicleName: string;
  licensePlate: string;
  reportDate: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface VehicleReportPhoto {
  id: string;
  caption: string;
  dataUrl: string;
  sortOrder: number;
  createdAt: string;
}

export interface VehicleReportDetail extends VehicleReportSummary {
  doc: VehicleReportDoc;
  photos: VehicleReportPhoto[];
}

export interface ReportPhotoSessionInfo {
  sessionId: string;
  qrSvgDataUrl: string;
  url: string;
  expiresInSecs: number;
}

export interface ReportPhotoPollStatus {
  state: "waiting" | "done" | "expired" | "cancelled";
  receivedCount: number;
  newlyAdded: number;
  error: string | null;
}

// ---------- Kundenverzeichnis ----------

/** Stammdaten eines Kunden. */
export interface Customer {
  id: string;
  name: string;
  /** Zweite Zeile der Anschrift, z. B. „GmbH & Co. KG“ oder „z. Hd. Frau Kaya“. */
  extra: string;
  street: string;
  zip: string;
  city: string;
  phone: string;
  email: string;
  note: string;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
}

/** Eine Zeile der Kundenliste mit Kennzahlen. */
export interface CustomerSummary extends Customer {
  vehicleCount: number;
  invoiceCount: number;
  openCents: number;
}

/** Ein Stammfahrzeug eines Kunden (z. B. ein Fahrzeug im Fuhrpark). */
export interface CustomerVehicle {
  id: string;
  customerId: string;
  vehicleName: string;
  licensePlate: string;
  vin: string;
  firstRegistration: string;
  note: string;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
}

export interface CustomerVehicleInput {
  vehicleName: string;
  licensePlate: string;
  vin: string;
  firstRegistration: string;
  note: string;
}

/** Vollständige Kundenakte: Stammdaten samt Fahrzeugen, Rechnungen und offenen Beträgen. */
export interface CustomerDetail {
  customer: Customer;
  vehicles: CustomerVehicle[];
  invoices: InvoiceSummary[];
  reports: VehicleReportSummary[];
  openPayments: Payment[];
}

export interface CustomerInput {
  name: string;
  extra: string;
  street: string;
  zip: string;
  city: string;
  phone: string;
  email: string;
  note: string;
}

// ---------- Fahrzeugschein-Scanner ----------

/** Stand der Scanner-Einrichtung (enthält niemals den API-Key selbst). */
export interface ScannerStatus {
  apiKeyConfigured: boolean;
  endpoint: string;
}

/** Aktive Handy-Upload-Sitzung mit QR-Code für das lokale WLAN. */
export interface ScanSessionInfo {
  sessionId: string;
  url: string;
  qrSvgDataUrl: string;
  expiresInSecs: number;
}

/** Aus einem Fahrzeugschein (Zulassungsbescheinigung Teil I) ausgelesene Daten. */
export interface ExtractedRegistration {
  customerName: string;
  street: string;
  zip: string;
  city: string;
  vehicleName: string;
  licensePlate: string;
  vin: string;
  /** Vollständiges Erstzulassungsdatum aus Feld B (z. B. „14.03.2015“). */
  firstRegistration: string;
  warnings: string[];
}

export type ScanPollStatus =
  | { state: "waiting" }
  | { state: "processing" }
  | { state: "done"; data: ExtractedRegistration }
  | { state: "failed"; message: string }
  | { state: "expired" }
  | { state: "cancelled" };
