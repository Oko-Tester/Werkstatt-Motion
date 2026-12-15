//! Schreibt die gesetzte Rechnung als PDF. Bewusst von Hand und ohne Zufall: Aus
//! derselben Rechnung entsteht immer Byte für Byte dasselbe PDF. Darum muss die
//! Datenbank die Datei nicht aufbewahren – sie lässt sich jederzeit neu erzeugen.
//!
//! Die Schrift wird eingebettet, gekürzt auf die benutzten Zeichen. Der Text bleibt
//! echter Text: Er lässt sich im PDF suchen, markieren und kopieren.

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::io::Write as _;

use flate2::write::ZlibEncoder;
use flate2::Compression;
use sha2::{Digest, Sha256};
use subsetter::GlyphRemapper;

use crate::error::ApiError;

use super::font::{font, FontId};
use super::image::{decode_png, ImageKind};
use super::layout::{Document, LogoImage, Op, Page, Rgb, LAYOUT_VERSION, PAGE_HEIGHT, PAGE_WIDTH};

fn failed() -> ApiError {
    ApiError::invoice("Das PDF konnte nicht erzeugt werden")
}

/// Zahl mit höchstens `decimals` Nachkommastellen, ohne überflüssige Nullen.
pub fn number(value: f32, decimals: usize) -> String {
    if !value.is_finite() {
        return "0".to_string();
    }
    let mut text = format!("{value:.decimals$}");
    if text.contains('.') {
        while text.ends_with('0') {
            text.pop();
        }
        if text.ends_with('.') {
            text.pop();
        }
    }
    if text == "-0" {
        text = "0".to_string();
    }
    text
}

fn num(value: f32) -> String {
    number(value, 2)
}

fn color(rgb: Rgb) -> String {
    format!(
        "{} {} {}",
        number(f32::from(rgb.0) / 255.0, 3),
        number(f32::from(rgb.1) / 255.0, 3),
        number(f32::from(rgb.2) / 255.0, 3)
    )
}

fn deflate(data: &[u8]) -> Result<Vec<u8>, ApiError> {
    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
    encoder.write_all(data).map_err(|_| failed())?;
    encoder.finish().map_err(|_| failed())
}

/// Textwert für die Dokumentangaben: UTF-16 mit Kennung, als Hex geschrieben.
fn text_string(value: &str) -> String {
    let mut hex = String::from("<FEFF");
    for unit in value.encode_utf16() {
        let _ = write!(hex, "{unit:04X}");
    }
    hex.push('>');
    hex
}

/// `2026-11-19T10:15:00.000Z` → `D:20261119101500Z`.
fn pdf_date(timestamp: &str) -> Option<String> {
    let bytes = timestamp.as_bytes();
    let digits_at = |range: std::ops::Range<usize>| {
        bytes
            .get(range.clone())
            .is_some_and(|part| part.iter().all(u8::is_ascii_digit))
            .then(|| &timestamp[range])
    };
    if bytes.len() < 19 {
        return None;
    }
    Some(format!(
        "D:{}{}{}{}{}{}Z",
        digits_at(0..4)?,
        digits_at(5..7)?,
        digits_at(8..10)?,
        digits_at(11..13)?,
        digits_at(14..16)?,
        digits_at(17..19)?
    ))
}

// ---------- Objekte ----------

/// Die Objekte der Datei; Objekt `n` liegt an Stelle `n - 1`.
#[derive(Default)]
struct Objects {
    bodies: Vec<Vec<u8>>,
}

impl Objects {
    /// Belegt eine Objektnummer, deren Inhalt später folgt.
    fn reserve(&mut self) -> usize {
        self.bodies.push(Vec::new());
        self.bodies.len()
    }

    fn set(&mut self, number: usize, body: String) {
        self.bodies[number - 1] = body.into_bytes();
    }

    fn add(&mut self, body: String) -> usize {
        self.bodies.push(body.into_bytes());
        self.bodies.len()
    }

    /// Fügt einen Datenstrom an; `compress` packt ihn mit Deflate.
    fn add_stream(
        &mut self,
        dictionary: &str,
        data: &[u8],
        compress: bool,
    ) -> Result<usize, ApiError> {
        let packed;
        let (filter, bytes) = if compress {
            packed = deflate(data)?;
            (" /Filter /FlateDecode", packed.as_slice())
        } else {
            ("", data)
        };
        let mut body = format!(
            "<< {dictionary}{filter} /Length {} >>\nstream\n",
            bytes.len()
        )
        .into_bytes();
        body.extend_from_slice(bytes);
        body.extend_from_slice(b"\nendstream");
        self.bodies.push(body);
        Ok(self.bodies.len())
    }

