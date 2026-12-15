//! Fahrzeugberichte: dieselbe Geschäftsbrief-Vorlage wie Rechnungen (Briefkopf,
//! Kundenanschrift, Fahrzeugzeile, Fußzeile), aber ohne Positionstabelle, Summen,
//! Zahlungshinweise oder Nummernzwang – stattdessen mit einem freien Textfeld.

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::db;
use crate::error::ApiError;

use super::dates;
use super::image;
use super::layout::ReportRenderSource;
use super::model::{Recipient, VehicleInfo, MAX_LINE_CHARS};
use super::store::{self, clean_line, clean_text};

pub const DEFAULT_REPORT_TITLE: &str = "Fahrzeugbericht";
pub const MAX_REPORT_BODY_CHARS: usize = 20_000;
pub const MAX_REPORT_PHOTOS: usize = 20;
pub const MAX_PHOTO_CAPTION_CHARS: usize = 200;

/// Einschätzung der Fahrbereitschaft auf dem Bericht (freiwillig).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum Roadworthiness {
    #[default]
    None,
    Roadworthy,
    Limited,
    NotRoadworthy,
}

fn default_show_signature() -> bool {
    true
}

/// Inhalt eines Fahrzeugberichts, den der Nutzer bearbeitet.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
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
    /// Optionaler Hinweis zur Fahrbereitschaft im PDF.
    pub roadworthiness: Roadworthiness,
    /// Ob am Ende des PDFs ein fester Block für Ort, Datum, Stempel & Unterschrift steht.
    #[serde(default = "default_show_signature")]
    pub show_signature: bool,
    /// Optionaler Name/Zusatz unter der Unterschriftslinie; leer nutzt den Betriebsnamen.
    pub examiner: String,
}

impl Default for VehicleReportDoc {
    fn default() -> Self {
        Self {
            recipient: Recipient::default(),
            vehicle: VehicleInfo::default(),
            report_date: String::new(),
            title: String::new(),
            body: String::new(),
            roadworthiness: Roadworthiness::None,
            show_signature: true,
            examiner: String::new(),
        }
    }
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

/// Ein angehängtes Foto eines Fahrzeugberichts (für die Oberfläche als data-URL).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VehicleReportPhoto {
    pub id: String,
    pub caption: String,
    pub data_url: String,
    pub sort_order: i64,
    pub created_at: String,
}

/// Rohdaten eines angehängten Fotos für PDF und SVG-Vorschau.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReportPhotoAsset {
    pub caption: String,
    pub mime: String,
    pub data: Vec<u8>,
}

/// Ein Fahrzeugbericht mit seinem gesamten Inhalt und seiner Foto-Anlage.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VehicleReportDetail {
    #[serde(flatten)]
    pub summary: VehicleReportSummary,
    pub doc: VehicleReportDoc,
    pub photos: Vec<VehicleReportPhoto>,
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
    doc.examiner = clean_line(&doc.examiner, MAX_LINE_CHARS);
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

