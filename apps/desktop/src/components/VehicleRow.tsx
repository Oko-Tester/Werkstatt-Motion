import { useRef, useState } from "react";
import type { DragEvent, FocusEvent, KeyboardEvent, ReactNode } from "react";
import type {
  CustomerSuggestion,
  VehicleColumnId,
  VehicleStatusField,
  VehicleTextField,
} from "../types";
import { AppointmentField } from "./AppointmentField";
import { CustomerAutocomplete } from "./CustomerAutocomplete";
import { InlineTextField } from "./InlineTextField";
import { StatusToggle } from "./StatusToggle";

export interface VehicleRowData {
  id: string;
  customerName: string;
  vehicleName: string;
  licensePlate: string;
  note: string;
  tuvRequired: boolean;
  partsOrdered: boolean;
  partsArrived: boolean;
  isDone: boolean;
  appointmentAt: string | null;
}

interface VehicleRowProps {
  vehicle: VehicleRowData;
  columnOrder: VehicleColumnId[];
  isDraft: boolean;
  autoFocus: boolean;
  isDragging: boolean;
  isDropTarget: boolean;
  errors?: Record<string, string>;
  customerSuggestions?: CustomerSuggestion[];
  /** ID des Kunden im Kundenverzeichnis, falls vorhanden (für den Direktsprung). */
  customerId?: string | null;
  onCommitText: (id: string, field: VehicleTextField, value: string) => void;
  onSelectCustomer?: (id: string, suggestion: CustomerSuggestion) => void;
  onOpenCustomer?: (customerId: string) => void;
  onAppointmentChange: (id: string, appointmentAt: string | null) => void;
  onToggleStatus: (id: string, field: VehicleStatusField, value: boolean) => void;
  onArchive: (id: string) => void;
  /** Öffnet die Rechnung zu diesem Fahrzeug oder legt den Entwurf an. */
  onInvoice?: (id: string) => void;
  /** Legt einen Fahrzeugbericht zu diesem Fahrzeug an und öffnet ihn. */
  onReport?: (id: string) => void;
  onRowLeave?: (id: string) => void;
  onDragStart: () => void;
  onDragEnd: () => void;
  onDragOver: () => void;
  onDrop: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
}

