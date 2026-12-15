//! Kundenverzeichnis: Stammdaten (Name, Anschrift, Kontakt, Notiz), Stammfahrzeuge je
//! Kunde (Fuhrpark / mehrere Fahrzeuge) und eine gebündelte Sicht über alle Rechnungen
//! und offenen Zahlungen.

use std::collections::{HashMap, HashSet};

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::db;
use crate::error::ApiError;
use crate::invoice::model::{
    InvoiceDoc, InvoiceSummary, Recipient, VehicleInfo, MAX_LINE_CHARS, MAX_TEXT_CHARS,
};
use crate::invoice::reports::VehicleReportSummary;
use crate::invoice::store::{clean_line, clean_text};
use crate::models::Payment;

/// Stammdaten eines Kunden.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Customer {
    pub id: String,
    pub name: String,
    /// Zweite Zeile der Anschrift, z. B. „GmbH & Co. KG“ oder „z. Hd. Frau Kaya“.
    pub extra: String,
    pub street: String,
    pub zip: String,
    pub city: String,
    pub phone: String,
    pub email: String,
    pub note: String,
    pub created_at: String,
    pub updated_at: String,
    pub archived_at: Option<String>,
}

impl Customer {
    pub fn as_recipient(&self) -> Recipient {
        Recipient {
            name: self.name.clone(),
            extra: self.extra.clone(),
            street: self.street.clone(),
            zip: self.zip.clone(),
            city: self.city.clone(),
        }
    }
}

/// Eine Zeile der Kundenliste mit Kennzahlen zu Fahrzeugen, Rechnungen und offenen Beträgen.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomerSummary {
    #[serde(flatten)]
    pub customer: Customer,
    pub vehicle_count: i64,
    pub invoice_count: i64,
    pub open_cents: i64,
}

/// Ein Stammfahrzeug eines Kunden (z. B. ein Fahrzeug aus dem Fuhrpark).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomerVehicle {
    pub id: String,
    pub customer_id: String,
    pub vehicle_name: String,
    pub license_plate: String,
    pub vin: String,
    pub first_registration: String,
    pub note: String,
    pub created_at: String,
    pub updated_at: String,
    pub archived_at: Option<String>,
}

impl CustomerVehicle {
    pub fn as_vehicle_info(&self) -> VehicleInfo {
        VehicleInfo {
            name: self.vehicle_name.clone(),
            license_plate: self.license_plate.clone(),
            vin: self.vin.clone(),
            first_registration: self.first_registration.clone(),
            mileage: String::new(),
        }
    }
}

/// Eingabe zum Anlegen oder Bearbeiten eines Stammfahrzeugs.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CustomerVehicleInput {
    pub vehicle_name: String,
    pub license_plate: String,
    pub vin: String,
    pub first_registration: String,
    pub note: String,
}

/// Kundenakte: Stammdaten zusammen mit allen Stammfahrzeugen, Rechnungen, Berichten und offenen Zahlungen.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomerDetail {
    pub customer: Customer,
    pub vehicles: Vec<CustomerVehicle>,
    pub invoices: Vec<InvoiceSummary>,
    pub reports: Vec<VehicleReportSummary>,
    pub open_payments: Vec<Payment>,
}

/// Eingabe zum Anlegen oder Aktualisieren eines Kunden.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CustomerInput {
    pub name: String,
    pub extra: String,
    pub street: String,
    pub zip: String,
    pub city: String,
    pub phone: String,
    pub email: String,
    pub note: String,
}

fn customer_from_row(row: &Row<'_>) -> rusqlite::Result<Customer> {
    Ok(Customer {
        id: row.get("id")?,
        name: row.get("name")?,
        extra: row.get("extra")?,
        street: row.get("street")?,
        zip: row.get("zip")?,
        city: row.get("city")?,
        phone: row.get("phone")?,
        email: row.get("email")?,
        note: row.get("note")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
        archived_at: row.get("archived_at")?,
    })
}

fn customer_vehicle_from_row(row: &Row<'_>) -> rusqlite::Result<CustomerVehicle> {
    Ok(CustomerVehicle {
        id: row.get("id")?,
        customer_id: row.get("customer_id")?,
        vehicle_name: row.get("vehicle_name")?,
        license_plate: row.get("license_plate")?,
        vin: row.get("vin")?,
        first_registration: row.get("first_registration")?,
        note: row.get("note")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
        archived_at: row.get("archived_at")?,
    })
}

fn normalize_input(input: CustomerInput) -> Result<CustomerInput, ApiError> {
    let name = clean_line(&input.name, MAX_LINE_CHARS);
    if name.is_empty() {
        return Err(ApiError::validation("name", "Name darf nicht leer sein"));
    }
    Ok(CustomerInput {
        name,
        extra: clean_line(&input.extra, MAX_LINE_CHARS),
        street: clean_line(&input.street, MAX_LINE_CHARS),
        zip: clean_line(&input.zip, 12),
        city: clean_line(&input.city, MAX_LINE_CHARS),
        phone: clean_line(&input.phone, MAX_LINE_CHARS),
        email: clean_line(&input.email, MAX_LINE_CHARS),
        note: clean_text(&input.note, MAX_TEXT_CHARS),
    })
}

fn compact_upper(value: &str) -> String {
    value
        .chars()
        .filter(|character| !character.is_whitespace())
        .collect::<String>()
        .to_uppercase()
}

fn normalize_vehicle_input(input: CustomerVehicleInput) -> Result<CustomerVehicleInput, ApiError> {
    let vehicle_name = clean_line(&input.vehicle_name, MAX_LINE_CHARS);
    let license_plate = clean_line(&db::normalize_license_plate(&input.license_plate), 20);
    if vehicle_name.is_empty() && license_plate.is_empty() {
        return Err(ApiError::validation(
            "vehicleName",
            "Fahrzeug oder Kennzeichen angeben",
        ));
    }
    Ok(CustomerVehicleInput {
        vehicle_name,
        license_plate,
        vin: compact_upper(&input.vin).chars().take(25).collect(),
        first_registration: clean_line(&input.first_registration, 12),
        note: clean_text(&input.note, MAX_TEXT_CHARS),
    })
}

