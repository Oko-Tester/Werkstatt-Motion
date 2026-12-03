//! Der GiroCode (EPC-QR-Code) auf der Rechnung: Der Kunde scannt ihn mit seiner
//! Banking-App, und Empfänger, IBAN, Betrag und Verwendungszweck sind ausgefüllt.

use qrcodegen::{QrCode, QrCodeEcc};

use super::store::is_valid_iban;

/// Der Standard erlaubt höchstens 999.999.999,99 €.
const MAX_AMOUNT_CENTS: i64 = 99_999_999_999;
const MAX_NAME_CHARS: usize = 70;
const MAX_REFERENCE_CHARS: usize = 140;
const MAX_PAYLOAD_BYTES: usize = 331;

/// Quadratisches Muster aus dunklen und hellen Feldern, zeilenweise.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GiroCode {
    pub size: usize,
    pub modules: Vec<bool>,
}

impl GiroCode {
    pub fn is_dark(&self, x: usize, y: usize) -> bool {
        self.modules[y * self.size + x]
    }
}

/// Der Inhalt nach dem Standard des European Payments Council (Version 002, UTF-8,
/// SEPA-Überweisung). `None`, wenn die Angaben für eine Überweisung nicht reichen.
pub fn payload(
    holder: &str,
    iban: &str,
    bic: &str,
    amount_cents: i64,
    reference: &str,
) -> Option<String> {
    let holder: String = holder.trim().chars().take(MAX_NAME_CHARS).collect();
    if holder.is_empty()
        || !is_valid_iban(iban)
        || amount_cents <= 0
        || amount_cents > MAX_AMOUNT_CENTS
    {
        return None;
    }
    let reference: String = reference.trim().chars().take(MAX_REFERENCE_CHARS).collect();
    let text = [
        "BCD".to_string(),
        "002".to_string(),
        "1".to_string(),
        "SCT".to_string(),
        bic.to_string(),
        holder,
        iban.to_string(),
        format!("EUR{}.{:02}", amount_cents / 100, amount_cents % 100),
        String::new(),
        String::new(),
        reference,
    ]
    .join("\n");
    (text.len() <= MAX_PAYLOAD_BYTES).then_some(text)
}

/// Zeichnet den Code (Fehlerkorrektur M, wie vom Standard verlangt).
pub fn giro_code(
    holder: &str,
    iban: &str,
    bic: &str,
    amount_cents: i64,
    reference: &str,
) -> Option<GiroCode> {
    let text = payload(holder, iban, bic, amount_cents, reference)?;
    let code = QrCode::encode_text(&text, QrCodeEcc::Medium).ok()?;
    let size = usize::try_from(code.size()).ok()?;
    let mut modules = Vec::with_capacity(size * size);
    for y in 0..size {
        for x in 0..size {
            modules.push(code.get_module(x as i32, y as i32));
        }
    }
    Some(GiroCode { size, modules })
}

#[cfg(test)]
mod tests {
    use super::*;

    const IBAN: &str = "DE89370400440532013000";

    #[test]
    fn inhalt_folgt_dem_standard() {
        let text = payload(
            "Kfz-Werkstatt Müller",
            IBAN,
            "COBADEFFXXX",
            48650,
            "Rechnung RE-2026-0012",
        )
        .unwrap();
        assert_eq!(
            text,
            "BCD\n002\n1\nSCT\nCOBADEFFXXX\nKfz-Werkstatt Müller\nDE89370400440532013000\n\
             EUR486.50\n\n\nRechnung RE-2026-0012"
        );
        // Ohne BIC bleibt die Zeile leer, die Reihenfolge darf sich nicht verschieben.
        let without_bic = payload("Müller", IBAN, "", 5, "RE-1").unwrap();
        assert_eq!(without_bic.lines().nth(4), Some(""));
        assert_eq!(without_bic.lines().nth(7), Some("EUR0.05"));
    }

    #[test]
    fn ohne_brauchbare_angaben_gibt_es_keinen_code() {
        assert!(payload("", IBAN, "", 100, "RE-1").is_none());
        assert!(payload("Müller", "DE00370400440532013000", "", 100, "RE-1").is_none());
        assert!(payload("Müller", "", "", 100, "RE-1").is_none());
        assert!(payload("Müller", IBAN, "", 0, "RE-1").is_none());
        assert!(payload("Müller", IBAN, "", -100, "RE-1").is_none());
        assert!(payload("Müller", IBAN, "", MAX_AMOUNT_CENTS + 1, "RE-1").is_none());
    }

    #[test]
    fn ueberlange_angaben_werden_gekuerzt() {
        let long_name = "N".repeat(200);
        let long_reference = "V".repeat(400);
        let text = payload(&long_name, IBAN, "", 100, &long_reference).unwrap();
        assert_eq!(text.lines().nth(5).unwrap().len(), MAX_NAME_CHARS);
        assert_eq!(text.lines().nth(10).unwrap().len(), MAX_REFERENCE_CHARS);
        assert!(text.len() <= MAX_PAYLOAD_BYTES);
    }

    #[test]
    fn code_ist_quadratisch_und_hat_die_suchmuster() {
        let code = giro_code(
            "Kfz-Werkstatt Müller",
            IBAN,
            "",
            48650,
            "Rechnung RE-2026-0012",
        )
        .unwrap();
        assert_eq!(code.modules.len(), code.size * code.size);
        // Version 1 bis 13: 21 bis 69 Felder Kantenlänge.
        assert!((21..=69).contains(&code.size), "{}", code.size);
        // Die drei Suchmuster in den Ecken beginnen mit sieben dunklen Feldern.
        for x in 0..7 {
            assert!(code.is_dark(x, 0));
            assert!(code.is_dark(code.size - 1 - x, 0));
            assert!(code.is_dark(x, code.size - 1));
        }
        // Derselbe Inhalt ergibt immer dasselbe Muster.
        assert_eq!(
            code,
            giro_code(
                "Kfz-Werkstatt Müller",
                IBAN,
                "",
                48650,
                "Rechnung RE-2026-0012"
            )
            .unwrap()
        );
    }
}
