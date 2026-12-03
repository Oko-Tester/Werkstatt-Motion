//! Temporärer lokaler WLAN-Server für den Handy-Upload.
//!
//! Die App öffnet für genau eine Scan-Sitzung einen freien Port im lokalen Netzwerk
//! und erzeugt einen QR-Code mit einmaligem 256-Bit-Token. Sobald ein gültiges
//! Foto hochgeladen wurde, der Nutzer abbricht oder fünf Minuten vergehen, schließt
//! sich der Server sofort wieder.

use std::fmt::Write as _;
use std::net::{IpAddr, UdpSocket};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use base64::engine::general_purpose::{STANDARD as BASE64, URL_SAFE_NO_PAD};
use base64::Engine;
use qrcodegen::{QrCode, QrCodeEcc};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

use crate::crypto;
use crate::error::ApiError;

use super::mistral::{detect_document_mime, DocumentMime};

/// Eingebettete Kamera-Webseite für das Smartphone (null externe Abhängigkeiten).
const MOBILE_HTML: &str = include_str!("mobile.html");

/// Maximale Größe eines vom Handy gesendeten Bildes (8 MB).
pub const MAX_UPLOAD_BYTES: usize = 8 * 1024 * 1024;
const MAX_HEADER_BYTES: usize = 16 * 1024;
const HEADER_TIMEOUT: Duration = Duration::from_secs(10);
const BODY_TIMEOUT: Duration = Duration::from_secs(30);
const POLL_INTERVAL: Duration = Duration::from_millis(200);

/// So lange bleibt ein QR-Code gültig, bevor die Sitzung automatisch schließt.
pub const SESSION_TIMEOUT: Duration = Duration::from_secs(300);

/// Empfangenes Bild vom Smartphone (noch ungeprüft durch die KI, aber Magic-Bytes validiert).
pub struct UploadedPhoto {
    pub bytes: Vec<u8>,
    pub mime: DocumentMime,
}

/// Ergebnis des Wartens auf den Handy-Upload.
pub enum WaitOutcome {
    Uploaded(UploadedPhoto),
    Cancelled,
    Expired,
}

/// Laufender Listener samt Token und fertiger Adresse für den QR-Code.
pub struct UploadServer {
    pub listener: TcpListener,
    pub token: String,
    pub url: String,
    pub qr_svg_data_url: String,
}

impl UploadServer {
    /// Bindet auf allen Schnittstellen (`0.0.0.0:0`) und baut die lokale WLAN-Adresse
    /// samt QR-Code als SVG-Data-URL.
    pub async fn bind() -> Result<Self, ApiError> {
        let lan_ip = detect_lan_ip()?;
        Self::bind_on("0.0.0.0", lan_ip).await
    }

    pub(crate) async fn bind_on(bind_host: &str, advertised_ip: IpAddr) -> Result<Self, ApiError> {
        let listener = TcpListener::bind((bind_host, 0)).await.map_err(|_| {
            ApiError::scanner(
                "Der lokale Empfang für das Handy konnte nicht gestartet werden. Bitte Firewall-Einstellungen prüfen.",
            )
        })?;
        let port = listener
            .local_addr()
            .map_err(|_| ApiError::scanner("Der lokale Netzwerkport konnte nicht bestimmt werden."))?
            .port();
        let token = URL_SAFE_NO_PAD.encode(crypto::random_bytes(32));
        let url = format!("http://{advertised_ip}:{port}/s/{token}");
        let qr_svg_data_url = render_qr_svg_data_url(&url)?;
        Ok(Self {
            listener,
            token,
            url,
            qr_svg_data_url,
        })
    }

    /// Wartet auf genau einen gültigen Bild-Upload oder endet bei Abbruch / Zeitablauf.
    pub async fn wait_for_upload(
        self,
        cancel: Arc<AtomicBool>,
        timeout: Duration,
    ) -> WaitOutcome {
        let deadline = Instant::now() + timeout;

        loop {
            if cancel.load(Ordering::SeqCst) {
                return WaitOutcome::Cancelled;
            }
            let now = Instant::now();
            if now >= deadline {
                return WaitOutcome::Expired;
            }
            let step = POLL_INTERVAL.min(deadline - now);
            match tokio::time::timeout(step, self.listener.accept()).await {
                Ok(Ok((stream, _))) => {
                    if let Some(photo) = handle_connection(stream, &self.token).await {
                        return WaitOutcome::Uploaded(photo);
                    }
                }
                Ok(Err(_)) | Err(_) => continue,
            }
        }
    }
}

/// Ermittelt die aktive lokale IPv4-Adresse über die Routing-Tabelle des Betriebssystems.
/// `UdpSocket::connect` sendet dabei keine Pakete ins Netz.
pub fn detect_lan_ip() -> Result<IpAddr, ApiError> {
    for target in ["1.1.1.1:80", "192.168.0.1:80", "10.0.0.1:80"] {
        if let Ok(socket) = UdpSocket::bind("0.0.0.0:0") {
            if socket.connect(target).is_ok() {
                if let Ok(local) = socket.local_addr() {
                    let ip = local.ip();
                    if ip.is_ipv4() && !ip.is_loopback() && !ip.is_unspecified() {
                        return Ok(ip);
                    }
                }
            }
        }
    }
    Err(ApiError::scanner(
        "Keine lokale WLAN- oder Netzwerkadresse gefunden. Bitte prüfe die Netzwerkverbindung oder wähle eine Datei vom PC.",
    ))
}

