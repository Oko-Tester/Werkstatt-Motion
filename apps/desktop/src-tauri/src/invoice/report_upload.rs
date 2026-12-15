//! Temporärer lokaler WLAN-Server für den Mehrfach-Foto-Upload vom Handy in
//! die Foto-Anlage eines Fahrzeugberichts.
//!
//! Der Nutzer scannt den QR-Code, nimmt am Smartphone beliebig viele Fotos auf
//! (oder wählt sie aus der Galerie), versieht sie optional mit Bildunterschriften
//! und überträgt alle Fotos auf einmal an den PC. Der Server schließt sich danach
//! sofort wieder (oder nach Abbruch / Ablauf).

use std::net::IpAddr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use serde::Serialize;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use uuid::Uuid;

use crate::crypto;
use crate::error::ApiError;
use crate::scanner::server::{detect_lan_ip, render_qr_svg_data_url};

use super::image::{self, MAX_PHOTO_BYTES};
use super::reports::{MAX_PHOTO_CAPTION_CHARS, MAX_REPORT_PHOTOS};
use super::store::clean_line;

const MOBILE_PHOTOS_HTML: &str = include_str!("mobile_photos.html");

const MAX_HEADER_BYTES: usize = 16 * 1024;
const HEADER_TIMEOUT: Duration = Duration::from_secs(10);
const BODY_TIMEOUT: Duration = Duration::from_secs(30);
const POLL_INTERVAL: Duration = Duration::from_millis(200);
/// 10 Minuten Zeit zum Fotografieren am Fahrzeug.
pub const PHOTO_SESSION_TIMEOUT: Duration = Duration::from_secs(600);

/// Ein vom Handy empfangenes, bereits validiertes Foto in der Warteschlange.
#[derive(Debug, Clone)]
pub struct PendingReportPhoto {
    pub caption: String,
    pub bytes: Vec<u8>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PhotoSessionPhase {
    Waiting,
    Done,
    Expired,
    Cancelled,
}

/// Infos zum Start einer Handy-Foto-Sitzung (QR-Code + lokale Adresse).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportPhotoSessionInfo {
    pub session_id: String,
    pub qr_svg_data_url: String,
    pub url: String,
    pub expires_in_secs: u64,
}

/// Laufender Status beim Polling durch das Frontend.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportPhotoPollStatus {
    pub state: PhotoSessionPhase,
    /// Wie viele Fotos insgesamt in dieser Sitzung empfangen wurden.
    pub received_count: usize,
    /// Wie viele Fotos bei diesem Abruf neu in die Datenbank übernommen wurden.
    pub newly_added: usize,
    pub error: Option<String>,
}

struct SessionShared {
    report_id: String,
    phase: PhotoSessionPhase,
    received_count: usize,
    pending: Vec<PendingReportPhoto>,
    error: Option<String>,
}

struct ActiveSession {
    id: String,
    cancel: Arc<AtomicBool>,
    shared: Arc<Mutex<SessionShared>>,
}

/// Hält höchstens eine laufende Handy-Foto-Sitzung im App-Zustand.
#[derive(Default)]
pub struct ReportPhotoUploadState {
    active: Mutex<Option<ActiveSession>>,
}

impl ReportPhotoUploadState {
    /// Startet eine neue lokale WLAN-Sitzung für diesen Bericht und schließt ggf. eine alte.
    pub async fn start_session(&self, report_id: String) -> Result<ReportPhotoSessionInfo, ApiError> {
        let lan_ip = detect_lan_ip()?;
        self.start_session_on(report_id, "0.0.0.0", lan_ip, PHOTO_SESSION_TIMEOUT)
            .await
    }

