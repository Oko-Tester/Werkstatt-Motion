#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod backup;
mod commands;
mod crypto;
mod customers;
mod db;
mod error;
mod google;
mod hidden;
mod invoice;
mod keys;
mod models;
mod scanner;

use std::sync::Mutex;

use tauri::Manager;

use commands::{Db, DbState, SecretSessions, StoragePaths, Vault, VaultState};
use error::ApiError;
use google::GoogleState;
use invoice::report_upload::ReportPhotoUploadState;
use keys::KeyStore;
use scanner::ScannerState;

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            // Datenbank liegt im App-Datenverzeichnis des Betriebssystems,
            // nicht im Installationsordner. Scheitert Öffnen oder Migration,
            // startet die App trotzdem: Die Oberfläche zeigt einen klaren,
            // nicht blockierenden Fehlerzustand, und eine Wiederherstellung
            // aus einem Backup bleibt als Reparaturweg möglich.
            let data_dir = app.path().app_data_dir()?;
            let db_path = data_dir.join("werkstatt.db");
            let (conn, db_error) = match std::fs::create_dir_all(&data_dir)
                .map_err(|_| {
                    ApiError::database("App-Datenverzeichnis konnte nicht angelegt werden")
                })
                .and_then(|()| db::open(&db_path))
            {
                Ok(conn) => (Some(conn), None),
                Err(err) => (None, Some(err)),
            };

            // Master-Key aus dem Schlüsselspeicher des Betriebssystems laden
            // oder beim allerersten Start erzeugen. Scheitert das, startet die
            // App trotzdem – der versteckte Bereich meldet dann einen klaren
            // Fehlerzustand und erzeugt insbesondere KEINEN neuen Schlüssel,
            // solange verschlüsselte Einträge existieren (oder der Bestand
            // mangels Datenbank unbekannt ist).
            let has_encrypted_data = match &conn {
                Some(conn) => hidden::count_encrypted_records(conn)
                    .map(|count| count > 0)
                    .unwrap_or(true),
                None => true,
            };
            let store: Box<dyn KeyStore> = Box::new(keys::OsKeyStore);
            let (mut key_material, mut key_error) =
                match keys::load_or_init(store.as_ref(), has_encrypted_data) {
                    Ok(material) => (Some(material), None),
                    Err(err) => (None, Some(err)),
                };

            // Nach einer Schema-Aktualisierung archivierte Altbestände sofort
            // sicher nachziehen. Der Backfill authentifiziert vorher Bestand
            // und vorhandene History; bei jedem Fehler bleibt die App aktiv,
            // aber der Klartextbereich wird bis zur Reparatur gesperrt.
            let backfill_error = match (conn.as_ref(), key_material.as_ref()) {
                (Some(conn), Some(material)) => {
                    hidden::backfill_archived_history(conn, &material.master_key).err()
                }
                _ => None,
            };
            if let Some(err) = backfill_error {
                key_material = None;
                key_error = Some(err);
            }

            // Verworfene Rechnungsentwürfe ließen sich bis hierher zurückholen; mit
            // dem Start räumt die App sie endgültig weg. Ein Fehler dabei ist
            // harmlos, der nächste Start holt es nach.
            if let Some(conn) = conn.as_ref() {
                let _ = invoice::store::purge_discarded_drafts(conn);
                let _ = invoice::reports::purge_discarded_reports(conn);
            }
            // Ebenso die Kopien, die zum Ansehen im PDF-Programm geöffnet wurden.
            let invoices_dir = invoice::files::opened_dir(&data_dir);
            invoice::files::clear_opened(&invoices_dir);

            app.manage(Db(Mutex::new(DbState {
                conn,
                startup_error: db_error,
            })));
            app.manage(Vault(Mutex::new(VaultState {
                store,
                keys: key_material,
                key_error,
                staged: None,
            })));
            app.manage(SecretSessions::default());
            app.manage(GoogleState::default());
            app.manage(ScannerState::default());
            app.manage(ReportPhotoUploadState::default());
            app.manage(StoragePaths {
                db_path,
                backups_dir: data_dir.join("backups"),
                settings_path: data_dir.join(backup::BACKUP_SETTINGS_FILE),
                google_path: data_dir.join(google::SETTINGS_FILE),
                invoice_settings_path: data_dir.join(invoice::files::SETTINGS_FILE),
                invoices_dir,
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::list_vehicles,
            commands::create_vehicle,
            commands::update_vehicle,
            commands::update_vehicle_appointment,
            commands::update_vehicle_status,
            commands::reorder_vehicles,
            commands::archive_vehicle,
            commands::restore_vehicle,
            commands::create_vehicle_history_snapshot,
            commands::list_completed_vehicle_history,
            commands::list_customer_suggestions,
            commands::get_ui_preferences,
            commands::update_payments_panel_collapsed,
            commands::update_payments_panel_height,
            commands::update_vehicle_column_order,
            commands::update_vehicle_hidden_columns,
            commands::list_open_payments,
            commands::list_paid_payments,
            commands::create_payment,
            commands::update_payment,
            commands::mark_payment_paid,
            commands::restore_payment,
            commands::hidden_status,
            commands::begin_secret_session,
            commands::end_secret_session,
            commands::list_hidden_entries,
            commands::create_hidden_entry,
            commands::update_hidden_entry,
            commands::archive_hidden_entry,
            commands::restore_hidden_entry,
            commands::list_hidden_entry_history,
            commands::list_secret_history,
            commands::create_backup,
            commands::create_daily_backup,
            commands::get_backup_status,
            commands::choose_second_backup_dir,
            commands::clear_second_backup_dir,
            commands::backup_now,
            commands::create_update_backup,
            commands::prepare_restore,
            commands::confirm_restore,
            commands::cancel_restore,
            commands::google_status,
            commands::google_connect,
            commands::google_pending_url,
            commands::google_cancel_connect,
            commands::google_sync,
            commands::google_set_content,
            commands::google_disconnect,
            commands::list_invoices,
            commands::get_invoice,
            commands::create_invoice_draft,
            commands::update_invoice_draft,
            commands::discard_invoice_draft,
            commands::restore_invoice_draft,
            commands::issue_invoice,
            commands::cancel_invoice,
            commands::set_invoice_paid,
            commands::preview_invoice,
            commands::preview_invoice_sample,
            commands::save_invoice_pdf,
            commands::open_invoice_pdf,
            commands::get_invoice_settings,
            commands::update_invoice_settings,
            commands::choose_invoice_logo,
            commands::clear_invoice_logo,
            commands::set_next_invoice_number,
            commands::choose_invoice_export_dir,
            commands::clear_invoice_export_dir,
            commands::list_invoice_catalog,
            commands::list_invoice_recipients,
            commands::list_vehicle_reports,
            commands::get_vehicle_report,
            commands::create_vehicle_report,
            commands::update_vehicle_report,
            commands::discard_vehicle_report,
            commands::restore_vehicle_report,
            commands::preview_vehicle_report,
            commands::save_vehicle_report_pdf,
            commands::open_vehicle_report_pdf,
            commands::choose_vehicle_report_photos,
            commands::update_vehicle_report_photo_caption,
            commands::delete_vehicle_report_photo,
            commands::start_report_photo_session,
            commands::poll_report_photo_session,
            commands::cancel_report_photo_session,
            commands::list_customers,
            commands::get_customer,
            commands::create_customer,
            commands::update_customer,
            commands::archive_customer,
            commands::restore_customer,
            commands::merge_customers,
            commands::create_customer_vehicle,
            commands::update_customer_vehicle,
            commands::archive_customer_vehicle,
            commands::restore_customer_vehicle,
            commands::list_customer_vehicles_by_name,
            commands::get_scanner_status,
            commands::save_mistral_api_key,
            commands::clear_mistral_api_key,
            commands::test_mistral_api_key,
            commands::start_phone_scan,
            commands::poll_phone_scan,
            commands::cancel_phone_scan,
            commands::scan_registration_file,
        ])
        .run(tauri::generate_context!())
        .expect("Fehler beim Starten der Tauri-Anwendung");
}
