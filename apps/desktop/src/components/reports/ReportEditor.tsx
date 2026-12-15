import { useEffect, useState } from "react";
import * as api from "../../api";
import { toApiError } from "../../api";
import { useWorkshop } from "../../state/WorkshopProvider";
import type {
  Customer,
  CustomerSuggestion,
  CustomerVehicle,
  InvoiceRecipient,
  InvoiceRecipientSuggestion,
  ReportRoadworthiness,
  VehicleReportDetail,
  VehicleReportDoc,
} from "../../types";
import { CustomerAutocomplete } from "../CustomerAutocomplete";
import { GermanDatePicker } from "../GermanDatePicker";
import { InfoTip } from "../InfoTip";
import { CheckField, SelectField, TextAreaField, TextField } from "../invoices/fields";

interface ReportEditorProps {
  detail: VehicleReportDetail;
  customers: CustomerSuggestion[];
  recipients: InvoiceRecipientSuggestion[];
  onChange: (doc: VehicleReportDoc) => void;
  onOpenPhonePhotos: () => void;
  onPickComputerPhotos: () => void;
  onUpdatePhotoCaption: (photoId: string, caption: string) => void;
  onDeletePhoto: (photoId: string) => void;
  photosBusy?: boolean;
  onCustomerSynced?: () => void;
}

const ADDRESS_PREFIX = "anschrift:";

const ROADWORTHINESS_OPTIONS: ReadonlyArray<{ value: ReportRoadworthiness; label: string }> = [
  { value: "none", label: "Keine Angabe" },
  { value: "roadworthy", label: "Fahrbereit" },
  { value: "limited", label: "Eingeschränkt fahrbereit" },
  { value: "notRoadworthy", label: "Nicht fahrbereit (Weiterfahrt abgeraten)" },
];

const FINDING_REPORT_TEMPLATE = [
  "1. Kundenbeanstandung / Anlass der Untersuchung",
  "Das Fahrzeug wurde mit folgenden Beanstandungen vorgestellt:",
  "- ",
  "",
  "2. Durchgeführte Prüfungen und Messergebnisse",
  "Die Untersuchung erfolgte zerstörungsfrei (ohne Zerlegung).",
  "- Sichtprüfung: ",
  "- Messwerte / Druckprüfung: ",
  "- Fehlerspeicher: ",
  "",
  "3. Technischer Befund",
  "Auf Grundlage der oben genannten Prüfergebnisse wurde folgender Schaden festgestellt:",
  "- ",
  "",
  "4. Anlagen / Beweissicherung",
  "- Fotodokumentation (FIN, Kilometerstand, Schadensbild)",
].join("\n");

function sameName(left: string, right: string): boolean {
  return left.trim().toLocaleLowerCase("de-DE") === right.trim().toLocaleLowerCase("de-DE");
}