    pub(crate) async fn start_session_on(
        &self,
        report_id: String,
        bind_host: &str,
        advertised_ip: IpAddr,
        timeout: Duration,
    ) -> Result<ReportPhotoSessionInfo, ApiError> {
        let listener = TcpListener::bind((bind_host, 0)).await.map_err(|_| {
            ApiError::invoice(
                "Der lokale Empfang für das Handy konnte nicht gestartet werden. Bitte Firewall-Einstellungen prüfen.",
            )
        })?;
        let port = listener
            .local_addr()
            .map_err(|_| ApiError::invoice("Der lokale Netzwerkport konnte nicht bestimmt werden."))?
            .port();
        let token = URL_SAFE_NO_PAD.encode(crypto::random_bytes(32));
        let url = format!("http://{advertised_ip}:{port}/p/{token}");
        let qr_svg_data_url = render_qr_svg_data_url(&url)?;

        let session_id = Uuid::new_v4().to_string();
        let cancel = Arc::new(AtomicBool::new(false));
        let shared = Arc::new(Mutex::new(SessionShared {
            report_id,
            phase: PhotoSessionPhase::Waiting,
            received_count: 0,
            pending: Vec::new(),
            error: None,
        }));

        {
            let mut guard = self
                .active
                .lock()
                .map_err(|_| ApiError::invoice("Foto-Sitzung konnte nicht gestartet werden"))?;
            if let Some(previous) = guard.take() {
                previous.cancel.store(true, Ordering::SeqCst);
            }
            *guard = Some(ActiveSession {
                id: session_id.clone(),
                cancel: Arc::clone(&cancel),
                shared: Arc::clone(&shared),
            });
        }

        tokio::spawn(run_server(listener, token, cancel, shared, timeout));

        Ok(ReportPhotoSessionInfo {
            session_id,
            qr_svg_data_url,
            url,
            expires_in_secs: timeout.as_secs(),
        })
    }

    /// Entnimmt alle seit dem letzten Abruf empfangenen Fotos samt Sitzungsstatus.
    pub fn drain_pending(
        &self,
        session_id: &str,
    ) -> Result<(String, PhotoSessionPhase, usize, Vec<PendingReportPhoto>, Option<String>), ApiError>
    {
        let active_shared = {
            let guard = self
                .active
                .lock()
                .map_err(|_| ApiError::invoice("Foto-Sitzung konnte nicht gelesen werden"))?;
            match guard.as_ref() {
                Some(session) if session.id == session_id => Arc::clone(&session.shared),
                _ => {
                    return Ok((
                        String::new(),
                        PhotoSessionPhase::Cancelled,
                        0,
                        Vec::new(),
                        None,
                    ));
                }
            }
        };
        let mut shared = active_shared
            .lock()
            .map_err(|_| ApiError::invoice("Foto-Sitzung konnte nicht gelesen werden"))?;
        let drained = std::mem::take(&mut shared.pending);
        Ok((
            shared.report_id.clone(),
            shared.phase,
            shared.received_count,
            drained,
            shared.error.clone(),
        ))
    }

    /// Beendet die Sitzung und liefert eventuell noch ausstehende Fotos zurück, damit nichts verloren geht.
    pub fn stop_session(
        &self,
        session_id: Option<&str>,
    ) -> Result<Option<(String, Vec<PendingReportPhoto>)>, ApiError> {
        let removed = {
            let mut guard = self
                .active
                .lock()
                .map_err(|_| ApiError::invoice("Foto-Sitzung konnte nicht beendet werden"))?;
            let matches = match (guard.as_ref(), session_id) {
                (Some(session), Some(wanted)) => session.id == wanted,
                (Some(_), None) => true,
                (None, _) => false,
            };
            if matches {
                guard.take()
            } else {
                None
            }
        };
        let Some(session) = removed else {
            return Ok(None);
        };
        session.cancel.store(true, Ordering::SeqCst);
        let mut shared = session
            .shared
            .lock()
            .map_err(|_| ApiError::invoice("Foto-Sitzung konnte nicht beendet werden"))?;
        if shared.phase == PhotoSessionPhase::Waiting {
            shared.phase = PhotoSessionPhase::Cancelled;
        }
        let drained = std::mem::take(&mut shared.pending);
        Ok(Some((shared.report_id.clone(), drained)))
    }
}

