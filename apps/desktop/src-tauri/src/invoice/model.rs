use serde::{Deserialize, Serialize};

use super::calc::Totals;

/// Obergrenzen, damit eine Rechnung immer druckbar bleibt und niemand versehentlich
/// einen Roman in ein Feld einfügt.
pub const MAX_ITEMS: usize = 200;
pub const MAX_LINE_CHARS: usize = 120;
pub const MAX_DESCRIPTION_CHARS: usize = 400;
pub const MAX_TEXT_CHARS: usize = 1500;
/// Menge in Tausendsteln: höchstens 1.000.000 Stück.
pub const MAX_QUANTITY_MILLI: i64 = 1_000_000_000;
/// Einzelpreis in Cent: höchstens 10.000.000 €.
pub const MAX_UNIT_PRICE_CENTS: i64 = 1_000_000_000;
pub const MAX_PAYMENT_TERM_DAYS: i64 = 365;

/// Entwurf (frei änderbar, ohne Nummer) oder gestellt (unveränderlich).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum InvoiceStatus {
    Draft,
    Issued,
}

impl InvoiceStatus {
    /// Liest den Wert der Datenbankspalte.
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "draft" => Some(InvoiceStatus::Draft),
            "issued" => Some(InvoiceStatus::Issued),
            _ => None,
        }
    }
}

/// Rechnung oder Stornorechnung (Rechnungskorrektur zu genau einer Rechnung).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum InvoiceKind {
    Invoice,
    Cancellation,
}

impl InvoiceKind {
    /// Liest den Wert der Datenbankspalte.
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "invoice" => Some(InvoiceKind::Invoice),
            "cancellation" => Some(InvoiceKind::Cancellation),
            _ => None,
        }
    }
}

/// Wie bezahlt wird. Überweisung bleibt bis „Bezahlt“ offen; bar und Karte gelten
/// beim Stellen der Rechnung als bezahlt.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum PaymentMethod {
    #[default]
    Transfer,
    Cash,
    Card,
}

impl PaymentMethod {
    pub fn is_paid_on_issue(self) -> bool {
        !matches!(self, PaymentMethod::Transfer)
    }
}

/// Empfänger, wie er im Anschriftfeld steht.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Recipient {
    pub name: String,
    /// Zweite Zeile, z. B. „z. Hd. Frau Kaya“ oder eine Abteilung.
    pub extra: String,
    pub street: String,
    pub zip: String,
    pub city: String,
}

impl Recipient {
    pub fn has_address(&self) -> bool {
        !self.street.is_empty() && !self.zip.is_empty() && !self.city.is_empty()
    }
}

/// Das Fahrzeug, an dem gearbeitet wurde. Alle Angaben sind freiwillig.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct VehicleInfo {
    pub name: String,
    pub license_plate: String,
    /// Fahrzeug-Identifizierungsnummer (FIN).
    pub vin: String,
    /// Erstzulassung, wie sie im Fahrzeugschein steht (z. B. „03/2015“).
    pub first_registration: String,
    /// Kilometerstand als Text, damit „123.456“ so bleibt, wie es eingegeben wurde.
    pub mileage: String,
}

impl VehicleInfo {
    pub fn is_empty(&self) -> bool {
        self.name.is_empty()
            && self.license_plate.is_empty()
            && self.vin.is_empty()
            && self.first_registration.is_empty()
            && self.mileage.is_empty()
    }
}

/// Eine Position. Mengen liegen in Tausendsteln (1,5 Std = 1500), Preise in Cent,
/// der Steuersatz in Hundertstel Prozent (19 % = 1900) – nirgends Gleitkommazahlen.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct InvoiceItem {
    pub id: String,
    pub description: String,
    pub quantity_milli: i64,
    pub unit: String,
    pub unit_price_cents: i64,
    pub tax_rate_bp: i64,
    /// Offener Betrag, aus dem die Position entstanden ist. Beim Stellen der
    /// Rechnung geht er in der Rechnung auf.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_payment_id: Option<String>,
}

