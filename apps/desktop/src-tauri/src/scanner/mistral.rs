//! Anbindung an die Mistral Document OCR API über den EU-Regionalendpunkt.
//!
//! Alle Aufrufe laufen ausschließlich aus Rust über HTTPS (`api.eu.mistral.ai`).
//! Das fotografierte Dokument bleibt nur für die Dauer der Anfrage im Arbeitsspeicher
//! und wird nie auf die Festplatte geschrieben.

use std::future::Future;
use std::time::Duration;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use reqwest::Client;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::error::ApiError;
use crate::invoice::model::MAX_LINE_CHARS;
use crate::invoice::store::clean_line;

use super::ExtractedRegistration;

/// Fester EU-Endpunkt von Mistral: Verarbeitung von Ein- und Ausgaben in der EU.
pub const EU_BASE_URL: &str = "https://api.eu.mistral.ai";
pub const OCR_MODEL: &str = "mistral-ocr-latest";

const PNG_SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];

/// Unterstützte Dateiformate für den Fahrzeugschein-Scan.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DocumentMime {
    Jpeg,
    Png,
    Pdf,
}

impl DocumentMime {
    pub fn as_str(self) -> &'static str {
        match self {
            DocumentMime::Jpeg => "image/jpeg",
            DocumentMime::Png => "image/png",
            DocumentMime::Pdf => "application/pdf",
        }
    }

    pub fn is_image(self) -> bool {
        matches!(self, DocumentMime::Jpeg | DocumentMime::Png)
    }
}

/// Erkennt das Dateiformat anhand der Magic-Bytes (unabhängig von Dateiendung oder Header).
pub fn detect_document_mime(bytes: &[u8]) -> Option<DocumentMime> {
    if bytes.starts_with(&[0xFF, 0xD8]) {
        Some(DocumentMime::Jpeg)
    } else if bytes.starts_with(&PNG_SIGNATURE) {
        Some(DocumentMime::Png)
    } else if bytes.starts_with(b"%PDF-") {
        Some(DocumentMime::Pdf)
    } else {
        None
    }
}

/// Naht für Tests: Produktiv läuft `ReqwestMistralApi`, Tests können einen Mock einsetzen.
pub trait MistralApi: Send + Sync {
    fn verify_key(&self, api_key: &str) -> impl Future<Output = Result<(), ApiError>> + Send;

    fn extract_registration(
        &self,
        api_key: &str,
        bytes: &[u8],
        mime: DocumentMime,
    ) -> impl Future<Output = Result<ExtractedRegistration, ApiError>> + Send;
}

pub struct ReqwestMistralApi {
    client: Client,
    base_url: String,
}

/// Stellt sicher, dass `rustls` einen Kryptoanbieter (`ring`) hat – wie bei Google Kalender.
fn ensure_tls_provider() {
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
}

impl ReqwestMistralApi {
    pub fn new(base_url: impl Into<String>) -> Result<Self, ApiError> {
        ensure_tls_provider();
        let client = Client::builder()
            .user_agent(concat!("Werkstatt-Motion/", env!("CARGO_PKG_VERSION")))
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(60))
            .build()
            .map_err(|_| {
                ApiError::scanner("Die Netzwerkverbindung zu Mistral konnte nicht gestartet werden.")
            })?;
        Ok(Self {
            client,
            base_url: base_url.into().trim_end_matches('/').to_string(),
        })
    }

    pub fn eu() -> Result<Self, ApiError> {
        Self::new(EU_BASE_URL)
    }
}

fn map_http_error(status: u16, for_key_check: bool) -> ApiError {
    match status {
        401 | 403 => ApiError::scanner(
            "Der Mistral API-Key wurde abgelehnt. Bitte in den Einstellungen prüfen.",
        ),
        429 => ApiError::scanner(
            "Bei Mistral wurde das Anfrage-Limit erreicht. Bitte kurz warten und erneut versuchen.",
        ),
        400 | 422 if !for_key_check => ApiError::scanner(
            "Das Dokument konnte von Mistral nicht gelesen werden. Bitte ein schärferes Foto aufnehmen.",
        ),
        500..=599 => ApiError::scanner(
            "Mistral ist gerade nicht erreichbar (Serverfehler). Bitte später erneut versuchen.",
        ),
        _ => ApiError::scanner(&format!(
            "Unerwartete Antwort von Mistral (HTTP {status}). Bitte erneut versuchen."
        )),
    }
}

