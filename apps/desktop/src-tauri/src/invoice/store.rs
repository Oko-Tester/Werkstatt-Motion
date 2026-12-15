//! Rechnungen in der Datenbank. Die Regeln sind bewusst schlicht:
//!
//! 1. Ein Entwurf hat keine Nummer und lässt sich frei ändern oder verwerfen.
//! 2. „Stellen“ vergibt die nächste Nummer und friert Inhalt und Betriebsangaben ein.
//!    Der Betrag steht ab dann unter den offenen Zahlungen, bei Bar- oder
//!    Kartenzahlung gleich als bezahlt.
//! 3. Eine gestellte Rechnung ändert sich nie mehr. Ein Fehler wird mit einer
//!    Stornorechnung berichtigt, danach folgt eine neue Rechnung.

use std::collections::HashSet;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use rusqlite::{params, Connection, OptionalExtension, Row};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::db;
use crate::error::ApiError;
use crate::models::Payment;

use super::calc::{self, Totals};
use super::dates;
use super::image;
use super::layout::RenderSource;
use super::model::{
    CatalogEntry, InvoiceCheck, InvoiceDetail, InvoiceDoc, InvoiceItem, InvoiceKind,
    InvoiceSettings, InvoiceSettingsView, InvoiceStatus, InvoiceSummary, LogoAsset, NewDraft,
    PaymentMethod, Recipient, RecipientSuggestion, TaxMode, VehicleInfo, DEFAULT_ACCENT_COLOR,
    MAX_DESCRIPTION_CHARS, MAX_ITEMS, MAX_LINE_CHARS, MAX_PAYMENT_TERM_DAYS, MAX_QUANTITY_MILLI,
    MAX_TEXT_CHARS, MAX_UNIT_PRICE_CENTS,
};
use super::numbering::{NumberFormat, MAX_COUNTER};

/// Ab diesem Bruttobetrag reicht eine Kleinbetragsrechnung nicht mehr; die Anschrift
/// des Kunden gehört dann auf die Rechnung (§ 33 UStDV: bis 250 €).
const SMALL_INVOICE_LIMIT_CENTS: i64 = 25_000;

fn today(conn: &Connection) -> Result<String, ApiError> {
    Ok(conn.query_row("SELECT date('now', 'localtime')", [], |row| row.get(0))?)
}

// ---------- Eingaben säubern ----------

/// Eine Zeile: Leerraum zusammengefasst, Ränder entfernt, auf die Höchstlänge gekürzt.
pub fn clean_line(value: &str, max_chars: usize) -> String {
    let joined = value.split_whitespace().collect::<Vec<_>>().join(" ");
    joined
        .chars()
        .take(max_chars)
        .collect::<String>()
        .trim_end()
        .to_string()
}

/// Mehrzeiliger Text: Zeilen bleiben, mehrere Leerzeilen werden zu einer.
pub fn clean_text(value: &str, max_chars: usize) -> String {
    let normalized = value.replace("\r\n", "\n").replace('\r', "\n");
    let mut lines: Vec<String> = Vec::new();
    for line in normalized.split('\n') {
        let line = line.split_whitespace().collect::<Vec<_>>().join(" ");
        if line.is_empty() && lines.last().is_none_or(|previous| previous.is_empty()) {
            continue;
        }
        lines.push(line);
    }
    lines
        .join("\n")
        .trim()
        .chars()
        .take(max_chars)
        .collect::<String>()
        .trim_end()
        .to_string()
}

fn is_plain_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

fn compact_upper(value: &str) -> String {
    value
        .chars()
        .filter(|character| !character.is_whitespace())
        .collect::<String>()
        .to_uppercase()
}

/// Prüft eine IBAN über ihre Prüfziffer (Modulo 97). Erwartet wird die Schreibweise
/// ohne Leerzeichen in Großbuchstaben.
pub fn is_valid_iban(iban: &str) -> bool {
    let bytes = iban.as_bytes();
    if !(15..=34).contains(&bytes.len())
        || !bytes[..2].iter().all(u8::is_ascii_uppercase)
        || !bytes[2..4].iter().all(u8::is_ascii_digit)
        || !bytes[4..]
            .iter()
            .all(|byte| byte.is_ascii_digit() || byte.is_ascii_uppercase())
        || (iban.starts_with("DE") && bytes.len() != 22)
    {
        return false;
    }
    let remainder = bytes[4..]
        .iter()
        .chain(&bytes[..4])
        .fold(0u32, |remainder, byte| {
            if byte.is_ascii_digit() {
                (remainder * 10 + u32::from(byte - b'0')) % 97
            } else {
                (remainder * 100 + u32::from(byte - b'A') + 10) % 97
            }
        });
    remainder == 1
}

/// `DE89370400440532013000` → `DE89 3704 0044 0532 0130 00`.
pub fn format_iban(iban: &str) -> String {
    iban.as_bytes()
        .chunks(4)
        .map(|chunk| String::from_utf8_lossy(chunk).into_owned())
        .collect::<Vec<_>>()
        .join(" ")
}

fn is_hex_color(value: &str) -> bool {
    value.len() == 7
        && value.starts_with('#')
        && value[1..].bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn normalize_settings(mut settings: InvoiceSettings) -> Result<InvoiceSettings, ApiError> {
    for field in [
        &mut settings.company_name,
        &mut settings.company_extra,
        &mut settings.street,
        &mut settings.city,
        &mut settings.phone,
        &mut settings.email,
        &mut settings.website,
        &mut settings.account_holder,
        &mut settings.bank_name,
    ] {
        *field = clean_line(field, MAX_LINE_CHARS);
    }
    settings.zip = clean_line(&settings.zip, 12);
    settings.tax_number = clean_line(&settings.tax_number, 30);
    settings.tax_office = clean_line(&settings.tax_office, MAX_LINE_CHARS);
    settings.intro_text = clean_text(&settings.intro_text, MAX_TEXT_CHARS);
    settings.closing_text = clean_text(&settings.closing_text, MAX_TEXT_CHARS);
    settings.footer_note = clean_text(&settings.footer_note, 300);

    settings.vat_id = compact_upper(&settings.vat_id);
    if !settings.vat_id.is_empty() {
        let bytes = settings.vat_id.as_bytes();
        let plausible = (4..=14).contains(&bytes.len())
            && bytes[..2].iter().all(u8::is_ascii_uppercase)
            && bytes[2..].iter().all(u8::is_ascii_alphanumeric)
            && (!settings.vat_id.starts_with("DE")
                || (bytes.len() == 11 && bytes[2..].iter().all(u8::is_ascii_digit)));
        if !plausible {
            return Err(ApiError::validation(
                "vatId",
                "Die USt-IdNr. hat nicht die übliche Form, z. B. DE123456789",
            ));
        }
    }

    settings.iban = compact_upper(&settings.iban);
    if !settings.iban.is_empty() && !is_valid_iban(&settings.iban) {
        return Err(ApiError::validation(
            "iban",
            "Die IBAN stimmt nicht (Prüfziffer). Bitte noch einmal prüfen.",
        ));
    }
    settings.bic = compact_upper(&settings.bic);
    if !settings.bic.is_empty()
        && !(matches!(settings.bic.len(), 8 | 11)
            && settings
                .bic
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric()))
    {
        return Err(ApiError::validation(
            "bic",
            "Der BIC hat 8 oder 11 Zeichen, z. B. COBADEFFXXX",
        ));
    }

    settings.number_format = settings.number_format.trim().to_string();
    NumberFormat::parse(&settings.number_format)?;

    if !(0..=10_000).contains(&settings.default_tax_rate_bp) {
        settings.default_tax_rate_bp = InvoiceSettings::default().default_tax_rate_bp;
    }
    settings.payment_term_days = settings.payment_term_days.clamp(0, MAX_PAYMENT_TERM_DAYS);
    settings.accent_color = settings.accent_color.trim().to_lowercase();
    if !is_hex_color(&settings.accent_color) {
        settings.accent_color = DEFAULT_ACCENT_COLOR.to_string();
    }
    Ok(settings)
}

