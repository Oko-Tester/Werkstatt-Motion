import { useEffect, useId, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import * as api from "../api";
import { toApiError } from "../api";
import type {
  CustomerSummary,
  ExtractedRegistration,
  ScanSessionInfo,
} from "../types";

export type ScanDialogMode = "invoice" | "vehicle";

export interface RegistrationCurrentValues {
  customerName?: string;
  street?: string;
  zip?: string;
  city?: string;
  vehicleName?: string;
  licensePlate?: string;
  vin?: string;
  firstRegistration?: string;
}

export interface ScannedCustomerVehicle {
  vehicleName: string;
  licensePlate: string;
  vin: string;
  firstRegistration: string;
}

export type SaveCustomerAction =
  | { action: "none" }
  | { action: "create"; name: string; street: string; zip: string; city: string }
  | {
      action: "update_address";
      customer: CustomerSummary;
      street: string;
      zip: string;
      city: string;
    }
  | { action: "existing"; customer: CustomerSummary };

export interface RegistrationApplyPayload {
  customerName?: string;
  street?: string;
  zip?: string;
  city?: string;
  vehicleName?: string;
  licensePlate?: string;
  vin?: string;
  firstRegistration?: string;
  includeTechInNote?: boolean;
  saveCustomer: SaveCustomerAction;
  /** Gescannte Fahrzeugdaten zum Speichern/Ergänzen als Stammfahrzeug beim Kunden. */
  saveCustomerVehicle?: ScannedCustomerVehicle | null;
}

interface RegistrationScanDialogProps {
  mode: ScanDialogMode;
  current?: RegistrationCurrentValues;
  onApply: (payload: RegistrationApplyPayload) => Promise<void> | void;
  onOpenSettings: () => void;
  onClose: () => void;
}

type FieldKey = keyof RegistrationCurrentValues;

interface FieldSpec {
  key: FieldKey;
  label: string;
  group: "customer" | "vehicle";
  placeholder?: string;
  maxLength?: number;
}

const FIELDS: readonly FieldSpec[] = [
  { key: "customerName", label: "Name / Firma", group: "customer", placeholder: "Feld C.1.1 / C.1.2" },
  { key: "street", label: "Straße und Hausnummer", group: "customer", placeholder: "Feld C.1.3" },
  { key: "zip", label: "PLZ", group: "customer", placeholder: "PLZ", maxLength: 12 },
  { key: "city", label: "Ort", group: "customer", placeholder: "Ort" },
  { key: "vehicleName", label: "Marke und Modell", group: "vehicle", placeholder: "Feld D.1 / D.3" },
  { key: "licensePlate", label: "Kennzeichen", group: "vehicle", placeholder: "Feld A", maxLength: 20 },
  { key: "vin", label: "FIN", group: "vehicle", placeholder: "Feld E (17 Zeichen)", maxLength: 25 },
  {
    key: "firstRegistration",
    label: "Erstzulassung",
    group: "vehicle",
    placeholder: "TT.MM.JJJJ",
    maxLength: 12,
  },
];

type DialogState =
  | { step: "loading" }
  | { step: "unconfigured" }
  | { step: "phone"; session: ScanSessionInfo; phase: "waiting" | "processing" }
  | { step: "processing_file" }
  | {
      step: "review";
      values: Record<FieldKey, string>;
      selected: Record<FieldKey, boolean>;
      warnings: string[];
      customers: CustomerSummary[];
      saveCustomerChecked: boolean;
      saveVehicleChecked: boolean;
      includeTechInNote: boolean;
      applying: boolean;
      applyError: string | null;
    }
  | { step: "error"; message: string };

const POLL_INTERVAL_MS = 500;

function sameName(left: string, right: string): boolean {
  return left.trim().toLocaleLowerCase("de-DE") === right.trim().toLocaleLowerCase("de-DE");
}

function toRecord(data: ExtractedRegistration): Record<FieldKey, string> {
  return {
    customerName: data.customerName,
    street: data.street,
    zip: data.zip,
    city: data.city,
    vehicleName: data.vehicleName,
    licensePlate: data.licensePlate,
    vin: data.vin,
    firstRegistration: data.firstRegistration,
  };
}

function initialSelected(values: Record<FieldKey, string>): Record<FieldKey, boolean> {
  return {
    customerName: values.customerName.trim() !== "",
    street: values.street.trim() !== "",
    zip: values.zip.trim() !== "",
    city: values.city.trim() !== "",
    vehicleName: values.vehicleName.trim() !== "",
    licensePlate: values.licensePlate.trim() !== "",
    vin: values.vin.trim() !== "",
    firstRegistration: values.firstRegistration.trim() !== "",
  };
}

function normalizePlateKey(plate: string): string {
  return plate.split(/\s+/).filter(Boolean).join(" ").toUpperCase();
}

async function upsertScannedCustomerVehicle(
  customerId: string,
  customerName: string,
  isNewCustomer: boolean,
  vehicle: ScannedCustomerVehicle,
): Promise<"created" | "updated" | "unchanged"> {
  if (vehicle.vehicleName === "" && vehicle.licensePlate === "") {
    return "unchanged";
  }
  const existingList = isNewCustomer
    ? []
    : await api.listCustomerVehiclesByName(customerName).catch(() => []);
  const plateKey = normalizePlateKey(vehicle.licensePlate);
  const nameKey = vehicle.vehicleName.trim().toLocaleLowerCase("de-DE");
  const match = existingList.find((entry) => {
    if (plateKey !== "" && entry.licensePlate.trim() !== "") {
      return normalizePlateKey(entry.licensePlate) === plateKey;
    }
    if (nameKey !== "" && entry.vehicleName.trim() !== "") {
      return entry.vehicleName.trim().toLocaleLowerCase("de-DE") === nameKey;
    }
    return false;
  });

  if (match === undefined) {
    await api.createCustomerVehicle(customerId, {
      vehicleName: vehicle.vehicleName,
      licensePlate: vehicle.licensePlate,
      vin: vehicle.vin,
      firstRegistration: vehicle.firstRegistration,
      note: "",
    });
    return "created";
  }

  const nextInput = {
    vehicleName: match.vehicleName || vehicle.vehicleName,
    licensePlate: match.licensePlate || vehicle.licensePlate,
    vin: match.vin || vehicle.vin,
    firstRegistration: match.firstRegistration || vehicle.firstRegistration,
    note: match.note,
  };
  const changed =
    nextInput.vehicleName !== match.vehicleName ||
    nextInput.licensePlate !== match.licensePlate ||
    nextInput.vin !== match.vin ||
    nextInput.firstRegistration !== match.firstRegistration;
  if (!changed) return "unchanged";

  await api.updateCustomerVehicle(match.id, nextInput);
  return "updated";
}

/**
 * Führt die im Scan-Dialog gewählten Kundenverzeichnis-Aktionen aus (Kunde anlegen
 * oder Anschrift ergänzen sowie Stammfahrzeug speichern/ergänzen). Gibt eine kurze
 * Statusmeldung zurück, falls im Kundenverzeichnis etwas gespeichert wurde.
 */
export async function applyScannedCustomer(
  action: SaveCustomerAction,
  vehicle?: ScannedCustomerVehicle | null,
): Promise<string | null> {
  if (action.action === "create") {
    const created = await api.createCustomer({
      name: action.name,
      extra: "",
      street: action.street,
      zip: action.zip,
      city: action.city,
      phone: "",
      email: "",
      note: "",
    });
    const vehicleResult =
      vehicle !== undefined && vehicle !== null
        ? await upsertScannedCustomerVehicle(created.id, created.name, true, vehicle)
        : "unchanged";
    return vehicleResult === "created"
      ? `Kunde „${created.name}“ samt Stammfahrzeug im Kundenverzeichnis angelegt.`
      : `Kunde „${created.name}“ im Kundenverzeichnis angelegt.`;
  }
  if (action.action === "update_address") {
    const existing = action.customer;
    await api.updateCustomer(existing.id, {
      name: existing.name,
      extra: existing.extra,
      street: action.street,
      zip: action.zip,
      city: action.city,
      phone: existing.phone,
      email: existing.email,
      note: existing.note,
    });
    const vehicleResult =
      vehicle !== undefined && vehicle !== null
        ? await upsertScannedCustomerVehicle(existing.id, existing.name, false, vehicle)
        : "unchanged";
    if (vehicleResult === "created") {
      return `Anschrift und Stammfahrzeug bei „${existing.name}“ im Kundenverzeichnis gespeichert.`;
    }
    if (vehicleResult === "updated") {
      return `Anschrift und Fahrzeugdaten bei „${existing.name}“ im Kundenverzeichnis ergänzt.`;
    }
    return `Anschrift von „${existing.name}“ im Kundenverzeichnis ergänzt.`;
  }
  if (action.action === "existing" && vehicle !== undefined && vehicle !== null) {
    const vehicleResult = await upsertScannedCustomerVehicle(
      action.customer.id,
      action.customer.name,
      false,
      vehicle,
    );
    if (vehicleResult === "created") {
      return `Stammfahrzeug bei „${action.customer.name}“ im Kundenverzeichnis gespeichert.`;
    }
    if (vehicleResult === "updated") {
      return `Fahrzeugdaten bei „${action.customer.name}“ im Kundenverzeichnis ergänzt.`;
    }
  }
  return null;
}

/**
 * Wiederverwendbarer Dialog zum Scannen eines Fahrzeugscheins (Handy-QR im WLAN oder
 * Dateiauswahl am PC) mit anschließender Prüf- und Übernahme-Vorschau.
 */
export function RegistrationScanDialog({
  mode,
  current,
  onApply,
  onOpenSettings,
  onClose,
}: RegistrationScanDialogProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const aliveRef = useRef(true);
  const activeSessionRef = useRef<string | null>(null);
  const pollTimerRef = useRef<number | null>(null);
  const [state, setState] = useState<DialogState>({ step: "loading" });

  function clearPolling() {
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }

  function cancelActiveSession() {
    clearPolling();
    const id = activeSessionRef.current;
    if (id !== null) {
      activeSessionRef.current = null;
      void api.cancelPhoneScan(id).catch(() => {});
    }
  }

  async function enterReview(data: ExtractedRegistration) {
    const customers = await api.listCustomers().catch(() => []);
    if (!aliveRef.current) return;
    const values = toRecord(data);
    const selected = initialSelected(values);
    const hasTech = values.vin.trim() !== "" || values.firstRegistration.trim() !== "";
    setState({
      step: "review",
      values,
      selected,
      warnings: data.warnings,
      customers,
      saveCustomerChecked: true,
      saveVehicleChecked: true,
      includeTechInNote: hasTech,
      applying: false,
      applyError: null,
    });
  }

  function schedulePoll(session: ScanSessionInfo) {
    clearPolling();
    pollTimerRef.current = window.setTimeout(() => {
      void (async () => {
        if (!aliveRef.current || activeSessionRef.current !== session.sessionId) return;
        try {
          const poll = await api.pollPhoneScan(session.sessionId);
          if (!aliveRef.current || activeSessionRef.current !== session.sessionId) return;
          if (poll.state === "waiting") {
            schedulePoll(session);
          } else if (poll.state === "processing") {
            setState({ step: "phone", session, phase: "processing" });
            schedulePoll(session);
          } else if (poll.state === "done") {
            activeSessionRef.current = null;
            await enterReview(poll.data);
          } else if (poll.state === "failed") {
            activeSessionRef.current = null;
            setState({ step: "error", message: poll.message });
          } else if (poll.state === "expired") {
            activeSessionRef.current = null;
            setState({
              step: "error",
              message: "Der QR-Code ist nach fünf Minuten abgelaufen. Erzeuge einfach einen neuen.",
            });
          } else {
            activeSessionRef.current = null;
          }
        } catch (err) {
          if (!aliveRef.current) return;
          activeSessionRef.current = null;
          setState({ step: "error", message: toApiError(err).message });
        }
      })();
    }, POLL_INTERVAL_MS);
  }

  async function startPhoneSession() {
    cancelActiveSession();
    setState({ step: "loading" });
    try {
      const status = await api.getScannerStatus();
      if (!aliveRef.current) return;
      if (!status.apiKeyConfigured) {
        setState({ step: "unconfigured" });
        return;
      }
      const session = await api.startPhoneScan();
      if (!aliveRef.current) {
        void api.cancelPhoneScan(session.sessionId).catch(() => {});
        return;
      }
      activeSessionRef.current = session.sessionId;
      setState({ step: "phone", session, phase: "waiting" });
      schedulePoll(session);
    } catch (err) {
      if (aliveRef.current) {
        setState({ step: "error", message: toApiError(err).message });
      }
    }
  }

  async function handleFilePick() {
    cancelActiveSession();
    setState({ step: "processing_file" });
    try {
      const extracted = await api.scanRegistrationFile();
      if (!aliveRef.current) return;
      if (extracted === null) {
        await startPhoneSession();
        return;
      }
      await enterReview(extracted);
    } catch (err) {
      if (aliveRef.current) {
        setState({ step: "error", message: toApiError(err).message });
      }
    }
  }

  useEffect(() => {
    aliveRef.current = true;
    void startPhoneSession();
    return () => {
      aliveRef.current = false;
      cancelActiveSession();
    };
    // Dialog startet bei jedem Öffnen eine frische Sitzung.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function handleClose() {
    if (state.step === "review" && state.applying) return;
    cancelActiveSession();
    onClose();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    event.stopPropagation();
    if (event.key === "Escape") {
      handleClose();
      return;
    }
    if (event.key !== "Tab") return;
    const focusable = Array.from(
      dialogRef.current?.querySelectorAll<HTMLElement>(
        "button:not(:disabled), input:not(:disabled)",
      ) ?? [],
    );
    if (focusable.length === 0) {
      event.preventDefault();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || !focusable.includes(active as HTMLElement))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (active === last || !focusable.includes(active as HTMLElement))) {
      event.preventDefault();
      first.focus();
    }
  }

  function resolveCustomerAction(review: Extract<DialogState, { step: "review" }>): {
    offer: SaveCustomerAction;
    existingCustomer: CustomerSummary | null;
    alreadyComplete: boolean;
  } {
    const name = review.selected.customerName ? review.values.customerName.trim() : "";
    if (name === "") {
      return { offer: { action: "none" }, existingCustomer: null, alreadyComplete: false };
    }
    const street = review.selected.street ? review.values.street.trim() : "";
    const zip = review.selected.zip ? review.values.zip.trim() : "";
    const city = review.selected.city ? review.values.city.trim() : "";
    const hasAddress = street !== "" || zip !== "" || city !== "";

    const existing = review.customers.find((entry) => sameName(entry.name, name));
    if (existing === undefined) {
      return {
        offer: { action: "create", name, street, zip, city },
        existingCustomer: null,
        alreadyComplete: false,
      };
    }
    const existingHasAddress =
      existing.street.trim() !== "" || existing.zip.trim() !== "" || existing.city.trim() !== "";
    if (!existingHasAddress && hasAddress) {
      return {
        offer: { action: "update_address", customer: existing, street, zip, city },
        existingCustomer: existing,
        alreadyComplete: false,
      };
    }
    return { offer: { action: "none" }, existingCustomer: existing, alreadyComplete: true };
  }

  function resolveScannedVehicle(
    review: Extract<DialogState, { step: "review" }>,
  ): ScannedCustomerVehicle | null {
    const vehicleName = review.selected.vehicleName ? review.values.vehicleName.trim() : "";
    const licensePlate = review.selected.licensePlate ? review.values.licensePlate.trim() : "";
    if (vehicleName === "" && licensePlate === "") return null;
    return {
      vehicleName,
      licensePlate,
      vin: review.selected.vin ? review.values.vin.trim() : "",
      firstRegistration: review.selected.firstRegistration
        ? review.values.firstRegistration.trim()
        : "",
    };
  }

  async function handleConfirmReview() {
    if (state.step !== "review" || state.applying) return;
    const { offer, existingCustomer } = resolveCustomerAction(state);
    const scannedVehicle = resolveScannedVehicle(state);
    const canSaveVehicle =
      scannedVehicle !== null &&
      (existingCustomer !== null || (offer.action === "create" && state.saveCustomerChecked));
    const saveCustomerVehicle = canSaveVehicle && state.saveVehicleChecked ? scannedVehicle : null;
    const saveCustomer: SaveCustomerAction =
      offer.action !== "none" && state.saveCustomerChecked
        ? offer
        : existingCustomer !== null && saveCustomerVehicle !== null
          ? { action: "existing", customer: existingCustomer }
          : { action: "none" };
    const payload: RegistrationApplyPayload = {
      customerName: state.selected.customerName ? state.values.customerName.trim() : undefined,
      street: state.selected.street ? state.values.street.trim() : undefined,
      zip: state.selected.zip ? state.values.zip.trim() : undefined,
      city: state.selected.city ? state.values.city.trim() : undefined,
      vehicleName: state.selected.vehicleName ? state.values.vehicleName.trim() : undefined,
      licensePlate: state.selected.licensePlate ? state.values.licensePlate.trim() : undefined,
      vin: state.selected.vin ? state.values.vin.trim() : undefined,
      firstRegistration: state.selected.firstRegistration
        ? state.values.firstRegistration.trim()
        : undefined,
      includeTechInNote: mode === "vehicle" ? state.includeTechInNote : undefined,
      saveCustomer,
      saveCustomerVehicle,
    };

    setState({ ...state, applying: true, applyError: null });
    try {
      await onApply(payload);
      if (aliveRef.current) onClose();
    } catch (err) {
      if (aliveRef.current) {
        setState((prev) =>
          prev.step === "review"
            ? { ...prev, applying: false, applyError: toApiError(err).message }
            : prev,
        );
      }
    }
  }

  const title =
    mode === "vehicle"
      ? "Fahrzeugschein scannen – neues Fahrzeug"
      : "Fahrzeugschein scannen";

  let canSubmitReview = false;
  let vehicleMissingHint: string | null = null;
  if (state.step === "review") {
    const anyChecked = FIELDS.some((f) => state.selected[f.key] && state.values[f.key].trim() !== "");
    if (mode === "vehicle") {
      const hasCustomer =
        state.selected.customerName && state.values.customerName.trim() !== "";
      const hasVehicleOrPlate =
        (state.selected.vehicleName && state.values.vehicleName.trim() !== "") ||
        (state.selected.licensePlate && state.values.licensePlate.trim() !== "");
      canSubmitReview = hasCustomer && hasVehicleOrPlate;
      if (!canSubmitReview) {
        vehicleMissingHint =
          "Für ein neues Fahrzeug werden Kunde und mindestens Fahrzeug oder Kennzeichen benötigt.";
      }
    } else {
      canSubmitReview = anyChecked;
    }
  }

  return createPortal(
    <div className="modal-backdrop">
      <div
        ref={dialogRef}
        className="modal scan-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={handleKeyDown}
      >
        <h2 id={titleId} className="modal-title">
          <svg
            aria-hidden="true"
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M3 7V5a2 2 0 0 1 2-2h2" />
            <path d="M17 3h2a2 2 0 0 1 2 2v2" />
            <path d="M21 17v2a2 2 0 0 1-2 2h-2" />
            <path d="M7 21H5a2 2 0 0 1-2-2v-2" />
            <rect width="10" height="8" x="7" y="8" rx="1" />
            <path d="M7 12h10" />
          </svg>
          {title}
        </h2>

        {state.step === "loading" && (
          <div className="scan-stage">
            <p className="scan-status-text" role="status">
              Verbindung für dein Handy wird vorbereitet …
            </p>
            <div className="modal-actions">
              <button type="button" className="btn btn-secondary" onClick={handleClose}>
                Abbrechen
              </button>
            </div>
          </div>
        )}

        {state.step === "unconfigured" && (
          <div className="scan-stage">
            <p>
              Für den Fahrzeugschein-Scanner wird ein eigener Mistral API-Key benötigt (Verarbeitung
              über den EU-Endpunkt <code>api.eu.mistral.ai</code>).
            </p>
            <div className="modal-actions">
              <button type="button" className="btn btn-secondary" onClick={handleClose}>
                Schließen
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  handleClose();
                  onOpenSettings();
                }}
              >
                Einstellungen öffnen
              </button>
            </div>
          </div>
        )}

        {state.step === "phone" && (
          <div className="scan-stage">
            <p className="scan-intro">
              Scanne den QR-Code mit deiner Handy-Kamera. Handy und PC müssen dafür im selben WLAN
              sein.
            </p>

            <div className="scan-qr-box">
              <img
                className="scan-qr-image"
                src={state.session.qrSvgDataUrl}
                alt="QR-Code für Handy-Kamera"
                width="200"
                height="200"
              />
              <code className="scan-qr-url">{state.session.url}</code>
            </div>

            <p
              className={
                state.phase === "processing"
                  ? "scan-status-pill is-processing"
                  : "scan-status-pill"
              }
              role="status"
            >
              {state.phase === "processing"
                ? "Foto empfangen – Mistral EU liest die Felder aus …"
                : "Warte auf Foto vom Handy …"}
            </p>

            <div className="scan-footer-actions">
              <button
                type="button"
                className="btn btn-secondary"
                disabled={state.phase === "processing"}
                onClick={() => void handleFilePick()}
              >
                Datei vom PC wählen …
              </button>
              <button type="button" className="btn btn-secondary" onClick={handleClose}>
                Abbrechen
              </button>
            </div>
          </div>
        )}

        {state.step === "processing_file" && (
          <div className="scan-stage">
            <p className="scan-status-pill is-processing" role="status">
              Dokument wird über Mistral EU ausgelesen …
            </p>
            <div className="modal-actions">
              <button type="button" className="btn btn-secondary" onClick={handleClose}>
                Schließen
              </button>
            </div>
          </div>
        )}

        {state.step === "error" && (
          <div className="scan-stage">
            <p className="backup-message is-error" role="alert">
              {state.message}
            </p>
            <div className="scan-footer-actions">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => void handleFilePick()}
              >
                Datei vom PC wählen …
              </button>
              <div className="scan-footer-right">
                <button type="button" className="btn btn-secondary" onClick={handleClose}>
                  Schließen
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => void startPhoneSession()}
                >
                  Neuen QR-Code erzeugen
                </button>
              </div>
            </div>
          </div>
        )}

        {state.step === "review" && (() => {
          const { offer, existingCustomer, alreadyComplete } = resolveCustomerAction(state);
          const scannedVehicle = resolveScannedVehicle(state);
          const canSaveVehicle =
            scannedVehicle !== null &&
            (existingCustomer !== null || (offer.action === "create" && state.saveCustomerChecked));
          const hasTech =
            (state.selected.vin && state.values.vin.trim() !== "") ||
            (state.selected.firstRegistration && state.values.firstRegistration.trim() !== "");

          const renderGroup = (group: "customer" | "vehicle", heading: string) => {
            const groupFields = FIELDS.filter((field) => field.group === group);
            const allSelected = groupFields.every((field) => state.selected[field.key]);
            const toggleGroup = () => {
              const nextChecked = !allSelected;
              setState((prev) => {
                if (prev.step !== "review") return prev;
                const nextSelected = { ...prev.selected };
                for (const field of groupFields) {
                  nextSelected[field.key] = nextChecked;
                }
                return { ...prev, selected: nextSelected };
              });
            };
            return (
              <fieldset className="scan-review-group">
                <legend className="visually-hidden">{heading}</legend>
                <div className="scan-review-group-head">
                  <span className="scan-review-group-title" aria-hidden="true">
                    {heading}
                  </span>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={state.applying}
                    aria-label={
                      allSelected
                        ? `${heading}: Alles abwählen`
                        : `${heading}: Alles auswählen`
                    }
                    onClick={toggleGroup}
                  >
                    {allSelected ? "Alles abwählen" : "Alles auswählen"}
                  </button>
                </div>
                {groupFields.map((field) => {
                  const value = state.values[field.key];
                  const existing = current?.[field.key]?.trim() ?? "";
                  const willOverwrite =
                    mode === "invoice" &&
                    state.selected[field.key] &&
                    existing !== "" &&
                    existing !== value.trim();
                  return (
                    <div key={field.key} className="scan-field-row">
                      <label className="scan-field-check">
                        <input
                          type="checkbox"
                          checked={state.selected[field.key]}
                          disabled={state.applying}
                          onChange={(event) => {
                            const checked = event.target.checked;
                            setState((prev) =>
                              prev.step === "review"
                                ? { ...prev, selected: { ...prev.selected, [field.key]: checked } }
                                : prev,
                            );
                          }}
                        />
                        <span>{field.label}</span>
                      </label>
                      <div className="scan-field-input-wrap">
                        <input
                          type="text"
                          className="form-input"
                          aria-label={field.label}
                          value={value}
                          placeholder={field.placeholder}
                          maxLength={field.maxLength}
                          disabled={state.applying}
                          onChange={(event) => {
                            const nextVal = event.target.value;
                            setState((prev) =>
                              prev.step === "review"
                                ? {
                                    ...prev,
                                    values: { ...prev.values, [field.key]: nextVal },
                                    selected: {
                                      ...prev.selected,
                                      [field.key]: nextVal.trim() !== "" ? true : prev.selected[field.key],
                                    },
                                  }
                                : prev,
                            );
                          }}
                        />
                        {willOverwrite && (
                          <span className="scan-overwrite-hint">Bisher: {existing}</span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </fieldset>
            );
          };

          return (
            <div className="scan-review">
              <p className="scan-intro">
                Bitte prüfe die ausgelesenen Angaben kurz vor der Übernahme.
              </p>

              {state.warnings.length > 0 && (
                <div className="scan-warnings" role="alert">
                  {state.warnings.map((warning) => (
                    <p key={warning}>{warning}</p>
                  ))}
                </div>
              )}

              {state.applyError !== null && (
                <p className="backup-message is-error" role="alert">
                  {state.applyError}
                </p>
              )}

              <div className="scan-review-groups">
                {renderGroup("customer", "Kunde")}
                {renderGroup("vehicle", "Fahrzeug")}
              </div>

              <div className="scan-options">
                {offer.action === "create" && (
                  <label className="scan-option-check">
                    <input
                      type="checkbox"
                      checked={state.saveCustomerChecked}
                      disabled={state.applying}
                      onChange={(event) => {
                        const checked = event.target.checked;
                        setState((prev) =>
                          prev.step === "review" ? { ...prev, saveCustomerChecked: checked } : prev,
                        );
                      }}
                    />
                    <span>Neuen Kunden „{offer.name}“ im Kundenverzeichnis anlegen</span>
                  </label>
                )}
                {offer.action === "update_address" && (
                  <label className="scan-option-check">
                    <input
                      type="checkbox"
                      checked={state.saveCustomerChecked}
                      disabled={state.applying}
                      onChange={(event) => {
                        const checked = event.target.checked;
                        setState((prev) =>
                          prev.step === "review" ? { ...prev, saveCustomerChecked: checked } : prev,
                        );
                      }}
                    />
                    <span>
                      Fehlende Anschrift bei „{offer.customer.name}“ im Kundenverzeichnis ergänzen
                    </span>
                  </label>
                )}
                {alreadyComplete && (
                  <p className="scan-customer-note">
                    Kunde ist bereits im Kundenverzeichnis vorhanden.
                  </p>
                )}
                {canSaveVehicle && scannedVehicle !== null && (
                  <label className="scan-option-check">
                    <input
                      type="checkbox"
                      checked={state.saveVehicleChecked}
                      disabled={state.applying}
                      onChange={(event) => {
                        const checked = event.target.checked;
                        setState((prev) =>
                          prev.step === "review" ? { ...prev, saveVehicleChecked: checked } : prev,
                        );
                      }}
                    />
                    <span>
                      Fahrzeug „
                      {[scannedVehicle.vehicleName, scannedVehicle.licensePlate]
                        .filter(Boolean)
                        .join(" · ")}
                      “ als Stammfahrzeug beim Kunden speichern
                    </span>
                  </label>
                )}
                {mode === "vehicle" && hasTech && (
                  <label className="scan-option-check">
                    <input
                      type="checkbox"
                      checked={state.includeTechInNote}
                      disabled={state.applying}
                      onChange={(event) => {
                        const checked = event.target.checked;
                        setState((prev) =>
                          prev.step === "review" ? { ...prev, includeTechInNote: checked } : prev,
                        );
                      }}
                    />
                    <span>FIN und Erstzulassung in der Fahrzeug-Notiz vermerken</span>
                  </label>
                )}
                {vehicleMissingHint !== null && (
                  <p className="scan-customer-note is-warn">{vehicleMissingHint}</p>
                )}
              </div>

              <div className="scan-footer-actions">
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={state.applying}
                  onClick={() => void startPhoneSession()}
                >
                  Neu scannen
                </button>
                <div className="scan-footer-right">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={state.applying}
                    onClick={handleClose}
                  >
                    Abbrechen
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={state.applying || !canSubmitReview}
                    onClick={() => void handleConfirmReview()}
                  >
                    {state.applying
                      ? "Wird übernommen …"
                      : mode === "vehicle"
                        ? "Fahrzeug anlegen"
                        : "In Rechnung übernehmen"}
                  </button>
                </div>
              </div>
            </div>
          );
        })()}
      </div>
    </div>,
    document.body,
  );
}
