import { useId, useState } from "react";
import type { FormEvent } from "react";
import * as api from "../../api";
import { toApiError } from "../../api";
import { useFeedback } from "../../state/feedback";
import type { CustomerVehicle, CustomerVehicleInput } from "../../types";

const EMPTY_VEHICLE: CustomerVehicleInput = {
  vehicleName: "",
  licensePlate: "",
  vin: "",
  firstRegistration: "",
  note: "",
};

function inputFromVehicle(vehicle: CustomerVehicle): CustomerVehicleInput {
  return {
    vehicleName: vehicle.vehicleName,
    licensePlate: vehicle.licensePlate,
    vin: vehicle.vin,
    firstRegistration: vehicle.firstRegistration,
    note: vehicle.note,
  };
}

interface VehicleFormProps {
  initial: CustomerVehicleInput;
  submitLabel: string;
  busy: boolean;
  error: string | null;
  onSubmit: (input: CustomerVehicleInput) => void;
  onCancel: () => void;
}

function VehicleInlineForm({
  initial,
  submitLabel,
  busy,
  error,
  onSubmit,
  onCancel,
}: VehicleFormProps) {
  const [form, setForm] = useState<CustomerVehicleInput>(initial);
  const nameId = useId();
  const plateId = useId();
  const vinId = useId();
  const regId = useId();
  const noteId = useId();

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    onSubmit(form);
  }

  return (
    <form className="customer-vehicle-form" onSubmit={handleSubmit}>
      {error !== null && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      <div className="form-grid">
        <div className="form-field is-grow">
          <span className="form-field-label">
            <label htmlFor={nameId}>Fahrzeug</label>
          </span>
          <input
            id={nameId}
            value={form.vehicleName}
            placeholder="z. B. VW Crafter, Audi A4"
            autoFocus
            autoComplete="off"
            onChange={(event) => setForm((current) => ({ ...current, vehicleName: event.target.value }))}
          />
        </div>
        <div className="form-field">
          <span className="form-field-label">
            <label htmlFor={plateId}>Kennzeichen</label>
          </span>
          <input
            id={plateId}
            value={form.licensePlate}
            placeholder="IN-BH 24"
            maxLength={20}
            autoComplete="off"
            onChange={(event) =>
              setForm((current) => ({ ...current, licensePlate: event.target.value }))
            }
          />
        </div>
        <div className="form-field is-grow">
          <span className="form-field-label">
            <label htmlFor={vinId}>FIN</label>
          </span>
          <input
            id={vinId}
            value={form.vin}
            maxLength={25}
            autoComplete="off"
            onChange={(event) => setForm((current) => ({ ...current, vin: event.target.value }))}
          />
        </div>
        <div className="form-field is-small">
          <span className="form-field-label">
            <label htmlFor={regId}>Erstzulassung</label>
          </span>
          <input
            id={regId}
            value={form.firstRegistration}
            placeholder="TT.MM.JJJJ"
            maxLength={12}
            autoComplete="off"
            onChange={(event) =>
              setForm((current) => ({ ...current, firstRegistration: event.target.value }))
            }
          />
        </div>
        <div className="form-field is-wide">
          <span className="form-field-label">
            <label htmlFor={noteId}>Notiz</label>
          </span>
          <input
            id={noteId}
            value={form.note}
            placeholder="z. B. Winterreifen eingelagert, Anhängerkupplung"
            autoComplete="off"
            onChange={(event) => setForm((current) => ({ ...current, note: event.target.value }))}
          />
        </div>
      </div>
      <div className="customer-vehicle-form-actions">
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
          {submitLabel}
        </button>
        <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={onCancel}>
          Abbrechen
        </button>
      </div>
    </form>
  );
}

interface CustomerVehiclesCardProps {
  customerId: string;
  vehicles: CustomerVehicle[];
  onReload: () => Promise<void>;
  onStartInvoice: (customerVehicleId: string) => void;
  /** Startet einen Fahrzeugbericht für dieses Stammfahrzeug. */
  onStartReport?: (customerVehicleId: string) => void;
  /** Übernimmt das Stammfahrzeug direkt in die aktive Werkstattliste. */
  onAddToWorkshop?: (vehicle: CustomerVehicle) => void;
}

/**
 * Stammfahrzeuge eines Kunden: beliebig viele Fahrzeuge anlegen, bearbeiten,
 * entfernen (mit Rückgängig) und mit einem Klick eine Rechnung dafür starten.
 */
