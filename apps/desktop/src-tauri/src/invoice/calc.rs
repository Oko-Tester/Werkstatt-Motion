//! Rechenregeln der Rechnung. Alles in ganzen Zahlen: Cent, Tausendstel und
//! Hundertstel Prozent. Gerundet wird kaufmännisch (ab der Hälfte vom Nullpunkt weg).

use serde::Serialize;

use super::model::{InvoiceItem, TaxMode};

/// Teilt und rundet kaufmännisch. Der Nenner muss positiv sein.
pub fn div_round(numerator: i128, denominator: i128) -> i64 {
    debug_assert!(denominator > 0);
    let doubled = numerator * 2;
    let quotient = if doubled >= 0 {
        (doubled + denominator) / (denominator * 2)
    } else {
        (doubled - denominator) / (denominator * 2)
    };
    quotient.clamp(i128::from(i64::MIN), i128::from(i64::MAX)) as i64
}

/// Menge mal Einzelpreis, auf ganze Cent gerundet.
pub fn line_total(quantity_milli: i64, unit_price_cents: i64) -> i64 {
    div_round(
        i128::from(quantity_milli) * i128::from(unit_price_cents),
        1000,
    )
}

/// Umsatzsteuer eines Steuersatzes: Bemessungsgrundlage und Steuerbetrag.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaxLine {
    pub rate_bp: i64,
    pub net_cents: i64,
    pub tax_cents: i64,
}

/// Summen einer Rechnung. `line_totals` läuft parallel zu den Positionen.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Totals {
    pub line_totals: Vec<i64>,
    pub net_cents: i64,
    pub tax_cents: i64,
    pub gross_cents: i64,
    /// Je Steuersatz eine Zeile, höchster Satz zuerst. Leer für Kleinunternehmer.
    pub tax_lines: Vec<TaxLine>,
}

/// Berechnet die Summen. Die Steuer wird je Steuersatz aus der Summe aller
/// Positionen dieses Satzes gerechnet, nicht je Position – so stimmt der
/// ausgewiesene Betrag auf den Cent mit der Summe überein.
pub fn totals(items: &[InvoiceItem], mode: TaxMode) -> Totals {
    let line_totals: Vec<i64> = items
        .iter()
        .map(|item| line_total(item.quantity_milli, item.unit_price_cents))
        .collect();

    if mode == TaxMode::SmallBusiness {
        let sum: i64 = line_totals
            .iter()
            .fold(0i64, |sum, value| sum.saturating_add(*value));
        return Totals {
            line_totals,
            net_cents: sum,
            tax_cents: 0,
            gross_cents: sum,
            tax_lines: Vec::new(),
        };
    }

    // Summen der Positionen je Steuersatz, in der Reihenfolge des ersten Auftretens.
    let mut groups: Vec<(i64, i64)> = Vec::new();
    for (item, total) in items.iter().zip(&line_totals) {
        match groups
            .iter_mut()
            .find(|(rate, _)| *rate == item.tax_rate_bp)
        {
            Some((_, sum)) => *sum = sum.saturating_add(*total),
            None => groups.push((item.tax_rate_bp, *total)),
        }
    }
    groups.sort_by_key(|group| std::cmp::Reverse(group.0));

    let mut net_cents = 0i64;
    let mut tax_cents = 0i64;
    let mut tax_lines = Vec::with_capacity(groups.len());
    for (rate_bp, sum) in groups {
        let (net, tax) = match mode {
            TaxMode::Gross => {
                let tax = div_round(
                    i128::from(sum) * i128::from(rate_bp),
                    i128::from(10_000 + rate_bp),
                );
                (sum - tax, tax)
            }
            _ => (
                sum,
                div_round(i128::from(sum) * i128::from(rate_bp), 10_000),
            ),
        };
        net_cents = net_cents.saturating_add(net);
        tax_cents = tax_cents.saturating_add(tax);
        tax_lines.push(TaxLine {
            rate_bp,
            net_cents: net,
            tax_cents: tax,
        });
    }

    Totals {
        line_totals,
        net_cents,
        tax_cents,
        gross_cents: net_cents.saturating_add(tax_cents),
        tax_lines,
    }
}

/// Rechnet einen Bruttobetrag in den Nettopreis um (für Betriebe, die netto rechnen).
pub fn net_from_gross(gross_cents: i64, rate_bp: i64) -> i64 {
    div_round(
        i128::from(gross_cents) * 10_000,
        i128::from(10_000 + rate_bp),
    )
}

