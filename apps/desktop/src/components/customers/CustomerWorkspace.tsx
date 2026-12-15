import { useEffect, useId, useRef, useState } from "react";
import type { FormEvent } from "react";
import * as api from "../../api";
import { toApiError } from "../../api";
import { formatInvoiceDate, invoiceState, invoiceTitle } from "../../invoices";
import { formatCents } from "../../money";
import { useFeedback } from "../../state/feedback";
import { HeaderActions, HeaderStart } from "../../state/headerSlots";
import { useWorkshop } from "../../state/WorkshopProvider";
import type { Customer, CustomerDetail, CustomerInput } from "../../types";
import { InvoiceStateBadge } from "../invoices/InvoicePreview";
import { TextAreaField, TextField } from "../invoices/fields";
import { CustomerMergeDialog } from "./CustomerMergeDialog";
import { CustomerVehiclesCard } from "./CustomerVehiclesCard";

const EMPTY_INPUT: CustomerInput = {
  name: "",
  extra: "",
  street: "",
  zip: "",
  city: "",
  phone: "",
  email: "",
  note: "",
};

function inputFromCustomer(customer: Customer): CustomerInput {
  return {
    name: customer.name,
    extra: customer.extra,
    street: customer.street,
    zip: customer.zip,
    city: customer.city,
    phone: customer.phone,
    email: customer.email,
    note: customer.note,
  };
}

function BackButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="icon-button" aria-label="Zurück zur Liste" onClick={onClick}>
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
        <path d="m12 19-7-7 7-7" />
        <path d="M19 12H5" />
      </svg>
    </button>
  );
}

interface NewCustomerFormProps {
  onClose: () => void;
  onCreated: (id: string) => void;
}

