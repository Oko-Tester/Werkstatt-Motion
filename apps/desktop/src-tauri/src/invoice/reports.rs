//! Fahrzeugberichte: dieselbe Geschäftsbrief-Vorlage wie Rechnungen (Briefkopf,
//! Kundenanschrift, Fahrzeugzeile, Fußzeile), aber ohne Positionstabelle, Summen,
//! Zahlungshinweise oder Nummernzwang – stattdessen mit einem freien Textfeld.

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::db;
use crate::error::ApiError;

use super::dates;
use super::layout::ReportRenderSource;
use super::model::{Recipient, VehicleInfo, MAX_LINE_CHARS};
use super::store::{self, clean_line, clean_text};

pub const DEFAULT_REPORT_TITLE: &str = "Fahrzeugbericht";
pub const MAX_REPORT_BODY_CHARS: usize = 20_000;

/// Inhalt eines Fahrzeugberichts, den der Nutzer bearbeitet.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct VehicleReportDoc {
    pub recipient: Recipient,
    pub vehicle: VehicleInfo,
    /// Berichtsdatum `YYYY-MM-DD`.
    pub report_date: String,
    /// Überschrift auf dem Dokument; leer fällt im Druck auf „Fahrzeugbericht“ zurück.
    pub title: String,
    /// Freier Berichtstext.
    pub body: String,
}

/// Eine Zeile der Berichtsliste.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VehicleReportSummary {
    pub id: String,
    pub vehicle_id: Option<String>,
    pub customer_name: String,
    pub vehicle_name: String,
    pub license_plate: String,
    pub report_date: String,
    pub title: String,
    pub created_at: String,
    pub updated_at: String,
}

/// Ein Fahrzeugbericht mit seinem gesamten Inhalt.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VehicleReportDetail {
    #[serde(flatten)]
    pub summary: VehicleReportSummary,
    pub doc: VehicleReportDoc,
}

/// Woraus ein neuer Fahrzeugbericht entsteht. Ohne Angabe ist er leer.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NewVehicleReport {
    pub customer_id: Option<String>,
    pub customer_vehicle_id: Option<String>,
    pub vehicle_id: Option<String>,
    pub copy_of: Option<String>,
}

fn today(conn: &Connection) -> Result<String, ApiError> {
    Ok(conn.query_row("SELECT date('now', 'localtime')", [], |row| row.get(0))?)
}

fn compact_upper(value: &str) -> String {
    value
        .chars()
        .filter(|character| !character.is_whitespace())
        .collect::<String>()
        .to_uppercase()
}

fn normalize_doc(mut doc: VehicleReportDoc) -> Result<VehicleReportDoc, ApiError> {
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

    if !dates::is_valid(&doc.report_date) {
        return Err(ApiError::validation(
            "reportDate",
            "Datum fehlt oder ist kein gültiges Datum",
        ));
    }
    doc.title = clean_line(&doc.title, MAX_LINE_CHARS);
    doc.body = clean_text(&doc.body, MAX_REPORT_BODY_CHARS);
    Ok(doc)
}

fn doc_json(doc: &VehicleReportDoc) -> Result<String, ApiError> {
    serde_json::to_string(doc)
        .map_err(|_| ApiError::database("Fahrzeugbericht konnte nicht gespeichert werden"))
}

fn not_found() -> ApiError {
    ApiError::not_found("Fahrzeugbericht nicht gefunden")
}

fn damaged() -> ApiError {
    ApiError::database("Ein Fahrzeugbericht in der Datenbank ist beschädigt")
}

struct RawReport {
    summary: VehicleReportSummary,
    doc: String,
    discarded: bool,
}

fn raw_from_row(row: &Row<'_>) -> rusqlite::Result<RawReport> {
    Ok(RawReport {
        summary: VehicleReportSummary {
            id: row.get("id")?,
            vehicle_id: row.get("vehicle_id")?,
            customer_name: row.get("customer_name")?,
            vehicle_name: row.get("vehicle_name")?,
            license_plate: row.get("license_plate")?,
            report_date: row.get("report_date")?,
            title: row.get("title")?,
            created_at: row.get("created_at")?,
            updated_at: row.get("updated_at")?,
        },
        doc: row.get("doc")?,
        discarded: row.get::<_, Option<String>>("discarded_at")?.is_some(),
    })
}

const REPORT_SELECT: &str = "SELECT id, vehicle_id, customer_name, vehicle_name, license_plate,
        report_date, title, doc, created_at, updated_at, discarded_at
     FROM vehicle_reports";

