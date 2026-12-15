import { useRef, useState } from "react";
import * as api from "../api";
import { toApiError } from "../api";
import type { Feedback } from "./feedback";

/** Kennung des Bereichs „Rechnungen“ in der Bereichsliste. */
export const INVOICES_AREA_ID = "invoices";

interface InvoiceBridgeDeps {
  feedback: Feedback;
  openArea: (id: string) => void;
  /** Lädt die offenen Zahlungen neu, nachdem eine Rechnung sie verändert hat. */
  refreshPayments: () => Promise<void>;
  /** Schließt einen eventuell geöffneten Bericht, wenn eine Rechnung geöffnet wird. */
  onOpenInvoice?: () => void;
}

interface FinishedVehicle {
  id: string;
  customerName: string;
  licensePlate: string;
}

/**
 * Die Brücke zwischen den Bereichen: Von einem Fahrzeug oder einem offenen Betrag
 * führt sie zur passenden Rechnung. Welche Rechnung offen ist, bleibt über einen
 * Bereichswechsel hinweg erhalten.
 */
export function useInvoiceBridge({
  feedback,
  openArea,
  refreshPayments,
  onOpenInvoice,
}: InvoiceBridgeDeps) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [autoDraftOnDone, setAutoDraftOnDone] = useState(false);
  const autoDraftRef = useRef(autoDraftOnDone);
  autoDraftRef.current = autoDraftOnDone;

  function open(id: string) {
    onOpenInvoice?.();
    setOpenId(id);
    openArea(INVOICES_AREA_ID);
  }

  async function start(input: api.NewInvoiceDraftInput) {
    try {
      const draft = await api.createInvoiceDraft(input);
      open(draft.id);
    } catch (err) {
      feedback.showNotice(toApiError(err).message);
    }
  }

  /**
   * Ein Fahrzeug wurde „Fertig“. Ist die Automatik eingeschaltet, liegt gleich ein
   * Rechnungsentwurf bereit – außer das Fahrzeug hat schon eine gültige Rechnung.
   */
  async function vehicleDone(vehicle: FinishedVehicle) {
    if (!autoDraftRef.current) return;
    try {
      const invoices = await api.listInvoices();
      const billed = invoices.some(
        (invoice) =>
          invoice.vehicleId === vehicle.id &&
          invoice.status === "issued" &&
          invoice.kind === "invoice" &&
          invoice.cancelledByNumber === null,
      );
      if (billed) return;
      const draft = await api.createInvoiceDraft({ vehicleId: vehicle.id });
      const name = vehicle.licensePlate || vehicle.customerName || "das Fahrzeug";
      feedback.showAction(`Rechnungsentwurf für ${name} liegt bereit`, "Öffnen", () => {
        feedback.clearUndo();
        open(draft.id);
      });
    } catch {
      // Die Automatik ist Komfort: Scheitert sie, bleibt „Fertig“ trotzdem gesetzt.
    }
  }

  return {
    /** Die Rechnung, die im Bereich „Rechnungen“ offen ist; `null` zeigt die Liste. */
    openId,
    open,
    close: () => setOpenId(null),
    startEmpty: () => start({}),
    startFromCustomer: (customerId: string) => start({ customerId }),
    startFromCustomerVehicle: (customerVehicleId: string) => start({ customerVehicleId }),
    startFromVehicle: (vehicleId: string) => start({ vehicleId }),
    startFromPayment: (paymentId: string) => start({ paymentId }),
    startCopy: (copyOf: string) => start({ copyOf }),
    vehicleDone,
    autoDraftOnDone,
    setAutoDraftOnDone,
    refreshPayments,
  };
}

export type InvoiceBridge = ReturnType<typeof useInvoiceBridge>;