/** Formular zum Anlegen eines neuen Kunden. */
export function NewCustomerWorkspace({ onClose, onCreated }: NewCustomerFormProps) {
  const { customers } = useWorkshop();
  const [form, setForm] = useState<CustomerInput>(EMPTY_INPUT);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const formId = useId();
  const nameId = useId();
  const extraId = useId();
  const streetId = useId();
  const zipId = useId();
  const cityId = useId();
  const phoneId = useId();
  const emailId = useId();
  const noteId = useId();

  function update(patch: Partial<CustomerInput>) {
    setForm((current) => ({ ...current, ...patch }));
    setError(null);
    for (const key of Object.keys(patch)) {
      if (errors[key] !== undefined) {
        setErrors((current) => {
          const next = { ...current };
          delete next[key];
          return next;
        });
      }
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (form.name.trim() === "") {
      setErrors({ name: "Name darf nicht leer sein" });
      return;
    }
    setBusy(true);
    setError(null);
    setErrors({});
    try {
      const created = await api.createCustomer(form);
      await customers.refreshSuggestions();
      onCreated(created.id);
    } catch (err) {
      const apiError = toApiError(err);
      if (apiError.field !== undefined) setErrors({ [apiError.field]: apiError.message });
      else setError(apiError.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="customer-workspace" aria-label="Neuer Kunde">
      <HeaderStart>
        <BackButton onClick={onClose} />
        <div className="header-heading">
          <h2>Neuer Kunde</h2>
          <p>Stammdaten und Anschrift anlegen</p>
        </div>
      </HeaderStart>
      <HeaderActions>
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose}>
          Abbrechen
        </button>
        <button type="submit" form={formId} className="btn btn-primary" disabled={busy}>
          Kunde anlegen
        </button>
      </HeaderActions>

      <form id={formId} className="customer-new-form" onSubmit={(event) => void handleSubmit(event)}>
        {error !== null && (
          <p role="alert" className="backup-message is-error">
            {error}
          </p>
        )}
        <section className="invoice-card" aria-labelledby="new-customer-master-title">
          <h3 id="new-customer-master-title">Stammdaten &amp; Anschrift</h3>
          <div className="form-grid">
            <div className={errors.name ? "form-field is-grow has-error" : "form-field is-grow"}>
              <span className="form-field-label">
                <label htmlFor={nameId}>Name</label>
              </span>
              <input
                id={nameId}
                value={form.name}
                placeholder="Name oder Firma"
                autoFocus
                autoComplete="off"
                aria-invalid={errors.name !== undefined}
                onChange={(event) => update({ name: event.target.value })}
              />
              {errors.name && (
                <span className="field-error" role="alert">
                  {errors.name}
                </span>
              )}
            </div>
            <div className="form-field is-grow">
              <span className="form-field-label">
                <label htmlFor={extraId}>Zusatz</label>
              </span>
              <input
                id={extraId}
                value={form.extra}
                placeholder="z. B. GmbH & Co. KG, z. Hd."
                autoComplete="off"
                onChange={(event) => update({ extra: event.target.value })}
              />
            </div>
            <div className="form-field is-wide">
              <span className="form-field-label">
                <label htmlFor={streetId}>Straße und Hausnummer</label>
              </span>
              <input
                id={streetId}
                value={form.street}
                autoComplete="off"
                onChange={(event) => update({ street: event.target.value })}
              />
            </div>
            <div className="form-field is-small">
              <span className="form-field-label">
                <label htmlFor={zipId}>PLZ</label>
              </span>
              <input
                id={zipId}
                value={form.zip}
                maxLength={12}
                inputMode="numeric"
                autoComplete="off"
                onChange={(event) => update({ zip: event.target.value })}
              />
            </div>
            <div className="form-field is-grow">
              <span className="form-field-label">
                <label htmlFor={cityId}>Ort</label>
              </span>
              <input
                id={cityId}
                value={form.city}
                autoComplete="off"
                onChange={(event) => update({ city: event.target.value })}
              />
            </div>
          </div>
        </section>

        <section className="invoice-card" aria-labelledby="new-customer-contact-title">
          <h3 id="new-customer-contact-title">Kontakt &amp; Notiz</h3>
          <div className="form-grid">
            <div className="form-field is-grow">
              <span className="form-field-label">
                <label htmlFor={phoneId}>Telefon</label>
              </span>
              <input
                id={phoneId}
                value={form.phone}
                inputMode="tel"
                autoComplete="off"
                onChange={(event) => update({ phone: event.target.value })}
              />
            </div>
            <div className="form-field is-grow">
              <span className="form-field-label">
                <label htmlFor={emailId}>E-Mail</label>
              </span>
              <input
                id={emailId}
                value={form.email}
                inputMode="email"
                autoComplete="off"
                onChange={(event) => update({ email: event.target.value })}
              />
            </div>
            <div className="form-field is-wide">
              <span className="form-field-label">
                <label htmlFor={noteId}>Notiz</label>
              </span>
              <textarea
                id={noteId}
                rows={3}
                value={form.note}
                placeholder="z. B. Ansprechpartner, Zahlungshinweis, Fuhrpark"
                onChange={(event) => update({ note: event.target.value })}
              />
            </div>
          </div>
        </section>
      </form>
    </section>
  );
}

interface CustomerWorkspaceProps {
  id: string;
  onClose: () => void;
  onOpen: (id: string) => void;
}

/**
 * Kundenakte: links die Stammdaten (speichern beim Verlassen des Feldes),
 * rechts alle Fahrzeuge, Rechnungen und offenen Beträge dieses Kunden.
 */
export function CustomerWorkspace({ id, onClose, onOpen }: CustomerWorkspaceProps) {
  const { vehicles, payments, invoices, reports, customers } = useWorkshop();
  const { showUndo, clearUndo, showNotice } = useFeedback();
  const [detail, setDetail] = useState<CustomerDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [mergeOpen, setMergeOpen] = useState(false);
  const alive = useRef(true);

  async function load() {
    setLoadError(null);
    try {
      const loaded = await api.getCustomer(id);
      if (alive.current) setDetail(loaded);
    } catch (err) {
      if (alive.current) setLoadError(toApiError(err).message);
    }
  }

  useEffect(() => {
    alive.current = true;
    void load();
    return () => {
      alive.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  async function change(patch: Partial<CustomerInput>) {
    if (detail === null) return;
    const previous = detail;
    const nextInput: CustomerInput = { ...inputFromCustomer(detail.customer), ...patch };
    setError(null);
    setErrors({});
    setDetail({ ...detail, customer: { ...detail.customer, ...nextInput } });
    try {
      const saved = await api.updateCustomer(id, nextInput);
      await customers.refreshSuggestions();
      if (!alive.current) return;
      // Bei Namensänderung können sich zugeordnete Vorgänge ändern – neu laden.
      if (saved.name !== previous.customer.name) {
        await load();
      } else {
        setDetail((current) => (current === null ? current : { ...current, customer: saved }));
      }
    } catch (err) {
      if (!alive.current) return;
      const apiError = toApiError(err);
      setDetail(previous);
      if (apiError.field !== undefined) setErrors({ [apiError.field]: apiError.message });
      else setError(apiError.message);
    }
  }

  async function archive() {
    if (detail === null) return;
    setBusy(true);
    setError(null);
    const name = detail.customer.name;
    try {
      await api.archiveCustomer(id);
      await customers.refreshSuggestions();
      onClose();
      showUndo(`Kunde „${name}“ entfernt`, () => {
        clearUndo();
        void api
          .restoreCustomer(id)
          .then(async () => {
            await customers.refreshSuggestions();
            onOpen(id);
          })
          .catch((err) => showNotice(toApiError(err).message));
      });
    } catch (err) {
      if (alive.current) setError(toApiError(err).message);
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  if (detail === null) {
    return (
      <section className="customer-workspace" aria-label="Kunde">
        <HeaderStart>
          <BackButton onClick={onClose} />
          <div className="header-heading">
            <h2>Kunde</h2>
          </div>
        </HeaderStart>
        {loadError === null ? (
          <p className="history-state">Kunde wird geladen …</p>
        ) : (
          <div className="load-error history-state" role="alert">
            <span>{loadError}</span>
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              Zurück zur Liste
            </button>
          </div>
        )}
      </section>
    );
  }

  const customer = detail.customer;
  const location = [customer.zip, customer.city].filter(Boolean).join(" ");
  const subtitle = [customer.extra, location, customer.phone].filter(Boolean).join(" · ");
  const openCents = detail.openPayments.reduce((sum, entry) => sum + entry.amountCents, 0);

  return (
    <section className="customer-workspace" aria-label={customer.name}>
      <HeaderStart>
        <BackButton onClick={onClose} />
        <div className="header-heading">
          <h2>{customer.name}</h2>
          <p>{subtitle || "Noch ohne Anschrift oder Kontakt"}</p>
        </div>
      </HeaderStart>
      <HeaderActions>
        <button
          type="button"
          className="btn btn-secondary"
          disabled={busy}
          onClick={() => setMergeOpen(true)}
        >
          Zusammenführen …
        </button>
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void archive()}>
          Entfernen
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          disabled={busy}
          onClick={() => void reports.startFromCustomer(customer.id)}
        >
          + Bericht
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy}
          onClick={() => void invoices.startFromCustomer(customer.id)}
        >
          + Rechnung
        </button>
      </HeaderActions>

      <div className="customer-layout">
        <div className="customer-side">
          {error !== null && (
            <p role="alert" className="backup-message is-error">
              {error}
            </p>
          )}
          <section className="invoice-card" aria-labelledby="customer-master-title">
            <h3 id="customer-master-title">Stammdaten &amp; Anschrift</h3>
            <div className="form-grid">
              <TextField
                className="is-grow"
                label="Name"
                value={customer.name}
                error={errors.name}
                onCommit={(name) => void change({ name })}
              />
              <TextField
                className="is-grow"
                label="Zusatz"
                value={customer.extra}
                placeholder="z. B. GmbH & Co. KG, z. Hd."
                onCommit={(extra) => void change({ extra })}
              />
              <TextField
                className="is-wide"
                label="Straße und Hausnummer"
                value={customer.street}
                onCommit={(street) => void change({ street })}
              />
              <TextField
                className="is-small"
                label="PLZ"
                value={customer.zip}
                maxLength={12}
                inputMode="numeric"
                onCommit={(zip) => void change({ zip })}
              />
              <TextField
                className="is-grow"
                label="Ort"
                value={customer.city}
                onCommit={(city) => void change({ city })}
              />
            </div>
          </section>

          <section className="invoice-card" aria-labelledby="customer-contact-title">
            <h3 id="customer-contact-title">Kontakt &amp; Notiz</h3>
            <div className="form-grid">
              <TextField
                className="is-grow"
                label="Telefon"
                value={customer.phone}
                inputMode="tel"
                onCommit={(phone) => void change({ phone })}
              />
              <TextField
                className="is-grow"
                label="E-Mail"
                value={customer.email}
                inputMode="email"
                onCommit={(email) => void change({ email })}
              />
            </div>
            <TextAreaField
              label="Notiz"
              value={customer.note}
              rows={3}
              placeholder="z. B. Ansprechpartner, Zahlungshinweis, Fuhrpark"
              onCommit={(note) => void change({ note })}
            />
          </section>
        </div>

        <div className="customer-records">
          <CustomerVehiclesCard
            customerId={customer.id}
            vehicles={detail.vehicles}
            onReload={async () => {
              await Promise.all([load(), customers.refreshSuggestions()]);
            }}
            onStartInvoice={(vehicleId) => void invoices.startFromCustomerVehicle(vehicleId)}
            onStartReport={(vehicleId) => void reports.startFromCustomerVehicle(vehicleId)}
            onAddToWorkshop={(vehicle) => void vehicles.addFromCustomerVehicle(customer.name, vehicle)}
          />

          <section className="invoice-card" aria-labelledby="customer-invoices-title">
            <div className="invoice-card-heading">
              <h3 id="customer-invoices-title">Rechnungen</h3>
              <span className="invoice-card-note">{detail.invoices.length}</span>
            </div>
            {detail.invoices.length === 0 ? (
              <p className="customer-empty-note">Noch keine Rechnungen für diesen Kunden.</p>
            ) : (
              <ul className="customer-record-list">
                {detail.invoices.map((invoice) => {
                  const state = invoiceState(invoice);
                  return (
                    <li key={invoice.id} className="customer-record-row">
                      <button
                        type="button"
                        className="customer-invoice-link"
                        onClick={() => invoices.open(invoice.id)}
                      >
                        <span className="customer-record-main">
                          <strong>{invoiceTitle(invoice)}</strong>
                          <span>
                            {[
                              formatInvoiceDate(invoice.invoiceDate),
                              invoice.licensePlate || invoice.vehicleName,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </span>
                        </span>
                        <span className="customer-invoice-meta">
                          <strong>{formatCents(invoice.grossCents)}</strong>
                          <InvoiceStateBadge state={state} />
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section className="invoice-card" aria-labelledby="customer-reports-title">
            <div className="invoice-card-heading">
              <h3 id="customer-reports-title">Berichte</h3>
              <span className="invoice-card-note">{detail.reports.length}</span>
            </div>
            {detail.reports.length === 0 ? (
              <p className="customer-empty-note">Noch keine Berichte für diesen Kunden.</p>
            ) : (
              <ul className="customer-record-list">
                {detail.reports.map((report) => {
                  const title = report.title.trim() === "" ? "Fahrzeugbericht" : report.title;
                  return (
                    <li key={report.id} className="customer-record-row">
                      <button
                        type="button"
                        className="customer-invoice-link"
                        onClick={() => reports.open(report.id)}
                      >
                        <span className="customer-record-main">
                          <strong>{title}</strong>
                          <span>
                            {[
                              formatInvoiceDate(report.reportDate),
                              report.licensePlate || report.vehicleName,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </span>
                        </span>
                        <span className="customer-invoice-meta">
                          <span className="invoice-badge">Bericht</span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {detail.openPayments.length > 0 && (
            <section className="invoice-card" aria-labelledby="customer-payments-title">
              <div className="invoice-card-heading">
                <h3 id="customer-payments-title">Offene Zahlungen</h3>
                <span className="invoice-card-note">{formatCents(openCents)}</span>
              </div>
              <ul className="customer-record-list">
                {detail.openPayments.map((payment) => (
                  <li key={payment.id} className="customer-record-row">
                    <div className="customer-record-main">
                      <strong>{payment.note || payment.vehicleName || "Offener Betrag"}</strong>
                      <span>
                        {[payment.licensePlate, payment.invoiceNumber].filter(Boolean).join(" · ") ||
                          "Ohne Rechnung"}
                      </span>
                    </div>
                    <strong className="history-money">{formatCents(payment.amountCents)}</strong>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>
      {mergeOpen && (
        <CustomerMergeDialog
          target={customer}
          onMerged={(merged, sourceName) => {
            setMergeOpen(false);
            setDetail(merged);
            void Promise.all([
              customers.refreshSuggestions(),
              vehicles.refresh(),
              payments.refresh(),
            ]);
            showNotice(`„${sourceName}“ mit „${merged.customer.name}“ zusammengeführt.`);
          }}
          onClose={() => setMergeOpen(false)}
        />
      )}
    </section>
  );
}
