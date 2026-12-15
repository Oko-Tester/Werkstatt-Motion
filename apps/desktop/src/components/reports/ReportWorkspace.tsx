import { useEffect, useRef, useState } from "react";
import * as api from "../../api";
import { toApiError } from "../../api";
import { useAreaNavigation } from "../../state/AreasProvider";
import { useFeedback } from "../../state/feedback";
import { HeaderActions, HeaderStart } from "../../state/headerSlots";
import { useWorkshop } from "../../state/WorkshopProvider";
import type {
  InvoiceRecipientSuggestion,
  VehicleReportDetail,
  VehicleReportDoc,
} from "../../types";
import { InvoicePreview } from "../invoices/InvoicePreview";
import {
  RegistrationScanDialog,
  applyScannedCustomer,
} from "../RegistrationScanDialog";
import type { RegistrationApplyPayload } from "../RegistrationScanDialog";
import { ReportEditor } from "./ReportEditor";
import { ReportPhotoUploadDialog } from "./ReportPhotoUploadDialog";

interface ReportWorkspaceProps {
  id: string;
  onClose: () => void;
  onOpen: (id: string) => void;
}

interface Message {
  kind: "ok" | "error";
  text: string;
}

/**
 * Ein einzelner Fahrzeugbericht: links Kunde, Fahrzeug und freies Textfeld,
 * rechts die Live-Vorschau im DIN-5008-Briefkopf – derselbe Satz wie im PDF.
 */