fn name_key(value: &str) -> String {
    value
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

/// Bereinigt nach Migration 13 das Kundenverzeichnis in Rust, weil SQLites `lower()`
/// keine deutschen Umlaute (`Ä/Ö/Ü`) faltet und `trim()` keine doppelten Leerzeichen
/// im Namen entfernt. Unicode-Duplikate werden zusammengeführt, ohne Adressdaten zu verlieren.
pub(crate) fn normalize_migrated_customers(conn: &Connection) -> Result<(), ApiError> {
    struct MigratedRow {
        id: String,
        name: String,
        extra: String,
        street: String,
        zip: String,
        city: String,
    }

    let rows = {
        let mut stmt = conn.prepare(
            "SELECT id, name, extra, street, zip, city
             FROM customers
             ORDER BY
                 CASE WHEN trim(street) <> '' OR trim(city) <> '' THEN 0 ELSE 1 END ASC,
                 CASE WHEN trim(extra) <> '' THEN 0 ELSE 1 END ASC,
                 updated_at DESC,
                 id ASC",
        )?;
        let collected = stmt
            .query_map([], |row| {
                Ok(MigratedRow {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    extra: row.get(2)?,
                    street: row.get(3)?,
                    zip: row.get(4)?,
                    city: row.get(5)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        collected
    };

    let mut kept_by_key: HashMap<String, MigratedRow> = HashMap::new();
    for row in rows {
        let clean_name = clean_line(&row.name, MAX_LINE_CHARS);
        if clean_name.is_empty() {
            conn.execute("DELETE FROM customers WHERE id = ?1", [&row.id])?;
            continue;
        }
        let clean_extra = clean_line(&row.extra, MAX_LINE_CHARS);
        let clean_street = clean_line(&row.street, MAX_LINE_CHARS);
        let clean_zip = clean_line(&row.zip, 12);
        let clean_city = clean_line(&row.city, MAX_LINE_CHARS);
        let key = name_key(&clean_name);

        if let Some(kept) = kept_by_key.get_mut(&key) {
            let next_extra = if kept.extra.is_empty() {
                clean_extra
            } else {
                kept.extra.clone()
            };
            let next_street = if kept.street.is_empty() {
                clean_street
            } else {
                kept.street.clone()
            };
            let next_zip = if kept.zip.is_empty() {
                clean_zip
            } else {
                kept.zip.clone()
            };
            let next_city = if kept.city.is_empty() {
                clean_city
            } else {
                kept.city.clone()
            };
            if next_extra != kept.extra
                || next_street != kept.street
                || next_zip != kept.zip
                || next_city != kept.city
            {
                conn.execute(
                    "UPDATE customers
                     SET extra = ?1, street = ?2, zip = ?3, city = ?4
                     WHERE id = ?5",
                    params![next_extra, next_street, next_zip, next_city, kept.id],
                )?;
                kept.extra = next_extra;
                kept.street = next_street;
                kept.zip = next_zip;
                kept.city = next_city;
            }
            conn.execute("DELETE FROM customers WHERE id = ?1", [&row.id])?;
        } else {
            if clean_name != row.name
                || clean_extra != row.extra
                || clean_street != row.street
                || clean_zip != row.zip
                || clean_city != row.city
            {
                conn.execute(
                    "UPDATE customers
                     SET name = ?1, extra = ?2, street = ?3, zip = ?4, city = ?5
                     WHERE id = ?6",
                    params![
                        clean_name,
                        clean_extra,
                        clean_street,
                        clean_zip,
                        clean_city,
                        row.id
                    ],
                )?;
            }
            kept_by_key.insert(
                key,
                MigratedRow {
                    id: row.id,
                    name: clean_name,
                    extra: clean_extra,
                    street: clean_street,
                    zip: clean_zip,
                    city: clean_city,
                },
            );
        }
    }
    Ok(())
}

/// Bereinigt nach Migration 14 die übernommenen Stammfahrzeuge (Umlaute in Kennzeichen,
/// Leerzeichen, Unicode-Duplikate) und zieht Fahrzeuge nach, deren Kundenname sich in
/// Umlauten oder doppelten Leerzeichen vom zusammengeführten Kunden unterschied.
pub(crate) fn backfill_and_normalize_migrated_vehicles(conn: &Connection) -> Result<(), ApiError> {
    // 1. Bereits übernommene Stammfahrzeuge normalisieren und Unicode-Duplikate bereinigen.
    let existing = {
        let mut stmt = conn.prepare(
            "SELECT id, customer_id, vehicle_name, license_plate, vin, first_registration,
                    note, created_at, updated_at, archived_at
             FROM customer_vehicles
             ORDER BY
                 CASE WHEN trim(vin) <> '' OR trim(first_registration) <> '' THEN 0 ELSE 1 END ASC,
                 updated_at DESC,
                 id ASC",
        )?;
        let collected = stmt
            .query_map([], customer_vehicle_from_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        collected
    };

    let mut kept_by_customer: HashMap<String, Vec<CustomerVehicle>> = HashMap::new();
    for mut row in existing {
        let vehicle_name = clean_line(&row.vehicle_name, MAX_LINE_CHARS);
        let license_plate = clean_line(&db::normalize_license_plate(&row.license_plate), 20);
        let vin: String = compact_upper(&row.vin).chars().take(25).collect();
        let first_registration = clean_line(&row.first_registration, 12);
        if vehicle_name.is_empty() && license_plate.is_empty() {
            conn.execute("DELETE FROM customer_vehicles WHERE id = ?1", [&row.id])?;
            continue;
        }
        let changed = vehicle_name != row.vehicle_name
            || license_plate != row.license_plate
            || vin != row.vin
            || first_registration != row.first_registration;
        row.vehicle_name = vehicle_name;
        row.license_plate = license_plate;
        row.vin = vin;
        row.first_registration = first_registration;

        let bucket = kept_by_customer.entry(row.customer_id.clone()).or_default();
        if let Some(kept) = bucket.iter_mut().find(|entry| vehicles_match(entry, &row)) {
            let next_name = if kept.vehicle_name.is_empty() {
                row.vehicle_name.clone()
            } else {
                kept.vehicle_name.clone()
            };
            let next_vin = if kept.vin.is_empty() {
                row.vin.clone()
            } else {
                kept.vin.clone()
            };
            let next_reg = if kept.first_registration.is_empty() {
                row.first_registration.clone()
            } else {
                kept.first_registration.clone()
            };
            if next_name != kept.vehicle_name
                || next_vin != kept.vin
                || next_reg != kept.first_registration
            {
                conn.execute(
                    "UPDATE customer_vehicles
                     SET vehicle_name = ?1, vin = ?2, first_registration = ?3
                     WHERE id = ?4",
                    params![next_name, next_vin, next_reg, kept.id],
                )?;
                kept.vehicle_name = next_name;
                kept.vin = next_vin;
                kept.first_registration = next_reg;
            }
            conn.execute("DELETE FROM customer_vehicles WHERE id = ?1", [&row.id])?;
        } else {
            if changed {
                conn.execute(
                    "UPDATE customer_vehicles
                     SET vehicle_name = ?1, license_plate = ?2, vin = ?3, first_registration = ?4
                     WHERE id = ?5",
                    params![
                        row.vehicle_name,
                        row.license_plate,
                        row.vin,
                        row.first_registration,
                        row.id
                    ],
                )?;
            }
            bucket.push(row);
        }
    }

    // 2. Alle Kandidaten (Rechnungen, Fahrzeuge, Historie) über Unicode-Kundenschlüssel nachziehen.
    let mut customer_by_key: HashMap<String, String> = HashMap::new();
    for customer in list_active_records(conn)? {
        customer_by_key
            .entry(name_key(&customer.name))
            .or_insert(customer.id);
    }
    if customer_by_key.is_empty() {
        return Ok(());
    }

    let candidates = {
        let mut stmt = conn.prepare(
            "SELECT customer_name, vehicle_name, license_plate, vin, first_registration
             FROM (
                 SELECT i.customer_name AS customer_name,
                        COALESCE(json_extract(i.doc, '$.vehicle.name'), i.vehicle_name, '') AS vehicle_name,
                        COALESCE(json_extract(i.doc, '$.vehicle.licensePlate'), i.license_plate, '') AS license_plate,
                        COALESCE(json_extract(i.doc, '$.vehicle.vin'), '') AS vin,
                        COALESCE(json_extract(i.doc, '$.vehicle.firstRegistration'), '') AS first_registration,
                        1 AS priority,
                        COALESCE(i.issued_at, i.updated_at) AS ts
                 FROM invoices i
                 WHERE i.discarded_at IS NULL
                 UNION ALL
                 SELECT v.customer_name, v.vehicle_name, v.license_plate, '', '', 2 AS priority,
                        COALESCE(v.updated_at, v.created_at) AS ts
                 FROM vehicles v
                 UNION ALL
                 SELECT h.customer_name, h.vehicle_name, h.license_plate, '', '', 3 AS priority,
                        h.completed_at AS ts
                 FROM vehicle_history h
             )
             ORDER BY priority ASC, ts DESC",
        )?;
        let collected = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    VehicleInfo {
                        name: row.get(1)?,
                        license_plate: row.get(2)?,
                        vin: row.get(3)?,
                        first_registration: row.get(4)?,
                        mileage: String::new(),
                    },
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        collected
    };

    for (customer_name, vehicle) in candidates {
        let key = name_key(&clean_line(&customer_name, MAX_LINE_CHARS));
        if let Some(customer_id) = customer_by_key.get(&key) {
            remember_vehicle_for_customer(conn, customer_id, &vehicle)?;
        }
    }
    Ok(())
}

/// Alle normalisierten Namen archivierter Kunden, die in einen anderen Kunden zusammengeführt
/// wurden (ohne Namen, die inzwischen wieder zu einem aktiven Kunden gehören).
pub fn merged_alias_keys(conn: &Connection) -> Result<HashSet<String>, ApiError> {
    let mut active_names = HashSet::new();
    for customer in list_active_records(conn)? {
        active_names.insert(name_key(&customer.name));
    }
    let mut stmt = conn.prepare(
        "SELECT name FROM customers WHERE merged_into_id IS NOT NULL AND trim(name) <> ''",
    )?;
    let rows = stmt
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut aliases = HashSet::new();
    for name in rows {
        let key = name_key(&name);
        if !key.is_empty() && !active_names.contains(&key) {
            aliases.insert(key);
        }
    }
    Ok(aliases)
}

/// Bildet jede aktive Ziel-Kunden-ID auf die normalisierten Namen aller in sie
/// zusammengeführten Alt-Einträge ab.
fn alias_keys_by_target(conn: &Connection) -> Result<HashMap<String, HashSet<String>>, ApiError> {
    let mut stmt = conn.prepare(
        "SELECT merged_into_id, name FROM customers
         WHERE merged_into_id IS NOT NULL AND trim(name) <> ''",
    )?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut map: HashMap<String, HashSet<String>> = HashMap::new();
    for (target_id, name) in rows {
        let key = name_key(&name);
        if !key.is_empty() {
            map.entry(target_id).or_default().insert(key);
        }
    }
    Ok(map)
}

fn name_keys_for_customer(conn: &Connection, customer: &Customer) -> Result<HashSet<String>, ApiError> {
    let mut keys = HashSet::new();
    keys.insert(name_key(&customer.name));
    let mut stmt = conn.prepare(
        "SELECT name FROM customers WHERE merged_into_id = ?1 AND trim(name) <> ''",
    )?;
    let rows = stmt
        .query_map([&customer.id], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for name in rows {
        let key = name_key(&name);
        if !key.is_empty() {
            keys.insert(key);
        }
    }
    Ok(keys)
}

fn check_duplicate_name(
    conn: &Connection,
    name: &str,
    exclude_id: Option<&str>,
) -> Result<(), ApiError> {
    let key = name_key(name);
    let mut stmt = conn.prepare("SELECT id, name FROM customers WHERE archived_at IS NULL")?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let duplicate = rows.iter().any(|(id, existing)| {
        exclude_id.is_none_or(|excluded| excluded != id) && name_key(existing) == key
    });
    if duplicate {
        return Err(ApiError::validation(
            "name",
            "Ein Kunde mit diesem Namen ist bereits im Verzeichnis",
        ));
    }
    Ok(())
}

fn not_found() -> ApiError {
    ApiError::not_found("Kunde nicht gefunden")
}

fn vehicle_not_found() -> ApiError {
    ApiError::not_found("Fahrzeug nicht gefunden")
}

/// Lädt die Stammdaten eines aktiven Kunden.
pub fn get_customer_record(conn: &Connection, id: &str) -> Result<Customer, ApiError> {
    conn.query_row(
        "SELECT id, name, extra, street, zip, city, phone, email, note,
                created_at, updated_at, archived_at
         FROM customers
         WHERE id = ?1 AND archived_at IS NULL",
        [id],
        customer_from_row,
    )
    .optional()?
    .ok_or_else(not_found)
}

/// Lädt ein aktives Stammfahrzeug.
pub fn get_customer_vehicle_record(
    conn: &Connection,
    id: &str,
) -> Result<CustomerVehicle, ApiError> {
    conn.query_row(
        "SELECT id, customer_id, vehicle_name, license_plate, vin, first_registration,
                note, created_at, updated_at, archived_at
         FROM customer_vehicles
         WHERE id = ?1 AND archived_at IS NULL",
        [id],
        customer_vehicle_from_row,
    )
    .optional()?
    .ok_or_else(vehicle_not_found)
}

/// Sucht einen aktiven Kunden anhand seines Namens (Groß-/Kleinschreibung egal).
pub fn find_by_name(conn: &Connection, name: &str) -> Result<Option<Customer>, ApiError> {
    let key = name_key(name);
    if key.is_empty() {
        return Ok(None);
    }
    let mut stmt = conn.prepare(
        "SELECT id, name, extra, street, zip, city, phone, email, note,
                created_at, updated_at, archived_at
         FROM customers
         WHERE archived_at IS NULL
         ORDER BY updated_at DESC, id ASC",
    )?;
    let rows = stmt
        .query_map([], customer_from_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows
        .into_iter()
        .find(|customer| name_key(&customer.name) == key))
}

/// Alle aktiven Kunden (Stammdaten), alphabetisch nach Name.
pub fn list_active_records(conn: &Connection) -> Result<Vec<Customer>, ApiError> {
    let mut stmt = conn.prepare(
        "SELECT id, name, extra, street, zip, city, phone, email, note,
                created_at, updated_at, archived_at
         FROM customers
         WHERE archived_at IS NULL
         ORDER BY name COLLATE NOCASE ASC, id ASC",
    )?;
    let rows = stmt
        .query_map([], customer_from_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// Alle aktiven Stammfahrzeuge eines Kunden.
pub fn list_vehicles_for_customer(
    conn: &Connection,
    customer_id: &str,
) -> Result<Vec<CustomerVehicle>, ApiError> {
    let mut stmt = conn.prepare(
        "SELECT id, customer_id, vehicle_name, license_plate, vin, first_registration,
                note, created_at, updated_at, archived_at
         FROM customer_vehicles
         WHERE customer_id = ?1 AND archived_at IS NULL
         ORDER BY updated_at DESC, vehicle_name COLLATE NOCASE ASC, id ASC",
    )?;
    let rows = stmt
        .query_map([customer_id], customer_vehicle_from_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// Alle aktiven Stammfahrzeuge zu einem Kundennamen (für die Auswahl in Rechnungen).
pub fn list_vehicles_by_customer_name(
    conn: &Connection,
    customer_name: &str,
) -> Result<Vec<CustomerVehicle>, ApiError> {
    let Some(customer) = find_by_name(conn, customer_name)? else {
        return Ok(Vec::new());
    };
    list_vehicles_for_customer(conn, &customer.id)
}

/// Alle aktiven Stammfahrzeuge samt Kundennamen (für Autocomplete).
pub fn list_all_active_vehicles_with_customer(
    conn: &Connection,
) -> Result<Vec<(CustomerVehicle, String)>, ApiError> {
    let mut stmt = conn.prepare(
        "SELECT cv.id, cv.customer_id, cv.vehicle_name, cv.license_plate, cv.vin,
                cv.first_registration, cv.note, cv.created_at, cv.updated_at, cv.archived_at,
                c.name AS customer_name
         FROM customer_vehicles cv
         JOIN customers c ON c.id = cv.customer_id
         WHERE cv.archived_at IS NULL AND c.archived_at IS NULL
         ORDER BY cv.updated_at DESC, c.name COLLATE NOCASE ASC, cv.id ASC",
    )?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                customer_vehicle_from_row(row)?,
                row.get::<_, String>("customer_name")?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// Alle aktiven Kunden samt Fahrzeuganzahl, Rechnungsanzahl und offenem Betrag.
pub fn list_customers(conn: &Connection) -> Result<Vec<CustomerSummary>, ApiError> {
    let customers = list_active_records(conn)?;

    // Stammfahrzeuge je Kunden-ID zählen.
    let mut vehicles_by_customer: HashMap<String, i64> = HashMap::new();
    {
        let mut stmt = conn.prepare(
            "SELECT customer_id, COUNT(*) FROM customer_vehicles
             WHERE archived_at IS NULL
             GROUP BY customer_id",
        )?;
        let rows = stmt
            .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for (customer_id, count) in rows {
            vehicles_by_customer.insert(customer_id, count);
        }
    }

    // Rechnungen je Kunde (ohne verworfene Entwürfe).
    let mut invoices_by_customer: HashMap<String, i64> = HashMap::new();
    {
        let mut stmt = conn.prepare(
            "SELECT customer_name FROM invoices
             WHERE discarded_at IS NULL AND trim(customer_name) <> ''",
        )?;
        let rows = stmt
            .query_map([], |row| row.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for customer_name in rows {
            *invoices_by_customer
                .entry(name_key(&customer_name))
                .or_default() += 1;
        }
    }

    // Offene Zahlungen je Kunde.
    let mut open_by_customer: HashMap<String, i64> = HashMap::new();
    for payment in db::list_open_payments(conn)? {
        *open_by_customer
            .entry(name_key(&payment.customer_name))
            .or_default() += payment.amount_cents;
    }

    let aliases_by_target = alias_keys_by_target(conn)?;

    Ok(customers
        .into_iter()
        .map(|customer| {
            let mut keys = aliases_by_target
                .get(&customer.id)
                .cloned()
                .unwrap_or_default();
            keys.insert(name_key(&customer.name));
            let invoice_count = keys
                .iter()
                .map(|key| invoices_by_customer.get(key).copied().unwrap_or(0))
                .sum();
            let open_cents = keys
                .iter()
                .map(|key| open_by_customer.get(key).copied().unwrap_or(0))
                .sum();
            CustomerSummary {
                vehicle_count: vehicles_by_customer
                    .get(&customer.id)
                    .copied()
                    .unwrap_or(0),
                invoice_count,
                open_cents,
                customer,
            }
        })
        .collect())
}

/// Vollständige Kundenakte: Stammdaten, Stammfahrzeuge, Rechnungen und offene Zahlungen.
pub fn get_customer(conn: &Connection, id: &str) -> Result<CustomerDetail, ApiError> {
    let customer = get_customer_record(conn, id)?;
    let keys = name_keys_for_customer(conn, &customer)?;
    let vehicles = list_vehicles_for_customer(conn, &customer.id)?;

    let invoices: Vec<InvoiceSummary> = crate::invoice::store::list_invoices(conn)?
        .into_iter()
        .filter(|invoice| keys.contains(&name_key(&invoice.customer_name)))
        .collect();

    let reports: Vec<VehicleReportSummary> = crate::invoice::reports::list_reports(conn)?
        .into_iter()
        .filter(|report| keys.contains(&name_key(&report.customer_name)))
        .collect();

    let open_payments: Vec<Payment> = db::list_open_payments(conn)?
        .into_iter()
        .filter(|payment| keys.contains(&name_key(&payment.customer_name)))
        .collect();

    Ok(CustomerDetail {
        customer,
        vehicles,
        invoices,
        reports,
        open_payments,
    })
}

/// Legt einen neuen Kunden im Verzeichnis an.
pub fn create_customer(conn: &Connection, input: CustomerInput) -> Result<Customer, ApiError> {
    let input = normalize_input(input)?;
    check_duplicate_name(conn, &input.name, None)?;
    let id = Uuid::new_v4().to_string();
    let timestamp = db::now(conn)?;
    conn.execute(
        "INSERT INTO customers
            (id, name, extra, street, zip, city, phone, email, note, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)",
        params![
            id,
            input.name,
            input.extra,
            input.street,
            input.zip,
            input.city,
            input.phone,
            input.email,
            input.note,
            timestamp,
        ],
    )?;
    get_customer_record(conn, &id)
}

/// Aktualisiert die Stammdaten eines Kunden.
pub fn update_customer(
    conn: &Connection,
    id: &str,
    input: CustomerInput,
) -> Result<Customer, ApiError> {
    let _existing = get_customer_record(conn, id)?;
    let input = normalize_input(input)?;
    check_duplicate_name(conn, &input.name, Some(id))?;
    let timestamp = db::now(conn)?;
    conn.execute(
        "UPDATE customers
         SET name = ?1, extra = ?2, street = ?3, zip = ?4, city = ?5,
             phone = ?6, email = ?7, note = ?8, updated_at = ?9
         WHERE id = ?10 AND archived_at IS NULL",
        params![
            input.name,
            input.extra,
            input.street,
            input.zip,
            input.city,
            input.phone,
            input.email,
            input.note,
            timestamp,
            id,
        ],
    )?;
    get_customer_record(conn, id)
}

/// Archiviert einen Kunden (lässt sich über „Rückgängig“ wiederherstellen).
pub fn archive_customer(conn: &Connection, id: &str) -> Result<(), ApiError> {
    let timestamp = db::now(conn)?;
    let changed = conn.execute(
        "UPDATE customers SET archived_at = ?1, updated_at = ?1
         WHERE id = ?2 AND archived_at IS NULL",
        params![timestamp, id],
    )?;
    if changed == 0 {
        return Err(not_found());
    }
    Ok(())
}

/// Holt einen archivierten Kunden zurück ins Verzeichnis.
pub fn restore_customer(conn: &Connection, id: &str) -> Result<Customer, ApiError> {
    let (existing, merged_into_id) = conn
        .query_row(
            "SELECT id, name, extra, street, zip, city, phone, email, note,
                    created_at, updated_at, archived_at, merged_into_id
             FROM customers WHERE id = ?1",
            [id],
            |row| {
                Ok((
                    customer_from_row(row)?,
                    row.get::<_, Option<String>>("merged_into_id")?,
                ))
            },
        )
        .optional()?
        .ok_or_else(not_found)?;
    if merged_into_id.is_some() {
        return Err(ApiError::validation(
            "id",
            "Ein zusammengeführter Kunde lässt sich nicht einzeln wiederherstellen",
        ));
    }
    if existing.archived_at.is_none() {
        return Ok(existing);
    }
    check_duplicate_name(conn, &existing.name, Some(id))?;
    let timestamp = db::now(conn)?;
    conn.execute(
        "UPDATE customers SET archived_at = NULL, updated_at = ?1 WHERE id = ?2",
        params![timestamp, id],
    )?;
    get_customer_record(conn, id)
}

/// Legt ein Stammfahrzeug für einen Kunden an.
pub fn create_customer_vehicle(
    conn: &Connection,
    customer_id: &str,
    input: CustomerVehicleInput,
) -> Result<CustomerVehicle, ApiError> {
    let _customer = get_customer_record(conn, customer_id)?;
    let input = normalize_vehicle_input(input)?;
    let id = Uuid::new_v4().to_string();
    let timestamp = db::now(conn)?;
    conn.execute(
        "INSERT INTO customer_vehicles
            (id, customer_id, vehicle_name, license_plate, vin, first_registration, note, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)",
        params![
            id,
            customer_id,
            input.vehicle_name,
            input.license_plate,
            input.vin,
            input.first_registration,
            input.note,
            timestamp,
        ],
    )?;
    get_customer_vehicle_record(conn, &id)
}

/// Aktualisiert die Daten eines Stammfahrzeugs.
pub fn update_customer_vehicle(
    conn: &Connection,
    id: &str,
    input: CustomerVehicleInput,
) -> Result<CustomerVehicle, ApiError> {
    let _existing = get_customer_vehicle_record(conn, id)?;
    let input = normalize_vehicle_input(input)?;
    let timestamp = db::now(conn)?;
    conn.execute(
        "UPDATE customer_vehicles
         SET vehicle_name = ?1, license_plate = ?2, vin = ?3, first_registration = ?4,
             note = ?5, updated_at = ?6
         WHERE id = ?7 AND archived_at IS NULL",
        params![
            input.vehicle_name,
            input.license_plate,
            input.vin,
            input.first_registration,
            input.note,
            timestamp,
            id,
        ],
    )?;
    get_customer_vehicle_record(conn, id)
}

/// Archiviert ein Stammfahrzeug (lässt sich über „Rückgängig“ wiederherstellen).
pub fn archive_customer_vehicle(conn: &Connection, id: &str) -> Result<(), ApiError> {
    let timestamp = db::now(conn)?;
    let changed = conn.execute(
        "UPDATE customer_vehicles SET archived_at = ?1, updated_at = ?1
         WHERE id = ?2 AND archived_at IS NULL",
        params![timestamp, id],
    )?;
    if changed == 0 {
        return Err(vehicle_not_found());
    }
    Ok(())
}

/// Holt ein archiviertes Stammfahrzeug zurück.
pub fn restore_customer_vehicle(conn: &Connection, id: &str) -> Result<CustomerVehicle, ApiError> {
    let existing = conn
        .query_row(
            "SELECT id, customer_id, vehicle_name, license_plate, vin, first_registration,
                    note, created_at, updated_at, archived_at
             FROM customer_vehicles WHERE id = ?1",
            [id],
            customer_vehicle_from_row,
        )
        .optional()?
        .ok_or_else(vehicle_not_found)?;
    if existing.archived_at.is_none() {
        return Ok(existing);
    }
    let timestamp = db::now(conn)?;
    conn.execute(
        "UPDATE customer_vehicles SET archived_at = NULL, updated_at = ?1 WHERE id = ?2",
        params![timestamp, id],
    )?;
    get_customer_vehicle_record(conn, id)
}

/// Merkt sich ein Fahrzeug zu einem Kunden (z. B. beim Stellen einer Rechnung oder beim
/// Anlegen in der Fahrzeugliste), ohne Duplikate anzulegen oder gepflegte Daten zu überschreiben.
pub fn remember_vehicle_for_customer(
    conn: &Connection,
    customer_id: &str,
    vehicle: &VehicleInfo,
) -> Result<(), ApiError> {
    let vehicle_name = clean_line(&vehicle.name, MAX_LINE_CHARS);
    let license_plate = clean_line(&db::normalize_license_plate(&vehicle.license_plate), 20);
    if vehicle_name.is_empty() && license_plate.is_empty() {
        return Ok(());
    }
    let vin: String = compact_upper(&vehicle.vin).chars().take(25).collect();
    let first_registration = clean_line(&vehicle.first_registration, 12);
    let existing = list_vehicles_for_customer(conn, customer_id)?;
    let matched = existing.into_iter().find(|entry| {
        if !license_plate.is_empty() && !entry.license_plate.is_empty() {
            entry.license_plate.to_lowercase() == license_plate.to_lowercase()
        } else {
            !vehicle_name.is_empty()
                && entry.vehicle_name.to_lowercase() == vehicle_name.to_lowercase()
                && entry.license_plate.to_lowercase() == license_plate.to_lowercase()
        }
    });
    let timestamp = db::now(conn)?;
    if let Some(entry) = matched {
        let next_name = if entry.vehicle_name.is_empty() {
            vehicle_name
        } else {
            entry.vehicle_name.clone()
        };
        let next_vin = if entry.vin.is_empty() {
            vin
        } else {
            entry.vin.clone()
        };
        let next_reg = if entry.first_registration.is_empty() {
            first_registration
        } else {
            entry.first_registration.clone()
        };
        if next_name != entry.vehicle_name
            || next_vin != entry.vin
            || next_reg != entry.first_registration
        {
            conn.execute(
                "UPDATE customer_vehicles
                 SET vehicle_name = ?1, vin = ?2, first_registration = ?3, updated_at = ?4
                 WHERE id = ?5",
                params![next_name, next_vin, next_reg, timestamp, entry.id],
            )?;
        }
        return Ok(());
    }
    let id = Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO customer_vehicles
            (id, customer_id, vehicle_name, license_plate, vin, first_registration, note, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, '', ?7, ?7)",
        params![
            id,
            customer_id,
            vehicle_name,
            license_plate,
            vin,
            first_registration,
            timestamp,
        ],
    )?;
    Ok(())
}

/// Stellt sicher, dass ein Kunde aus der Fahrzeugliste im Kundenverzeichnis existiert,
/// und merkt sich das Fahrzeug ohne Duplikate oder Überschreiben gepflegter Daten.
pub fn ensure_customer_with_vehicle(
    conn: &Connection,
    customer_name: &str,
    vehicle: &VehicleInfo,
) -> Result<Option<Customer>, ApiError> {
    let name = clean_line(customer_name, MAX_LINE_CHARS);
    if name.is_empty() {
        return Ok(None);
    }
    let customer_id = if let Some(existing) = find_by_name(conn, &name)? {
        existing.id
    } else {
        let id = Uuid::new_v4().to_string();
        let timestamp = db::now(conn)?;
        conn.execute(
            "INSERT INTO customers
                (id, name, extra, street, zip, city, phone, email, note, created_at, updated_at)
             VALUES (?1, ?2, '', '', '', '', '', '', '', ?3, ?3)",
            params![id, name, timestamp],
        )?;
        id
    };
    remember_vehicle_for_customer(conn, &customer_id, vehicle)?;
    Ok(Some(get_customer_record(conn, &customer_id)?))
}

/// Übernimmt Änderungen an Kunde, Fahrzeug oder Kennzeichen aus der Fahrzeugliste ins
/// Kundenverzeichnis. Wird ein noch ungepflegtes Stammfahrzeug (ohne FIN/EZ/Notiz) in
/// einer Zeile korrigiert, aktualisiert es sich an Ort und Stelle statt einen Geistereintrag
/// zu hinterlassen.
pub fn sync_customer_on_vehicle_update(
    conn: &Connection,
    vehicle_row_id: &str,
    previous_customer_name: &str,
    previous_vehicle_name: &str,
    previous_license_plate: &str,
    next_customer_name: &str,
    next_vehicle: &VehicleInfo,
) -> Result<(), ApiError> {
    let same_customer = name_key(previous_customer_name) == name_key(next_customer_name);
    if same_customer {
        if let Some(customer) = find_by_name(conn, next_customer_name)? {
            let prev_name = clean_line(previous_vehicle_name, MAX_LINE_CHARS);
            let prev_plate = clean_line(&db::normalize_license_plate(previous_license_plate), 20);
            let new_name = clean_line(&next_vehicle.name, MAX_LINE_CHARS);
            let new_plate = clean_line(&db::normalize_license_plate(&next_vehicle.license_plate), 20);
            let changed = !prev_name.eq_ignore_ascii_case(&new_name)
                || !prev_plate.eq_ignore_ascii_case(&new_plate);
            if changed && (!new_name.is_empty() || !new_plate.is_empty()) {
                let existing = list_vehicles_for_customer(conn, &customer.id)?;
                let other_row_uses_old: bool = conn.query_row(
                    "SELECT EXISTS (
                        SELECT 1 FROM vehicles
                        WHERE id <> ?1 AND archived_at IS NULL
                          AND lower(trim(customer_name)) = ?2
                          AND lower(trim(vehicle_name)) = ?3
                          AND upper(trim(license_plate)) = ?4
                    )",
                    params![
                        vehicle_row_id,
                        name_key(previous_customer_name),
                        prev_name.to_lowercase(),
                        prev_plate.to_uppercase(),
                    ],
                    |row| row.get(0),
                )?;
                if !other_row_uses_old {
                    if let Some(old_entry) = existing.iter().find(|entry| {
                        entry.vin.is_empty()
                            && entry.first_registration.is_empty()
                            && entry.note.is_empty()
                            && entry.vehicle_name.to_lowercase() == prev_name.to_lowercase()
                            && entry.license_plate.eq_ignore_ascii_case(&prev_plate)
                    }) {
                        let another_has_new = existing.iter().any(|entry| {
                            if entry.id == old_entry.id {
                                return false;
                            }
                            if !new_plate.is_empty() && !entry.license_plate.is_empty() {
                                entry.license_plate.eq_ignore_ascii_case(&new_plate)
                            } else {
                                !new_name.is_empty()
                                    && entry.vehicle_name.to_lowercase() == new_name.to_lowercase()
                                    && entry.license_plate.eq_ignore_ascii_case(&new_plate)
                            }
                        });
                        if !another_has_new {
                            let timestamp = db::now(conn)?;
                            conn.execute(
                                "UPDATE customer_vehicles
                                 SET vehicle_name = ?1, license_plate = ?2, updated_at = ?3
                                 WHERE id = ?4",
                                params![new_name, new_plate, timestamp, old_entry.id],
                            )?;
                            return Ok(());
                        }
                    }
                }
            }
        }
    }
    ensure_customer_with_vehicle(conn, next_customer_name, next_vehicle)?;
    Ok(())
}

/// Übernimmt beim Stellen einer Rechnung einen noch unbekannten Kunden (oder noch leere
/// Felder wie Zusatz, Straße, PLZ, Ort) sowie das Fahrzeug automatisch ins Verzeichnis,
/// ohne gepflegte Stammdaten zu überschreiben.
pub fn remember_from_invoice(
    conn: &Connection,
    recipient: &Recipient,
    vehicle: &VehicleInfo,
) -> Result<(), ApiError> {
    let name = clean_line(&recipient.name, MAX_LINE_CHARS);
    if name.is_empty() {
        return Ok(());
    }
    let timestamp = db::now(conn)?;
    let extra = clean_line(&recipient.extra, MAX_LINE_CHARS);
    let street = clean_line(&recipient.street, MAX_LINE_CHARS);
    let zip = clean_line(&recipient.zip, 12);
    let city = clean_line(&recipient.city, MAX_LINE_CHARS);
    let customer_id = if let Some(existing) = find_by_name(conn, &name)? {
        let next_extra = if existing.extra.is_empty() {
            extra
        } else {
            existing.extra.clone()
        };
        let next_street = if existing.street.is_empty() {
            street
        } else {
            existing.street.clone()
        };
        let next_zip = if existing.zip.is_empty() {
            zip
        } else {
            existing.zip.clone()
        };
        let next_city = if existing.city.is_empty() {
            city
        } else {
            existing.city.clone()
        };
        if next_extra != existing.extra
            || next_street != existing.street
            || next_zip != existing.zip
            || next_city != existing.city
        {
            conn.execute(
                "UPDATE customers
                 SET extra = ?1, street = ?2, zip = ?3, city = ?4, updated_at = ?5
                 WHERE id = ?6",
                params![
                    next_extra,
                    next_street,
                    next_zip,
                    next_city,
                    timestamp,
                    existing.id,
                ],
            )?;
        }
        existing.id
    } else {
        let id = Uuid::new_v4().to_string();
        conn.execute(
            "INSERT INTO customers
                (id, name, extra, street, zip, city, phone, email, note, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, '', '', '', ?7, ?7)",
            params![id, name, extra, street, zip, city, timestamp],
        )?;
        id
    };
    remember_vehicle_for_customer(conn, &customer_id, vehicle)?;
    Ok(())
}

fn merge_notes(primary: &str, secondary: &str) -> String {
    let p = primary.trim();
    let s = secondary.trim();
    if p.is_empty() {
        return s.to_string();
    }
    if s.is_empty() || p.to_lowercase() == s.to_lowercase() {
        return primary.to_string();
    }
    clean_text(&format!("{primary}\n\n{secondary}"), MAX_TEXT_CHARS)
}

fn vehicles_match(a: &CustomerVehicle, b: &CustomerVehicle) -> bool {
    if !a.license_plate.is_empty() && !b.license_plate.is_empty() {
        a.license_plate.to_lowercase() == b.license_plate.to_lowercase()
    } else {
        !a.vehicle_name.is_empty()
            && a.vehicle_name.to_lowercase() == b.vehicle_name.to_lowercase()
            && a.license_plate.to_lowercase() == b.license_plate.to_lowercase()
    }
}

/// Führt einen doppelten Kunden (`source_id`) in einen bestehenden Kunden (`target_id`) zusammen.
///
/// - Stammdaten: `target` bleibt führend; leere Felder werden aus `source` aufgefüllt,
///   Notizen bei Bedarf zusammengehängt.
/// - Stammfahrzeuge: ziehen um oder ergänzen fehlende Daten bei einem vorhandenen Fahrzeug.
/// - Laufende Vorgänge (Fahrzeugliste, offene Zahlungen, Rechnungsentwürfe) werden auf den
///   Namen von `target` umgestellt.
/// - Gestellte Rechnungen bleiben GoBD-konform unverändert und werden über `merged_into_id`
///   weiterhin der Ziel-Kundenakte zugeordnet.
pub fn merge_customers(
    conn: &Connection,
    target_id: &str,
    source_id: &str,
) -> Result<CustomerDetail, ApiError> {
    if target_id == source_id {
        return Err(ApiError::validation(
            "sourceId",
            "Ein Kunde kann nicht mit sich selbst zusammengeführt werden",
        ));
    }

    let tx = conn.unchecked_transaction()?;
    let target = get_customer_record(&tx, target_id)?;
    let source = get_customer_record(&tx, source_id)?;
    let timestamp = db::now(&tx)?;

    // 1. Stammdaten ergänzen (target gewinnt, leere Felder werden aus source gefüllt).
    let next_extra = if target.extra.is_empty() {
        source.extra.clone()
    } else {
        target.extra.clone()
    };
    let next_street = if target.street.is_empty() {
        source.street.clone()
    } else {
        target.street.clone()
    };
    let next_zip = if target.zip.is_empty() {
        source.zip.clone()
    } else {
        target.zip.clone()
    };
    let next_city = if target.city.is_empty() {
        source.city.clone()
    } else {
        target.city.clone()
    };
    let next_phone = if target.phone.is_empty() {
        source.phone.clone()
    } else {
        target.phone.clone()
    };
    let next_email = if target.email.is_empty() {
        source.email.clone()
    } else {
        target.email.clone()
    };
    let next_note = merge_notes(&target.note, &source.note);

    tx.execute(
        "UPDATE customers
         SET extra = ?1, street = ?2, zip = ?3, city = ?4,
             phone = ?5, email = ?6, note = ?7, updated_at = ?8
         WHERE id = ?9 AND archived_at IS NULL",
        params![
            next_extra,
            next_street,
            next_zip,
            next_city,
            next_phone,
            next_email,
            next_note,
            timestamp,
            target.id,
        ],
    )?;

    // 2. Stammfahrzeuge zusammenführen (Duplikate ergänzen, neue umhängen).
    let mut target_vehicles = list_vehicles_for_customer(&tx, &target.id)?;
    let source_vehicles = list_vehicles_for_customer(&tx, &source.id)?;
    for sv in source_vehicles {
        if let Some(tv) = target_vehicles.iter_mut().find(|tv| vehicles_match(tv, &sv)) {
            let v_name = if tv.vehicle_name.is_empty() {
                sv.vehicle_name.clone()
            } else {
                tv.vehicle_name.clone()
            };
            let v_vin = if tv.vin.is_empty() {
                sv.vin.clone()
            } else {
                tv.vin.clone()
            };
            let v_reg = if tv.first_registration.is_empty() {
                sv.first_registration.clone()
            } else {
                tv.first_registration.clone()
            };
            let v_note = merge_notes(&tv.note, &sv.note);
            if v_name != tv.vehicle_name
                || v_vin != tv.vin
                || v_reg != tv.first_registration
                || v_note != tv.note
            {
                tx.execute(
                    "UPDATE customer_vehicles
                     SET vehicle_name = ?1, vin = ?2, first_registration = ?3,
                         note = ?4, updated_at = ?5
                     WHERE id = ?6",
                    params![v_name, v_vin, v_reg, v_note, timestamp, tv.id],
                )?;
                tv.vehicle_name = v_name;
                tv.vin = v_vin;
                tv.first_registration = v_reg;
                tv.note = v_note;
            }
            tx.execute(
                "UPDATE customer_vehicles SET archived_at = ?1, updated_at = ?1 WHERE id = ?2",
                params![timestamp, sv.id],
            )?;
        } else {
            tx.execute(
                "UPDATE customer_vehicles SET customer_id = ?1, updated_at = ?2 WHERE id = ?3",
                params![target.id, timestamp, sv.id],
            )?;
            let mut moved = sv;
            moved.customer_id = target.id.clone();
            target_vehicles.push(moved);
        }
    }

    // 3. Alle Namen von `source` (inkl. bereits früher in `source` zusammengeführter Aliase).
    let source_keys = name_keys_for_customer(&tx, &source)?;

    // 4. Fahrzeugliste auf Zielnamen umstellen.
    {
        let mut stmt = tx.prepare("SELECT id, customer_name FROM vehicles")?;
        let rows = stmt
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for (vehicle_id, cname) in rows {
            if source_keys.contains(&name_key(&cname)) {
                tx.execute(
                    "UPDATE vehicles SET customer_name = ?1, updated_at = ?2 WHERE id = ?3",
                    params![target.name, timestamp, vehicle_id],
                )?;
            }
        }
    }

    // 5. Offene Zahlungen auf Zielnamen umstellen.
    {
        let mut stmt = tx.prepare(
            "SELECT id, customer_name FROM payments WHERE paid_at IS NULL AND archived_at IS NULL",
        )?;
        let rows = stmt
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for (payment_id, cname) in rows {
            if source_keys.contains(&name_key(&cname)) {
                tx.execute(
                    "UPDATE payments SET customer_name = ?1, updated_at = ?2 WHERE id = ?3",
                    params![target.name, timestamp, payment_id],
                )?;
            }
        }
    }

    // 6. Offene Rechnungsentwürfe auf Zielnamen umstellen (gestellte Rechnungen bleiben GoBD-konform unverändert).
    {
        let mut stmt = tx.prepare(
            "SELECT id, customer_name, doc FROM invoices WHERE status = 'draft' AND discarded_at IS NULL",
        )?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for (invoice_id, cname, raw_doc) in rows {
            if source_keys.contains(&name_key(&cname)) {
                let updated_doc = match serde_json::from_str::<InvoiceDoc>(&raw_doc) {
                    Ok(mut doc) => {
                        doc.recipient.name = target.name.clone();
                        serde_json::to_string(&doc).map_err(|_| {
                            ApiError::database("Rechnungsentwurf konnte nicht aktualisiert werden")
                        })?
                    }
                    Err(_) => raw_doc,
                };
                tx.execute(
                    "UPDATE invoices
                     SET customer_name = ?1, doc = ?2, updated_at = ?3
                     WHERE id = ?4 AND status = 'draft'",
                    params![target.name, updated_doc, timestamp, invoice_id],
                )?;
            }
        }
    }

    // 7. Frühere Aliase von `source` direkt auf `target` umhängen und `source` archivieren.
    tx.execute(
        "UPDATE customers SET merged_into_id = ?1 WHERE merged_into_id = ?2",
        params![target.id, source.id],
    )?;
    tx.execute(
        "UPDATE customers
         SET archived_at = ?1, merged_into_id = ?2, updated_at = ?1
         WHERE id = ?3 AND archived_at IS NULL",
        params![timestamp, target.id, source.id],
    )?;

    tx.commit()?;
    get_customer(conn, &target.id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::ErrorCode;
    use crate::invoice::model::NewDraft;
    use crate::invoice::store as invoice_store;
    use crate::models::{NewPayment, NewVehicle};

    fn test_conn() -> Connection {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        db::migrate(&mut conn).unwrap();
        conn
    }

    #[test]
    fn kunde_anlegen_bearbeiten_archivieren_und_wiederherstellen() {
        let conn = test_conn();
        let created = create_customer(
            &conn,
            CustomerInput {
                name: "  Muster GmbH  ".to_string(),
                extra: "z. Hd. Frau Klein".to_string(),
                street: "Ringstr. 5".to_string(),
                zip: "85051".to_string(),
                city: "Ingolstadt".to_string(),
                phone: "0841 12345".to_string(),
                email: "info@muster.example".to_string(),
                note: "Stammkunde\nFirmenwagen".to_string(),
            },
        )
        .unwrap();
        assert_eq!(created.name, "Muster GmbH");
        assert_eq!(created.city, "Ingolstadt");
        assert_eq!(created.note, "Stammkunde\nFirmenwagen");

        let dup = create_customer(
            &conn,
            CustomerInput {
                name: "muster gmbh".to_string(),
                ..CustomerInput::default()
            },
        )
        .unwrap_err();
        assert_eq!(dup.code, ErrorCode::Validation);
        assert_eq!(dup.field.as_deref(), Some("name"));

        let updated = update_customer(
            &conn,
            &created.id,
            CustomerInput {
                name: "Muster GmbH".to_string(),
                extra: "Fuhrpark".to_string(),
                street: "Ringstr. 7".to_string(),
                zip: "85051".to_string(),
                city: "Ingolstadt".to_string(),
                phone: "0841 99999".to_string(),
                email: "fuhrpark@muster.example".to_string(),
                note: "Rechnung per E-Mail".to_string(),
            },
        )
        .unwrap();
        assert_eq!(updated.street, "Ringstr. 7");
        assert_eq!(updated.phone, "0841 99999");

        archive_customer(&conn, &created.id).unwrap();
        assert!(list_customers(&conn).unwrap().is_empty());

        let restored = restore_customer(&conn, &created.id).unwrap();
        assert_eq!(restored.id, created.id);
        assert_eq!(list_customers(&conn).unwrap().len(), 1);
    }

    #[test]
    fn mehrere_fahrzeuge_pro_kunde_anlegen_bearbeiten_und_in_rechnung_uebernehmen() {
        let conn = test_conn();
        let customer = create_customer(
            &conn,
            CustomerInput {
                name: "Fuhrpark Nord".to_string(),
                extra: "GmbH".to_string(),
                street: "Nordallee 1".to_string(),
                zip: "85053".to_string(),
                city: "Ingolstadt".to_string(),
                ..CustomerInput::default()
            },
        )
        .unwrap();

        let v1 = create_customer_vehicle(
            &conn,
            &customer.id,
            CustomerVehicleInput {
                vehicle_name: "VW Crafter".to_string(),
                license_plate: "in-fn 10".to_string(),
                vin: "wv1zzz2ez76001234".to_string(),
                first_registration: "05.03.2021".to_string(),
                note: "Winterreifen eingelagert".to_string(),
            },
        )
        .unwrap();
        assert_eq!(v1.license_plate, "IN-FN 10");
        assert_eq!(v1.vin, "WV1ZZZ2EZ76001234");

        let v2 = create_customer_vehicle(
            &conn,
            &customer.id,
            CustomerVehicleInput {
                vehicle_name: "Mercedes Sprinter".to_string(),
                license_plate: "IN-FN 20".to_string(),
                ..CustomerVehicleInput::default()
            },
        )
        .unwrap();

        let edited = update_customer_vehicle(
            &conn,
            &v2.id,
            CustomerVehicleInput {
                vehicle_name: "Mercedes Sprinter 316 CDI".to_string(),
                license_plate: "IN-FN 20".to_string(),
                vin: "WDB9066331S123456".to_string(),
                first_registration: "12.06.2022".to_string(),
                note: "Langversion".to_string(),
            },
        )
        .unwrap();
        assert_eq!(edited.vehicle_name, "Mercedes Sprinter 316 CDI");
        assert_eq!(edited.vin, "WDB9066331S123456");

        let detail = get_customer(&conn, &customer.id).unwrap();
        assert_eq!(detail.vehicles.len(), 2);

        // Rechnungsentwurf direkt aus einem bestimmten Kundenfahrzeug übernimmt Anschrift + Fahrzeug.
        let draft = invoice_store::create_draft(
            &conn,
            NewDraft {
                customer_vehicle_id: Some(v1.id.clone()),
                ..NewDraft::default()
            },
        )
        .unwrap();
        assert_eq!(draft.doc.recipient.name, "Fuhrpark Nord");
        assert_eq!(draft.doc.recipient.street, "Nordallee 1");
        assert_eq!(draft.doc.vehicle.name, "VW Crafter");
        assert_eq!(draft.doc.vehicle.license_plate, "IN-FN 10");
        assert_eq!(draft.doc.vehicle.vin, "WV1ZZZ2EZ76001234");
        assert_eq!(draft.doc.vehicle.first_registration, "05.03.2021");

        // Archivieren und Wiederherstellen eines Fahrzeugs.
        archive_customer_vehicle(&conn, &v2.id).unwrap();
        assert_eq!(get_customer(&conn, &customer.id).unwrap().vehicles.len(), 1);
        restore_customer_vehicle(&conn, &v2.id).unwrap();
        assert_eq!(get_customer(&conn, &customer.id).unwrap().vehicles.len(), 2);
    }

    #[test]
    fn kundenakte_buendelt_fahrzeuge_rechnungen_und_offene_zahlungen() {
        let conn = test_conn();
        let customer = create_customer(
            &conn,
            CustomerInput {
                name: "Autohaus Nord".to_string(),
                street: "Nordallee 1".to_string(),
                zip: "85053".to_string(),
                city: "Ingolstadt".to_string(),
                ..CustomerInput::default()
            },
        )
        .unwrap();
        let vehicle = db::create_vehicle(
            &conn,
            NewVehicle {
                customer_name: "Autohaus Nord".to_string(),
                vehicle_name: "Sprinter".to_string(),
                license_plate: "IN-AN 10".to_string(),
                note: String::new(),
                tuv_required: false,
                parts_ordered: false,
                parts_arrived: false,
                is_done: false,
                appointment_at: None,
            },
        )
        .unwrap();
        db::create_payment(
            &conn,
            NewPayment {
                vehicle_id: Some(vehicle.id.clone()),
                customer_name: "Autohaus Nord".to_string(),
                amount_cents: 12_500,
                note: "Bremsen".to_string(),
            },
        )
        .unwrap();
        let draft = invoice_store::create_draft(
            &conn,
            NewDraft {
                customer_id: Some(customer.id.clone()),
                ..NewDraft::default()
            },
        )
        .unwrap();
        assert_eq!(draft.doc.recipient.name, "Autohaus Nord");
        assert_eq!(draft.doc.recipient.street, "Nordallee 1");
        assert_eq!(draft.doc.recipient.city, "Ingolstadt");

        let list = list_customers(&conn).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].vehicle_count, 1);
        assert_eq!(list[0].invoice_count, 1);
        assert_eq!(list[0].open_cents, 12_500);

        let detail = get_customer(&conn, &customer.id).unwrap();
        assert_eq!(detail.vehicles.len(), 1);
        assert_eq!(detail.vehicles[0].license_plate, "IN-AN 10");
        assert_eq!(detail.invoices.len(), 1);
        assert_eq!(detail.open_payments.len(), 1);
    }

    #[test]
    fn migration_uebernimmt_bestandskunden_und_deren_fahrzeuge() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        // Stand vor Version 13.
        let previous = 12;
        for sql in &db::MIGRATIONS[..previous] {
            conn.execute_batch(sql).unwrap();
        }
        conn.pragma_update(None, "user_version", previous as i64)
            .unwrap();
        conn.execute(
            "INSERT INTO vehicles (id, customer_name, vehicle_name, license_plate,
                tuv_required, parts_ordered, parts_arrived, is_done, position, created_at, updated_at)
             VALUES ('v1', 'Bestand GmbH', 'Transporter', 'IN-B 1', 0, 0, 0, 0, 0, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO invoices (id, status, kind, number, customer_name, vehicle_name, license_plate, invoice_date, doc, created_at, updated_at, issued_at)
             VALUES ('i1', 'issued', 'invoice', 'RE-1', 'Bestand GmbH', 'Transporter', 'IN-B 1', '2026-02-01',
                '{\"recipient\":{\"name\":\"Bestand GmbH\",\"extra\":\"KG\",\"street\":\"Markt 2\",\"zip\":\"85051\",\"city\":\"Ingolstadt\"},\"vehicle\":{\"name\":\"Transporter\",\"licensePlate\":\"IN-B 1\",\"vin\":\"WVWZZZ123\",\"firstRegistration\":\"03/2020\"}}',
                '2026-02-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z')",
            [],
        )
        .unwrap();

        db::migrate(&mut conn).unwrap();
        let customers = list_customers(&conn).unwrap();
        assert_eq!(customers.len(), 1);
        assert_eq!(customers[0].customer.name, "Bestand GmbH");
        assert_eq!(customers[0].customer.extra, "KG");
        assert_eq!(customers[0].customer.street, "Markt 2");
        assert_eq!(customers[0].vehicle_count, 1);

        let detail = get_customer(&conn, &customers[0].customer.id).unwrap();
        assert_eq!(detail.vehicles.len(), 1);
        assert_eq!(detail.vehicles[0].vehicle_name, "Transporter");
        assert_eq!(detail.vehicles[0].license_plate, "IN-B 1");
        assert_eq!(detail.vehicles[0].vin, "WVWZZZ123");
        assert_eq!(detail.vehicles[0].first_registration, "03/2020");
    }

    fn complete_invoice_settings(conn: &Connection) {
        let mut settings = invoice_store::get_settings(conn).unwrap();
        settings.company_name = "Werkstatt Motion".to_string();
        settings.street = "Werkstattstr. 1".to_string();
        settings.zip = "85051".to_string();
        settings.city = "Ingolstadt".to_string();
        settings.tax_number = "123/456/78901".to_string();
        invoice_store::update_settings(conn, settings).unwrap();
    }

    #[test]
    fn fahrzeug_anlegen_legt_neuen_kunden_und_stammfahrzeug_automatisch_an() {
        let conn = test_conn();
        let vehicle = db::create_vehicle(
            &conn,
            NewVehicle {
                customer_name: "Neu Kunde".to_string(),
                vehicle_name: "VW Glof".to_string(),
                license_plate: "in-nk 1".to_string(),
                note: String::new(),
                tuv_required: false,
                parts_ordered: false,
                parts_arrived: false,
                is_done: false,
                appointment_at: None,
            },
        )
        .unwrap();

        let list = list_customers(&conn).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].customer.name, "Neu Kunde");
        assert_eq!(list[0].vehicle_count, 1);

        // Tippfehler in derselben Zeile korrigieren aktualisiert das ungepflegte Stammfahrzeug statt ein Duplikat zu erzeugen.
        db::update_vehicle(
            &conn,
            &vehicle.id,
            crate::models::VehiclePatch {
                customer_name: None,
                vehicle_name: Some("VW Golf".to_string()),
                license_plate: None,
                note: None,
            },
        )
        .unwrap();

        let detail = get_customer(&conn, &list[0].customer.id).unwrap();
        assert_eq!(detail.vehicles.len(), 1);
        assert_eq!(detail.vehicles[0].vehicle_name, "VW Golf");
        assert_eq!(detail.vehicles[0].license_plate, "IN-NK 1");
    }

    #[test]
    fn rechnung_stellen_ergaenzt_fehlende_felder_feldweise_ohne_zu_ueberschreiben() {
        let conn = test_conn();
        complete_invoice_settings(&conn);
        let customer = create_customer(
            &conn,
            CustomerInput {
                name: "Teil Kunde".to_string(),
                city: "Ingolstadt".to_string(),
                phone: "0841 12345".to_string(),
                ..CustomerInput::default()
            },
        )
        .unwrap();

        let draft = invoice_store::create_draft(
            &conn,
            NewDraft {
                customer_id: Some(customer.id.clone()),
                ..NewDraft::default()
            },
        )
        .unwrap();
        let mut doc = draft.doc;
        doc.recipient.extra = "z. Hd. Frau Klein".to_string();
        doc.recipient.street = "Ringstr. 12".to_string();
        doc.recipient.zip = "85051".to_string();
        // Bestehender Ort darf beim Stellen nicht still überschrieben werden.
        doc.recipient.city = "München".to_string();
        doc.vehicle.name = "Audi A3".to_string();
        doc.vehicle.license_plate = "IN-TK 9".to_string();
        doc.vehicle.vin = "WAUZZZ8V123456789".to_string();
        doc.vehicle.first_registration = "10.05.2020".to_string();
        doc.items[0].description = "Inspektion".to_string();
        doc.items[0].unit_price_cents = 19_900;
        invoice_store::update_draft(&conn, &draft.summary.id, doc).unwrap();
        invoice_store::issue(&conn, &draft.summary.id).unwrap();

        let detail = get_customer(&conn, &customer.id).unwrap();
        assert_eq!(detail.customer.extra, "z. Hd. Frau Klein");
        assert_eq!(detail.customer.street, "Ringstr. 12");
        assert_eq!(detail.customer.zip, "85051");
        assert_eq!(detail.customer.city, "Ingolstadt");
        assert_eq!(detail.customer.phone, "0841 12345");
        assert_eq!(detail.vehicles.len(), 1);
        assert_eq!(detail.vehicles[0].vin, "WAUZZZ8V123456789");
        assert_eq!(detail.vehicles[0].first_registration, "10.05.2020");
    }

    #[test]
    fn kunden_zusammenfuehren_buendelt_stammdaten_fahrzeuge_vorgaenge_und_gestellte_rechnungen() {
        let conn = test_conn();
        complete_invoice_settings(&conn);

        let target = create_customer(
            &conn,
            CustomerInput {
                name: "Max Müller".to_string(),
                phone: "0841 55555".to_string(),
                note: "Stammkunde".to_string(),
                ..CustomerInput::default()
            },
        )
        .unwrap();
        create_customer_vehicle(
            &conn,
            &target.id,
            CustomerVehicleInput {
                vehicle_name: "VW Golf".to_string(),
                license_plate: "IN-MM 1".to_string(),
                ..CustomerVehicleInput::default()
            },
        )
        .unwrap();

        let source = create_customer(
            &conn,
            CustomerInput {
                name: "Müller".to_string(),
                extra: "Privat".to_string(),
                street: "Gartenweg 3".to_string(),
                zip: "85051".to_string(),
                city: "Ingolstadt".to_string(),
                email: "max@mueller.example".to_string(),
                note: "Rechnung per Mail".to_string(),
                ..CustomerInput::default()
            },
        )
        .unwrap();
        create_customer_vehicle(
            &conn,
            &source.id,
            CustomerVehicleInput {
                vehicle_name: "VW Golf".to_string(),
                license_plate: "IN-MM 1".to_string(),
                vin: "WVWZZZ1KZ99999999".to_string(),
                first_registration: "01.04.2019".to_string(),
                note: "Scheckheft".to_string(),
            },
        )
        .unwrap();
        create_customer_vehicle(
            &conn,
            &source.id,
            CustomerVehicleInput {
                vehicle_name: "BMW X3".to_string(),
                license_plate: "IN-MM 2".to_string(),
                ..CustomerVehicleInput::default()
            },
        )
        .unwrap();

        // Laufender Werkstattauftrag, offene Zahlung, Entwurf und gestellte Rechnung auf dem Duplikat.
        let active_vehicle = db::create_vehicle(
            &conn,
            NewVehicle {
                customer_name: "Müller".to_string(),
                vehicle_name: "BMW X3".to_string(),
                license_plate: "IN-MM 2".to_string(),
                note: String::new(),
                tuv_required: false,
                parts_ordered: false,
                parts_arrived: false,
                is_done: false,
                appointment_at: None,
            },
        )
        .unwrap();
        let open_payment = db::create_payment(
            &conn,
            NewPayment {
                vehicle_id: Some(active_vehicle.id.clone()),
                customer_name: "Müller".to_string(),
                amount_cents: 8_500,
                note: "Ölwechsel".to_string(),
            },
        )
        .unwrap();

        let draft = invoice_store::create_draft(
            &conn,
            NewDraft {
                customer_id: Some(source.id.clone()),
                ..NewDraft::default()
            },
        )
        .unwrap();

        let issued_draft = invoice_store::create_draft(
            &conn,
            NewDraft {
                customer_id: Some(source.id.clone()),
                ..NewDraft::default()
            },
        )
        .unwrap();
        let mut issued_doc = issued_draft.doc;
        issued_doc.items[0].description = "Bremsen".to_string();
        issued_doc.items[0].unit_price_cents = 15_000;
        invoice_store::update_draft(&conn, &issued_draft.summary.id, issued_doc).unwrap();
        let issued = invoice_store::issue(&conn, &issued_draft.summary.id).unwrap();

        // Zusammenführen: `source` (Müller) geht in `target` (Max Müller) auf.
        let merged = merge_customers(&conn, &target.id, &source.id).unwrap();

        assert_eq!(merged.customer.name, "Max Müller");
        assert_eq!(merged.customer.phone, "0841 55555");
        assert_eq!(merged.customer.extra, "Privat");
        assert_eq!(merged.customer.street, "Gartenweg 3");
        assert_eq!(merged.customer.zip, "85051");
        assert_eq!(merged.customer.city, "Ingolstadt");
        assert_eq!(merged.customer.email, "max@mueller.example");
        assert_eq!(merged.customer.note, "Stammkunde\n\nRechnung per Mail");

        // Fahrzeuge: Golf wurde dedupliziert (mit FIN aus Duplikat), BMW X3 umgehängt.
        assert_eq!(merged.vehicles.len(), 2);
        let golf = merged
            .vehicles
            .iter()
            .find(|v| v.license_plate == "IN-MM 1")
            .unwrap();
        assert_eq!(golf.vin, "WVWZZZ1KZ99999999");
        assert_eq!(golf.first_registration, "01.04.2019");
        assert!(merged.vehicles.iter().any(|v| v.license_plate == "IN-MM 2"));

        // Laufende Vorgänge wurden auf den Zielnamen umgestellt.
        assert_eq!(
            db::get_vehicle(&conn, &active_vehicle.id)
                .unwrap()
                .customer_name,
            "Max Müller"
        );
        assert_eq!(
            db::get_payment(&conn, &open_payment.id)
                .unwrap()
                .customer_name,
            "Max Müller"
        );
        let updated_draft = invoice_store::get_invoice(&conn, &draft.summary.id).unwrap();
        assert_eq!(updated_draft.summary.customer_name, "Max Müller");
        assert_eq!(updated_draft.doc.recipient.name, "Max Müller");

        // Gestellte Rechnung bleibt GoBD-konform unverändert, erscheint aber in der Ziel-Kundenakte!
        let still_issued = invoice_store::get_invoice(&conn, &issued.summary.id).unwrap();
        assert_eq!(still_issued.summary.customer_name, "Müller");
        assert_eq!(merged.invoices.len(), 2);
        assert!(merged
            .invoices
            .iter()
            .any(|inv| inv.id == issued.summary.id));

        // Kundenliste zählt beide Rechnungen und listet nur noch Max Müller.
        let list = list_customers(&conn).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].customer.id, target.id);
        assert_eq!(list[0].vehicle_count, 2);
        assert_eq!(list[0].invoice_count, 2);

        // Duplikat taucht weder in Vorschlägen noch in Empfängern auf und lässt sich nicht einzeln wiederherstellen.
        let suggestions = db::list_customer_suggestions(&conn).unwrap();
        assert!(!suggestions.iter().any(|s| s.customer_name == "Müller"));
        let recipients = invoice_store::list_recipients(&conn).unwrap();
        assert!(!recipients.iter().any(|r| r.name == "Müller"));
        assert_eq!(
            restore_customer(&conn, &source.id).unwrap_err().code,
            ErrorCode::Validation
        );
    }

    #[test]
    fn migration_aus_v11_fuehrt_umlaute_und_doppelte_leerzeichen_sauber_zusammen() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        // Stand von v1.6.0 (Schemaversion 11).
        let previous = 11;
        for sql in &db::MIGRATIONS[..previous] {
            conn.execute_batch(sql).unwrap();
        }
        conn.pragma_update(None, "user_version", previous as i64)
            .unwrap();

        // Verschiedene Umlaut-Schreibweisen und doppelte Leerzeichen im Altbestand.
        conn.execute(
            "INSERT INTO vehicles (id, customer_name, vehicle_name, license_plate,
                tuv_required, parts_ordered, parts_arrived, is_done, position, created_at, updated_at)
             VALUES
                ('v1', 'Müller', 'VW Golf', 'mü-ab 12', 0, 0, 0, 0, 0, '2026-01-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z'),
                ('v2', 'MÜLLER', 'Audi A4', 'MÜ-AB 12', 0, 0, 0, 0, 1, '2026-01-02T00:00:00.000Z', '2026-01-15T00:00:00.000Z'),
                ('v3', 'MÜLLER', 'BMW 320d', 'öhr-x 9', 0, 0, 0, 0, 2, '2026-01-03T00:00:00.000Z', '2026-01-10T00:00:00.000Z'),
                ('v4', 'Hans  Öztürk', 'Opel Corsa', 'IN-HO 1', 0, 0, 0, 0, 3, '2026-01-04T00:00:00.000Z', '2026-01-20T00:00:00.000Z'),
                ('v5', 'hans öztürk', 'Ford Fiesta', 'IN-HO 2', 0, 0, 0, 0, 4, '2026-01-05T00:00:00.000Z', '2026-01-25T00:00:00.000Z')",
            [],
        )
        .unwrap();

        db::migrate(&mut conn).unwrap();

        let list = list_customers(&conn).unwrap();
        assert_eq!(list.len(), 2);

        let mueller = list
            .iter()
            .find(|c| name_key(&c.customer.name) == "müller")
            .expect("Müller fehlt");
        // Zwei Fahrzeuge: MÜ-AB 12 wurde dedupliziert, ÖHR-X 9 von "MÜLLER" wurde mit übernommen.
        assert_eq!(mueller.vehicle_count, 2);
        let mueller_detail = get_customer(&conn, &mueller.customer.id).unwrap();
        let plates: Vec<&str> = mueller_detail
            .vehicles
            .iter()
            .map(|v| v.license_plate.as_str())
            .collect();
        assert!(plates.contains(&"MÜ-AB 12"), "plates={plates:?}");
        assert!(plates.contains(&"ÖHR-X 9"), "plates={plates:?}");

        // Bearbeiten & Speichern darf nicht mehr an einem Umlaut-Duplikat scheitern.
        let edited = update_customer(
            &conn,
            &mueller.customer.id,
            CustomerInput {
                name: mueller.customer.name.clone(),
                street: "Bahnhofstr. 4".to_string(),
                zip: "85051".to_string(),
                city: "Ingolstadt".to_string(),
                ..CustomerInput::default()
            },
        )
        .unwrap();
        assert_eq!(edited.street, "Bahnhofstr. 4");

        let oeztuerk = list
            .iter()
            .find(|c| name_key(&c.customer.name) == "hans öztürk")
            .expect("Hans Öztürk fehlt");
        assert!(!oeztuerk.customer.name.contains("  "));
        assert_eq!(oeztuerk.vehicle_count, 2);
    }
}
