import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import * as api from "../api";
import { toApiError } from "../api";
import { DEFAULT_PAYMENTS_PANEL_HEIGHT } from "../components/PaymentsPanel";
import { VEHICLE_COLUMN_IDS } from "../types";
import type { CustomerSuggestion, CustomerSummary } from "../types";
import { useAreaNavigation } from "./AreasProvider";
import { useFeedback } from "./feedback";
import { useCustomerBridge } from "./useCustomerBridge";
import { useDraftSupport } from "./useDraftSupport";
import { useInvoiceBridge } from "./useInvoiceBridge";
import { usePayments } from "./usePayments";
import { useReportBridge } from "./useReportBridge";
import { useSecretArea } from "./useSecretArea";
import { useVehicles } from "./useVehicles";

function buildCustomerIdsByName(list: CustomerSummary[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const customer of list) {
    if (customer.archivedAt !== null) continue;
    const key = customer.name.trim().toLocaleLowerCase("de-DE");
    if (key !== "" && !map.has(key)) {
      map.set(key, customer.id);
    }
  }
  return map;
}

/**
 * Die gemeinsamen Daten der Werkstatt: Fahrzeuge, offene Zahlungen,
 * Kundenvorschläge und der versteckte Bereich. Sie leben über Bereichswechsel
 * hinweg – neue Zeilen und der geöffnete versteckte Bereich bleiben erhalten,
 * und der Kalender zeigt dieselben Fahrzeuge wie die Liste, ohne sie neu zu laden.
 */
function useWorkshopState() {
  const feedback = useFeedback();
  const draftSupport = useDraftSupport();
  const [customerSuggestions, setCustomerSuggestions] = useState<CustomerSuggestion[]>([]);
  const [customerIdsByName, setCustomerIdsByName] = useState<Map<string, string>>(() => new Map());
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  async function refreshCustomerSuggestions() {
    try {
      const [suggestions, customerList] = await Promise.all([
        api.listCustomerSuggestions(),
        api.listCustomers().catch(() => null),
      ]);
      setCustomerSuggestions(suggestions);
      if (customerList !== null) {
        setCustomerIdsByName(buildCustomerIdsByName(customerList));
      }
    } catch {
      // Vorschläge sind Komfortfunktion; Kernaktionen dürfen nie darauf warten.
    }
  }

  const { openArea } = useAreaNavigation();
  const payments = usePayments({ feedback, drafts: draftSupport });
  const customers = useCustomerBridge({ openArea, refreshSuggestions: refreshCustomerSuggestions });
  const closeReportRef = useRef<() => void>(() => {});
  const invoices = useInvoiceBridge({
    feedback,
    openArea,
    refreshPayments: payments.refresh,
    onOpenInvoice: () => closeReportRef.current(),
  });
  const reports = useReportBridge({
    feedback,
    openArea,
    onOpenReport: () => invoices.close(),
  });
  closeReportRef.current = reports.close;
  const vehicles = useVehicles({
    feedback,
    drafts: draftSupport,
    openArea,
    refreshCustomerSuggestions,
    onVehicleDone: (vehicle) => void invoices.vehicleDone(vehicle),
  });
  const secret = useSecretArea({ feedback, drafts: draftSupport });

  async function fetchCoreData() {
    const [vehicleList, paymentList, invoiceSettings, suggestions, customerList, preferences] =
      await Promise.all([
        api.listVehicles(),
        api.listOpenPayments(),
        // Die Rechnungen sind Zusatz: Ohne sie laufen Fahrzeuge und Zahlungen wie immer.
        api.getInvoiceSettings().catch(() => null),
        api.listCustomerSuggestions().catch(() => []),
        api.listCustomers().catch(() => []),
        api.getUiPreferences().catch(() => ({
          paymentsPanelCollapsed: false,
          paymentsPanelHeight: DEFAULT_PAYMENTS_PANEL_HEIGHT,
          vehicleColumnOrder: [...VEHICLE_COLUMN_IDS],
          vehicleHiddenColumns: [],
        })),
      ]);
    vehicles.setList(vehicleList);
    payments.setList(paymentList);
    setCustomerSuggestions(suggestions);
    setCustomerIdsByName(buildCustomerIdsByName(customerList));
    invoices.setAutoDraftOnDone(invoiceSettings?.settings.autoDraftOnDone ?? false);
    payments.setCollapsed(preferences.paymentsPanelCollapsed);
    payments.setHeight(preferences.paymentsPanelHeight);
    vehicles.setColumnOrder(preferences.vehicleColumnOrder);
    vehicles.setHiddenColumns(preferences.vehicleHiddenColumns);
  }

  async function loadCoreData() {
    setLoading(true);
    try {
      await fetchCoreData();
      setLoadError(null);
    } catch (err) {
      // Persistenter, nicht blockierender Fehlerzustand mit „Erneut laden“ –
      // z. B. wenn die Datenbank beim Start nicht verfügbar ist.
      setLoadError(toApiError(err).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadCoreData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function confirmRestore() {
    await api.confirmRestore();
    // Das Backend invalidiert beim Datenbanktausch alle Secret-Sitzungen.
    secret.close();
    customers.close();
    invoices.close();
    reports.close();
    vehicles.setDrafts([]);
    payments.setDrafts([]);
    draftSupport.setFieldErrors({});
    feedback.clearUndo();
    await fetchCoreData();
  }

  return {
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
    reload: loadCoreData,
    confirmRestore,
  };
}

export type Workshop = ReturnType<typeof useWorkshopState>;

const WorkshopContext = createContext<Workshop | null>(null);

export function WorkshopProvider({ children }: { children: ReactNode }) {
  const workshop = useWorkshopState();
  return <WorkshopContext.Provider value={workshop}>{children}</WorkshopContext.Provider>;
}

export function useWorkshop(): Workshop {
  const workshop = useContext(WorkshopContext);
  if (workshop === null) {
    throw new Error("useWorkshop braucht einen WorkshopProvider");
  }
  return workshop;
}
