import { mockIPC } from "@tauri-apps/api/mocks";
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
  GooglePreviewEvent,
  GoogleStatus,
  HiddenEntry,
  Payment,
  ScanPollStatus,
  ScannerStatus,
  SecretHistoryEntry,
  UiPreferences,
  Vehicle,
  VehicleColumnId,
  VehicleHistory,
} from "../types";
import { VEHICLE_COLUMN_IDS } from "../types";
import type { InvoiceSettings } from "../types";
import { createFakeInvoices } from "./fakeInvoices";
import type { FakeInvoices } from "./fakeInvoices";

/**
 * In-Memory-Nachbildung des Rust-Backends für Frontend-Tests.
 * Sie bildet insbesondere die Session-Grenze des Secret-Bereichs, unveränderliche
 * Historien, persistente UI-Präferenzen und Backup-Restores ab.
 */

export interface VehicleSeed {
  customerName: string;
  vehicleName?: string;
  licensePlate?: string;
  note?: string;
  appointmentAt?: string | null;
  tuvRequired?: boolean;
  partsOrdered?: boolean;
  partsArrived?: boolean;
  isDone?: boolean;
}

export interface PaymentSeed {
  vehicleId?: string;
  customerName: string;
  amountCents: number;
  note?: string;
}

export interface HiddenSeed {
  name: string;
  amountCents: number;
  note?: string;
}

export interface CustomerVehicleSeed {
  vehicleName?: string;
  licensePlate?: string;
  vin?: string;
  firstRegistration?: string;
  note?: string;
}

export interface CustomerSeed {
  name: string;
  extra?: string;
  street?: string;
  zip?: string;
  city?: string;
  phone?: string;
  email?: string;
  note?: string;
  vehicles?: CustomerVehicleSeed[];
}

interface Snapshot {
  createdAt: string;
  vehicles: Vehicle[];
  vehicleHistory: VehicleHistory[];
  payments: Payment[];
  customers: Customer[];
  customerVehicles: CustomerVehicle[];
  hiddenEntries: HiddenEntry[];
  secretHistory: SecretHistoryEntry[];
  preferences: UiPreferences;
  /** Rechnungen samt Einstellungen und Nummernkreis. */
  invoices: unknown;
}

const SECOND_DIR_UNREACHABLE =
  "Der zweite Sicherungsordner ist nicht erreichbar. Ist der USB-Stick eingesteckt oder das Netzlaufwerk verbunden?";

/** Zustand der Datensicherung im Fake; Tests stellen ihn vor dem Rendern ein. */
export interface FakeBackupConfig {
  /** Zweiter Speicherort; `null`, solange keiner eingerichtet ist. */
  secondDir: string | null;
  /** false: Der zweite Ordner ist nicht erreichbar (USB-Stick nicht eingesteckt). */
  reachable: boolean;
  /** Ordner, den der Ordner-Dialog beim nächsten Mal liefert. */
  nextDir: string;
  localLastAt: number | null;
  secondLastAt: number | null;
}

const GOOGLE_RECONNECT =
  "Die Verbindung zu Google ist abgelaufen oder wurde widerrufen. Bitte neu verbinden.";

/** Zustand der Verbindung zu Google Kalender im Fake; Tests stellen ihn vor dem Rendern ein. */
export interface FakeGoogleConfig {
  /** Enthält die Version eine Google-Zugangs-ID? */
  configured: boolean;
  /** Das verbundene Konto; `null`: nicht verbunden. */
  email: string | null;
  content: GoogleContent;
  /** Sekunden seit 1970. */
  lastSyncAt: number | null;
  lastSyncCount: number | null;
  lastError: string | null;
  needsReconnect: boolean;
  /** Meldung, die jeder Abgleich in den Stand schreibt (etwa ohne Netz); `null`: gelingt. */
  syncError: string | null;
  /** Fehler beim Löschen des Kalenders bei Google (Trennen); `null`: gelingt. */
  disconnectError: ApiError | null;
  /** Adresse der laufenden Anmeldung. */
  pendingUrl: string | null;
  /** Wurde der Kalender „Werkstatt Motion“ bei Google gelöscht? */
  calendarDeleted: boolean;
}

export interface FakeScannerConfig {
  apiKeyConfigured: boolean;
  endpoint: string;
  /** Fortschrittsfolge, die `poll_phone_scan` nacheinander zurückliefert. */
  pollQueue: ScanPollStatus[];
  /** Ergebnis für `scan_registration_file`; `null` simuliert einen abgebrochenen Dialog. */
  fileResult: ExtractedRegistration | null;
  /** Gestartete und abgebrochene Handy-Sitzungen (für Assertions). */
  cancelledSessions: string[];
}

export interface FakeBackend {
  vehicles: Vehicle[];
  vehicleHistory: VehicleHistory[];
  payments: Payment[];
  customers: Customer[];
  customerVehicles: CustomerVehicle[];
  /** Im Fake Klartext; die echte Verschlüsselung wird in Rust getestet. */
  hiddenEntries: HiddenEntry[];
  secretHistory: SecretHistoryEntry[];
  preferences: UiPreferences;
  backups: Snapshot[];
  dailyBackups: Snapshot[];
  backupConfig: FakeBackupConfig;
  calls: string[];
  callPayloads: Array<{ cmd: string; payload: Record<string, unknown> }>;
  activeSessionTokens: Set<string>;
  planFailure: (cmd: string, error?: ApiError) => void;
  planCancel: (
    cmd:
      | "create_backup"
      | "prepare_restore"
      | "choose_second_backup_dir"
      | "backup_now"
      | "save_invoice_pdf"
      | "choose_invoice_logo"
      | "choose_invoice_export_dir",
  ) => void;
  /** Rechnungen: Liste, Einstellungen, gemerkte Leistungen und Dateien. */
  invoices: FakeInvoices;
  /**
   * Hält den nächsten `create_daily_backup` an, als hinge das Laufwerk; die
   * zurückgegebene Funktion gibt ihn wieder frei.
   */
  holdDailyBackup: () => () => void;
  google: FakeGoogleConfig;
  scanner: FakeScannerConfig;
  /**
   * Beendet die wartende Anmeldung bei Google, als käme der Browser zurück: verbunden
   * (Standardkonto „kollege@gmail.com“) oder mit dem übergebenen Fehler.
   */
  finishGoogleConnect: (result?: { email?: string } | ApiError) => void;
}

function validationError(field: string, message: string): ApiError {
  return { code: "validation", message, field };
}

function notFound(message: string): ApiError {
  return { code: "not_found", message };
}

function normalizeLicensePlate(input: string): string {
  return input.split(/\s+/).filter(Boolean).join(" ").toUpperCase();
}

function validateVehicleText(customerName: string, vehicleName: string, licensePlate: string) {
  if (customerName.trim() === "") {
    throw validationError("customerName", "Kunde darf nicht leer sein");
  }
  if (vehicleName.trim() === "" && licensePlate.trim() === "") {
    throw validationError("vehicleName", "Fahrzeug oder Kennzeichen angeben");
  }
}

function validateAppointmentAt(input: unknown): asserts input is string | null {
  if (input === null) return;
  if (typeof input !== "string") {
    throw validationError(
      "appointmentAt",
      "Termin muss das Format YYYY-MM-DD oder YYYY-MM-DDTHH:mm haben",
    );
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/.exec(input);
  if (match === null) {
    throw validationError(
      "appointmentAt",
      "Termin muss das Format YYYY-MM-DD oder YYYY-MM-DDTHH:mm haben",
    );
  }
  const [, yearText, monthText, dayText, hourText, minuteText] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = hourText === undefined ? null : Number(hourText);
  const minute = minuteText === undefined ? null : Number(minuteText);
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [
    0,
    31,
    leapYear ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ][month] ?? 0;
  if (
    year === 0 ||
    day === 0 ||
    day > daysInMonth ||
    (hour !== null && hour > 23) ||
    (minute !== null && minute > 59)
  ) {
    throw validationError(
      "appointmentAt",
      "Termin enthält kein gültiges Datum oder keine gültige Uhrzeit",
    );
  }
}

function validatePaymentValues(customerName: string, amountCents: number) {
  if (customerName.trim() === "") {
    throw validationError("customerName", "Kunde darf nicht leer sein");
  }
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    throw validationError("amountCents", "Betrag muss größer als 0 sein");
  }
}

function validateHiddenValues(name: string, amountCents: number) {
  if (name.trim() === "") {
    throw validationError("name", "Bezeichnung darf nicht leer sein");
  }
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    throw validationError("amountCents", "Betrag muss größer als 0 sein");
  }
}