fn normalize_doc(mut doc: InvoiceDoc, settings: &InvoiceSettings) -> Result<InvoiceDoc, ApiError> {
    doc.recipient = Recipient {
        name: clean_line(&doc.recipient.name, MAX_LINE_CHARS),
        extra: clean_line(&doc.recipient.extra, MAX_LINE_CHARS),
        street: clean_line(&doc.recipient.street, MAX_LINE_CHARS),
        zip: clean_line(&doc.recipient.zip, 12),
        city: clean_line(&doc.recipient.city, MAX_LINE_CHARS),
    };
    doc.vehicle.name = clean_line(&doc.vehicle.name, MAX_LINE_CHARS);
    doc.vehicle.license_plate =
        clean_line(&db::normalize_license_plate(&doc.vehicle.license_plate), 20);
    doc.vehicle.vin = compact_upper(&doc.vehicle.vin).chars().take(25).collect();
    doc.vehicle.first_registration = clean_line(&doc.vehicle.first_registration, 12);
    doc.vehicle.mileage = clean_line(&doc.vehicle.mileage, 20);

    if !dates::is_valid(&doc.invoice_date) {
        return Err(ApiError::validation(
            "invoiceDate",
            "Rechnungsdatum fehlt oder ist kein gültiges Datum",
        ));
    }
    if doc.service_date.trim().is_empty() {
        doc.service_date = doc.invoice_date.clone();
    } else if !dates::is_valid(&doc.service_date) {
        return Err(ApiError::validation(
            "serviceDate",
            "Leistungsdatum ist kein gültiges Datum",
        ));
    }
    doc.payment_term_days = doc.payment_term_days.clamp(0, MAX_PAYMENT_TERM_DAYS);
    doc.intro = clean_text(&doc.intro, MAX_TEXT_CHARS);
    doc.closing = clean_text(&doc.closing, MAX_TEXT_CHARS);

    if doc.items.len() > MAX_ITEMS {
        return Err(ApiError::validation(
            "items",
            "Eine Rechnung fasst höchstens 200 Positionen",
        ));
    }
    let mut seen = HashSet::new();
    for item in &mut doc.items {
        if !is_plain_id(&item.id) || !seen.insert(item.id.clone()) {
            item.id = Uuid::new_v4().to_string();
            seen.insert(item.id.clone());
        }
        item.description = clean_line(&item.description, MAX_DESCRIPTION_CHARS);
        item.unit = clean_line(&item.unit, 12);
        item.quantity_milli = item
            .quantity_milli
            .clamp(-MAX_QUANTITY_MILLI, MAX_QUANTITY_MILLI);
        item.unit_price_cents = item
            .unit_price_cents
            .clamp(-MAX_UNIT_PRICE_CENTS, MAX_UNIT_PRICE_CENTS);
        if !(0..=10_000).contains(&item.tax_rate_bp) {
            item.tax_rate_bp = settings.default_tax_rate_bp;
        }
        item.source_payment_id = item.source_payment_id.take().filter(|id| is_plain_id(id));
    }
    Ok(doc)
}

/// Positionen ohne Bezeichnung und ohne Preis sind nur leere Zeilen des Editors.
pub fn is_blank_item(item: &InvoiceItem) -> bool {
    item.description.is_empty() && item.unit_price_cents == 0
}

/// Hinweise zu einem Entwurf. Sperrende Hinweise verhindern das Stellen.
pub fn checks(doc: &InvoiceDoc, settings: &InvoiceSettings, totals: &Totals) -> Vec<InvoiceCheck> {
    let mut checks = Vec::new();
    let mut add = |field: &str, message: String, blocking: bool| {
        checks.push(InvoiceCheck {
            field: field.to_string(),
            message,
            blocking,
        });
    };

    let missing = settings.missing_fields();
    if !missing.is_empty() {
        add(
            "settings",
            format!("In den Einstellungen fehlt noch: {}.", missing.join(", ")),
            true,
        );
    }
    if doc.recipient.name.is_empty() {
        add("recipient.name", "Kunde angeben".to_string(), true);
    }

    let filled: Vec<&InvoiceItem> = doc
        .items
        .iter()
        .filter(|item| !is_blank_item(item))
        .collect();
    if filled.is_empty() {
        add(
            "items",
            "Mindestens eine Position eintragen".to_string(),
            true,
        );
    }
    for item in &filled {
        if item.description.is_empty() {
            add(
                &format!("items.{}.description", item.id),
                "Bezeichnung angeben".to_string(),
                true,
            );
        } else if item.quantity_milli == 0 {
            add(
                &format!("items.{}.quantity", item.id),
                "Menge angeben".to_string(),
                true,
            );
        }
    }
    if !filled.is_empty() && totals.gross_cents <= 0 {
        add(
            "items",
            "Der Rechnungsbetrag muss größer als 0 sein".to_string(),
            true,
        );
    }

    if totals.gross_cents > SMALL_INVOICE_LIMIT_CENTS && !doc.recipient.has_address() {
        add(
            "recipient.street",
            "Über 250 € gehört die Anschrift des Kunden auf die Rechnung.".to_string(),
            false,
        );
    }
    if doc.payment_method == PaymentMethod::Transfer && settings.iban.is_empty() {
        add(
            "settings.iban",
            "Ohne IBAN in den Einstellungen steht keine Bankverbindung auf der Rechnung."
                .to_string(),
            false,
        );
    }
    checks
}

// ---------- Einstellungen ----------

/// Die Einstellungen. Fehlen sie oder sind sie unlesbar, gelten die Vorgaben.
pub fn get_settings(conn: &Connection) -> Result<InvoiceSettings, ApiError> {
    let stored: Option<String> = conn
        .query_row(
            "SELECT data FROM invoice_settings WHERE id = 1",
            [],
            |row| row.get(0),
        )
        .optional()?;
    Ok(stored
        .and_then(|data| serde_json::from_str(&data).ok())
        .unwrap_or_default())
}

fn settings_logo_sha(conn: &Connection) -> Result<Option<String>, ApiError> {
    Ok(conn
        .query_row(
            "SELECT logo_sha256 FROM invoice_settings WHERE id = 1",
            [],
            |row| row.get::<_, Option<String>>(0),
        )
        .optional()?
        .flatten())
}

fn store_settings(
    conn: &Connection,
    settings: &InvoiceSettings,
    logo_sha256: Option<&str>,
) -> Result<(), ApiError> {
    let data = serde_json::to_string(settings)
        .map_err(|_| ApiError::database("Einstellungen konnten nicht gespeichert werden"))?;
    conn.execute(
        "INSERT INTO invoice_settings (id, data, logo_sha256, updated_at)
         VALUES (1, ?1, ?2, ?3)
         ON CONFLICT(id) DO UPDATE SET
            data = excluded.data,
            logo_sha256 = excluded.logo_sha256,
            updated_at = excluded.updated_at",
        params![data, logo_sha256, db::now(conn)?],
    )?;
    Ok(())
}