    /// Schreibt die Datei mit Verzeichnis der Objekte und Abschluss.
    fn finish(self, catalog: usize, info: usize) -> Vec<u8> {
        // Kennung der Datei: abgeleitet aus dem Inhalt, damit sie wiederholbar ist.
        let mut hasher = Sha256::new();
        for body in &self.bodies {
            hasher.update(body);
        }
        let id: String = hasher.finalize()[..16]
            .iter()
            .map(|byte| format!("{byte:02X}"))
            .collect();

        let mut file: Vec<u8> = Vec::new();
        // Die zweite Zeile mit Bytes über 127 kennzeichnet die Datei als binär.
        file.extend_from_slice(b"%PDF-1.7\n%\xE2\xE3\xCF\xD3\n");
        let mut offsets = Vec::with_capacity(self.bodies.len());
        for (index, body) in self.bodies.iter().enumerate() {
            offsets.push(file.len());
            file.extend_from_slice(format!("{} 0 obj\n", index + 1).as_bytes());
            file.extend_from_slice(body);
            file.extend_from_slice(b"\nendobj\n");
        }
        let xref_offset = file.len();
        let mut xref = format!("xref\n0 {}\n0000000000 65535 f \n", self.bodies.len() + 1);
        for offset in offsets {
            // Jeder Eintrag ist genau 20 Bytes lang: Leerzeichen und Zeilenende gehören dazu.
            let _ = writeln!(xref, "{offset:010} 00000 n ");
        }
        let _ = write!(
            xref,
            "trailer\n<< /Size {} /Root {catalog} 0 R /Info {info} 0 R /ID [<{id}> <{id}>] >>\n\
             startxref\n{xref_offset}\n%%EOF\n",
            self.bodies.len() + 1
        );
        file.extend_from_slice(xref.as_bytes());
        file
    }
}

// ---------- Schrift ----------

/// Welche Glyphen einer Schrift die Rechnung braucht und für welches Zeichen jede steht.
struct FontUse {
    remapper: GlyphRemapper,
    characters: BTreeMap<u16, char>,
}

fn collect_fonts(document: &Document) -> BTreeMap<FontId, FontUse> {
    let mut fonts: BTreeMap<FontId, FontUse> = BTreeMap::new();
    for page in &document.pages {
        for op in &page.ops {
            let (id, text) = match op {
                Op::Text { font, text, .. } | Op::RotatedText { font, text, .. } => (*font, text),
                _ => continue,
            };
            let usage = fonts.entry(id).or_insert_with(|| FontUse {
                remapper: GlyphRemapper::new(),
                characters: BTreeMap::new(),
            });
            for (character, glyph) in font(id).shape(text) {
                let remapped = usage.remapper.remap(glyph);
                usage.characters.entry(remapped).or_insert(character);
            }
        }
    }
    fonts
}

/// Der Text als Folge der (neuen) Glyphennummern, je vier Hex-Ziffern.
fn encode(text: &str, id: FontId, fonts: &BTreeMap<FontId, FontUse>) -> String {
    let Some(usage) = fonts.get(&id) else {
        return String::new();
    };
    let mut hex = String::new();
    for (_, glyph) in font(id).shape(text) {
        if let Some(remapped) = usage.remapper.get(glyph) {
            let _ = write!(hex, "{remapped:04X}");
        }
    }
    hex
}

/// Sechs Großbuchstaben vor dem Schriftnamen kennzeichnen eine gekürzte Schrift.
fn subset_tag(name: &str, usage: &FontUse) -> String {
    let mut hasher = Sha256::new();
    hasher.update(name.as_bytes());
    for glyph in usage.remapper.remapped_gids() {
        hasher.update(glyph.to_be_bytes());
    }
    hasher.finalize()[..6]
        .iter()
        .map(|byte| char::from(b'A' + byte % 26))
        .collect()
}

