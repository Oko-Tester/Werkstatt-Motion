import { invoke } from "@tauri-apps/api/core";
import type {
  ApiError,
  Customer,
  CustomerDetail,
  CustomerInput,
  CustomerSuggestion,
  CustomerSummary,
  CustomerVehicle,
  CustomerVehicleInput,
  ExtractedRegistration,
  GoogleContent,
  GoogleStatus,
  HiddenEntry,
  HiddenStatus,
  InvoiceCatalogEntry,
  InvoiceDetail,
  InvoiceDoc,
  InvoiceRecipientSuggestion,
  InvoiceSettings,
  InvoiceSettingsView,
  InvoiceSummary,
  Payment,
  ReportPhotoPollStatus,
  ReportPhotoSessionInfo,
  ScanPollStatus,
  ScanSessionInfo,
  ScannerStatus,
  SecretHistoryEntry,
  UiPreferences,
  Vehicle,
  VehicleColumnId,
  VehicleHistory,
  VehicleReportDetail,
  VehicleReportDoc,
  VehicleReportPhoto,
  VehicleReportSummary,
  VehicleStatusField,
} from "./types";

/**
 * Einzige Stelle, an der das Frontend mit dem Rust-Backend spricht.
 * Alle Datenbankzugriffe laufen über diese Tauri-Commands.
 */

export interface NewVehicleInput {
  customerName: string;
  vehicleName?: string;
  licensePlate?: string;
  note?: string;
  tuvRequired?: boolean;
  partsOrdered?: boolean;
  partsArrived?: boolean;
  isDone?: boolean;
  /** Optionaler Werkstatttermin, der gleich mit dem Fahrzeug gespeichert wird. */
  appointmentAt?: string | null;
}

export type VehiclePatch = Partial<
  Pick<Vehicle, "customerName" | "vehicleName" | "licensePlate" | "note">
>;

export interface NewPaymentInput {
  vehicleId?: string | null;
  customerName: string;
  amountCents: number;
  note?: string;
}

export type PaymentPatch = Partial<
  Pick<Payment, "vehicleId" | "customerName" | "amountCents" | "note">
>;

export function listVehicles(): Promise<Vehicle[]> {
  return invoke("list_vehicles");
}

export function createVehicle(input: NewVehicleInput): Promise<Vehicle> {
  return invoke("create_vehicle", { input });
}

export function updateVehicle(id: string, patch: VehiclePatch): Promise<Vehicle> {
  return invoke("update_vehicle", { id, patch });
}

export function updateVehicleAppointment(
  id: string,
  appointmentAt: string | null,
): Promise<Vehicle> {
  return invoke("update_vehicle_appointment", { id, appointmentAt });
}

export function updateVehicleStatus(
  id: string,
  field: VehicleStatusField,
  value: boolean,
): Promise<Vehicle> {
  return invoke("update_vehicle_status", { id, field, value });
}

export function reorderVehicles(ids: string[]): Promise<Vehicle[]> {
  return invoke("reorder_vehicles", { ids });
}

export function archiveVehicle(id: string): Promise<Vehicle> {
  return invoke("archive_vehicle", { id });
}

export function restoreVehicle(id: string): Promise<Vehicle> {
  return invoke("restore_vehicle", { id });
}

export function listCompletedVehicleHistory(): Promise<VehicleHistory[]> {
  return invoke("list_completed_vehicle_history");
}

export function listCustomerSuggestions(): Promise<CustomerSuggestion[]> {
  return invoke("list_customer_suggestions");
}

export function getUiPreferences(): Promise<UiPreferences> {
  return invoke("get_ui_preferences");
}

export function updatePaymentsPanelCollapsed(collapsed: boolean): Promise<UiPreferences> {
  return invoke("update_payments_panel_collapsed", { collapsed });
}

export function updatePaymentsPanelHeight(height: number): Promise<UiPreferences> {
  return invoke("update_payments_panel_height", { height });
}

export function updateVehicleColumnOrder(columnOrder: VehicleColumnId[]): Promise<UiPreferences> {
  return invoke("update_vehicle_column_order", { columnOrder });
}

export function updateVehicleHiddenColumns(
  hiddenColumns: VehicleColumnId[],
): Promise<UiPreferences> {
  return invoke("update_vehicle_hidden_columns", { hiddenColumns });
}

export function listOpenPayments(): Promise<Payment[]> {
  return invoke("list_open_payments");
}

export function listPaidPayments(): Promise<Payment[]> {
  return invoke("list_paid_payments");
}

export function createPayment(input: NewPaymentInput): Promise<Payment> {
  return invoke("create_payment", { input });
}