fn build_ocr_payload(bytes: &[u8], mime: DocumentMime) -> Value {
    let data_uri = format!("data:{};base64,{}", mime.as_str(), BASE64.encode(bytes));
    let document = match mime {
        DocumentMime::Jpeg | DocumentMime::Png => json!({
            "type": "image_url",
            "image_url": data_uri,
        }),
        DocumentMime::Pdf => json!({
            "type": "document_url",
            "document_url": data_uri,
        }),
    };

    json!({
        "model": OCR_MODEL,
        "document": document,
        "include_image_base64": false,
        "document_annotation_prompt": "Du liest eine deutsche Zulassungsbescheinigung Teil I (Fahrzeugschein) aus. \
Extrahiere ausschließlich klar lesbare Angaben in die vorgesehenen Felder und lasse unlesbare oder fehlende Felder leer (\"\"). Rate nichts.\n\
Feldzuordnung:\n\
- customerName: Halter aus Feld C.1.1 (Nachname oder Firmenname) und C.1.2 (Vorname). Bei Privatpersonen als \"Vorname Nachname\" zusammensetzen; bei Firmen den vollständigen Firmennamen.\n\
- street: Straße und Hausnummer aus Feld C.1.3.\n\
- zip: 5-stellige Postleitzahl aus Feld C.1.3.\n\
- city: Ort aus Feld C.1.3.\n\
- vehicleName: Marke (Feld D.1) und Handelsbezeichnung/Modell (Feld D.3, sonst D.2) kurz und sauber kombiniert, z. B. \"VW Golf\" oder \"BMW 320d\".\n\
- licensePlate: Amtliches Kennzeichen aus Feld A, z. B. \"IN-WM 123\".\n\
- vin: Fahrzeug-Identifizierungsnummer (FIN) aus Feld E, genau 17 Zeichen ohne Leerzeichen (enthält nie die Buchstaben I, O oder Q – stattdessen 1 oder 0).\n\
- firstRegistration: Vollständiges Datum der Erstzulassung aus Feld B im Format TT.MM.JJJJ, z. B. \"14.03.2015\".",
        "document_annotation_format": {
            "type": "json_schema",
            "json_schema": {
                "name": "fahrzeugschein_extraktion",
                "strict": true,
                "schema": {
                    "type": "object",
                    "properties": {
                        "customerName": {
                            "type": "string",
                            "description": "Name oder Firma des Halters aus Feld C.1.1 und C.1.2 (Privatperson als Vorname Nachname)."
                        },
                        "street": {
                            "type": "string",
                            "description": "Straße und Hausnummer aus Feld C.1.3."
                        },
                        "zip": {
                            "type": "string",
                            "description": "Postleitzahl aus Feld C.1.3."
                        },
                        "city": {
                            "type": "string",
                            "description": "Ort aus Feld C.1.3."
                        },
                        "vehicleName": {
                            "type": "string",
                            "description": "Marke (D.1) und Modell/Handelsbezeichnung (D.3)."
                        },
                        "licensePlate": {
                            "type": "string",
                            "description": "Amtliches Kennzeichen aus Feld A."
                        },
                        "vin": {
                            "type": "string",
                            "description": "Fahrzeug-Identifizierungsnummer (FIN) aus Feld E."
                        },
                        "firstRegistration": {
                            "type": "string",
                            "description": "Vollständiges Erstzulassungsdatum aus Feld B als TT.MM.JJJJ."
                        }
                    },
                    "required": [
                        "customerName",
                        "street",
                        "zip",
                        "city",
                        "vehicleName",
                        "licensePlate",
                        "vin",
                        "firstRegistration"
                    ],
                    "additionalProperties": false
                }
            }
        }
    })
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct RawExtraction {
    customer_name: String,
    street: String,
    zip: String,
    city: String,
    vehicle_name: String,
    license_plate: String,
    vin: String,
    first_registration: String,
}

fn parse_ocr_response(body: &str) -> Result<ExtractedRegistration, ApiError> {
    let envelope: Value = serde_json::from_str(body).map_err(|_| {
        ApiError::scanner("Die Antwort von Mistral konnte nicht ausgewertet werden.")
    })?;

    let annotation = envelope.get("document_annotation").ok_or_else(|| {
        ApiError::scanner(
            "Mistral hat keine strukturierten Daten zurückgegeben. Bitte ein deutlicheres Foto aufnehmen.",
        )
    })?;

    let raw: RawExtraction = match annotation {
        Value::String(text) => serde_json::from_str(text).map_err(|_| {
            ApiError::scanner("Die ausgelesenen Felder hatten ein unerwartetes Format.")
        })?,
        Value::Object(_) => serde_json::from_value(annotation.clone()).map_err(|_| {
            ApiError::scanner("Die ausgelesenen Felder hatten ein unerwartetes Format.")
        })?,
        _ => {
            return Err(ApiError::scanner(
                "Mistral konnte keine Felder auf dem Fahrzeugschein erkennen.",
            ))
        }
    };

    Ok(normalize_extraction(raw))
}

/// Bereinigt die von der KI gelieferten Werte auf die Regeln der App und ergänzt
/// sachliche Prüfhinweise (z. B. bei auffälliger FIN).
fn normalize_extraction(raw: RawExtraction) -> ExtractedRegistration {
    let customer_name = clean_line(&raw.customer_name, MAX_LINE_CHARS);
    let street = clean_line(&raw.street, MAX_LINE_CHARS);
    let zip = clean_line(&raw.zip, 12);
    let city = clean_line(&raw.city, MAX_LINE_CHARS);
    let vehicle_name = clean_line(&raw.vehicle_name, MAX_LINE_CHARS);
    let license_plate = clean_line(&raw.license_plate, 20).to_uppercase();
    let vin: String = raw
        .vin
        .chars()
        .filter(|ch| !ch.is_whitespace() && *ch != '-')
        .flat_map(char::to_uppercase)
        .take(25)
        .collect();
    let first_registration = normalize_full_date(&raw.first_registration);

    let mut warnings = Vec::new();
    if !vin.is_empty() {
        let len = vin.chars().count();
        if len != 17 {
            warnings.push(format!(
                "Die FIN hat {len} statt 17 Zeichen – bitte im Fahrzeugschein (Feld E) prüfen."
            ));
        }
        if vin.chars().any(|ch| matches!(ch, 'I' | 'O' | 'Q')) {
            warnings.push(
                "Die FIN enthält I, O oder Q – im Fahrzeugschein stehen dort meist 1 oder 0."
                    .to_string(),
            );
        }
    }

    ExtractedRegistration {
        customer_name,
        street,
        zip,
        city,
        vehicle_name,
        license_plate,
        vin,
        first_registration,
        warnings,
    }
}

/// Normiert vollständige Datumsangaben einheitlich auf `TT.MM.JJJJ` (z. B. `14.03.2015`).
/// Erkennt `TT.MM.JJJJ`, `TT/MM/JJJJ`, `TT-MM-JJJJ` und `JJJJ-MM-TT`; andere Angaben
/// (z. B. falls im Dokument nur `MM/JJJJ` steht) bleiben bereinigt erhalten.
pub(crate) fn normalize_full_date(value: &str) -> String {
    let cleaned = clean_line(value, 20);
    if cleaned.is_empty() {
        return String::new();
    }

    // ISO-Format: YYYY-MM-DD -> DD.MM.YYYY
    let dash_parts: Vec<&str> = cleaned.split('-').collect();
    if dash_parts.len() == 3
        && dash_parts[0].len() == 4
        && dash_parts.iter().all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()))
    {
        if let (Ok(year), Ok(month), Ok(day)) = (
            dash_parts[0].parse::<u32>(),
            dash_parts[1].parse::<u32>(),
            dash_parts[2].parse::<u32>(),
        ) {
            if (1..=31).contains(&day) && (1..=12).contains(&month) && (1900..=2100).contains(&year)
            {
                return format!("{day:02}.{month:02}.{year:04}");
            }
        }
    }

    // Deutsches oder Schrägstrich-Format: D.M.YYYY, DD.MM.YYYY, DD/MM/YYYY, DD-MM-YYYY
    for sep in ['.', '/', '-'] {
        let parts: Vec<&str> = cleaned.split(sep).collect();
        if parts.len() == 3
            && parts[2].len() == 4
            && parts.iter().all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()))
        {
            if let (Ok(day), Ok(month), Ok(year)) = (
                parts[0].parse::<u32>(),
                parts[1].parse::<u32>(),
                parts[2].parse::<u32>(),
            ) {
                if (1..=31).contains(&day)
                    && (1..=12).contains(&month)
                    && (1900..=2100).contains(&year)
                {
                    return format!("{day:02}.{month:02}.{year:04}");
                }
            }
        }
    }

    cleaned.chars().take(12).collect()
}