fn load_any(conn: &Connection, id: &str) -> Result<(VehicleReportDetail, bool), ApiError> {
    let raw = conn
        .query_row(
            &format!("{REPORT_SELECT} WHERE id = ?1"),
            [id],
            raw_from_row,
        )
        .optional()?
        .ok_or_else(not_found)?;
    let doc: VehicleReportDoc = serde_json::from_str(&raw.doc).map_err(|_| damaged())?;
    Ok((
        VehicleReportDetail {
            summary: raw.summary,
            doc,
        },
        raw.discarded,
    ))
}

/// Lädt einen aktiven Fahrzeugbericht.
pub fn get_report(conn: &Connection, id: &str) -> Result<VehicleReportDetail, ApiError> {
    let (detail, discarded) = load_any(conn, id)?;
    if discarded {
        return Err(not_found());
    }
    Ok(detail)
}

/// Alle aktiven Fahrzeugberichte, der zuletzt bearbeitete oben.
pub fn list_reports(conn: &Connection) -> Result<Vec<VehicleReportSummary>, ApiError> {
    let mut stmt = conn.prepare(&format!(
        "{REPORT_SELECT} WHERE discarded_at IS NULL ORDER BY updated_at DESC, id ASC"
    ))?;
    let rows = stmt
        .query_map([], raw_from_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows.into_iter().map(|raw| raw.summary).collect())
}

/// Legt einen neuen Fahrzeugbericht an – leer, aus Kunde/Fahrzeug oder als Kopie.
pub fn create_report(
    conn: &Connection,
    input: NewVehicleReport,
) -> Result<VehicleReportDetail, ApiError> {
    let tx = conn.unchecked_transaction()?;
    let today = today(&tx)?;
    let mut doc = VehicleReportDoc {
        report_date: today,
        title: DEFAULT_REPORT_TITLE.to_string(),
        ..VehicleReportDoc::default()
    };
    let mut vehicle_id: Option<String> = None;

    if let Some(source_id) = input.copy_of.as_deref() {
        let source = get_report(&tx, source_id)?;
        vehicle_id = source.summary.vehicle_id;
        doc.recipient = source.doc.recipient;
        doc.vehicle = source.doc.vehicle;
        doc.title = source.doc.title;
        doc.body = source.doc.body;
    } else if let Some(id) = input.vehicle_id.as_deref() {
        let vehicle = db::get_vehicle(&tx, id)?;
        doc.recipient.name = vehicle.customer_name;
        doc.vehicle.name = vehicle.vehicle_name;
        doc.vehicle.license_plate = vehicle.license_plate;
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
        if let Some(known) = store::known_recipient(&tx, &doc.recipient.name)? {
            doc.recipient = Recipient {
                name: doc.recipient.name,
                ..known
            };
        }
    }
    if doc.vehicle.vin.is_empty() {
        if let Some(vin) = store::known_vin(&tx, vehicle_id.as_deref(), &doc.vehicle.license_plate)? {
            doc.vehicle.vin = vin;
        }
    }

    let doc = normalize_doc(doc)?;
    let id = Uuid::new_v4().to_string();
    let timestamp = db::now(&tx)?;
    tx.execute(
        "INSERT INTO vehicle_reports (
            id, vehicle_id, customer_name, vehicle_name, license_plate,
            report_date, title, doc, created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)",
        params![
            id,
            vehicle_id,
            doc.recipient.name,
            doc.vehicle.name,
            doc.vehicle.license_plate,
            doc.report_date,
            doc.title,
            doc_json(&doc)?,
            timestamp,
        ],
    )?;
    tx.commit()?;
    get_report(conn, &id)
}

/// Speichert den bearbeiteten Inhalt eines Fahrzeugberichts.
pub fn update_report(
    conn: &Connection,
    id: &str,
    doc: VehicleReportDoc,
) -> Result<VehicleReportDetail, ApiError> {
    let _ = get_report(conn, id)?;
    let doc = normalize_doc(doc)?;
    conn.execute(
        "UPDATE vehicle_reports
         SET customer_name = ?2, vehicle_name = ?3, license_plate = ?4,
             report_date = ?5, title = ?6, doc = ?7, updated_at = ?8
         WHERE id = ?1 AND discarded_at IS NULL",
        params![
            id,
            doc.recipient.name,
            doc.vehicle.name,
            doc.vehicle.license_plate,
            doc.report_date,
            doc.title,
            doc_json(&doc)?,
            db::now(conn)?,
        ],
    )?;
    get_report(conn, id)
}