export function updatePayment(id: string, patch: PaymentPatch): Promise<Payment> {
  return invoke("update_payment", { id, patch });
}

export function markPaymentPaid(id: string): Promise<Payment> {
  return invoke("mark_payment_paid", { id });
}

export function restorePayment(id: string): Promise<Payment> {
  return invoke("restore_payment", { id });
}

// ---------- Versteckter Bereich ----------

export interface NewHiddenEntryInput {
  name: string;
  amountCents: number;
  note?: string;
}

export type HiddenEntryPatch = Partial<Pick<HiddenEntry, "name" | "amountCents" | "note">>;

export function hiddenStatus(): Promise<HiddenStatus> {
  return invoke("hidden_status");
}

/** Erstellt eine flüchtige Klartext-Sitzung; der Token bleibt ausschließlich im React-State. */
export function beginSecretSession(): Promise<string> {
  return invoke("begin_secret_session");
}

export function endSecretSession(sessionToken: string): Promise<void> {
  return invoke("end_secret_session", { sessionToken });
}

export function listHiddenEntries(sessionToken: string): Promise<HiddenEntry[]> {
  return invoke("list_hidden_entries", { sessionToken });
}

export function createHiddenEntry(
  sessionToken: string,
  input: NewHiddenEntryInput,
): Promise<HiddenEntry> {
  return invoke("create_hidden_entry", { sessionToken, input });
}

export function updateHiddenEntry(
  sessionToken: string,
  id: string,
  patch: HiddenEntryPatch,
): Promise<HiddenEntry> {
  return invoke("update_hidden_entry", { sessionToken, id, patch });
}

export function archiveHiddenEntry(sessionToken: string, id: string): Promise<HiddenEntry> {
  return invoke("archive_hidden_entry", { sessionToken, id });
}

export function restoreHiddenEntry(sessionToken: string, id: string): Promise<HiddenEntry> {
  return invoke("restore_hidden_entry", { sessionToken, id });
}

/** Fachlich benannter Client für den bevorzugten Rust-Command. */
export function listEncryptedSecretHistory(sessionToken: string): Promise<SecretHistoryEntry[]> {
  return invoke("list_hidden_entry_history", { sessionToken });
}

// ---------- Backup und Wiederherstellung ----------

export interface BackupResult {
  saved: boolean;
  path: string | null;
}

export interface UpdateBackupResult {
  path: string;
  /** false, wenn die Sicherung im Datenordner statt neben der Installation liegt. */
  nextToInstallation: boolean;
}

/** Ergebnis der Kopie in den zweiten Speicherort. */
export interface SecondBackupResult {
  /** true, wenn heute eine neue Kopie geschrieben wurde. */
  created: boolean;
  path: string | null;
  /** Grund, falls der zweite Ordner gerade nicht erreichbar ist. */
  error: string | null;
}

export interface DailyBackupResult {
  created: boolean;
  path: string;
  /** `null`, wenn kein zweiter Speicherort eingerichtet ist. */
  second: SecondBackupResult | null;
}

/** Stand der Datensicherung für die Einstellungen. */
export interface BackupStatus {
  /** Ordner der automatischen Sicherung auf diesem Computer. */
  localDir: string;
  /** Zeitpunkt der letzten Tagessicherung (Millisekunden seit 1970). */
  localLastAt: number | null;
  retentionDays: number;
  secondDir: string | null;
  /** Zeitpunkt der letzten Sicherung im zweiten Ordner (Millisekunden seit 1970). */
  secondLastAt: number | null;
  /** Grund, falls der zweite Ordner gerade nicht erreichbar ist. */
  secondError: string | null;
}

export interface RestorePreview {
  cancelled: boolean;
  createdAt: string | null;
  fileName: string | null;
  vehicleCount: number | null;
  paymentCount: number | null;
  hiddenCount: number | null;
}

/** Öffnet den nativen Speichern-Dialog und schreibt die Backup-Datei. */
export function createBackup(): Promise<BackupResult> {
  return invoke("create_backup");
}

/**
 * Erstellt höchstens ein automatisches Backup pro lokalem Kalendertag und
 * kopiert es – falls eingerichtet – in den zweiten Speicherort.
 */
export function createDailyBackup(): Promise<DailyBackupResult> {
  return invoke("create_daily_backup");
}

/** Letzte Sicherungen und zweiter Speicherort, gelesen aus den Dateien selbst. */
export function getBackupStatus(): Promise<BackupStatus> {
  return invoke("get_backup_status");
}

