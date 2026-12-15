//! Das Logo im Briefkopf: PNG oder JPEG. Geprüft wird beim Auswählen, damit eine
//! Rechnung später nie an einem unlesbaren Bild scheitert.

use crate::error::ApiError;

/// Größer muss ein Logo nicht sein; es steht höchstens sechs Zentimeter breit.
pub const MAX_LOGO_BYTES: usize = 1_000_000;
pub const MAX_LOGO_SIDE: u32 = 2500;

/// Obergrenzen für Fotos in der Foto-Anlage eines Fahrzeugberichts.
pub const MAX_PHOTO_BYTES: usize = 5_000_000;
pub const MAX_PHOTO_SIDE: u32 = 4096;

pub const MIME_PNG: &str = "image/png";
pub const MIME_JPEG: &str = "image/jpeg";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ImageKind {
    Png,
    Jpeg,
}

impl ImageKind {
    pub fn mime(self) -> &'static str {
        match self {
            ImageKind::Png => MIME_PNG,
            ImageKind::Jpeg => MIME_JPEG,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ImageInfo {
    pub kind: ImageKind,
    pub width: u32,
    pub height: u32,
    /// Farbkanäle eines JPEG (1 = Graustufen, 3 = Farbe); bei PNG ohne Bedeutung.
    pub components: u8,
}

/// Entpacktes Bild: je Bildpunkt drei Bytes Farbe, die Deckkraft getrennt.
pub struct DecodedImage {
    pub width: u32,
    pub height: u32,
    pub rgb: Vec<u8>,
    pub alpha: Option<Vec<u8>>,
}

fn unreadable() -> ApiError {
    ApiError::validation(
        "logo",
        "Das Bild konnte nicht gelesen werden. Bitte ein PNG oder JPEG wählen.",
    )
}

const PNG_SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];

/// Erkennt das Format und liest die Maße, ohne das Bild zu entpacken.
pub fn inspect(data: &[u8]) -> Result<ImageInfo, ApiError> {
    inspect_with_limits(data, "logo", MAX_LOGO_BYTES, MAX_LOGO_SIDE, "1 MB")
}

/// Prüft ein Foto für die Foto-Anlage eines Fahrzeugberichts (PNG oder JPEG, bis 5 MB).
pub fn inspect_photo(data: &[u8]) -> Result<ImageInfo, ApiError> {
    inspect_with_limits(data, "photos", MAX_PHOTO_BYTES, MAX_PHOTO_SIDE, "5 MB")
}

fn inspect_with_limits(
    data: &[u8],
    field: &str,
    max_bytes: usize,
    max_side: u32,
    max_mb_label: &str,
) -> Result<ImageInfo, ApiError> {
    if data.len() > max_bytes {
        return Err(ApiError::validation(
            field,
            &format!("Das Bild ist zu groß. Bitte eine Datei mit höchstens {max_mb_label} wählen."),
        ));
    }
    let info = if data.starts_with(&PNG_SIGNATURE) {
        inspect_png(data)
    } else if data.starts_with(&[0xFF, 0xD8]) {
        inspect_jpeg(data)
    } else {
        None
    }
    .ok_or_else(|| {
        ApiError::validation(
            field,
            "Das Bild konnte nicht gelesen werden. Bitte ein PNG oder JPEG wählen.",
        )
    })?;

    if info.width == 0 || info.height == 0 {
        return Err(ApiError::validation(
            field,
            "Das Bild konnte nicht gelesen werden. Bitte ein PNG oder JPEG wählen.",
        ));
    }
    if info.width > max_side || info.height > max_side {
        return Err(ApiError::validation(
            field,
            &format!("Das Bild hat zu viele Bildpunkte. Bitte höchstens {max_side} × {max_side} wählen."),
        ));
    }
    if info.kind == ImageKind::Jpeg && info.components != 1 && info.components != 3 {
        return Err(ApiError::validation(
            field,
            "Dieses JPEG nutzt Druckfarben (CMYK). Bitte als RGB oder PNG speichern.",
        ));
    }
    Ok(info)
}

fn inspect_png(data: &[u8]) -> Option<ImageInfo> {
    // Signatur (8), Länge (4), „IHDR“ (4), Breite (4), Höhe (4).
    if data.get(12..16)? != b"IHDR" {
        return None;
    }
    let width = u32::from_be_bytes(data.get(16..20)?.try_into().ok()?);
    let height = u32::from_be_bytes(data.get(20..24)?.try_into().ok()?);
    Some(ImageInfo {
        kind: ImageKind::Png,
        width,
        height,
        components: 0,
    })
}

fn inspect_jpeg(data: &[u8]) -> Option<ImageInfo> {
    let mut position = 2;
    loop {
        // Jeder Abschnitt beginnt mit 0xFF, davor dürfen Füllbytes stehen.
        while *data.get(position)? == 0xFF {
            position += 1;
        }
        let marker = *data.get(position)?;
        position += 1;
        match marker {
            // Abschnitte ohne Länge.
            0x01 | 0xD0..=0xD8 => continue,
            // Bildende oder Beginn der Bilddaten vor den Maßen: kein gültiges Bild.
            0xD9 | 0xDA => return None,
            _ => {}
        }
        let length = usize::from(u16::from_be_bytes(
            data.get(position..position + 2)?.try_into().ok()?,
        ));
        if length < 2 {
            return None;
        }
        let is_frame_header =
            (0xC0..=0xCF).contains(&marker) && !matches!(marker, 0xC4 | 0xC8 | 0xCC);
        if is_frame_header {
            let frame = data.get(position + 2..position + 8)?;
            return Some(ImageInfo {
                kind: ImageKind::Jpeg,
                height: u32::from(u16::from_be_bytes([frame[1], frame[2]])),
                width: u32::from(u16::from_be_bytes([frame[3], frame[4]])),
                components: frame[5],
            });
        }
        position += length;
        if *data.get(position)? != 0xFF {
            return None;
        }
    }
}

/// Entpackt ein PNG zu 8-Bit-Farbe mit getrennter Deckkraft.
pub fn decode_png(data: &[u8]) -> Result<DecodedImage, ApiError> {
    let mut decoder = png::Decoder::new(std::io::Cursor::new(data));
    decoder.set_transformations(png::Transformations::normalize_to_color8());
    let mut reader = decoder.read_info().map_err(|_| unreadable())?;
    let size = reader.output_buffer_size().ok_or_else(unreadable)?;
    let mut buffer = vec![0u8; size];
    let frame = reader.next_frame(&mut buffer).map_err(|_| unreadable())?;
    buffer.truncate(frame.buffer_size());

    let pixels = frame.width as usize * frame.height as usize;
    let (rgb, alpha) = match frame.color_type {
        png::ColorType::Rgb => (buffer, None),
        png::ColorType::Rgba => {
            let mut rgb = Vec::with_capacity(pixels * 3);
            let mut alpha = Vec::with_capacity(pixels);
            for pixel in buffer.chunks_exact(4) {
                rgb.extend_from_slice(&pixel[..3]);
                alpha.push(pixel[3]);
            }
            (rgb, Some(alpha))
        }
        png::ColorType::Grayscale => {
            let mut rgb = Vec::with_capacity(pixels * 3);
            for gray in &buffer {
                rgb.extend_from_slice(&[*gray, *gray, *gray]);
            }
            (rgb, None)
        }
        png::ColorType::GrayscaleAlpha => {
            let mut rgb = Vec::with_capacity(pixels * 3);
            let mut alpha = Vec::with_capacity(pixels);
            for pixel in buffer.chunks_exact(2) {
                rgb.extend_from_slice(&[pixel[0], pixel[0], pixel[0]]);
                alpha.push(pixel[1]);
            }
            (rgb, Some(alpha))
        }
        // Nach der Umwandlung auf 8-Bit-Farbe gibt es keine Palettenbilder mehr.
        png::ColorType::Indexed => return Err(unreadable()),
    };
    if rgb.len() != pixels * 3 {
        return Err(unreadable());
    }
    // Eine durchgehend deckende Maske ist überflüssig und kostet nur Platz.
    let alpha = alpha.filter(|values| values.iter().any(|value| *value != 255));
    Ok(DecodedImage {
        width: frame.width,
        height: frame.height,
        rgb,
        alpha,
    })
}

/// Prüft ein Logo vollständig: Format, Größe und – bei PNG – ob es sich entpacken lässt.
pub fn validate_logo(data: &[u8]) -> Result<ImageInfo, ApiError> {
    let info = inspect(data)?;
    if info.kind == ImageKind::Png {
        decode_png(data)?;
    }
    Ok(info)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::error::ErrorCode;

    /// Baut ein kleines PNG (Farbe mit Deckkraft) für Tests.
    pub(crate) fn sample_png(width: u32, height: u32) -> Vec<u8> {
        let mut bytes = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut bytes, width, height);
            encoder.set_color(png::ColorType::Rgba);
            encoder.set_depth(png::BitDepth::Eight);
            let mut writer = encoder.write_header().unwrap();
            let mut data = Vec::new();
            for y in 0..height {
                for x in 0..width {
                    let opaque = (x + y) % 2 == 0;
                    data.extend_from_slice(&[200, 40, 40, if opaque { 255 } else { 0 }]);
                }
            }
            writer.write_image_data(&data).unwrap();
        }
        bytes
    }

    /// Kleinstes JPEG-Gerüst mit gültigem Kopf und den angegebenen Maßen.
    pub(crate) fn sample_jpeg_header(width: u16, height: u16, components: u8) -> Vec<u8> {
        let mut bytes = vec![0xFF, 0xD8];
        // APP0 mit 16 Bytes Inhalt.
        bytes.extend_from_slice(&[0xFF, 0xE0, 0x00, 0x10]);
        bytes.extend_from_slice(b"JFIF\0");
        bytes.extend_from_slice(&[1, 1, 0, 0, 1, 0, 1, 0, 0]);
        // SOF0.
        bytes.extend_from_slice(&[0xFF, 0xC0, 0x00, 0x11, 8]);
        bytes.extend_from_slice(&height.to_be_bytes());
        bytes.extend_from_slice(&width.to_be_bytes());
        bytes.push(components);
        bytes.extend_from_slice(&[0; 9]);
        bytes.extend_from_slice(&[0xFF, 0xD9]);
        bytes
    }

    #[test]
    fn png_wird_erkannt_und_entpackt() {
        let data = sample_png(6, 4);
        let info = inspect(&data).unwrap();
        assert_eq!(info.kind, ImageKind::Png);
        assert_eq!((info.width, info.height), (6, 4));

        let decoded = decode_png(&data).unwrap();
        assert_eq!((decoded.width, decoded.height), (6, 4));
        assert_eq!(decoded.rgb.len(), 6 * 4 * 3);
        assert_eq!(&decoded.rgb[..3], &[200, 40, 40]);
        let alpha = decoded
            .alpha
            .expect("das Testbild ist teilweise durchsichtig");
        assert_eq!(alpha.len(), 6 * 4);
        assert_eq!(&alpha[..2], &[255, 0]);
        assert_eq!(validate_logo(&data).unwrap(), info);
    }

    #[test]
    fn jpeg_masse_stehen_im_kopf() {
        let info = inspect(&sample_jpeg_header(640, 200, 3)).unwrap();
        assert_eq!(info.kind, ImageKind::Jpeg);
        assert_eq!((info.width, info.height, info.components), (640, 200, 3));
        assert_eq!(
            inspect(&sample_jpeg_header(10, 10, 1)).unwrap().components,
            1
        );
    }

    #[test]
    fn unbrauchbare_bilder_werden_mit_begruendung_abgelehnt() {
        let check = |data: &[u8], needle: &str| {
            let err = validate_logo(data).unwrap_err();
            assert_eq!(err.code, ErrorCode::Validation);
            assert_eq!(err.field.as_deref(), Some("logo"));
            assert!(err.message.contains(needle), "{}", err.message);
        };
        check(b"GIF89a....", "PNG oder JPEG");
        check(b"", "PNG oder JPEG");
        check(&PNG_SIGNATURE, "PNG oder JPEG");
        check(&sample_jpeg_header(100, 100, 4), "CMYK");
        check(&sample_jpeg_header(3000, 100, 3), "Bildpunkte");
        check(&[0xFF, 0xD8, 0xFF, 0xD9], "PNG oder JPEG");
        check(&vec![0u8; MAX_LOGO_BYTES + 1], "1 MB");

        // Abgeschnittenes PNG: Kopf stimmt, Bilddaten fehlen.
        let mut truncated = sample_png(8, 8);
        truncated.truncate(40);
        check(&truncated, "PNG oder JPEG");
    }

    #[test]
    fn deckendes_png_braucht_keine_maske() {
        let mut bytes = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut bytes, 2, 2);
            encoder.set_color(png::ColorType::Grayscale);
            encoder.set_depth(png::BitDepth::Eight);
            let mut writer = encoder.write_header().unwrap();
            writer.write_image_data(&[0, 85, 170, 255]).unwrap();
        }
        let decoded = decode_png(&bytes).unwrap();
        assert!(decoded.alpha.is_none());
        assert_eq!(
            decoded.rgb,
            vec![0, 0, 0, 85, 85, 85, 170, 170, 170, 255, 255, 255]
        );
    }
}
