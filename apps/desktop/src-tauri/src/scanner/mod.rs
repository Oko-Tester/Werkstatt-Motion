//! Fahrzeugschein-Scanner: Handy-Verbindung per Einmal-QR-Code im lokalen WLAN
//! sowie DSGVO-orientierte Auslesung über Mistral Document OCR (EU-Endpunkt).
//!
//! Regeln:
//! - Der Mistral API-Key liegt ausschließlich im Schlüsselspeicher des Betriebssystems
//!   und wird nie im Klartext gespeichert oder an das Frontend zurückgegeben.
//! - Fotografierte Dokumente bleiben nur flüchtig im Arbeitsspeicher und werden sofort
//!   nach der Auslesung verworfen.
//! - Es läuft höchstens eine Handy-Sitzung gleichzeitig; ein neuer Start beendet eine
//!   eventuell noch offene vorherige Sitzung.

pub mod mistral;
pub mod server;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use uuid::Uuid;
use zeroize::Zeroizing;

use crate::error::ApiError;
use crate::keys::KeyStore;

pub use mistral::{detect_document_mime, DocumentMime, MistralApi, ReqwestMistralApi, EU_BASE_URL};
pub use server::{UploadServer, WaitOutcome, SESSION_TIMEOUT};

/// Eintrag im Betriebssystem-Schlüsselspeicher für den Mistral API-Key.
pub const API_KEY_ENTRY: &str = "mistral-api-key";

/// Maximale Dateigröße bei direkter Auswahl am PC (10 MB, inkl. PDF).
pub const MAX_FILE_BYTES: usize = 10 * 1024 * 1024;

/// Aus einem Fahrzeugschein (Zulassungsbescheinigung Teil I) ausgelesene Angaben.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ExtractedRegistration {
    pub customer_name: String,
    pub street: String,
    pub zip: String,
    pub city: String,
    pub vehicle_name: String,
    pub license_plate: String,
    pub vin: String,
    /// Vollständiges Erstzulassungsdatum aus Feld B (z. B. „14.03.2015“).
    pub first_registration: String,
    /// Sachliche Hinweise zur Prüfung (z. B. ungewöhnliche FIN-Länge).
    pub warnings: Vec<String>,
}

/// Stand der Scanner-Einrichtung für die Einstellungen (ohne Schlüssel).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScannerStatus {
    pub api_key_configured: bool,
    pub endpoint: String,
}

/// Daten für die Anzeige des QR-Codes nach dem Start einer Handy-Sitzung.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanSessionInfo {
    pub session_id: String,
    pub url: String,
    pub qr_svg_data_url: String,
    pub expires_in_secs: u64,
}

/// Fortschritt einer laufenden Handy-Sitzung beim regelmäßigen Abfragen.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum ScanPollStatus {
    Waiting,
    Processing,
    Done { data: ExtractedRegistration },
    Failed { message: String },
    Expired,
    Cancelled,
}

struct ActiveSession {
    id: String,
    status: Arc<Mutex<ScanPollStatus>>,
    cancel: Arc<AtomicBool>,
}

/// Hält die aktuell laufende Handy-Sitzung (höchstens eine gleichzeitig).
#[derive(Default)]
pub struct ScannerState {
    active: Mutex<Option<ActiveSession>>,
}

impl ScannerState {
    /// Startet eine neue Handy-Sitzung und beendet eine eventuell noch laufende vorherige.
    pub async fn start_phone_scan(
        &self,
        api_key: Zeroizing<String>,
    ) -> Result<ScanSessionInfo, ApiError> {
        let upload_server = UploadServer::bind().await?;
        let api = ReqwestMistralApi::eu()?;
        let session_id = Uuid::new_v4().to_string();
        let info = ScanSessionInfo {
            session_id: session_id.clone(),
            url: upload_server.url.clone(),
            qr_svg_data_url: upload_server.qr_svg_data_url.clone(),
            expires_in_secs: SESSION_TIMEOUT.as_secs(),
        };

        let status = Arc::new(Mutex::new(ScanPollStatus::Waiting));
        let cancel = Arc::new(AtomicBool::new(false));

        {
            let mut guard = self
                .active
                .lock()
                .map_err(|_| ApiError::scanner("Der Scanner-Zustand ist nicht verfügbar."))?;
            if let Some(previous) = guard.take() {
                previous.cancel.store(true, Ordering::SeqCst);
            }
            *guard = Some(ActiveSession {
                id: session_id,
                status: Arc::clone(&status),
                cancel: Arc::clone(&cancel),
            });
        }

        tokio::spawn(async move {
            match upload_server.wait_for_upload(cancel, SESSION_TIMEOUT).await {
                WaitOutcome::Cancelled => set_status(&status, ScanPollStatus::Cancelled),
                WaitOutcome::Expired => set_status(&status, ScanPollStatus::Expired),
                WaitOutcome::Uploaded(photo) => {
                    set_status(&status, ScanPollStatus::Processing);
                    // Foto bleibt nur im RAM und wird beim Verlassen dieses Blocks verworfen.
                    let result = api
                        .extract_registration(&api_key, &photo.bytes, photo.mime)
                        .await;
                    drop(photo);
                    match result {
                        Ok(data) => set_status(&status, ScanPollStatus::Done { data }),
                        Err(err) => set_status(&status, ScanPollStatus::Failed { message: err.message }),
                    }
                }
            }
        });

        Ok(info)
    }