impl MistralApi for ReqwestMistralApi {
    async fn verify_key(&self, api_key: &str) -> Result<(), ApiError> {
        let url = format!("{}/v1/models", self.base_url);
        let response = self
            .client
            .get(&url)
            .bearer_auth(api_key)
            .send()
            .await
            .map_err(|_| {
                ApiError::scanner(
                    "Keine Verbindung zu Mistral (api.eu.mistral.ai). Bitte Internetverbindung prüfen.",
                )
            })?;
        if response.status().is_success() {
            Ok(())
        } else {
            Err(map_http_error(response.status().as_u16(), true))
        }
    }

    async fn extract_registration(
        &self,
        api_key: &str,
        bytes: &[u8],
        mime: DocumentMime,
    ) -> Result<ExtractedRegistration, ApiError> {
        let url = format!("{}/v1/ocr", self.base_url);
        let payload = build_ocr_payload(bytes, mime);
        let response = self
            .client
            .post(&url)
            .bearer_auth(api_key)
            .json(&payload)
            .send()
            .await
            .map_err(|_| {
                ApiError::scanner(
                    "Keine Verbindung zu Mistral (api.eu.mistral.ai). Bitte Internetverbindung prüfen.",
                )
            })?;
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        if !status.is_success() {
            return Err(map_http_error(status.as_u16(), false));
        }
        parse_ocr_response(&body)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    async fn start_mock_server(
        status_line: &'static str,
        response_body: String,
    ) -> (String, tokio::task::JoinHandle<String>) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buf = Vec::new();
            let mut chunk = [0u8; 4096];
            let mut content_length: usize = 0;
            let mut header_end: Option<usize> = None;
            loop {
                let n = socket.read(&mut chunk).await.unwrap();
                if n == 0 {
                    break;
                }
                buf.extend_from_slice(&chunk[..n]);
                if header_end.is_none() {
                    if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                        let end = pos + 4;
                        header_end = Some(end);
                        let headers = String::from_utf8_lossy(&buf[..pos]);
                        for line in headers.lines() {
                            if let Some((k, v)) = line.split_once(':') {
                                if k.trim().eq_ignore_ascii_case("content-length") {
                                    content_length = v.trim().parse().unwrap_or(0);
                                }
                            }
                        }
                    }
                }
                if let Some(end) = header_end {
                    if buf.len() >= end + content_length {
                        break;
                    }
                }
            }
            let reply = format!(
                "HTTP/1.1 {status_line}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{response_body}",
                response_body.len()
            );
            socket.write_all(reply.as_bytes()).await.unwrap();
            String::from_utf8_lossy(&buf).to_string()
        });
        (format!("http://{addr}"), handle)
    }

    #[test]
    fn erkennt_dateiformate_anhand_magic_bytes() {
        assert_eq!(detect_document_mime(&[0xFF, 0xD8, 0xFF, 0xE0]), Some(DocumentMime::Jpeg));
        assert_eq!(detect_document_mime(&PNG_SIGNATURE), Some(DocumentMime::Png));
        assert_eq!(detect_document_mime(b"%PDF-1.7\n"), Some(DocumentMime::Pdf));
        assert_eq!(detect_document_mime(b"GIF89a"), None);
        assert_eq!(detect_document_mime(b""), None);
    }

    #[test]
    fn normalisiert_vollstaendiges_datum_und_prueft_fin() {
        assert_eq!(normalize_full_date("2015-03-14"), "14.03.2015");
        assert_eq!(normalize_full_date("4.3.2015"), "04.03.2015");
        assert_eq!(normalize_full_date("14/03/2015"), "14.03.2015");
        assert_eq!(normalize_full_date("14.03.2015"), "14.03.2015");
        assert_eq!(normalize_full_date("03/2015"), "03/2015");

        let ok = normalize_extraction(RawExtraction {
            customer_name: "  Max   Mustermann ".to_string(),
            street: "Hauptstr. 12".to_string(),
            zip: "85049".to_string(),
            city: "Ingolstadt".to_string(),
            vehicle_name: "VW Golf".to_string(),
            license_plate: "in-wm 123".to_string(),
            vin: "wvw zzz auz fw123456".to_string(),
            first_registration: "2015-03-14".to_string(),
        });
        assert_eq!(ok.customer_name, "Max Mustermann");
        assert_eq!(ok.license_plate, "IN-WM 123");
        assert_eq!(ok.vin, "WVWZZZAUZFW123456");
        assert_eq!(ok.first_registration, "14.03.2015");
        assert!(ok.warnings.is_empty());

        let suspect = normalize_extraction(RawExtraction {
            vin: "WVWZZZ0OZ12345".to_string(),
            ..Default::default()
        });
        assert_eq!(suspect.warnings.len(), 2);
    }

    fn block_on<F: std::future::Future>(future: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(future)
    }

    #[test]
    fn sendet_korrekte_ocr_anfrage_und_parst_ergebnis() {
        block_on(async {
            let annotation = json!({
                "customerName": "Anna Beispiel",
                "street": "Werkstattweg 7",
                "zip": "85049",
                "city": "Ingolstadt",
                "vehicleName": "Audi A4",
                "licensePlate": "IN-AB 42",
                "vin": "WAUZZZ8K9EA012345",
                "firstRegistration": "07.11.2014"
            });
            let body = json!({
                "model": "mistral-ocr-latest",
                "pages": [],
                "document_annotation": annotation.to_string(),
            })
            .to_string();

            let (base_url, server) = start_mock_server("200 OK", body).await;
            let api = ReqwestMistralApi::new(base_url).unwrap();
            let extracted = api
                .extract_registration("test-secret-key", &[0xFF, 0xD8, 0xFF, 0xD9], DocumentMime::Jpeg)
                .await
                .unwrap();

            let raw_request = server.await.unwrap();
            assert!(raw_request.starts_with("POST /v1/ocr HTTP/1.1"));
            assert!(raw_request.to_ascii_lowercase().contains("authorization: bearer test-secret-key"));
            assert!(raw_request.contains("mistral-ocr-latest"));
            assert!(raw_request.contains("data:image/jpeg;base64,"));
            assert!(raw_request.contains("document_annotation_format"));

            assert_eq!(extracted.customer_name, "Anna Beispiel");
            assert_eq!(extracted.street, "Werkstattweg 7");
            assert_eq!(extracted.zip, "85049");
            assert_eq!(extracted.city, "Ingolstadt");
            assert_eq!(extracted.vehicle_name, "Audi A4");
            assert_eq!(extracted.license_plate, "IN-AB 42");
            assert_eq!(extracted.vin, "WAUZZZ8K9EA012345");
            assert_eq!(extracted.first_registration, "07.11.2014");
            assert!(extracted.warnings.is_empty());
        });
    }

    #[test]
    fn lehnt_ungueltigen_key_mit_klarer_meldung_ab() {
        block_on(async {
            let (base_url, _server) = start_mock_server("401 Unauthorized", "{}".to_string()).await;
            let api = ReqwestMistralApi::new(base_url).unwrap();
            let err = api.verify_key("falsch").await.unwrap_err();
            assert!(err.message.contains("abgelehnt"), "{}", err.message);
        });
    }

    #[test]
    fn meldet_rate_limit_und_serverfehler_verstaendlich() {
        block_on(async {
            let (base_url, _server) = start_mock_server("429 Too Many Requests", "{}".to_string()).await;
            let api = ReqwestMistralApi::new(base_url).unwrap();
            let err = api
                .extract_registration("key", b"%PDF-1.7", DocumentMime::Pdf)
                .await
                .unwrap_err();
            assert!(err.message.contains("Limit"), "{}", err.message);
        });
    }
}
