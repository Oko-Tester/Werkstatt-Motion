import { useEffect, useRef, useState } from "react";
import * as api from "../../api";
import { toApiError } from "../../api";
import {
  PAYMENT_METHOD_LABELS,
  formatInvoiceDate,
  formatTaxRate,
  invoiceState,
  invoiceTitle,
} from "../../invoices";
import { formatCents } from "../../money";
import { useAreaNavigation } from "../../state/AreasProvider";
import { useFeedback } from "../../state/feedback";
import { HeaderActions, HeaderStart } from "../../state/headerSlots";
import { INVOICES_AREA_ID } from "../../state/useInvoiceBridge";
import { useWorkshop } from "../../state/WorkshopProvider";
import type {
  InvoiceCatalogEntry,
  InvoiceDetail,
  InvoiceDoc,
  InvoiceRecipientSuggestion,
} from "../../types";
import { InfoTip } from "../InfoTip";
import {
  RegistrationScanDialog,
  applyScannedCustomer,
} from "../RegistrationScanDialog";
import type { RegistrationApplyPayload } from "../RegistrationScanDialog";
import { InvoiceEditor } from "./InvoiceEditor";
import { InvoicePreview, InvoiceStateBadge } from "./InvoicePreview";

interface InvoiceWorkspaceProps {
  id: string;
  /** Zurück zur Liste. */
  onClose: () => void;
  /** Öffnet eine andere Rechnung, z. B. die Stornorechnung. */
  onOpen: (id: string) => void;
}

interface Message {
  kind: "ok" | "error";
  text: string;
}

/**
 * Eine einzelne Rechnung: als Entwurf zum Bearbeiten, danach unveränderlich mit
 * ihren Aktionen. Rechts steht immer die Vorschau – derselbe Satz wie im PDF.
 * Die Seite wird je Rechnung neu aufgebaut (`key`), darum genügt ein einfacher
 * Merker, ob sie noch offen ist.
 */