function cleanLine(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

function normalizePlate(value: string): string {
  return cleanLine(value).toUpperCase();
}

function normalizeVin(value: string): string {
  return value.replace(/\s+/g, "").toUpperCase();
}

function findMatchingCustomerVehicle(
  vehicles: CustomerVehicle[],
  name: string,
  plate: string,
): CustomerVehicle | undefined {
  const normName = cleanLine(name).toLocaleLowerCase("de-DE");
  const normPlate = normalizePlate(plate);
  return vehicles.find((entry) => {
    const entryPlate = normalizePlate(entry.licensePlate);
    if (normPlate !== "" && entryPlate !== "") {
      return entryPlate === normPlate;
    }
    return (
      normName !== "" &&
      cleanLine(entry.vehicleName).toLocaleLowerCase("de-DE") === normName &&
      entryPlate === normPlate
    );
  });
}

/**
 * Das Formular eines Fahrzeugberichts: Kunde, Fahrzeug und freier Berichtstext –
 * ohne Positionstabelle, Beträge oder Zahlungsangaben.
 */
export function ReportEditor({
  detail,
  customers,
  recipients,
  onChange,
  onOpenPhonePhotos,
  onPickComputerPhotos,
  onUpdatePhotoCaption,
  onDeletePhoto,
  photosBusy = false,
  onCustomerSynced,
}: ReportEditorProps) {
  const { customerIdsByName } = useWorkshop();
  const doc = detail.doc;

  const [matchedCustomer, setMatchedCustomer] = useState<Customer | null>(null);
  const [customerVehicles, setCustomerVehicles] = useState<CustomerVehicle[]>([]);
  const [syncingRecipient, setSyncingRecipient] = useState(false);
  const [recipientFeedback, setRecipientFeedback] = useState<{
    kind: "ok" | "error";
    text: string;
  } | null>(null);
  const [syncingVehicle, setSyncingVehicle] = useState(false);
  const [vehicleFeedback, setVehicleFeedback] = useState<{
    kind: "ok" | "error";
    text: string;
  } | null>(null);

  const normalizedRecipientName = doc.recipient.name.trim().toLocaleLowerCase("de-DE");
  const matchedCustomerId =
    normalizedRecipientName === "" ? undefined : customerIdsByName.get(normalizedRecipientName);

  useEffect(() => {
    const name = doc.recipient.name.trim();
    if (name === "") {
      setMatchedCustomer(null);
      setCustomerVehicles([]);
      return;
    }
    let active = true;
    if (matchedCustomerId !== undefined) {
      void api
        .getCustomer(matchedCustomerId)
        .then((loaded) => {
          if (!active) return;
          setMatchedCustomer(loaded.customer);
          setCustomerVehicles(loaded.vehicles);
        })
        .catch(() => {
          if (!active) return;
          setMatchedCustomer(null);
          setCustomerVehicles([]);
        });
    } else {
      setMatchedCustomer(null);
      void api
        .listCustomerVehiclesByName(name)
        .then((list) => {
          if (active) setCustomerVehicles(list);
        })
        .catch(() => {
          if (active) setCustomerVehicles([]);
        });
    }
    return () => {
      active = false;
    };
  }, [doc.recipient.name, matchedCustomerId]);

  useEffect(() => {
    setRecipientFeedback(null);
  }, [
    doc.recipient.name,
    doc.recipient.extra,
    doc.recipient.street,
    doc.recipient.zip,
    doc.recipient.city,
  ]);

  useEffect(() => {
    setVehicleFeedback(null);
  }, [
    doc.recipient.name,
    doc.vehicle.name,
    doc.vehicle.licensePlate,
    doc.vehicle.vin,
    doc.vehicle.firstRegistration,
  ]);

  const recipientSync = (() => {
    if (matchedCustomer === null) return null;
    const pairs: Array<[string, string]> = [
      [cleanLine(doc.recipient.extra), cleanLine(matchedCustomer.extra)],
      [cleanLine(doc.recipient.street), cleanLine(matchedCustomer.street)],
      [cleanLine(doc.recipient.zip), cleanLine(matchedCustomer.zip)],
      [cleanLine(doc.recipient.city), cleanLine(matchedCustomer.city)],
    ];
    const diffs = pairs.filter(([docVal, storedVal]) => docVal !== "" && docVal !== storedVal);
    if (diffs.length === 0) return null;
    const overwrites = diffs.some(([, storedVal]) => storedVal !== "");
    return {
      overwrites,
      text: overwrites
        ? "Anschrift weicht von der Kundenakte ab."
        : "Fehlende Angaben können direkt in der Kundenakte gespeichert werden.",
      button: overwrites ? "Beim Kunden aktualisieren" : "Beim Kunden speichern",
    };
  })();

  const vehicleSync = (() => {
    if (matchedCustomer === null) return null;
    const docName = cleanLine(doc.vehicle.name);
    const docPlate = normalizePlate(doc.vehicle.licensePlate);
    const docVin = normalizeVin(doc.vehicle.vin);
    const docFirstReg = cleanLine(doc.vehicle.firstRegistration);
    if (docName === "" && docPlate === "") return null;
    const existing = findMatchingCustomerVehicle(customerVehicles, docName, docPlate);
    if (existing === undefined) {
      return {
        kind: "create" as const,
        existing: null,
        text: "Dieses Fahrzeug steht noch nicht in der Kundenakte.",
        button: "Fahrzeug beim Kunden speichern",
      };
    }
    const pairs: Array<[string, string]> = [
      [docName, cleanLine(existing.vehicleName)],
      [docPlate, normalizePlate(existing.licensePlate)],
      [docVin, normalizeVin(existing.vin)],
      [docFirstReg, cleanLine(existing.firstRegistration)],
    ];
    const diffs = pairs.filter(([docVal, storedVal]) => docVal !== "" && docVal !== storedVal);
    if (diffs.length === 0) return null;
    const overwrites = diffs.some(([, storedVal]) => storedVal !== "");
    return {
      kind: "update" as const,
      existing,
      text: overwrites
        ? "Fahrzeugdaten weichen von der Kundenakte ab."
        : "Neue Fahrzeugdaten können direkt in der Kundenakte gespeichert werden.",
      button: overwrites ? "Fahrzeugdaten aktualisieren" : "Fahrzeugdaten speichern",
    };
  })();

  async function syncRecipientToCustomer() {
    if (matchedCustomer === null) return;
    setSyncingRecipient(true);
    setRecipientFeedback(null);
    try {
      const updated = await api.updateCustomer(matchedCustomer.id, {
        name: matchedCustomer.name,
        extra: cleanLine(doc.recipient.extra) || matchedCustomer.extra,
        street: cleanLine(doc.recipient.street) || matchedCustomer.street,
        zip: cleanLine(doc.recipient.zip) || matchedCustomer.zip,
        city: cleanLine(doc.recipient.city) || matchedCustomer.city,
        phone: matchedCustomer.phone,
        email: matchedCustomer.email,
        note: matchedCustomer.note,
      });
      setMatchedCustomer(updated);
      setRecipientFeedback({ kind: "ok", text: "Anschrift in der Kundenakte gespeichert." });
      onCustomerSynced?.();
    } catch (err) {
      setRecipientFeedback({ kind: "error", text: toApiError(err).message });
    } finally {
      setSyncingRecipient(false);
    }
  }

  async function syncVehicleToCustomer() {
    if (matchedCustomer === null || vehicleSync === null) return;
    setSyncingVehicle(true);
    setVehicleFeedback(null);
    try {
      if (vehicleSync.kind === "create") {
        const created = await api.createCustomerVehicle(matchedCustomer.id, {
          vehicleName: cleanLine(doc.vehicle.name),
          licensePlate: normalizePlate(doc.vehicle.licensePlate),
          vin: normalizeVin(doc.vehicle.vin),
          firstRegistration: cleanLine(doc.vehicle.firstRegistration),
          note: "",
        });
        setCustomerVehicles((prev) => [created, ...prev]);
        setVehicleFeedback({ kind: "ok", text: "Fahrzeug in der Kundenakte gespeichert." });
      } else {
        const existing = vehicleSync.existing;
        const updated = await api.updateCustomerVehicle(existing.id, {
          vehicleName: cleanLine(doc.vehicle.name) || existing.vehicleName,
          licensePlate: normalizePlate(doc.vehicle.licensePlate) || existing.licensePlate,
          vin: normalizeVin(doc.vehicle.vin) || existing.vin,
          firstRegistration: cleanLine(doc.vehicle.firstRegistration) || existing.firstRegistration,
          note: existing.note,
        });
        setCustomerVehicles((prev) =>
          prev.map((entry) => (entry.id === updated.id ? updated : entry)),
        );
        setVehicleFeedback({ kind: "ok", text: "Fahrzeugdaten in der Kundenakte gespeichert." });
      }
      onCustomerSynced?.();
    } catch (err) {
      setVehicleFeedback({ kind: "error", text: toApiError(err).message });
    } finally {
      setSyncingVehicle(false);
    }
  }

  function applyCustomerVehicle(vehicle: CustomerVehicle) {
    const samePlate =
      vehicle.licensePlate !== "" &&
      vehicle.licensePlate.toUpperCase() === doc.vehicle.licensePlate.trim().toUpperCase();
    const sameName =
      vehicle.vehicleName !== "" &&
      vehicle.vehicleName.toLocaleLowerCase("de-DE") ===
        doc.vehicle.name.trim().toLocaleLowerCase("de-DE");
    onChange({
      ...doc,
      vehicle: {
        name: vehicle.vehicleName,
        licensePlate: vehicle.licensePlate,
        vin: vehicle.vin,
        firstRegistration: vehicle.firstRegistration,
        mileage: samePlate || sameName ? doc.vehicle.mileage : "",
      },
    });
  }

  const suggestions: CustomerSuggestion[] = [
    ...customers,
    ...recipients
      .filter((recipient) => !customers.some((entry) => sameName(entry.customerName, recipient.name)))
      .map((recipient) => ({
        id: `${ADDRESS_PREFIX}${recipient.name}`,
        customerName: recipient.name,
        vehicleName: recipient.street === "" ? null : recipient.street,
        licensePlate: [recipient.zip, recipient.city].filter(Boolean).join(" ") || null,
        lastUsedAt: "",
      })),
  ];

  function withKnownAddress(recipient: InvoiceRecipient): InvoiceRecipient {
    if (recipient.street !== "" || recipient.zip !== "" || recipient.city !== "") {
      return recipient;
    }
    const known = recipients.find((entry) => sameName(entry.name, recipient.name));
    return known === undefined
      ? recipient
      : {
          ...recipient,
          extra: recipient.extra === "" ? known.extra : recipient.extra,
          street: known.street,
          zip: known.zip,
          city: known.city,
        };
  }

  function setRecipient(patch: Partial<InvoiceRecipient>) {
    onChange({ ...doc, recipient: { ...doc.recipient, ...patch } });
  }

  function setVehicle(patch: Partial<VehicleReportDoc["vehicle"]>) {
    onChange({ ...doc, vehicle: { ...doc.vehicle, ...patch } });
  }

  function selectCustomer(suggestion: CustomerSuggestion) {
    const recipient = withKnownAddress({
      name: suggestion.customerName,
      extra: "",
      street: "",
      zip: "",
      city: "",
    });
    if (suggestion.id.startsWith(ADDRESS_PREFIX) || suggestion.id.startsWith("kunde:")) {
      onChange({ ...doc, recipient });
      return;
    }
    onChange({
      ...doc,
      recipient,
      vehicle: {
        ...doc.vehicle,
        name: suggestion.vehicleName ?? "",
        licensePlate: suggestion.licensePlate ?? "",
      },
    });
  }

  return (
    <div className="invoice-editor">
      <section className="invoice-card" aria-labelledby="report-customer-title">
        <h3 id="report-customer-title">Kunde</h3>
        <div className="form-grid">
          <div className="form-field is-grow">
            <span className="form-field-label">
              <span>Name</span>
            </span>
            <CustomerAutocomplete
              value={doc.recipient.name}
              label="Kunde"
              suggestions={suggestions}
              placeholder="Name oder Firma"
              onCommit={(name) =>
                onChange({ ...doc, recipient: withKnownAddress({ ...doc.recipient, name }) })
              }
              onSelect={selectCustomer}
            />
          </div>
          <TextField
            className="is-grow"
            label="Zusatz"
            value={doc.recipient.extra}
            placeholder="z. Hd., Abteilung"
            onCommit={(extra) => setRecipient({ extra })}
          />
          <TextField
            className="is-grow"
            label="Straße und Hausnummer"
            value={doc.recipient.street}
            onCommit={(street) => setRecipient({ street })}
          />
          <TextField
            className="is-small"
            label="PLZ"
            value={doc.recipient.zip}
            maxLength={12}
            inputMode="numeric"
            onCommit={(zip) => setRecipient({ zip })}
          />
          <TextField
            className="is-grow"
            label="Ort"
            value={doc.recipient.city}
            onCommit={(city) => setRecipient({ city })}
          />
        </div>
        {(recipientSync !== null || recipientFeedback !== null) && (
          <div className="invoice-customer-sync" role="status">
            {recipientSync !== null ? (
              <>
                <span>{recipientSync.text}</span>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={syncingRecipient}
                  onClick={() => void syncRecipientToCustomer()}
                >
                  {recipientSync.button}
                </button>
              </>
            ) : recipientFeedback !== null ? (
              <span
                className={
                  recipientFeedback.kind === "error"
                    ? "invoice-customer-sync-error"
                    : "invoice-customer-sync-ok"
                }
              >
                {recipientFeedback.text}
              </span>
            ) : null}
          </div>
        )}
      </section>

      <section className="invoice-card" aria-labelledby="report-vehicle-title">
        <div className="invoice-card-heading">
          <h3 id="report-vehicle-title">Fahrzeug</h3>
          {customerVehicles.length > 0 && (
            <span className="invoice-card-note">Aus Kundenakte wählen</span>
          )}
        </div>
        {customerVehicles.length > 0 && (
          <div className="invoice-vehicle-picker" role="group" aria-label="Fahrzeuge des Kunden">
            {customerVehicles.map((vehicle) => {
              const label =
                [vehicle.vehicleName, vehicle.licensePlate].filter(Boolean).join(" · ") ||
                "Fahrzeug";
              const isSelected =
                (vehicle.licensePlate !== "" &&
                  vehicle.licensePlate.toUpperCase() ===
                    doc.vehicle.licensePlate.trim().toUpperCase()) ||
                (vehicle.licensePlate === "" &&
                  vehicle.vehicleName !== "" &&
                  vehicle.vehicleName.toLocaleLowerCase("de-DE") ===
                    doc.vehicle.name.trim().toLocaleLowerCase("de-DE"));
              return (
                <button
                  key={vehicle.id}
                  type="button"
                  className={isSelected ? "invoices-filter is-active" : "invoices-filter"}
                  aria-pressed={isSelected}
                  onClick={() => applyCustomerVehicle(vehicle)}
                >
                  {label}
                </button>
              );
            })}
          </div>
        )}
        <div className="form-grid">
          <TextField
            className="is-grow"
            label="Fahrzeug"
            value={doc.vehicle.name}
            placeholder="Marke und Modell"
            onCommit={(name) => setVehicle({ name })}
          />
          <TextField
            label="Kennzeichen"
            value={doc.vehicle.licensePlate}
            maxLength={20}
            onCommit={(licensePlate) => setVehicle({ licensePlate })}
          />
          <TextField
            className="is-grow"
            label="FIN"
            value={doc.vehicle.vin}
            maxLength={25}
            hint={
              <InfoTip label="FIN">
                Die Fahrzeug-Identifizierungsnummer steht im Fahrzeugschein im Feld E.
              </InfoTip>
            }
            onCommit={(vin) => setVehicle({ vin })}
          />
          <TextField
            className="is-small"
            label="Erstzulassung"
            value={doc.vehicle.firstRegistration}
            placeholder="TT.MM.JJJJ"
            maxLength={12}
            onCommit={(firstRegistration) => setVehicle({ firstRegistration })}
          />
          <TextField
            className="is-small"
            label="km-Stand"
            value={doc.vehicle.mileage}
            maxLength={20}
            inputMode="numeric"
            onCommit={(mileage) => setVehicle({ mileage })}
          />
        </div>
        {(vehicleSync !== null || vehicleFeedback !== null) && (
          <div className="invoice-customer-sync" role="status">
            {vehicleSync !== null ? (
              <>
                <span>{vehicleSync.text}</span>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={syncingVehicle}
                  onClick={() => void syncVehicleToCustomer()}
                >
                  {vehicleSync.button}
                </button>
              </>
            ) : vehicleFeedback !== null ? (
              <span
                className={
                  vehicleFeedback.kind === "error"
                    ? "invoice-customer-sync-error"
                    : "invoice-customer-sync-ok"
                }
              >
                {vehicleFeedback.text}
              </span>
            ) : null}
          </div>
        )}
      </section>

      <section className="invoice-card" aria-labelledby="report-content-title">
        <div className="invoice-card-heading">
          <h3 id="report-content-title">Bericht</h3>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            title="Grundgerüst für einen technischen Befundbericht einfügen"
            onClick={() => {
              const currentBody = doc.body.trim();
              const nextBody =
                currentBody === ""
                  ? FINDING_REPORT_TEMPLATE
                  : `${currentBody}\n\n${FINDING_REPORT_TEMPLATE}`;
              const nextTitle =
                doc.title.trim() === "" || doc.title.trim() === "Fahrzeugbericht"
                  ? "Technischer Befundbericht"
                  : doc.title;
              onChange({ ...doc, title: nextTitle, body: nextBody });
            }}
          >
            Gliederung einfügen
          </button>
        </div>
        <div className="form-grid">
          <TextField
            className="is-grow"
            label="Überschrift"
            value={doc.title}
            placeholder="Fahrzeugbericht"
            onCommit={(title) => onChange({ ...doc, title })}
          />
          <GermanDatePicker
            label="Datum"
            value={doc.reportDate}
            restoreOnBlur
            onChange={(reportDate) => {
              if (reportDate !== "" && reportDate !== doc.reportDate) {
                onChange({ ...doc, reportDate });
              }
            }}
          />
          <SelectField
            className="is-grow"
            label="Fahrbereitschaft"
            value={doc.roadworthiness}
            options={ROADWORTHINESS_OPTIONS}
            hint={
              <InfoTip label="Fahrbereitschaft">
                Wird ein Zustand gewählt, erscheint am Ende des Berichts ein deutlich abgesetzter
                Hinweis-Kasten auf dem PDF.
              </InfoTip>
            }
            onChange={(roadworthiness) => onChange({ ...doc, roadworthiness })}
          />
        </div>
        <TextAreaField
          label="Berichtstext"
          value={doc.body}
          rows={14}
          placeholder="Befund, durchgeführte Prüfungen, Messwerte und Hinweise zum Fahrzeug …"
          hint={
            <InfoTip label="Formatierung im PDF">
              Nummerierte Überschriften (z. B. „1. Technischer Befund“) werden im PDF automatisch
              fett gesetzt; Zeilen mit „- “ erscheinen als eingerückte Aufzählung.
            </InfoTip>
          }
          onCommit={(body) => onChange({ ...doc, body })}
        />
        <div className="form-grid">
          <CheckField
            label="Unterschrifts- & Stempelblock drucken"
            checked={doc.showSignature}
            hint={
              <InfoTip label="Unterschriftsblock">
                Setzt Ort, Datum, Unterschriftslinie und Platz für den Firmenstempel untrennbar ans
                Ende des Berichts.
              </InfoTip>
            }
            onChange={(showSignature) => onChange({ ...doc, showSignature })}
          />
          {doc.showSignature && (
            <TextField
              className="is-grow"
              label="Aussteller / Prüfer"
              value={doc.examiner}
              placeholder="z. B. Matthias Weber · Service Werkstatt (leer = Betriebsname)"
              onCommit={(examiner) => onChange({ ...doc, examiner })}
            />
          )}
        </div>
      </section>

      <section className="invoice-card" aria-labelledby="report-photos-title">
        <div className="invoice-card-heading">
          <h3 id="report-photos-title">
            Foto-Anlage{detail.photos.length > 0 ? ` (${detail.photos.length})` : ""}
          </h3>
          <div className="report-photo-actions">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={photosBusy}
              onClick={onOpenPhonePhotos}
            >
              Fotos per Handy (QR)
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={photosBusy}
              onClick={onPickComputerPhotos}
            >
              Vom Computer …
            </button>
          </div>
        </div>

        {detail.photos.length === 0 ? (
          <p className="customer-empty-note">
            Noch keine Fotos angehängt. Mit „Fotos per Handy (QR)“ kannst du direkt am Fahrzeug
            mehrere Fotos (z. B. Tacho, FIN, Schadensbild) aufnehmen und auf einmal übertragen – sie
            werden automatisch als Foto-Anlage ans Ende des PDFs gedruckt.
          </p>
        ) : (
          <ul className="report-photo-grid" aria-label="Angehängte Fotos">
            {detail.photos.map((photo, index) => (
              <li key={photo.id} className="report-photo-card">
                <div className="report-photo-thumb">
                  <img
                    src={photo.dataUrl}
                    alt={photo.caption || `Foto ${index + 1}`}
                    draggable={false}
                  />
                  <span className="report-photo-index">Foto {index + 1}</span>
                  <button
                    type="button"
                    className="icon-button report-photo-remove"
                    aria-label={`Foto ${index + 1} entfernen`}
                    title="Foto entfernen"
                    disabled={photosBusy}
                    onClick={() => onDeletePhoto(photo.id)}
                  >
                    <svg
                      aria-hidden="true"
                      width="14"
                      height="14"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M18 6 6 18" />
                      <path d="m6 6 12 12" />
                    </svg>
                  </button>
                </div>
                <TextField
                  label={`Bildunterschrift Foto ${index + 1}`}
                  hideLabel
                  value={photo.caption}
                  maxLength={200}
                  placeholder="Bildunterschrift (z. B. Tacho / Schaden)"
                  onCommit={(caption) => onUpdatePhotoCaption(photo.id, caption)}
                />
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