fn group_thousands(digits: &str) -> String {
    // Von hinten in Dreiergruppen: „1234567“ → „1.234.567“. Es sind nur ASCII-Ziffern.
    let mut groups: Vec<&str> = digits
        .as_bytes()
        .rchunks(3)
        .map(|group| std::str::from_utf8(group).unwrap_or_default())
        .collect();
    groups.reverse();
    groups.join(".")
}

/// `48650` → `486,50 €`, `-123456` → `-1.234,56 €`.
pub fn format_cents(cents: i64) -> String {
    let absolute = cents.unsigned_abs();
    let sign = if cents < 0 { "-" } else { "" };
    format!(
        "{sign}{},{:02} €",
        group_thousands(&(absolute / 100).to_string()),
        absolute % 100
    )
}

/// `1500` → `1,5`, `1000` → `1`, `250` → `0,25`, `1234000` → `1.234`.
pub fn format_quantity(quantity_milli: i64) -> String {
    let absolute = quantity_milli.unsigned_abs();
    let sign = if quantity_milli < 0 { "-" } else { "" };
    let whole = group_thousands(&(absolute / 1000).to_string());
    let fraction = format!("{:03}", absolute % 1000);
    let fraction = fraction.trim_end_matches('0');
    if fraction.is_empty() {
        format!("{sign}{whole}")
    } else {
        format!("{sign}{whole},{fraction}")
    }
}