export function InvoiceWorkspace({ id, onClose, onOpen }: InvoiceWorkspaceProps) {
  const { showUndo, clearUndo, showNotice } = useFeedback();
  const { invoices, customerSuggestions, refreshCustomerSuggestions } = useWorkshop();
  const { openSettings } = useAreaNavigation();
  const [detail, setDetail] = useState<InvoiceDetail | null>(null);
  const [pages, setPages] = useState<string[]>([]);
  const [catalog, setCatalog] = useState<InvoiceCatalogEntry[]>([]);
  const [recipients, setRecipients] = useState<InvoiceRecipientSuggestion[]>([]);
  const [defaultTaxRateBp, setDefaultTaxRateBp] = useState(1900);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [message, setMessage] = useState<Message | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<"issue" | "cancel" | null>(null);
  const [scanOpen, setScanOpen] = useState(false);
  /** Stornorechnung, die gerade entstanden ist. */
  const [cancellationId, setCancellationId] = useState<string | null>(null);

  const alive = useRef(true);
  const previewRun = useRef(0);
  // Änderungen werden nacheinander gespeichert: Es läuft höchstens ein Aufruf, und
  // nur der jeweils neueste Stand wartet dahinter.
  const saving = useRef<{ queued: InvoiceDoc | null; running: Promise<void> | null }>({
    queued: null,
    running: null,
  });

  async function refreshPreview() {
    const run = ++previewRun.current;
    try {
      const next = await api.previewInvoice(id);
      if (alive.current && run === previewRun.current) setPages(next);
    } catch {
      // Die Vorschau ist Beiwerk: Scheitert sie, bleibt die letzte stehen.
    }
  }

  useEffect(() => {
    alive.current = true;
    void (async () => {
      try {
        const [loaded, catalogList, recipientList, settings] = await Promise.all([
          api.getInvoice(id),
          api.listInvoiceCatalog().catch(() => []),
          api.listInvoiceRecipients().catch(() => []),
          api.getInvoiceSettings().catch(() => null),
        ]);
        if (!alive.current) return;
        setDetail(loaded);
        setCatalog(catalogList);
        setRecipients(recipientList);
        if (settings !== null) setDefaultTaxRateBp(settings.settings.defaultTaxRateBp);
        void refreshPreview();
      } catch (err) {
        if (alive.current) setLoadError(toApiError(err).message);
      }
    })();
    return () => {
      alive.current = false;
    };
    // Die Seite gehört zu genau einer Rechnung.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  async function flushSaves() {
    const state = saving.current;
    while (state.queued !== null) {
      const doc = state.queued;
      state.queued = null;
      try {
        const saved = await api.updateInvoiceDraft(id, doc);
        // Ist inzwischen eine neuere Eingabe da, zählt die – nicht diese Antwort.
        if (alive.current && state.queued === null) {
          setDetail(saved);
          void refreshPreview();
        }
      } catch (err) {
        if (!alive.current) continue;
        setMessage({ kind: "error", text: toApiError(err).message });
        // Zurück zum gespeicherten Stand, damit Anzeige und Daten übereinstimmen.
        try {
          const stored = await api.getInvoice(id);
          if (alive.current && state.queued === null) setDetail(stored);
        } catch {
          // Der Fehler oben steht schon da.
        }
      }
    }
    state.running = null;
  }

  function changeDoc(doc: InvoiceDoc) {
    setDetail((current) => (current === null ? current : { ...current, doc }));
    setMessage(null);
    setConfirm(null);
    saving.current.queued = doc;
    if (saving.current.running === null) saving.current.running = flushSaves();
  }

  async function applyScanToInvoice(payload: RegistrationApplyPayload) {
    if (detail === null) return;
    const nextDoc: InvoiceDoc = {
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
            : "Angaben aus Fahrzeugschein in den Entwurf übernommen.",
      });
    }
  }

  /** Führt eine Aktion aus; Fehler stehen danach als Meldung auf der Seite. */
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setMessage(null);
    setConfirm(null);
    try {
      // Erst alles speichern, was noch unterwegs ist.
      await saving.current.running;
      await action();
    } catch (err) {
      if (alive.current) setMessage({ kind: "error", text: toApiError(err).message });
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  function issue() {
    return run(async () => {
      const result = await api.issueInvoice(id);
      await invoices.refreshPayments();
      void refreshCustomerSuggestions();
      if (!alive.current) return;
      setDetail(result.invoice);
      void refreshPreview();
      const number = result.invoice.number ?? "";
      if (result.exportError !== null) {
        setMessage({
          kind: "error",
          text: `Rechnung ${number} ist gestellt. Das PDF wurde aber nicht abgelegt: ${result.exportError}`,
        });
      } else if (result.exportedPath !== null) {
        setMessage({ kind: "ok", text: `Rechnung ${number} gestellt und abgelegt: ${result.exportedPath}` });
      } else {
        setMessage({ kind: "ok", text: `Rechnung ${number} gestellt.` });
      }
    });
  }

  function cancelInvoice() {
    return run(async () => {
      const result = await api.cancelInvoice(id);
      await invoices.refreshPayments();
      const original = await api.getInvoice(id);
      if (!alive.current) return;
      setDetail(original);
      setCancellationId(result.invoice.id);
      setMessage({
        kind: result.exportError === null ? "ok" : "error",
        text:
          result.exportError === null
            ? `Storniert mit Stornorechnung ${result.invoice.number ?? ""}.`
            : `Storniert mit Stornorechnung ${result.invoice.number ?? ""}. Das PDF wurde aber nicht abgelegt: ${result.exportError}`,
      });
    });
  }

  function setPaid(paid: boolean) {
    return run(async () => {
      const next = await api.setInvoicePaid(id, paid);
      await invoices.refreshPayments();
      if (!alive.current) return;
      setDetail(next);
      if (paid) {
        showUndo(`${invoiceTitle(next)} als bezahlt markiert`, () => {
          clearUndo();
          void api
            .setInvoicePaid(id, false)
            .then(async (reopened) => {
              await invoices.refreshPayments();
              if (alive.current) setDetail(reopened);
            })
            .catch((err) => showNotice(toApiError(err).message));
        });
      }
    });
  }

  function discard() {
    return run(async () => {
      const name = detail?.customerName ?? "";
      await api.discardInvoiceDraft(id);
      onClose();
      showUndo(name === "" ? "Entwurf verworfen" : `Entwurf für ${name} verworfen`, () => {
        clearUndo();
        void api
          .restoreInvoiceDraft(id)
          .then(() => onOpen(id))
          .catch((err) => showNotice(toApiError(err).message));
      });
    });
  }

  function openPdf() {
    return run(async () => {
      await api.openInvoicePdf(id);
    });
  }

  function savePdf() {
    return run(async () => {
      const result = await api.saveInvoicePdf(id);
      if (alive.current && result.saved) {
        setMessage({ kind: "ok", text: `Gespeichert: ${result.path ?? ""}` });
      }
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
      <section className="invoice-workspace" aria-label="Rechnung">
        <HeaderStart>
          {back}
          <div className="header-heading">
            <h2>Rechnung</h2>
          </div>
        </HeaderStart>
        {loadError === null ? (
          <p className="history-state">Rechnung wird geladen …</p>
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

  const state = invoiceState(detail);
  const title = invoiceTitle(detail);
  const isDraft = detail.status === "draft";
  const hasBlocking = detail.checks.some((check) => check.blocking);
  const subtitle = [detail.customerName, detail.vehicleName, detail.licensePlate]
    .filter(Boolean)
    .join(" · ");
  const canBePaid = state === "open" || state === "overdue";

  const messageBox =
    message === null ? null : (
      <p
        role={message.kind === "error" ? "alert" : "status"}
        className={message.kind === "error" ? "backup-message is-error" : "backup-message is-ok"}
      >
        {message.text}
        {cancellationId !== null && (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => onOpen(cancellationId)}
          >
            Stornorechnung öffnen
          </button>
        )}
      </p>
    );

  return (
    <section className="invoice-workspace" aria-label={title}>
      <HeaderStart>
        {back}
        <div className="header-heading">
          <h2>{title}</h2>
          <p>{subtitle === "" ? "Noch ohne Kunde" : subtitle}</p>
        </div>
        <InvoiceStateBadge state={state} />
      </HeaderStart>
      <HeaderActions>
        {confirm === "issue" ? (
          // Zweistufig statt Rückfrage-Fenster: Der zweite Klick stellt die Rechnung.
          <div className="restore-confirm" role="group" aria-label="Rechnung stellen bestätigen">
            <span className="restore-confirm-text">
              Die Rechnung bekommt ihre Nummer und ist danach nicht mehr änderbar.
            </span>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void issue()}>
              Jetzt stellen
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => setConfirm(null)}>
              Abbrechen
            </button>
          </div>
        ) : isDraft ? (
          <>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={busy}
              onClick={() => setScanOpen(true)}
            >
              Fahrzeugschein scannen
            </button>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void discard()}>
              Verwerfen
            </button>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void openPdf()}>
              Als PDF ansehen
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || hasBlocking}
              title={hasBlocking ? "Erst die Hinweise links erledigen" : undefined}
              onClick={() => setConfirm("issue")}
            >
              Rechnung stellen
            </button>
          </>
        ) : (
          <>
            {canBePaid && (
              <button
                type="button"
                className="btn btn-success-outline"
                disabled={busy}
                onClick={() => void setPaid(true)}
              >
                ✓ Bezahlt
              </button>
            )}
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void savePdf()}>
              PDF speichern …
            </button>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void openPdf()}>
              Öffnen und drucken
            </button>
          </>
        )}
      </HeaderActions>

      <div className="invoice-layout">
        <div className="invoice-side">
          {messageBox}
          {isDraft ? (
            <InvoiceEditor
              detail={detail}
              customers={customerSuggestions}
              recipients={recipients}
              catalog={catalog}
              defaultTaxRateBp={defaultTaxRateBp}
              onChange={changeDoc}
              onOpenSettings={() => openSettings(INVOICES_AREA_ID)}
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
          ) : (
            <div className="invoice-editor">
              <section className="invoice-card" aria-labelledby="invoice-facts-title">
                <div className="invoice-card-heading">
                  <h3 id="invoice-facts-title">Angaben</h3>
                  <InfoTip label="Gestellte Rechnung">
                    Eine gestellte Rechnung bleibt, wie sie ist – auch wenn sich später die
                    Einstellungen ändern. Stimmt etwas nicht, wird sie storniert und neu
                    geschrieben.
                  </InfoTip>
                </div>
                <dl className="invoice-facts">
                  <div>
                    <dt>Kunde</dt>
                    <dd>
                      {[
                        detail.doc.recipient.name,
                        detail.doc.recipient.extra,
                        detail.doc.recipient.street,
                        [detail.doc.recipient.zip, detail.doc.recipient.city].filter(Boolean).join(" "),
                      ]
                        .filter(Boolean)
                        .map((line) => (
                          <span key={line}>{line}</span>
                        ))}
                    </dd>
                  </div>
                  {(detail.vehicleName !== "" || detail.licensePlate !== "") && (
                    <div>
                      <dt>Fahrzeug</dt>
                      <dd>
                        <span>{[detail.vehicleName, detail.licensePlate].filter(Boolean).join(" · ")}</span>
                      </dd>
                    </div>
                  )}
                  <div>
                    <dt>Rechnungsdatum</dt>
                    <dd>{formatInvoiceDate(detail.invoiceDate)}</dd>
                  </div>
                  <div>
                    <dt>Leistungsdatum</dt>
                    <dd>{formatInvoiceDate(detail.doc.serviceDate)}</dd>
                  </div>
                  {detail.kind === "invoice" && (
                    <div>
                      <dt>Zahlung</dt>
                      <dd>
                        <span>{PAYMENT_METHOD_LABELS[detail.doc.paymentMethod]}</span>
                        {detail.dueDate !== null && (
                          <span>fällig am {formatInvoiceDate(detail.dueDate)}</span>
                        )}
                        {detail.paidAt !== null && (
                          <span>
                            bezahlt am{" "}
                            {new Date(detail.paidAt).toLocaleDateString("de-DE", {
                              day: "2-digit",
                              month: "2-digit",
                              year: "numeric",
                            })}
                          </span>
                        )}
                      </dd>
                    </div>
                  )}
                  {detail.cancelledByNumber !== null && (
                    <div>
                      <dt>Storniert</dt>
                      <dd>mit {detail.cancelledByNumber}</dd>
                    </div>
                  )}
                  {detail.cancelsNumber !== null && (
                    <div>
                      <dt>Storno zu</dt>
                      <dd>{detail.cancelsNumber}</dd>
                    </div>
                  )}
                </dl>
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

              {detail.kind === "invoice" && (
                <section className="invoice-card" aria-label="Weitere Aktionen">
                  {confirm === "cancel" ? (
                    <div className="google-confirm" role="group" aria-label="Stornieren bestätigen">
                      <p>
                        Es entsteht eine Stornorechnung mit eigener Nummer. Die Rechnung selbst
                        bleibt erhalten.
                        {detail.paidAt !== null && " Die erhaltene Zahlung bleibt in der Historie."}
                      </p>
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        disabled={busy}
                        onClick={() => void cancelInvoice()}
                      >
                        Stornieren
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => setConfirm(null)}
                      >
                        Abbrechen
                      </button>
                    </div>
                  ) : (
                    <div className="invoice-more-actions">
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={busy}
                        onClick={() => void invoices.startCopy(id)}
                      >
                        Als neuen Entwurf kopieren
                      </button>
                      {state === "paid" && (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          disabled={busy}
                          onClick={() => void setPaid(false)}
                        >
                          Zahlung zurücknehmen
                        </button>
                      )}
                      {detail.cancelledByNumber === null && (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          disabled={busy}
                          onClick={() => {
                            setMessage(null);
                            setConfirm("cancel");
                          }}
                        >
                          Stornieren …
                        </button>
                      )}
                    </div>
                  )}
                </section>
              )}
            </div>
          )}
        </div>
        <InvoicePreview pages={pages} label={title} />
      </div>
      {scanOpen && isDraft && (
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
          onApply={applyScanToInvoice}
          onOpenSettings={() => openSettings("scanner")}
          onClose={() => setScanOpen(false)}
        />
      )}
    </section>
  );
}