/** Öffnet den nativen Ordner-Dialog für den zweiten Speicherort. */
export function chooseSecondBackupDir(): Promise<BackupStatus> {
  return invoke("choose_second_backup_dir");
}

/** Entfernt den zweiten Speicherort; bereits kopierte Sicherungen bleiben dort. */
export function clearSecondBackupDir(): Promise<BackupStatus> {
  return invoke("clear_second_backup_dir");
}

/**
 * „Jetzt sichern“: schreibt sofort in den zweiten Speicherort. Ohne ihn fragt
 * sie wie `createBackup` über den Speichern-Dialog nach dem Ziel.
 */
export function backupNow(): Promise<BackupResult> {
  return invoke("backup_now");
}

/**
 * Sichert die Daten vor einem Update – bevorzugt neben der installierten
 * Programmdatei, sonst im Backup-Ordner der App-Daten.
 */
export function createUpdateBackup(targetVersion: string): Promise<UpdateBackupResult> {
  return invoke("create_update_backup", { targetVersion });
}

/** Öffnet den nativen Datei-Dialog und validiert das gewählte Backup. */
export function prepareRestore(): Promise<RestorePreview> {
  return invoke("prepare_restore");
}

/** Führt die zuvor validierte Wiederherstellung aus. */
export function confirmRestore(): Promise<void> {
  return invoke("confirm_restore");
}

export function cancelRestore(): Promise<void> {
  return invoke("cancel_restore");
}

// ---------- Google Kalender (nur App → Google) ----------

export function getGoogleStatus(): Promise<GoogleStatus> {
  return invoke("google_status");
}

/**
 * Öffnet die Anmeldung bei Google im Browser und wartet, bis sie fertig oder abgebrochen
 * ist (bis zu fünf Minuten). Danach folgt gleich der erste Abgleich.
 */
export function connectGoogle(): Promise<GoogleStatus> {
  return invoke("google_connect");
}

/** Die Adresse der laufenden Anmeldung, falls sich der Browser nicht von selbst öffnet. */
export function getGooglePendingUrl(): Promise<string | null> {
  return invoke("google_pending_url");
}

export function cancelGoogleConnect(): Promise<void> {
  return invoke("google_cancel_connect");
}

/** Gleicht ab, falls verbunden; ein Fehlschlag steht danach in `lastError`. */
export function syncGoogle(): Promise<GoogleStatus> {
  return invoke("google_sync");
}

export function setGoogleContent(content: GoogleContent): Promise<GoogleStatus> {
  return invoke("google_set_content", { content });
}

/**
 * Trennt die Verbindung. Mit `deleteCalendar` löscht die App vorher ihren Kalender bei
 * Google; gelingt das nicht, bleibt die Verbindung bestehen und der Befehl scheitert.
 */
export function disconnectGoogle(deleteCalendar: boolean): Promise<GoogleStatus> {
  return invoke("google_disconnect", { deleteCalendar });
}

// ---------- Rechnungen ----------

/** Woraus ein neuer Entwurf entsteht. Ohne Angabe ist er leer. */
export interface NewInvoiceDraftInput {
  /** Kunde aus dem Kundenverzeichnis: Name und Anschrift werden übernommen. */
  customerId?: string;
  /** Stammfahrzeug eines Kunden: Anschrift und Fahrzeugdaten werden übernommen. */
  customerVehicleId?: string;
  /** Fahrzeug aus der Liste: Kunde, Fahrzeug und offene Beträge werden übernommen. */
  vehicleId?: string;
  /** Ein offener Betrag wird zur Rechnung. */
  paymentId?: string;
  /** Inhalt einer vorhandenen Rechnung kopieren. */
  copyOf?: string;
}

/** Eine gerade gestellte Rechnung und was aus der automatischen Ablage als PDF wurde. */
export interface IssuedInvoice {
  invoice: InvoiceDetail;
  /** Wohin das PDF gelegt wurde; `null` ohne Ablageordner. */
  exportedPath: string | null;
  /** Grund, falls die Ablage nicht geklappt hat. Die Rechnung ist trotzdem gestellt. */
  exportError: string | null;
}

export interface SavedFile {
  saved: boolean;
  path: string | null;
}

export function listInvoices(): Promise<InvoiceSummary[]> {
  return invoke("list_invoices");
}

export function getInvoice(id: string): Promise<InvoiceDetail> {
  return invoke("get_invoice", { id });
}

/**
 * Legt einen Entwurf an. Gibt es zu Fahrzeug oder offenem Betrag schon einen Entwurf,
 * kommt dieser zurück.
 */
