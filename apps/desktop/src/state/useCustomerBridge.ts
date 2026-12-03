import { useState } from "react";

/** Kennung des Bereichs „Kunden“ in der Bereichsliste. */
export const CUSTOMERS_AREA_ID = "customers";

/** Geöffneter Kunde (`id`), neues Formular (`"new"`) oder die Liste (`null`). */
export type OpenCustomer = string | "new" | null;

interface CustomerBridgeDeps {
  openArea: (id: string) => void;
  refreshSuggestions: () => Promise<void>;
}

/**
 * Hält den geöffneten Kunden über Bereichswechsel hinweg fest und sorgt dafür,
 * dass Kundenvorschläge nach Änderungen im Verzeichnis sofort aktuell sind.
 */
export function useCustomerBridge({ openArea, refreshSuggestions }: CustomerBridgeDeps) {
  const [openTarget, setOpenTarget] = useState<OpenCustomer>(null);

  function open(id: string) {
    setOpenTarget(id);
    openArea(CUSTOMERS_AREA_ID);
  }

  function startNew() {
    setOpenTarget("new");
    openArea(CUSTOMERS_AREA_ID);
  }

  return {
    openTarget,
    open,
    startNew,
    close: () => setOpenTarget(null),
    refreshSuggestions,
  };
}

export type CustomerBridge = ReturnType<typeof useCustomerBridge>;