/// Der Inhalt einer Rechnung, den der Nutzer bearbeitet.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct InvoiceDoc {
    pub recipient: Recipient,
    pub vehicle: VehicleInfo,
    /// Rechnungsdatum `YYYY-MM-DD`.
    pub invoice_date: String,
    /// Leistungsdatum `YYYY-MM-DD` (Tag, an dem die Arbeit fertig war).
    pub service_date: String,
    pub payment_method: PaymentMethod,
    pub payment_term_days: i64,
    /// Text über den Positionen.
    pub intro: String,
    /// Text unter der Summe.
    pub closing: String,
    pub items: Vec<InvoiceItem>,
}

/// Wie Preise gemeint sind und ob Umsatzsteuer ausgewiesen wird.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaxMode {
    /// Kleinunternehmer nach § 19 UStG: keine Umsatzsteuer.
    SmallBusiness,
    /// Eingegebene Preise enthalten die Umsatzsteuer.
    Gross,
    /// Eingegebene Preise sind netto, die Umsatzsteuer kommt dazu.
    Net,
}

/// Angaben des Betriebs und die Regeln für neue Rechnungen. Beim Stellen einer
/// Rechnung wird dieser Stand mit der Rechnung eingefroren.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct InvoiceSettings {
    pub company_name: String,
    /// Zusatz unter dem Namen, z. B. „Kfz-Meisterbetrieb“ oder „Inh. Max Müller“.
    pub company_extra: String,
    pub street: String,
    pub zip: String,
    pub city: String,
    pub phone: String,
    pub email: String,
    pub website: String,
    pub tax_number: String,
    pub tax_office: String,
    pub vat_id: String,
    pub small_business: bool,
    pub prices_include_tax: bool,
    pub default_tax_rate_bp: i64,
    pub account_holder: String,
    pub iban: String,
    pub bic: String,
    pub bank_name: String,
    /// Überweisungs-Code (GiroCode) auf die Rechnung drucken.
    pub giro_code: bool,
    /// z. B. `RE-{JJJJ}-{NNNN}`.
    pub number_format: String,
    pub payment_term_days: i64,
    pub intro_text: String,
    pub closing_text: String,
    /// Freie Zeile in der Fußzeile, z. B. Registergericht und Geschäftsführung.
    pub footer_note: String,
    /// Akzentfarbe als `#rrggbb`.
    pub accent_color: String,
    /// Sobald ein Fahrzeug „Fertig“ ist, legt die App von selbst einen Entwurf an.
    pub auto_draft_on_done: bool,
}

pub const DEFAULT_NUMBER_FORMAT: &str = "RE-{JJJJ}-{NNNN}";
pub const DEFAULT_ACCENT_COLOR: &str = "#2b6cb0";

impl Default for InvoiceSettings {
    fn default() -> Self {
        Self {
            company_name: String::new(),
            company_extra: String::new(),
            street: String::new(),
            zip: String::new(),
            city: String::new(),
            phone: String::new(),
            email: String::new(),
            website: String::new(),
            tax_number: String::new(),
            tax_office: String::new(),
            vat_id: String::new(),
            small_business: false,
            prices_include_tax: true,
            default_tax_rate_bp: 1900,
            account_holder: String::new(),
            iban: String::new(),
            bic: String::new(),
            bank_name: String::new(),
            giro_code: true,
            number_format: DEFAULT_NUMBER_FORMAT.to_string(),
            payment_term_days: 14,
            intro_text: "Vielen Dank für Ihren Auftrag. Wir berechnen Ihnen folgende Leistungen:"
                .to_string(),
            closing_text: "Vielen Dank für Ihr Vertrauen und allzeit gute Fahrt!".to_string(),
            footer_note: String::new(),
            accent_color: DEFAULT_ACCENT_COLOR.to_string(),
            auto_draft_on_done: false,
        }
    }
}

impl InvoiceSettings {
    pub fn tax_mode(&self) -> TaxMode {
        if self.small_business {
            TaxMode::SmallBusiness
        } else if self.prices_include_tax {
            TaxMode::Gross
        } else {
            TaxMode::Net
        }
    }