export function createInvoiceDraft(input: NewInvoiceDraftInput = {}): Promise<InvoiceDetail> {
  return invoke("create_invoice_draft", { input });
}

export function updateInvoiceDraft(id: string, doc: InvoiceDoc): Promise<InvoiceDetail> {
  return invoke("update_invoice_draft", { id, doc });
}

export function discardInvoiceDraft(id: string): Promise<void> {
  return invoke("discard_invoice_draft", { id });
}

export function restoreInvoiceDraft(id: string): Promise<InvoiceDetail> {
  return invoke("restore_invoice_draft", { id });
}

/** Vergibt die Nummer und friert die Rechnung ein. Danach ist sie unveränderlich. */
export function issueInvoice(id: string): Promise<IssuedInvoice> {
  return invoke("issue_invoice", { id });
}

/** Storniert eine gestellte Rechnung; das Ergebnis ist die Stornorechnung. */
export function cancelInvoice(id: string): Promise<IssuedInvoice> {
  return invoke("cancel_invoice", { id });
}

export function setInvoicePaid(id: string, paid: boolean): Promise<InvoiceDetail> {
  return invoke("set_invoice_paid", { id, paid });
}

/** Die Seiten als Vorschau (SVG, Base64) – derselbe Satz wie im PDF. */
export function previewInvoice(id: string): Promise<string[]> {
  return invoke("preview_invoice", { id });
}

/** Die Musterrechnung mit den aktuellen Einstellungen. */
export function previewInvoiceSample(): Promise<string[]> {
  return invoke("preview_invoice_sample");
}

/** Öffnet den nativen Speichern-Dialog und schreibt das PDF. */
export function saveInvoicePdf(id: string): Promise<SavedFile> {
  return invoke("save_invoice_pdf", { id });
}

/** Öffnet die Rechnung im PDF-Programm des Rechners, zum Ansehen und Drucken. */
export function openInvoicePdf(id: string): Promise<string> {
  return invoke("open_invoice_pdf", { id });
}

export function getInvoiceSettings(): Promise<InvoiceSettingsView> {
  return invoke("get_invoice_settings");
}

export function updateInvoiceSettings(settings: InvoiceSettings): Promise<InvoiceSettingsView> {
  return invoke("update_invoice_settings", { settings });
}

/** Öffnet den nativen Datei-Dialog für das Logo (PNG oder JPEG). */
export function chooseInvoiceLogo(): Promise<InvoiceSettingsView> {
  return invoke("choose_invoice_logo");
}

export function clearInvoiceLogo(): Promise<InvoiceSettingsView> {
  return invoke("clear_invoice_logo");
}

/** Legt fest, mit welcher Zahl die nächste Rechnung weitergeht. */
export function setNextInvoiceNumber(next: number): Promise<InvoiceSettingsView> {
  return invoke("set_next_invoice_number", { next });
}

/** Öffnet den nativen Ordner-Dialog für die automatische Ablage der PDFs. */
export function chooseInvoiceExportDir(): Promise<InvoiceSettingsView> {
  return invoke("choose_invoice_export_dir");
}

export function clearInvoiceExportDir(): Promise<InvoiceSettingsView> {
  return invoke("clear_invoice_export_dir");
}

export function listInvoiceCatalog(): Promise<InvoiceCatalogEntry[]> {
  return invoke("list_invoice_catalog");
}

export function listInvoiceRecipients(): Promise<InvoiceRecipientSuggestion[]> {
  return invoke("list_invoice_recipients");
}

// ---------- Fahrzeugberichte ----------

export interface NewVehicleReportInput {
  customerId?: string;
  customerVehicleId?: string;
  vehicleId?: string;
  copyOf?: string;
}

export function listVehicleReports(): Promise<VehicleReportSummary[]> {
  return invoke("list_vehicle_reports");
}

export function getVehicleReport(id: string): Promise<VehicleReportDetail> {
  return invoke("get_vehicle_report", { id });
}

export function createVehicleReport(
  input?: NewVehicleReportInput,
): Promise<VehicleReportDetail> {
  return invoke("create_vehicle_report", { input: input ?? {} });
}

export function updateVehicleReport(
  id: string,
  doc: VehicleReportDoc,
): Promise<VehicleReportDetail> {
  return invoke("update_vehicle_report", { id, doc });
}

export function discardVehicleReport(id: string): Promise<void> {
  return invoke("discard_vehicle_report", { id });
}

export function restoreVehicleReport(id: string): Promise<VehicleReportDetail> {
  return invoke("restore_vehicle_report", { id });
}

export function previewVehicleReport(id: string): Promise<string[]> {
  return invoke("preview_vehicle_report", { id });
}