export function VehicleRow({
  vehicle,
  columnOrder,
  isDraft,
  autoFocus,
  isDragging,
  isDropTarget,
  errors,
  customerSuggestions = [],
  customerId = null,
  onCommitText,
  onSelectCustomer,
  onOpenCustomer,
  onAppointmentChange,
  onToggleStatus,
  onArchive,
  onInvoice,
  onReport,
  onRowLeave,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDrop,
  onMoveUp,
  onMoveDown,
}: VehicleRowProps) {
  const [dragEnabled, setDragEnabled] = useState(false);
  const rowRef = useRef<HTMLTableRowElement>(null);
  const rowName = vehicle.licensePlate || vehicle.customerName || "Neues Fahrzeug";
  const rowClassName = [
    "vehicle-row",
    vehicle.isDone ? "is-fertig" : "",
    isDragging ? "is-dragging" : "",
    isDropTarget ? "is-drop-target" : "",
  ]
    .filter(Boolean)
    .join(" ");

  function handleHandleKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === "ArrowUp") {
      event.preventDefault();
      onMoveUp();
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      onMoveDown();
    }
  }

  function handleDragOver(event: DragEvent<HTMLTableRowElement>) {
    if (isDraft) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    onDragOver();
  }

  function handleRowBlur(event: FocusEvent<HTMLTableRowElement>) {
    if (!onRowLeave) return;
    const next = event.relatedTarget;
    if (next instanceof Node && event.currentTarget.contains(next)) return;
    // Die Terminauswahl hängt als Portal im body, gehört aber zur Zeile: Der
    // Wechsel dorthin verlässt die Zeile nicht und darf sie nicht verwerfen.
    if (next instanceof Element && next.closest("[data-keeps-row-focus]") !== null) return;
    onRowLeave(vehicle.id);
  }

  // Nach dem Termin geht es in der neuen Zeile mit dem ersten fehlenden Feld weiter.
  function focusFirstMissingField() {
    const field =
      vehicle.customerName.trim() === ""
        ? "customerName"
        : vehicle.vehicleName.trim() === "" && vehicle.licensePlate.trim() === ""
          ? "vehicleName"
          : null;
    if (field === null) return;
    rowRef.current
      ?.querySelector<HTMLInputElement>(`td[data-column-id="${field}"] input`)
      ?.focus();
  }

  function changeAppointment(appointmentAt: string | null) {
    onAppointmentChange(vehicle.id, appointmentAt);
    if (isDraft && appointmentAt !== null) focusFirstMissingField();
  }

  function renderColumn(columnId: VehicleColumnId): ReactNode {
    switch (columnId) {
      case "appointmentAt":
        return (
          <AppointmentField
            vehicleId={vehicle.id}
            appointmentAt={vehicle.appointmentAt}
            customerName={vehicle.customerName}
            onChange={changeAppointment}
          />
        );
      case "customerName": {
        const input = (
          <CustomerAutocomplete
            value={vehicle.customerName}
            label="Kunde"
            placeholder="Kunde"
            suggestions={customerSuggestions}
            autoFocus={autoFocus}
            openOnFocus={isDraft}
            error={errors?.customerName}
            onCommit={(value) => onCommitText(vehicle.id, "customerName", value)}
            onSelect={
              onSelectCustomer !== undefined
                ? (suggestion) => onSelectCustomer(vehicle.id, suggestion)
                : undefined
            }
          />
        );
        if (isDraft || customerId === null || onOpenCustomer === undefined) {
          return input;
        }
        return (
          <div className="vehicle-customer-cell">
            {input}
            <button
              type="button"
              className="icon-button vehicle-customer-link"
              aria-label={`Kundenakte von ${vehicle.customerName} öffnen`}
              title="Kundenakte öffnen"
              onClick={() => onOpenCustomer(customerId)}
            >
              <svg
                aria-hidden="true"
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" />
                <circle cx="12" cy="7" r="4" />
              </svg>
            </button>
          </div>
        );
      }
      case "vehicleName":
        return (
          <InlineTextField
            value={vehicle.vehicleName}
            label="Fahrzeug"
            placeholder="Fahrzeug"
            error={errors?.vehicleName}
            onCommit={(value) => onCommitText(vehicle.id, "vehicleName", value)}
          />
        );
      case "licensePlate":
        return (
          <InlineTextField
            value={vehicle.licensePlate}
            label="Kennzeichen"
            placeholder="Kennzeichen"
            error={errors?.licensePlate}
            onCommit={(value) => onCommitText(vehicle.id, "licensePlate", value)}
          />
        );
      case "note":
        return (
          <InlineTextField
            value={vehicle.note}
            label={`Notiz (${rowName})`}
            placeholder="Notiz hinzufügen"
            previewOnHover
            editInPreview={!isDraft}
            error={errors?.note}
            onCommit={(value) => onCommitText(vehicle.id, "note", value)}
          />
        );
      case "tuvRequired":
        return (
          <StatusToggle
            checked={vehicle.tuvRequired}
            tone="attention"
            label={`TÜV nötig (${rowName})`}
            onChange={(value) => onToggleStatus(vehicle.id, "tuvRequired", value)}
          />
        );
      case "partsOrdered":
        return (
          <StatusToggle
            checked={vehicle.partsOrdered}
            tone="primary"
            label={`Teile bestellen (${rowName})`}
            onChange={(value) => onToggleStatus(vehicle.id, "partsOrdered", value)}
          />
        );
      case "partsArrived":
        return (
          <StatusToggle
            checked={vehicle.partsArrived}
            tone="primary"
            label={`Teile angekommen (${rowName})`}
            onChange={(value) => onToggleStatus(vehicle.id, "partsArrived", value)}
          />
        );
      case "isDone":
        return (
          <StatusToggle
            checked={vehicle.isDone}
            tone="success"
            label={`Fertig (${rowName})`}
            onChange={(value) => onToggleStatus(vehicle.id, "isDone", value)}
          />
        );
    }
  }

  return (
    <tr
      ref={rowRef}
      data-row-id={vehicle.id}
      className={rowClassName}
      draggable={dragEnabled}
      onBlur={handleRowBlur}
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("application/x-werkstatt-vehicle-row", vehicle.id);
        onDragStart();
      }}
      onDragEnd={() => {
        setDragEnabled(false);
        onDragEnd();
      }}
      onDragOver={handleDragOver}
      onDrop={(event) => {
        if (isDraft) return;
        event.preventDefault();
        onDrop();
      }}
    >
      <td className="cell-drag">
        {!isDraft && (
          <button
            type="button"
            className="drag-handle"
            aria-label={`Priorität von ${rowName} ändern`}
            title="Ziehen oder Pfeiltasten: Priorität ändern"
            onMouseDown={() => setDragEnabled(true)}
            onMouseUp={() => setDragEnabled(false)}
            onKeyDown={handleHandleKeyDown}
          >
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
              <circle cx="9" cy="5" r="1.5" />
              <circle cx="9" cy="12" r="1.5" />
              <circle cx="9" cy="19" r="1.5" />
              <circle cx="15" cy="5" r="1.5" />
              <circle cx="15" cy="12" r="1.5" />
              <circle cx="15" cy="19" r="1.5" />
            </svg>
          </button>
        )}
      </td>
      {columnOrder.map((columnId) => (
        <td
          key={columnId}
          data-column-id={columnId}
          className={
            columnId === "appointmentAt"
              ? "cell-appointment"
              : columnId === "customerName" ||
                  columnId === "vehicleName" ||
                  columnId === "licensePlate" ||
                  columnId === "note"
                ? undefined
                : "cell-center"
          }
        >
          {renderColumn(columnId)}
        </td>
      ))}
      <td className="cell-archive">
        {!isDraft && onInvoice !== undefined && (
          <button
            type="button"
            className="icon-button"
            aria-label={`Rechnung für ${rowName}`}
            title="Rechnung schreiben"
            onClick={() => onInvoice(vehicle.id)}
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
              <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
              <path d="M14 2v4a2 2 0 0 0 2 2h4" />
              <path d="M8 13h8" />
              <path d="M8 17h5" />
            </svg>
          </button>
        )}
        {!isDraft && onReport !== undefined && (
          <button
            type="button"
            className="icon-button"
            aria-label={`Bericht für ${rowName}`}
            title="Bericht schreiben"
            onClick={() => onReport(vehicle.id)}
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
              <rect width="8" height="4" x="8" y="2" rx="1" ry="1" />
              <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
              <path d="M9 12h6" />
              <path d="M9 16h6" />
            </svg>
          </button>
        )}
        <button
          type="button"
          className="icon-button"
          aria-label={`${rowName} archivieren`}
          title={isDraft ? "Zeile verwerfen" : "Archivieren"}
          onClick={() => onArchive(vehicle.id)}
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
            <rect width="20" height="5" x="2" y="3" rx="1" />
            <path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8" />
            <path d="M10 12h4" />
          </svg>
        </button>
      </td>
    </tr>
  );
}
