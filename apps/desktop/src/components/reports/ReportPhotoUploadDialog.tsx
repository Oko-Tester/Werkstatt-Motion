import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import * as api from "../../api";
import { toApiError } from "../../api";
import type { ReportPhotoSessionInfo } from "../../types";

interface ReportPhotoUploadDialogProps {
  reportId: string;
  /** Wird gerufen, sobald neue Fotos eingetroffen sind (damit Bericht & PDF-Vorschau aktualisieren). */
  onPhotosReceived: () => void;
  /** Alternative: Dateien direkt vom PC wählen. */
  onPickFromComputer: () => void;
  onClose: () => void;
}

type DialogState =
  | { step: "loading" }
  | {
      step: "phone";
      session: ReportPhotoSessionInfo;
      receivedCount: number;
      statusNote: string | null;
    }
  | { step: "done"; receivedCount: number }
  | { step: "error"; message: string };

const POLL_INTERVAL_MS = 1000;

/**
 * QR-Code-Dialog für den Mehrfach-Foto-Upload vom Handy direkt in die Foto-Anlage
 * eines Fahrzeugberichts – komplett lokal im WLAN, ohne API-Schlüssel.
 */
export function ReportPhotoUploadDialog({
  reportId,
  onPhotosReceived,
  onPickFromComputer,
  onClose,
}: ReportPhotoUploadDialogProps) {
  const titleId = useId();
  const [state, setState] = useState<DialogState>({ step: "loading" });
  const sessionIdRef = useRef<string | null>(null);
  const aliveRef = useRef(true);
  const onPhotosReceivedRef = useRef(onPhotosReceived);
  onPhotosReceivedRef.current = onPhotosReceived;

  function stopSession() {
    const id = sessionIdRef.current;
    sessionIdRef.current = null;
    if (id !== null) {
      void api.cancelReportPhotoSession(id).catch(() => {});
    }
  }

  useEffect(() => {
    aliveRef.current = true;
    void (async () => {
      try {
        const session = await api.startReportPhotoSession(reportId);
        if (!aliveRef.current) {
          void api.cancelReportPhotoSession(session.sessionId).catch(() => {});
          return;
        }
        sessionIdRef.current = session.sessionId;
        setState({ step: "phone", session, receivedCount: 0, statusNote: null });
      } catch (err) {
        if (aliveRef.current) {
          setState({ step: "error", message: toApiError(err).message });
        }
      }
    })();

    return () => {
      aliveRef.current = false;
      stopSession();
    };
  }, [reportId]);

  useEffect(() => {
    if (state.step !== "phone") return;
    const sessionId = state.session.sessionId;
    let active = true;

    async function pollOnce() {
      try {
        const status = await api.pollReportPhotoSession(sessionId);
        if (!active || !aliveRef.current) return;
        if (status.newlyAdded > 0) {
          onPhotosReceivedRef.current();
        }
        if (status.state === "done") {
          sessionIdRef.current = null;
          setState({ step: "done", receivedCount: status.receivedCount });
          return;
        }
        if (status.state === "expired") {
          sessionIdRef.current = null;
          setState({
            step: "error",
            message:
              status.receivedCount > 0
                ? `Die Sitzung ist abgelaufen (${status.receivedCount} Fotos wurden bereits übernommen).`
                : "Der QR-Code ist abgelaufen. Bitte starte eine neue Sitzung.",
          });
          return;
        }
        if (status.state === "cancelled") {
          sessionIdRef.current = null;
          return;
        }
        setState((prev) =>
          prev.step === "phone"
            ? {
                ...prev,
                receivedCount: status.receivedCount,
                statusNote: status.error,
              }
            : prev,
        );
      } catch {
        // Kurze Aussetzer beim Polling einfach beim nächsten Takt erneut versuchen.
      }
    }

    const timer = window.setInterval(() => {
      void pollOnce();
    }, POLL_INTERVAL_MS);

    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [state.step, state.step === "phone" ? state.session.sessionId : ""]);

  function handleClose() {
    stopSession();
    onPhotosReceivedRef.current();
    onClose();
  }

  return createPortal(
    <div className="modal-backdrop">
      <div
        className="modal scan-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            handleClose();
          }
        }}
      >
        <h2 id={titleId} className="modal-title">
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
            <path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z" />
            <circle cx="12" cy="13" r="3" />
          </svg>
          Fotos per Handy hinzufügen
        </h2>

        {state.step === "loading" && (
          <div className="scan-stage">
            <p className="scan-status-text" role="status">
              Verbindung für dein Handy wird vorbereitet …
            </p>
            <div className="scan-footer-actions">
              <button type="button" className="btn btn-secondary" onClick={handleClose}>
                Abbrechen
              </button>
            </div>
          </div>
        )}

        {state.step === "phone" && (
          <div className="scan-stage">
            <p className="scan-intro">
              Scanne den QR-Code mit der Handykamera (selbes WLAN). Nimm alle Fotos auf und tippe
              am Handy auf „Fotos an PC übertragen“.
            </p>

            <div className="scan-qr-box">
              <img
                className="scan-qr-image"
                src={state.session.qrSvgDataUrl}
                alt="QR-Code für Handy-Fotos"
                width="200"
                height="200"
              />
              <code className="scan-qr-url">{state.session.url}</code>
            </div>

            <p
              className={
                state.receivedCount > 0 ? "scan-status-pill is-processing" : "scan-status-pill"
              }
              role="status"
            >
              {state.receivedCount === 0
                ? "Warte auf Fotos vom Handy …"
                : state.receivedCount === 1
                  ? "1 Foto empfangen – warte auf weitere …"
                  : `${state.receivedCount} Fotos empfangen – warte auf weitere …`}
            </p>

            {state.statusNote !== null && (
              <p className="backup-message is-error" role="alert">
                {state.statusNote}
              </p>
            )}

            <div className="scan-footer-actions">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  handleClose();
                  onPickFromComputer();
                }}
              >
                Vom Computer wählen …
              </button>
              <button
                type="button"
                className={state.receivedCount > 0 ? "btn btn-primary" : "btn btn-secondary"}
                onClick={handleClose}
              >
                {state.receivedCount > 0 ? "Fertig" : "Abbrechen"}
              </button>
            </div>
          </div>
        )}

        {state.step === "done" && (
          <div className="scan-stage">
            <p className="backup-message is-ok" role="status">
              {state.receivedCount === 1
                ? "1 Foto wurde in die Foto-Anlage übernommen."
                : `${state.receivedCount} Fotos wurden in die Foto-Anlage übernommen.`}
            </p>
            <div className="scan-footer-actions">
              <button type="button" className="btn btn-primary" onClick={handleClose}>
                Schließen
              </button>
            </div>
          </div>
        )}

        {state.step === "error" && (
          <div className="scan-stage">
            <p className="backup-message is-error" role="alert">
              {state.message}
            </p>
            <div className="scan-footer-actions">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  handleClose();
                  onPickFromComputer();
                }}
              >
                Vom Computer wählen …
              </button>
              <button type="button" className="btn btn-primary" onClick={handleClose}>
                Schließen
              </button>
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
