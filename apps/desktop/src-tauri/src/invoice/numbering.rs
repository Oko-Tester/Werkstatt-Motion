//! Rechnungsnummern. Das Format ist frei wählbar, z. B. `RE-{JJJJ}-{NNNN}`:
//! `{JJJJ}` und `{JJ}` stehen für das Jahr des Rechnungsdatums, `{NNNN}` für die
//! fortlaufende Zahl (so viele `N`, wie sie mindestens Stellen haben soll).
//! Steht das Jahr im Format, beginnt die Zählung jedes Jahr neu bei 1.

use crate::error::ApiError;

const MAX_FORMAT_CHARS: usize = 40;
const MAX_COUNTER_DIGITS: usize = 9;
/// Höchster Zählerstand; darüber würde die Nummer nicht mehr in die Spalte passen.
pub const MAX_COUNTER: i64 = 999_999_999;

#[derive(Debug, Clone, PartialEq, Eq)]
enum Part {
    Literal(String),
    Year4,
    Year2,
    Counter(usize),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NumberFormat {
    parts: Vec<Part>,
}

fn invalid(message: &str) -> ApiError {
    ApiError::validation("numberFormat", message)
}

impl NumberFormat {
    /// Liest ein Format. Genau ein Zähler ist Pflicht; erlaubt sind sonst
    /// Buchstaben, Ziffern und die Trennzeichen `-`, `/`, `_` und `.`.
    pub fn parse(format: &str) -> Result<Self, ApiError> {
        let format = format.trim();
        if format.is_empty() {
            return Err(invalid("Das Nummernformat darf nicht leer sein"));
        }
        if format.chars().count() > MAX_FORMAT_CHARS {
            return Err(invalid("Das Nummernformat ist zu lang"));
        }

        let mut parts = Vec::new();
        let mut literal = String::new();
        let mut counters = 0;
        let mut rest = format;
        while let Some(first) = rest.chars().next() {
            if first == '{' {
                let Some(end) = rest.find('}') else {
                    return Err(invalid("Im Nummernformat fehlt eine schließende Klammer }"));
                };
                let token = &rest[1..end];
                let part = match token {
                    "JJJJ" => Part::Year4,
                    "JJ" => Part::Year2,
                    _ if !token.is_empty()
                        && token.len() <= MAX_COUNTER_DIGITS
                        && token.bytes().all(|byte| byte == b'N') =>
                    {
                        counters += 1;
                        Part::Counter(token.len())
                    }
                    _ => {
                        return Err(invalid(
                            "Unbekannter Platzhalter. Erlaubt sind {JJJJ}, {JJ} und {NNNN}",
                        ))
                    }
                };
                if !literal.is_empty() {
                    parts.push(Part::Literal(std::mem::take(&mut literal)));
                }
                parts.push(part);
                rest = &rest[end + 1..];
            } else {
                if !(first.is_alphanumeric() || matches!(first, '-' | '/' | '_' | '.')) {
                    return Err(invalid(
                        "Erlaubt sind Buchstaben, Ziffern und die Zeichen - / _ .",
                    ));
                }
                literal.push(first);
                rest = &rest[first.len_utf8()..];
            }
        }
        if !literal.is_empty() {
            parts.push(Part::Literal(literal));
        }
        if counters != 1 {
            return Err(invalid(
                "Das Nummernformat braucht genau eine fortlaufende Zahl, z. B. {NNNN}",
            ));
        }
        Ok(Self { parts })
    }

    /// Setzt Jahr und Zählerstand ein.
    pub fn render(&self, year: i32, counter: i64) -> String {
        let mut number = String::new();
        for part in &self.parts {
            match part {
                Part::Literal(text) => number.push_str(text),
                Part::Year4 => number.push_str(&format!("{year:04}")),
                Part::Year2 => number.push_str(&format!("{:02}", year.rem_euclid(100))),
                Part::Counter(width) => {
                    let width = *width;
                    number.push_str(&format!("{counter:0width$}"));
                }
            }
        }
        number
    }

    /// Der Nummernkreis: das Jahr, wenn es im Format steht, sonst ein einziger Kreis.
    pub fn series(&self, year: i32) -> String {
        if self
            .parts
            .iter()
            .any(|part| matches!(part, Part::Year4 | Part::Year2))
        {
            format!("{year:04}")
        } else {
            String::new()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::ErrorCode;

    #[test]
    fn standardformat_mit_jahr_und_vier_stellen() {
        let format = NumberFormat::parse("RE-{JJJJ}-{NNNN}").unwrap();
        assert_eq!(format.render(2026, 1), "RE-2026-0001");
        assert_eq!(format.render(2026, 137), "RE-2026-0137");
        // Mehr Rechnungen als Stellen: die Nummer wird länger, nie abgeschnitten.
        assert_eq!(format.render(2026, 12345), "RE-2026-12345");
        assert_eq!(format.series(2026), "2026");
        assert_eq!(format.series(2027), "2027");
    }

    #[test]
    fn weitere_formate() {
        let short_year = NumberFormat::parse("{JJ}/{NNN}").unwrap();
        assert_eq!(short_year.render(2026, 7), "26/007");
        assert_eq!(short_year.series(2026), "2026");

        let plain = NumberFormat::parse(" {NNNNN} ").unwrap();
        assert_eq!(plain.render(2026, 42), "00042");
        // Ohne Jahr gibt es nur einen Nummernkreis, der nie neu beginnt.
        assert_eq!(plain.series(2026), "");
        assert_eq!(plain.series(2027), "");

        let prefixed = NumberFormat::parse("Müller.R_{N}").unwrap();
        assert_eq!(prefixed.render(2026, 5), "Müller.R_5");
    }

    #[test]
    fn ungueltige_formate_werden_mit_begruendung_abgelehnt() {
        for format in [
            "",
            "   ",
            "RE-{JJJJ}",
            "{NNNN}-{NN}",
            "RE {NNNN}",
            "RE-{MM}-{NNNN}",
            "RE-{NNNN",
            "RE-{}-{NNNN}",
            "RE#{NNNN}",
            "{NNNNNNNNNN}",
            "ABCDEFGHIJKLMNOPQRSTUVWXYZABCDEFGHIJKLMN{NNNN}",
        ] {
            let err = NumberFormat::parse(format).unwrap_err();
            assert_eq!(err.code, ErrorCode::Validation, "{format}");
            assert_eq!(err.field.as_deref(), Some("numberFormat"), "{format}");
        }
    }
}