export function saveVehicleReportPdf(id: string): Promise<SavedFile> {
  return invoke("save_vehicle_report_pdf", { id });
}

export function openVehicleReportPdf(id: string): Promise<string> {
  return invoke("open_vehicle_report_pdf", { id });
}

/** Öffnet den nativen Datei-Dialog für ein oder mehrere Fotos der Foto-Anlage. */
export function chooseVehicleReportPhotos(reportId: string): Promise<VehicleReportDetail> {
  return invoke("choose_vehicle_report_photos", { reportId });
}

export function updateVehicleReportPhotoCaption(
  photoId: string,
  caption: string,
): Promise<VehicleReportPhoto> {
  return invoke("update_vehicle_report_photo_caption", { photoId, caption });
}

export function deleteVehicleReportPhoto(photoId: string): Promise<void> {
  return invoke("delete_vehicle_report_photo", { photoId });
}

/** Startet eine lokale WLAN-Sitzung (QR-Code) für den Mehrfach-Foto-Upload vom Handy. */
export function startReportPhotoSession(reportId: string): Promise<ReportPhotoSessionInfo> {
  return invoke("start_report_photo_session", { reportId });
}

export function pollReportPhotoSession(sessionId: string): Promise<ReportPhotoPollStatus> {
  return invoke("poll_report_photo_session", { sessionId });
}

export function cancelReportPhotoSession(sessionId?: string): Promise<void> {
  return invoke("cancel_report_photo_session", { sessionId: sessionId ?? null });
}

// ---------- Kundenverzeichnis ----------

export function listCustomers(): Promise<CustomerSummary[]> {
  return invoke("list_customers");
}

export function getCustomer(id: string): Promise<CustomerDetail> {
  return invoke("get_customer", { id });
}

export function createCustomer(input: CustomerInput): Promise<Customer> {
  return invoke("create_customer", { input });
}

export function updateCustomer(id: string, input: CustomerInput): Promise<Customer> {
  return invoke("update_customer", { id, input });
}

export function archiveCustomer(id: string): Promise<void> {
  return invoke("archive_customer", { id });
}

export function restoreCustomer(id: string): Promise<Customer> {
  return invoke("restore_customer", { id });
}

export function mergeCustomers(targetId: string, sourceId: string): Promise<CustomerDetail> {
  return invoke("merge_customers", { targetId, sourceId });
}

export function createCustomerVehicle(
  customerId: string,
  input: CustomerVehicleInput,
): Promise<CustomerVehicle> {
  return invoke("create_customer_vehicle", { customerId, input });
}

export function updateCustomerVehicle(
  id: string,
  input: CustomerVehicleInput,
): Promise<CustomerVehicle> {
  return invoke("update_customer_vehicle", { id, input });
}

export function archiveCustomerVehicle(id: string): Promise<void> {
  return invoke("archive_customer_vehicle", { id });
}

export function restoreCustomerVehicle(id: string): Promise<CustomerVehicle> {
  return invoke("restore_customer_vehicle", { id });
}

export function listCustomerVehiclesByName(customerName: string): Promise<CustomerVehicle[]> {
  return invoke("list_customer_vehicles_by_name", { customerName });
}

// ---------- Fahrzeugschein-Scanner ----------

export function getScannerStatus(): Promise<ScannerStatus> {
  return invoke("get_scanner_status");
}

export function saveMistralApiKey(apiKey: string): Promise<ScannerStatus> {
  return invoke("save_mistral_api_key", { apiKey });
}

export function clearMistralApiKey(): Promise<ScannerStatus> {
  return invoke("clear_mistral_api_key");
}

export function testMistralApiKey(): Promise<void> {
  return invoke("test_mistral_api_key");
}

export function startPhoneScan(): Promise<ScanSessionInfo> {
  return invoke("start_phone_scan");
}

export function pollPhoneScan(sessionId: string): Promise<ScanPollStatus> {
  return invoke("poll_phone_scan", { sessionId });
}

export function cancelPhoneScan(sessionId: string): Promise<void> {
  return invoke("cancel_phone_scan", { sessionId });
}

export function scanRegistrationFile(): Promise<ExtractedRegistration | null> {
  return invoke("scan_registration_file");
}

/** Macht aus einem unbekannten Fehler einen anzeigbaren ApiError. */
export function toApiError(err: unknown): ApiError {
  if (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    "message" in err &&
    typeof (err as { message: unknown }).message === "string"
  ) {
    return err as ApiError;
  }
  return { code: "database", message: "Speichern fehlgeschlagen" };
}
