//! Die Vorschau: dieselbe gesetzte Seite wie im PDF, als SVG gezeichnet. Die
//! Buchstaben sind Umrisse aus der eingebauten Schrift, darum sieht die Vorschau auf
//! jedem Rechner gleich aus und braucht keine installierte Schrift.

use std::collections::BTreeSet;
use std::fmt::Write as _;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;

use super::font::{font, FontId};
use super::layout::{Document, Op, Rgb, PAGE_HEIGHT, PAGE_WIDTH};
use super::pdf::number;

fn num(value: f32) -> String {
    number(value, 2)
}

fn hex(color: Rgb) -> String {
    format!("#{:02x}{:02x}{:02x}", color.0, color.1, color.2)
}

fn glyph_id(id: FontId, glyph: u16) -> String {
    let prefix = match id {
        FontId::Regular => 'r',
        FontId::Bold => 'b',
    };
    format!("{prefix}{glyph}")
}

/// Eine Textzeile als Folge von Verweisen auf die Glyphenumrisse. Die Gruppe ist auf
/// die Schriftgröße skaliert und gespiegelt, weil Schriften nach oben messen.
fn text_run(svg: &mut String, transform: &str, size: f32, id: FontId, color: Rgb, text: &str) {
    let font = font(id);
    let scale = size / f32::from(font.units_per_em());
    let _ = write!(
        svg,
        "<g transform=\"{transform} scale({} -{})\" fill=\"{}\">",
        number(scale, 6),
        number(scale, 6),
        hex(color)
    );
    let mut pen: u32 = 0;
    for glyph in font.glyphs(text) {
        if font.outline(glyph).is_some() {
            let _ = write!(svg, "<use href=\"#{}\" x=\"{pen}\"/>", glyph_id(id, glyph));
        }
        pen += u32::from(font.advance(glyph));
    }
    svg.push_str("</g>");
}

/// Zeichnet eine Seite als SVG. `None`, wenn es die Seite nicht gibt.
pub fn page_svg(document: &Document, index: usize) -> Option<String> {
    let page = document.pages.get(index)?;

    // Umrisse aller Glyphen, die auf dieser Seite vorkommen, einmal vorab.
    let mut used: BTreeSet<(FontId, u16)> = BTreeSet::new();
    for op in &page.ops {
        if let Op::Text { font: id, text, .. } | Op::RotatedText { font: id, text, .. } = op {
            for glyph in font(*id).glyphs(text) {
                used.insert((*id, glyph));
            }
        }
    }

    let mut svg = format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 {} {}\">",
        num(PAGE_WIDTH),
        num(PAGE_HEIGHT)
    );
    svg.push_str("<defs>");
    for (id, glyph) in &used {
        if let Some(path) = font(*id).outline(*glyph) {
            let _ = write!(svg, "<path id=\"{}\" d=\"{path}\"/>", glyph_id(*id, *glyph));
        }
    }
    svg.push_str("</defs>");
    let _ = write!(
        svg,
        "<rect width=\"{}\" height=\"{}\" fill=\"#ffffff\"/>",
        num(PAGE_WIDTH),
        num(PAGE_HEIGHT)
    );

    for op in &page.ops {
        match op {
            Op::Text {
                x,
                y,
                size,
                font: id,
                color,
                text,
            } => {
                let transform = format!("translate({} {})", num(*x), num(*y));
                text_run(&mut svg, &transform, *size, *id, *color, text);
            }
            Op::RotatedText {
                x,
                y,
                angle,
                size,
                font: id,
                color,
                text,
            } => {
                // SVG dreht im Uhrzeigersinn, der Satz gegen ihn.
                let transform = format!(
                    "translate({} {}) rotate({})",
                    num(*x),
                    num(*y),
                    num(-*angle)
                );
                text_run(&mut svg, &transform, *size, *id, *color, text);
            }
            Op::Rect {
                x,
                y,
                width,
                height,
                color,
            } => {
                let _ = write!(
                    svg,
                    "<rect x=\"{}\" y=\"{}\" width=\"{}\" height=\"{}\" fill=\"{}\"/>",
                    num(*x),
                    number(*y, 3),
                    number(*width, 3),
                    number(*height, 3),
                    hex(*color)
                );
            }
            Op::Line {
                x1,
                y1,
                x2,
                y2,
                width,
                color,
            } => {
                let _ = write!(
                    svg,
                    "<line x1=\"{}\" y1=\"{}\" x2=\"{}\" y2=\"{}\" stroke=\"{}\" stroke-width=\"{}\"/>",
                    num(*x1),
                    num(*y1),
                    num(*x2),
                    num(*y2),
                    hex(*color),
                    num(*width)
                );
            }
            Op::Logo {
                x,
                y,
                width,
                height,
            } => {
                if let Some(logo) = document.logo.as_ref() {
                    let _ = write!(
                        svg,
                        "<image x=\"{}\" y=\"{}\" width=\"{}\" height=\"{}\" \
                         preserveAspectRatio=\"none\" href=\"data:{};base64,{}\"/>",
                        num(*x),
                        num(*y),
                        num(*width),
                        num(*height),
                        logo.kind.mime(),
                        BASE64.encode(&logo.data)
                    );
                }
            }
            Op::Image {
                index,
                x,
                y,
                width,
                height,
            } => {
                if let Some(img) = document.images.get(*index) {
                    let _ = write!(
                        svg,
                        "<image x=\"{}\" y=\"{}\" width=\"{}\" height=\"{}\" \
                         preserveAspectRatio=\"none\" href=\"data:{};base64,{}\"/>",
                        num(*x),
                        num(*y),
                        num(*width),
                        num(*height),
                        img.kind.mime(),
                        BASE64.encode(&img.data)
                    );
                }
            }
        }
    }
    svg.push_str("</svg>");
    Some(svg)
}

