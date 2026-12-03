//! Die Schrift der Rechnung: Noto Sans (Apache-Lizenz 2.0), fest in die App
//! eingebaut. Damit sieht jede Rechnung auf jedem Rechner gleich aus, und Namen wie
//! „Kovačević“ oder „Yıldız“ werden richtig gesetzt. Dieselben Maße dienen dem PDF
//! und der Vorschau.

use std::fmt::Write as _;
use std::sync::OnceLock;

use ttf_parser::{Face, GlyphId, OutlineBuilder};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum FontId {
    Regular,
    Bold,
}

impl FontId {
    pub fn index(self) -> usize {
        match self {
            FontId::Regular => 0,
            FontId::Bold => 1,
        }
    }
}

pub struct Font {
    /// Die vollständige Schriftdatei; ins PDF kommt nur der benutzte Teil.
    pub data: &'static [u8],
    /// Name der Schrift im PDF.
    pub postscript_name: &'static str,
    face: Face<'static>,
    units_per_em: u16,
    fallback: u16,
}

static FONTS: OnceLock<[Font; 2]> = OnceLock::new();

fn load(data: &'static [u8], postscript_name: &'static str) -> Font {
    // Die Schrift ist Teil des Programms; lässt sie sich nicht lesen, ist der Bau
    // defekt, und das deckt schon der erste Test auf.
    let face = Face::parse(data, 0).expect("eingebaute Schrift ist lesbar");
    let units_per_em = face.units_per_em();
    let fallback = face.glyph_index('?').map(|glyph| glyph.0).unwrap_or(0);
    Font {
        data,
        postscript_name,
        face,
        units_per_em,
        fallback,
    }
}

pub fn font(id: FontId) -> &'static Font {
    let fonts = FONTS.get_or_init(|| {
        [
            load(ttf_noto_sans::REGULAR, "NotoSans-Regular"),
            load(ttf_noto_sans::BOLD, "NotoSans-Bold"),
        ]
    });
    &fonts[id.index()]
}

/// Zeichen, die nie gedruckt werden: Steuerzeichen, weiche Trennstriche und
/// unsichtbare Formatzeichen.
fn is_invisible(character: char) -> bool {
    character.is_control()
        || matches!(
            character,
            '\u{00AD}' | '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2060}' | '\u{FEFF}'
        )
}

impl Font {
    pub fn units_per_em(&self) -> u16 {
        self.units_per_em
    }

    /// Maße in Schrifteinheiten, wie sie das PDF im Schriftbeschrieb braucht.
    pub fn ascender(&self) -> i16 {
        self.face.ascender()
    }

    pub fn descender(&self) -> i16 {
        self.face.descender()
    }

    pub fn cap_height(&self) -> i16 {
        self.face
            .capital_height()
            .unwrap_or_else(|| (f32::from(self.face.ascender()) * 0.7) as i16)
    }

    pub fn bounding_box(&self) -> [i16; 4] {
        let rect = self.face.global_bounding_box();
        [rect.x_min, rect.y_min, rect.x_max, rect.y_max]
    }

    /// Hat die Schrift ein eigenes Zeichen dafür?
    #[cfg(test)]
    pub fn has_glyph(&self, character: char) -> bool {
        self.face.glyph_index(character).is_some()
    }

    /// Die Glyphen eines Textes, jede mit dem Zeichen, für das sie steht.
    /// Tabulatoren und geschützte Leerzeichen werden zu Leerzeichen, unsichtbare
    /// Zeichen entfallen, Unbekanntes wird zu „?“.
    pub fn shape(&self, text: &str) -> Vec<(char, u16)> {
        text.chars()
            .filter_map(|character| {
                let character = match character {
                    '\t' | '\u{00A0}' | '\u{202F}' | '\u{2009}' => ' ',
                    other => other,
                };
                if is_invisible(character) {
                    return None;
                }
                Some(match self.face.glyph_index(character) {
                    Some(glyph) => (character, glyph.0),
                    None => ('?', self.fallback),
                })
            })
            .collect()
    }

    pub fn glyphs(&self, text: &str) -> Vec<u16> {
        self.shape(text)
            .into_iter()
            .map(|(_, glyph)| glyph)
            .collect()
    }

    /// Dickte einer Glyphe in Schrifteinheiten.
    pub fn advance(&self, glyph: u16) -> u16 {
        self.face.glyph_hor_advance(GlyphId(glyph)).unwrap_or(0)
    }

    /// Breite eines Textes in Punkt bei der gegebenen Schriftgröße.
    pub fn width(&self, text: &str, size: f32) -> f32 {
        let units: u32 = self
            .glyphs(text)
            .into_iter()
            .map(|glyph| u32::from(self.advance(glyph)))
            .sum();
        units as f32 * size / f32::from(self.units_per_em)
    }

    /// Umriss einer Glyphe als SVG-Pfad in Schrifteinheiten (y nach oben), für die
    /// Vorschau. Leere Glyphen wie das Leerzeichen haben keinen Umriss.
    pub fn outline(&self, glyph: u16) -> Option<String> {
        let mut builder = SvgPath(String::new());
        self.face.outline_glyph(GlyphId(glyph), &mut builder)?;
        (!builder.0.is_empty()).then_some(builder.0)
    }
}

