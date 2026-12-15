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
  VehicleReportDetail,
  VehicleReportDoc,
} from "../../types";
import { CustomerAutocomplete } from "../CustomerAutocomplete";
import { GermanDatePicker } from "../GermanDatePicker";
import { InfoTip } from "../InfoTip";
import { TextAreaField, TextField } from "../invoices/fields";

interface ReportEditorProps {
  detail: VehicleReportDetail;
  customers: CustomerSuggestion[];
  recipients: InvoiceRecipientSuggestion[];
  onChange: (doc: VehicleReportDoc) => void;
  onCustomerSynced?: () => void;
}

const ADDRESS_PREFIX = "anschrift:";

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
        <h3 id="report-content-title">Bericht</h3>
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
        </div>
        <TextAreaField
          label="Berichtstext"
          value={doc.body}
          rows={12}
          placeholder="Befund, durchgeführte Arbeiten, Hinweise zum Fahrzeug …"
          onCommit={(body) => onChange({ ...doc, body })}
        />
      </section>
    </div>
  );
}