/// Speichert die Einstellungen. Wechselt die Preisangabe zwischen brutto und netto,
/// vergisst die App die gemerkten Preise – sie wären sonst um die Steuer falsch.
pub fn update_settings(
    conn: &Connection,
    input: InvoiceSettings,
) -> Result<InvoiceSettings, ApiError> {
    let settings = normalize_settings(input)?;
    let tx = conn.unchecked_transaction()?;
    let previous = get_settings(&tx)?;
    let logo = settings_logo_sha(&tx)?;
    store_settings(&tx, &settings, logo.as_deref())?;
    if previous.tax_mode() != settings.tax_mode() {
        tx.execute("DELETE FROM invoice_catalog", [])?;
    }
    tx.commit()?;
    Ok(settings)
}

fn load_asset(conn: &Connection, sha256: &str) -> Result<Option<LogoAsset>, ApiError> {
    Ok(conn
        .query_row(
            "SELECT sha256, mime, data FROM invoice_assets WHERE sha256 = ?1",
            [sha256],
            |row| {
                Ok(LogoAsset {
                    sha256: row.get(0)?,
                    mime: row.get(1)?,
                    data: row.get(2)?,
                })
            },
        )
        .optional()?)
}

/// Das Logo der aktuellen Einstellungen.
pub fn current_logo(conn: &Connection) -> Result<Option<LogoAsset>, ApiError> {
    match settings_logo_sha(conn)? {
        Some(sha256) => load_asset(conn, &sha256),
        None => Ok(None),
    }
}

/// Entfernt Bilder, die weder die Einstellungen noch eine Rechnung noch brauchen.
fn remove_unused_assets(conn: &Connection) -> Result<(), ApiError> {
    conn.execute(
        "DELETE FROM invoice_assets WHERE sha256 NOT IN (
            SELECT logo_sha256 FROM invoice_settings WHERE logo_sha256 IS NOT NULL
            UNION
            SELECT logo_sha256 FROM invoices WHERE logo_sha256 IS NOT NULL
         )",
        [],
    )?;
    Ok(())
}

/// Setzt das Logo für neue Rechnungen. Gestellte Rechnungen behalten ihr altes.
pub fn set_logo(conn: &Connection, data: &[u8]) -> Result<(), ApiError> {
    let info = image::validate_logo(data)?;
    let sha256: String = Sha256::digest(data)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "INSERT OR IGNORE INTO invoice_assets (sha256, mime, data, created_at)
         VALUES (?1, ?2, ?3, ?4)",
        params![sha256, info.kind.mime(), data, db::now(&tx)?],
    )?;
    let settings = get_settings(&tx)?;
    store_settings(&tx, &settings, Some(&sha256))?;
    remove_unused_assets(&tx)?;
    tx.commit()?;
    Ok(())
}

pub fn clear_logo(conn: &Connection) -> Result<(), ApiError> {
    let tx = conn.unchecked_transaction()?;
    let settings = get_settings(&tx)?;
    store_settings(&tx, &settings, None)?;
    remove_unused_assets(&tx)?;
    tx.commit()?;
    Ok(())
}

// ---------- Nummernkreis ----------

struct NextNumber {
    number: String,
    series: String,
    counter: i64,
}

/// Höchster vergebener Zählerstand eines Nummernkreises (0, wenn noch keiner).
fn highest_used_counter(conn: &Connection, series: &str) -> Result<i64, ApiError> {
    Ok(conn.query_row(
        "SELECT COALESCE(MAX(number_counter), 0) FROM invoices WHERE number_series = ?1",
        [series],
        |row| row.get(0),
    )?)
}

/// Die nächste freie Nummer. Vergeben wird immer mindestens eins mehr als die
/// höchste schon benutzte Zahl; eine Nummer kommt nie doppelt vor.
fn next_number(
    conn: &Connection,
    format: &NumberFormat,
    year: i32,
) -> Result<NextNumber, ApiError> {
    let series = format.series(year);
    let stored: i64 = conn
        .query_row(
            "SELECT last_value FROM invoice_counters WHERE series = ?1",
            [&series],
            |row| row.get(0),
        )
        .optional()?
        .unwrap_or(0);
    let mut counter = stored.max(highest_used_counter(conn, &series)?) + 1;
    loop {
        if counter > MAX_COUNTER {
            return Err(ApiError::validation(
                "numberFormat",
                "Der Nummernkreis ist ausgeschöpft",
            ));
        }
        let number = format.render(year, counter);
        let taken: bool = conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM invoices WHERE number = ?1)",
            [&number],
            |row| row.get(0),
        )?;
        if !taken {
            return Ok(NextNumber {
                number,
                series,
                counter,
            });
        }
        // Nach einem Formatwechsel kann eine alte Nummer genauso lauten: überspringen.
        counter += 1;
    }
}

fn store_counter(conn: &Connection, series: &str, counter: i64) -> Result<(), ApiError> {
    conn.execute(
        "INSERT INTO invoice_counters (series, last_value) VALUES (?1, ?2)
         ON CONFLICT(series) DO UPDATE SET last_value = excluded.last_value",
        params![series, counter],
    )?;
    Ok(())
}

/// Legt fest, mit welcher Zahl die nächste Rechnung (im Kreis des heutigen Jahres)
/// weitergeht – etwa beim Umstieg von einem anderen Programm. Zurück geht es nie:
/// Die Zahl muss über der höchsten schon vergebenen liegen.
pub fn set_next_counter(conn: &Connection, next: i64) -> Result<(), ApiError> {
    let settings = get_settings(conn)?;
    let format = NumberFormat::parse(&settings.number_format)?;
    let year = dates::year_of(&today(conn)?).unwrap_or(1970);
    let series = format.series(year);
    let lowest = highest_used_counter(conn, &series)? + 1;
    if next < lowest {
        return Err(ApiError::validation(
            "nextCounter",
            &format!(
                "Die nächste Nummer muss mindestens {lowest} sein, weil {} schon vergeben ist.",
                lowest - 1
            ),
        ));
    }
    if next > MAX_COUNTER {
        return Err(ApiError::validation(
            "nextCounter",
            "Diese Zahl ist zu groß",
        ));
    }
    store_counter(conn, &series, next - 1)
}

/// Alles für die Einstellungsseite (ohne den Ablageordner, den kennt nur der Rechner).
pub fn settings_view(conn: &Connection) -> Result<InvoiceSettingsView, ApiError> {
    let settings = get_settings(conn)?;
    let year = dates::year_of(&today(conn)?).unwrap_or(1970);
    let (next_number, next_counter) = match NumberFormat::parse(&settings.number_format) {
        Ok(format) => {
            let next = next_number(conn, &format, year)?;
            (next.number, next.counter)
        }
        Err(_) => (String::new(), 1),
    };
    let logo_data_url = current_logo(conn)?
        .map(|logo| format!("data:{};base64,{}", logo.mime, BASE64.encode(&logo.data)));
    let missing = settings
        .missing_fields()
        .into_iter()
        .map(str::to_string)
        .collect();
    Ok(InvoiceSettingsView {
        settings,
        logo_data_url,
        next_number,
        next_counter,
        missing,
        export_dir: None,
    })
}

// ---------- Rechnungen lesen ----------

const INVOICE_SELECT: &str = "SELECT i.id, i.status, i.kind, i.number, i.vehicle_id,
        i.customer_name, i.vehicle_name, i.license_plate,
        i.invoice_date, i.due_date, i.gross_cents, i.doc, i.issuer, i.logo_sha256,
        i.created_at, i.updated_at, i.issued_at, i.discarded_at,
        p.id AS payment_id, p.paid_at AS paid_at,
        c.number AS cancelled_by_number,
        o.number AS cancels_number, o.invoice_date AS cancels_date
     FROM invoices i
     LEFT JOIN payments p ON p.invoice_id = i.id AND p.archived_at IS NULL
     LEFT JOIN invoices c ON c.cancels_invoice_id = i.id
     LEFT JOIN invoices o ON o.id = i.cancels_invoice_id";