struct SvgPath(String);

fn coordinate(value: f32) -> String {
    let rounded = (value * 10.0).round() / 10.0;
    if rounded.fract() == 0.0 {
        format!("{}", rounded as i32)
    } else {
        format!("{rounded:.1}")
    }
}

impl OutlineBuilder for SvgPath {
    fn move_to(&mut self, x: f32, y: f32) {
        let _ = write!(self.0, "M{} {}", coordinate(x), coordinate(y));
    }

    fn line_to(&mut self, x: f32, y: f32) {
        let _ = write!(self.0, "L{} {}", coordinate(x), coordinate(y));
    }

    fn quad_to(&mut self, x1: f32, y1: f32, x: f32, y: f32) {
        let _ = write!(
            self.0,
            "Q{} {} {} {}",
            coordinate(x1),
            coordinate(y1),
            coordinate(x),
            coordinate(y)
        );
    }

    fn curve_to(&mut self, x1: f32, y1: f32, x2: f32, y2: f32, x: f32, y: f32) {
        let _ = write!(
            self.0,
            "C{} {} {} {} {} {}",
            coordinate(x1),
            coordinate(y1),
            coordinate(x2),
            coordinate(y2),
            coordinate(x),
            coordinate(y)
        );
    }

    fn close(&mut self) {
        self.0.push('Z');
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn beide_schnitte_sind_lesbar_und_unterscheiden_sich() {
        let regular = font(FontId::Regular);
        let bold = font(FontId::Bold);
        assert_eq!(regular.postscript_name, "NotoSans-Regular");
        assert_eq!(bold.postscript_name, "NotoSans-Bold");
        assert!(regular.units_per_em() >= 1000);
        assert!(regular.ascender() > 0 && regular.descender() < 0);
        assert!(regular.cap_height() > 0);
        // Fett läuft breiter als normal.
        assert!(bold.width("Gesamtbetrag", 10.0) > regular.width("Gesamtbetrag", 10.0));
    }

    #[test]
    fn schrift_kennt_die_zeichen_des_werkstattalltags() {
        let needed = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789\
                      ÄÖÜäöüß€§°%&+-–—·•×/()[]:;,.!?\"'„“”‚‘’@#*=<>²³½\
                      ĆćČčĐđŠšŽžŁłŃńŚśŹźŻżĄąĘęÓóŞşĞğİıÇçÑñÉéÈèÊêÁáÀàÂâÅåØøÆæŐőŰűŘřŤťĎďŇňŮů";
        for id in [FontId::Regular, FontId::Bold] {
            let missing: String = needed
                .chars()
                .filter(|character| !font(id).has_glyph(*character))
                .collect();
            assert!(missing.is_empty(), "In {id:?} fehlen Zeichen: {missing}");
        }
    }

    #[test]
    fn ziffern_sind_gleich_breit() {
        // Voraussetzung dafür, dass Beträge in den Spalten sauber untereinander stehen.
        for id in [FontId::Regular, FontId::Bold] {
            let font = font(id);
            let widths: Vec<u16> = "0123456789"
                .chars()
                .map(|digit| font.advance(font.glyphs(&digit.to_string())[0]))
                .collect();
            assert!(
                widths.iter().all(|width| *width == widths[0] && *width > 0),
                "{id:?}: {widths:?}"
            );
        }
    }

    #[test]
    fn breite_waechst_mit_text_und_groesse() {
        let font = font(FontId::Regular);
        assert_eq!(font.width("", 10.0), 0.0);
        let single = font.width("486,50 €", 10.0);
        assert!(single > 20.0 && single < 60.0, "{single}");
        assert!((font.width("486,50 €", 20.0) - single * 2.0).abs() < 0.001);
        assert!(
            (font.width("486,50 €486,50 €", 10.0) - single * 2.0).abs() < 0.001,
            "ohne Unterschneidung addieren sich die Breiten"
        );
    }

    #[test]
    fn unsichtbare_und_unbekannte_zeichen() {
        let font = font(FontId::Regular);
        // Tabulator und geschütztes Leerzeichen zählen als Leerzeichen.
        assert_eq!(font.glyphs("a\tb"), font.glyphs("a b"));
        assert_eq!(font.glyphs("a\u{00A0}b"), font.glyphs("a b"));
        // Steuerzeichen und weiche Trennstriche fallen weg.
        assert_eq!(
            font.glyphs("Brems\u{00AD}beläge\u{0007}"),
            font.glyphs("Bremsbeläge")
        );
        // Was die Schrift nicht kennt, wird zum Fragezeichen statt zu einer Lücke.
        assert_eq!(font.glyphs("車"), font.glyphs("?"));
        assert_ne!(font.glyphs("?")[0], 0);
    }

    #[test]
    fn umrisse_fuer_die_vorschau() {
        let font = font(FontId::Regular);
        let glyph = font.glyphs("R")[0];
        let path = font.outline(glyph).expect("R hat einen Umriss");
        assert!(path.starts_with('M') && path.ends_with('Z'));
        assert!(!path.contains("NaN") && !path.contains("inf"));
        // Das Leerzeichen hat eine Breite, aber keinen Umriss.
        let space = font.glyphs(" ")[0];
        assert!(font.advance(space) > 0);
        assert!(font.outline(space).is_none());
    }
}