/// Zuordnung Glyphe → Zeichen, damit sich der Text suchen und kopieren lässt.
fn to_unicode_map(usage: &FontUse) -> String {
    let mut map = String::from(
        "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n\
         /CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n\
         /CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n\
         1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n",
    );
    let entries: Vec<(u16, char)> = usage
        .characters
        .iter()
        .map(|(glyph, character)| (*glyph, *character))
        .collect();
    // Höchstens 100 Einträge je Block.
    for block in entries.chunks(100) {
        let _ = writeln!(map, "{} beginbfchar", block.len());
        for (glyph, character) in block {
            let _ = write!(map, "<{glyph:04X}> <");
            let mut units = [0u16; 2];
            for unit in character.encode_utf16(&mut units) {
                let _ = write!(map, "{unit:04X}");
            }
            map.push_str(">\n");
        }
        map.push_str("endbfchar\n");
    }
    map.push_str("endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n");
    map
}

/// Bettet eine Schrift ein und liefert die Nummer ihres Schriftobjekts.
fn write_font(objects: &mut Objects, id: FontId, usage: &FontUse) -> Result<usize, ApiError> {
    let font = font(id);
    let subset = subsetter::subset(font.data, 0, &usage.remapper).map_err(|_| failed())?;
    let units_per_em = f32::from(font.units_per_em());
    let scale = |value: f32| (value * 1000.0 / units_per_em).round() as i32;

    let name = format!(
        "{}+{}",
        subset_tag(font.postscript_name, usage),
        font.postscript_name
    );
    let file = objects.add_stream(&format!("/Length1 {}", subset.len()), &subset, true)?;
    let bounding_box = font.bounding_box();
    let descriptor = objects.add(format!(
        "<< /Type /FontDescriptor /FontName /{name} /Flags 4 \
         /FontBBox [{} {} {} {}] /ItalicAngle 0 /Ascent {} /Descent {} /CapHeight {} \
         /StemV {} /FontFile2 {file} 0 R >>",
        scale(f32::from(bounding_box[0])),
        scale(f32::from(bounding_box[1])),
        scale(f32::from(bounding_box[2])),
        scale(f32::from(bounding_box[3])),
        scale(f32::from(font.ascender())),
        scale(f32::from(font.descender())),
        scale(f32::from(font.cap_height())),
        if id == FontId::Bold { 140 } else { 80 },
    ));

    // Dickten in der Reihenfolge der neuen Glyphennummern, beginnend bei 0.
    let widths: Vec<String> = usage
        .remapper
        .remapped_gids()
        .map(|glyph| scale(f32::from(font.advance(glyph))).to_string())
        .collect();
    let descendant = objects.add(format!(
        "<< /Type /Font /Subtype /CIDFontType2 /BaseFont /{name} \
         /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> \
         /FontDescriptor {descriptor} 0 R /DW 1000 /W [0 [{}]] /CIDToGIDMap /Identity >>",
        widths.join(" ")
    ));
    let to_unicode = objects.add_stream("", to_unicode_map(usage).as_bytes(), true)?;
    Ok(objects.add(format!(
        "<< /Type /Font /Subtype /Type0 /BaseFont /{name} /Encoding /Identity-H \
         /DescendantFonts [{descendant} 0 R] /ToUnicode {to_unicode} 0 R >>"
    )))
}

// ---------- Logo ----------

fn write_logo(objects: &mut Objects, logo: &LogoImage) -> Result<usize, ApiError> {
    let image = |width: u32, height: u32| {
        format!(
            "/Type /XObject /Subtype /Image /Width {width} /Height {height} /BitsPerComponent 8"
        )
    };
    match logo.kind {
        // Ein JPEG kommt unverändert in die Datei.
        ImageKind::Jpeg => {
            let color_space = if logo.components == 1 {
                "/DeviceGray"
            } else {
                "/DeviceRGB"
            };
            let size = image(logo.pixel_width, logo.pixel_height);
            objects.add_stream(
                &format!("{size} /ColorSpace {color_space} /Filter /DCTDecode"),
                &logo.data,
                false,
            )
        }
        ImageKind::Png => {
            let decoded = decode_png(&logo.data).map_err(|_| failed())?;
            // Maßgeblich sind die Maße der entpackten Bilddaten.
            let size = image(decoded.width, decoded.height);
            let mask = match decoded.alpha.as_deref() {
                Some(alpha) => Some(objects.add_stream(
                    &format!("{size} /ColorSpace /DeviceGray"),
                    alpha,
                    true,
                )?),
                None => None,
            };
            let mask = mask
                .map(|number| format!(" /SMask {number} 0 R"))
                .unwrap_or_default();
            objects.add_stream(
                &format!("{size} /ColorSpace /DeviceRGB{mask}"),
                &decoded.rgb,
                true,
            )
        }
    }
}

