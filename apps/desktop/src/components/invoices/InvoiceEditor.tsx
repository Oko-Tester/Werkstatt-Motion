import { useEffect, useRef, useState } from "react";
import * as api from "../../api";
import { toApiError } from "../../api";
import { PAYMENT_METHOD_LABELS, formatTaxRate } from "../../invoices";
import { formatCents } from "../../money";
import { useWorkshop } from "../../state/WorkshopProvider";
import type {
  Customer,
  CustomerSuggestion,
  CustomerVehicle,
  InvoiceCatalogEntry,
  InvoiceDetail,
  InvoiceDoc,
  InvoicePaymentMethod,
  InvoiceRecipient,
  InvoiceRecipientSuggestion,
} from "../../types";
import { CustomerAutocomplete } from "../CustomerAutocomplete";
import { GermanDatePicker } from "../GermanDatePicker";
import { InfoTip } from "../InfoTip";
import { InvoiceItemsEditor } from "./InvoiceItemsEditor";
import { IntegerField, SelectField, TextAreaField, TextField } from "./fields";

interface InvoiceEditorProps {
  detail: InvoiceDetail;
  /** Kunden aus der Fahrzeugliste. */
  customers: CustomerSuggestion[];
  /** Anschriften aus früheren Rechnungen. */
  recipients: InvoiceRecipientSuggestion[];
  catalog: InvoiceCatalogEntry[];
  defaultTaxRateBp: number;
  onChange: (doc: InvoiceDoc) => void;
  onOpenSettings: () => void;
  /** Wird gerufen, nachdem Angaben aus dem Entwurf in die Kundenakte übernommen wurden. */
  onCustomerSynced?: () => void;
}

const PAYMENT_OPTIONS = (Object.keys(PAYMENT_METHOD_LABELS) as InvoicePaymentMethod[]).map(
  (value) => ({ value, label: PAYMENT_METHOD_LABELS[value] }),
);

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

