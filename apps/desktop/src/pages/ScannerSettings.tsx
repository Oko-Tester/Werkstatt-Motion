import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import * as api from "../api";
import { toApiError } from "../api";
import { InfoTip } from "../components/InfoTip";
import type { ScannerStatus } from "../types";

interface Message {
  kind: "ok" | "error";
  text: string;
}

/**
 * Einstellungen für den Fahrzeugschein-Scanner: Verwaltung des eigenen
 * Mistral API-Keys (EU-Endpunkt) im Schlüsselspeicher des Betriebssystems.
 */
export function ScannerSettings() {
  const [status, setStatus] = useState<ScannerStatus | null>(null);
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    api
      .getScannerStatus()
      .then((next) => {
        if (mounted.current) setStatus(next);
      })
      .catch((err) => {
        if (mounted.current) setMessage({ kind: "error", text: toApiError(err).message });
      });
    return () => {
      mounted.current = false;
    };
  }, []);

  async function handleSave(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setMessage(null);
    setConfirmClear(false);
    try {
      const next = await api.saveMistralApiKey(apiKeyInput);
      if (!mounted.current) return;
      setStatus(next);
      setApiKeyInput("");
      setMessage({
        kind: "ok",
        text: "API-Key geprüft und sicher im Schlüsselspeicher hinterlegt.",
      });
    } catch (err) {
      if (mounted.current) setMessage({ kind: "error", text: toApiError(err).message });
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  async function handleTest() {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      await api.testMistralApiKey();
      if (mounted.current) {
        setMessage({
          kind: "ok",
          text: "Verbindung zu Mistral EU (api.eu.mistral.ai) erfolgreich.",
        });
      }
    } catch (err) {
      if (mounted.current) setMessage({ kind: "error", text: toApiError(err).message });
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  async function handleClear() {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const next = await api.clearMistralApiKey();
      if (!mounted.current) return;
      setStatus(next);
      setConfirmClear(false);
      setMessage({ kind: "ok", text: "Mistral API-Key entfernt." });
    } catch (err) {
      if (mounted.current) setMessage({ kind: "error", text: toApiError(err).message });
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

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
    <div className="scanner-settings">
      <section className="settings-section" aria-labelledby="scanner-mistral-title">
        <div className="settings-title">
          <h4 id="scanner-mistral-title">Mistral EU (Document OCR)</h4>
          <InfoTip label="Fahrzeugschein-Scanner">
            Beim Scannen fotografierst du den Fahrzeugschein per QR-Code mit dem Handy im selben
            WLAN oder wählst eine Datei am PC. Die App sendet das Bild über den EU-Endpunkt an
            Mistral (mistral-ocr-latest) und trägt die erkannten Angaben nach deiner Prüfung ein.
            Das Foto selbst wird in Werkstatt Motion nie gespeichert.
          </InfoTip>
        </div>

        {messageBox}

        {status === null ? (
          <p className="settings-empty">Wird geladen …</p>
        ) : (
          <div className="backup-card">
            <div className="backup-row">
              <div className="backup-row-label">Status</div>
              <div className="backup-row-body">
                <div
                  className={
                    status.apiKeyConfigured
                      ? "backup-row-value"
                      : "backup-row-value is-muted"
                  }
                >
                  {status.apiKeyConfigured
                    ? "Eingerichtet (EU-Endpunkt aktiv)"
                    : "Noch nicht eingerichtet"}
                </div>
                <div className="scanner-endpoint-hint">Endpunkt: {status.endpoint}</div>
                {status.apiKeyConfigured && (
                  <div className="backup-row-actions">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={busy}
                      onClick={() => void handleTest()}
                    >
                      {busy ? "Wird geprüft …" : "Verbindung testen"}
                    </button>
                    {confirmClear ? (
                      <>
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          disabled={busy}
                          onClick={() => void handleClear()}
                        >
                          Wirklich entfernen
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          disabled={busy}
                          onClick={() => setConfirmClear(false)}
                        >
                          Abbrechen
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={busy}
                        onClick={() => setConfirmClear(true)}
                      >
                        Schlüssel entfernen
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>

            <div className="backup-row">
              <div className="backup-row-label">
                <label htmlFor="mistral-api-key">API-Key</label>
              </div>
              <div className="backup-row-body">
                <form className="scanner-key-form" onSubmit={(event) => void handleSave(event)}>
                  <input
                    id="mistral-api-key"
                    type="password"
                    className="form-input"
                    autoComplete="off"
                    spellCheck={false}
                    value={apiKeyInput}
                    placeholder={
                      status.apiKeyConfigured
                        ? "Neuen API-Key eingeben, um ihn zu ersetzen"
                        : "Mistral API-Key einfügen"
                    }
                    disabled={busy}
                    onChange={(event) => setApiKeyInput(event.target.value)}
                  />
                  <button
                    type="submit"
                    className="btn btn-primary btn-sm"
                    disabled={busy || apiKeyInput.trim() === ""}
                  >
                    {busy ? "Wird geprüft …" : "Prüfen & speichern"}
                  </button>
                </form>
              </div>
            </div>
          </div>
        )}
      </section>

      <section className="settings-section" aria-labelledby="scanner-privacy-title">
        <div className="settings-title">
          <h4 id="scanner-privacy-title">Datenschutz &amp; Einrichtung (DSGVO)</h4>
        </div>
        <div className="backup-card scanner-privacy-card">
          <ul className="scanner-privacy-list">
            <li>
              <strong>Verarbeitung in der EU:</strong> Alle Anfragen gehen ausschließlich an{" "}
              <code>api.eu.mistral.ai</code>. Der API-Key liegt verschlüsselt im Schlüsselspeicher
              deines Betriebssystems.
            </li>
            <li>
              <strong>Keine Bildspeicherung:</strong> Fotos vom Handy werden im lokalen WLAN
              übertragen (ohne EXIF-/GPS-Daten), im Arbeitsspeicher ausgelesen und sofort wieder
              verworfen.
            </li>
            <li>
              <strong>Empfehlung für dein Mistral-Konto:</strong> Erstelle den Key unter{" "}
              <code>console.mistral.ai</code> und deaktiviere unter{" "}
              <code>admin.mistral.ai</code> (Bereich <em>Privacy</em>) die Nutzung deiner
              Anfragen für Modell-Training. Für den gewerblichen Einsatz stellt Mistral dort
              außerdem einen AVV (DPA) bereit.
            </li>
          </ul>
        </div>
      </section>
    </div>
  );
}
