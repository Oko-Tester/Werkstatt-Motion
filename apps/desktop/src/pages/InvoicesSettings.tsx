import { useEffect, useRef, useState } from "react";
import * as api from "../api";
import { toApiError } from "../api";
import { InfoTip } from "../components/InfoTip";
import { InvoicePreview } from "../components/invoices/InvoicePreview";
import {
  CheckField,
  IntegerField,
  SelectField,
  TextAreaField,
  TextField,
} from "../components/invoices/fields";
import { TAX_RATE_OPTIONS, formatTaxRate } from "../invoices";
import { useWorkshop } from "../state/WorkshopProvider";
import type { InvoiceSettings, InvoiceSettingsView } from "../types";

interface Message {
  kind: "ok" | "error";
  text: string;
}

const ACCENT_COLORS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "#2b6cb0", label: "Blau" },
  { value: "#1f2937", label: "Anthrazit" },
  { value: "#c53030", label: "Rot" },
  { value: "#c05621", label: "Orange" },
  { value: "#276749", label: "Grün" },
];

const PRICE_OPTIONS = [
  { value: "gross", label: "mit Umsatzsteuer (brutto)" },
  { value: "net", label: "ohne Umsatzsteuer (netto)" },
] as const;

/**
 * Einstellungen der Rechnungen: Angaben des Betriebs, Steuer, Bank, Nummernkreis,
 * Texte, Aussehen und Ablage. Jede Eingabe wird beim Verlassen des Feldes gespeichert;
 * die Musterrechnung daneben zeigt sofort, wie es aussieht.
 */