/// Alle Seiten als SVG, Base64-kodiert für `data:image/svg+xml;base64,…`.
pub fn pages_base64(document: &Document) -> Vec<String> {
    (0..document.pages.len())
        .filter_map(|index| page_svg(document, index))
        .map(|svg| BASE64.encode(svg))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::invoice::image::tests::sample_png;
    use crate::invoice::layout::layout;
    use crate::invoice::layout::tests::{item, source};
    use crate::invoice::model::LogoAsset;

    #[test]
    fn seite_ist_ein_in_sich_geschlossenes_svg() {
        let document = layout(&source());
        let svg = page_svg(&document, 0).unwrap();
        assert!(svg.starts_with(
            "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 595.28 841.89\">"
        ));
        assert!(svg.ends_with("</svg>"));
        // Nichts wird von außen nachgeladen: keine Schrift, kein Stil, kein Skript.
        for forbidden in [
            "<script",
            "<style",
            "<text",
            "font-family",
            "http://www.w3.org/1999",
            "url(",
        ] {
            assert!(!svg.contains(forbidden), "{forbidden}");
        }
        assert!(!svg.contains("NaN") && !svg.contains("inf"));
        assert_eq!(svg.matches("<svg").count(), 1);
        assert_eq!(svg.matches("<g ").count(), svg.matches("</g>").count());
        assert!(page_svg(&document, 1).is_none());
    }

    #[test]
    fn jede_verwendete_glyphe_hat_genau_einen_umriss() {
        let document = layout(&source());
        let svg = page_svg(&document, 0).unwrap();
        let defs_end = svg.find("</defs>").unwrap();
        let (defs, body) = svg.split_at(defs_end);

        let mut defined = std::collections::BTreeSet::new();
        for part in defs.split("<path id=\"").skip(1) {
            let id = part.split('"').next().unwrap().to_string();
            assert!(defined.insert(id.clone()), "{id} doppelt");
        }
        assert!(defined.len() > 40, "{} Umrisse", defined.len());
        // Beide Schnitte kommen vor.
        assert!(defined.iter().any(|id| id.starts_with('r')));
        assert!(defined.iter().any(|id| id.starts_with('b')));

        let mut uses = 0;
        for part in body.split("<use href=\"#").skip(1) {
            let id = part.split('"').next().unwrap();
            assert!(defined.contains(id), "Verweis auf unbekannten Umriss {id}");
            uses += 1;
        }
        assert!(uses > 300, "{uses} Buchstaben");
    }

    #[test]
    fn farben_flaechen_und_linien_kommen_an() {
        let mut src = source();
        src.issuer.accent_color = "#c05621".to_string();
        let svg = page_svg(&layout(&src), 0).unwrap();
        assert!(svg.contains("fill=\"#c05621\""), "Akzentfarbe");
        assert!(svg.contains("<line "), "Linien");
        // Der GiroCode besteht aus vielen schwarzen Feldern.
        assert!(svg.matches("fill=\"#000000\"").count() > 100);
    }

    #[test]
    fn logo_steht_als_eingebettetes_bild_in_der_vorschau() {
        let mut src = source();
        let data = sample_png(60, 20);
        src.logo = Some(LogoAsset {
            sha256: "png".to_string(),
            mime: "image/png".to_string(),
            data: data.clone(),
        });
        let svg = page_svg(&layout(&src), 0).unwrap();
        assert!(svg.contains(&format!(
            "href=\"data:image/png;base64,{}\"",
            BASE64.encode(&data)
        )));
        assert_eq!(svg.matches("<image ").count(), 1);
    }

    #[test]
    fn wasserzeichen_ist_gedreht() {
        let mut src = source();
        src.number = None;
        src.watermark = Some("ENTWURF");
        let svg = page_svg(&layout(&src), 0).unwrap();
        assert!(svg.contains("rotate(-35)"));
    }

    #[test]
    fn alle_seiten_als_base64() {
        let mut src = source();
        src.doc.items = (1..=70)
            .map(|index| item(&format!("Position {index}"), 1000, "Stk", 1500))
            .collect();
        let document = layout(&src);
        let pages = pages_base64(&document);
        assert_eq!(pages.len(), document.pages.len());
        for page in &pages {
            let svg = String::from_utf8(BASE64.decode(page).unwrap()).unwrap();
            assert!(svg.starts_with("<svg ") && svg.ends_with("</svg>"));
        }
        // Wiederholbar wie das PDF.
        assert_eq!(pages, pages_base64(&layout(&src)));
    }
}