export function CustomerVehiclesCard({
  customerId,
  vehicles,
  onReload,
  onStartInvoice,
  onStartReport,
  onAddToWorkshop,
}: CustomerVehiclesCardProps) {
  const { showUndo, clearUndo, showNotice } = useFeedback();
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  async function handleCreate(input: CustomerVehicleInput) {
    if (input.vehicleName.trim() === "" && input.licensePlate.trim() === "") {
      setFormError("Fahrzeug oder Kennzeichen angeben");
      return;
    }
    setBusy(true);
    setFormError(null);
    try {
      await api.createCustomerVehicle(customerId, input);
      setAdding(false);
      await onReload();
    } catch (err) {
      setFormError(toApiError(err).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleUpdate(id: string, input: CustomerVehicleInput) {
    if (input.vehicleName.trim() === "" && input.licensePlate.trim() === "") {
      setFormError("Fahrzeug oder Kennzeichen angeben");
      return;
    }
    setBusy(true);
    setFormError(null);
    try {
      await api.updateCustomerVehicle(id, input);
      setEditingId(null);
      await onReload();
    } catch (err) {
      setFormError(toApiError(err).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleArchive(vehicle: CustomerVehicle) {
    setBusy(true);
    setFormError(null);
    const label = [vehicle.vehicleName, vehicle.licensePlate].filter(Boolean).join(" · ") || "Fahrzeug";
    try {
      await api.archiveCustomerVehicle(vehicle.id);
      if (editingId === vehicle.id) setEditingId(null);
      await onReload();
      showUndo(`Fahrzeug „${label}“ entfernt`, () => {
        clearUndo();
        void api
          .restoreCustomerVehicle(vehicle.id)
          .then(() => onReload())
          .catch((err) => showNotice(toApiError(err).message));
      });
    } catch (err) {
      showNotice(toApiError(err).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="invoice-card" aria-labelledby="customer-vehicles-title">
      <div className="invoice-card-heading">
        <h3 id="customer-vehicles-title">Fahrzeuge</h3>
        <span className="customer-count-pill">{vehicles.length}</span>
        {!adding && (
          <button
            type="button"
            className="btn btn-secondary btn-sm customer-card-action"
            onClick={() => {
              setEditingId(null);
              setFormError(null);
              setAdding(true);
            }}
          >
            + Fahrzeug
          </button>
        )}
      </div>

      {adding && (
        <VehicleInlineForm
          initial={EMPTY_VEHICLE}
          submitLabel="Fahrzeug speichern"
          busy={busy}
          error={formError}
          onSubmit={(input) => void handleCreate(input)}
          onCancel={() => {
            setAdding(false);
            setFormError(null);
          }}
        />
      )}

      {vehicles.length === 0 ? (
        !adding && (
          <p className="customer-empty-note">
            Noch keine Fahrzeuge gespeichert. Mit „+ Fahrzeug“ kannst du eins oder mehrere
            Fahrzeuge dieses Kunden anlegen.
          </p>
        )
      ) : (
        <ul className="customer-record-list">
          {vehicles.map((vehicle) => {
            const isEditing = editingId === vehicle.id;
            const title = vehicle.vehicleName || vehicle.licensePlate || "Fahrzeug";
            const meta = [
              vehicle.vehicleName ? vehicle.licensePlate : "",
              vehicle.vin ? `FIN ${vehicle.vin}` : "",
              vehicle.firstRegistration ? `EZ ${vehicle.firstRegistration}` : "",
              vehicle.note,
            ]
              .filter(Boolean)
              .join(" · ");

            if (isEditing) {
              return (
                <li key={vehicle.id} className="customer-record-row is-editing">
                  <VehicleInlineForm
                    initial={inputFromVehicle(vehicle)}
                    submitLabel="Änderungen speichern"
                    busy={busy}
                    error={formError}
                    onSubmit={(input) => void handleUpdate(vehicle.id, input)}
                    onCancel={() => {
                      setEditingId(null);
                      setFormError(null);
                    }}
                  />
                </li>
              );
            }

            return (
              <li key={vehicle.id} className="customer-record-row">
                <div className="customer-record-main">
                  <strong>{title}</strong>
                  {meta !== "" && <span>{meta}</span>}
                </div>
                <div className="customer-record-actions">
                  {onAddToWorkshop !== undefined && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      title="Fahrzeug in die aktive Werkstattliste übernehmen"
                      disabled={busy}
                      onClick={() => onAddToWorkshop(vehicle)}
                    >
                      In Werkstatt
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={busy}
                    onClick={() => onStartInvoice(vehicle.id)}
                  >
                    Rechnung
                  </button>
                  {onStartReport !== undefined && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={busy}
                      onClick={() => onStartReport(vehicle.id)}
                    >
                      Bericht
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={busy}
                    onClick={() => {
                      setAdding(false);
                      setFormError(null);
                      setEditingId(vehicle.id);
                    }}
                  >
                    Bearbeiten
                  </button>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`${title} entfernen`}
                    title="Fahrzeug entfernen"
                    disabled={busy}
                    onClick={() => void handleArchive(vehicle)}
                  >
                    <svg
                      aria-hidden="true"
                      width="16"
                      height="16"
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
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