export function InvoicesSettings() {
  const { invoices } = useWorkshop();
  const [view, setView] = useState<InvoiceSettingsView | null>(null);
  const [pages, setPages] = useState<string[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<Message | null>(null);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  const previewRun = useRef(0);

  async function refreshSample() {
    const run = ++previewRun.current;
    try {
      const next = await api.previewInvoiceSample();
      if (alive.current && run === previewRun.current) setPages(next);
    } catch {
      // Das Muster ist Beiwerk: Scheitert es, bleibt das letzte stehen.
    }
  }

  function accept(next: InvoiceSettingsView) {
    if (!alive.current) return;
    setView(next);
    invoices.setAutoDraftOnDone(next.settings.autoDraftOnDone);
    void refreshSample();
  }

  useEffect(() => {
    alive.current = true;
    api
      .getInvoiceSettings()
      .then(accept)
      .catch((err) => {
        if (alive.current) setMessage({ kind: "error", text: toApiError(err).message });
      });
    return () => {
      alive.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Speichert eine Änderung. Lehnt das Backend sie ab, steht der Grund am Feld. */
  async function change(patch: Partial<InvoiceSettings>) {
    if (view === null) return;
    const previous = view;
    setMessage(null);
    setErrors({});
    setView({ ...view, settings: { ...view.settings, ...patch } });
    try {
      accept(await api.updateInvoiceSettings({ ...view.settings, ...patch }));
    } catch (err) {
      if (!alive.current) return;
      const apiError = toApiError(err);
      setView(previous);
      if (apiError.field !== undefined) setErrors({ [apiError.field]: apiError.message });
      else setMessage({ kind: "error", text: apiError.message });
    }
  }

  /** Führt eine Aktion mit eigenem Befehl aus (Logo, Ordner, nächste Nummer). */
  async function run(action: () => Promise<InvoiceSettingsView>, field?: string) {
    setBusy(true);
    setMessage(null);
    setErrors({});
    try {
      accept(await action());
    } catch (err) {
      if (!alive.current) return;
      const apiError = toApiError(err);
      if (field !== undefined) setErrors({ [field]: apiError.message });
      else setMessage({ kind: "error", text: apiError.message });
    } finally {
      if (alive.current) setBusy(false);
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

  if (view === null) {
    return messageBox ?? <p className="settings-empty">Wird geladen …</p>;
  }

  const settings = view.settings;
  const taxOptions = [...new Set([...TAX_RATE_OPTIONS, settings.defaultTaxRateBp])]
    .sort((left, right) => right - left)
    .map((rate) => ({ value: rate, label: formatTaxRate(rate) }));

  return (
    <div className="invoice-settings">
      <div className="invoice-settings-form">
        {view.missing.length > 0 && (
          <p className="invoice-setup" role="status">
            Für die erste Rechnung fehlt noch: {view.missing.join(", ")}.
          </p>
        )}
        {messageBox}

        <section className="settings-section" aria-labelledby="invoice-auto-title">
          <div className="settings-title">
            <h4 id="invoice-auto-title">Automatik</h4>
          </div>
          <CheckField
            label="Rechnung vorbereiten, sobald ein Fahrzeug fertig ist"
            checked={settings.autoDraftOnDone}
            onChange={(autoDraftOnDone) => void change({ autoDraftOnDone })}
            hint={
              <InfoTip label="Automatik">
                Setzt du ein Fahrzeug auf „Fertig“, legt die App von selbst einen Entwurf an: mit
                Kunde, Fahrzeug, bekannter Anschrift und den offenen Beträgen als Positionen. Du
                prüfst ihn nur noch und stellst die Rechnung. Hat das Fahrzeug schon eine
                Rechnung, passiert nichts.
              </InfoTip>
            }
          />
        </section>

        <section className="settings-section" aria-labelledby="invoice-company-title">
          <div className="settings-title">
            <h4 id="invoice-company-title">Betrieb</h4>
            <InfoTip label="Betrieb">
              Diese Angaben stehen im Briefkopf und in der Fußzeile jeder Rechnung. Name,
              Anschrift und eine Steuernummer sind Pflicht.
            </InfoTip>
          </div>
          <div className="form-grid">
            <TextField
              className="is-wide"
              label="Name des Betriebs"
              value={settings.companyName}
              onCommit={(companyName) => void change({ companyName })}
            />
            <TextField
              className="is-wide"
              label="Zusatz"
              value={settings.companyExtra}
              placeholder="z. B. Kfz-Meisterbetrieb"
              onCommit={(companyExtra) => void change({ companyExtra })}
            />
            <TextField
              className="is-wide"
              label="Straße und Hausnummer"
              value={settings.street}
              onCommit={(street) => void change({ street })}
            />
            <TextField
              label="PLZ"
              value={settings.zip}
              maxLength={12}
              inputMode="numeric"
              onCommit={(zip) => void change({ zip })}
            />
            <TextField
              className="is-grow"
              label="Ort"
              value={settings.city}
              onCommit={(city) => void change({ city })}
            />
            <TextField
              label="Telefon"
              value={settings.phone}
              inputMode="tel"
              onCommit={(phone) => void change({ phone })}
            />
            <TextField
              className="is-grow"
              label="E-Mail"
              value={settings.email}
              inputMode="email"
              onCommit={(email) => void change({ email })}
            />
            <TextField
              className="is-wide"
              label="Webseite"
              value={settings.website}
              inputMode="url"
              onCommit={(website) => void change({ website })}
            />
          </div>
        </section>

        <section className="settings-section" aria-labelledby="invoice-tax-title">
          <div className="settings-title">
            <h4 id="invoice-tax-title">Steuer</h4>
          </div>
          <div className="form-grid">
            <TextField
              className="is-grow"
              label="Steuernummer"
              value={settings.taxNumber}
              maxLength={30}
              onCommit={(taxNumber) => void change({ taxNumber })}
            />
            <TextField
              className="is-grow"
              label="USt-IdNr."
              value={settings.vatId}
              placeholder="DE123456789"
              error={errors.vatId}
              onCommit={(vatId) => void change({ vatId })}
            />
            <TextField
              className="is-wide"
              label="Finanzamt"
              value={settings.taxOffice}
              placeholder="z. B. Finanzamt Ingolstadt"
              onCommit={(taxOffice) => void change({ taxOffice })}
            />
          </div>
          <CheckField
            label="Kleinunternehmer (§ 19 UStG)"
            checked={settings.smallBusiness}
            onChange={(smallBusiness) => void change({ smallBusiness })}
            hint={
              <InfoTip label="Kleinunternehmer">
                Rechnungen weisen dann keine Umsatzsteuer aus und tragen den Hinweis „Gemäß § 19
                UStG wird keine Umsatzsteuer berechnet“. Ob das für deinen Betrieb gilt, weiß
                dein Steuerberater.
              </InfoTip>
            }
          />
          {!settings.smallBusiness && (
            <div className="form-grid">
              <SelectField
                className="is-grow"
                label="Preise eingeben"
                value={settings.pricesIncludeTax ? "gross" : "net"}
                options={PRICE_OPTIONS}
                hint={
                  <InfoTip label="Preise eingeben">
                    Brutto: Du tippst den Preis, den der Kunde zahlt; die App rechnet die
                    Umsatzsteuer heraus. Netto: Die Umsatzsteuer kommt dazu. Beim Wechsel vergisst
                    die App die gemerkten Preise, weil sie sonst um die Steuer falsch wären.
                  </InfoTip>
                }
                onChange={(mode) => void change({ pricesIncludeTax: mode === "gross" })}
              />
              <SelectField
                label="Steuersatz"
                value={settings.defaultTaxRateBp}
                options={taxOptions}
                onChange={(defaultTaxRateBp) => void change({ defaultTaxRateBp })}
              />
            </div>
          )}
        </section>

        <section className="settings-section" aria-labelledby="invoice-bank-title">
          <div className="settings-title">
            <h4 id="invoice-bank-title">Bank</h4>
          </div>
          <div className="form-grid">
            <TextField
              className="is-wide"
              label="Kontoinhaber"
              value={settings.accountHolder}
              placeholder={settings.companyName}
              onCommit={(accountHolder) => void change({ accountHolder })}
            />
            <TextField
              className="is-wide"
              label="IBAN"
              value={settings.iban.replace(/(.{4})(?=.)/g, "$1 ")}
              error={errors.iban}
              onCommit={(iban) => void change({ iban })}
            />
            <TextField
              label="BIC"
              value={settings.bic}
              maxLength={11}
              error={errors.bic}
              onCommit={(bic) => void change({ bic })}
            />
            <TextField
              className="is-grow"
              label="Bank"
              value={settings.bankName}
              onCommit={(bankName) => void change({ bankName })}
            />
          </div>
          <CheckField
            label="GiroCode auf die Rechnung drucken"
            checked={settings.giroCode}
            onChange={(giroCode) => void change({ giroCode })}
            hint={
              <InfoTip label="GiroCode">
                Ein QR-Code neben der Bankverbindung. Der Kunde scannt ihn mit seiner Banking-App,
                und Empfänger, IBAN, Betrag und Rechnungsnummer sind schon ausgefüllt. Braucht
                eine gültige IBAN.
              </InfoTip>
            }
          />
        </section>

        <section className="settings-section" aria-labelledby="invoice-number-title">
          <div className="settings-title">
            <h4 id="invoice-number-title">Nummer und Zahlung</h4>
          </div>
          <div className="form-grid">
            <TextField
              className="is-grow"
              label="Nummernformat"
              value={settings.numberFormat}
              error={errors.numberFormat}
              hint={
                <InfoTip label="Nummernformat">
                  {"{JJJJ}"} oder {"{JJ}"} steht für das Jahr, {"{NNNN}"} für die fortlaufende
                  Zahl (so viele N, wie sie mindestens Stellen haben soll). Steht das Jahr im
                  Format, beginnt die Zählung jedes Jahr neu bei 1.
                </InfoTip>
              }
              onCommit={(numberFormat) => void change({ numberFormat })}
            />
            <IntegerField
              label="Weiter bei"
              value={view.nextCounter}
              min={1}
              max={999_999_999}
              error={errors.nextCounter}
              hint={
                <InfoTip label="Weiter bei">
                  Die Zahl der nächsten Rechnung. Nur nach vorn verstellbar, etwa wenn du aus
                  einem anderen Programm kommst und dort schon bei 136 warst.
                </InfoTip>
              }
              onCommit={(next) => void run(() => api.setNextInvoiceNumber(next), "nextCounter")}
            />
            <IntegerField
              label="Zahlungsziel (Tage)"
              value={settings.paymentTermDays}
              min={0}
              max={365}
              onCommit={(paymentTermDays) => void change({ paymentTermDays })}
            />
          </div>
          <p className="invoice-next-number">
            Nächste Rechnung: <strong>{view.nextNumber || "–"}</strong>
          </p>
        </section>

        <section className="settings-section" aria-labelledby="invoice-texts-title">
          <div className="settings-title">
            <h4 id="invoice-texts-title">Texte</h4>
            <InfoTip label="Texte">
              Vorgaben für neue Rechnungen. In jeder Rechnung lassen sie sich noch ändern.
            </InfoTip>
          </div>
          <TextAreaField
            label="Über den Positionen"
            value={settings.introText}
            rows={2}
            onCommit={(introText) => void change({ introText })}
          />
          <TextAreaField
            label="Unter der Summe"
            value={settings.closingText}
            rows={2}
            onCommit={(closingText) => void change({ closingText })}
          />
          <TextField
            label="Fußzeile"
            value={settings.footerNote}
            placeholder="z. B. Inhaber, Registergericht"
            onCommit={(footerNote) => void change({ footerNote })}
          />
        </section>

        <section className="settings-section" aria-labelledby="invoice-look-title">
          <div className="settings-title">
            <h4 id="invoice-look-title">Aussehen</h4>
          </div>
          <div className="backup-card">
            <div className="backup-row">
              <div className="backup-row-label">
                Logo
                <InfoTip label="Logo">
                  Ein PNG oder JPEG mit höchstens 1 MB. Es steht oben rechts im Briefkopf. Ohne
                  Logo steht dort der Name des Betriebs.
                </InfoTip>
              </div>
              <div className="backup-row-body">
                {view.logoDataUrl === null ? (
                  <div className="backup-row-value is-muted">Kein Logo</div>
                ) : (
                  <div className="backup-row-value">
                    <img className="invoice-logo-thumb" src={view.logoDataUrl} alt="Logo des Betriebs" />
                  </div>
                )}
                <div className="backup-row-actions">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={busy}
                    onClick={() => void run(() => api.chooseInvoiceLogo(), "logo")}
                  >
                    {view.logoDataUrl === null ? "Bild wählen …" : "Ändern …"}
                  </button>
                  {view.logoDataUrl !== null && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={busy}
                      onClick={() => void run(() => api.clearInvoiceLogo())}
                    >
                      Entfernen
                    </button>
                  )}
                </div>
                {errors.logo !== undefined && (
                  <span className="field-error" role="alert">
                    {errors.logo}
                  </span>
                )}
              </div>
            </div>
            <div className="backup-row">
              <div className="backup-row-label">Akzentfarbe</div>
              <div className="backup-row-body">
                <div className="invoice-colors" role="group" aria-label="Akzentfarbe">
                  {ACCENT_COLORS.map((color) => (
                    <button
                      key={color.value}
                      type="button"
                      className={
                        settings.accentColor === color.value
                          ? "invoice-color is-active"
                          : "invoice-color"
                      }
                      style={{ background: color.value }}
                      aria-label={color.label}
                      aria-pressed={settings.accentColor === color.value}
                      title={color.label}
                      onClick={() => void change({ accentColor: color.value })}
                    />
                  ))}
                  <input
                    type="color"
                    className="invoice-color-input"
                    aria-label="Eigene Farbe"
                    title="Eigene Farbe"
                    value={settings.accentColor}
                    onChange={(event) => void change({ accentColor: event.target.value })}
                  />
                </div>
              </div>
            </div>
          </div>
        </section>

        <section className="settings-section" aria-labelledby="invoice-export-title">
          <div className="settings-title">
            <h4 id="invoice-export-title">Ablage</h4>
          </div>
          <div className="backup-card">
            <div className="backup-row">
              <div className="backup-row-label">
                Ordner
                <InfoTip label="Ablage">
                  Jede gestellte Rechnung landet zusätzlich als PDF in diesem Ordner, nach Jahren
                  sortiert – praktisch für den Steuerberater. Die Rechnungen selbst bleiben in
                  der App und in jeder Datensicherung.
                </InfoTip>
              </div>
              <div className="backup-row-body">
                {view.exportDir === null ? (
                  <div className="backup-row-value is-muted">Noch nicht eingerichtet</div>
                ) : (
                  <div className="backup-row-value">{view.exportDir}</div>
                )}
                <div className="backup-row-actions">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={busy}
                    onClick={() => void run(() => api.chooseInvoiceExportDir())}
                  >
                    {view.exportDir === null ? "Ordner wählen …" : "Ändern …"}
                  </button>
                  {view.exportDir !== null && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={busy}
                      onClick={() => void run(() => api.clearInvoiceExportDir())}
                    >
                      Entfernen
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>
      <InvoicePreview pages={pages} label="Musterrechnung" />
    </div>
  );
}