fn damaged() -> ApiError {
    ApiError::database("Eine Rechnung in der Datenbank ist beschädigt")
}

/// Eine Rechnung, wie sie in der Datenbank steht.
pub struct StoredInvoice {
    pub summary: InvoiceSummary,
    pub doc: InvoiceDoc,
    /// Eingefrorene Betriebsangaben; `None` bei Entwürfen.
    pub issuer: Option<InvoiceSettings>,
    pub logo_sha256: Option<String>,
    /// Datum der stornierten Rechnung (nur bei Stornorechnungen).
    pub cancels_date: Option<String>,
    pub payment_id: Option<String>,
    pub discarded: bool,
}

struct RawInvoice {
    status: String,
    kind: String,
    doc: String,
    issuer: Option<String>,
    stored: StoredInvoice,
}

fn raw_from_row(row: &Row<'_>) -> rusqlite::Result<RawInvoice> {
    Ok(RawInvoice {
        status: row.get("status")?,
        kind: row.get("kind")?,
        doc: row.get("doc")?,
        issuer: row.get("issuer")?,
        stored: StoredInvoice {
            summary: InvoiceSummary {
                id: row.get("id")?,
                status: InvoiceStatus::Draft,
                kind: InvoiceKind::Invoice,
                number: row.get("number")?,
                customer_name: row.get("customer_name")?,
                vehicle_name: row.get("vehicle_name")?,
                license_plate: row.get("license_plate")?,
                vehicle_id: row.get("vehicle_id")?,
                invoice_date: row.get("invoice_date")?,
                due_date: row.get("due_date")?,
                gross_cents: row.get("gross_cents")?,
                paid_at: row.get("paid_at")?,
                cancelled_by_number: row.get("cancelled_by_number")?,
                cancels_number: row.get("cancels_number")?,
                created_at: row.get("created_at")?,
                updated_at: row.get("updated_at")?,
                issued_at: row.get("issued_at")?,
            },
            doc: InvoiceDoc::default(),
            issuer: None,
            logo_sha256: row.get("logo_sha256")?,
            cancels_date: row.get("cancels_date")?,
            payment_id: row.get("payment_id")?,
            discarded: row.get::<_, Option<String>>("discarded_at")?.is_some(),
        },
    })
}

fn stored_from_raw(raw: RawInvoice) -> Result<StoredInvoice, ApiError> {
    let mut stored = raw.stored;
    stored.summary.status = InvoiceStatus::parse(&raw.status).ok_or_else(damaged)?;
    stored.summary.kind = InvoiceKind::parse(&raw.kind).ok_or_else(damaged)?;
    stored.doc = serde_json::from_str(&raw.doc).map_err(|_| damaged())?;
    stored.issuer = raw
        .issuer
        .map(|issuer| serde_json::from_str(&issuer).map_err(|_| damaged()))
        .transpose()?;
    Ok(stored)
}

fn not_found() -> ApiError {
    ApiError::not_found("Rechnung nicht gefunden")
}

/// Lädt eine Rechnung, auch eine verworfene.
fn load_any(conn: &Connection, id: &str) -> Result<StoredInvoice, ApiError> {
    let raw = conn
        .query_row(
            &format!("{INVOICE_SELECT} WHERE i.id = ?1"),
            [id],
            raw_from_row,
        )
        .optional()?
        .ok_or_else(not_found)?;
    stored_from_raw(raw)
}

/// Lädt eine Rechnung; verworfene Entwürfe gelten als nicht vorhanden.
pub fn load(conn: &Connection, id: &str) -> Result<StoredInvoice, ApiError> {
    let stored = load_any(conn, id)?;
    if stored.discarded {
        return Err(not_found());
    }
    Ok(stored)
}

fn require_draft(stored: &StoredInvoice) -> Result<(), ApiError> {
    if stored.summary.status != InvoiceStatus::Draft {
        return Err(ApiError::validation(
            "status",
            "Diese Rechnung ist gestellt und lässt sich nicht mehr ändern",
        ));
    }
    Ok(())
}

fn detail_from(stored: StoredInvoice, current: &InvoiceSettings) -> InvoiceDetail {
    let is_draft = stored.summary.status == InvoiceStatus::Draft;
    let issuer = stored.issuer.as_ref().unwrap_or(current);
    let totals = calc::totals(&stored.doc.items, issuer.tax_mode());
    let checks = if is_draft {
        checks(&stored.doc, issuer, &totals)
    } else {
        Vec::new()
    };
    let mut summary = stored.summary;
    if is_draft {
        summary.gross_cents = totals.gross_cents;
    }
    InvoiceDetail {
        summary,
        prices_include_tax: issuer.tax_mode() == TaxMode::Gross,
        small_business: issuer.tax_mode() == TaxMode::SmallBusiness,
        doc: stored.doc,
        totals,
        checks,
    }
}

pub fn get_invoice(conn: &Connection, id: &str) -> Result<InvoiceDetail, ApiError> {
    let settings = get_settings(conn)?;
    Ok(detail_from(load(conn, id)?, &settings))
}