// ---------- Seiten ----------

fn font_name(id: FontId) -> String {
    format!("F{}", id.index() + 1)
}

/// Die Zeichenbefehle einer Seite. Das PDF misst von unten, der Satz von oben.
fn page_content(page: &Page, fonts: &BTreeMap<FontId, FontUse>) -> String {
    let mut content = String::new();
    for op in &page.ops {
        match op {
            Op::Text {
                x,
                y,
                size,
                font: id,
                color: fill,
                text,
            } => {
                let glyphs = encode(text, *id, fonts);
                if glyphs.is_empty() {
                    continue;
                }
                let _ = writeln!(
                    content,
                    "BT /{} {} Tf {} rg 1 0 0 1 {} {} Tm <{glyphs}> Tj ET",
                    font_name(*id),
                    num(*size),
                    color(*fill),
                    num(*x),
                    num(PAGE_HEIGHT - y),
                );
            }
            Op::RotatedText {
                x,
                y,
                angle,
                size,
                font: id,
                color: fill,
                text,
            } => {
                let glyphs = encode(text, *id, fonts);
                if glyphs.is_empty() {
                    continue;
                }
                let (sin, cos) = angle.to_radians().sin_cos();
                let _ = writeln!(
                    content,
                    "BT /{} {} Tf {} rg {} {} {} {} {} {} Tm <{glyphs}> Tj ET",
                    font_name(*id),
                    num(*size),
                    color(*fill),
                    number(cos, 5),
                    number(sin, 5),
                    number(-sin, 5),
                    number(cos, 5),
                    num(*x),
                    num(PAGE_HEIGHT - y),
                );
            }
            Op::Rect {
                x,
                y,
                width,
                height,
                color: fill,
            } => {
                let _ = writeln!(
                    content,
                    "{} rg {} {} {} {} re f",
                    color(*fill),
                    num(*x),
                    number(PAGE_HEIGHT - y - height, 3),
                    number(*width, 3),
                    number(*height, 3),
                );
            }
            Op::Line {
                x1,
                y1,
                x2,
                y2,
                width,
                color: stroke,
            } => {
                let _ = writeln!(
                    content,
                    "{} RG {} w {} {} m {} {} l S",
                    color(*stroke),
                    num(*width),
                    num(*x1),
                    num(PAGE_HEIGHT - y1),
                    num(*x2),
                    num(PAGE_HEIGHT - y2),
                );
            }
            Op::Logo {
                x,
                y,
                width,
                height,
            } => {
                let _ = writeln!(
                    content,
                    "q {} 0 0 {} {} {} cm /Im1 Do Q",
                    num(*width),
                    num(*height),
                    num(*x),
                    num(PAGE_HEIGHT - y - height),
                );
            }
            Op::Image {
                index,
                x,
                y,
                width,
                height,
            } => {
                let _ = writeln!(
                    content,
                    "q {} 0 0 {} {} {} cm /Ph{} Do Q",
                    num(*width),
                    num(*height),
                    num(*x),
                    num(PAGE_HEIGHT - y - height),
                    index + 1,
                );
            }
        }
    }
    content
}

