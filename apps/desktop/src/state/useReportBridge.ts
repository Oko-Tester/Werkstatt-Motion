import { useState } from "react";
import * as api from "../api";
import { toApiError } from "../api";
import type { Feedback } from "./feedback";
import { INVOICES_AREA_ID } from "./useInvoiceBridge";

interface ReportBridgeDeps {
  feedback: Feedback;
  openArea: (id: string) => void;
  /** Schließt eine eventuell geöffnete Rechnung, wenn ein Bericht geöffnet wird. */
  onOpenReport?: () => void;
}

/**
 * Die Brücke für Fahrzeugberichte: legt einen Bericht (leer, aus Fahrzeug oder aus
 * der Kundenakte) an und öffnet ihn im bestehenden Bereich „Rechnungen“ ohne
 * eigenen Tab.
 */
export function useReportBridge({ feedback, openArea, onOpenReport }: ReportBridgeDeps) {
  const [openId, setOpenId] = useState<string | null>(null);

  function open(id: string) {
    onOpenReport?.();
    setOpenId(id);
    openArea(INVOICES_AREA_ID);
  }

  async function start(input: api.NewVehicleReportInput) {
    try {
      const report = await api.createVehicleReport(input);
      open(report.id);
    } catch (err) {
      feedback.showNotice(toApiError(err).message);
    }
  }

  return {
    /** Der geöffnete Fahrzeugbericht im Bereich „Rechnungen“; `null` zeigt Liste/Rechnung. */
    openId,
    open,
    close: () => setOpenId(null),
    startEmpty: () => start({}),
    startFromCustomer: (customerId: string) => start({ customerId }),
    startFromCustomerVehicle: (customerVehicleId: string) => start({ customerVehicleId }),
    startFromVehicle: (vehicleId: string) => start({ vehicleId }),
    startCopy: (copyOf: string) => start({ copyOf }),
  };
}

export type ReportBridge = ReturnType<typeof useReportBridge>;