function normalizeColumnOrder(input: readonly string[]): VehicleColumnId[] {
  const known = new Set<string>();
  const normalized: VehicleColumnId[] = [];
  for (const id of input) {
    if ((VEHICLE_COLUMN_IDS as readonly string[]).includes(id) && !known.has(id)) {
      known.add(id);
      normalized.push(id as VehicleColumnId);
    }
  }
  if (normalized.length === 0) return [...VEHICLE_COLUMN_IDS];
  for (const id of VEHICLE_COLUMN_IDS) {
    if (!known.has(id)) {
      if (id === "appointmentAt") normalized.unshift(id);
      else normalized.push(id);
    }
  }
  return normalized;
}

function normalizeHiddenColumns(
  input: readonly string[],
  columnOrder: readonly VehicleColumnId[],
): VehicleColumnId[] {
  const hidden = input.filter(
    (id, index, items): id is VehicleColumnId =>
      (VEHICLE_COLUMN_IDS as readonly string[]).includes(id) && items.indexOf(id) === index,
  );
  return hidden.length === VEHICLE_COLUMN_IDS.length
    ? hidden.filter((id) => id !== columnOrder[0])
    : hidden;
}

export function installFakeBackend(seed?: {
  vehicles?: VehicleSeed[];
  payments?: PaymentSeed[];
  customers?: CustomerSeed[];
  hidden?: HiddenSeed[];
  hiddenError?: ApiError;
  uiPreferences?: Partial<UiPreferences>;
  /** Betriebsangaben für Rechnungen; ohne sie lässt sich keine Rechnung stellen. */
  invoiceSettings?: Partial<InvoiceSettings>;
}): FakeBackend {
  let idCounter = 0;
  let clock = 0;
  let sessionCounter = 0;
  let scanSessionCounter = 0;
  const nextId = (prefix: string) => `${prefix}-${++idCounter}`;
  const nextTimestamp = () => new Date(1700000000000 + ++clock * 1000).toISOString();

  const scanner: FakeScannerConfig = {
    apiKeyConfigured: false,
    endpoint: "https://api.eu.mistral.ai",
    pollQueue: [],
    fileResult: null,
    cancelledSessions: [],
  };
  let activeScanSessionId: string | null = null;
  const scannerStatus = (): ScannerStatus => ({
    apiKeyConfigured: scanner.apiKeyConfigured,
    endpoint: scanner.endpoint,
  });

  const vehicles: Vehicle[] = (seed?.vehicles ?? []).map((entry, index) => {
    const timestamp = nextTimestamp();
    return {
      id: nextId("v"),
      customerName: entry.customerName,
      vehicleName: entry.vehicleName ?? "",
      licensePlate: entry.licensePlate ?? "",
      note: entry.note ?? "",
      appointmentAt: entry.appointmentAt ?? null,
      tuvRequired: entry.tuvRequired ?? false,
      partsOrdered: entry.partsOrdered ?? false,
      partsArrived: entry.partsArrived ?? false,
      isDone: entry.isDone ?? false,
      position: index,
      createdAt: timestamp,
      updatedAt: timestamp,
      archivedAt: null,
    };
  });

  const vehicleHistory: VehicleHistory[] = [];
  for (const vehicle of vehicles) {
    if (vehicle.isDone) {
      vehicleHistory.push({
        id: nextId("vh"),
        sourceVehicleId: vehicle.id,
        customerName: vehicle.customerName,
        vehicleName: vehicle.vehicleName,
        licensePlate: vehicle.licensePlate,
        note: vehicle.note,
        tuvRequired: vehicle.tuvRequired,
        partsOrdered: vehicle.partsOrdered,
        partsArrived: vehicle.partsArrived,
        isDone: true,
        completedAt: vehicle.updatedAt,
        archivedAt: vehicle.archivedAt,
        vehicleCreatedAt: vehicle.createdAt,
        snapshotCreatedAt: vehicle.updatedAt,
      });
    }
  }

  const payments: Payment[] = (seed?.payments ?? []).map((entry) => {
    const timestamp = nextTimestamp();
    const vehicle =
      vehicles.find((item) => item.id === entry.vehicleId) ??
      vehicles.find(
        (item) =>
          item.customerName.trim().toLocaleLowerCase("de-DE") ===
          entry.customerName.trim().toLocaleLowerCase("de-DE"),
      );
    return {
      id: nextId("p"),
      vehicleId: vehicle?.id ?? null,
      customerName: entry.customerName,
      vehicleName: vehicle?.vehicleName ?? "",
      licensePlate: vehicle?.licensePlate ?? "",
      amountCents: entry.amountCents,
      note: entry.note ?? "",
      createdAt: timestamp,
      updatedAt: timestamp,
      paidAt: null,
      archivedAt: null,
      invoiceId: null,
      invoiceNumber: null,
    };
  });
  const hiddenEntries: HiddenEntry[] = (seed?.hidden ?? []).map((entry) => {
    const timestamp = nextTimestamp();
    return {
      id: nextId("h"),
      name: entry.name,
      amountCents: entry.amountCents,
      note: entry.note ?? "",
      createdAt: timestamp,
      updatedAt: timestamp,
      archivedAt: null,
    };
  });
  const customers: Customer[] = [];
  const customerVehicles: CustomerVehicle[] = [];
  const mergedCustomerInto = new Map<string, string>();
  for (const entry of seed?.customers ?? []) {
    const timestamp = nextTimestamp();
    const customer: Customer = {
      id: nextId("c"),
      name: entry.name.trim(),
      extra: entry.extra ?? "",
      street: entry.street ?? "",
      zip: entry.zip ?? "",
      city: entry.city ?? "",
      phone: entry.phone ?? "",
      email: entry.email ?? "",
      note: entry.note ?? "",
      createdAt: timestamp,
      updatedAt: timestamp,
      archivedAt: null,
    };
    customers.push(customer);
    for (const vehicle of entry.vehicles ?? []) {
      const vt = nextTimestamp();
      customerVehicles.push({
        id: nextId("cv"),
        customerId: customer.id,
        vehicleName: (vehicle.vehicleName ?? "").trim(),
        licensePlate: normalizeLicensePlate(vehicle.licensePlate ?? ""),
        vin: (vehicle.vin ?? "").replace(/\s+/g, "").toUpperCase(),
        firstRegistration: (vehicle.firstRegistration ?? "").trim(),
        note: (vehicle.note ?? "").trim(),
        createdAt: vt,
        updatedAt: vt,
        archivedAt: null,
      });
    }
  }
  // Bestehende Werkstatt-Fahrzeuge bekannter Kunden wie in der Migration übernehmen.
  for (const v of vehicles) {
    const owner = customers.find(
      (c) => c.name.toLocaleLowerCase("de-DE") === v.customerName.trim().toLocaleLowerCase("de-DE"),
    );
    if (!owner) continue;
    const exists = customerVehicles.some(
      (cv) =>
        cv.customerId === owner.id &&
        cv.licensePlate.toUpperCase() === v.licensePlate.toUpperCase() &&
        cv.vehicleName.toLocaleLowerCase("de-DE") === v.vehicleName.toLocaleLowerCase("de-DE"),
    );
    if (!exists) {
      const vt = nextTimestamp();
      customerVehicles.push({
        id: nextId("cv"),
        customerId: owner.id,
        vehicleName: v.vehicleName,
        licensePlate: v.licensePlate,
        vin: "",
        firstRegistration: "",
        note: "",
        createdAt: vt,
        updatedAt: vt,
        archivedAt: null,
      });
    }
  }
  const secretHistory: SecretHistoryEntry[] = [];

  const preferences: UiPreferences = {
    paymentsPanelCollapsed: seed?.uiPreferences?.paymentsPanelCollapsed ?? false,
    paymentsPanelHeight: seed?.uiPreferences?.paymentsPanelHeight ?? 240,
    vehicleColumnOrder: normalizeColumnOrder(seed?.uiPreferences?.vehicleColumnOrder ?? []),
    vehicleHiddenColumns: normalizeHiddenColumns(
      seed?.uiPreferences?.vehicleHiddenColumns ?? [],
      normalizeColumnOrder(seed?.uiPreferences?.vehicleColumnOrder ?? []),
    ),
  };

  const backups: Snapshot[] = [];
  const dailyBackups: Snapshot[] = [];
  const backupConfig: FakeBackupConfig = {
    secondDir: null,
    reachable: true,
    nextDir: "/media/usb/Sicherung",
    localLastAt: null,
    secondLastAt: null,
  };
  let secondHasToday = false;
  let stagedRestore: Snapshot | null = null;
  const calls: string[] = [];
  const callPayloads: Array<{ cmd: string; payload: Record<string, unknown> }> = [];
  const failures = new Map<string, ApiError>();
  const cancels = new Set<string>();
  const invoices = createFakeInvoices({
    vehicles,
    payments,
    customers,
    customerVehicles,
    nextId,
    nextTimestamp,
    takeCancel: (cmd) => cancels.delete(cmd),
    settings: seed?.invoiceSettings,
  });
  let dailyBackupHold: Promise<void> | null = null;
  const activeSessionTokens = new Set<string>();

  const google: FakeGoogleConfig = {
    configured: true,
    email: null,
    content: "short",
    lastSyncAt: null,
    lastSyncCount: null,
    lastError: null,
    needsReconnect: false,
    syncError: null,
    disconnectError: null,
    pendingUrl: null,
    calendarDeleted: false,
  };
  let pendingGoogleConnect: {
    resolve: (status: GoogleStatus) => void;
    reject: (error: ApiError) => void;
  } | null = null;

  /** Wie im Rust-Backend: 1 Stunde, ohne Uhrzeit ganztägig, knapp nur das Fahrzeug. */
  function googleEvents(): GooglePreviewEvent[] {
    return vehicles
      .filter((vehicle) => vehicle.archivedAt === null && vehicle.appointmentAt !== null)
      .slice()
      .sort((left, right) =>
        (left.appointmentAt as string).localeCompare(right.appointmentAt as string),
      )
      .map((vehicle) => {
        const at = vehicle.appointmentAt as string;
        const time = at.length > 10 ? at.slice(11, 16) : null;
        const endTime =
          time === null
            ? null
            : `${String((Number(time.slice(0, 2)) + 1) % 24).padStart(2, "0")}${time.slice(2)}`;
        const car = vehicle.vehicleName.trim();
        let title = car;
        if (google.content === "full") {
          title = [vehicle.customerName.trim(), car].filter(Boolean).join(" – ");
          const plate = vehicle.licensePlate.trim();
          if (plate !== "") title = title === "" ? plate : `${title} · ${plate}`;
        }
        return { date: at.slice(0, 10), time, endTime, title: title || "Werkstatttermin" };
      });
  }

  function googleStatus(): GoogleStatus {
    return {
      configured: google.configured,
      connected: google.email !== null,
      email: google.email,
      content: google.content,
      lastSyncAt: google.lastSyncAt,
      lastSyncCount: google.lastSyncCount,
      lastError: google.lastError,
      needsReconnect: google.needsReconnect,
      events: googleEvents(),
    };
  }

  function googleSync() {
    if (!google.configured || google.email === null) return;
    if (google.needsReconnect) {
      google.lastError = GOOGLE_RECONNECT;
      return;
    }
    if (google.syncError !== null) {
      google.lastError = google.syncError;
      return;
    }
    google.lastSyncAt = Math.floor(Date.now() / 1000);
    google.lastSyncCount = googleEvents().length;
    google.lastError = null;
  }

  function requireHiddenAccess() {
    if (seed?.hiddenError) throw seed.hiddenError;
  }

  function backupStatus() {
    const { secondDir, reachable } = backupConfig;
    return {
      localDir: "/data/backups",
      localLastAt: backupConfig.localLastAt,
      retentionDays: 14,
      secondDir,
      secondLastAt: secondDir !== null && reachable ? backupConfig.secondLastAt : null,
      secondError: secondDir !== null && !reachable ? SECOND_DIR_UNREACHABLE : null,
    };
  }

  function mirrorToSecondDir() {
    const { secondDir, reachable } = backupConfig;
    if (secondDir === null) return null;
    if (!reachable) return { created: false, path: null, error: SECOND_DIR_UNREACHABLE };
    const created = !secondHasToday;
    if (created) {
      secondHasToday = true;
      backupConfig.secondLastAt = Date.now();
    }
    return { created, path: `${secondDir}/taeglich-heute.werkstattbackup`, error: null };
  }

  function requireSession(args: Record<string, unknown>): string {
    const token = typeof args.sessionToken === "string" ? args.sessionToken : "";
    if (token === "" || !activeSessionTokens.has(token)) {
      throw validationError("sessionToken", "Secret-Sitzung ist ungültig oder beendet");
    }
    return token;
  }

  function findVehicle(id: string): Vehicle {
    const vehicle = vehicles.find((entry) => entry.id === id);
    if (!vehicle) throw notFound("Fahrzeug nicht gefunden");
    return vehicle;
  }

  function findPayment(id: string): Payment {
    const payment = payments.find((entry) => entry.id === id);
    if (!payment) throw notFound("Zahlung nicht gefunden");
    return payment;
  }

  function findHiddenEntry(id: string): HiddenEntry {
    const entry = hiddenEntries.find((item) => item.id === id);
    if (!entry) throw notFound("Eintrag nicht gefunden");
    return entry;
  }

  function listVehicles(): Vehicle[] {
    return vehicles
      .filter((entry) => entry.archivedAt === null)
      .sort((a, b) => a.position - b.position || a.createdAt.localeCompare(b.createdAt))
      .map((entry) => ({ ...entry }));
  }

  function listOpenPayments(): Payment[] {
    return payments
      .filter((entry) => entry.paidAt === null && entry.archivedAt === null)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((entry) => ({ ...entry }));
  }

  function listPaidPayments(): Payment[] {
    return payments
      .filter((entry) => entry.paidAt !== null && entry.archivedAt === null)
      .sort((a, b) => (b.paidAt ?? "").localeCompare(a.paidAt ?? ""))
      .map((entry) => ({ ...entry }));
  }

  function listHiddenEntries(): HiddenEntry[] {
    return hiddenEntries
      .filter((entry) => entry.archivedAt === null)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((entry) => ({ ...entry }));
  }

  function ensureVehicleHistory(vehicle: Vehicle, completedAt: string): VehicleHistory {
    const existing = vehicleHistory.find((item) => item.sourceVehicleId === vehicle.id);
    if (existing) return existing;
    const snapshot: VehicleHistory = {
      id: nextId("vh"),
      sourceVehicleId: vehicle.id,
      customerName: vehicle.customerName,
      vehicleName: vehicle.vehicleName,
      licensePlate: vehicle.licensePlate,
      note: vehicle.note,
      tuvRequired: vehicle.tuvRequired,
      partsOrdered: vehicle.partsOrdered,
      partsArrived: vehicle.partsArrived,
      isDone: vehicle.isDone,
      completedAt,
      archivedAt: vehicle.archivedAt,
      vehicleCreatedAt: vehicle.createdAt,
      snapshotCreatedAt: completedAt,
    };
    vehicleHistory.push(snapshot);
    return snapshot;
  }

  function ensureSecretHistory(entry: HiddenEntry, archivedAt: string): SecretHistoryEntry {
    const existing = secretHistory.find((item) => item.sourceHiddenEntryId === entry.id);
    if (existing) return existing;
    const snapshot: SecretHistoryEntry = {
      id: nextId("sh"),
      sourceHiddenEntryId: entry.id,
      name: entry.name,
      amountCents: entry.amountCents,
      note: entry.note,
      completedOrArchivedAt: archivedAt,
      completedAt: archivedAt,
      createdAt: archivedAt,
    };
    secretHistory.push(snapshot);
    return snapshot;
  }

  function mergedAliasKeys(): Set<string> {
    const activeNames = new Set(
      customers.filter((c) => c.archivedAt === null).map((c) => customerKey(c.name)),
    );
    const aliases = new Set<string>();
    for (const [sourceId] of mergedCustomerInto) {
      const entry = customers.find((c) => c.id === sourceId);
      if (!entry) continue;
      const key = customerKey(entry.name);
      if (key !== "" && !activeNames.has(key)) aliases.add(key);
    }
    return aliases;
  }

  function nameKeysForCustomer(customer: Customer): Set<string> {
    const keys = new Set<string>([customerKey(customer.name)]);
    for (const [sourceId, targetId] of mergedCustomerInto) {
      if (targetId !== customer.id) continue;
      const source = customers.find((c) => c.id === sourceId);
      if (source) keys.add(customerKey(source.name));
    }
    return keys;
  }

  function ensureCustomerWithVehicle(
    customerName: string,
    vehicleName: string,
    licensePlate: string,
    timestamp: string,
  ) {
    const trimmed = customerName.trim();
    if (trimmed === "") return;
    let owner = customers.find(
      (c) => c.archivedAt === null && customerKey(c.name) === customerKey(trimmed),
    );
    if (!owner) {
      owner = {
        id: nextId("c"),
        name: trimmed,
        extra: "",
        street: "",
        zip: "",
        city: "",
        phone: "",
        email: "",
        note: "",
        createdAt: timestamp,
        updatedAt: timestamp,
        archivedAt: null,
      };
      customers.push(owner);
    }
    const vName = vehicleName.trim();
    const vPlate = normalizeLicensePlate(licensePlate);
    if (vName === "" && vPlate === "") return;
    const matched = customerVehicles.find((cv) => {
      if (cv.customerId !== owner.id || cv.archivedAt !== null) return false;
      if (vPlate !== "" && cv.licensePlate !== "") {
        return cv.licensePlate.toUpperCase() === vPlate.toUpperCase();
      }
      return (
        vName !== "" &&
        cv.vehicleName.toLocaleLowerCase("de-DE") === vName.toLocaleLowerCase("de-DE") &&
        cv.licensePlate.toUpperCase() === vPlate.toUpperCase()
      );
    });
    if (matched) {
      if (matched.vehicleName === "" && vName !== "") {
        matched.vehicleName = vName;
        matched.updatedAt = timestamp;
      }
      return;
    }
    customerVehicles.push({
      id: nextId("cv"),
      customerId: owner.id,
      vehicleName: vName,
      licensePlate: vPlate,
      vin: "",
      firstRegistration: "",
      note: "",
      createdAt: timestamp,
      updatedAt: timestamp,
      archivedAt: null,
    });
  }

  function mergeNotes(primary: string, secondary: string): string {
    const p = primary.trim();
    const s = secondary.trim();
    if (p === "") return s;
    if (s === "" || p.toLocaleLowerCase("de-DE") === s.toLocaleLowerCase("de-DE")) return primary;
    return `${primary}\n\n${secondary}`;
  }

  function listSuggestions(): CustomerSuggestion[] {
    const aliases = mergedAliasKeys();
    const candidates: CustomerSuggestion[] = [
      ...vehicles
        .filter((vehicle) => vehicle.customerName.trim() !== "")
        .map((vehicle) => ({
          id: vehicle.id,
          customerName: vehicle.customerName.trim(),
          vehicleName: vehicle.vehicleName.trim() || null,
          licensePlate: vehicle.licensePlate.trim() || null,
          lastUsedAt: vehicle.archivedAt ?? vehicle.updatedAt ?? vehicle.createdAt,
        })),
      ...vehicleHistory
        .filter((history) => history.customerName.trim() !== "")
        .map((history) => ({
          id: history.sourceVehicleId,
          customerName: history.customerName.trim(),
          vehicleName: history.vehicleName.trim() || null,
          licensePlate: history.licensePlate.trim() || null,
          lastUsedAt: history.completedAt,
        })),
    ].filter((entry) => !aliases.has(customerKey(entry.customerName)));
    const merged = new Map<string, CustomerSuggestion>();
    for (const candidate of candidates) {
      const key = candidate.id;
      const current = merged.get(key);
      if (
        !current ||
        candidate.lastUsedAt > current.lastUsedAt ||
        (candidate.lastUsedAt === current.lastUsedAt && candidate.id > current.id)
      ) {
        merged.set(key, candidate);
      }
    }
    const seenCustomers = new Set<string>();
    const seenCustomerVehicles = new Set<string>();
    for (const entry of merged.values()) {
      const cname = entry.customerName.toLocaleLowerCase("de-DE");
      seenCustomers.add(cname);
      seenCustomerVehicles.add(
        `${cname}|${(entry.licensePlate ?? "").trim().toLowerCase()}|${(entry.vehicleName ?? "").trim().toLowerCase()}`,
      );
    }
    const result = [...merged.values()];
    for (const cv of customerVehicles) {
      if (cv.archivedAt !== null) continue;
      const owner = customers.find((c) => c.id === cv.customerId && c.archivedAt === null);
      if (!owner || owner.name.trim() === "") continue;
      const cname = owner.name.trim().toLocaleLowerCase("de-DE");
      seenCustomers.add(cname);
      const key = `${cname}|${cv.licensePlate.trim().toLowerCase()}|${cv.vehicleName.trim().toLowerCase()}`;
      if (seenCustomerVehicles.has(key)) continue;
      seenCustomerVehicles.add(key);
      result.push({
        id: `kfz:${cv.id}`,
        customerName: owner.name.trim(),
        vehicleName: cv.vehicleName || null,
        licensePlate: cv.licensePlate || null,
        lastUsedAt: cv.updatedAt,
      });
    }
    for (const customer of customers) {
      if (customer.archivedAt !== null || customer.name.trim() === "") continue;
      const key = customer.name.trim().toLocaleLowerCase("de-DE");
      if (seenCustomers.has(key)) continue;
      seenCustomers.add(key);
      result.push({
        id: `kunde:${customer.id}`,
        customerName: customer.name.trim(),
        vehicleName: null,
        licensePlate: null,
        lastUsedAt: customer.updatedAt,
      });
    }
    return result
      .sort(
        (a, b) =>
          b.lastUsedAt.localeCompare(a.lastUsedAt) ||
          a.customerName.localeCompare(b.customerName, "de-DE") ||
          a.id.localeCompare(b.id),
      )
      .map((item) => ({ ...item }));
  }

  function customerKey(name: string): string {
    return name.trim().toLocaleLowerCase("de-DE");
  }

  function findCustomer(id: string, includeArchived = false): Customer {
    const customer = customers.find((entry) => entry.id === id);
    if (!customer || (!includeArchived && customer.archivedAt !== null)) {
      throw notFound("Kunde nicht gefunden");
    }
    return customer;
  }

  function checkDuplicateCustomerName(name: string, excludeId?: string) {
    const key = customerKey(name);
    if (
      customers.some(
        (entry) =>
          entry.archivedAt === null &&
          entry.id !== excludeId &&
          customerKey(entry.name) === key,
      )
    ) {
      throw validationError("name", "Ein Kunde mit diesem Namen ist bereits im Verzeichnis");
    }
  }

  function findCustomerVehicle(id: string, includeArchived = false): CustomerVehicle {
    const vehicle = customerVehicles.find((entry) => entry.id === id);
    if (!vehicle || (!includeArchived && vehicle.archivedAt !== null)) {
      throw notFound("Fahrzeug nicht gefunden");
    }
    return vehicle;
  }

  function listCustomerSummaries(): CustomerSummary[] {
    const invoiceList = (invoices.handle("list_invoices", {})?.result ?? []) as Array<{
      customerName: string;
    }>;
    return customers
      .filter((entry) => entry.archivedAt === null)
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name, "de-DE") || a.id.localeCompare(b.id))
      .map((customer) => {
        const keys = nameKeysForCustomer(customer);
        const vehicleCount = customerVehicles.filter(
          (entry) => entry.customerId === customer.id && entry.archivedAt === null,
        ).length;
        const invoiceCount = invoiceList.filter((inv) => keys.has(customerKey(inv.customerName))).length;
        const openCents = payments
          .filter(
            (p) => p.paidAt === null && p.archivedAt === null && keys.has(customerKey(p.customerName)),
          )
          .reduce((sum, p) => sum + p.amountCents, 0);
        return {
          ...customer,
          vehicleCount,
          invoiceCount,
          openCents,
        };
      });
  }

  function getCustomerDetail(id: string): CustomerDetail {
    const customer = findCustomer(id);
    const keys = nameKeysForCustomer(customer);
    const ownedVehicles = customerVehicles
      .filter((entry) => entry.customerId === customer.id && entry.archivedAt === null)
      .slice()
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((entry) => ({ ...entry }));
    const invoiceList = (invoices.handle("list_invoices", {})?.result ?? []) as CustomerDetail["invoices"];
    const reportList = (invoices.handle("list_vehicle_reports", {})?.result ?? []) as CustomerDetail["reports"];
    return {
      customer: { ...customer },
      vehicles: ownedVehicles,
      invoices: invoiceList.filter((inv) => keys.has(customerKey(inv.customerName))),
      reports: reportList.filter((rep) => keys.has(customerKey(rep.customerName))),
      openPayments: listOpenPayments().filter((p) => keys.has(customerKey(p.customerName))),
    };
  }

  function cloneSnapshot(snapshot: Snapshot): Snapshot {
    return {
      createdAt: snapshot.createdAt,
      vehicles: snapshot.vehicles.map((item) => ({ ...item })),
      vehicleHistory: snapshot.vehicleHistory.map((item) => ({ ...item })),
      payments: snapshot.payments.map((item) => ({ ...item })),
      customers: snapshot.customers.map((item) => ({ ...item })),
      customerVehicles: snapshot.customerVehicles.map((item) => ({ ...item })),
      hiddenEntries: snapshot.hiddenEntries.map((item) => ({ ...item })),
      secretHistory: snapshot.secretHistory.map((item) => ({ ...item })),
      preferences: {
        paymentsPanelCollapsed: snapshot.preferences.paymentsPanelCollapsed,
        paymentsPanelHeight: snapshot.preferences.paymentsPanelHeight,
        vehicleColumnOrder: [...snapshot.preferences.vehicleColumnOrder],
        vehicleHiddenColumns: [...snapshot.preferences.vehicleHiddenColumns],
      },
      invoices: JSON.parse(JSON.stringify(snapshot.invoices)) as unknown,
    };
  }

  function takeSnapshot(): Snapshot {
    return cloneSnapshot({
      createdAt: nextTimestamp(),
      vehicles,
      vehicleHistory,
      payments,
      customers,
      customerVehicles,
      hiddenEntries,
      secretHistory,
      preferences,
      invoices: invoices.snapshot(),
    });
  }

  function applySnapshot(snapshot: Snapshot) {
    const copy = cloneSnapshot(snapshot);
    vehicles.splice(0, vehicles.length, ...copy.vehicles);
    vehicleHistory.splice(0, vehicleHistory.length, ...copy.vehicleHistory);
    payments.splice(0, payments.length, ...copy.payments);
    customers.splice(0, customers.length, ...copy.customers);
    customerVehicles.splice(0, customerVehicles.length, ...copy.customerVehicles);
    hiddenEntries.splice(0, hiddenEntries.length, ...copy.hiddenEntries);
    secretHistory.splice(0, secretHistory.length, ...copy.secretHistory);
    preferences.paymentsPanelCollapsed = copy.preferences.paymentsPanelCollapsed;
    preferences.paymentsPanelHeight = copy.preferences.paymentsPanelHeight;
    preferences.vehicleColumnOrder = copy.preferences.vehicleColumnOrder;
    preferences.vehicleHiddenColumns = copy.preferences.vehicleHiddenColumns;
    invoices.restore(copy.invoices);
  }

  mockIPC((cmd, payload) => {
    calls.push(cmd);
    const args = (payload ?? {}) as Record<string, unknown>;
    callPayloads.push({ cmd, payload: { ...args } });
    const planned = failures.get(cmd);
    if (planned) {
      failures.delete(cmd);
      throw planned;
    }

    switch (cmd) {
      case "list_vehicles":
        return listVehicles();
      case "create_vehicle": {
        const input = args.input as Record<string, unknown>;
        const customerName = String(input.customerName ?? "").trim();
        const vehicleName = String(input.vehicleName ?? "").trim();
        const licensePlate = normalizeLicensePlate(String(input.licensePlate ?? ""));
        const note = String(input.note ?? "").trim();
        const appointmentAt = input.appointmentAt ?? null;
        validateVehicleText(customerName, vehicleName, licensePlate);
        validateAppointmentAt(appointmentAt);
        const timestamp = nextTimestamp();
        const vehicle: Vehicle = {
          id: nextId("v"),
          customerName,
          vehicleName,
          licensePlate,
          note,
          appointmentAt,
          tuvRequired: Boolean(input.tuvRequired),
          partsOrdered: Boolean(input.partsOrdered),
          partsArrived: Boolean(input.partsArrived),
          isDone: Boolean(input.isDone),
          position: Math.max(-1, ...vehicles.map((entry) => entry.position)) + 1,
          createdAt: timestamp,
          updatedAt: timestamp,
          archivedAt: null,
        };
        vehicles.push(vehicle);
        if (vehicle.isDone) ensureVehicleHistory(vehicle, timestamp);
        ensureCustomerWithVehicle(customerName, vehicleName, licensePlate, timestamp);
        return { ...vehicle };
      }
      case "update_vehicle": {
        const vehicle = findVehicle(String(args.id));
        const previousCustomer = vehicle.customerName;
        const previousVehicle = vehicle.vehicleName;
        const previousPlate = vehicle.licensePlate;
        const patch = args.patch as Record<string, string | undefined>;
        const syncCustomer =
          patch.customerName !== undefined ||
          patch.vehicleName !== undefined ||
          patch.licensePlate !== undefined;
        const customerName = (patch.customerName ?? vehicle.customerName).trim();
        const vehicleName = (patch.vehicleName ?? vehicle.vehicleName).trim();
        const licensePlate =
          patch.licensePlate === undefined
            ? vehicle.licensePlate
            : normalizeLicensePlate(patch.licensePlate);
        const note = (patch.note ?? vehicle.note).trim();
        validateVehicleText(customerName, vehicleName, licensePlate);
        const timestamp = nextTimestamp();
        Object.assign(vehicle, {
          customerName,
          vehicleName,
          licensePlate,
          note,
          updatedAt: timestamp,
        });
        if (syncCustomer) {
          const sameCustomer = customerKey(previousCustomer) === customerKey(customerName);
          const owner = sameCustomer
            ? customers.find((c) => c.archivedAt === null && customerKey(c.name) === customerKey(customerName))
            : undefined;
          let updatedInPlace = false;
          if (owner) {
            const oldEntry = customerVehicles.find(
              (cv) =>
                cv.customerId === owner.id &&
                cv.archivedAt === null &&
                cv.vin === "" &&
                cv.firstRegistration === "" &&
                cv.note === "" &&
                cv.vehicleName.toLocaleLowerCase("de-DE") === previousVehicle.toLocaleLowerCase("de-DE") &&
                cv.licensePlate.toUpperCase() === previousPlate.toUpperCase(),
            );
            const otherUsesOld = vehicles.some(
              (v) =>
                v.id !== vehicle.id &&
                v.archivedAt === null &&
                customerKey(v.customerName) === customerKey(previousCustomer) &&
                v.vehicleName.toLocaleLowerCase("de-DE") === previousVehicle.toLocaleLowerCase("de-DE") &&
                v.licensePlate.toUpperCase() === previousPlate.toUpperCase(),
            );
            if (oldEntry && !otherUsesOld) {
              oldEntry.vehicleName = vehicleName;
              oldEntry.licensePlate = licensePlate;
              oldEntry.updatedAt = timestamp;
              updatedInPlace = true;
            }
          }
          if (!updatedInPlace) {
            ensureCustomerWithVehicle(customerName, vehicleName, licensePlate, timestamp);
          }
        }
        return { ...vehicle };
      }
      case "update_vehicle_status": {
        const vehicle = findVehicle(String(args.id));
        const field = String(args.field) as
          | "tuvRequired"
          | "partsOrdered"
          | "partsArrived"
          | "isDone";
        vehicle[field] = Boolean(args.value);
        vehicle.updatedAt = nextTimestamp();
        if (field === "isDone" && vehicle.isDone) ensureVehicleHistory(vehicle, vehicle.updatedAt);
        return { ...vehicle };
      }
      case "update_vehicle_appointment": {
        const vehicle = findVehicle(String(args.id));
        const appointmentAt = args.appointmentAt;
        validateAppointmentAt(appointmentAt);
        vehicle.appointmentAt = appointmentAt;
        vehicle.updatedAt = nextTimestamp();
        return { ...vehicle };
      }
      case "create_vehicle_history_snapshot": {
        const vehicle = findVehicle(String(args.id));
        if (!vehicle.isDone) {
          throw validationError(
            "isDone",
            "Nur abgeschlossene Fahrzeuge können in die Historie übernommen werden",
          );
        }
        return { ...ensureVehicleHistory(vehicle, nextTimestamp()) };
      }
      case "list_completed_vehicle_history":
        return vehicleHistory
          .slice()
          .sort(
            (a, b) =>
              b.completedAt.localeCompare(a.completedAt) ||
              b.snapshotCreatedAt.localeCompare(a.snapshotCreatedAt) ||
              a.id.localeCompare(b.id),
          )
          .map((item) => ({ ...item }));
      case "list_customer_suggestions":
        return listSuggestions();
      case "get_ui_preferences":
        return {
          paymentsPanelCollapsed: preferences.paymentsPanelCollapsed,
          paymentsPanelHeight: preferences.paymentsPanelHeight,
          vehicleColumnOrder: [...preferences.vehicleColumnOrder],
          vehicleHiddenColumns: [...preferences.vehicleHiddenColumns],
        };
      case "update_payments_panel_collapsed":
        preferences.paymentsPanelCollapsed = Boolean(args.collapsed);
        return {
          paymentsPanelCollapsed: preferences.paymentsPanelCollapsed,
          paymentsPanelHeight: preferences.paymentsPanelHeight,
          vehicleColumnOrder: [...preferences.vehicleColumnOrder],
          vehicleHiddenColumns: [...preferences.vehicleHiddenColumns],
        };
      case "update_payments_panel_height":
        preferences.paymentsPanelHeight = Math.min(
          1200,
          Math.max(160, Number(args.height)),
        );
        return {
          paymentsPanelCollapsed: preferences.paymentsPanelCollapsed,
          paymentsPanelHeight: preferences.paymentsPanelHeight,
          vehicleColumnOrder: [...preferences.vehicleColumnOrder],
          vehicleHiddenColumns: [...preferences.vehicleHiddenColumns],
        };
      case "update_vehicle_column_order":
        preferences.vehicleColumnOrder = normalizeColumnOrder(args.columnOrder as string[]);
        return {
          paymentsPanelCollapsed: preferences.paymentsPanelCollapsed,
          paymentsPanelHeight: preferences.paymentsPanelHeight,
          vehicleColumnOrder: [...preferences.vehicleColumnOrder],
          vehicleHiddenColumns: [...preferences.vehicleHiddenColumns],
        };
      case "update_vehicle_hidden_columns":
        preferences.vehicleHiddenColumns = normalizeHiddenColumns(
          args.hiddenColumns as string[],
          preferences.vehicleColumnOrder,
        );
        return {
          paymentsPanelCollapsed: preferences.paymentsPanelCollapsed,
          paymentsPanelHeight: preferences.paymentsPanelHeight,
          vehicleColumnOrder: [...preferences.vehicleColumnOrder],
          vehicleHiddenColumns: [...preferences.vehicleHiddenColumns],
        };
      case "reorder_vehicles": {
        const ids = args.ids as string[];
        ids.forEach((id) => findVehicle(id));
        ids.forEach((id, index) => {
          findVehicle(id).position = index;
        });
        return listVehicles();
      }
      case "archive_vehicle": {
        const vehicle = findVehicle(String(args.id));
        vehicle.archivedAt ??= nextTimestamp();
        vehicle.updatedAt = vehicle.archivedAt;
        const snapshot = ensureVehicleHistory(vehicle, vehicle.archivedAt);
        snapshot.archivedAt ??= vehicle.archivedAt;
        return { ...vehicle };
      }
      case "restore_vehicle": {
        const vehicle = findVehicle(String(args.id));
        const snapshotIndex = vehicleHistory.findIndex(
          (item) => item.sourceVehicleId === vehicle.id && !item.isDone,
        );
        if (snapshotIndex >= 0) vehicleHistory.splice(snapshotIndex, 1);
        vehicle.archivedAt = null;
        vehicle.updatedAt = nextTimestamp();
        return { ...vehicle };
      }
      case "list_open_payments":
        return listOpenPayments();
      case "list_paid_payments":
        return listPaidPayments();
      case "create_payment": {
        const input = args.input as Record<string, unknown>;
        const customerName = String(input.customerName ?? "").trim();
        const amountCents = Number(input.amountCents ?? 0);
        const note = String(input.note ?? "").trim();
        validatePaymentValues(customerName, amountCents);
        const explicitVehicleId =
          typeof input.vehicleId === "string" ? input.vehicleId : undefined;
        const vehicle = explicitVehicleId
          ? findVehicle(explicitVehicleId)
          : vehicles.find(
              (item) =>
                item.customerName.trim().toLocaleLowerCase("de-DE") ===
                customerName.toLocaleLowerCase("de-DE"),
            );
        const timestamp = nextTimestamp();
        const payment: Payment = {
          id: nextId("p"),
          vehicleId: vehicle?.id ?? null,
          customerName,
          vehicleName: vehicle?.vehicleName ?? "",
          licensePlate: vehicle?.licensePlate ?? "",
          amountCents,
          note,
          createdAt: timestamp,
          updatedAt: timestamp,
          paidAt: null,
          archivedAt: null,
          invoiceId: null,
          invoiceNumber: null,
        };
        payments.push(payment);
        return { ...payment };
      }
      case "update_payment": {
        const payment = findPayment(String(args.id));
        const patch = args.patch as Record<string, unknown>;
        // Gehört der Betrag zu einer gestellten Rechnung, lässt sich nur die Notiz ändern.
        if (payment.invoiceNumber !== null) {
          const changesAmount =
            patch.amountCents !== undefined && Number(patch.amountCents) !== payment.amountCents;
          const changesCustomer =
            patch.customerName !== undefined &&
            String(patch.customerName).trim() !== payment.customerName;
          const changesVehicle =
            Object.prototype.hasOwnProperty.call(patch, "vehicleId") &&
            patch.vehicleId !== payment.vehicleId;
          if (changesAmount || changesCustomer || changesVehicle) {
            throw validationError(
              changesAmount ? "amountCents" : "customerName",
              `Gehört zur Rechnung ${payment.invoiceNumber}. Zum Ändern die Rechnung stornieren.`,
            );
          }
          payment.note = String(patch.note ?? payment.note).trim();
          payment.updatedAt = nextTimestamp();
          return { ...payment };
        }
        const customerName = String(patch.customerName ?? payment.customerName).trim();
        const amountCents = Number(patch.amountCents ?? payment.amountCents);
        const note = String(patch.note ?? payment.note).trim();
        validatePaymentValues(customerName, amountCents);
        const requestedVehicleId =
          Object.prototype.hasOwnProperty.call(patch, "vehicleId")
            ? (patch.vehicleId as string | null)
            : undefined;
        const vehicle =
          requestedVehicleId === null
            ? undefined
            : requestedVehicleId
              ? findVehicle(requestedVehicleId)
              : patch.customerName !== undefined
                ? vehicles.find(
                    (item) =>
                      item.customerName.trim().toLocaleLowerCase("de-DE") ===
                      customerName.toLocaleLowerCase("de-DE"),
                  )
                : payment.vehicleId
                  ? findVehicle(payment.vehicleId)
                  : undefined;
        Object.assign(payment, {
          vehicleId: vehicle?.id ?? null,
          customerName,
          vehicleName: vehicle?.vehicleName ?? "",
          licensePlate: vehicle?.licensePlate ?? "",
          amountCents,
          note,
          updatedAt: nextTimestamp(),
        });
        return { ...payment };
      }
      case "mark_payment_paid": {
        const payment = findPayment(String(args.id));
        payment.paidAt = nextTimestamp();
        return { ...payment };
      }
      case "restore_payment": {
        const payment = findPayment(String(args.id));
        payment.paidAt = null;
        return { ...payment };
      }
      case "hidden_status":
        return seed?.hiddenError ? { unlocked: false, error: seed.hiddenError } : { unlocked: true };
      case "begin_secret_session": {
        requireHiddenAccess();
        const token = `secret-session-${++sessionCounter}`;
        activeSessionTokens.add(token);
        return token;
      }
      case "end_secret_session": {
        const token = requireSession(args);
        activeSessionTokens.delete(token);
        return null;
      }
      case "list_hidden_entries":
        requireSession(args);
        requireHiddenAccess();
        return listHiddenEntries();
      case "list_hidden_entry_history":
      case "list_secret_history":
        requireSession(args);
        requireHiddenAccess();
        return secretHistory
          .slice()
          .sort(
            (a, b) =>
              b.completedAt.localeCompare(a.completedAt) ||
              b.createdAt.localeCompare(a.createdAt) ||
              a.id.localeCompare(b.id),
          )
          .map((item) => ({ ...item }));
      case "create_hidden_entry": {
        requireSession(args);
        requireHiddenAccess();
        const input = args.input as Record<string, unknown>;
        const name = String(input.name ?? "").trim();
        const amountCents = Number(input.amountCents ?? 0);
        const note = String(input.note ?? "").trim();
        validateHiddenValues(name, amountCents);
        const timestamp = nextTimestamp();
        const entry: HiddenEntry = {
          id: nextId("h"),
          name,
          amountCents,
          note,
          createdAt: timestamp,
          updatedAt: timestamp,
          archivedAt: null,
        };
        hiddenEntries.push(entry);
        return { ...entry };
      }
      case "update_hidden_entry": {
        requireSession(args);
        requireHiddenAccess();
        const entry = findHiddenEntry(String(args.id));
        const patch = args.patch as Record<string, unknown>;
        const name = String(patch.name ?? entry.name).trim();
        const amountCents = Number(patch.amountCents ?? entry.amountCents);
        const note = String(patch.note ?? entry.note).trim();
        validateHiddenValues(name, amountCents);
        Object.assign(entry, { name, amountCents, note, updatedAt: nextTimestamp() });
        return { ...entry };
      }
      case "archive_hidden_entry": {
        requireSession(args);
        requireHiddenAccess();
        const entry = findHiddenEntry(String(args.id));
        entry.archivedAt ??= nextTimestamp();
        entry.updatedAt = entry.archivedAt;
        ensureSecretHistory(entry, entry.archivedAt);
        return { ...entry };
      }
      case "restore_hidden_entry": {
        requireSession(args);
        requireHiddenAccess();
        const entry = findHiddenEntry(String(args.id));
        entry.archivedAt = null;
        entry.updatedAt = nextTimestamp();
        return { ...entry };
      }
      case "create_backup": {
        if (cancels.delete(cmd)) return { saved: false, path: null };
        const snapshot = takeSnapshot();
        backups.push(snapshot);
        return { saved: true, path: "/backups/test.werkstattbackup" };
      }
      case "create_daily_backup": {
        const run = () => {
          const created = dailyBackups.length === 0;
          if (created) {
            dailyBackups.push(takeSnapshot());
            backupConfig.localLastAt = Date.now();
          }
          return {
            created,
            path: "/backups/taeglich-heute.werkstattbackup",
            second: mirrorToSecondDir(),
          };
        };
        const hold = dailyBackupHold;
        dailyBackupHold = null;
        return hold ? hold.then(run) : run();
      }
      case "get_backup_status":
        return backupStatus();
      case "choose_second_backup_dir": {
        if (cancels.delete(cmd)) return backupStatus();
        backupConfig.secondDir = backupConfig.nextDir;
        backupConfig.secondLastAt = null;
        secondHasToday = false;
        return backupStatus();
      }
      case "clear_second_backup_dir":
        backupConfig.secondDir = null;
        return backupStatus();
      case "backup_now": {
        if (backupConfig.secondDir === null) {
          if (cancels.delete(cmd)) return { saved: false, path: null };
          backups.push(takeSnapshot());
          return { saved: true, path: "/backups/test.werkstattbackup" };
        }
        if (!backupConfig.reachable) {
          throw { code: "backup", message: SECOND_DIR_UNREACHABLE };
        }
        backups.push(takeSnapshot());
        backupConfig.secondLastAt = Date.now();
        return { saved: true, path: `${backupConfig.secondDir}/manuell-test.werkstattbackup` };
      }
      // Update-Suche des Updater-Plugins (Start und Menü): Standard ist „keine neue Version“.
      // Tests mit einem verfügbaren Update ersetzen das Modul `./updates`.
      case "plugin:updater|check":
        return null;
      case "create_update_backup": {
        const snapshot = takeSnapshot();
        backups.push(snapshot);
        return {
          path: `/installation/Backups/vor-update-1.0.0-auf-${String(
            args.targetVersion,
          )}.werkstattbackup`,
          nextToInstallation: true,
        };
      }
      case "prepare_restore": {
        if (cancels.delete(cmd)) {
          return {
            cancelled: true,
            createdAt: null,
            fileName: null,
            vehicleCount: null,
            paymentCount: null,
            hiddenCount: null,
          };
        }
        const snapshot = backups[backups.length - 1];
        if (!snapshot) {
          throw { code: "backup", message: "Backup-Datei ist ungültig oder beschädigt" };
        }
        stagedRestore = cloneSnapshot(snapshot);
        return {
          cancelled: false,
          createdAt: snapshot.createdAt,
          fileName: "test.werkstattbackup",
          vehicleCount: snapshot.vehicles.filter((entry) => entry.archivedAt === null).length,
          paymentCount: snapshot.payments.filter(
            (entry) => entry.paidAt === null && entry.archivedAt === null,
          ).length,
          hiddenCount: snapshot.hiddenEntries.filter((entry) => entry.archivedAt === null).length,
        };
      }
      case "confirm_restore": {
        if (!stagedRestore) {
          throw { code: "backup", message: "Keine geprüfte Backup-Datei ausgewählt" };
        }
        applySnapshot(stagedRestore);
        stagedRestore = null;
        activeSessionTokens.clear();
        return null;
      }
      case "cancel_restore":
        stagedRestore = null;
        return null;
      case "google_status":
        return googleStatus();
      case "google_connect": {
        if (!google.configured) {
          throw {
            code: "google",
            message: "In dieser Version ist die Verbindung zu Google nicht eingerichtet.",
          };
        }
        google.pendingUrl = "https://accounts.google.com/o/oauth2/v2/auth?client_id=test";
        return new Promise<GoogleStatus>((resolve, reject) => {
          pendingGoogleConnect = { resolve, reject };
        });
      }
      case "google_pending_url":
        return google.pendingUrl;
      case "google_cancel_connect": {
        const pending = pendingGoogleConnect;
        pendingGoogleConnect = null;
        google.pendingUrl = null;
        pending?.resolve(googleStatus());
        return null;
      }
      case "google_sync":
        googleSync();
        return googleStatus();
      case "google_set_content": {
        const content = args.content;
        if (content !== "short" && content !== "full") {
          throw validationError("content", "Unbekannte Auswahl für den Inhalt");
        }
        google.content = content;
        return googleStatus();
      }
      case "google_disconnect": {
        const deleteCalendar = args.deleteCalendar === true;
        if (deleteCalendar && google.disconnectError !== null) throw google.disconnectError;
        if (deleteCalendar) google.calendarDeleted = true;
        google.email = null;
        google.lastSyncAt = null;
        google.lastSyncCount = null;
        google.lastError = null;
        google.needsReconnect = false;
        return googleStatus();
      }
      case "list_customers":
        return listCustomerSummaries();
      case "get_customer":
        return getCustomerDetail(String(args.id ?? ""));
      case "create_customer": {
        const input = (args.input ?? {}) as Partial<CustomerInput>;
        const name = String(input.name ?? "").trim();
        if (name === "") throw validationError("name", "Name darf nicht leer sein");
        checkDuplicateCustomerName(name);
        const timestamp = nextTimestamp();
        const created: Customer = {
          id: nextId("c"),
          name,
          extra: String(input.extra ?? "").trim(),
          street: String(input.street ?? "").trim(),
          zip: String(input.zip ?? "").trim(),
          city: String(input.city ?? "").trim(),
          phone: String(input.phone ?? "").trim(),
          email: String(input.email ?? "").trim(),
          note: String(input.note ?? "").trim(),
          createdAt: timestamp,
          updatedAt: timestamp,
          archivedAt: null,
        };
        customers.push(created);
        return { ...created };
      }
      case "update_customer": {
        const existing = findCustomer(String(args.id ?? ""));
        const input = (args.input ?? {}) as Partial<CustomerInput>;
        const name = String(input.name ?? "").trim();
        if (name === "") throw validationError("name", "Name darf nicht leer sein");
        checkDuplicateCustomerName(name, existing.id);
        existing.name = name;
        existing.extra = String(input.extra ?? "").trim();
        existing.street = String(input.street ?? "").trim();
        existing.zip = String(input.zip ?? "").trim();
        existing.city = String(input.city ?? "").trim();
        existing.phone = String(input.phone ?? "").trim();
        existing.email = String(input.email ?? "").trim();
        existing.note = String(input.note ?? "").trim();
        existing.updatedAt = nextTimestamp();
        return { ...existing };
      }
      case "archive_customer": {
        const existing = findCustomer(String(args.id ?? ""));
        existing.archivedAt = nextTimestamp();
        existing.updatedAt = existing.archivedAt;
        return null;
      }
      case "restore_customer": {
        const existing = findCustomer(String(args.id ?? ""), true);
        if (mergedCustomerInto.has(existing.id)) {
          throw validationError(
            "id",
            "Ein zusammengeführter Kunde lässt sich nicht einzeln wiederherstellen",
          );
        }
        if (existing.archivedAt !== null) {
          checkDuplicateCustomerName(existing.name, existing.id);
          existing.archivedAt = null;
          existing.updatedAt = nextTimestamp();
        }
        return { ...existing };
      }
      case "merge_customers": {
        const targetId = String(args.targetId ?? "");
        const sourceId = String(args.sourceId ?? "");
        if (targetId === sourceId) {
          throw validationError(
            "sourceId",
            "Ein Kunde kann nicht mit sich selbst zusammengeführt werden",
          );
        }
        const target = findCustomer(targetId);
        const source = findCustomer(sourceId);
        const timestamp = nextTimestamp();

        if (target.extra === "") target.extra = source.extra;
        if (target.street === "") target.street = source.street;
        if (target.zip === "") target.zip = source.zip;
        if (target.city === "") target.city = source.city;
        if (target.phone === "") target.phone = source.phone;
        if (target.email === "") target.email = source.email;
        target.note = mergeNotes(target.note, source.note);
        target.updatedAt = timestamp;

        const targetVehicles = customerVehicles.filter(
          (cv) => cv.customerId === target.id && cv.archivedAt === null,
        );
        const sourceVehicles = customerVehicles.filter(
          (cv) => cv.customerId === source.id && cv.archivedAt === null,
        );
        for (const sv of sourceVehicles) {
          const match = targetVehicles.find((tv) => {
            if (sv.licensePlate !== "" && tv.licensePlate !== "") {
              return tv.licensePlate.toUpperCase() === sv.licensePlate.toUpperCase();
            }
            return (
              sv.vehicleName !== "" &&
              tv.vehicleName.toLocaleLowerCase("de-DE") === sv.vehicleName.toLocaleLowerCase("de-DE") &&
              tv.licensePlate.toUpperCase() === sv.licensePlate.toUpperCase()
            );
          });
          if (match) {
            if (match.vehicleName === "") match.vehicleName = sv.vehicleName;
            if (match.vin === "") match.vin = sv.vin;
            if (match.firstRegistration === "") match.firstRegistration = sv.firstRegistration;
            match.note = mergeNotes(match.note, sv.note);
            match.updatedAt = timestamp;
            sv.archivedAt = timestamp;
            sv.updatedAt = timestamp;
          } else {
            sv.customerId = target.id;
            sv.updatedAt = timestamp;
            targetVehicles.push(sv);
          }
        }

        const sourceKeys = nameKeysForCustomer(source);
        for (const v of vehicles) {
          if (sourceKeys.has(customerKey(v.customerName))) {
            v.customerName = target.name;
            v.updatedAt = timestamp;
          }
        }
        for (const p of payments) {
          if (p.paidAt === null && p.archivedAt === null && sourceKeys.has(customerKey(p.customerName))) {
            p.customerName = target.name;
            p.updatedAt = timestamp;
          }
        }
        for (const inv of invoices.list) {
          if (
            inv.summary.status === "draft" &&
            !inv.discarded &&
            sourceKeys.has(customerKey(inv.summary.customerName))
          ) {
            inv.doc.recipient.name = target.name;
            inv.summary.customerName = target.name;
            inv.summary.updatedAt = timestamp;
          }
        }

        for (const [prevSource, prevTarget] of mergedCustomerInto) {
          if (prevTarget === source.id) mergedCustomerInto.set(prevSource, target.id);
        }
        mergedCustomerInto.set(source.id, target.id);
        source.archivedAt = timestamp;
        source.updatedAt = timestamp;

        return getCustomerDetail(target.id);
      }
      case "create_customer_vehicle": {
        const customer = findCustomer(String(args.customerId ?? ""));
        const input = (args.input ?? {}) as Partial<CustomerVehicleInput>;
        const vehicleName = String(input.vehicleName ?? "").trim();
        const licensePlate = normalizeLicensePlate(String(input.licensePlate ?? ""));
        if (vehicleName === "" && licensePlate === "") {
          throw validationError("vehicleName", "Fahrzeug oder Kennzeichen angeben");
        }
        const timestamp = nextTimestamp();
        const created: CustomerVehicle = {
          id: nextId("cv"),
          customerId: customer.id,
          vehicleName,
          licensePlate,
          vin: String(input.vin ?? "").replace(/\s+/g, "").toUpperCase(),
          firstRegistration: String(input.firstRegistration ?? "").trim(),
          note: String(input.note ?? "").trim(),
          createdAt: timestamp,
          updatedAt: timestamp,
          archivedAt: null,
        };
        customerVehicles.push(created);
        return { ...created };
      }
      case "update_customer_vehicle": {
        const existing = findCustomerVehicle(String(args.id ?? ""));
        const input = (args.input ?? {}) as Partial<CustomerVehicleInput>;
        const vehicleName = String(input.vehicleName ?? "").trim();
        const licensePlate = normalizeLicensePlate(String(input.licensePlate ?? ""));
        if (vehicleName === "" && licensePlate === "") {
          throw validationError("vehicleName", "Fahrzeug oder Kennzeichen angeben");
        }
        existing.vehicleName = vehicleName;
        existing.licensePlate = licensePlate;
        existing.vin = String(input.vin ?? "").replace(/\s+/g, "").toUpperCase();
        existing.firstRegistration = String(input.firstRegistration ?? "").trim();
        existing.note = String(input.note ?? "").trim();
        existing.updatedAt = nextTimestamp();
        return { ...existing };
      }
      case "archive_customer_vehicle": {
        const existing = findCustomerVehicle(String(args.id ?? ""));
        existing.archivedAt = nextTimestamp();
        existing.updatedAt = existing.archivedAt;
        return null;
      }
      case "restore_customer_vehicle": {
        const existing = findCustomerVehicle(String(args.id ?? ""), true);
        if (existing.archivedAt !== null) {
          existing.archivedAt = null;
          existing.updatedAt = nextTimestamp();
        }
        return { ...existing };
      }
      case "list_customer_vehicles_by_name": {
        const key = customerKey(String(args.customerName ?? ""));
        const owner = customers.find(
          (entry) => entry.archivedAt === null && customerKey(entry.name) === key,
        );
        if (!owner) return [];
        return customerVehicles
          .filter((entry) => entry.customerId === owner.id && entry.archivedAt === null)
          .slice()
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
          .map((entry) => ({ ...entry }));
      }
      case "get_scanner_status":
        return scannerStatus();
      case "save_mistral_api_key": {
        const key = String(args.apiKey ?? "").trim();
        if (key === "") {
          throw validationError("apiKey", "Bitte einen Mistral API-Key eingeben.");
        }
        scanner.apiKeyConfigured = true;
        return scannerStatus();
      }
      case "clear_mistral_api_key":
        scanner.apiKeyConfigured = false;
        return scannerStatus();
      case "test_mistral_api_key":
        if (!scanner.apiKeyConfigured) {
          throw {
            code: "scanner",
            message:
              "Kein Mistral API-Key eingerichtet. Bitte hinterlege ihn zuerst in den Einstellungen.",
          } satisfies ApiError;
        }
        return null;
      case "start_phone_scan": {
        if (!scanner.apiKeyConfigured) {
          throw {
            code: "scanner",
            message:
              "Kein Mistral API-Key eingerichtet. Bitte hinterlege ihn zuerst in den Einstellungen.",
          } satisfies ApiError;
        }
        const sessionId = `scan-${++scanSessionCounter}`;
        activeScanSessionId = sessionId;
        return {
          sessionId,
          url: `http://192.168.178.42:54321/s/${sessionId}`,
          qrSvgDataUrl: "data:image/svg+xml;base64,PHN2Zy8+",
          expiresInSecs: 300,
        };
      }
      case "poll_phone_scan": {
        const sessionId = String(args.sessionId ?? "");
        if (sessionId !== activeScanSessionId) {
          return { state: "cancelled" } satisfies ScanPollStatus;
        }
        return scanner.pollQueue.shift() ?? ({ state: "waiting" } satisfies ScanPollStatus);
      }
      case "cancel_phone_scan": {
        const sessionId = String(args.sessionId ?? "");
        scanner.cancelledSessions.push(sessionId);
        if (activeScanSessionId === sessionId) activeScanSessionId = null;
        return null;
      }
      case "scan_registration_file": {
        if (!scanner.apiKeyConfigured) {
          throw {
            code: "scanner",
            message:
              "Kein Mistral API-Key eingerichtet. Bitte hinterlege ihn zuerst in den Einstellungen.",
          } satisfies ApiError;
        }
        return scanner.fileResult === null ? null : { ...scanner.fileResult };
      }
      default: {
        const handled = invoices.handle(cmd, args);
        if (handled !== undefined) return handled.result;
        throw notFound(`Unbekannter Command: ${cmd}`);
      }
    }
  });

  return {
    vehicles,
    vehicleHistory,
    payments,
    customers,
    customerVehicles,
    hiddenEntries,
    secretHistory,
    preferences,
    backups,
    dailyBackups,
    backupConfig,
    calls,
    callPayloads,
    activeSessionTokens,
    planFailure: (cmd, error) => {
      failures.set(cmd, error ?? { code: "database", message: "Speichern fehlgeschlagen" });
    },
    planCancel: (cmd) => {
      cancels.add(cmd);
    },
    holdDailyBackup: () => {
      let release = () => {};
      dailyBackupHold = new Promise<void>((resolve) => {
        release = resolve;
      });
      return release;
    },
    google,
    scanner,
    invoices,
    finishGoogleConnect: (result) => {
      const pending = pendingGoogleConnect;
      pendingGoogleConnect = null;
      google.pendingUrl = null;
      if (pending === null) throw new Error("Es wartet keine Anmeldung bei Google");
      if (result !== undefined && "code" in result) {
        pending.reject(result);
        return;
      }
      google.email = result?.email ?? "kollege@gmail.com";
      google.needsReconnect = false;
      googleSync();
      pending.resolve(googleStatus());
    },
  };
}