    pub fn poll(&self, session_id: &str) -> Result<ScanPollStatus, ApiError> {
        let guard = self
            .active
            .lock()
            .map_err(|_| ApiError::scanner("Der Scanner-Zustand ist nicht verfügbar."))?;
        let Some(session) = guard.as_ref() else {
            return Ok(ScanPollStatus::Cancelled);
        };
        if session.id != session_id {
            return Ok(ScanPollStatus::Cancelled);
        }
        let status = session
            .status
            .lock()
            .map_err(|_| ApiError::scanner("Der Scanner-Zustand ist nicht verfügbar."))?
            .clone();
        Ok(status)
    }

    pub fn cancel(&self, session_id: &str) -> Result<(), ApiError> {
        let mut guard = self
            .active
            .lock()
            .map_err(|_| ApiError::scanner("Der Scanner-Zustand ist nicht verfügbar."))?;
        if let Some(session) = guard.as_ref() {
            if session.id == session_id {
                session.cancel.store(true, Ordering::SeqCst);
                set_status(&session.status, ScanPollStatus::Cancelled);
                *guard = None;
            }
        }
        Ok(())
    }
}

fn set_status(slot: &Arc<Mutex<ScanPollStatus>>, next: ScanPollStatus) {
    if let Ok(mut guard) = slot.lock() {
        *guard = next;
    }
}

/// Liest den gespeicherten Mistral API-Key aus dem Schlüsselspeicher.
pub fn load_api_key(store: &dyn KeyStore) -> Result<Option<Zeroizing<String>>, ApiError> {
    Ok(store
        .read(API_KEY_ENTRY)?
        .filter(|value| !value.trim().is_empty()))
}

/// Prüft Syntax eines eingegebenen API-Keys vor dem Netzaufruf.
pub fn validate_api_key_input(raw: &str) -> Result<Zeroizing<String>, ApiError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(ApiError::validation(
            "apiKey",
            "Bitte einen Mistral API-Key eingeben.",
        ));
    }
    if trimmed.len() > 256 || trimmed.chars().any(char::is_whitespace) {
        return Err(ApiError::validation(
            "apiKey",
            "Der API-Key sieht ungültig aus (enthält Leerzeichen oder ist zu lang).",
        ));
    }
    Ok(Zeroizing::new(trimmed.to_string()))
}

pub fn save_api_key(store: &dyn KeyStore, api_key: &str) -> Result<(), ApiError> {
    store.write(API_KEY_ENTRY, api_key)
}

pub fn clear_api_key(store: &dyn KeyStore) -> Result<(), ApiError> {
    store.delete(API_KEY_ENTRY)
}

pub fn status_from_store(store: &dyn KeyStore) -> Result<ScannerStatus, ApiError> {
    Ok(ScannerStatus {
        api_key_configured: load_api_key(store)?.is_some(),
        endpoint: EU_BASE_URL.to_string(),
    })
}

/// Prüft eine vom PC ausgewählte Datei (Größe und Format) vor dem Senden an Mistral.
pub fn validate_file_bytes(bytes: &[u8]) -> Result<DocumentMime, ApiError> {
    if bytes.is_empty() {
        return Err(ApiError::scanner("Die ausgewählte Datei ist leer."));
    }
    if bytes.len() > MAX_FILE_BYTES {
        return Err(ApiError::scanner(
            "Die Datei ist zu groß (höchstens 10 MB).",
        ));
    }
    detect_document_mime(bytes).ok_or_else(|| {
        ApiError::scanner("Bitte ein JPEG-Bild, PNG-Bild oder eine PDF-Datei auswählen.")
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::keys::tests::MockKeyStore;

    #[test]
    fn speichert_und_entfernt_api_key_im_keystore() {
        let store = MockKeyStore::default();
        assert!(!status_from_store(&store).unwrap().api_key_configured);

        let key = validate_api_key_input("  mistral-key-123  ").unwrap();
        assert_eq!(&*key, "mistral-key-123");
        save_api_key(&store, &key).unwrap();
        assert!(status_from_store(&store).unwrap().api_key_configured);
        assert_eq!(load_api_key(&store).unwrap().unwrap().as_str(), "mistral-key-123");

        clear_api_key(&store).unwrap();
        assert!(!status_from_store(&store).unwrap().api_key_configured);
    }

    #[test]
    fn lehnt_ungueltige_api_keys_und_dateien_ab() {
        assert!(validate_api_key_input("   ").is_err());
        assert!(validate_api_key_input("key mit leerzeichen").is_err());

        assert!(validate_file_bytes(b"").is_err());
        assert!(validate_file_bytes(b"keine-bilddatei").is_err());
        assert!(validate_file_bytes(&vec![0xFF; MAX_FILE_BYTES + 1]).is_err());
        assert_eq!(
            validate_file_bytes(b"%PDF-1.7 test").unwrap(),
            DocumentMime::Pdf
        );
    }
}
