import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import * as api from "../../api";
import { toApiError } from "../../api";
import { formatCents } from "../../money";
import type { Customer, CustomerDetail, CustomerSummary } from "../../types";

interface CustomerMergeDialogProps {
  /** Der Kunde, der bestehen bleibt und die Daten des doppelten Eintrags übernimmt. */
  target: Customer;
  onMerged: (detail: CustomerDetail, mergedSourceName: string) => void;
  onClose: () => void;
}

function filledFieldLabels(target: Customer, source: CustomerSummary): string[] {
  const labels: string[] = [];
  if (target.extra === "" && source.extra !== "") labels.push("Zusatz");
  if (target.street === "" && source.street !== "") labels.push("Straße");
  if (target.zip === "" && source.zip !== "") labels.push("PLZ");
  if (target.city === "" && source.city !== "") labels.push("Ort");
  if (target.phone === "" && source.phone !== "") labels.push("Telefon");
  if (target.email === "" && source.email !== "") labels.push("E-Mail");
  if (source.note.trim() !== "") {
    if (target.note.trim() === "") labels.push("Notiz");
    else if (
      target.note.trim().toLocaleLowerCase("de-DE") !==
      source.note.trim().toLocaleLowerCase("de-DE")
    ) {
      labels.push("Notiz (wird angehängt)");
    }
  }
  return labels;
}

/**
 * Dialog zum Zusammenführen eines doppelten Kunden in den aktuell geöffneten Kunden.
 * Gestellte Rechnungen bleiben GoBD-konform unverändert und werden per Alias zugeordnet.
 */