/// `1900` → `19 %`, `700` → `7 %`, `1070` → `10,7 %`.
pub fn format_rate(rate_bp: i64) -> String {
    let fraction = format!("{:02}", rate_bp.rem_euclid(100));
    let fraction = fraction.trim_end_matches('0');
    if fraction.is_empty() {
        format!("{} %", rate_bp.div_euclid(100))
    } else {
        format!("{},{fraction} %", rate_bp.div_euclid(100))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(quantity_milli: i64, unit_price_cents: i64, tax_rate_bp: i64) -> InvoiceItem {
        InvoiceItem {
            quantity_milli,
            unit_price_cents,
            tax_rate_bp,
            ..InvoiceItem::default()
        }
    }

    #[test]
    fn kaufmaennisches_runden() {
        assert_eq!(div_round(5, 10), 1);
        assert_eq!(div_round(4, 10), 0);
        assert_eq!(div_round(15, 10), 2);
        assert_eq!(div_round(25, 10), 3);
        assert_eq!(div_round(-5, 10), -1);
        assert_eq!(div_round(-4, 10), 0);
        assert_eq!(div_round(-15, 10), -2);
        assert_eq!(div_round(0, 7), 0);
        // Keine Gleitkommafalle: 1,005 € × 100 wäre als f64 100,49999…
        assert_eq!(div_round(1005, 10), 101);
    }

    #[test]
    fn positionssumme_aus_menge_und_preis() {
        assert_eq!(line_total(1000, 8900), 8900);
        assert_eq!(line_total(1500, 9500), 14250);
        assert_eq!(line_total(4250, 1899), 8071); // 4,25 l × 18,99 € = 80,7075 €
        assert_eq!(line_total(333, 100), 33);
        assert_eq!(line_total(335, 100), 34); // 33,5 Cent wird aufgerundet
        assert_eq!(line_total(-1000, 2500), -2500);
        assert_eq!(line_total(1000, -2500), -2500);
        assert_eq!(line_total(0, 99999), 0);
    }

    #[test]
    fn bruttopreise_enthalten_die_steuer() {
        // 486,50 € brutto bei 19 %: 77,68 € Steuer, 408,82 € netto.
        let result = totals(&[item(1000, 48650, 1900)], TaxMode::Gross);
        assert_eq!(result.gross_cents, 48650);
        assert_eq!(result.tax_cents, 7768);
        assert_eq!(result.net_cents, 40882);
        assert_eq!(
            result.tax_lines,
            vec![TaxLine {
                rate_bp: 1900,
                net_cents: 40882,
                tax_cents: 7768
            }]
        );
        assert_eq!(result.line_totals, vec![48650]);
    }

    #[test]
    fn nettopreise_bekommen_die_steuer_dazu() {
        let result = totals(
            &[item(2000, 5000, 1900), item(1000, 12345, 1900)],
            TaxMode::Net,
        );
        assert_eq!(result.net_cents, 22345);
        assert_eq!(result.tax_cents, 4246); // 223,45 € × 19 % = 42,4555 €
        assert_eq!(result.gross_cents, 26591);
    }

    #[test]
    fn steuer_wird_je_satz_aus_der_summe_gerechnet() {
        // Drei Positionen zu je 0,99 € netto: je Position wären es 3 × 0,19 € = 0,57 €,
        // aus der Summe 2,97 € sind es richtig 0,56 €.
        let items = [
            item(1000, 99, 1900),
            item(1000, 99, 1900),
            item(1000, 99, 1900),
        ];
        let result = totals(&items, TaxMode::Net);
        assert_eq!(result.net_cents, 297);
        assert_eq!(result.tax_cents, 56);
        assert_eq!(result.gross_cents, 353);
    }

    #[test]
    fn mehrere_steuersaetze_stehen_getrennt_und_absteigend() {
        let items = [
            item(1000, 10000, 700),
            item(1000, 20000, 1900),
            item(1000, 5000, 0),
        ];
        let result = totals(&items, TaxMode::Net);
        assert_eq!(
            result
                .tax_lines
                .iter()
                .map(|line| (line.rate_bp, line.net_cents, line.tax_cents))
                .collect::<Vec<_>>(),
            vec![(1900, 20000, 3800), (700, 10000, 700), (0, 5000, 0)]
        );
        assert_eq!(result.net_cents, 35000);
        assert_eq!(result.tax_cents, 4500);
        assert_eq!(result.gross_cents, 39500);
        // Netto plus Steuer ergibt immer genau den Gesamtbetrag.
        assert_eq!(result.net_cents + result.tax_cents, result.gross_cents);
    }

    #[test]
    fn kleinunternehmer_weisen_keine_steuer_aus() {
        let result = totals(
            &[item(1000, 48650, 1900), item(2000, 1000, 700)],
            TaxMode::SmallBusiness,
        );
        assert_eq!(result.gross_cents, 50650);
        assert_eq!(result.net_cents, 50650);
        assert_eq!(result.tax_cents, 0);
        assert!(result.tax_lines.is_empty());
    }

    #[test]
    fn nachlass_als_negative_position_und_storno() {
        let items = [item(1000, 10000, 1900), item(1000, -1000, 1900)];
        let result = totals(&items, TaxMode::Gross);
        assert_eq!(result.gross_cents, 9000);
        assert_eq!(result.tax_cents, 1437); // 90,00 € × 19/119 = 14,3697 €
        assert_eq!(result.net_cents, 7563);

        // Storno: dieselben Positionen mit negativer Menge ergeben genau das Negative.
        let reversed = [item(-1000, 10000, 1900), item(-1000, -1000, 1900)];
        let storno = totals(&reversed, TaxMode::Gross);
        assert_eq!(storno.gross_cents, -result.gross_cents);
        assert_eq!(storno.tax_cents, -result.tax_cents);
        assert_eq!(storno.net_cents, -result.net_cents);
    }

    #[test]
    fn leere_rechnung_ergibt_null() {
        assert_eq!(totals(&[], TaxMode::Gross), Totals::default());
    }

    #[test]
    fn brutto_in_netto_umrechnen() {
        assert_eq!(net_from_gross(11900, 1900), 10000);
        assert_eq!(net_from_gross(48650, 1900), 40882);
        assert_eq!(net_from_gross(10700, 700), 10000);
        assert_eq!(net_from_gross(5000, 0), 5000);
    }

    #[test]
    fn deutsche_schreibweise_von_betraegen_mengen_und_saetzen() {
        assert_eq!(format_cents(48650), "486,50 €");
        assert_eq!(format_cents(5), "0,05 €");
        assert_eq!(format_cents(0), "0,00 €");
        assert_eq!(format_cents(123456789), "1.234.567,89 €");
        assert_eq!(format_cents(-123456), "-1.234,56 €");
        assert_eq!(format_cents(100000), "1.000,00 €");

        assert_eq!(format_quantity(1000), "1");
        assert_eq!(format_quantity(1500), "1,5");
        assert_eq!(format_quantity(250), "0,25");
        assert_eq!(format_quantity(4125), "4,125");
        assert_eq!(format_quantity(1_234_000), "1.234");
        assert_eq!(format_quantity(-2000), "-2");
        assert_eq!(format_quantity(0), "0");

        assert_eq!(format_rate(1900), "19 %");
        assert_eq!(format_rate(700), "7 %");
        assert_eq!(format_rate(0), "0 %");
        assert_eq!(format_rate(1070), "10,7 %");
        assert_eq!(format_rate(550), "5,5 %");
    }
}