/// Verwirft einen Fahrzeugbericht (kann bis zum nächsten Start rückgängig gemacht werden).
pub fn discard_report(conn: &Connection, id: &str) -> Result<(), ApiError> {
    let _ = get_report(conn, id)?;
    conn.execute(
        "UPDATE vehicle_reports SET discarded_at = ?2 WHERE id = ?1",
        params![id, db::now(conn)?],
    )?;
    Ok(())
}

/// Holt einen verworfenen Fahrzeugbericht zurück.
pub fn restore_report(conn: &Connection, id: &str) -> Result<VehicleReportDetail, ApiError> {
    let (_, discarded) = load_any(conn, id)?;
    if !discarded {
        return get_report(conn, id);
    }
    conn.execute(
        "UPDATE vehicle_reports SET discarded_at = NULL WHERE id = ?1",
        [id],
    )?;
    get_report(conn, id)
}

/// Löscht verworfene Fahrzeugberichte beim Programmstart endgültig.
pub fn purge_discarded_reports(conn: &Connection) -> Result<usize, ApiError> {
    Ok(conn.execute("DELETE FROM vehicle_reports WHERE discarded_at IS NOT NULL", [])?)
}

/// Baut die Druck-/Vorschau-Quelle für einen Fahrzeugbericht.
pub fn render_source(conn: &Connection, id: &str) -> Result<ReportRenderSource, ApiError> {
    let detail = get_report(conn, id)?;
    let issuer = store::get_settings(conn)?;
    let logo = store::current_logo(conn)?;
    Ok(ReportRenderSource {
        doc: detail.doc,
        issuer,
        logo,
        updated_at: Some(detail.summary.updated_at),
    })
}

