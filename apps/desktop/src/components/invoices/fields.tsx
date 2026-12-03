import { useId, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { formatQuantity, parseQuantity, parseSignedEuro } from "../../invoices";
import { centsToEditable, formatCents } from "../../money";

/**
 * Eingabefelder der Rechnungen. Wie überall in der App gilt: Verlassen des Feldes
 * oder Enter speichert, Esc verwirft die Eingabe. Es gibt keinen „Speichern“-Knopf.
 */

interface FieldFrameProps {
  label: string;
  /** Blendet die Beschriftung aus (z. B. in Tabellenzeilen); vorgelesen wird sie weiter. */
  hideLabel?: boolean;
  error?: string;
  className?: string;
  /** Kleiner Zusatz neben der Beschriftung, z. B. ein Info-Knopf. */
  hint?: ReactNode;
  /** Kennung für den Sprung aus der Hinweisliste („Anzeigen“). */
  dataField?: string;
}

function frameClass(className: string | undefined, error: string | undefined): string {
  return ["form-field", className, error === undefined ? "" : "has-error"]
    .filter(Boolean)
    .join(" ");
}

function FieldLabel({
  id,
  label,
  hideLabel,
  hint,
}: {
  id: string;
  label: string;
  hideLabel?: boolean;
  hint?: ReactNode;
}) {
  if (hideLabel) {
    return (
      <label className="visually-hidden" htmlFor={id}>
        {label}
      </label>
    );
  }
  return (
    <span className="form-field-label">
      <label htmlFor={id}>{label}</label>
      {hint}
    </span>
  );
}

function FieldError({ id, error }: { id: string; error?: string }) {
  return error === undefined ? null : (
    <span className="field-error" id={id} role="alert">
      {error}
    </span>
  );
}

interface TextFieldProps extends FieldFrameProps {
  value: string;
  onCommit: (value: string) => void;
  placeholder?: string;
  maxLength?: number;
  autoFocus?: boolean;
  inputMode?: "text" | "numeric" | "decimal" | "tel" | "email" | "url";
  /** Kennung einer `<datalist>` mit Vorschlägen. */
  list?: string;
}

export function TextField({
  label,
  hideLabel,
  error,
  className,
  hint,
  dataField,
  value,
  onCommit,
  placeholder,
  maxLength,
  autoFocus,
  inputMode,
  list,
}: TextFieldProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const id = useId();
  const errorId = useId();

  function commit() {
    if (draft !== null && draft.trim() !== value) onCommit(draft.trim());
    setDraft(null);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter") commit();
    else if (event.key === "Escape") setDraft(null);
  }

  return (
    <div className={frameClass(className, error)} data-check-field={dataField}>
      <FieldLabel id={id} label={label} hideLabel={hideLabel} hint={hint} />
      <input
        id={id}
        value={draft ?? value}
        placeholder={placeholder}
        maxLength={maxLength}
        autoFocus={autoFocus}
        inputMode={inputMode}
        list={list}
        autoComplete="off"
        aria-invalid={error !== undefined}
        aria-describedby={error === undefined ? undefined : errorId}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={handleKeyDown}
      />
      <FieldError id={errorId} error={error} />
    </div>
  );
}

interface TextAreaFieldProps extends FieldFrameProps {
  value: string;
  onCommit: (value: string) => void;
  rows?: number;
  placeholder?: string;
}

/** Mehrzeiliger Text. Strg+Enter speichert sofort, Esc verwirft. */
export function TextAreaField({
  label,
  hideLabel,
  error,
  className,
  hint,
  dataField,
  value,
  onCommit,
  rows = 3,
  placeholder,
}: TextAreaFieldProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const id = useId();
  const errorId = useId();

  function commit() {
    if (draft !== null && draft.trim() !== value) onCommit(draft.trim());
    setDraft(null);
  }

  return (
    <div className={frameClass(className, error)} data-check-field={dataField}>
      <FieldLabel id={id} label={label} hideLabel={hideLabel} hint={hint} />
      <textarea
        id={id}
        rows={rows}
        value={draft ?? value}
        placeholder={placeholder}
        aria-invalid={error !== undefined}
        aria-describedby={error === undefined ? undefined : errorId}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Escape") setDraft(null);
          else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            commit();
          }
        }}
      />
      <FieldError id={errorId} error={error} />
    </div>
  );
}

interface ParsedFieldProps extends FieldFrameProps {
  /** Der gespeicherte Wert als Text zum Bearbeiten. */
  editable: string;
  /** Der gespeicherte Wert, wie er außerhalb der Bearbeitung dasteht. */
  display: string;
  /** Liest die Eingabe; `null` heißt ungültig. */
  parse: (raw: string) => number | null;
  invalidMessage: string;
  onCommit: (value: number) => void;
  placeholder?: string;
  inputMode?: "numeric" | "decimal";
  onEnter?: () => void;
}