/// Zeichnet eine Textadresse als kompaktes SVG mit weißer Ruhezone (`data:image/svg+xml;base64,...`).
pub fn render_qr_svg_data_url(text: &str) -> Result<String, ApiError> {
    let code = QrCode::encode_text(text, QrCodeEcc::Medium)
        .map_err(|_| ApiError::scanner("Der QR-Code konnte nicht erzeugt werden."))?;
    let size = usize::try_from(code.size())
        .map_err(|_| ApiError::scanner("Der QR-Code konnte nicht erzeugt werden."))?;
    let border = 4usize;
    let total = size + border * 2;

    let mut path = String::new();
    for y in 0..size {
        for x in 0..size {
            if code.get_module(x as i32, y as i32) {
                let _ = write!(path, "M{},{}h1v1h-1z", x + border, y + border);
            }
        }
    }

    let svg = format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 {total} {total}\" shape-rendering=\"crispEdges\">\
         <rect width=\"{total}\" height=\"{total}\" fill=\"#ffffff\"/>\
         <path d=\"{path}\" fill=\"#000000\"/>\
         </svg>"
    );
    Ok(format!("data:image/svg+xml;base64,{}", BASE64.encode(svg.as_bytes())))
}

/// Vergleich in konstanter Zeit für das Sitzungs-Token.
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
    Upload,
    NotFound,
}