/// Schreibt das PDF einer gesetzten Rechnung.
pub fn write_pdf(document: &Document) -> Result<Vec<u8>, ApiError> {
    let fonts = collect_fonts(document);
    let mut objects = Objects::default();
    let catalog = objects.reserve();
    let pages = objects.reserve();

    let mut resources = String::from("/Font <<");
    for (id, usage) in &fonts {
        let number = write_font(&mut objects, *id, usage)?;
        let _ = write!(resources, " /{} {number} 0 R", font_name(*id));
    }
    resources.push_str(" >>");

    let places_logo = document
        .pages
        .iter()
        .any(|page| page.ops.iter().any(|op| matches!(op, Op::Logo { .. })));
    let mut xobjects = String::new();
    if let (true, Some(logo)) = (places_logo, document.logo.as_ref()) {
        let number = write_logo(&mut objects, logo)?;
        let _ = write!(xobjects, " /Im1 {number} 0 R");
    }
    for (index, img) in document.images.iter().enumerate() {
        let used = document.pages.iter().any(|page| {
            page.ops
                .iter()
                .any(|op| matches!(op, Op::Image { index: idx, .. } if *idx == index))
        });
        if used {
            let number = write_logo(&mut objects, img)?;
            let _ = write!(xobjects, " /Ph{} {number} 0 R", index + 1);
        }
    }
    if !xobjects.is_empty() {
        let _ = write!(resources, " /XObject <<{xobjects} >>");
    }

    let mut kids = Vec::with_capacity(document.pages.len());
    for page in &document.pages {
        let content = objects.add_stream("", page_content(page, &fonts).as_bytes(), true)?;
        let number = objects.add(format!(
            "<< /Type /Page /Parent {pages} 0 R /MediaBox [0 0 {} {}] \
             /Resources << {resources} >> /Contents {content} 0 R >>",
            num(PAGE_WIDTH),
            num(PAGE_HEIGHT)
        ));
        kids.push(format!("{number} 0 R"));
    }
    objects.set(
        pages,
        format!(
            "<< /Type /Pages /Kids [{}] /Count {} >>",
            kids.join(" "),
            kids.len()
        ),
    );
    objects.set(
        catalog,
        format!(
            "<< /Type /Catalog /Pages {pages} 0 R /Lang (de-DE) \
             /ViewerPreferences << /DisplayDocTitle true >> >>"
        ),
    );

    let mut info = format!(
        "<< /Title {} /Creator {} /Producer {}",
        text_string(&document.title),
        text_string("Werkstatt Motion"),
        text_string(&format!("Werkstatt Motion (Satz {LAYOUT_VERSION})")),
    );
    if !document.author.is_empty() {
        let _ = write!(info, " /Author {}", text_string(&document.author));
    }
    if let Some(date) = document.created_at.as_deref().and_then(pdf_date) {
        let _ = write!(info, " /CreationDate ({date}) /ModDate ({date})");
    }
    info.push_str(" >>");
    let info = objects.add(info);

    Ok(objects.finish(catalog, info))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::invoice::image::tests::{sample_jpeg_header, sample_png};
    use crate::invoice::layout::layout;
    use crate::invoice::layout::tests::{item, source};
    use crate::invoice::model::LogoAsset;
    use std::io::Read as _;

    fn find(haystack: &[u8], needle: &[u8], from: usize) -> Option<usize> {
        haystack[from..]
            .windows(needle.len())
            .position(|window| window == needle)
            .map(|position| position + from)
    }

    fn count(haystack: &[u8], needle: &[u8]) -> usize {
        let mut count = 0;
        let mut from = 0;
        while let Some(position) = find(haystack, needle, from) {
            count += 1;
            from = position + needle.len();
        }
        count
    }

    /// Alle mit Deflate gepackten Datenströme der Datei, entpackt.
    pub(crate) fn inflated_streams(pdf: &[u8]) -> Vec<Vec<u8>> {
        let mut streams = Vec::new();
        let mut from = 0;
        while let Some(start) = find(pdf, b">>\nstream\n", from) {
            let data_start = start + b">>\nstream\n".len();
            let dictionary_start = pdf[..start]
                .windows(2)
                .rposition(|window| window == b"<<")
                .unwrap();
            let dictionary = String::from_utf8_lossy(&pdf[dictionary_start..start]).into_owned();
            let length: usize = dictionary
                .rsplit("/Length ")
                .next()
                .unwrap()
                .trim()
                .parse()
                .unwrap();
            let data = &pdf[data_start..data_start + length];
            assert_eq!(
                &pdf[data_start + length..data_start + length + 10],
                b"\nendstream"
            );
            if dictionary.contains("/FlateDecode") {
                let mut inflated = Vec::new();
                flate2::read::ZlibDecoder::new(data)
                    .read_to_end(&mut inflated)
                    .unwrap();
                streams.push(inflated);
            }
            from = data_start + length;
        }
        streams
    }

    #[test]
    fn zahlen_ohne_ueberfluessige_stellen() {
        assert_eq!(num(70.866_14), "70.87");
        assert_eq!(num(10.0), "10");
        assert_eq!(num(0.5), "0.5");
        assert_eq!(num(-0.001), "0");
        assert_eq!(num(-12.345), "-12.35");
        assert_eq!(num(f32::NAN), "0");
        assert_eq!(number(0.819_152, 5), "0.81915");
        assert_eq!(number(100.0, 0), "100");
        assert_eq!(color(Rgb(255, 0, 128)), "1 0 0.502");
    }

    #[test]
    fn datum_fuer_die_dokumentangaben() {
        assert_eq!(
            pdf_date("2026-11-19T10:15:00.000Z").as_deref(),
            Some("D:20261119101500Z")
        );
        assert_eq!(pdf_date("2026-11-19"), None);
        assert_eq!(pdf_date("kein Zeitstempel!!!!"), None);
        assert_eq!(text_string("Aä€"), "<FEFF004100E420AC>");
    }

    #[test]
    fn datei_hat_gueltiges_geruest() {
        let pdf = write_pdf(&layout(&source())).unwrap();
        assert!(pdf.starts_with(b"%PDF-1.7\n"));
        assert!(pdf.ends_with(b"%%EOF\n"));

        // „startxref“ zeigt auf das Verzeichnis, und jeder Eintrag darin auf sein Objekt.
        let startxref = find(&pdf, b"startxref\n", 0).unwrap();
        let tail = String::from_utf8_lossy(&pdf[startxref + 10..]).into_owned();
        let xref_offset: usize = tail.lines().next().unwrap().parse().unwrap();
        assert_eq!(&pdf[xref_offset..xref_offset + 5], b"xref\n");

        let table = String::from_utf8_lossy(&pdf[xref_offset..startxref]).into_owned();
        let mut lines = table.lines();
        assert_eq!(lines.next(), Some("xref"));
        let size: usize = lines
            .next()
            .unwrap()
            .strip_prefix("0 ")
            .unwrap()
            .parse()
            .unwrap();
        assert_eq!(lines.next(), Some("0000000000 65535 f "));
        for number in 1..size {
            let entry = lines.next().unwrap();
            assert_eq!(
                entry.len(),
                19,
                "Einträge sind mit Zeilenende genau 20 Bytes lang"
            );
            let offset: usize = entry[..10].parse().unwrap();
            let expected = format!("{number} 0 obj\n");
            assert_eq!(
                &pdf[offset..offset + expected.len()],
                expected.as_bytes(),
                "Objekt {number}"
            );
        }
        assert!(table.contains(&format!("/Size {size}")));
        assert_eq!(count(&pdf, b" 0 obj\n"), size - 1);
        assert_eq!(count(&pdf, b"\nendobj\n"), size - 1);
        assert_eq!(count(&pdf, b"/Type /Catalog"), 1);
        assert_eq!(count(&pdf, b"/Type /Page "), 1);
    }

    #[test]
    fn gleiche_rechnung_ergibt_dieselben_bytes() {
        let first = write_pdf(&layout(&source())).unwrap();
        let second = write_pdf(&layout(&source())).unwrap();
        assert_eq!(first, second);

        // Ändert sich der Inhalt, ändert sich die Datei samt ihrer Kennung.
        let mut changed = source();
        changed
            .doc
            .items
            .push(item("Kleinmaterial", 1000, "", 1250));
        assert_ne!(write_pdf(&layout(&changed)).unwrap(), first);
    }

    #[test]
    fn schrift_ist_eingebettet_und_gekuerzt() {
        let pdf = write_pdf(&layout(&source())).unwrap();
        assert_eq!(count(&pdf, b"/Subtype /Type0"), 2);
        assert_eq!(count(&pdf, b"/Subtype /CIDFontType2"), 2);
        assert_eq!(count(&pdf, b"/FontFile2"), 2);
        assert!(find(&pdf, b"+NotoSans-Regular", 0).is_some());
        assert!(find(&pdf, b"+NotoSans-Bold", 0).is_some());
        // Zwei vollständige Schriften wären rund 400 KB; gekürzt bleibt die ganze
        // Rechnung klein genug für jede E-Mail.
        assert!(pdf.len() < 80_000, "{} Bytes", pdf.len());
        assert!(pdf.len() > 5_000);
    }

    #[test]
    fn text_laesst_sich_suchen_und_kopieren() {
        let document = layout(&source());
        let fonts = collect_fonts(&document);
        let regular = &fonts[&FontId::Regular];
        // Jede benutzte Glyphe kennt ihr Zeichen, auch „ş“ und „ı“ aus dem Kundennamen.
        for needed in "AyşeYıldız€".chars() {
            assert!(
                regular
                    .characters
                    .values()
                    .any(|character| *character == needed),
                "{needed} fehlt in der Zuordnung"
            );
        }
        let map = to_unicode_map(regular);
        assert!(map.contains("beginbfchar"));
        assert!(map.contains("<015F>"), "ş (U+015F)");
        assert!(map.contains("<20AC>"), "€ (U+20AC)");

        // Die Zuordnung steht auch wirklich in der Datei, und die Seite schreibt Text.
        let pdf = write_pdf(&document).unwrap();
        let streams = inflated_streams(&pdf);
        assert!(streams
            .iter()
            .any(|stream| find(stream, b"beginbfchar", 0).is_some()));
        let page = streams
            .iter()
            .find(|stream| stream.starts_with(b"BT ") || find(stream, b" Tj ET", 0).is_some())
            .expect("Seiteninhalt");
        assert!(count(page, b" Tj ET") > 30);
        assert!(find(page, b" re f", 0).is_some());
    }

    #[test]
    fn dokumentangaben_tragen_nummer_betrieb_und_datum() {
        let pdf = write_pdf(&layout(&source())).unwrap();
        let title = text_string("Rechnung RE-2026-0012");
        assert!(find(&pdf, format!("/Title {title}").as_bytes(), 0).is_some());
        let author = text_string("Kfz-Werkstatt Müller");
        assert!(find(&pdf, format!("/Author {author}").as_bytes(), 0).is_some());
        assert!(find(&pdf, b"/CreationDate (D:20261119101500Z)", 0).is_some());

        // Ein Entwurf hat noch keinen Zeitpunkt.
        let mut draft = source();
        draft.issued_at = None;
        let pdf = write_pdf(&layout(&draft)).unwrap();
        assert!(find(&pdf, b"/CreationDate", 0).is_none());
    }

    #[test]
    fn mehrere_seiten_teilen_sich_schrift_und_logo() {
        let mut src = source();
        src.doc.items = (1..=70)
            .map(|index| item(&format!("Position {index}"), 1000, "Stk", 1500))
            .collect();
        src.logo = Some(LogoAsset {
            sha256: "png".to_string(),
            mime: "image/png".to_string(),
            data: sample_png(120, 40),
        });
        let document = layout(&src);
        let pdf = write_pdf(&document).unwrap();
        assert_eq!(count(&pdf, b"/Type /Page "), document.pages.len());
        assert!(find(
            &pdf,
            format!("/Count {}", document.pages.len()).as_bytes(),
            0
        )
        .is_some());
        assert_eq!(count(&pdf, b"/FontFile2"), 2);
        // Das Logo liegt einmal in der Datei, mit seiner Maske für die Durchsicht.
        assert_eq!(count(&pdf, b"/Subtype /Image"), 2);
        assert_eq!(count(&pdf, b"/SMask"), 1);
        assert_eq!(
            count(&pdf, b"/Im1 Do"),
            0,
            "Befehle stehen gepackt im Datenstrom"
        );
        let streams = inflated_streams(&pdf);
        assert_eq!(
            streams
                .iter()
                .filter(|stream| find(stream, b"/Im1 Do", 0).is_some())
                .count(),
            1,
            "das Logo steht nur auf der ersten Seite"
        );
    }

    #[test]
    fn jpeg_logo_kommt_unveraendert_in_die_datei() {
        let mut src = source();
        let jpeg = sample_jpeg_header(200, 80, 3);
        src.logo = Some(LogoAsset {
            sha256: "jpeg".to_string(),
            mime: "image/jpeg".to_string(),
            data: jpeg.clone(),
        });
        let pdf = write_pdf(&layout(&src)).unwrap();
        assert!(find(&pdf, b"/Filter /DCTDecode", 0).is_some());
        assert!(find(&pdf, b"/Width 200 /Height 80", 0).is_some());
        assert!(find(&pdf, &jpeg, 0).is_some());
        assert_eq!(count(&pdf, b"/SMask"), 0);
    }

    #[test]
    fn wasserzeichen_wird_gedreht_geschrieben() {
        let mut src = source();
        src.number = None;
        src.watermark = Some("ENTWURF");
        let pdf = write_pdf(&layout(&src)).unwrap();
        let streams = inflated_streams(&pdf);
        // cos 35° = 0,81915 und sin 35° = 0,57358 stehen in der Textmatrix.
        assert!(streams
            .iter()
            .any(|stream| find(stream, b"0.81915 0.57358 -0.57358 0.81915", 0).is_some()));
    }
}