/** Zahlenfeld, das seine Eingabe selbst prüft und Ungültiges am Feld meldet. */
function ParsedField({
  label,
  hideLabel,
  error,
  className,
  hint,
  editable,
  display,
  parse,
  invalidMessage,
  onCommit,
  placeholder,
  inputMode = "decimal",
  onEnter,
}: ParsedFieldProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const id = useId();
  const errorId = useId();
  const shownError = invalid ? invalidMessage : error;

  function commit(): boolean {
    if (draft === null || draft.trim() === editable) {
      setDraft(null);
      setInvalid(false);
      return true;
    }
    const parsed = parse(draft);
    if (parsed === null) {
      setInvalid(true);
      return false;
    }
    setInvalid(false);
    setDraft(null);
    onCommit(parsed);
    return true;
  }

  return (
    <div className={frameClass(className, shownError)}>
      <FieldLabel id={id} label={label} hideLabel={hideLabel} hint={hint} />
      <input
        id={id}
        className="is-number"
        value={draft ?? (editing ? editable : display)}
        placeholder={placeholder}
        inputMode={inputMode}
        autoComplete="off"
        aria-invalid={shownError !== undefined}
        aria-describedby={shownError === undefined ? undefined : errorId}
        onFocus={() => setEditing(true)}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          commit();
          setEditing(false);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            if (commit()) onEnter?.();
          } else if (event.key === "Escape") {
            setDraft(null);
            setInvalid(false);
          }
        }}
      />
      <FieldError id={errorId} error={shownError} />
    </div>
  );
}

interface MoneyFieldProps extends FieldFrameProps {
  cents: number;
  onCommit: (cents: number) => void;
  /** Wird nach Enter gerufen, wenn die Eingabe gültig war. */
  onEnter?: () => void;
}

/** Betrag in Euro. Ein Minus davor ist erlaubt (Nachlass als eigene Position). */
export function MoneyField({ cents, onCommit, onEnter, ...frame }: MoneyFieldProps) {
  return (
    <ParsedField
      {...frame}
      editable={cents === 0 ? "" : centsToEditable(cents)}
      display={cents === 0 ? "" : formatCents(cents)}
      parse={(raw) => (raw.trim() === "" ? 0 : parseSignedEuro(raw))}
      invalidMessage="Ungültiger Betrag, z. B. 486,50"
      placeholder="0,00"
      onCommit={onCommit}
      onEnter={onEnter}
    />
  );
}

interface QuantityFieldProps extends FieldFrameProps {
  quantityMilli: number;
  onCommit: (quantityMilli: number) => void;
}

/** Menge mit bis zu drei Nachkommastellen, z. B. 1,5. */
export function QuantityField({ quantityMilli, onCommit, ...frame }: QuantityFieldProps) {
  return (
    <ParsedField
      {...frame}
      editable={formatQuantity(quantityMilli)}
      display={formatQuantity(quantityMilli)}
      parse={parseQuantity}
      invalidMessage="Ungültige Menge, z. B. 1,5"
      onCommit={onCommit}
    />
  );
}

interface IntegerFieldProps extends FieldFrameProps {
  value: number;
  min: number;
  max: number;
  onCommit: (value: number) => void;
}

/** Ganze Zahl in einem festen Bereich, z. B. das Zahlungsziel in Tagen. */
export function IntegerField({ value, min, max, onCommit, ...frame }: IntegerFieldProps) {
  return (
    <ParsedField
      {...frame}
      editable={String(value)}
      display={String(value)}
      inputMode="numeric"
      parse={(raw) => {
        const text = raw.trim();
        if (!/^\d{1,9}$/.test(text)) return null;
        const parsed = Number(text);
        return parsed >= min && parsed <= max ? parsed : null;
      }}
      invalidMessage={`Bitte eine Zahl von ${min} bis ${max}`}
      onCommit={onCommit}
    />
  );
}

interface SelectFieldProps<T extends string | number> extends FieldFrameProps {
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange: (value: T) => void;
}

export function SelectField<T extends string | number>({
  label,
  hideLabel,
  error,
  className,
  hint,
  dataField,
  value,
  options,
  onChange,
}: SelectFieldProps<T>) {
  const id = useId();
  const errorId = useId();
  return (
    <div className={frameClass(className, error)} data-check-field={dataField}>
      <FieldLabel id={id} label={label} hideLabel={hideLabel} hint={hint} />
      <select
        id={id}
        value={String(value)}
        aria-invalid={error !== undefined}
        aria-describedby={error === undefined ? undefined : errorId}
        onChange={(event) => {
          const picked = options.find((option) => String(option.value) === event.target.value);
          if (picked !== undefined) onChange(picked.value);
        }}
      >
        {options.map((option) => (
          <option key={String(option.value)} value={String(option.value)}>
            {option.label}
          </option>
        ))}
      </select>
      <FieldError id={errorId} error={error} />
    </div>
  );
}

interface CheckFieldProps {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  hint?: ReactNode;
}

/** Schalter mit Beschriftung und optionalem Info-Knopf daneben. */
export function CheckField({ label, checked, onChange, disabled, hint }: CheckFieldProps) {
  return (
    <span className="form-check">
      <label className="column-visibility-option">
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled}
          onChange={(event) => onChange(event.target.checked)}
        />
        <span>{label}</span>
      </label>
      {hint}
    </span>
  );
}