/// Alle Rechnungen: Entwürfe zuerst, danach gestellte, die neueste oben.
pub fn list_invoices(conn: &Connection) -> Result<Vec<InvoiceSummary>, ApiError> {
    let settings = get_settings(conn)?;
    let mut stmt = conn.prepare(&format!(
        "{INVOICE_SELECT} WHERE i.discarded_at IS NULL
         ORDER BY (i.status = 'draft') DESC,
                  COALESCE(i.issued_at, i.updated_at) DESC,
                  i.number_counter DESC, i.id ASC"
    ))?;
    let raws = stmt
        .query_map([], raw_from_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    raws.into_iter()
        .map(|raw| {
            let stored = stored_from_raw(raw)?;
            let mut summary = stored.summary;
            if summary.status == InvoiceStatus::Draft {
                // Entwürfe folgen den aktuellen Einstellungen (brutto, netto, § 19).
                summary.gross_cents =
                    calc::totals(&stored.doc.items, settings.tax_mode()).gross_cents;
            }
            Ok(summary)
        })
        .collect()
}

// ---------- Entwürfe ----------

fn empty_item(settings: &InvoiceSettings) -> InvoiceItem {
    InvoiceItem {
        id: Uuid::new_v4().to_string(),
        quantity_milli: 1000,
        tax_rate_bp: settings.default_tax_rate_bp,
        ..InvoiceItem::default()
    }
}

/// Ein offener Betrag wird zur Position. Offene Beträge sind, was der Kunde zahlt,
/// also brutto; rechnet der Betrieb netto, wird die Steuer herausgerechnet.
fn item_from_payment(payment: &Payment, settings: &InvoiceSettings) -> InvoiceItem {
    let rate = settings.default_tax_rate_bp;
    InvoiceItem {
        id: Uuid::new_v4().to_string(),
        description: if payment.note.is_empty() {
            "Werkstattleistung".to_string()
        } else {
            payment.note.clone()
        },
        quantity_milli: 1000,
        unit: String::new(),
        unit_price_cents: match settings.tax_mode() {
            TaxMode::Net => calc::net_from_gross(payment.amount_cents, rate),
            _ => payment.amount_cents,
        },
        tax_rate_bp: rate,
        source_payment_id: Some(payment.id.clone()),
    }
}

/// Offene Beträge eines Fahrzeugs, die noch zu keiner Rechnung gehören.
fn open_payments_of_vehicle(conn: &Connection, vehicle_id: &str) -> Result<Vec<Payment>, ApiError> {
    Ok(db::list_open_payments(conn)?
        .into_iter()
        .filter(|payment| {
            payment.invoice_id.is_none() && payment.vehicle_id.as_deref() == Some(vehicle_id)
        })
        .collect())
}

/// Die Anschrift dieses Kunden: zuerst aus dem Kundenverzeichnis, sonst aus früheren Rechnungen.
pub(super) fn known_recipient(conn: &Connection, name: &str) -> Result<Option<Recipient>, ApiError> {
    if let Some(customer) = crate::customers::find_by_name(conn, name)? {
        if !customer.street.is_empty() || !customer.city.is_empty() || !customer.extra.is_empty() {
            return Ok(Some(customer.as_recipient()));
        }
    }
    Ok(list_recipients(conn)?
        .into_iter()
        .find(|known| known.name.to_lowercase() == name.to_lowercase())
        .map(|known| Recipient {
            name: known.name,
            extra: known.extra,
            street: known.street,
            zip: known.zip,
            city: known.city,
        }))
}

/// Die FIN, die zu diesem Fahrzeug schon einmal auf einer Rechnung stand.
pub(super) fn known_vin(
    conn: &Connection,
    vehicle_id: Option<&str>,
    license_plate: &str,
) -> Result<Option<String>, ApiError> {
    let mut stmt = conn.prepare(
        "SELECT doc FROM invoices
         WHERE discarded_at IS NULL
           AND ((?1 IS NOT NULL AND vehicle_id = ?1) OR (?2 <> '' AND license_plate = ?2))
         ORDER BY COALESCE(issued_at, updated_at) DESC LIMIT 20",
    )?;
    let docs = stmt
        .query_map(params![vehicle_id, license_plate], |row| {
            row.get::<_, String>(0)
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(docs
        .iter()
        .filter_map(|doc| serde_json::from_str::<InvoiceDoc>(doc).ok())
        .map(|doc| doc.vehicle.vin)
        .find(|vin| !vin.is_empty()))
}

/// Der Entwurf, der schon zu diesem Fahrzeug gehört. Je Fahrzeug gibt es höchstens
/// einen: Ein zweiter Klick auf „Rechnung“ öffnet ihn wieder.
fn draft_for_vehicle(conn: &Connection, vehicle_id: &str) -> Result<Option<String>, ApiError> {
    Ok(conn
        .query_row(
            "SELECT id FROM invoices
             WHERE status = 'draft' AND discarded_at IS NULL AND vehicle_id = ?1
             ORDER BY updated_at DESC LIMIT 1",
            [vehicle_id],
            |row| row.get(0),
        )
        .optional()?)
}

/// Der Entwurf, in dem dieser offene Betrag schon als Position steht.
fn draft_for_payment(conn: &Connection, payment_id: &str) -> Result<Option<String>, ApiError> {
    let mut stmt = conn.prepare(
        "SELECT id, doc FROM invoices WHERE status = 'draft' AND discarded_at IS NULL
         ORDER BY updated_at DESC",
    )?;
    let drafts = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(drafts.into_iter().find_map(|(id, doc)| {
        let doc: InvoiceDoc = serde_json::from_str(&doc).ok()?;
        doc.items
            .iter()
            .any(|item| item.source_payment_id.as_deref() == Some(payment_id))
            .then_some(id)
    }))
}

fn doc_json(doc: &InvoiceDoc) -> Result<String, ApiError> {
    serde_json::to_string(doc)
        .map_err(|_| ApiError::database("Rechnung konnte nicht gespeichert werden"))
}

/// Legt einen Entwurf an – leer, aus einem Fahrzeug, aus einem offenen Betrag oder als
/// Kopie einer Rechnung. Anschrift und FIN kommen aus früheren Rechnungen dazu.
pub fn create_draft(conn: &Connection, input: NewDraft) -> Result<InvoiceDetail, ApiError> {
    let tx = conn.unchecked_transaction()?;
    let settings = get_settings(&tx)?;
    let today = today(&tx)?;
    let mut doc = InvoiceDoc {
        invoice_date: today.clone(),
        service_date: today,
        payment_method: PaymentMethod::Transfer,
        payment_term_days: settings.payment_term_days,
        intro: settings.intro_text.clone(),
        closing: settings.closing_text.clone(),
        ..InvoiceDoc::default()
    };
    let mut vehicle_id: Option<String> = None;

    if let Some(source_id) = input.copy_of.as_deref() {
        let source = load(&tx, source_id)?;
        if source.summary.kind == InvoiceKind::Cancellation {
            return Err(ApiError::validation(
                "copyOf",
                "Eine Stornorechnung lässt sich nicht kopieren",
            ));
        }
        vehicle_id = source.summary.vehicle_id.clone();
        doc.recipient = source.doc.recipient;
        doc.vehicle = source.doc.vehicle;
        doc.payment_method = source.doc.payment_method;
        doc.payment_term_days = source.doc.payment_term_days;
        doc.intro = source.doc.intro;
        doc.closing = source.doc.closing;
        doc.items = source
            .doc
            .items
            .into_iter()
            .map(|item| InvoiceItem {
                id: Uuid::new_v4().to_string(),
                source_payment_id: None,
                ..item
            })
            .collect();
    } else if let Some(payment_id) = input.payment_id.as_deref() {
        let payment = db::get_payment(&tx, payment_id)?;
        if let Some(number) = payment.invoice_number.as_deref() {
            return Err(ApiError::validation(
                "paymentId",
                &format!("Zu diesem Betrag gibt es schon die Rechnung {number}"),
            ));
        }
        if payment.paid_at.is_some() || payment.archived_at.is_some() {
            return Err(ApiError::validation(
                "paymentId",
                "Dieser Betrag ist nicht mehr offen",
            ));
        }
        if let Some(existing) = draft_for_payment(&tx, &payment.id)? {
            tx.commit()?;
            return get_invoice(conn, &existing);
        }
        doc.recipient.name = payment.customer_name.clone();
        doc.vehicle.name = payment.vehicle_name.clone();
        doc.vehicle.license_plate = payment.license_plate.clone();
        if let Some(id) = payment.vehicle_id.as_deref() {
            if let Ok(vehicle) = db::get_vehicle(&tx, id) {
                doc.vehicle.name = vehicle.vehicle_name;
                doc.vehicle.license_plate = vehicle.license_plate;
            }
            vehicle_id = Some(id.to_string());
        }
        doc.items.push(item_from_payment(&payment, &settings));
    } else if let Some(id) = input.vehicle_id.as_deref() {
        let vehicle = db::get_vehicle(&tx, id)?;
        if let Some(existing) = draft_for_vehicle(&tx, id)? {
            tx.commit()?;
            return get_invoice(conn, &existing);
        }
        doc.recipient.name = vehicle.customer_name;
        doc.vehicle.name = vehicle.vehicle_name;
        doc.vehicle.license_plate = vehicle.license_plate;
        doc.items = open_payments_of_vehicle(&tx, id)?
            .iter()
            .map(|payment| item_from_payment(payment, &settings))
            .collect();
        vehicle_id = Some(id.to_string());
    } else if let Some(customer_vehicle_id) = input.customer_vehicle_id.as_deref() {
        let vehicle = crate::customers::get_customer_vehicle_record(&tx, customer_vehicle_id)?;
        let customer = crate::customers::get_customer_record(&tx, &vehicle.customer_id)?;
        doc.recipient = customer.as_recipient();
        doc.vehicle = vehicle.as_vehicle_info();
    } else if let Some(customer_id) = input.customer_id.as_deref() {
        let customer = crate::customers::get_customer_record(&tx, customer_id)?;
        doc.recipient = customer.as_recipient();
        let vehicles = crate::customers::list_vehicles_for_customer(&tx, &customer.id)?;
        if vehicles.len() == 1 {
            doc.vehicle = vehicles[0].as_vehicle_info();
        }
    }

    if input.copy_of.is_none() && !doc.recipient.name.is_empty() {
        if let Some(known) = known_recipient(&tx, &doc.recipient.name)? {
            doc.recipient = Recipient {
                name: doc.recipient.name,
                ..known
            };
        }
    }
    if doc.vehicle.vin.is_empty() {
        if let Some(vin) = known_vin(&tx, vehicle_id.as_deref(), &doc.vehicle.license_plate)? {
            doc.vehicle.vin = vin;
        }
    }
    if doc.items.is_empty() {
        doc.items.push(empty_item(&settings));
    }

    let doc = normalize_doc(doc, &settings)?;
    let totals = calc::totals(&doc.items, settings.tax_mode());
    let id = Uuid::new_v4().to_string();
    let timestamp = db::now(&tx)?;
    tx.execute(
        "INSERT INTO invoices (
            id, status, kind, vehicle_id, customer_name, vehicle_name, license_plate,
            invoice_date, net_cents, tax_cents, gross_cents, doc, created_at, updated_at
         ) VALUES (?1, 'draft', 'invoice', ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11)",
        params![
            id,
            vehicle_id,
            doc.recipient.name,
            doc.vehicle.name,
            doc.vehicle.license_plate,
            doc.invoice_date,
            totals.net_cents,
            totals.tax_cents,
            totals.gross_cents,
            doc_json(&doc)?,
            timestamp,
        ],
    )?;
    tx.commit()?;
    get_invoice(conn, &id)
}

/// Speichert den Inhalt eines Entwurfs.
pub fn update_draft(
    conn: &Connection,
    id: &str,
    doc: InvoiceDoc,
) -> Result<InvoiceDetail, ApiError> {
    let settings = get_settings(conn)?;
    require_draft(&load(conn, id)?)?;
    let doc = normalize_doc(doc, &settings)?;
    let totals = calc::totals(&doc.items, settings.tax_mode());
    conn.execute(
        "UPDATE invoices
         SET customer_name = ?2, vehicle_name = ?3, license_plate = ?4, invoice_date = ?5,
             net_cents = ?6, tax_cents = ?7, gross_cents = ?8, doc = ?9, updated_at = ?10
         WHERE id = ?1 AND status = 'draft'",
        params![
            id,
            doc.recipient.name,
            doc.vehicle.name,
            doc.vehicle.license_plate,
            doc.invoice_date,
            totals.net_cents,
            totals.tax_cents,
            totals.gross_cents,
            doc_json(&doc)?,
            db::now(conn)?,
        ],
    )?;
    get_invoice(conn, id)
}

/// Verwirft einen Entwurf. Bis zum nächsten Start lässt er sich zurückholen.
pub fn discard_draft(conn: &Connection, id: &str) -> Result<(), ApiError> {
    require_draft(&load(conn, id)?)?;
    conn.execute(
        "UPDATE invoices SET discarded_at = ?2 WHERE id = ?1 AND status = 'draft'",
        params![id, db::now(conn)?],
    )?;
    Ok(())
}

/// Macht „Verwerfen“ rückgängig.
pub fn restore_draft(conn: &Connection, id: &str) -> Result<InvoiceDetail, ApiError> {
    require_draft(&load_any(conn, id)?)?;
    conn.execute(
        "UPDATE invoices SET discarded_at = NULL WHERE id = ?1 AND status = 'draft'",
        [id],
    )?;
    get_invoice(conn, id)
}

/// Räumt verworfene Entwürfe endgültig weg (beim Start der App).
pub fn purge_discarded_drafts(conn: &Connection) -> Result<(), ApiError> {
    conn.execute(
        "DELETE FROM invoices WHERE status = 'draft' AND discarded_at IS NOT NULL",
        [],
    )?;
    Ok(())
}

// ---------- Stellen, Storno, Bezahlt ----------

fn first_blocking(checks: &[InvoiceCheck]) -> Option<ApiError> {
    checks
        .iter()
        .find(|check| check.blocking)
        .map(|check| ApiError::validation(&check.field, &check.message))
}

/// Merkt sich die Positionen einer gestellten Rechnung für die Vorschläge.
fn remember_items(
    conn: &Connection,
    items: &[InvoiceItem],
    timestamp: &str,
) -> Result<(), ApiError> {
    for item in items {
        // Nachlässe und Stornozeilen sind keine wiederkehrenden Leistungen.
        if item.description.is_empty() || item.unit_price_cents < 0 || item.quantity_milli < 0 {
            continue;
        }
        conn.execute(
            "INSERT INTO invoice_catalog
                (key, description, unit, unit_price_cents, tax_rate_bp, use_count, last_used_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 1, ?6)
             ON CONFLICT(key) DO UPDATE SET
                description = excluded.description,
                unit = excluded.unit,
                unit_price_cents = excluded.unit_price_cents,
                tax_rate_bp = excluded.tax_rate_bp,
                use_count = use_count + 1,
                last_used_at = excluded.last_used_at",
            params![
                item.description.to_lowercase(),
                item.description,
                item.unit,
                item.unit_price_cents,
                item.tax_rate_bp,
                timestamp,
            ],
        )?;
    }
    Ok(())
}

fn insert_invoice_payment(
    conn: &Connection,
    invoice_id: &str,
    vehicle_id: Option<&str>,
    doc: &InvoiceDoc,
    amount_cents: i64,
    timestamp: &str,
    paid: bool,
) -> Result<(), ApiError> {
    conn.execute(
        "INSERT INTO payments (
            id, vehicle_id, customer_name, vehicle_name, license_plate,
            amount_cents, note, created_at, updated_at, paid_at, invoice_id
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, '', ?7, ?7, ?8, ?9)",
        params![
            Uuid::new_v4().to_string(),
            vehicle_id,
            doc.recipient.name,
            doc.vehicle.name,
            doc.vehicle.license_plate,
            amount_cents,
            timestamp,
            paid.then_some(timestamp),
            invoice_id,
        ],
    )?;
    Ok(())
}

/// Stellt die Rechnung: Nummer vergeben, Inhalt und Betriebsangaben einfrieren, den
/// Betrag unter die offenen Zahlungen setzen (bar und Karte: gleich bezahlt). Offene
/// Beträge, aus denen Positionen entstanden sind, gehen in der Rechnung auf.
pub fn issue(conn: &Connection, id: &str) -> Result<InvoiceDetail, ApiError> {
    let tx = conn.unchecked_transaction()?;
    let settings = get_settings(&tx)?;
    let stored = load(&tx, id)?;
    require_draft(&stored)?;

    let mut doc = normalize_doc(stored.doc, &settings)?;
    let draft_totals = calc::totals(&doc.items, settings.tax_mode());
    if let Some(error) = first_blocking(&checks(&doc, &settings, &draft_totals)) {
        return Err(error);
    }

    // Welche offenen Beträge gehen in dieser Rechnung auf?
    let mut source_ids: Vec<String> = Vec::new();
    doc.items.retain(|item| !is_blank_item(item));
    for item in &mut doc.items {
        if let Some(source) = item.source_payment_id.take() {
            if !source_ids.contains(&source) {
                source_ids.push(source);
            }
        }
    }
    let totals = calc::totals(&doc.items, settings.tax_mode());

    let year = dates::year_of(&doc.invoice_date).ok_or_else(damaged)?;
    let format = NumberFormat::parse(&settings.number_format)?;
    let next = next_number(&tx, &format, year)?;
    store_counter(&tx, &next.series, next.counter)?;

    let paid = doc.payment_method.is_paid_on_issue();
    let due_date = if paid {
        None
    } else {
        dates::add_days(&doc.invoice_date, doc.payment_term_days)
    };
    let issuer = serde_json::to_string(&settings)
        .map_err(|_| ApiError::database("Rechnung konnte nicht gespeichert werden"))?;
    let logo_sha256 = settings_logo_sha(&tx)?;
    let timestamp = db::now(&tx)?;

    let changed = tx.execute(
        "UPDATE invoices
         SET status = 'issued', number = ?2, number_series = ?3, number_counter = ?4,
             customer_name = ?5, vehicle_name = ?6, license_plate = ?7, invoice_date = ?8,
             due_date = ?9, net_cents = ?10, tax_cents = ?11, gross_cents = ?12, doc = ?13,
             issuer = ?14, logo_sha256 = ?15, issued_at = ?16, updated_at = ?16
         WHERE id = ?1 AND status = 'draft'",
        params![
            id,
            next.number,
            next.series,
            next.counter,
            doc.recipient.name,
            doc.vehicle.name,
            doc.vehicle.license_plate,
            doc.invoice_date,
            due_date,
            totals.net_cents,
            totals.tax_cents,
            totals.gross_cents,
            doc_json(&doc)?,
            issuer,
            logo_sha256,
            timestamp,
        ],
    )?;
    if changed != 1 {
        return Err(not_found());
    }

    // Die Zahlung zur Rechnung: Der erste noch offene Quellbetrag wird zur Zahlung
    // der Rechnung, weitere gehen darin auf. Ohne Quelle entsteht eine neue Zahlung.
    let open_sources: Vec<_> = source_ids
        .iter()
        .filter_map(|source| db::get_payment(&tx, source).ok())
        .filter(|payment| {
            payment.paid_at.is_none()
                && payment.archived_at.is_none()
                && payment.invoice_id.is_none()
        })
        .collect();
    if let Some((first, absorbed)) = open_sources.split_first() {
        // Die Notizen aller aufgegangenen Beträge bleiben an der Zahlung stehen – sonst
        // stünde dort nur die des ersten, als wäre das die ganze Rechnung.
        let mut notes: Vec<&str> = Vec::new();
        for payment in &open_sources {
            let note = payment.note.trim();
            if !note.is_empty() && !notes.contains(&note) {
                notes.push(note);
            }
        }
        tx.execute(
            "UPDATE payments
             SET invoice_id = ?2, vehicle_id = COALESCE(?3, vehicle_id), customer_name = ?4,
                 vehicle_name = ?5, license_plate = ?6, amount_cents = ?7, updated_at = ?8,
                 paid_at = ?9, note = ?10, completed_vehicle_on_paid = 0,
                 vehicle_history_created_on_paid = 0
             WHERE id = ?1",
            params![
                first.id,
                id,
                stored.summary.vehicle_id,
                doc.recipient.name,
                doc.vehicle.name,
                doc.vehicle.license_plate,
                totals.gross_cents,
                timestamp,
                paid.then_some(timestamp.as_str()),
                notes.join(" · "),
            ],
        )?;
        for payment in absorbed {
            tx.execute(
                "UPDATE payments SET archived_at = ?2, updated_at = ?2 WHERE id = ?1",
                params![payment.id, timestamp],
            )?;
        }
    } else {
        insert_invoice_payment(
            &tx,
            id,
            stored.summary.vehicle_id.as_deref(),
            &doc,
            totals.gross_cents,
            &timestamp,
            paid,
        )?;
    }

    remember_items(&tx, &doc.items, &timestamp)?;
    crate::customers::remember_from_invoice(&tx, &doc.recipient, &doc.vehicle)?;
    tx.commit()?;
    get_invoice(conn, id)
}

/// Storniert eine gestellte Rechnung mit einer Stornorechnung: eigene Nummer, dieselben
/// Positionen mit umgekehrtem Vorzeichen, Bezug auf die Rechnung. Ein noch offener
/// Betrag verschwindet aus den offenen Zahlungen; eine schon erhaltene Zahlung bleibt
/// in der Historie stehen.
pub fn cancel(conn: &Connection, id: &str) -> Result<InvoiceDetail, ApiError> {
    let tx = conn.unchecked_transaction()?;
    let settings = get_settings(&tx)?;
    let original = load(&tx, id)?;
    if original.summary.status != InvoiceStatus::Issued {
        return Err(ApiError::validation(
            "status",
            "Ein Entwurf wird nicht storniert, sondern verworfen",
        ));
    }
    if original.summary.kind != InvoiceKind::Invoice {
        return Err(ApiError::validation(
            "kind",
            "Eine Stornorechnung lässt sich nicht stornieren",
        ));
    }
    if let Some(number) = original.summary.cancelled_by_number.as_deref() {
        return Err(ApiError::validation(
            "status",
            &format!("Diese Rechnung ist bereits storniert ({number})"),
        ));
    }
    let original_number = original.summary.number.clone().ok_or_else(damaged)?;
    // Die Stornorechnung spiegelt die Rechnung: Betriebsangaben und Steuerregeln von
    // damals, nur Nummer und Datum sind neu.
    let issuer = original.issuer.clone().unwrap_or_else(|| settings.clone());

    let today = today(&tx)?;
    let mut doc = original.doc.clone();
    for item in &mut doc.items {
        item.quantity_milli = -item.quantity_milli;
    }
    doc.intro = format!(
        "Hiermit stornieren wir die Rechnung {} vom {} vollständig.",
        original_number,
        dates::german(&original.summary.invoice_date)
    );
    doc.closing = String::new();
    doc.invoice_date = today;
    let totals = calc::totals(&doc.items, issuer.tax_mode());

    let year = dates::year_of(&doc.invoice_date).ok_or_else(damaged)?;
    let format = NumberFormat::parse(&settings.number_format)?;
    let next = next_number(&tx, &format, year)?;
    store_counter(&tx, &next.series, next.counter)?;

    let cancellation_id = Uuid::new_v4().to_string();
    let timestamp = db::now(&tx)?;
    tx.execute(
        "INSERT INTO invoices (
            id, status, kind, number, number_series, number_counter, vehicle_id,
            cancels_invoice_id, customer_name, vehicle_name, license_plate, invoice_date,
            net_cents, tax_cents, gross_cents, doc, issuer, logo_sha256,
            created_at, updated_at, issued_at
         ) VALUES (
            ?1, 'issued', 'cancellation', ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10,
            ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?17, ?17
         )",
        params![
            cancellation_id,
            next.number,
            next.series,
            next.counter,
            original.summary.vehicle_id,
            id,
            doc.recipient.name,
            doc.vehicle.name,
            doc.vehicle.license_plate,
            doc.invoice_date,
            totals.net_cents,
            totals.tax_cents,
            totals.gross_cents,
            doc_json(&doc)?,
            serde_json::to_string(&issuer)
                .map_err(|_| ApiError::database("Rechnung konnte nicht gespeichert werden"))?,
            original.logo_sha256,
            timestamp,
        ],
    )?;
    tx.execute(
        "UPDATE payments SET archived_at = ?2, updated_at = ?2
         WHERE invoice_id = ?1 AND archived_at IS NULL AND paid_at IS NULL",
        params![id, timestamp],
    )?;
    tx.commit()?;
    get_invoice(conn, &cancellation_id)
}