async fn run_server(
    listener: TcpListener,
    token: String,
    cancel: Arc<AtomicBool>,
    shared: Arc<Mutex<SessionShared>>,
    timeout: Duration,
) {
    let deadline = Instant::now() + timeout;
    loop {
        if cancel.load(Ordering::SeqCst) {
            if let Ok(mut state) = shared.lock() {
                if state.phase == PhotoSessionPhase::Waiting {
                    state.phase = PhotoSessionPhase::Cancelled;
                }
            }
            return;
        }
        let now = Instant::now();
        if now >= deadline {
            if let Ok(mut state) = shared.lock() {
                if state.phase == PhotoSessionPhase::Waiting {
                    state.phase = PhotoSessionPhase::Expired;
                }
            }
            return;
        }
        let step = POLL_INTERVAL.min(deadline - now);
        match tokio::time::timeout(step, listener.accept()).await {
            Ok(Ok((stream, _))) => {
                let finished = handle_connection(stream, &token, &shared).await;
                if finished {
                    if let Ok(mut state) = shared.lock() {
                        state.phase = PhotoSessionPhase::Done;
                    }
                    return;
                }
            }
            Ok(Err(_)) | Err(_) => continue,
        }
    }
}

fn constant_time_eq(left: &str, right: &str) -> bool {
    let a = left.as_bytes();
    let b = right.as_bytes();
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

enum Route {
    Page,
    Photo,
    Finish,
    NotFound,
}

fn match_route(method: &str, raw_path: &str, expected_token: &str) -> Route {
    let path = raw_path.split('?').next().unwrap_or(raw_path);
    let Some(rest) = path.strip_prefix("/p/") else {
        return Route::NotFound;
    };
    if method == "GET" {
        let trimmed = rest.trim_end_matches('/');
        if constant_time_eq(trimmed, expected_token) {
            return Route::Page;
        }
    } else if method == "POST" {
        if let Some(token_part) = rest.strip_suffix("/photo") {
            if constant_time_eq(token_part, expected_token) {
                return Route::Photo;
            }
        } else if let Some(token_part) = rest.strip_suffix("/finish") {
            if constant_time_eq(token_part, expected_token) {
                return Route::Finish;
            }
        }
    }
    Route::NotFound
}

async fn write_response(
    stream: &mut TcpStream,
    status: &str,
    content_type: &str,
    body: &[u8],
) {
    let header = format!(
        "HTTP/1.1 {status}\r\n\
         Content-Type: {content_type}\r\n\
         Content-Length: {}\r\n\
         Cache-Control: no-store\r\n\
         X-Content-Type-Options: nosniff\r\n\
         Connection: close\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(header.as_bytes()).await;
    let _ = stream.write_all(body).await;
    let _ = stream.shutdown().await;
}

/// Dekodiert einen URL-kodierten UTF-8-Header (`encodeURIComponent` aus dem Browser).
fn percent_decode(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hi = (bytes[i + 1] as char).to_digit(16);
            let lo = (bytes[i + 2] as char).to_digit(16);
            if let (Some(h), Some(l)) = (hi, lo) {
                out.push(((h << 4) | l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Bearbeitet eine HTTP-Verbindung. Gibt `true` zurück, wenn `/finish` aufgerufen wurde.
async fn handle_connection(
    mut stream: TcpStream,
    expected_token: &str,
    shared: &Arc<Mutex<SessionShared>>,
) -> bool {
    let mut buffer = Vec::with_capacity(2048);
    let mut chunk = [0u8; 2048];
    let Some(header_end) = tokio::time::timeout(HEADER_TIMEOUT, async {
        loop {
            let n = stream.read(&mut chunk).await.ok()?;
            if n == 0 {
                return None;
            }
            buffer.extend_from_slice(&chunk[..n]);
            if let Some(pos) = buffer.windows(4).position(|w| w == b"\r\n\r\n") {
                return Some(pos + 4);
            }
            if buffer.len() > MAX_HEADER_BYTES {
                return None;
            }
        }
    })
    .await
    .ok()
    .flatten() else {
        return false;
    };

    let header_text = String::from_utf8_lossy(&buffer[..header_end - 4]);
    let mut lines = header_text.lines();
    let Some(request_line) = lines.next() else {
        return false;
    };
    let mut parts = request_line.split_whitespace();
    let (Some(method), Some(raw_path)) = (parts.next(), parts.next()) else {
        return false;
    };

    let mut content_length: Option<usize> = None;
    let mut expect_continue = false;
    let mut raw_caption = String::new();
    for line in lines {
        if let Some((name, value)) = line.split_once(':') {
            let name = name.trim();
            let value = value.trim();
            if name.eq_ignore_ascii_case("content-length") {
                content_length = value.parse::<usize>().ok();
            } else if name.eq_ignore_ascii_case("expect")
                && value.eq_ignore_ascii_case("100-continue")
            {
                expect_continue = true;
            } else if name.eq_ignore_ascii_case("x-photo-caption") {
                raw_caption = value.to_string();
            }
        }
    }

    match match_route(method, raw_path, expected_token) {
        Route::Page => {
            write_response(
                &mut stream,
                "200 OK",
                "text/html; charset=utf-8",
                MOBILE_PHOTOS_HTML.as_bytes(),
            )
            .await;
            false
        }
        Route::Finish => {
            write_response(&mut stream, "200 OK", "text/plain; charset=utf-8", b"OK").await;
            true
        }
        Route::NotFound => {
            write_response(
                &mut stream,
                "404 Not Found",
                "text/plain; charset=utf-8",
                b"Nicht gefunden",
            )
            .await;
            false
        }
        Route::Photo => {
            let Some(length) = content_length else {
                write_response(
                    &mut stream,
                    "411 Length Required",
                    "text/plain; charset=utf-8",
                    "Bildgröße fehlt.".as_bytes(),
                )
                .await;
                return false;
            };
            if length == 0 {
                write_response(
                    &mut stream,
                    "400 Bad Request",
                    "text/plain; charset=utf-8",
                    "Das Bild ist leer.".as_bytes(),
                )
                .await;
                return false;
            }
            if length > MAX_PHOTO_BYTES {
                write_response(
                    &mut stream,
                    "413 Payload Too Large",
                    "text/plain; charset=utf-8",
                    "Das Bild ist zu groß (höchstens 5 MB).".as_bytes(),
                )
                .await;
                return false;
            }
            if expect_continue {
                let _ = stream.write_all(b"HTTP/1.1 100 Continue\r\n\r\n").await;
            }

            let mut body = Vec::with_capacity(length);
            let already = &buffer[header_end..];
            body.extend_from_slice(&already[..already.len().min(length)]);
            if body.len() < length {
                let remaining = length - body.len();
                let start = body.len();
                body.resize(length, 0);
                let read_ok = tokio::time::timeout(
                    BODY_TIMEOUT,
                    stream.read_exact(&mut body[start..start + remaining]),
                )
                .await;
                if !matches!(read_ok, Ok(Ok(_))) {
                    write_response(
                        &mut stream,
                        "408 Request Timeout",
                        "text/plain; charset=utf-8",
                        "Übertragung abgebrochen. Bitte erneut versuchen.".as_bytes(),
                    )
                    .await;
                    return false;
                }
            }

            if let Err(err) = image::inspect_photo(&body) {
                write_response(
                    &mut stream,
                    "400 Bad Request",
                    "text/plain; charset=utf-8",
                    err.message.as_bytes(),
                )
                .await;
                return false;
            }

            let caption = clean_line(&percent_decode(&raw_caption), MAX_PHOTO_CAPTION_CHARS);
            let accepted = if let Ok(mut state) = shared.lock() {
                if state.received_count >= MAX_REPORT_PHOTOS {
                    false
                } else {
                    state.received_count += 1;
                    state.pending.push(PendingReportPhoto {
                        caption,
                        bytes: body,
                    });
                    true
                }
            } else {
                false
            };

            if !accepted {
                write_response(
                    &mut stream,
                    "400 Bad Request",
                    "text/plain; charset=utf-8",
                    format!("Höchstens {MAX_REPORT_PHOTOS} Fotos pro Sitzung.").as_bytes(),
                )
                .await;
                return false;
            }

            write_response(&mut stream, "200 OK", "text/plain; charset=utf-8", b"OK").await;
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::invoice::image::tests::sample_png;
    use std::net::Ipv4Addr;

    #[test]
    fn empfaengt_mehrere_fotos_mit_bildunterschrift_und_beendet_nach_finish() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
        let state = ReportPhotoUploadState::default();
        let info = state
            .start_session_on(
                "rep-1".to_string(),
                "127.0.0.1",
                IpAddr::V4(Ipv4Addr::LOCALHOST),
                Duration::from_secs(10),
            )
            .await
            .unwrap();
        assert!(info.qr_svg_data_url.starts_with("data:image/svg+xml;base64,"));

        // 1. Mobile Seite abrufen.
        let addr = info
            .url
            .strip_prefix("http://")
            .unwrap()
            .split('/')
            .next()
            .unwrap();
        let path = &info.url["http://".len() + addr.len()..];

        let mut stream = TcpStream::connect(addr).await.unwrap();
        let req = format!("GET {path} HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\n\r\n");
        stream.write_all(req.as_bytes()).await.unwrap();
        let mut resp = Vec::new();
        stream.read_to_end(&mut resp).await.unwrap();
        let resp_text = String::from_utf8_lossy(&resp);
        assert!(resp_text.starts_with("HTTP/1.1 200 OK"));
        assert!(resp_text.contains("Fotos für Fahrzeugbericht"));

        // 2. Zwei Fotos nacheinander mit Bildunterschriften senden.
        let png = sample_png(320, 240);
        for caption in ["Tacho%20128.400%20km", "Zylinderkopf%20%C3%96l"] {
            let mut stream = TcpStream::connect(addr).await.unwrap();
            let req = format!(
                "POST {path}/photo HTTP/1.1\r\n\
                 Host: {addr}\r\n\
                 Content-Length: {}\r\n\
                 X-Photo-Caption: {caption}\r\n\
                 Connection: close\r\n\r\n",
                png.len()
            );
            stream.write_all(req.as_bytes()).await.unwrap();
            stream.write_all(&png).await.unwrap();
            let mut resp = Vec::new();
            stream.read_to_end(&mut resp).await.unwrap();
            assert!(String::from_utf8_lossy(&resp).starts_with("HTTP/1.1 200 OK"));
        }

        // 3. Finish senden.
        let mut stream = TcpStream::connect(addr).await.unwrap();
        let req = format!("POST {path}/finish HTTP/1.1\r\nHost: {addr}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        stream.write_all(req.as_bytes()).await.unwrap();
        let mut resp = Vec::new();
        stream.read_to_end(&mut resp).await.unwrap();
        assert!(String::from_utf8_lossy(&resp).starts_with("HTTP/1.1 200 OK"));

        // Kurz warten, bis der Server-Task den Status auf Done setzt.
        tokio::time::sleep(Duration::from_millis(50)).await;

        let (report_id, phase, count, pending, err) = state.drain_pending(&info.session_id).unwrap();
        assert_eq!(report_id, "rep-1");
        assert_eq!(phase, PhotoSessionPhase::Done);
        assert_eq!(count, 2);
        assert!(err.is_none());
        assert_eq!(pending.len(), 2);
        assert_eq!(pending[0].caption, "Tacho 128.400 km");
        assert_eq!(pending[1].caption, "Zylinderkopf Öl");
        });
    }
}
