//! Rechnungen: Entwürfe, gestellte (unveränderliche) Rechnungen, Stornorechnungen,
//! Nummernkreis und das fertige PDF. Der ganze Bereich arbeitet direkt auf der
//! SQLite-Verbindung und kennt weder Tauri noch die Oberfläche.
//!
//! Aufbau: `store` hält die Regeln und die Datenbank, `calc` rechnet, `layout` setzt
//! die Seiten, `pdf` und `svg` zeichnen dieselben Seiten als Datei und als Vorschau.

pub mod calc;
pub mod dates;
pub mod files;
pub mod font;
pub mod girocode;
pub mod image;
pub mod layout;
pub mod model;
pub mod numbering;
pub mod pdf;
pub mod report_upload;
pub mod reports;
pub mod store;
pub mod svg;

use rusqlite::Connection;

use crate::error::ApiError;

/// Das PDF einer Rechnung (Entwurf mit Wasserzeichen) samt passendem Dateinamen.
pub fn render_pdf(conn: &Connection, id: &str) -> Result<(String, Vec<u8>), ApiError> {
    let source = store::render_source(conn, id)?;
    let name = files::file_name(
        source.kind,
        source.number.as_deref(),
        &source.doc.recipient.name,
    );
    let bytes = pdf::write_pdf(&layout::layout(&source))?;
    Ok((name, bytes))
}

/// Die Seiten einer Rechnung als Vorschau (SVG, Base64).
pub fn render_preview(conn: &Connection, id: &str) -> Result<Vec<String>, ApiError> {
    let source = store::render_source(conn, id)?;
    Ok(svg::pages_base64(&layout::layout(&source)))
}

/// Die Musterrechnung der Einstellungsseite als Vorschau.
pub fn render_sample(conn: &Connection) -> Result<Vec<String>, ApiError> {
    let source = store::sample_source(conn)?;
    Ok(svg::pages_base64(&layout::layout(&source)))
}

/// Das PDF eines Fahrzeugberichts samt passendem Dateinamen.
pub fn render_report_pdf(conn: &Connection, id: &str) -> Result<(String, Vec<u8>), ApiError> {
    let source = reports::render_source(conn, id)?;
    let name = reports::file_name(&source.doc);
    let bytes = pdf::write_pdf(&layout::layout_report(&source))?;
    Ok((name, bytes))
}

/// Die Seiten eines Fahrzeugberichts als Vorschau (SVG, Base64).
pub fn render_report_preview(conn: &Connection, id: &str) -> Result<Vec<String>, ApiError> {
    let source = reports::render_source(conn, id)?;
    Ok(svg::pages_base64(&layout::layout_report(&source)))
}

#[cfg(test)]
mod tests {
    use super::layout::tests::{item, source};
    use super::layout::{layout, RenderSource};
    use super::model::{InvoiceKind, LogoAsset, PaymentMethod};
    use super::{pdf, svg};

    /// Ein einfaches Logo für die Musterdateien: farbige Fläche mit hellem Balken.
    fn sample_logo() -> Vec<u8> {
        let (width, height) = (480u32, 160u32);
        let mut bytes = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut bytes, width, height);
            encoder.set_color(png::ColorType::Rgba);
            encoder.set_depth(png::BitDepth::Eight);
            let mut writer = encoder.write_header().unwrap();
            let mut data = Vec::with_capacity((width * height * 4) as usize);
            for y in 0..height {
                for x in 0..width {
                    let inside_bar = (60..100).contains(&y) && (40..440).contains(&x);
                    let corner = x < 12 && y < 12;
                    let pixel = if corner {
                        [0, 0, 0, 0]
                    } else if inside_bar {
                        [255, 255, 255, 255]
                    } else {
                        [43, 108, 176, 255]
                    };
                    data.extend_from_slice(&pixel);
                }
            }
            writer.write_image_data(&data).unwrap();
        }
        bytes
    }

    /// Schreibt Beispielrechnungen als PDF und SVG in den Ordner aus
    /// `WERKSTATT_MUSTER_DIR`, zum Ansehen mit eigenen Augen. Läuft nur auf Wunsch:
    /// `cargo test musterrechnungen -- --ignored`.
    #[test]
    #[ignore = "schreibt Dateien zum Ansehen; braucht WERKSTATT_MUSTER_DIR"]
    fn musterrechnungen_zum_ansehen() {
        let dir = std::path::PathBuf::from(
            std::env::var("WERKSTATT_MUSTER_DIR").expect("WERKSTATT_MUSTER_DIR ist gesetzt"),
        );
        std::fs::create_dir_all(&dir).unwrap();
        let write = |name: &str, src: &RenderSource| {
            let document = layout(src);
            std::fs::write(
                dir.join(format!("{name}.pdf")),
                pdf::write_pdf(&document).unwrap(),
            )
            .unwrap();
            for index in 0..document.pages.len() {
                std::fs::write(
                    dir.join(format!("{name}-seite{}.svg", index + 1)),
                    svg::page_svg(&document, index).unwrap(),
                )
                .unwrap();
            }
        };

        let mut standard = source();
        standard.doc.items = vec![
            item("Ölwechsel inkl. Ölfilter", 1000, "", 8900),
            item("Bremsbeläge und Bremsscheiben vorne erneuern, Bremsflüssigkeit wechseln und Anlage entlüften", 1000, "", 38900),
            item("Arbeitszeit", 1500, "Std", 9500),
            item("Motoröl 5W-30", 4250, "l", 1899),
            item("Kleinmaterial", 1000, "", 1250),
        ];
        write("rechnung", &standard);

        let mut with_logo = standard.clone();
        with_logo.logo = Some(LogoAsset {
            sha256: "muster".to_string(),
            mime: "image/png".to_string(),
            data: sample_logo(),
        });
        with_logo.issuer.accent_color = "#c05621".to_string();
        write("rechnung-logo", &with_logo);

        let mut draft = standard.clone();
        draft.number = None;
        draft.watermark = Some("ENTWURF");
        draft.issued_at = None;
        write("entwurf", &draft);

        let mut cash = standard.clone();
        cash.doc.payment_method = PaymentMethod::Cash;
        cash.due_date = None;
        cash.issuer.small_business = true;
        write("kleinunternehmer-bar", &cash);

        let mut net = standard.clone();
        net.issuer.prices_include_tax = false;
        net.doc.items[3].tax_rate_bp = 700;
        write("netto-gemischt", &net);

        let mut storno = standard.clone();
        storno.kind = InvoiceKind::Cancellation;
        storno.number = Some("RE-2026-0013".to_string());
        storno.cancels = Some(("RE-2026-0012".to_string(), "2026-11-19".to_string()));
        storno.due_date = None;
        storno.doc.intro =
            "Hiermit stornieren wir die Rechnung RE-2026-0012 vom 19.11.2026 vollständig."
                .to_string();
        storno.doc.closing = String::new();
        for item in &mut storno.doc.items {
            item.quantity_milli = -item.quantity_milli;
        }
        write("storno", &storno);

        let mut long = standard.clone();
        long.doc.items = (1..=48)
            .map(|index| {
                item(
                    &format!("Position Nummer {index}"),
                    1000,
                    "Stk",
                    1000 + index * 37,
                )
            })
            .collect();
        write("lang", &long);
    }
}