export function CustomerMergeDialog({ target, onMerged, onClose }: CustomerMergeDialogProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const [candidates, setCandidates] = useState<CustomerSummary[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void api
      .listCustomers()
      .then((list) => {
        if (!active) return;
        setCandidates(list.filter((entry) => entry.id !== target.id));
      })
      .catch((err) => {
        if (active) setLoadError(toApiError(err).message);
      });
    return () => {
      active = false;
    };
  }, [target.id]);

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => {
      previousFocus?.focus();
    };
  }, []);

  const visibleCandidates = useMemo(() => {
    if (candidates === null) return [];
    const query = search.trim().toLocaleLowerCase("de-DE");
    if (query === "") return candidates;
    return candidates.filter((entry) =>
      [entry.name, entry.extra, entry.street, entry.zip, entry.city, entry.phone, entry.email].some(
        (value) => value.toLocaleLowerCase("de-DE").includes(query),
      ),
    );
  }, [candidates, search]);

  const selected = useMemo(
    () => candidates?.find((entry) => entry.id === selectedId) ?? null,
    [candidates, selectedId],
  );

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape" && !busy) {
      event.preventDefault();
      onClose();
    }
  }

  async function confirmMerge() {
    if (selected === null || busy) return;
    setBusy(true);
    setSubmitError(null);
    try {
      const merged = await api.mergeCustomers(target.id, selected.id);
      onMerged(merged, selected.name);
    } catch (err) {
      setSubmitError(toApiError(err).message);
      setBusy(false);
    }
  }

  const filledFields = selected === null ? [] : filledFieldLabels(target, selected);
  const transferredParts: string[] = [];
  if (selected !== null) {
    if (selected.vehicleCount > 0) {
      transferredParts.push(
        `${selected.vehicleCount} ${selected.vehicleCount === 1 ? "Fahrzeug" : "Fahrzeuge"}`,
      );
    }
    if (selected.invoiceCount > 0) {
      transferredParts.push(
        `${selected.invoiceCount} ${selected.invoiceCount === 1 ? "Rechnung" : "Rechnungen"}`,
      );
    }
    if (selected.openCents > 0) {
      transferredParts.push(`${formatCents(selected.openCents)} offen`);
    }
  }

  return createPortal(
    <div className="modal-backdrop">
      <div
        ref={dialogRef}
        className="modal customer-merge-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={handleKeyDown}
      >
        <h2 id={titleId} className="modal-title">
          Kunden zusammenführen
        </h2>
        <p className="modal-note">
          Wähle den doppelten Kunden aus, der in <strong>{target.name}</strong> übernommen werden
          soll. Der doppelte Eintrag wird danach entfernt.
        </p>

        {loadError !== null ? (
          <p role="alert" className="backup-message is-error">
            {loadError}
          </p>
        ) : candidates === null ? (
          <p className="history-state">Kunden werden geladen …</p>
        ) : candidates.length === 0 ? (
          <p className="customer-empty-note">
            Es gibt keine weiteren Kunden im Verzeichnis, die zusammengeführt werden können.
          </p>
        ) : (
          <>
            <label className="customer-merge-search">
              <span className="visually-hidden">Doppelten Kunden suchen</span>
              <input
                type="search"
                value={search}
                autoFocus
                placeholder="Doppelten Kunden suchen …"
                aria-label="Doppelten Kunden suchen"
                onChange={(event) => setSearch(event.target.value)}
              />
            </label>

            <div className="customer-merge-list" role="radiogroup" aria-label="Doppelten Kunden wählen">
              {visibleCandidates.length === 0 ? (
                <p className="customer-empty-note">Kein passender Kunde gefunden.</p>
              ) : (
                visibleCandidates.map((entry) => {
                  const isSelected = entry.id === selectedId;
                  const meta = [
                    [entry.street, [entry.zip, entry.city].filter(Boolean).join(" ")]
                      .filter(Boolean)
                      .join(", "),
                    entry.phone,
                    entry.vehicleCount > 0
                      ? `${entry.vehicleCount} ${entry.vehicleCount === 1 ? "Fahrzeug" : "Fahrzeuge"}`
                      : "",
                    entry.invoiceCount > 0
                      ? `${entry.invoiceCount} ${entry.invoiceCount === 1 ? "Rechnung" : "Rechnungen"}`
                      : "",
                  ]
                    .filter(Boolean)
                    .join(" · ");
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      role="radio"
                      aria-checked={isSelected}
                      className={
                        isSelected
                          ? "customer-merge-option is-selected"
                          : "customer-merge-option"
                      }
                      onClick={() => {
                        setSelectedId(entry.id);
                        setSubmitError(null);
                      }}
                    >
                      <strong>{entry.name}</strong>
                      <span>{meta || "Keine weiteren Angaben"}</span>
                    </button>
                  );
                })
              )}
            </div>

            {selected !== null && (
              <div className="customer-merge-preview" aria-label="Vorschau der Zusammenführung">
                <p>
                  <strong>{selected.name}</strong> wird in <strong>{target.name}</strong>{" "}
                  übernommen.
                </p>
                <ul>
                  <li>
                    {filledFields.length > 0
                      ? `Fehlende Angaben werden ergänzt: ${filledFields.join(", ")}.`
                      : `Alle bestehenden Stammdaten von „${target.name}“ bleiben unverändert erhalten.`}
                  </li>
                  {transferredParts.length > 0 && (
                    <li>Übernommen bzw. zugeordnet: {transferredParts.join(" · ")}.</li>
                  )}
                  <li>
                    Gestellte Rechnungen bleiben unverändert, erscheinen aber künftig in dieser
                    Kundenakte.
                  </li>
                </ul>
              </div>
            )}
          </>
        )}

        {submitError !== null && (
          <p role="alert" className="backup-message is-error">
            {submitError}
          </p>
        )}

        <div className="modal-actions">
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose}>
            {candidates !== null && candidates.length === 0 ? "Schließen" : "Abbrechen"}
          </button>
          {candidates !== null && candidates.length > 0 && (
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || selected === null}
              onClick={() => void confirmMerge()}
            >
              {busy ? "Wird zusammengeführt …" : "Zusammenführen"}
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