fn list_photo_rows(
    conn: &Connection,
    report_id: &str,
) -> Result<Vec<(String, String, String, Vec<u8>, i64, String)>, ApiError> {
    let mut stmt = conn.prepare(
        "SELECT id, caption, mime, data, sort_order, created_at
         FROM vehicle_report_photos
         WHERE report_id = ?1
         ORDER BY sort_order ASC, created_at ASC, id ASC",
    )?;
    let rows = stmt
        .query_map([report_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, Vec<u8>>(3)?,
                row.get::<_, i64>(4)?,
                row.get::<_, String>(5)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

fn list_report_photos(
    conn: &Connection,
    report_id: &str,
) -> Result<Vec<VehicleReportPhoto>, ApiError> {
    Ok(list_photo_rows(conn, report_id)?
        .into_iter()
        .map(|(id, caption, mime, data, sort_order, created_at)| VehicleReportPhoto {
            id,
            caption,
            data_url: format!("data:{mime};base64,{}", BASE64.encode(&data)),
            sort_order,
            created_at,
        })
        .collect())
}

fn list_report_photo_assets(
    conn: &Connection,
    report_id: &str,
) -> Result<Vec<ReportPhotoAsset>, ApiError> {
    Ok(list_photo_rows(conn, report_id)?
        .into_iter()
        .map(|(_, caption, mime, data, _, _)| ReportPhotoAsset {
            caption,
            mime,
            data,
        })
        .collect())
}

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
    let photos = list_report_photos(conn, &raw.summary.id)?;
    Ok((
        VehicleReportDetail {
            summary: raw.summary,
            doc,
            photos,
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
        doc.roadworthiness = source.doc.roadworthiness;
        doc.show_signature = source.doc.show_signature;
        doc.examiner = source.doc.examiner;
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
    if let Some(source_id) = input.copy_of.as_deref() {
        for (_, caption, mime, data, sort_order, _) in list_photo_rows(&tx, source_id)? {
            tx.execute(
                "INSERT INTO vehicle_report_photos (id, report_id, caption, mime, data, sort_order, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![
                    Uuid::new_v4().to_string(),
                    id,
                    caption,
                    mime,
                    data,
                    sort_order,
                    timestamp,
                ],
            )?;
        }
    }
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

/// Fügt einem Fahrzeugbericht ein Foto (PNG oder JPEG) für die Foto-Anlage hinzu.
pub fn add_report_photo(
    conn: &Connection,
    report_id: &str,
    caption: &str,
    bytes: &[u8],
) -> Result<VehicleReportPhoto, ApiError> {
    let _ = get_report(conn, report_id)?;
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM vehicle_report_photos WHERE report_id = ?1",
        [report_id],
        |row| row.get(0),
    )?;
    if count >= MAX_REPORT_PHOTOS as i64 {
        return Err(ApiError::validation(
            "photos",
            &format!("Ein Bericht fasst höchstens {MAX_REPORT_PHOTOS} Fotos."),
        ));
    }
    let info = image::inspect_photo(bytes)?;
    let mime = info.kind.mime().to_string();
    let caption = clean_line(caption, MAX_PHOTO_CAPTION_CHARS);
    let next_order: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM vehicle_report_photos WHERE report_id = ?1",
            [report_id],
            |row| row.get(0),
        )?;
    let id = Uuid::new_v4().to_string();
    let timestamp = db::now(conn)?;
    conn.execute(
        "INSERT INTO vehicle_report_photos (id, report_id, caption, mime, data, sort_order, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![id, report_id, caption, mime, bytes, next_order, timestamp],
    )?;
    conn.execute(
        "UPDATE vehicle_reports SET updated_at = ?2 WHERE id = ?1",
        params![report_id, timestamp],
    )?;
    Ok(VehicleReportPhoto {
        id,
        caption,
        data_url: format!("data:{mime};base64,{}", BASE64.encode(bytes)),
        sort_order: next_order,
        created_at: timestamp,
    })
}

/// Ändert die Bildunterschrift eines angehängten Fotos.
pub fn update_report_photo_caption(
    conn: &Connection,
    photo_id: &str,
    caption: &str,
) -> Result<VehicleReportPhoto, ApiError> {
    let caption = clean_line(caption, MAX_PHOTO_CAPTION_CHARS);
    let row: Option<(String, String, Vec<u8>, i64, String)> = conn
        .query_row(
            "SELECT report_id, mime, data, sort_order, created_at
             FROM vehicle_report_photos WHERE id = ?1",
            [photo_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
        )
        .optional()?;
    let Some((report_id, mime, data, sort_order, created_at)) = row else {
        return Err(ApiError::not_found("Foto nicht gefunden"));
    };
    let timestamp = db::now(conn)?;
    conn.execute(
        "UPDATE vehicle_report_photos SET caption = ?2 WHERE id = ?1",
        params![photo_id, caption],
    )?;
    conn.execute(
        "UPDATE vehicle_reports SET updated_at = ?2 WHERE id = ?1",
        params![report_id, timestamp],
    )?;
    Ok(VehicleReportPhoto {
        id: photo_id.to_string(),
        caption,
        data_url: format!("data:{mime};base64,{}", BASE64.encode(&data)),
        sort_order,
        created_at,
    })
}

/// Entfernt ein Foto aus der Foto-Anlage eines Berichts.
pub fn delete_report_photo(conn: &Connection, photo_id: &str) -> Result<(), ApiError> {
    let report_id: Option<String> = conn
        .query_row(
            "SELECT report_id FROM vehicle_report_photos WHERE id = ?1",
            [photo_id],
            |row| row.get(0),
        )
        .optional()?;
    let Some(report_id) = report_id else {
        return Err(ApiError::not_found("Foto nicht gefunden"));
    };
    conn.execute("DELETE FROM vehicle_report_photos WHERE id = ?1", [photo_id])?;
    conn.execute(
        "UPDATE vehicle_reports SET updated_at = ?2 WHERE id = ?1",
        params![report_id, db::now(conn)?],
    )?;
    Ok(())
}

/// Löscht verworfene Fahrzeugberichte (samt angehängten Fotos) beim Programmstart endgültig.
pub fn purge_discarded_reports(conn: &Connection) -> Result<usize, ApiError> {
    conn.execute(
        "DELETE FROM vehicle_report_photos
         WHERE report_id IN (SELECT id FROM vehicle_reports WHERE discarded_at IS NOT NULL)",
        [],
    )?;
    Ok(conn.execute("DELETE FROM vehicle_reports WHERE discarded_at IS NOT NULL", [])?)
}

/// Baut die Druck-/Vorschau-Quelle für einen Fahrzeugbericht.
pub fn render_source(conn: &Connection, id: &str) -> Result<ReportRenderSource, ApiError> {
    let detail = get_report(conn, id)?;
    let issuer = store::get_settings(conn)?;
    let logo = store::current_logo(conn)?;
    let photos = list_report_photo_assets(conn, id)?;
    Ok(ReportRenderSource {
        doc: detail.doc,
        issuer,
        logo,
        photos,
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

    #[test]
    fn report_layout_setzt_ueberschriften_aufzaehlungen_fahrbereitschaft_und_unterschrift() {
        let conn = test_db();
        let mut settings = store::get_settings(&conn).unwrap();
        settings.company_name = "Service Werkstatt".to_string();
        settings.city = "Rosenheim".to_string();
        store::update_settings(&conn, settings).unwrap();

        let created = create_report(&conn, NewVehicleReport::default()).unwrap();
        let mut doc = created.doc.clone();
        doc.title = "Technischer Befundbericht".to_string();
        doc.body = "1. Kundenbeanstandung\nKühlmittelverlust.\n- CO2-Test positiv\n- Druckverlust 0,6 bar".to_string();
        doc.roadworthiness = Roadworthiness::NotRoadworthy;
        doc.show_signature = true;
        doc.examiner = "Matthias Weber · Service Werkstatt".to_string();
        update_report(&conn, &created.summary.id, doc.clone()).unwrap();

        let source = render_source(&conn, &created.summary.id).unwrap();
        let rendered = layout::layout_report(&source);
        let ops = &rendered.pages[0].ops;

        // Nummerierte Überschrift wird fett gesetzt.
        assert!(ops.iter().any(|op| matches!(
            op,
            layout::Op::Text { font: crate::invoice::font::FontId::Bold, text, .. }
                if text == "1. Kundenbeanstandung"
        )));
        // Aufzählung hat einen Aufzählungspunkt.
        assert!(ops.iter().any(|op| matches!(
            op,
            layout::Op::Text { text, .. } if text == "•"
        )));
        // Hinweis-Kasten zur Fahrbereitschaft ist enthalten.
        assert!(ops.iter().any(|op| matches!(
            op,
            layout::Op::Text { text, .. } if text == "HINWEIS ZUR FAHRBEREITSCHAFT"
        )));
        // Unterschrifts- & Stempelblock enthält Ort, Aussteller und Hinweis.
        assert!(ops.iter().any(|op| matches!(
            op,
            layout::Op::Text { text, .. } if text.starts_with("Rosenheim, den ")
        )));
        assert!(ops.iter().any(|op| matches!(
            op,
            layout::Op::Text { text, .. } if text == "Matthias Weber · Service Werkstatt"
        )));
        assert!(ops.iter().any(|op| matches!(
            op,
            layout::Op::Text { text, .. } if text == "(Unterschrift / Firmenstempel)"
        )));

        // Ohne Unterschriftsblock fehlt die Unterschriftszeile.
        doc.show_signature = false;
        doc.roadworthiness = Roadworthiness::None;
        update_report(&conn, &created.summary.id, doc).unwrap();
        let source_no_sig = render_source(&conn, &created.summary.id).unwrap();
        let rendered_no_sig = layout::layout_report(&source_no_sig);
        assert!(!rendered_no_sig.pages[0].ops.iter().any(|op| matches!(
            op,
            layout::Op::Text { text, .. } if text == "(Unterschrift / Firmenstempel)"
        )));
    }

    #[test]
    fn altes_berichts_json_ohne_neue_felder_laedt_mit_sinnvollen_vorgaben() {
        let legacy = r#"{"recipient":{"name":"Kunde"},"vehicle":{},"reportDate":"2026-12-15","title":"Fahrzeugbericht","body":"Test"}"#;
        let parsed: VehicleReportDoc = serde_json::from_str(legacy).unwrap();
        assert_eq!(parsed.roadworthiness, Roadworthiness::None);
        assert!(parsed.show_signature);
        assert_eq!(parsed.examiner, "");
    }

    #[test]
    fn foto_anlage_wird_gespeichert_kopiert_und_als_pdf_und_svg_gerendert() {
        let conn = test_db();
        let created = create_report(&conn, NewVehicleReport::default()).unwrap();
        let png = crate::invoice::image::tests::sample_png(320, 240);

        let p1 = add_report_photo(&conn, &created.summary.id, "Tacho 128.400 km", &png).unwrap();
        let p2 = add_report_photo(&conn, &created.summary.id, "Zylinderkopf", &png).unwrap();
        let p3 = add_report_photo(&conn, &created.summary.id, "", &png).unwrap();

        let loaded = get_report(&conn, &created.summary.id).unwrap();
        assert_eq!(loaded.photos.len(), 3);
        assert_eq!(loaded.photos[0].caption, "Tacho 128.400 km");
        assert!(loaded.photos[0].data_url.starts_with("data:image/png;base64,"));

        let renamed = update_report_photo_caption(&conn, &p3.id, "FIN Typenschild").unwrap();
        assert_eq!(renamed.caption, "FIN Typenschild");

        // 1 Textseite + 2 Fotoseiten (2 Fotos + 1 Foto) = 3 Seiten.
        let source = render_source(&conn, &created.summary.id).unwrap();
        let rendered = layout::layout_report(&source);
        assert_eq!(rendered.pages.len(), 3);
        assert_eq!(rendered.images.len(), 3);
        assert!(rendered.pages[1].ops.iter().any(|op| matches!(
            op,
            layout::Op::Text { text, .. } if text == "Foto-Anlage"
        )));
        assert!(rendered.pages[1].ops.iter().any(|op| matches!(
            op,
            layout::Op::Image { index: 0, .. }
        )));

        let (_, pdf_bytes) = render_report_pdf(&conn, &created.summary.id).unwrap();
        assert!(pdf_bytes.starts_with(b"%PDF-"));
        assert!(pdf_bytes.windows(4).any(|w| w == b"/Ph1"));
        assert!(pdf_bytes.windows(4).any(|w| w == b"/Ph3"));

        let svg_pages = render_report_preview(&conn, &created.summary.id).unwrap();
        assert_eq!(svg_pages.len(), 3);

        // Kopie übernimmt Fotos.
        let copied = create_report(
            &conn,
            NewVehicleReport {
                copy_of: Some(created.summary.id.clone()),
                ..NewVehicleReport::default()
            },
        )
        .unwrap();
        assert_eq!(copied.photos.len(), 3);

        delete_report_photo(&conn, &p1.id).unwrap();
        delete_report_photo(&conn, &p2.id).unwrap();
        assert_eq!(get_report(&conn, &created.summary.id).unwrap().photos.len(), 1);
    }
}