fn match_route(method: &str, raw_path: &str, expected_token: &str) -> Route {
    let path = raw_path.split('?').next().unwrap_or(raw_path);
    let Some(rest) = path.strip_prefix("/s/") else {
        return Route::NotFound;
    };
    if method == "GET" {
        let trimmed = rest.trim_end_matches('/');
        if constant_time_eq(trimmed, expected_token) {
            return Route::Page;
        }
    } else if method == "POST" {
        if let Some(token_part) = rest.strip_suffix("/upload") {
            if constant_time_eq(token_part, expected_token) {
                return Route::Upload;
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

async fn handle_connection(mut stream: TcpStream, expected_token: &str) -> Option<UploadedPhoto> {
    let mut buffer = Vec::with_capacity(2048);
    let mut chunk = [0u8; 2048];
    let header_end = tokio::time::timeout(HEADER_TIMEOUT, async {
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
    .flatten()?;

    let header_text = String::from_utf8_lossy(&buffer[..header_end - 4]);
    let mut lines = header_text.lines();
    let request_line = lines.next()?;
    let mut parts = request_line.split_whitespace();
    let method = parts.next()?;
    let raw_path = parts.next()?;

    let mut content_length: Option<usize> = None;
    let mut expect_continue = false;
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
            }
        }
    }

    match match_route(method, raw_path, expected_token) {
        Route::Page => {
            write_response(
                &mut stream,
                "200 OK",
                "text/html; charset=utf-8",
                MOBILE_HTML.as_bytes(),
            )
            .await;
            None
        }
        Route::NotFound => {
            write_response(
                &mut stream,
                "404 Not Found",
                "text/plain; charset=utf-8",
                b"Nicht gefunden",
            )
            .await;
            None
        }
        Route::Upload => {
            let Some(length) = content_length else {
                write_response(
                    &mut stream,
                    "411 Length Required",
                    "text/plain; charset=utf-8",
                    "Bildgröße fehlt.".as_bytes(),
                )
                .await;
                return None;
            };
            if length == 0 {
                write_response(
                    &mut stream,
                    "400 Bad Request",
                    "text/plain; charset=utf-8",
                    "Das Bild ist leer.".as_bytes(),
                )
                .await;
                return None;
            }
            if length > MAX_UPLOAD_BYTES {
                write_response(
                    &mut stream,
                    "413 Payload Too Large",
                    "text/plain; charset=utf-8",
                    "Das Bild ist zu groß (höchstens 8 MB).".as_bytes(),
                )
                .await;
                return None;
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
                        "Übertragung unterbrochen. Bitte erneut versuchen.".as_bytes(),
                    )
                    .await;
                    return None;
                }
            }

            let Some(mime) = detect_document_mime(&body).filter(|m| m.is_image()) else {
                write_response(
                    &mut stream,
                    "400 Bad Request",
                    "text/plain; charset=utf-8",
                    "Bitte ein JPEG- oder PNG-Foto senden.".as_bytes(),
                )
                .await;
                return None;
            };

            write_response(
                &mut stream,
                "200 OK",
                "application/json; charset=utf-8",
                br#"{"ok":true}"#,
            )
            .await;
            Some(UploadedPhoto { bytes: body, mime })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::Ipv4Addr;

    #[test]
    fn qr_code_ist_gueltige_svg_data_url() {
        let data_url = render_qr_svg_data_url("http://192.168.178.10:54321/s/abc123").unwrap();
        assert!(data_url.starts_with("data:image/svg+xml;base64,"));
        let decoded = BASE64
            .decode(data_url.trim_start_matches("data:image/svg+xml;base64,"))
            .unwrap();
        let svg = String::from_utf8(decoded).unwrap();
        assert!(svg.starts_with("<svg "));
        assert!(svg.contains("<path d=\""));
    }

    async fn send_http(addr: std::net::SocketAddr, request: &[u8]) -> String {
        let mut stream = TcpStream::connect(addr).await.unwrap();
        stream.write_all(request).await.unwrap();
        let mut resp = Vec::new();
        stream.read_to_end(&mut resp).await.unwrap();
        String::from_utf8_lossy(&resp).to_string()
    }

    fn block_on<F: std::future::Future>(future: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(future)
    }

    #[test]
    fn liefert_mobile_seite_und_empfaengt_gueltiges_foto() {
        block_on(async {
            let server = UploadServer::bind_on("127.0.0.1", IpAddr::V4(Ipv4Addr::LOCALHOST))
                .await
                .unwrap();
            let addr = server.listener.local_addr().unwrap();
            let token = server.token.clone();
            let cancel = Arc::new(AtomicBool::new(false));

            let task = tokio::spawn(server.wait_for_upload(cancel, Duration::from_secs(5)));

            // Falsches Token -> 404.
            let wrong = send_http(
                addr,
                b"GET /s/falsches-token HTTP/1.1\r\nHost: localhost\r\n\r\n",
            )
            .await;
            assert!(wrong.starts_with("HTTP/1.1 404"));

            // Richtiges Token -> HTML-Seite.
            let page_req = format!("GET /s/{token} HTTP/1.1\r\nHost: localhost\r\n\r\n");
            let page = send_http(addr, page_req.as_bytes()).await;
            assert!(page.starts_with("HTTP/1.1 200 OK"));
            assert!(page.contains("Fahrzeugschein fotografieren"));

            // Ungültige Datei -> 400, Server wartet weiter.
            let bad_req = format!(
                "POST /s/{token}/upload HTTP/1.1\r\nHost: localhost\r\nContent-Length: 5\r\n\r\nhello"
            );
            let bad = send_http(addr, bad_req.as_bytes()).await;
            assert!(bad.starts_with("HTTP/1.1 400"));

            // Gültiges JPEG -> 200 OK, Sitzung beendet mit Bildbytes.
            let jpeg = [0xFFu8, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0xFF, 0xD9];
            let mut upload_req = format!(
                "POST /s/{token}/upload HTTP/1.1\r\nHost: localhost\r\nContent-Length: {}\r\n\r\n",
                jpeg.len()
            )
            .into_bytes();
            upload_req.extend_from_slice(&jpeg);
            let ok = send_http(addr, &upload_req).await;
            assert!(ok.starts_with("HTTP/1.1 200 OK"));

            let outcome = task.await.unwrap();
            match outcome {
                WaitOutcome::Uploaded(photo) => {
                    assert_eq!(photo.mime, DocumentMime::Jpeg);
                    assert_eq!(photo.bytes, jpeg);
                }
                _ => panic!("Erwartete ein hochgeladenes Foto"),
            }
        });
    }

    #[test]
    fn abbruch_beendet_server_sofort() {
        block_on(async {
            let server = UploadServer::bind_on("127.0.0.1", IpAddr::V4(Ipv4Addr::LOCALHOST))
                .await
                .unwrap();
            let cancel = Arc::new(AtomicBool::new(false));
            let task = tokio::spawn(server.wait_for_upload(Arc::clone(&cancel), Duration::from_secs(60)));
            cancel.store(true, Ordering::SeqCst);
            let outcome = task.await.unwrap();
            assert!(matches!(outcome, WaitOutcome::Cancelled));
        });
    }

    #[test]
    fn zu_grosser_upload_wird_abgelehnt() {
        block_on(async {
            let server = UploadServer::bind_on("127.0.0.1", IpAddr::V4(Ipv4Addr::LOCALHOST))
                .await
                .unwrap();
            let addr = server.listener.local_addr().unwrap();
            let token = server.token.clone();
            let cancel = Arc::new(AtomicBool::new(false));
            let task = tokio::spawn(server.wait_for_upload(Arc::clone(&cancel), Duration::from_secs(5)));

            let req = format!(
                "POST /s/{token}/upload HTTP/1.1\r\nHost: localhost\r\nContent-Length: {}\r\n\r\n",
                MAX_UPLOAD_BYTES + 1
            );
            let resp = send_http(addr, req.as_bytes()).await;
            assert!(resp.starts_with("HTTP/1.1 413"));

            cancel.store(true, Ordering::SeqCst);
            assert!(matches!(task.await.unwrap(), WaitOutcome::Cancelled));
        });
    }
}