export function ReportWorkspace({ id, onClose, onOpen }: ReportWorkspaceProps) {
  const { showUndo, clearUndo, showNotice } = useFeedback();
  const { reports, customerSuggestions, refreshCustomerSuggestions } = useWorkshop();
  const { openSettings } = useAreaNavigation();
  const [detail, setDetail] = useState<VehicleReportDetail | null>(null);
  const [pages, setPages] = useState<string[]>([]);
  const [recipients, setRecipients] = useState<InvoiceRecipientSuggestion[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [message, setMessage] = useState<Message | null>(null);
  const [busy, setBusy] = useState(false);
  const [scanOpen, setScanOpen] = useState(false);
  const [photoDialogOpen, setPhotoDialogOpen] = useState(false);

  const alive = useRef(true);
  const previewRun = useRef(0);
  const saving = useRef<{ queued: VehicleReportDoc | null; running: Promise<void> | null }>({
    queued: null,
    running: null,
  });

  async function refreshPreview() {
    const run = ++previewRun.current;
    try {
      const next = await api.previewVehicleReport(id);
      if (alive.current && run === previewRun.current) setPages(next);
    } catch {
      // Die Vorschau ist Beiwerk: Scheitert sie, bleibt die letzte stehen.
    }
  }

  useEffect(() => {
    alive.current = true;
    void (async () => {
      try {
        const [loaded, recipientList] = await Promise.all([
          api.getVehicleReport(id),
          api.listInvoiceRecipients().catch(() => []),
        ]);
        if (!alive.current) return;
        setDetail(loaded);
        setRecipients(recipientList);
        void refreshPreview();
      } catch (err) {
        if (alive.current) setLoadError(toApiError(err).message);
      }
    })();
    return () => {
      alive.current = false;
    };
    // Die Seite gehört zu genau einem Fahrzeugbericht.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  async function flushSaves() {
    const state = saving.current;
    while (state.queued !== null) {
      const doc = state.queued;
      state.queued = null;
      try {
        const saved = await api.updateVehicleReport(id, doc);
        if (alive.current && state.queued === null) {
          setDetail(saved);
          void refreshPreview();
        }
      } catch (err) {
        if (!alive.current) continue;
        setMessage({ kind: "error", text: toApiError(err).message });
        try {
          const stored = await api.getVehicleReport(id);
          if (alive.current && state.queued === null) setDetail(stored);
        } catch {
          // Der Fehler oben steht schon da.
        }
      }
    }
    state.running = null;
  }

  function changeDoc(doc: VehicleReportDoc) {
    setDetail((current) =>
      current === null
        ? current
        : {
            ...current,
            customerName: doc.recipient.name,
            vehicleName: doc.vehicle.name,
            licensePlate: doc.vehicle.licensePlate,
            reportDate: doc.reportDate,
            title: doc.title,
            doc,
          },
    );
    setMessage(null);
    saving.current.queued = doc;
    if (saving.current.running === null) saving.current.running = flushSaves();
  }

  async function applyScanToReport(payload: RegistrationApplyPayload) {
    if (detail === null) return;
    const nextDoc: VehicleReportDoc = {
      ...detail.doc,
      recipient: {
        ...detail.doc.recipient,
        name: payload.customerName ?? detail.doc.recipient.name,
        street: payload.street ?? detail.doc.recipient.street,
        zip: payload.zip ?? detail.doc.recipient.zip,
        city: payload.city ?? detail.doc.recipient.city,
      },
      vehicle: {
        ...detail.doc.vehicle,
        name: payload.vehicleName ?? detail.doc.vehicle.name,
        licensePlate: payload.licensePlate ?? detail.doc.vehicle.licensePlate,
        vin: payload.vin ?? detail.doc.vehicle.vin,
        firstRegistration: payload.firstRegistration ?? detail.doc.vehicle.firstRegistration,
      },
    };
    changeDoc(nextDoc);
    const customerNote = await applyScannedCustomer(
      payload.saveCustomer,
      payload.saveCustomerVehicle,
    );
    if (customerNote !== null) {
      void refreshCustomerSuggestions();
      void api
        .listInvoiceRecipients()
        .then((list) => {
          if (alive.current) setRecipients(list);
        })
        .catch(() => {});
    }
    if (alive.current) {
      setMessage({
        kind: "ok",
        text:
          customerNote !== null
            ? `Angaben aus Fahrzeugschein übernommen. ${customerNote}`
            : "Angaben aus Fahrzeugschein in den Bericht übernommen.",
      });
    }
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setMessage(null);
    try {
      await saving.current.running;
      await action();
    } catch (err) {
      if (alive.current) setMessage({ kind: "error", text: toApiError(err).message });
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  function discard() {
    return run(async () => {
      const name = detail?.customerName ?? "";
      await api.discardVehicleReport(id);
      onClose();
      showUndo(name === "" ? "Bericht gelöscht" : `Bericht für ${name} gelöscht`, () => {
        clearUndo();
        void api
          .restoreVehicleReport(id)
          .then(() => onOpen(id))
          .catch((err) => showNotice(toApiError(err).message));
      });
    });
  }

  function openPdf() {
    return run(async () => {
      await api.openVehicleReportPdf(id);
    });
  }

  function savePdf() {
    return run(async () => {
      const result = await api.saveVehicleReportPdf(id);
      if (alive.current && result.saved) {
        setMessage({ kind: "ok", text: `Gespeichert: ${result.path ?? ""}` });
      }
    });
  }

  async function reloadReportAndPreview() {
    try {
      const loaded = await api.getVehicleReport(id);
      if (!alive.current) return;
      setDetail(loaded);
      void refreshPreview();
    } catch {
      // Bleibt auf dem aktuellen Stand.
    }
  }

  function pickComputerPhotos() {
    return run(async () => {
      const updated = await api.chooseVehicleReportPhotos(id);
      if (!alive.current) return;
      setDetail(updated);
      void refreshPreview();
    });
  }

  function updatePhotoCaption(photoId: string, caption: string) {
    return run(async () => {
      const updatedPhoto = await api.updateVehicleReportPhotoCaption(photoId, caption);
      if (!alive.current) return;
      setDetail((current) =>
        current === null
          ? current
          : {
              ...current,
              photos: current.photos.map((photo) =>
                photo.id === photoId ? updatedPhoto : photo,
              ),
            },
      );
      void refreshPreview();
    });
  }

  function deletePhoto(photoId: string) {
    return run(async () => {
      await api.deleteVehicleReportPhoto(photoId);
      if (!alive.current) return;
      setDetail((current) =>
        current === null
          ? current
          : {
              ...current,
              photos: current.photos.filter((photo) => photo.id !== photoId),
            },
      );
      void refreshPreview();
    });
  }

  const back = (
    <button type="button" className="icon-button" aria-label="Zurück zur Liste" onClick={onClose}>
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

  if (detail === null) {
    return (
      <section className="invoice-workspace" aria-label="Fahrzeugbericht">
        <HeaderStart>
          {back}
          <div className="header-heading">
            <h2>Fahrzeugbericht</h2>
          </div>
        </HeaderStart>
        {loadError === null ? (
          <p className="history-state">Bericht wird geladen …</p>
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

  const heading = detail.title.trim() === "" ? "Fahrzeugbericht" : detail.title.trim();
  const subtitle = [detail.customerName, detail.vehicleName, detail.licensePlate]
    .filter(Boolean)
    .join(" · ");

  const messageBox =
    message === null ? null : (
      <p
        role={message.kind === "error" ? "alert" : "status"}
        className={message.kind === "error" ? "backup-message is-error" : "backup-message is-ok"}
      >
        {message.text}
      </p>
    );

  return (
    <section className="invoice-workspace" aria-label={heading}>
      <HeaderStart>
        {back}
        <div className="header-heading">
          <h2>{heading}</h2>
          <p>{subtitle === "" ? "Noch ohne Kunde" : subtitle}</p>
        </div>
      </HeaderStart>
      <HeaderActions>
        <button
          type="button"
          className="btn btn-secondary"
          disabled={busy}
          onClick={() => setScanOpen(true)}
        >
          Fahrzeugschein scannen
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          disabled={busy}
          onClick={() => void reports.startCopy(id)}
        >
          Kopieren
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          disabled={busy}
          onClick={() => void discard()}
        >
          Löschen
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          disabled={busy}
          onClick={() => void savePdf()}
        >
          PDF speichern …
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy}
          onClick={() => void openPdf()}
        >
          Öffnen und drucken
        </button>
      </HeaderActions>

      <div className="invoice-layout">
        <div className="invoice-side">
          {messageBox}
          <ReportEditor
            detail={detail}
            customers={customerSuggestions}
            recipients={recipients}
            onChange={changeDoc}
            onOpenPhonePhotos={() => setPhotoDialogOpen(true)}
            onPickComputerPhotos={() => void pickComputerPhotos()}
            onUpdatePhotoCaption={(photoId, caption) => void updatePhotoCaption(photoId, caption)}
            onDeletePhoto={(photoId) => void deletePhoto(photoId)}
            photosBusy={busy}
            onCustomerSynced={() => {
              void refreshCustomerSuggestions();
              void api
                .listInvoiceRecipients()
                .then((list) => {
                  if (alive.current) setRecipients(list);
                })
                .catch(() => {});
            }}
          />
        </div>
        <InvoicePreview pages={pages} label={heading} />
      </div>

      {scanOpen && (
        <RegistrationScanDialog
          mode="invoice"
          current={{
            customerName: detail.doc.recipient.name,
            street: detail.doc.recipient.street,
            zip: detail.doc.recipient.zip,
            city: detail.doc.recipient.city,
            vehicleName: detail.doc.vehicle.name,
            licensePlate: detail.doc.vehicle.licensePlate,
            vin: detail.doc.vehicle.vin,
            firstRegistration: detail.doc.vehicle.firstRegistration,
          }}
          onApply={applyScanToReport}
          onOpenSettings={() => openSettings("scanner")}
          onClose={() => setScanOpen(false)}
        />
      )}

      {photoDialogOpen && (
        <ReportPhotoUploadDialog
          reportId={id}
          onPhotosReceived={() => void reloadReportAndPreview()}
          onPickFromComputer={() => void pickComputerPhotos()}
          onClose={() => setPhotoDialogOpen(false)}
        />
      )}
    </section>
  );
}