/// Markiert eine gestellte Rechnung als bezahlt oder wieder als offen. Es ist dieselbe
/// Zahlung, die auch unter den offenen Zahlungen steht.
pub fn set_paid(conn: &Connection, id: &str, paid: bool) -> Result<InvoiceDetail, ApiError> {
    let stored = load(conn, id)?;
    if stored.summary.status != InvoiceStatus::Issued || stored.summary.kind != InvoiceKind::Invoice
    {
        return Err(ApiError::validation(
            "status",
            "Nur gestellte Rechnungen lassen sich als bezahlt markieren",
        ));
    }
    if stored.summary.cancelled_by_number.is_some() {
        return Err(ApiError::validation(
            "status",
            "Diese Rechnung ist storniert",
        ));
    }
    match stored.payment_id.as_deref() {
        Some(payment_id) if paid => {
            db::mark_payment_paid(conn, payment_id)?;
        }
        Some(payment_id) => {
            db::restore_payment(conn, payment_id)?;
        }
        None => {
            let timestamp = db::now(conn)?;
            insert_invoice_payment(
                conn,
                id,
                stored.summary.vehicle_id.as_deref(),
                &stored.doc,
                stored.summary.gross_cents,
                &timestamp,
                paid,
            )?;
        }
    }
    get_invoice(conn, id)
}