/** Das Formular eines Entwurfs: Kunde, Fahrzeug, Daten, Positionen und Texte. */
export function InvoiceEditor({
  detail,
  customers,
  recipients,
  catalog,
  defaultTaxRateBp,
  onChange,
  onOpenSettings,
  onCustomerSynced,
}: InvoiceEditorProps) {
  const { customerIdsByName } = useWorkshop();
  const doc = detail.doc;
  const editorRef = useRef<HTMLDivElement>(null);
  const highlightRef = useRef<{ element: HTMLElement | null; timer: number | null }>({
    element: null,
    timer: null,
  });

  useEffect(
    () => () => {
      if (highlightRef.current.timer !== null) {
        window.clearTimeout(highlightRef.current.timer);
      }
      highlightRef.current.element?.classList.remove("is-check-target");
    },
    [],
  );

  function findCheckElement(field: string): HTMLElement | null {
    const root = editorRef.current;
    if (root === null) return null;
    const candidates = root.querySelectorAll<HTMLElement>("[data-check-field]");
    for (const element of candidates) {
      if (element.dataset.checkField === field) return element;
    }
    return null;
  }

  /** Scrollt zum beanstandeten Feld/Bereich, hebt ihn kurz hervor und setzt den Fokus. */
  function revealCheckField(field: string) {
    let targetField = field;
    if (field === "recipient.street") {
      if (doc.recipient.street.trim() === "") targetField = "recipient.street";
      else if (doc.recipient.zip.trim() === "") targetField = "recipient.zip";
      else if (doc.recipient.city.trim() === "") targetField = "recipient.city";
    }

    const target = findCheckElement(targetField) ?? findCheckElement(field);
    if (target === null) return;

    if (highlightRef.current.timer !== null) {
      window.clearTimeout(highlightRef.current.timer);
      highlightRef.current.timer = null;
    }
    highlightRef.current.element?.classList.remove("is-check-target");

    // Reflow sorgt dafür, dass die Animation auch bei erneutem Klick sauber neu startet.
    void target.offsetWidth;
    target.classList.add("is-check-target");
    highlightRef.current.element = target;
    highlightRef.current.timer = window.setTimeout(() => {
      target.classList.remove("is-check-target");
      highlightRef.current.element = null;
      highlightRef.current.timer = null;
    }, 2200);

    target.scrollIntoView?.({ behavior: "smooth", block: "center" });

    let focusContainer: HTMLElement = target;
    if (field === "items") {
      const blankItem = doc.items.find((item) => item.description.trim() === "");
      if (blankItem !== undefined) {
        focusContainer = findCheckElement(`items.${blankItem.id}.description`) ?? target;
      } else if (detail.totals.grossCents <= 0 && doc.items.length > 0) {
        focusContainer = findCheckElement(`items.${doc.items[0].id}.price`) ?? target;
      }
    }

    const focusable = focusContainer.matches("input, select, textarea, button")
      ? focusContainer
      : focusContainer.querySelector<HTMLElement>("input, select, textarea, button");
    if (focusable !== null) {
      try {
        focusable.focus({ preventScroll: true });
      } catch {
        focusable.focus();
      }
    }
  }
  const [matchedCustomer, setMatchedCustomer] = useState<Customer | null>(null);
  const [customerVehicles, setCustomerVehicles] = useState<CustomerVehicle[]>([]);
  const [syncingRecipient, setSyncingRecipient] = useState(false);
  const [recipientFeedback, setRecipientFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [syncingVehicle, setSyncingVehicle] = useState(false);
  const [vehicleFeedback, setVehicleFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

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
  }, [doc.recipient.name, doc.recipient.extra, doc.recipient.street, doc.recipient.zip, doc.recipient.city]);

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
    const docReg = cleanLine(doc.vehicle.firstRegistration);
    if (docName === "" && docPlate === "") return null;

    const match = findMatchingCustomerVehicle(customerVehicles, docName, docPlate);
    if (match === undefined) {
      return {
        mode: "create" as const,
        match: null,
        text: "Fahrzeug steht noch nicht in der Kundenakte.",
        button: "Fahrzeug beim Kunden speichern",
      };
    }
    const pairs: Array<[string, string]> = [
      [docName, cleanLine(match.vehicleName)],
      [docPlate, normalizePlate(match.licensePlate)],
      [docVin, normalizeVin(match.vin)],
      [docReg, cleanLine(match.firstRegistration)],
    ];
    const diffs = pairs.filter(([docVal, storedVal]) => docVal !== "" && docVal !== storedVal);
    if (diffs.length === 0) return null;
    const overwrites = diffs.some(([, storedVal]) => storedVal !== "");
    return {
      mode: overwrites ? ("overwrite" as const) : ("fill" as const),
      match,
      text: overwrites
        ? "Fahrzeugdaten weichen von der Kundenakte ab."
        : "Ergänzte Fahrzeugdaten fehlen noch in der Kundenakte.",
      button: overwrites ? "Beim Kunden aktualisieren" : "Beim Fahrzeug ergänzen",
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
      setRecipientFeedback({ kind: "ok", text: "In Kundenakte gespeichert." });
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
      const docName = cleanLine(doc.vehicle.name);
      const docPlate = normalizePlate(doc.vehicle.licensePlate);
      const docVin = normalizeVin(doc.vehicle.vin);
      const docReg = cleanLine(doc.vehicle.firstRegistration);
      if (vehicleSync.mode === "create" || vehicleSync.match === null) {
        const created = await api.createCustomerVehicle(matchedCustomer.id, {
          vehicleName: docName,
          licensePlate: docPlate,
          vin: docVin,
          firstRegistration: docReg,
          note: "",
        });
        setCustomerVehicles((prev) => [created, ...prev]);
        setVehicleFeedback({ kind: "ok", text: "Fahrzeug in Kundenakte gespeichert." });
      } else {
        const match = vehicleSync.match;
        const updated = await api.updateCustomerVehicle(match.id, {
          vehicleName: docName || match.vehicleName,
          licensePlate: docPlate || match.licensePlate,
          vin: docVin || match.vin,
          firstRegistration: docReg || match.firstRegistration,
          note: match.note,
        });
        setCustomerVehicles((prev) =>
          prev.map((entry) => (entry.id === updated.id ? updated : entry)),
        );
        setVehicleFeedback({ kind: "ok", text: "Fahrzeugdaten in Kundenakte aktualisiert." });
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

  // Vorschläge für den Kunden: zuerst Kunden mit ihrem Fahrzeug, dazu Anschriften aus
  // früheren Rechnungen, die in der Fahrzeugliste nicht (mehr) vorkommen.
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

  /** Kennt die App die Anschrift dieses Kunden schon, trägt sie sie ein. */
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

  function setVehicle(patch: Partial<InvoiceDoc["vehicle"]>) {
    onChange({ ...doc, vehicle: { ...doc.vehicle, ...patch } });
  }

  function selectCustomer(suggestion: CustomerSuggestion) {
    const recipient = withKnownAddress({
      // Ein anderer Kunde bringt seine eigene Anschrift mit, nicht die des vorigen.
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

  const blocking = detail.checks.filter((check) => check.blocking);
  const hints = detail.checks.filter((check) => !check.blocking);
  const errors: Record<string, string> = {};
  for (const check of blocking) errors[check.field] = check.message;

  const priceNote = detail.smallBusiness
    ? "Ohne Umsatzsteuer (§ 19 UStG)"
    : detail.pricesIncludeTax
      ? "Preise einschließlich Umsatzsteuer"
      : "Preise zuzüglich Umsatzsteuer";

  return (
    <div ref={editorRef} className="invoice-editor">
      {detail.checks.length > 0 && (
        <ul className="invoice-checks" aria-label="Hinweise zur Rechnung">
          {blocking.map((check) => (
            <li key={`${check.field}-${check.message}`} className="invoice-check is-blocking">
              <span>{check.message}</span>
              {check.field.startsWith("settings") ? (
                <button type="button" className="btn btn-secondary btn-sm" onClick={onOpenSettings}>
                  Einstellungen öffnen
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => revealCheckField(check.field)}
                >
                  Anzeigen
                </button>
              )}
            </li>
          ))}
          {hints.map((check) => (
            <li key={`${check.field}-${check.message}`} className="invoice-check">
              <span>{check.message}</span>
              {check.field.startsWith("settings") ? (
                <button type="button" className="btn btn-secondary btn-sm" onClick={onOpenSettings}>
                  Einstellungen öffnen
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => revealCheckField(check.field)}
                >
                  Anzeigen
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      <section className="invoice-card" aria-labelledby="invoice-customer-title">
        <h3 id="invoice-customer-title">Kunde</h3>
        <div className="form-grid">
          <div className="form-field is-grow" data-check-field="recipient.name">
            <span className="form-field-label">
              <span>Name</span>
            </span>
            <CustomerAutocomplete
              value={doc.recipient.name}
              label="Kunde"
              suggestions={suggestions}
              placeholder="Name oder Firma"
              onCommit={(name) => onChange({ ...doc, recipient: withKnownAddress({ ...doc.recipient, name }) })}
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
            dataField="recipient.street"
            value={doc.recipient.street}
            onCommit={(street) => setRecipient({ street })}
          />
          <TextField
            className="is-small"
            label="PLZ"
            dataField="recipient.zip"
            value={doc.recipient.zip}
            maxLength={12}
            inputMode="numeric"
            onCommit={(zip) => setRecipient({ zip })}
          />
          <TextField
            className="is-grow"
            label="Ort"
            dataField="recipient.city"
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

      <section className="invoice-card" aria-labelledby="invoice-vehicle-title">
        <div className="invoice-card-heading">
          <h3 id="invoice-vehicle-title">Fahrzeug</h3>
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
                  className={
                    isSelected ? "invoices-filter is-active" : "invoices-filter"
                  }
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
                Die Fahrzeug-Identifizierungsnummer steht im Fahrzeugschein im Feld E. Die App
                merkt sie sich für die nächste Rechnung zu diesem Fahrzeug.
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

      <section className="invoice-card" aria-labelledby="invoice-terms-title">
        <h3 id="invoice-terms-title">Rechnung</h3>
        <div className="form-grid">
          <GermanDatePicker
            label="Rechnungsdatum"
            value={doc.invoiceDate}
            restoreOnBlur
            onChange={(invoiceDate) => {
              if (invoiceDate !== "" && invoiceDate !== doc.invoiceDate) {
                onChange({ ...doc, invoiceDate });
              }
            }}
          />
          <GermanDatePicker
            label="Leistungsdatum"
            value={doc.serviceDate}
            restoreOnBlur
            onChange={(serviceDate) => {
              if (serviceDate !== "" && serviceDate !== doc.serviceDate) {
                onChange({ ...doc, serviceDate });
              }
            }}
          />
          <SelectField
            label="Zahlung"
            value={doc.paymentMethod}
            options={PAYMENT_OPTIONS}
            hint={
              <InfoTip label="Zahlung">
                Bei Überweisung steht der Betrag nach dem Stellen unter den offenen Zahlungen,
                bis er bezahlt ist. „Bar bezahlt“ und „Mit Karte bezahlt“ gelten sofort als
                bezahlt.
              </InfoTip>
            }
            onChange={(paymentMethod) => onChange({ ...doc, paymentMethod })}
          />
          {doc.paymentMethod === "transfer" && (
            <IntegerField
              label="Zahlungsziel (Tage)"
              value={doc.paymentTermDays}
              min={0}
              max={365}
              onCommit={(paymentTermDays) => onChange({ ...doc, paymentTermDays })}
            />
          )}
        </div>
      </section>

      <section
        className="invoice-card"
        aria-labelledby="invoice-items-title"
        data-check-field="items"
      >
        <div className="invoice-card-heading">
          <h3 id="invoice-items-title">Positionen</h3>
          <span className="invoice-card-note">{priceNote}</span>
        </div>
        <InvoiceItemsEditor
          items={doc.items}
          catalog={catalog}
          showTax={!detail.smallBusiness}
          defaultTaxRateBp={defaultTaxRateBp}
          errors={errors}
          onChange={(items) => onChange({ ...doc, items })}
        />
        <dl className="invoice-totals" aria-label="Summen">
          {!detail.smallBusiness && (
            <>
              <div>
                <dt>Nettobetrag</dt>
                <dd>{formatCents(detail.totals.netCents)}</dd>
              </div>
              {detail.totals.taxLines.map((line) => (
                <div key={line.rateBp}>
                  <dt>{formatTaxRate(line.rateBp)} Umsatzsteuer</dt>
                  <dd>{formatCents(line.taxCents)}</dd>
                </div>
              ))}
            </>
          )}
          <div className="is-total">
            <dt>Gesamtbetrag</dt>
            <dd>{formatCents(detail.totals.grossCents)}</dd>
          </div>
        </dl>
      </section>

      <section className="invoice-card" aria-labelledby="invoice-texts-title">
        <h3 id="invoice-texts-title">Texte</h3>
        <TextAreaField
          label="Über den Positionen"
          value={doc.intro}
          rows={2}
          onCommit={(intro) => onChange({ ...doc, intro })}
        />
        <TextAreaField
          label="Unter der Summe"
          value={doc.closing}
          rows={2}
          onCommit={(closing) => onChange({ ...doc, closing })}
        />
      </section>
    </div>
  );
}
