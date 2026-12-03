import { useId, useState } from "react";
import {
  TAX_RATE_OPTIONS,
  UNIT_SUGGESTIONS,
  formatTaxRate,
  lineTotalCents,
} from "../../invoices";
import { formatCents } from "../../money";
import type { CustomerSuggestion, InvoiceCatalogEntry, InvoiceItem } from "../../types";
import { CustomerAutocomplete } from "../CustomerAutocomplete";
import { MoneyField, QuantityField, SelectField, TextField } from "./fields";

interface InvoiceItemsEditorProps {
  items: InvoiceItem[];
  /** Gemerkte Leistungen für die Vorschläge beim Tippen. */
  catalog: InvoiceCatalogEntry[];
  /** Kleinunternehmer weisen keine Umsatzsteuer aus: dann gibt es keine Spalte dafür. */
  showTax: boolean;
  defaultTaxRateBp: number;
  /** Meldungen je Feld, Schlüssel wie `items.<id>.description`. */
  errors: Record<string, string>;
  onChange: (items: InvoiceItem[]) => void;
}

function blankItem(taxRateBp: number): InvoiceItem {
  return {
    id: crypto.randomUUID(),
    description: "",
    quantityMilli: 1000,
    unit: "",
    unitPriceCents: 0,
    taxRateBp,
  };
}

/**
 * Die Positionen einer Rechnung. Beim Tippen der Bezeichnung schlägt die App
 * Leistungen aus früheren Rechnungen vor und trägt Einheit und Preis gleich mit ein.
 */
export function InvoiceItemsEditor({
  items,
  catalog,
  showTax,
  defaultTaxRateBp,
  errors,
  onChange,
}: InvoiceItemsEditorProps) {
  const unitListId = useId();
  const [focusId, setFocusId] = useState<string | null>(null);

  // Die Vorschlagsliste kennt Kunden; eine Leistung passt in dieselbe Form:
  // Bezeichnung groß, Preis und Einheit klein darunter, das Häufigste zuerst.
  const suggestions: CustomerSuggestion[] = catalog.map((entry, index) => ({
    id: String(index),
    customerName: entry.description,
    vehicleName: formatCents(entry.unitPriceCents),
    licensePlate: entry.unit === "" ? null : `je ${entry.unit}`,
    lastUsedAt: String(entry.useCount).padStart(9, "0"),
  }));

  function update(id: string, patch: Partial<InvoiceItem>) {
    onChange(items.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  }

  function add() {
    const item = blankItem(defaultTaxRateBp);
    setFocusId(item.id);
    onChange([...items, item]);
  }

  function remove(id: string) {
    const rest = items.filter((item) => item.id !== id);
    // Eine leere Zeile bleibt immer stehen, damit man sofort weitertippen kann.
    onChange(rest.length === 0 ? [blankItem(defaultTaxRateBp)] : rest);
  }

  const taxOptions = (current: number) =>
    [...new Set([...TAX_RATE_OPTIONS, current])]
      .sort((left, right) => right - left)
      .map((rate) => ({ value: rate, label: formatTaxRate(rate) }));

  return (
    <div className="invoice-items-wrap">
      <table className="invoice-items">
        <thead>
          <tr>
            <th scope="col">Bezeichnung</th>
            <th scope="col" className="invoice-item-quantity is-number">
              Menge
            </th>
            <th scope="col" className="invoice-item-unit">
              Einheit
            </th>
            <th scope="col" className="invoice-item-price is-number">
              Einzelpreis
            </th>
            {showTax && (
              <th scope="col" className="invoice-item-tax">
                USt
              </th>
            )}
            <th scope="col" className="invoice-item-total is-number">
              Gesamt
            </th>
            <th scope="col" className="invoice-item-remove">
              <span className="visually-hidden">Entfernen</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {items.map((item, index) => {
            const position = `Position ${index + 1}`;
            const isLast = index === items.length - 1;
            return (
              <tr key={item.id}>
                <td
                  className="invoice-item-description"
                  data-check-field={`items.${item.id}.description`}
                >
                  <CustomerAutocomplete
                    value={item.description}
                    label={`Bezeichnung (${position})`}
                    suggestions={suggestions}
                    suggestionsLabel="Gemerkte Leistungen"
                    placeholder="Leistung oder Teil"
                    autoFocus={item.id === focusId}
                    error={errors[`items.${item.id}.description`]}
                    onCommit={(description) => update(item.id, { description })}
                    onSelect={(suggestion) => {
                      const entry = catalog[Number(suggestion.id)];
                      if (entry === undefined) return;
                      update(item.id, {
                        description: entry.description,
                        unit: entry.unit,
                        unitPriceCents: entry.unitPriceCents,
                        taxRateBp: entry.taxRateBp,
                      });
                    }}
                  />
                </td>
                <td
                  className="invoice-item-quantity"
                  data-check-field={`items.${item.id}.quantity`}
                >
                  <QuantityField
                    label={`Menge (${position})`}
                    hideLabel
                    quantityMilli={item.quantityMilli}
                    error={errors[`items.${item.id}.quantity`]}
                    onCommit={(quantityMilli) => update(item.id, { quantityMilli })}
                  />
                </td>
                <td className="invoice-item-unit">
                  <TextField
                    label={`Einheit (${position})`}
                    hideLabel
                    value={item.unit}
                    placeholder="Stk"
                    maxLength={12}
                    list={unitListId}
                    onCommit={(unit) => update(item.id, { unit })}
                  />
                </td>
                <td
                  className="invoice-item-price"
                  data-check-field={`items.${item.id}.price`}
                >
                  <MoneyField
                    label={`Einzelpreis (${position})`}
                    hideLabel
                    cents={item.unitPriceCents}
                    onCommit={(unitPriceCents) => update(item.id, { unitPriceCents })}
                    onEnter={isLast ? add : undefined}
                  />
                </td>
                {showTax && (
                  <td className="invoice-item-tax">
                    <SelectField
                      label={`Umsatzsteuer (${position})`}
                      hideLabel
                      value={item.taxRateBp}
                      options={taxOptions(item.taxRateBp)}
                      onChange={(taxRateBp) => update(item.id, { taxRateBp })}
                    />
                  </td>
                )}
                <td className="invoice-item-total">
                  {formatCents(lineTotalCents(item.quantityMilli, item.unitPriceCents))}
                </td>
                <td className="invoice-item-remove">
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`${position} entfernen`}
                    title="Position entfernen"
                    onClick={() => remove(item.id)}
                  >
                    <svg
                      aria-hidden="true"
                      width="16"
                      height="16"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M18 6 6 18" />
                      <path d="m6 6 12 12" />
                    </svg>
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <datalist id={unitListId}>
        {UNIT_SUGGESTIONS.map((unit) => (
          <option key={unit} value={unit} />
        ))}
      </datalist>
      <button type="button" className="btn btn-secondary btn-sm invoice-items-add" onClick={add}>
        + Position
      </button>
    </div>
  );
}