    /// Pflichtangaben des Betriebs, die noch fehlen (§ 14 Abs. 4 UStG).
    pub fn missing_fields(&self) -> Vec<&'static str> {
        let mut missing = Vec::new();
        if self.company_name.is_empty() {
            missing.push("Name des Betriebs");
        }
        if self.street.is_empty() || self.zip.is_empty() || self.city.is_empty() {
            missing.push("Anschrift");
        }
        if self.tax_number.is_empty() && self.vat_id.is_empty() {
            missing.push("Steuernummer oder USt-IdNr.");
        }
        missing
    }
}

/// Eine Zeile der Rechnungsliste.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceSummary {
    pub id: String,
    pub status: InvoiceStatus,
    pub kind: InvoiceKind,
    pub number: Option<String>,
    pub customer_name: String,
    pub vehicle_name: String,
    pub license_plate: String,
    pub vehicle_id: Option<String>,
    pub invoice_date: String,
    /// Fällig am; nur bei gestellten Rechnungen mit Überweisung.
    pub due_date: Option<String>,
    pub gross_cents: i64,
    /// Zeitpunkt der Zahlung; `None` heißt offen.
    pub paid_at: Option<String>,
    /// Nummer der Stornorechnung, falls diese Rechnung storniert ist.
    pub cancelled_by_number: Option<String>,
    /// Bei einer Stornorechnung: Nummer der stornierten Rechnung.
    pub cancels_number: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub issued_at: Option<String>,
}

/// Hinweis zu einer Rechnung. Sperrende Hinweise verhindern das Stellen.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceCheck {
    pub field: String,
    pub message: String,
    pub blocking: bool,
}

/// Eine Rechnung mit Inhalt, Summen und Hinweisen.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceDetail {
    #[serde(flatten)]
    pub summary: InvoiceSummary,
    pub doc: InvoiceDoc,
    pub totals: Totals,
    pub checks: Vec<InvoiceCheck>,
    /// Gelten für diese Rechnung: bei Entwürfen die aktuellen Einstellungen, bei
    /// gestellten Rechnungen der eingefrorene Stand.
    pub prices_include_tax: bool,
    pub small_business: bool,
}

/// Woraus ein neuer Entwurf entsteht. Ohne Angabe ist er leer.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NewDraft {
    /// Kunde aus dem Kundenverzeichnis: Name und Anschrift werden übernommen.
    pub customer_id: Option<String>,
    /// Stammfahrzeug eines Kunden: Anschrift und Fahrzeugdaten werden übernommen.
    pub customer_vehicle_id: Option<String>,
    /// Fahrzeug aus der Liste: Kunde, Fahrzeug und offene Beträge werden übernommen.
    pub vehicle_id: Option<String>,
    /// Ein offener Betrag wird zur Rechnung.
    pub payment_id: Option<String>,
    /// Inhalt einer vorhandenen Rechnung kopieren.
    pub copy_of: Option<String>,
}

/// Gemerkte Leistung für die Vorschläge beim Tippen.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogEntry {
    pub description: String,
    pub unit: String,
    pub unit_price_cents: i64,
    pub tax_rate_bp: i64,
    pub use_count: i64,
}

/// Anschrift eines Kunden aus früheren Rechnungen.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecipientSuggestion {
    pub name: String,
    pub extra: String,
    pub street: String,
    pub zip: String,
    pub city: String,
}

/// Bild für den Briefkopf.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LogoAsset {
    pub sha256: String,
    pub mime: String,
    pub data: Vec<u8>,
}

/// Einstellungen samt allem, was die Einstellungsseite dazu anzeigt.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceSettingsView {
    pub settings: InvoiceSettings,
    /// Das Logo als `data:`-Adresse zur Anzeige; `None` ohne Logo.
    pub logo_data_url: Option<String>,
    /// So lautet die nächste Rechnungsnummer (für das heutige Datum).
    pub next_number: String,
    pub next_counter: i64,
    /// Fehlende Pflichtangaben des Betriebs.
    pub missing: Vec<String>,
    /// Ordner, in dem jede gestellte Rechnung zusätzlich als PDF landet.
    pub export_dir: Option<String>,
}