// ---------- Vorschläge ----------

/// Gemerkte Leistungen, die häufigsten zuerst.
pub fn list_catalog(conn: &Connection) -> Result<Vec<CatalogEntry>, ApiError> {
    let mut stmt = conn.prepare(
        "SELECT description, unit, unit_price_cents, tax_rate_bp, use_count
         FROM invoice_catalog
         ORDER BY use_count DESC, last_used_at DESC, key ASC LIMIT 500",
    )?;
    let entries = stmt
        .query_map([], |row| {
            Ok(CatalogEntry {
                description: row.get(0)?,
                unit: row.get(1)?,
                unit_price_cents: row.get(2)?,
                tax_rate_bp: row.get(3)?,
                use_count: row.get(4)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(entries)
}

/// Anschriften aus dem Kundenverzeichnis sowie aus früheren Rechnungen.
pub fn list_recipients(conn: &Connection) -> Result<Vec<RecipientSuggestion>, ApiError> {
    let mut seen = crate::customers::merged_alias_keys(conn)?;
    let mut recipients = Vec::new();
    for customer in crate::customers::list_active_records(conn)? {
        if seen.insert(customer.name.trim().to_lowercase()) {
            recipients.push(RecipientSuggestion {
                name: customer.name,
                extra: customer.extra,
                street: customer.street,
                zip: customer.zip,
                city: customer.city,
            });
        }
    }
    let mut stmt = conn.prepare(
        "SELECT doc FROM invoices
         WHERE discarded_at IS NULL AND kind = 'invoice' AND trim(customer_name) <> ''
         ORDER BY COALESCE(issued_at, updated_at) DESC LIMIT 5000",
    )?;
    let docs = stmt
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for doc in docs {
        let Ok(doc) = serde_json::from_str::<InvoiceDoc>(&doc) else {
            continue;
        };
        let recipient = doc.recipient;
        if recipient.street.is_empty() && recipient.city.is_empty() {
            continue;
        }
        if seen.insert(recipient.name.to_lowercase()) {
            recipients.push(RecipientSuggestion {
                name: recipient.name,
                extra: recipient.extra,
                street: recipient.street,
                zip: recipient.zip,
                city: recipient.city,
            });
        }
    }
    Ok(recipients)
}

// ---------- Setzen ----------

/// Alles, was Vorschau und PDF einer Rechnung brauchen. Ein Entwurf nimmt die
/// aktuellen Einstellungen und das aktuelle Logo; eine gestellte Rechnung den Stand,
/// der beim Stellen eingefroren wurde.
pub fn render_source(conn: &Connection, id: &str) -> Result<RenderSource, ApiError> {
    let stored = load(conn, id)?;
    let is_draft = stored.summary.status == InvoiceStatus::Draft;
    let (issuer, logo) = if is_draft {
        (get_settings(conn)?, current_logo(conn)?)
    } else {
        let issuer = stored.issuer.clone().ok_or_else(damaged)?;
        let logo = match stored.logo_sha256.as_deref() {
            Some(sha256) => load_asset(conn, sha256)?,
            None => None,
        };
        (issuer, logo)
    };
    let due_date = if is_draft {
        (stored.doc.payment_method == PaymentMethod::Transfer)
            .then(|| dates::add_days(&stored.doc.invoice_date, stored.doc.payment_term_days))
            .flatten()
    } else {
        stored.summary.due_date.clone()
    };
    let cancels = stored
        .summary
        .cancels_number
        .clone()
        .zip(stored.cancels_date.clone());
    Ok(RenderSource {
        kind: stored.summary.kind,
        number: stored.summary.number.clone(),
        watermark: is_draft.then_some("ENTWURF"),
        doc: stored.doc,
        issuer,
        due_date,
        cancels,
        logo,
        issued_at: stored.summary.issued_at,
    })
}

/// Eine Musterrechnung mit den aktuellen Einstellungen, für die Vorschau auf der
/// Einstellungsseite. Fehlen Angaben des Betriebs noch, stehen Platzhalter da.
pub fn sample_source(conn: &Connection) -> Result<RenderSource, ApiError> {
    let mut issuer = get_settings(conn)?;
    let today = today(conn)?;
    let year = dates::year_of(&today).unwrap_or(1970);
    let number = NumberFormat::parse(&issuer.number_format)
        .ok()
        .and_then(|format| next_number(conn, &format, year).ok())
        .map(|next| next.number)
        .unwrap_or_else(|| "RE-0001".to_string());

    for (value, placeholder) in [
        (&mut issuer.company_name, "Ihr Betrieb"),
        (&mut issuer.street, "Musterstraße 1"),
        (&mut issuer.zip, "12345"),
        (&mut issuer.city, "Musterstadt"),
    ] {
        if value.is_empty() {
            *value = placeholder.to_string();
        }
    }
    if issuer.tax_number.is_empty() && issuer.vat_id.is_empty() {
        issuer.tax_number = "123/456/78901".to_string();
    }

    let rate = issuer.default_tax_rate_bp;
    let items = [
        ("Ölwechsel inkl. Ölfilter", 1000, "", 8900),
        ("Bremsbeläge vorne erneuern", 1000, "", 18900),
        ("Arbeitszeit", 1500, "Std", 9500),
        ("Kleinmaterial", 1000, "", 1250),
    ]
    .into_iter()
    .enumerate()
    .map(
        |(index, (description, quantity_milli, unit, unit_price_cents))| InvoiceItem {
            id: format!("muster-{index}"),
            description: description.to_string(),
            quantity_milli,
            unit: unit.to_string(),
            unit_price_cents,
            tax_rate_bp: rate,
            source_payment_id: None,
        },
    )
    .collect();
    let doc = InvoiceDoc {
        recipient: Recipient {
            name: "Maria Musterfrau".to_string(),
            extra: String::new(),
            street: "Beispielweg 7".to_string(),
            zip: "12345".to_string(),
            city: "Musterstadt".to_string(),
        },
        vehicle: VehicleInfo {
            name: "VW Golf VII 1.6 TDI".to_string(),
            license_plate: "M-AB 1234".to_string(),
            vin: "WVWZZZAUZFW123456".to_string(),
            first_registration: "03/2015".to_string(),
            mileage: "128.450".to_string(),
        },
        invoice_date: today.clone(),
        service_date: today.clone(),
        payment_method: PaymentMethod::Transfer,
        payment_term_days: issuer.payment_term_days,
        intro: issuer.intro_text.clone(),
        closing: issuer.closing_text.clone(),
        items,
    };
    let due_date = dates::add_days(&today, doc.payment_term_days);
    Ok(RenderSource {
        kind: InvoiceKind::Invoice,
        number: Some(number),
        watermark: Some("MUSTER"),
        doc,
        issuer,
        due_date,
        cancels: None,
        logo: current_logo(conn)?,
        issued_at: None,
    })
}

#[cfg(test)]
mod tests;
