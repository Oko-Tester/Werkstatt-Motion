import { useState } from "react";
import { HiddenPanel } from "../components/HiddenPanel";
import { PaymentsPanel } from "../components/PaymentsPanel";
import { PrimaryButton } from "../components/PrimaryButton";
import {
  RegistrationScanDialog,
  applyScannedCustomer,
} from "../components/RegistrationScanDialog";
import type { RegistrationApplyPayload } from "../components/RegistrationScanDialog";
import { SearchInput } from "../components/SearchInput";
import { VehicleTable } from "../components/VehicleTable";
import { useAreaNavigation } from "../state/AreasProvider";
import { useFeedback } from "../state/feedback";
import { HeaderActions, HeaderStart } from "../state/headerSlots";
import { useAreaSearchRef } from "../state/searchFocus";
import { useWorkshop } from "../state/WorkshopProvider";

/**
 * Fahrzeugliste mit den offenen Zahlungen darunter. In der Kopfzeile stehen die
 * Suche und „+ Fahrzeug“. Nach dem Long-Press am Logo kommt der versteckte
 * Bereich neben die Zahlungen.
 */
export function VehiclesPage() {
  const {
    vehicles,
    payments,
    customers,
    invoices,
    reports,
    secret,
    draftSupport,
    customerSuggestions,
    customerIdsByName,
    refreshCustomerSuggestions,
    loading,
    loadError,
    reload,
  } = useWorkshop();
  const { openSettings } = useAreaNavigation();
  const { showNotice } = useFeedback();
  const { autoFocusId, fieldErrors } = draftSupport;
  const searchRef = useAreaSearchRef();
  const [scanOpen, setScanOpen] = useState(false);

  async function handleScanApply(payload: RegistrationApplyPayload) {
    const noteParts: string[] = [];
    if (payload.includeTechInNote) {
      if (payload.vin) noteParts.push(`FIN: ${payload.vin}`);
      if (payload.firstRegistration) noteParts.push(`EZ: ${payload.firstRegistration}`);
    }
    const customerNote = await applyScannedCustomer(
      payload.saveCustomer,
      payload.saveCustomerVehicle,
    );
    const created = await vehicles.createFromScan({
      customerName: payload.customerName ?? "",
      vehicleName: payload.vehicleName ?? "",
      licensePlate: payload.licensePlate ?? "",
      note: noteParts.join(" · "),
    });
    if (customerNote !== null) {
      void refreshCustomerSuggestions();
    }
    const label = created.licensePlate || created.vehicleName || created.customerName;
    showNotice(
      customerNote !== null
        ? `Fahrzeug „${label}“ angelegt. ${customerNote}`
        : `Fahrzeug „${label}“ aus Fahrzeugschein angelegt.`,
    );
  }

  return (
    <>
      <HeaderStart>
        <div className="header-search">
          <SearchInput value={vehicles.search} onChange={vehicles.setSearch} inputRef={searchRef} />
        </div>
      </HeaderStart>
      <HeaderActions>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => setScanOpen(true)}
        >
          Fahrzeugschein scannen
        </button>
        <PrimaryButton onClick={vehicles.add}>+ Fahrzeug</PrimaryButton>
      </HeaderActions>
      <section className="vehicle-section" aria-label="Fahrzeuge">
        <VehicleTable
          vehicles={vehicles.visibleVehicles}
          drafts={vehicles.drafts}
          columnOrder={vehicles.columnOrder}
          hiddenColumns={vehicles.hiddenColumns}
          loading={loading}
          loadError={loadError}
          onRetryLoad={() => void reload()}
          onAdd={vehicles.add}
          autoFocusId={autoFocusId}
          fieldErrors={fieldErrors}
          customerSuggestions={customerSuggestions}
          customerIdsByName={customerIdsByName}
          onCommitText={vehicles.commitText}
          onSelectCustomer={vehicles.selectCustomer}
          onOpenCustomer={customers.open}
          onAppointmentChange={vehicles.changeAppointment}
          onToggleStatus={vehicles.toggleStatus}
          onArchive={vehicles.archive}
          onInvoice={(id) => void invoices.startFromVehicle(id)}
          onReport={(id) => void reports.startFromVehicle(id)}
          onDraftRowLeave={vehicles.onDraftRowLeave}
          onMove={vehicles.move}
          onColumnOrderChange={vehicles.changeColumnOrder}
          onHiddenColumnsChange={vehicles.changeHiddenColumns}
        />
      </section>
      <div className={secret.isOpen ? "bottom-area is-split" : "bottom-area"}>
        <PaymentsPanel
          payments={payments.list}
          drafts={payments.drafts}
          suggestions={customerSuggestions}
          collapsed={payments.collapsed}
          height={payments.height}
          autoFocusId={autoFocusId}
          fieldErrors={fieldErrors}
          onToggleCollapsed={payments.toggleCollapsed}
          onHeightChange={payments.setHeight}
          onHeightCommit={payments.persistHeight}
          onAdd={payments.add}
          onCommitText={payments.commitText}
          onSelectVehicle={payments.selectVehicle}
          onCommitAmount={payments.commitAmount}
          onMarkPaid={payments.markPaid}
          onInvoice={(id) => void invoices.startFromPayment(id)}
          onOpenInvoice={invoices.open}
          onDraftRowLeave={payments.onDraftRowLeave}
        />
        {secret.isOpen && (
          <HiddenPanel
            status={secret.status}
            entries={secret.entries}
            drafts={secret.drafts}
            suggestions={customerSuggestions}
            autoFocusId={autoFocusId}
            fieldErrors={fieldErrors}
            onAdd={secret.add}
            onCommitText={secret.commitText}
            onCommitAmount={secret.commitAmount}
            onArchive={secret.archive}
            onDraftRowLeave={secret.onDraftRowLeave}
            onClose={secret.close}
          />
        )}
      </div>
      {scanOpen && (
        <RegistrationScanDialog
          mode="vehicle"
          onApply={handleScanApply}
          onOpenSettings={() => openSettings("scanner")}
          onClose={() => setScanOpen(false)}
        />
      )}
    </>
  );
}