/// Dateiname eines Fahrzeugberichts, z. B. `Fahrzeugbericht RO-AB 123 Müller.pdf`.
pub fn file_name(doc: &VehicleReportDoc) -> String {
    let title = if doc.title.trim().is_empty() {
        DEFAULT_REPORT_TITLE
    } else {
        doc.title.trim()
    };
    let parts: Vec<&str> = [
        title,
        doc.vehicle.license_plate.trim(),
        doc.recipient.name.trim(),
    ]
    .into_iter()
    .filter(|part| !part.is_empty())
    .collect();
    let raw = parts.join(" ");
    let mut name = String::with_capacity(raw.len());
    for character in raw.chars() {
        let safe = match character {
            '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '-',
            other if other.is_control() => ' ',
            other => other,
        };
        if safe == ' ' && name.ends_with(' ') {
            continue;
        }
        name.push(safe);
    }
    let name: String = name.trim().chars().take(80).collect();
    let name = name.trim_end_matches(['.', ' ']);
    if name.is_empty() {
        format!("{DEFAULT_REPORT_TITLE}.pdf")
    } else {
        format!("{name}.pdf")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::invoice::{layout, pdf, render_report_pdf, render_report_preview};

    fn test_db() -> Connection {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.db");
        let conn = db::open(&path).unwrap();
        // tempdir wird beim Drop gelöscht; in-memory/file handle bleibt offen.
        std::mem::forget(dir);
        conn
    }

    #[test]
    fn report_crud_copy_discard_restore_und_purge() {
        let conn = test_db();

        let created = create_report(&conn, NewVehicleReport::default()).unwrap();
        assert_eq!(created.summary.title, DEFAULT_REPORT_TITLE);
        assert_eq!(list_reports(&conn).unwrap().len(), 1);

        let mut doc = created.doc.clone();
        doc.recipient.name = "Max Mustermann".to_string();
        doc.recipient.street = "Werkstattweg 4".to_string();
        doc.recipient.zip = "83022".to_string();
        doc.recipient.city = "Rosenheim".to_string();
        doc.vehicle.name = "VW Golf VII".to_string();
        doc.vehicle.license_plate = "ro-ab 123".to_string();
        doc.vehicle.vin = "wvwzzz1kz9w123456".to_string();
        doc.vehicle.first_registration = "05/2016".to_string();
        doc.vehicle.mileage = "128.400".to_string();
        doc.title = "Zustandsbericht".to_string();
        doc.body = "Bremsen vorne verschlissen.\n\nÖlstand in Ordnung.".to_string();

        let updated = update_report(&conn, &created.summary.id, doc).unwrap();
        assert_eq!(updated.summary.customer_name, "Max Mustermann");
        assert_eq!(updated.summary.license_plate, "RO-AB 123");
        assert_eq!(updated.doc.vehicle.vin, "WVWZZZ1KZ9W123456");
        assert_eq!(updated.doc.title, "Zustandsbericht");
        assert_eq!(
            updated.doc.body,
            "Bremsen vorne verschlissen.\n\nÖlstand in Ordnung."
        );

        let copied = create_report(
            &conn,
            NewVehicleReport {
                copy_of: Some(created.summary.id.clone()),
                ..NewVehicleReport::default()
            },
        )
        .unwrap();
        assert_ne!(copied.summary.id, created.summary.id);
        assert_eq!(copied.doc.body, updated.doc.body);
        assert_eq!(list_reports(&conn).unwrap().len(), 2);

        discard_report(&conn, &copied.summary.id).unwrap();
        assert_eq!(list_reports(&conn).unwrap().len(), 1);
        assert!(get_report(&conn, &copied.summary.id).is_err());

        let restored = restore_report(&conn, &copied.summary.id).unwrap();
        assert_eq!(restored.summary.id, copied.summary.id);
        assert_eq!(list_reports(&conn).unwrap().len(), 2);

        discard_report(&conn, &copied.summary.id).unwrap();
        assert_eq!(purge_discarded_reports(&conn).unwrap(), 1);
        assert!(restore_report(&conn, &copied.summary.id).is_err());
    }

    #[test]
    fn report_layout_hat_briefkopf_fahrzeugdaten_und_freitext_ohne_tabelle() {
        let conn = test_db();
        let created = create_report(&conn, NewVehicleReport::default()).unwrap();
        let mut doc = created.doc.clone();
        doc.recipient.name = "Anna Beispiel".to_string();
        doc.vehicle.name = "Audi A4".to_string();
        doc.vehicle.license_plate = "M-XY 999".to_string();
        doc.vehicle.mileage = "95.000".to_string();
        doc.body = "Probefahrt unauffällig.\n\nStoßdämpfer hinten leicht feucht.".to_string();
        update_report(&conn, &created.summary.id, doc).unwrap();

        let source = render_source(&conn, &created.summary.id).unwrap();
        let rendered = layout::layout_report(&source);
        assert_eq!(rendered.pages.len(), 1);

        let texts: Vec<&str> = rendered.pages[0]
            .ops
            .iter()
            .filter_map(|op| match op {
                layout::Op::Text { text, .. } => Some(text.as_str()),
                layout::Op::RotatedText { text, .. } => Some(text.as_str()),
                _ => None,
            })
            .collect();

        assert!(texts.iter().any(|t| t.contains("Fahrzeugbericht")));
        assert!(texts.iter().any(|t| t.contains("Anna Beispiel")));
        assert!(texts.iter().any(|t| t.contains("M-XY 999")));
        assert!(texts.iter().any(|t| t.contains("Probefahrt unauffällig.")));
        assert!(!texts.iter().any(|t| t.contains("Gesamtbetrag")));
        assert!(!texts.iter().any(|t| t.contains("Einzelpreis")));
        assert!(!texts.iter().any(|t| t.contains("ENTWURF")));

        let (name, pdf_bytes) = render_report_pdf(&conn, &created.summary.id).unwrap();
        assert_eq!(name, "Fahrzeugbericht M-XY 999 Anna Beispiel.pdf");
        assert!(pdf_bytes.starts_with(b"%PDF-"));

        let preview = render_report_preview(&conn, &created.summary.id).unwrap();
        assert_eq!(preview.len(), 1);
    }

    #[test]
    fn langer_bericht_bricht_auf_mehrere_seiten_um() {
        let conn = test_db();
        let created = create_report(&conn, NewVehicleReport::default()).unwrap();
        let mut doc = created.doc.clone();
        doc.body = (1..=80)
            .map(|idx| format!("Punkt {idx}: Sichtprüfung ohne Beanstandung durchgeführt."))
            .collect::<Vec<_>>()
            .join("\n");
        update_report(&conn, &created.summary.id, doc).unwrap();

        let source = render_source(&conn, &created.summary.id).unwrap();
        let rendered = layout::layout_report(&source);
        assert!(rendered.pages.len() >= 2);
        let bytes = pdf::write_pdf(&rendered).unwrap();
        assert!(bytes.starts_with(b"%PDF-"));
    }
}
