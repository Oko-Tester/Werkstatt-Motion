//! Der Satz der Rechnung: aus Inhalt und Betriebsangaben werden Seiten mit fest
//! platzierten Texten, Linien und Flächen. PDF und Vorschau zeichnen genau diese
//! Liste, darum zeigt die Vorschau, was später gedruckt wird.
//!
//! Der Aufbau folgt dem Geschäftsbrief nach DIN 5008 (Form B): Anschrift im
//! Fensterbereich, Angaben zur Rechnung rechts daneben, Falzmarken am Rand.
//! Maße in Punkt (1/72 Zoll), Ursprung oben links.

use super::calc::{self, format_cents, format_quantity, format_rate, Totals};
use super::dates;
use super::font::{font, FontId};
use super::girocode::{giro_code, GiroCode};
use super::image::{self, ImageKind};
use super::model::{
    InvoiceDoc, InvoiceItem, InvoiceKind, InvoiceSettings, LogoAsset, PaymentMethod, TaxMode,
};
use super::reports::{ReportPhotoAsset, Roadworthiness, VehicleReportDoc, DEFAULT_REPORT_TITLE};
use super::store::{format_iban, is_blank_item};

/// Stand des Satzes. Ändert sich das Aussehen einer Rechnung, zählt diese Zahl hoch.
pub const LAYOUT_VERSION: u32 = 1;

pub const PAGE_WIDTH: f32 = 595.276;
pub const PAGE_HEIGHT: f32 = 841.89;

fn mm(value: f32) -> f32 {
    value * 72.0 / 25.4
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rgb(pub u8, pub u8, pub u8);

const INK: Rgb = Rgb(17, 24, 39);
const MUTED: Rgb = Rgb(92, 100, 114);
const RULE: Rgb = Rgb(209, 213, 219);
const HAIRLINE: Rgb = Rgb(229, 231, 235);
const SOFT: Rgb = Rgb(243, 244, 246);
const MARK: Rgb = Rgb(156, 163, 175);
const WATERMARK: Rgb = Rgb(232, 235, 239);
const BLACK: Rgb = Rgb(0, 0, 0);
const WHITE: Rgb = Rgb(255, 255, 255);

/// Ein Zeichenschritt. Texte stehen auf ihrer Grundlinie.
#[derive(Debug, Clone, PartialEq)]
pub enum Op {
    Text {
        x: f32,
        y: f32,
        size: f32,
        font: FontId,
        color: Rgb,
        text: String,
    },
    /// Text, um seinen Anfangspunkt gegen den Uhrzeigersinn gedreht (Grad).
    RotatedText {
        x: f32,
        y: f32,
        angle: f32,
        size: f32,
        font: FontId,
        color: Rgb,
        text: String,
    },
    Rect {
        x: f32,
        y: f32,
        width: f32,
        height: f32,
        color: Rgb,
    },
    Line {
        x1: f32,
        y1: f32,
        x2: f32,
        y2: f32,
        width: f32,
        color: Rgb,
    },
    /// Das Logo des Betriebs.
    Logo {
        x: f32,
        y: f32,
        width: f32,
        height: f32,
    },
    /// Eingebettetes Bild aus `Document.images[index]` (z. B. Foto-Anlage).
    Image {
        index: usize,
        x: f32,
        y: f32,
        width: f32,
        height: f32,
    },
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct Page {
    pub ops: Vec<Op>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LogoImage {
    pub kind: ImageKind,
    pub data: Vec<u8>,
    pub pixel_width: u32,
    pub pixel_height: u32,
    /// Farbkanäle (nur für JPEG von Bedeutung).
    pub components: u8,
}

/// Eine fertig gesetzte Rechnung oder ein Fahrzeugbericht.
#[derive(Debug, Clone, PartialEq)]
pub struct Document {
    pub pages: Vec<Page>,
    pub logo: Option<LogoImage>,
    pub images: Vec<LogoImage>,
    pub title: String,
    pub author: String,
    /// Zeitpunkt des Stellens (`…Z`); ohne ihn trägt das PDF kein Datum.
    pub created_at: Option<String>,
}

/// Alles, was zum Setzen einer Rechnung nötig ist.
#[derive(Debug, Clone)]
pub struct RenderSource {
    pub kind: InvoiceKind,
    /// `None` bei einem Entwurf.
    pub number: Option<String>,
    /// Schriftzug quer über der Seite, z. B. „ENTWURF“.
    pub watermark: Option<&'static str>,
    pub doc: InvoiceDoc,
    pub issuer: InvoiceSettings,
    pub due_date: Option<String>,
    /// Nummer und Datum der stornierten Rechnung (nur Stornorechnung).
    pub cancels: Option<(String, String)>,
    pub logo: Option<LogoAsset>,
    pub issued_at: Option<String>,
}

/// Alles, was zum Setzen eines Fahrzeugberichts nötig ist.
#[derive(Debug, Clone)]
pub struct ReportRenderSource {
    pub doc: VehicleReportDoc,
    pub issuer: InvoiceSettings,
    pub logo: Option<LogoAsset>,
    pub photos: Vec<ReportPhotoAsset>,
    pub updated_at: Option<String>,
}

// ---------- Maße der Seite ----------

fn left() -> f32 {
    mm(25.0)
}

fn right() -> f32 {
    PAGE_WIDTH - mm(20.0)
}

fn content_width() -> f32 {
    right() - left()
}

/// Bis hierher reicht der Inhalt; darunter stehen Seitenzahl und Fußzeile.
fn content_bottom() -> f32 {
    mm(257.0)
}

/// Linie über der Fußzeile.
fn footer_top() -> f32 {
    mm(264.0)
}

const BODY: f32 = 9.5;
const BODY_LEADING: f32 = 13.2;
const SMALL: f32 = 8.0;
const TINY: f32 = 7.3;

// ---------- Texthilfen ----------

fn text_width(text: &str, id: FontId, size: f32) -> f32 {
    font(id).width(text, size)
}

/// Bricht Text in Zeilen um, die in die Breite passen. Zeilenumbrüche im Text
/// bleiben; ein einzelnes zu langes Wort wird zerteilt.
pub fn wrap(text: &str, id: FontId, size: f32, max_width: f32) -> Vec<String> {
    let mut lines = Vec::new();
    for paragraph in text.split('\n') {
        let mut line = String::new();
        for word in paragraph.split_whitespace() {
            let candidate = if line.is_empty() {
                word.to_string()
            } else {
                format!("{line} {word}")
            };
            if text_width(&candidate, id, size) <= max_width {
                line = candidate;
                continue;
            }
            if !line.is_empty() {
                lines.push(std::mem::take(&mut line));
            }
            // Das Wort allein: passt es nicht, wird es Zeichen für Zeichen geteilt.
            let mut piece = String::new();
            for character in word.chars() {
                let mut longer = piece.clone();
                longer.push(character);
                if !piece.is_empty() && text_width(&longer, id, size) > max_width {
                    lines.push(std::mem::take(&mut piece));
                    piece.push(character);
                } else {
                    piece = longer;
                }
            }
            line = piece;
        }
        lines.push(line);
    }
    lines
}

/// Kürzt Text mit „…“, bis er in die Breite passt.
pub fn ellipsize(text: &str, id: FontId, size: f32, max_width: f32) -> String {
    if text_width(text, id, size) <= max_width {
        return text.to_string();
    }
    let mut shortened: String = text.to_string();
    while shortened.pop().is_some() {
        let candidate = format!("{}…", shortened.trim_end());
        if text_width(&candidate, id, size) <= max_width {
            return candidate;
        }
    }
    String::new()
}

fn parse_color(value: &str) -> Rgb {
    let channel = |range: std::ops::Range<usize>| {
        value
            .get(range)
            .and_then(|hex| u8::from_str_radix(hex, 16).ok())
    };
    match (
        value.len() == 7 && value.starts_with('#'),
        channel(1..3),
        channel(3..5),
        channel(5..7),
    ) {
        (true, Some(red), Some(green), Some(blue)) => Rgb(red, green, blue),
        _ => Rgb(43, 108, 176),
    }
}

fn join_nonempty(parts: &[&str], separator: &str) -> String {
    parts
        .iter()
        .filter(|part| !part.is_empty())
        .copied()
        .collect::<Vec<_>>()
        .join(separator)
}

// ---------- Aufbau ----------

struct Columns {
    position_x: f32,
    description_x: f32,
    description_width: f32,
    quantity_right: f32,
    price_right: f32,
    tax_right: Option<f32>,
    total_right: f32,
}

struct Builder<'a> {
    src: &'a RenderSource,
    mode: TaxMode,
    totals: Totals,
    accent: Rgb,
    pages: Vec<Page>,
    y: f32,
    /// Solange gesetzt, bekommt jede neue Seite wieder die Kopfzeile der Tabelle.
    table: Option<Columns>,
}

impl<'a> Builder<'a> {
    fn new(src: &'a RenderSource) -> Self {
        let mode = src.issuer.tax_mode();
        Self {
            src,
            mode,
            totals: calc::totals(&visible_items(&src.doc), mode),
            accent: parse_color(&src.issuer.accent_color),
            pages: vec![Page::default()],
            y: 0.0,
            table: None,
        }
    }

    fn push(&mut self, op: Op) {
        // Es gibt immer mindestens eine Seite.
        if let Some(page) = self.pages.last_mut() {
            page.ops.push(op);
        }
    }

    fn text(&mut self, x: f32, y: f32, size: f32, id: FontId, color: Rgb, text: &str) {
        if text.is_empty() {
            return;
        }
        self.push(Op::Text {
            x,
            y,
            size,
            font: id,
            color,
            text: text.to_string(),
        });
    }

    fn text_right(&mut self, right: f32, y: f32, size: f32, id: FontId, color: Rgb, text: &str) {
        self.text(right - text_width(text, id, size), y, size, id, color, text);
    }

    fn rect(&mut self, x: f32, y: f32, width: f32, height: f32, color: Rgb) {
        self.push(Op::Rect {
            x,
            y,
            width,
            height,
            color,
        });
    }

    fn line(&mut self, x1: f32, y1: f32, x2: f32, y2: f32, width: f32, color: Rgb) {
        self.push(Op::Line {
            x1,
            y1,
            x2,
            y2,
            width,
            color,
        });
    }

    /// Kurzbezeichnung des Belegs, z. B. „Rechnung RE-2026-0012“.
    fn document_name(&self) -> String {
        let kind = match self.src.kind {
            InvoiceKind::Invoice => "Rechnung",
            InvoiceKind::Cancellation => "Stornorechnung",
        };
        match self.src.number.as_deref() {
            Some(number) => format!("{kind} {number}"),
            None => kind.to_string(),
        }
    }

    // ----- Seitenwechsel -----

    fn new_page(&mut self) {
        self.pages.push(Page::default());
        let name = join_nonempty(
            &[&self.document_name(), &self.src.doc.recipient.name],
            " · ",
        );
        let name = ellipsize(&name, FontId::Regular, SMALL, content_width());
        self.text(left(), mm(15.0), SMALL, FontId::Regular, MUTED, &name);
        self.line(left(), mm(18.0), right(), mm(18.0), 0.5, RULE);
        self.y = mm(25.0);
        if self.table.is_some() {
            self.table_header();
        }
    }

    /// Sorgt dafür, dass noch `height` Platz auf der Seite ist.
    fn ensure(&mut self, height: f32) {
        if self.y + height > content_bottom() {
            self.new_page();
        }
    }

    /// Fließtext ab der aktuellen Höhe; bricht bei Bedarf auf die nächste Seite um.
    fn paragraph(&mut self, text: &str, x: f32, width: f32, size: f32, leading: f32, color: Rgb) {
        if text.is_empty() {
            return;
        }
        for line in wrap(text, FontId::Regular, size, width) {
            self.ensure(leading);
            let baseline = self.y + size * 0.86;
            self.text(x, baseline, size, FontId::Regular, color, &line);
            self.y += leading;
        }
    }

    // ----- Briefkopf (erste Seite) -----

    fn head(&mut self) {
        let issuer = &self.src.issuer;

        // Logo oben rechts; ohne Logo steht der Name des Betriebs als Schriftzug links.
        let logo = self.src.logo.as_ref().and_then(|logo| {
            let info = image::inspect(&logo.data).ok()?;
            Some((info.width as f32, info.height as f32))
        });
        match logo {
            Some((pixel_width, pixel_height)) => {
                let scale = (mm(62.0) / pixel_width).min(mm(24.0) / pixel_height);
                let width = pixel_width * scale;
                let height = pixel_height * scale;
                self.push(Op::Logo {
                    x: right() - width,
                    y: mm(12.0),
                    width,
                    height,
                });
            }
            None => {
                let name = ellipsize(&issuer.company_name, FontId::Bold, 17.0, content_width());
                let accent = self.accent;
                self.text(left(), mm(22.0), 17.0, FontId::Bold, accent, &name);
                let extra = ellipsize(&issuer.company_extra, FontId::Regular, 9.0, content_width());
                self.text(left(), mm(27.5), 9.0, FontId::Regular, MUTED, &extra);
            }
        }

        // Absenderzeile über der Anschrift, sichtbar im Fenster des Briefumschlags.
        let window = mm(80.0);
        let sender = join_nonempty(
            &[
                &issuer.company_name,
                &issuer.street,
                &join_nonempty(&[&issuer.zip, &issuer.city], " "),
            ],
            " · ",
        );
        if !sender.is_empty() {
            let sender = ellipsize(&sender, FontId::Regular, 6.8, window);
            let width = text_width(&sender, FontId::Regular, 6.8);
            self.text(left(), mm(49.0), 6.8, FontId::Regular, MUTED, &sender);
            self.line(left(), mm(50.2), left() + width, mm(50.2), 0.3, MARK);
        }

        // Anschrift des Kunden.
        let recipient = &self.src.doc.recipient;
        let city = join_nonempty(&[&recipient.zip, &recipient.city], " ");
        let mut baseline = mm(56.5);
        for line in [&recipient.name, &recipient.extra, &recipient.street, &city] {
            if line.is_empty() {
                continue;
            }
            let line = ellipsize(line, FontId::Regular, 10.5, window);
            self.text(left(), baseline, 10.5, FontId::Regular, INK, &line);
            baseline += 14.0;
        }

        // Angaben zur Rechnung rechts neben der Anschrift.
        let is_invoice = self.src.kind == InvoiceKind::Invoice;
        let mut rows: Vec<(&str, String, FontId)> = Vec::new();
        rows.push((
            if is_invoice {
                "Rechnungsnr."
            } else {
                "Stornonr."
            },
            self.src
                .number
                .clone()
                .unwrap_or_else(|| "Entwurf".to_string()),
            FontId::Bold,
        ));
        rows.push((
            if is_invoice {
                "Rechnungsdatum"
            } else {
                "Datum"
            },
            dates::german(&self.src.doc.invoice_date),
            FontId::Regular,
        ));
        if let Some((number, _)) = self.src.cancels.as_ref() {
            rows.push(("Zu Rechnung", number.clone(), FontId::Regular));
        }
        rows.push((
            "Leistungsdatum",
            dates::german(&self.src.doc.service_date),
            FontId::Regular,
        ));
        if is_invoice {
            if let Some(due) = self.src.due_date.as_deref() {
                rows.push(("Fällig am", dates::german(due), FontId::Regular));
            }
        }
        let label_x = mm(125.0);
        let mut baseline = mm(56.5);
        for (label, value, id) in rows {
            self.text(label_x, baseline, 8.5, FontId::Regular, MUTED, label);
            let room = right() - label_x - text_width(label, FontId::Regular, 8.5) - mm(3.0);
            let value = ellipsize(&value, id, BODY, room);
            self.text_right(right(), baseline, BODY, id, INK, &value);
            baseline += 14.0;
        }

        // Falzmarken und Lochmarke am linken Rand.
        for (position, length) in [(105.0, 4.0), (148.5, 6.0), (210.0, 4.0)] {
            self.line(
                mm(4.0),
                mm(position),
                mm(4.0 + length),
                mm(position),
                0.3,
                MARK,
            );
        }
    }

    fn title(&mut self) {
        let baseline = mm(101.0);
        let name = self.document_name();
        self.text(left(), baseline, 17.0, FontId::Bold, INK, &name);
        if self.src.number.is_none() {
            let offset = text_width(&name, FontId::Bold, 17.0) + mm(3.0);
            self.text(
                left() + offset,
                baseline,
                BODY,
                FontId::Regular,
                MUTED,
                "Entwurf, noch ohne Nummer",
            );
        }
        let accent = self.accent;
        self.rect(left(), baseline + 5.0, 34.0, 2.2, accent);
        self.y = baseline + 5.0 + 2.2;

        if let Some((number, date)) = self.src.cancels.as_ref() {
            let reference = format!("zur Rechnung {number} vom {}", dates::german(date));
            self.text(
                left(),
                self.y + 13.0,
                BODY,
                FontId::Regular,
                MUTED,
                &reference,
            );
            self.y += 15.0;
        }
        self.y += mm(6.0);
    }

    /// Die Fahrzeugzeile: Fahrzeug, Kennzeichen, FIN und Kilometerstand auf einen Blick.
    fn vehicle_strip(&mut self) {
        let vehicle = &self.src.doc.vehicle;
        if vehicle.is_empty() {
            return;
        }
        let cells: Vec<(&str, &str)> = [
            ("FAHRZEUG", vehicle.name.as_str()),
            ("KENNZEICHEN", vehicle.license_plate.as_str()),
            ("FIN", vehicle.vin.as_str()),
            ("ERSTZULASSUNG", vehicle.first_registration.as_str()),
            ("KM-STAND", vehicle.mileage.as_str()),
        ]
        .into_iter()
        .filter(|(_, value)| !value.is_empty())
        .collect();

        let padding = mm(3.5);
        let gap = mm(7.0);
        let height = mm(11.5);
        let top = self.y;
        let accent = self.accent;
        self.rect(left(), top, content_width(), height, SOFT);
        self.rect(left(), top, 2.2, height, accent);

        let natural = |label: &str, value: &str| {
            text_width(label, FontId::Regular, 6.2).max(text_width(value, FontId::Bold, BODY))
        };
        let available = content_width() - 2.0 * padding - gap * (cells.len() as f32 - 1.0);
        let others: f32 = cells
            .iter()
            .skip(1)
            .map(|(label, value)| natural(label, value))
            .sum();
        let mut x = left() + padding;
        for (index, (label, value)) in cells.iter().enumerate() {
            // Reicht der Platz nicht, gibt die erste (meist längste) Angabe nach.
            let width = if index == 0 {
                natural(label, value).min((available - others).max(mm(20.0)))
            } else {
                natural(label, value)
            };
            let value = ellipsize(value, FontId::Bold, BODY, width.max(mm(8.0)));
            self.text(x, top + 10.5, 6.2, FontId::Regular, MUTED, label);
            self.text(x, top + 24.0, BODY, FontId::Bold, INK, &value);
            x += width + gap;
        }
        self.y = top + height + mm(6.0);
    }

    // ----- Positionen -----

    fn columns(&self) -> Columns {
        let rates: Vec<i64> = visible_items(&self.src.doc)
            .iter()
            .map(|item| item.tax_rate_bp)
            .collect();
        let mixed_rates = rates.iter().any(|rate| *rate != rates[0]);
        let show_tax = self.mode != TaxMode::SmallBusiness && mixed_rates;

        let total_right = right();
        let tax_right = show_tax.then(|| total_right - mm(27.0));
        let price_right = tax_right.map_or(total_right - mm(27.0), |tax| tax - mm(15.0));
        let quantity_right = price_right - mm(27.0);
        let description_x = left() + mm(9.0);
        Columns {
            position_x: left(),
            description_x,
            description_width: quantity_right - mm(25.0) - description_x,
            quantity_right,
            price_right,
            tax_right,
            total_right,
        }
    }

    fn table_header(&mut self) {
        let Some(columns) = self.table.as_ref() else {
            return;
        };
        let baseline = self.y + 9.0;
        let labels: Vec<(f32, bool, &str)> = [
            Some((columns.position_x, false, "Pos.")),
            Some((columns.description_x, false, "Bezeichnung")),
            Some((columns.quantity_right, true, "Menge")),
            Some((columns.price_right, true, "Einzelpreis")),
            columns.tax_right.map(|tax| (tax, true, "USt")),
            Some((columns.total_right, true, "Gesamt")),
        ]
        .into_iter()
        .flatten()
        .collect();
        for (x, align_right, label) in labels {
            if align_right {
                self.text_right(x, baseline, SMALL, FontId::Bold, MUTED, label);
            } else {
                self.text(x, baseline, SMALL, FontId::Bold, MUTED, label);
            }
        }
        let accent = self.accent;
        self.rect(left(), self.y + 14.0, content_width(), 1.0, accent);
        self.y += 15.0;
    }

    fn table(&mut self) {
        let items = visible_items(&self.src.doc);
        if items.is_empty() {
            return;
        }
        self.table = Some(self.columns());
        self.ensure(15.0 + 30.0);
        self.table_header();

        let row_leading = 12.6;
        let padding = 4.2;
        for (index, item) in items.iter().enumerate() {
            let (description_width, description_x) = match self.table.as_ref() {
                Some(columns) => (columns.description_width, columns.description_x),
                None => return,
            };
            let lines = wrap(&item.description, FontId::Regular, BODY, description_width);
            let height = lines.len().max(1) as f32 * row_leading + 2.0 * padding - 3.0;
            self.ensure(height);
            let Some(columns) = self.table.as_ref() else {
                return;
            };
            let (position_x, quantity_right, price_right, tax_right, total_right) = (
                columns.position_x,
                columns.quantity_right,
                columns.price_right,
                columns.tax_right,
                columns.total_right,
            );

            let top = self.y;
            let baseline = top + padding + BODY * 0.74;
            self.text(
                position_x,
                baseline,
                BODY,
                FontId::Regular,
                MUTED,
                &format!("{}", index + 1),
            );
            for (line_index, line) in lines.iter().enumerate() {
                self.text(
                    description_x,
                    baseline + line_index as f32 * row_leading,
                    BODY,
                    FontId::Regular,
                    INK,
                    line,
                );
            }
            let quantity = join_nonempty(&[&format_quantity(item.quantity_milli), &item.unit], " ");
            self.text_right(
                quantity_right,
                baseline,
                BODY,
                FontId::Regular,
                INK,
                &quantity,
            );
            self.text_right(
                price_right,
                baseline,
                BODY,
                FontId::Regular,
                INK,
                &format_cents(item.unit_price_cents),
            );
            if let Some(tax_right) = tax_right {
                self.text_right(
                    tax_right,
                    baseline,
                    BODY,
                    FontId::Regular,
                    MUTED,
                    &format_rate(item.tax_rate_bp),
                );
            }
            let line_total = self.totals.line_totals.get(index).copied().unwrap_or(0);
            self.text_right(
                total_right,
                baseline,
                BODY,
                FontId::Regular,
                INK,
                &format_cents(line_total),
            );
            self.y = top + height;
            self.line(left(), self.y, right(), self.y, 0.5, HAIRLINE);
        }
        self.table = None;
    }

    // ----- Summen -----

    fn totals_block(&mut self) {
        let mut rows: Vec<(String, String)> = Vec::new();
        match self.mode {
            TaxMode::SmallBusiness => {}
            _ => {
                rows.push((
                    "Nettobetrag".to_string(),
                    format_cents(self.totals.net_cents),
                ));
                let single_rate = self.totals.tax_lines.len() == 1;
                for line in &self.totals.tax_lines {
                    let label = if single_rate {
                        format!("zzgl. {} Umsatzsteuer", format_rate(line.rate_bp))
                    } else {
                        format!(
                            "zzgl. {} USt auf {}",
                            format_rate(line.rate_bp),
                            format_cents(line.net_cents)
                        )
                    };
                    rows.push((label, format_cents(line.tax_cents)));
                }
            }
        }

        let row_leading = 14.5;
        let block_height = rows.len() as f32 * row_leading + 26.0;
        self.y += mm(2.5);
        self.ensure(block_height);

        let label_x = right() - mm(80.0);
        let top = self.y;
        let mut baseline = top + 11.0;
        for (label, value) in &rows {
            self.text(label_x, baseline, BODY, FontId::Regular, MUTED, label);
            self.text_right(right(), baseline, BODY, FontId::Regular, INK, value);
            baseline += row_leading;
        }
        let rule_y = baseline - 9.0;
        let accent = self.accent;
        self.rect(label_x, rule_y, right() - label_x, 1.0, accent);
        let total_baseline = rule_y + 15.0;
        self.text(
            label_x,
            total_baseline,
            11.5,
            FontId::Bold,
            INK,
            "Gesamtbetrag",
        );
        self.text_right(
            right(),
            total_baseline,
            11.5,
            FontId::Bold,
            INK,
            &format_cents(self.totals.gross_cents),
        );

        // Links neben den Summen: wie die Preise der Positionen gemeint sind.
        let note = match self.mode {
            TaxMode::Gross => "Alle Preise in Euro einschließlich Umsatzsteuer.",
            TaxMode::Net => "Alle Preise in Euro zuzüglich Umsatzsteuer.",
            TaxMode::SmallBusiness => "",
        };
        let note_width = label_x - left() - mm(6.0);
        let mut note_baseline = top + 11.0;
        for line in wrap(note, FontId::Regular, TINY, note_width) {
            self.text(left(), note_baseline, TINY, FontId::Regular, MUTED, &line);
            note_baseline += 10.0;
        }

        self.y = total_baseline + mm(4.0);

        if self.mode == TaxMode::SmallBusiness {
            self.y += mm(1.0);
            self.paragraph(
                "Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.",
                left(),
                content_width(),
                BODY,
                BODY_LEADING,
                INK,
            );
        }
    }

    // ----- Zahlung -----

    fn payment(&mut self) {
        if self.src.kind != InvoiceKind::Invoice {
            return;
        }
        self.y += mm(4.0);
        let doc = &self.src.doc;
        let issuer = &self.src.issuer;
        match doc.payment_method {
            PaymentMethod::Cash => {
                self.paragraph(
                    "Betrag dankend in bar erhalten.",
                    left(),
                    content_width(),
                    BODY,
                    BODY_LEADING,
                    INK,
                );
                return;
            }
            PaymentMethod::Card => {
                self.paragraph(
                    "Betrag dankend per Kartenzahlung erhalten.",
                    left(),
                    content_width(),
                    BODY,
                    BODY_LEADING,
                    INK,
                );
                return;
            }
            PaymentMethod::Transfer => {}
        }

        let gross = format_cents(self.totals.gross_cents);
        let deadline = match self.src.due_date.as_deref() {
            Some(due) if due != doc.invoice_date => {
                format!("bis zum {}", dates::german(due))
            }
            _ => "sofort".to_string(),
        };
        let purpose = match self.src.number.as_deref() {
            Some(number) => format!(" Verwendungszweck: {number}."),
            None => String::new(),
        };
        let has_bank = !issuer.iban.is_empty();
        let request = if has_bank {
            format!(
                "Bitte überweisen Sie {gross} {deadline} ohne Abzug auf das folgende Konto.{purpose}"
            )
        } else {
            format!("Bitte zahlen Sie {gross} {deadline} ohne Abzug.{purpose}")
        };
        if !has_bank {
            self.paragraph(&request, left(), content_width(), BODY, BODY_LEADING, INK);
            return;
        }

        let holder = if issuer.account_holder.is_empty() {
            issuer.company_name.clone()
        } else {
            issuer.account_holder.clone()
        };
        let bank_rows: Vec<(&str, String)> = [
            ("Empfänger", holder.clone()),
            ("IBAN", format_iban(&issuer.iban)),
            ("BIC", issuer.bic.clone()),
            ("Bank", issuer.bank_name.clone()),
        ]
        .into_iter()
        .filter(|(_, value)| !value.is_empty())
        .collect();

        // Der GiroCode steht rechts neben der Bankverbindung. Im Entwurf gibt es noch
        // keine Nummer als Verwendungszweck, darum bleibt dort nur der Rahmen.
        let code_side = mm(27.0);
        let show_code = issuer.giro_code;
        let code = match (show_code, self.src.number.as_deref()) {
            (true, Some(number)) => giro_code(
                &holder,
                &issuer.iban,
                &issuer.bic,
                self.totals.gross_cents,
                &format!("Rechnung {number}"),
            ),
            _ => None,
        };
        let placeholder = show_code && self.src.number.is_none();
        let with_code = code.is_some() || placeholder;
        let text_width_available = if with_code {
            content_width() - code_side - mm(8.0)
        } else {
            content_width()
        };

        let request_lines = wrap(&request, FontId::Regular, BODY, text_width_available);
        let text_height =
            request_lines.len() as f32 * BODY_LEADING + 5.0 + bank_rows.len() as f32 * BODY_LEADING;
        let block_height = if with_code {
            text_height.max(code_side + 11.0)
        } else {
            text_height
        };
        self.ensure(block_height);

        let top = self.y;
        let mut baseline = top + BODY * 0.86;
        for line in &request_lines {
            self.text(left(), baseline, BODY, FontId::Regular, INK, line);
            baseline += BODY_LEADING;
        }
        baseline += 5.0;
        let value_x = left() + mm(22.0);
        for (label, value) in &bank_rows {
            self.text(left(), baseline, 8.5, FontId::Regular, MUTED, label);
            let id = if *label == "IBAN" {
                FontId::Bold
            } else {
                FontId::Regular
            };
            let value = ellipsize(value, id, BODY, left() + text_width_available - value_x);
            self.text(value_x, baseline, BODY, id, INK, &value);
            baseline += BODY_LEADING;
        }

        if with_code {
            let x = right() - code_side;
            match code.as_ref() {
                Some(code) => self.draw_code(code, x, top, code_side),
                None => {
                    for (x1, y1, x2, y2) in [
                        (x, top, x + code_side, top),
                        (x, top + code_side, x + code_side, top + code_side),
                        (x, top, x, top + code_side),
                        (x + code_side, top, x + code_side, top + code_side),
                    ] {
                        self.line(x1, y1, x2, y2, 0.5, RULE);
                    }
                    let label = "GiroCode";
                    let width = text_width(label, FontId::Regular, SMALL);
                    self.text(
                        x + (code_side - width) / 2.0,
                        top + code_side / 2.0 + 3.0,
                        SMALL,
                        FontId::Regular,
                        MARK,
                        label,
                    );
                }
            }
            // Die Unterzeile bleibt innerhalb der Breite des Codes.
            let caption = ellipsize("Per Banking-App scannen", FontId::Regular, 6.2, code_side);
            let width = text_width(&caption, FontId::Regular, 6.2);
            self.text(
                x + (code_side - width) / 2.0,
                top + code_side + 8.0,
                6.2,
                FontId::Regular,
                MUTED,
                &caption,
            );
        }
        self.y = top + block_height + mm(1.0);
    }

    fn draw_code(&mut self, code: &GiroCode, x: f32, y: f32, side: f32) {
        self.rect(x, y, side, side, WHITE);
        let module = side / code.size as f32;
        for row in 0..code.size {
            let mut column = 0;
            while column < code.size {
                if !code.is_dark(column, row) {
                    column += 1;
                    continue;
                }
                let start = column;
                while column < code.size && code.is_dark(column, row) {
                    column += 1;
                }
                // Felder minimal überlappen lassen, damit keine hellen Haarlinien entstehen.
                self.rect(
                    x + start as f32 * module,
                    y + row as f32 * module,
                    (column - start) as f32 * module + 0.05,
                    module + 0.05,
                    BLACK,
                );
            }
        }
    }

    fn closing(&mut self) {
        let closing = self.src.doc.closing.clone();
        if closing.is_empty() {
            return;
        }
        self.y += mm(4.0);
        self.paragraph(&closing, left(), content_width(), BODY, BODY_LEADING, INK);
    }

    // ----- Fußzeile, Seitenzahlen, Wasserzeichen -----

    fn finish(mut self) -> Vec<Page> {
        let issuer = &self.src.issuer;
        // Drei Spalten: der Betrieb, wie man ihn erreicht, Bank und Steuer.
        let columns: [Vec<String>; 3] = [
            vec![
                issuer.company_name.clone(),
                issuer.company_extra.clone(),
                issuer.street.clone(),
                join_nonempty(&[&issuer.zip, &issuer.city], " "),
            ],
            vec![
                prefixed("Tel. ", &issuer.phone),
                issuer.email.clone(),
                issuer.website.clone(),
            ],
            vec![
                issuer.bank_name.clone(),
                prefixed("IBAN ", &format_iban(&issuer.iban)),
                prefixed("BIC ", &issuer.bic),
                prefixed("St.-Nr. ", &issuer.tax_number),
                format_tax_office(&issuer.tax_office),
                prefixed("USt-IdNr. ", &issuer.vat_id),
            ],
        ];
        let columns: Vec<Vec<String>> = columns
            .into_iter()
            .map(|lines| lines.into_iter().filter(|line| !line.is_empty()).collect())
            .collect();
        let gap = mm(5.0);
        let column_width = (content_width() - 2.0 * gap) / 3.0;
        let leading = 9.6;
        let column_lines = columns.iter().map(Vec::len).max().unwrap_or(0);

        // Die freie Zeile (z. B. Inhaber, Registergericht) läuft unter den Spalten
        // über die ganze Breite, höchstens zwei Zeilen.
        let note_lines: Vec<String> =
            wrap(&issuer.footer_note, FontId::Regular, TINY, content_width())
                .into_iter()
                .filter(|line| !line.is_empty())
                .take(2)
                .collect();

        let page_count = self.pages.len();
        let watermark = self.src.watermark;
        for (index, page) in self.pages.iter_mut().enumerate() {
            let mut ops: Vec<Op> = Vec::new();
            ops.push(Op::Line {
                x1: left(),
                y1: footer_top(),
                x2: right(),
                y2: footer_top(),
                width: 0.5,
                color: RULE,
            });
            for (column_index, lines) in columns.iter().enumerate() {
                let x = left() + column_index as f32 * (column_width + gap);
                for (line_index, line) in lines.iter().enumerate() {
                    let id = if column_index == 0 && line_index == 0 {
                        FontId::Bold
                    } else {
                        FontId::Regular
                    };
                    ops.push(Op::Text {
                        x,
                        y: footer_top() + 11.5 + line_index as f32 * leading,
                        size: TINY,
                        font: id,
                        color: MUTED,
                        text: ellipsize(line, id, TINY, column_width),
                    });
                }
            }
            for (line_index, line) in note_lines.iter().enumerate() {
                ops.push(Op::Text {
                    x: left(),
                    y: footer_top() + 11.5 + (column_lines + line_index) as f32 * leading + 2.0,
                    size: TINY,
                    font: FontId::Regular,
                    color: MUTED,
                    text: line.clone(),
                });
            }
            // Die Seitenzahl steht rechts über der Linie, nur bei mehreren Seiten.
            if page_count > 1 {
                let label = format!("Seite {} von {page_count}", index + 1);
                ops.push(Op::Text {
                    x: right() - text_width(&label, FontId::Regular, TINY),
                    y: footer_top() - 5.0,
                    size: TINY,
                    font: FontId::Regular,
                    color: MUTED,
                    text: label,
                });
            }
            page.ops.extend(ops);

            if let Some(mark) = watermark {
                page.ops.insert(0, watermark_op(mark));
            }
        }
        self.pages
    }
}

fn prefixed(prefix: &str, value: &str) -> String {
    if value.is_empty() {
        String::new()
    } else {
        format!("{prefix}{value}")
    }
}

fn format_tax_office(value: &str) -> String {
    if value.is_empty() {
        String::new()
    } else if value.to_lowercase().starts_with("finanzamt") {
        value.to_string()
    } else {
        format!("Finanzamt {value}")
    }
}

/// Schriftzug quer über die Seite, hinter dem Inhalt.
fn watermark_op(text: &str) -> Op {
    let size = 104.0;
    let angle: f32 = 35.0;
    let width = text_width(text, FontId::Bold, size);
    let cap_height = f32::from(font(FontId::Bold).cap_height())
        / f32::from(font(FontId::Bold).units_per_em())
        * size;
    let (sin, cos) = angle.to_radians().sin_cos();
    // Mitte des Schriftzugs auf die Seitenmitte legen (y wächst nach unten).
    let center_x = PAGE_WIDTH / 2.0;
    let center_y = PAGE_HEIGHT / 2.0;
    Op::RotatedText {
        x: center_x - cos * width / 2.0 + sin * cap_height / 2.0,
        y: center_y + sin * width / 2.0 + cos * cap_height / 2.0,
        angle,
        size,
        font: FontId::Bold,
        color: WATERMARK,
        text: text.to_string(),
    }
}

/// Positionen, die gedruckt werden: alles außer leeren Zeilen des Editors.
fn visible_items(doc: &InvoiceDoc) -> Vec<InvoiceItem> {
    doc.items
        .iter()
        .filter(|item| !is_blank_item(item))
        .cloned()
        .collect()
}

/// Setzt eine Rechnung.
pub fn layout(src: &RenderSource) -> Document {
    let mut builder = Builder::new(src);
    builder.head();
    builder.title();
    builder.vehicle_strip();
    builder.paragraph(
        &src.doc.intro,
        left(),
        content_width(),
        BODY,
        BODY_LEADING,
        INK,
    );
    builder.y += mm(3.0);
    builder.table();
    builder.totals_block();
    builder.payment();
    builder.closing();

    let title = builder.document_name();
    let logo = src.logo.as_ref().and_then(|logo| {
        let info = image::inspect(&logo.data).ok()?;
        Some(LogoImage {
            kind: info.kind,
            data: logo.data.clone(),
            pixel_width: info.width,
            pixel_height: info.height,
            components: info.components,
        })
    });
    Document {
        pages: builder.finish(),
        logo,
        images: Vec::new(),
        title,
        author: src.issuer.company_name.clone(),
        created_at: src.issued_at.clone(),
    }
}

/// Setzt einen Fahrzeugbericht im gleichen DIN-5008-Geschäftsbrief-Satz wie eine
/// Rechnung – mit Briefkopf, Anschrift, Fahrzeugzeile und freiem Text statt
/// Positionstabelle, Summen und Zahlungsblock.
pub fn layout_report(src: &ReportRenderSource) -> Document {
    let report_title = if src.doc.title.trim().is_empty() {
        DEFAULT_REPORT_TITLE.to_string()
    } else {
        src.doc.title.trim().to_string()
    };

    // Für die gemeinsame Satz-Infrastruktur (Briefkopf, Fahrzeugzeile, Fußzeile)
    // verwenden wir einen Builder ohne Positionen und ohne Wasserzeichen.
    let synthetic = RenderSource {
        kind: InvoiceKind::Invoice,
        number: Some(String::new()),
        watermark: None,
        doc: InvoiceDoc {
            recipient: src.doc.recipient.clone(),
            vehicle: src.doc.vehicle.clone(),
            invoice_date: src.doc.report_date.clone(),
            service_date: src.doc.report_date.clone(),
            ..InvoiceDoc::default()
        },
        issuer: src.issuer.clone(),
        due_date: None,
        cancels: None,
        logo: src.logo.clone(),
        issued_at: src.updated_at.clone(),
    };

    let mut builder = Builder::new(&synthetic);
    let issuer = &src.issuer;

    // Briefkopf (Logo oben rechts oder Firmenname oben links).
    let logo_dims = src.logo.as_ref().and_then(|logo| {
        let info = image::inspect(&logo.data).ok()?;
        Some((info.width as f32, info.height as f32))
    });
    match logo_dims {
        Some((pixel_width, pixel_height)) => {
            let scale = (mm(62.0) / pixel_width).min(mm(24.0) / pixel_height);
            let width = pixel_width * scale;
            let height = pixel_height * scale;
            builder.push(Op::Logo {
                x: right() - width,
                y: mm(12.0),
                width,
                height,
            });
        }
        None => {
            let name = ellipsize(&issuer.company_name, FontId::Bold, 17.0, content_width());
            let accent = builder.accent;
            builder.text(left(), mm(22.0), 17.0, FontId::Bold, accent, &name);
            let extra = ellipsize(&issuer.company_extra, FontId::Regular, 9.0, content_width());
            builder.text(left(), mm(27.5), 9.0, FontId::Regular, MUTED, &extra);
        }
    }

    // Absenderzeile über der Anschrift (DIN 5008 Fenster).
    let window = mm(80.0);
    let sender = join_nonempty(
        &[
            &issuer.company_name,
            &issuer.street,
            &join_nonempty(&[&issuer.zip, &issuer.city], " "),
        ],
        " · ",
    );
    if !sender.is_empty() {
        let sender = ellipsize(&sender, FontId::Regular, 6.8, window);
        let width = text_width(&sender, FontId::Regular, 6.8);
        builder.text(left(), mm(49.0), 6.8, FontId::Regular, MUTED, &sender);
        builder.line(left(), mm(50.2), left() + width, mm(50.2), 0.3, MARK);
    }

    // Anschrift des Kunden.
    let recipient = &src.doc.recipient;
    let city = join_nonempty(&[&recipient.zip, &recipient.city], " ");
    let mut baseline = mm(56.5);
    for line in [&recipient.name, &recipient.extra, &recipient.street, &city] {
        if line.is_empty() {
            continue;
        }
        let line = ellipsize(line, FontId::Regular, 10.5, window);
        builder.text(left(), baseline, 10.5, FontId::Regular, INK, &line);
        baseline += 14.0;
    }

    // Datum rechts neben der Anschrift.
    let label_x = mm(125.0);
    let label = "Datum";
    let date_text = dates::german(&src.doc.report_date);
    builder.text(label_x, mm(56.5), 8.5, FontId::Regular, MUTED, label);
    let room = right() - label_x - text_width(label, FontId::Regular, 8.5) - mm(3.0);
    let date_text = ellipsize(&date_text, FontId::Regular, BODY, room);
    builder.text_right(right(), mm(56.5), BODY, FontId::Regular, INK, &date_text);

    // Falzmarken und Lochmarke am linken Rand.
    for (position, length) in [(105.0, 4.0), (148.5, 6.0), (210.0, 4.0)] {
        builder.line(
            mm(4.0),
            mm(position),
            mm(4.0 + length),
            mm(position),
            0.3,
            MARK,
        );
    }

    // Überschrift + Akzentbalken.
    let title_baseline = mm(101.0);
    let heading = ellipsize(&report_title, FontId::Bold, 17.0, content_width());
    builder.text(left(), title_baseline, 17.0, FontId::Bold, INK, &heading);
    let accent = builder.accent;
    builder.rect(left(), title_baseline + 5.0, 34.0, 2.2, accent);
    builder.y = title_baseline + 5.0 + 2.2 + mm(6.0);

    // Fahrzeugzeile (Marke/Modell, Kennzeichen, FIN, Erstzulassung, km-Stand).
    builder.vehicle_strip();

    let header_text = ellipsize(
        &join_nonempty(&[&report_title, &src.doc.recipient.name], " · "),
        FontId::Regular,
        SMALL,
        content_width(),
    );
    let ensure_report_space = |builder: &mut Builder<'_>, height: f32| {
        if builder.y + height > content_bottom() {
            builder.pages.push(Page::default());
            builder.text(left(), mm(15.0), SMALL, FontId::Regular, MUTED, &header_text);
            builder.line(left(), mm(18.0), right(), mm(18.0), 0.5, RULE);
            builder.y = mm(25.0);
        }
    };

    // Freier Berichtstext mit sauberem Satz für nummerierte Überschriften („1. …“)
    // und eingerückte Aufzählungen („- …“ / „• …“).
    let mut had_body_content = false;
    if !src.doc.body.is_empty() {
        let bullet_x = left() + mm(1.2);
        let bullet_text_x = left() + mm(4.8);
        let bullet_width = content_width() - mm(4.8);
        let heading_size = 10.0;
        let heading_leading = 14.0;

        for raw_line in src.doc.body.split('\n') {
            let trimmed = raw_line.trim();
            if trimmed.is_empty() {
                if had_body_content && builder.y + BODY_LEADING * 0.65 <= content_bottom() {
                    builder.y += BODY_LEADING * 0.65;
                }
                continue;
            }

            if let Some(heading_text) = report_heading_text(trimmed) {
                let wrapped = wrap(heading_text, FontId::Bold, heading_size, content_width());
                let top_gap = if had_body_content { mm(3.0) } else { 0.0 };
                let block_height =
                    top_gap + wrapped.len() as f32 * heading_leading + BODY_LEADING * 1.5;
                if builder.y + block_height > content_bottom() {
                    ensure_report_space(&mut builder, block_height);
                } else {
                    builder.y += top_gap;
                }
                for line in wrapped {
                    ensure_report_space(&mut builder, heading_leading);
                    let baseline = builder.y + heading_size * 0.86;
                    builder.text(left(), baseline, heading_size, FontId::Bold, INK, &line);
                    builder.y += heading_leading;
                }
                builder.y += 1.5;
                had_body_content = true;
                continue;
            }

            if let Some(item_text) = strip_report_bullet(trimmed) {
                let wrapped = wrap(item_text, FontId::Regular, BODY, bullet_width);
                for (index, line) in wrapped.into_iter().enumerate() {
                    ensure_report_space(&mut builder, BODY_LEADING);
                    let baseline = builder.y + BODY * 0.86;
                    if index == 0 {
                        builder.text(bullet_x, baseline, BODY, FontId::Bold, MUTED, "•");
                    }
                    builder.text(bullet_text_x, baseline, BODY, FontId::Regular, INK, &line);
                    builder.y += BODY_LEADING;
                }
                had_body_content = true;
                continue;
            }

            for line in wrap(trimmed, FontId::Regular, BODY, content_width()) {
                ensure_report_space(&mut builder, BODY_LEADING);
                let baseline = builder.y + BODY * 0.86;
                builder.text(left(), baseline, BODY, FontId::Regular, INK, &line);
                builder.y += BODY_LEADING;
            }
            had_body_content = true;
        }
    }

    // Optionaler Hinweis-Kasten zur Fahrbereitschaft (untrennbar).
    if let Some((bar_color, bg_color, label, note)) = roadworthiness_callout(src.doc.roadworthiness)
    {
        let padding_x = mm(3.8);
        let padding_y = mm(3.0);
        let text_x = left() + 2.2 + padding_x;
        let text_w = content_width() - 2.2 - 2.0 * padding_x;
        let note_lines = wrap(note, FontId::Bold, BODY, text_w);
        let box_height = padding_y + 11.0 + note_lines.len() as f32 * BODY_LEADING + padding_y;
        let top_gap = if had_body_content { mm(5.0) } else { 0.0 };
        if builder.y + top_gap + box_height > content_bottom() {
            ensure_report_space(&mut builder, box_height);
        } else {
            builder.y += top_gap;
        }
        let top = builder.y;
        builder.rect(left(), top, content_width(), box_height, bg_color);
        builder.rect(left(), top, 2.2, box_height, bar_color);
        builder.text(text_x, top + padding_y + 6.0, 6.4, FontId::Bold, bar_color, label);
        let mut baseline = top + padding_y + 18.5;
        for line in note_lines {
            builder.text(text_x, baseline, BODY, FontId::Bold, INK, &line);
            baseline += BODY_LEADING;
        }
        builder.y = top + box_height;
        had_body_content = true;
    }

    // Fester, untrennbarer Unterschrifts- und Stempelblock am Ende des Berichts.
    if src.doc.show_signature {
        let place_and_date = if issuer.city.is_empty() {
            dates::german(&src.doc.report_date)
        } else {
            format!("{}, den {}", issuer.city, dates::german(&src.doc.report_date))
        };
        let signer = if !src.doc.examiner.trim().is_empty() {
            src.doc.examiner.trim().to_string()
        } else {
            join_nonempty(&[&issuer.company_name, &issuer.company_extra], " · ")
        };
        let line_width = mm(78.0);
        let signature_space = mm(17.0);
        let block_height = 13.0 + signature_space + if signer.is_empty() { 14.0 } else { 24.0 };
        let top_gap = if had_body_content { mm(8.0) } else { mm(2.0) };
        if builder.y + top_gap + block_height > content_bottom() {
            ensure_report_space(&mut builder, block_height);
        } else {
            builder.y += top_gap;
        }
        let place_baseline = builder.y + BODY * 0.86;
        builder.text(left(), place_baseline, BODY, FontId::Regular, INK, &place_and_date);
        let rule_y = place_baseline + signature_space;
        builder.line(left(), rule_y, left() + line_width, rule_y, 0.6, MARK);
        let mut caption_y = rule_y + 10.5;
        if !signer.is_empty() {
            let signer_text = ellipsize(&signer, FontId::Bold, SMALL, content_width());
            builder.text(left(), caption_y, SMALL, FontId::Bold, INK, &signer_text);
            caption_y += 10.0;
        }
        builder.text(
            left(),
            caption_y,
            TINY,
            FontId::Regular,
            MUTED,
            "(Unterschrift / Firmenstempel)",
        );
        builder.y = caption_y + 4.0;
    }

    // Foto-Anlage: je bis zu zwei Fotos sauber gerahmt mit Nummer & Bildunterschrift pro Seite.
    let mut embedded_images: Vec<LogoImage> = Vec::new();
    let mut photo_captions: Vec<&str> = Vec::new();
    for photo in &src.photos {
        if let Ok(info) = image::inspect_photo(&photo.data) {
            embedded_images.push(LogoImage {
                kind: info.kind,
                data: photo.data.clone(),
                pixel_width: info.width,
                pixel_height: info.height,
                components: info.components,
            });
            photo_captions.push(photo.caption.as_str());
        }
    }

    if !embedded_images.is_empty() {
        let photo_header = ellipsize(
            &join_nonempty(&[&report_title, "Foto-Anlage", &src.doc.recipient.name], " · "),
            FontId::Regular,
            SMALL,
            content_width(),
        );
        let accent = builder.accent;
        for (page_chunk_idx, chunk) in embedded_images.chunks(2).enumerate() {
            builder.pages.push(Page::default());
            builder.text(left(), mm(15.0), SMALL, FontId::Regular, MUTED, &photo_header);
            builder.line(left(), mm(18.0), right(), mm(18.0), 0.5, RULE);
            let mut slot_y = if page_chunk_idx == 0 {
                let heading_y = mm(28.5);
                builder.text(left(), heading_y, 13.0, FontId::Bold, INK, "Foto-Anlage");
                builder.rect(left(), heading_y + 4.0, 28.0, 2.0, accent);
                mm(36.0)
            } else {
                mm(25.0)
            };

            let max_w = content_width();
            let max_h = if page_chunk_idx == 0 {
                mm(86.0)
            } else {
                mm(92.0)
            };
            let caption_leading = 11.2;

            for (slot_offset, img) in chunk.iter().enumerate() {
                let global_idx = page_chunk_idx * 2 + slot_offset;
                let pw = img.pixel_width as f32;
                let ph = img.pixel_height as f32;
                let scale = (max_w / pw).min(max_h / ph);
                let draw_w = pw * scale;
                let draw_h = ph * scale;
                let draw_x = left() + (max_w - draw_w) / 2.0;

                builder.push(Op::Image {
                    index: global_idx,
                    x: draw_x,
                    y: slot_y,
                    width: draw_w,
                    height: draw_h,
                });
                // Feiner Rahmen rund um das Foto.
                builder.line(draw_x, slot_y, draw_x + draw_w, slot_y, 0.5, RULE);
                builder.line(
                    draw_x,
                    slot_y + draw_h,
                    draw_x + draw_w,
                    slot_y + draw_h,
                    0.5,
                    RULE,
                );
                builder.line(draw_x, slot_y, draw_x, slot_y + draw_h, 0.5, RULE);
                builder.line(
                    draw_x + draw_w,
                    slot_y,
                    draw_x + draw_w,
                    slot_y + draw_h,
                    0.5,
                    RULE,
                );

                let caption = photo_captions.get(global_idx).copied().unwrap_or("").trim();
                let label = format!("Foto {}", global_idx + 1);
                let caption_y = slot_y + draw_h + 11.0;
                if caption.is_empty() {
                    builder.text(left(), caption_y, SMALL, FontId::Bold, INK, &label);
                    slot_y = caption_y + mm(8.0);
                } else {
                    let full_caption = format!("{label} · {caption}");
                    let lines: Vec<String> = wrap(&full_caption, FontId::Regular, SMALL, content_width())
                        .into_iter()
                        .take(2)
                        .collect();
                    let mut baseline = caption_y;
                    for (line_idx, line) in lines.iter().enumerate() {
                        let font_id = if line_idx == 0 {
                            FontId::Bold
                        } else {
                            FontId::Regular
                        };
                        builder.text(left(), baseline, SMALL, font_id, INK, line);
                        baseline += caption_leading;
                    }
                    slot_y = baseline + mm(6.0);
                }
            }
        }
    }

    let logo = src.logo.as_ref().and_then(|logo| {
        let info = image::inspect(&logo.data).ok()?;
        Some(LogoImage {
            kind: info.kind,
            data: logo.data.clone(),
            pixel_width: info.width,
            pixel_height: info.height,
            components: info.components,
        })
    });
    Document {
        pages: builder.finish(),
        logo,
        images: embedded_images,
        title: report_title,
        author: src.issuer.company_name.clone(),
        created_at: src.updated_at.clone(),
    }
}

/// Erkennt Abschnitts-Überschriften im Berichtstext: entweder `## Überschrift`
/// oder nummerierte Überschriften wie `1. Kundenbeanstandung / Anlass`.
fn report_heading_text(line: &str) -> Option<&str> {
    if let Some(rest) = line.strip_prefix("## ") {
        let rest = rest.trim();
        return (!rest.is_empty()).then_some(rest);
    }
    if line.chars().count() > 90 || line.ends_with('.') {
        return None;
    }
    let bytes = line.as_bytes();
    let digits = bytes.iter().take_while(|b| b.is_ascii_digit()).count();
    if (1..=2).contains(&digits) && bytes.get(digits) == Some(&b'.') && bytes.get(digits + 1) == Some(&b' ') {
        let rest = line[digits + 2..].trim();
        if !rest.is_empty() {
            return Some(line);
        }
    }
    None
}

/// Erkennt Aufzählungspunkte (`- …`, `• …`, `* …`).
fn strip_report_bullet(line: &str) -> Option<&str> {
    let rest = line
        .strip_prefix("- ")
        .or_else(|| line.strip_prefix("• "))
        .or_else(|| line.strip_prefix("* "))?;
    let rest = rest.trim();
    (!rest.is_empty()).then_some(rest)
}

fn roadworthiness_callout(
    status: Roadworthiness,
) -> Option<(Rgb, Rgb, &'static str, &'static str)> {
    match status {
        Roadworthiness::None => None,
        Roadworthiness::Roadworthy => Some((
            Rgb(22, 163, 74),
            Rgb(240, 253, 244),
            "FAHRBEREITSCHAFT",
            "Das Fahrzeug ist zum Zeitpunkt der Prüfung fahrbereit.",
        )),
        Roadworthiness::Limited => Some((
            Rgb(217, 119, 6),
            Rgb(255, 251, 235),
            "FAHRBEREITSCHAFT",
            "Das Fahrzeug ist nur eingeschränkt fahrbereit. Eine zeitnahe Instandsetzung wird empfohlen.",
        )),
        Roadworthiness::NotRoadworthy => Some((
            Rgb(220, 38, 38),
            Rgb(254, 242, 242),
            "HINWEIS ZUR FAHRBEREITSCHAFT",
            "Das Fahrzeug ist in diesem Zustand nicht betriebssicher / nicht fahrbereit. Von einer Weiterfahrt wird dringend abgeraten.",
        )),
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::invoice::model::{Recipient, VehicleInfo};

    pub(crate) fn issuer() -> InvoiceSettings {
        InvoiceSettings {
            company_name: "Kfz-Werkstatt Müller".to_string(),
            company_extra: "Meisterbetrieb".to_string(),
            street: "Hauptstraße 12".to_string(),
            zip: "83022".to_string(),
            city: "Rosenheim".to_string(),
            phone: "08031 123456".to_string(),
            email: "info@werkstatt-mueller.example".to_string(),
            website: "werkstatt-mueller.example".to_string(),
            tax_number: "156/123/45678".to_string(),
            vat_id: "DE123456789".to_string(),
            account_holder: "Max Müller".to_string(),
            iban: "DE89370400440532013000".to_string(),
            bic: "COBADEFFXXX".to_string(),
            bank_name: "Commerzbank".to_string(),
            footer_note: "Inhaber: Max Müller".to_string(),
            ..InvoiceSettings::default()
        }
    }

    pub(crate) fn item(
        description: &str,
        quantity_milli: i64,
        unit: &str,
        price: i64,
    ) -> InvoiceItem {
        InvoiceItem {
            id: format!("item-{description}"),
            description: description.to_string(),
            quantity_milli,
            unit: unit.to_string(),
            unit_price_cents: price,
            tax_rate_bp: 1900,
            source_payment_id: None,
        }
    }

    pub(crate) fn source() -> RenderSource {
        RenderSource {
            kind: InvoiceKind::Invoice,
            number: Some("RE-2026-0012".to_string()),
            watermark: None,
            doc: InvoiceDoc {
                recipient: Recipient {
                    name: "Ayşe Yıldız".to_string(),
                    extra: String::new(),
                    street: "Gartenweg 3".to_string(),
                    zip: "83024".to_string(),
                    city: "Rosenheim".to_string(),
                },
                vehicle: VehicleInfo {
                    name: "VW Golf VII 1.6 TDI".to_string(),
                    license_plate: "RO-AY 356".to_string(),
                    vin: "WVWZZZAUZFW123456".to_string(),
                    first_registration: "03/2015".to_string(),
                    mileage: "128.450".to_string(),
                },
                invoice_date: "2026-11-19".to_string(),
                service_date: "2026-11-18".to_string(),
                payment_method: PaymentMethod::Transfer,
                payment_term_days: 14,
                intro: "Vielen Dank für Ihren Auftrag.".to_string(),
                closing: "Allzeit gute Fahrt!".to_string(),
                items: vec![
                    item("Ölwechsel inkl. Filter", 1000, "", 8900),
                    item("Arbeitszeit", 1500, "Std", 9500),
                ],
            },
            issuer: issuer(),
            due_date: Some("2026-12-03".to_string()),
            cancels: None,
            logo: None,
            issued_at: Some("2026-11-19T10:15:00.000Z".to_string()),
        }
    }

    pub(crate) fn texts(document: &Document) -> Vec<String> {
        document
            .pages
            .iter()
            .flat_map(|page| page.ops.iter())
            .filter_map(|op| match op {
                Op::Text { text, .. } | Op::RotatedText { text, .. } => Some(text.clone()),
                _ => None,
            })
            .collect()
    }

    fn has_text(document: &Document, needle: &str) -> bool {
        texts(document).iter().any(|text| text.contains(needle))
    }

    fn find_text(document: &Document, needle: &str) -> (f32, f32, f32, FontId) {
        document
            .pages
            .iter()
            .flat_map(|page| page.ops.iter())
            .find_map(|op| match op {
                Op::Text {
                    x,
                    y,
                    size,
                    font,
                    text,
                    ..
                } if text == needle => Some((*x, *y, *size, *font)),
                _ => None,
            })
            .unwrap_or_else(|| panic!("Text „{needle}“ fehlt"))
    }

    #[test]
    fn umbruch_haelt_die_breite_ein() {
        let lines = wrap(
            "Bremsbeläge und Bremsscheiben an der Vorderachse erneuert, Bremsflüssigkeit gewechselt",
            FontId::Regular,
            BODY,
            150.0,
        );
        assert!(lines.len() >= 3);
        for line in &lines {
            assert!(text_width(line, FontId::Regular, BODY) <= 150.0, "{line}");
        }
        assert_eq!(
            lines.join(" "),
            "Bremsbeläge und Bremsscheiben an der Vorderachse erneuert, Bremsflüssigkeit gewechselt"
        );

        // Zeilenumbrüche des Nutzers bleiben, auch Leerzeilen.
        assert_eq!(
            wrap("eins\n\nzwei", FontId::Regular, BODY, 200.0),
            vec!["eins", "", "zwei"]
        );
        // Ein Wort, das allein zu breit ist, wird zerteilt statt abgeschnitten.
        let pieces = wrap(&"W".repeat(60), FontId::Regular, BODY, 100.0);
        assert!(pieces.len() > 1);
        assert_eq!(pieces.concat(), "W".repeat(60));
        for piece in &pieces {
            assert!(text_width(piece, FontId::Regular, BODY) <= 100.0);
        }
    }

    #[test]
    fn kuerzen_mit_auslassungspunkten() {
        assert_eq!(ellipsize("kurz", FontId::Regular, BODY, 200.0), "kurz");
        let shortened = ellipsize(
            "Mercedes-Benz Sprinter 316 CDI Kastenwagen lang",
            FontId::Regular,
            BODY,
            90.0,
        );
        assert!(shortened.ends_with('…'));
        assert!(text_width(&shortened, FontId::Regular, BODY) <= 90.0);
        assert_eq!(ellipsize("egal", FontId::Regular, BODY, 0.0), "");
    }

    #[test]
    fn rechnung_traegt_alle_pflichtangaben() {
        let document = layout(&source());
        assert_eq!(document.pages.len(), 1);
        assert_eq!(document.title, "Rechnung RE-2026-0012");
        for needle in [
            // Leistender und Empfänger mit Anschrift
            "Kfz-Werkstatt Müller",
            "Hauptstraße 12",
            "83022 Rosenheim",
            "Ayşe Yıldız",
            "Gartenweg 3",
            "83024 Rosenheim",
            // Steuernummer und USt-IdNr.
            "St.-Nr. 156/123/45678",
            "USt-IdNr. DE123456789",
            // Ausstellungsdatum, Nummer, Leistungsdatum
            "19.11.2026",
            "RE-2026-0012",
            "18.11.2026",
            // Menge und Art der Leistung
            "Ölwechsel inkl. Filter",
            "1,5 Std",
            // Angaben zum Fahrzeug, wie sie im Fahrzeugschein stehen
            "RO-AY 356",
            "WVWZZZAUZFW123456",
            "03/2015",
            // Entgelt, Steuersatz, Steuerbetrag
            "Nettobetrag",
            "zzgl. 19 % Umsatzsteuer",
            "Gesamtbetrag",
            // Zahlung
            "03.12.2026",
            "DE89 3704 0044 0532 0130 00",
        ] {
            assert!(
                has_text(&document, needle),
                "„{needle}“ fehlt auf der Rechnung"
            );
        }
        // 89,00 € + 1,5 × 95,00 € = 231,50 € brutto; darin 36,96 € Steuer.
        assert!(has_text(&document, "231,50 €"));
        assert!(has_text(&document, "36,96 €"));
        assert!(has_text(&document, "194,54 €"));
        assert!(!has_text(&document, "ENTWURF"));
    }

    #[test]
    fn betraege_stehen_rechtsbuendig_untereinander() {
        let document = layout(&source());
        let right_edges = |needle: &str| -> Vec<f32> {
            document.pages[0]
                .ops
                .iter()
                .filter_map(|op| match op {
                    Op::Text {
                        x,
                        size,
                        font,
                        text,
                        ..
                    } if text == needle => Some(x + text_width(needle, *font, *size)),
                    _ => None,
                })
                .collect()
        };
        // „89,00 €“ steht zweimal in der Zeile: als Einzelpreis und als Gesamtpreis.
        let first = right_edges("89,00 €");
        assert_eq!(first.len(), 2);
        assert!(first[0] < first[1]);
        assert!((first[1] - right()).abs() < 0.01);
        // Die Einzelpreise beider Zeilen enden an derselben Kante.
        let unit_price = right_edges("95,00 €");
        assert!((unit_price[0] - first[0]).abs() < 0.01);
        for needle in ["142,50 €", "231,50 €", "36,96 €", "194,54 €"] {
            let edges = right_edges(needle);
            assert_eq!(edges.len(), 1, "{needle}");
            assert!((edges[0] - right()).abs() < 0.01, "{needle}");
        }
    }

    #[test]
    fn anschrift_liegt_im_fenster_des_briefumschlags() {
        let document = layout(&source());
        // DIN 5008, Form B: Das Fenster beginnt 45 mm von oben und 20 mm von links,
        // ist 85 mm breit und 45 mm hoch.
        for needle in ["Ayşe Yıldız", "Gartenweg 3", "83024 Rosenheim"] {
            let (x, y, size, id) = find_text(&document, needle);
            assert!(x >= mm(20.0) && x + text_width(needle, id, size) <= mm(105.0));
            assert!(y >= mm(45.0) && y <= mm(90.0), "{needle} bei {y}");
        }
    }

    #[test]
    fn entwurf_hat_wasserzeichen_und_keine_nummer() {
        let mut src = source();
        src.number = None;
        src.watermark = Some("ENTWURF");
        src.issued_at = None;
        let document = layout(&src);
        assert_eq!(document.title, "Rechnung");
        assert!(has_text(&document, "ENTWURF"));
        assert!(has_text(&document, "Entwurf"));
        assert!(!has_text(&document, "Verwendungszweck"));
        // Das Wasserzeichen liegt hinter dem Inhalt: Es wird als Erstes gezeichnet.
        assert!(matches!(document.pages[0].ops[0], Op::RotatedText { .. }));
    }

    #[test]
    fn kleinunternehmer_ohne_steuer_mit_hinweis() {
        let mut src = source();
        src.issuer.small_business = true;
        let document = layout(&src);
        assert!(has_text(
            &document,
            "Gemäß § 19 UStG wird keine Umsatzsteuer berechnet."
        ));
        assert!(!has_text(&document, "Umsatzsteuer."));
        assert!(!has_text(&document, "Nettobetrag"));
        assert!(!has_text(&document, "zzgl."));
        assert!(has_text(&document, "231,50 €"));
    }

    #[test]
    fn nettopreise_und_gemischte_steuersaetze() {
        let mut src = source();
        src.issuer.prices_include_tax = false;
        src.doc.items[1].tax_rate_bp = 700;
        let document = layout(&src);
        assert!(has_text(
            &document,
            "Alle Preise in Euro zuzüglich Umsatzsteuer."
        ));
        // Bei mehreren Sätzen bekommt jede Position ihren Satz und jeder Satz seine Zeile.
        assert!(has_text(&document, "USt"));
        assert!(has_text(&document, "zzgl. 19 % USt auf 89,00 €"));
        assert!(has_text(&document, "zzgl. 7 % USt auf 142,50 €"));
        // 89,00 + 16,91 + 142,50 + 9,98 (9,975 aufgerundet) = 258,39
        assert!(has_text(&document, "258,39 €"));
    }

    #[test]
    fn bar_bezahlt_statt_ueberweisung() {
        let mut src = source();
        src.doc.payment_method = PaymentMethod::Cash;
        src.due_date = None;
        let document = layout(&src);
        assert!(has_text(&document, "Betrag dankend in bar erhalten."));
        assert!(!has_text(&document, "überweisen"));
        assert!(!has_text(&document, "Fällig am"));
        assert!(!has_text(&document, "Banking-App"));
    }

    #[test]
    fn girocode_nur_mit_iban_und_wenn_gewuenscht() {
        let rects = |document: &Document| {
            document.pages[0]
                .ops
                .iter()
                .filter(|op| matches!(op, Op::Rect { color, .. } if *color == BLACK))
                .count()
        };
        let with_code = layout(&source());
        assert!(rects(&with_code) > 100);
        assert!(has_text(&with_code, "Per Banking-App scannen"));

        let mut src = source();
        src.issuer.giro_code = false;
        let without = layout(&src);
        assert_eq!(rects(&without), 0);
        assert!(!has_text(&without, "Banking-App"));
        assert!(has_text(&without, "DE89 3704 0044 0532 0130 00"));

        let mut src = source();
        src.issuer.iban = String::new();
        let no_bank = layout(&src);
        assert_eq!(rects(&no_bank), 0);
        assert!(has_text(
            &no_bank,
            "Bitte zahlen Sie 231,50 € bis zum 03.12.2026 ohne Abzug."
        ));
    }

    #[test]
    fn stornorechnung_nennt_die_rechnung_und_hat_keinen_zahlungsteil() {
        let mut src = source();
        src.kind = InvoiceKind::Cancellation;
        src.number = Some("RE-2026-0013".to_string());
        src.cancels = Some(("RE-2026-0012".to_string(), "2026-11-19".to_string()));
        src.due_date = None;
        for item in &mut src.doc.items {
            item.quantity_milli = -item.quantity_milli;
        }
        let document = layout(&src);
        assert_eq!(document.title, "Stornorechnung RE-2026-0013");
        assert!(has_text(
            &document,
            "zur Rechnung RE-2026-0012 vom 19.11.2026"
        ));
        assert!(has_text(&document, "-231,50 €"));
        assert!(has_text(&document, "-1,5 Std"));
        assert!(!has_text(&document, "überweisen"));
        assert!(!has_text(&document, "Banking-App"));
    }

    #[test]
    fn viele_positionen_laufen_ueber_mehrere_seiten() {
        let mut src = source();
        src.doc.items = (1..=70)
            .map(|index| {
                item(
                    &format!("Position Nummer {index}"),
                    1000,
                    "Stk",
                    1000 + index,
                )
            })
            .collect();
        let document = layout(&src);
        assert!(document.pages.len() >= 3, "{} Seiten", document.pages.len());
        let count = document.pages.len();
        assert!(has_text(&document, &format!("Seite 1 von {count}")));
        assert!(has_text(&document, &format!("Seite {count} von {count}")));

        // Jede Seite hat ihre Fußzeile, jede Folgeseite Kopfzeile und Tabellenkopf.
        for (index, page) in document.pages.iter().enumerate() {
            let page_texts: Vec<&str> = page
                .ops
                .iter()
                .filter_map(|op| match op {
                    Op::Text { text, .. } => Some(text.as_str()),
                    _ => None,
                })
                .collect();
            assert!(page_texts.contains(&"St.-Nr. 156/123/45678"));
            if index > 0 && index < count - 1 {
                assert!(page_texts.contains(&"Bezeichnung"));
                assert!(page_texts
                    .iter()
                    .any(|text| text.starts_with("Rechnung RE-2026-0012 · ")));
            }
            // Nichts ragt in die Fußzeile oder über den Seitenrand.
            for op in &page.ops {
                if let Op::Text {
                    x,
                    y,
                    size,
                    font,
                    text,
                    ..
                } = op
                {
                    assert!(*x >= 0.0 && x + text_width(text, *font, *size) <= PAGE_WIDTH);
                    assert!(*y > 0.0 && *y < PAGE_HEIGHT);
                }
            }
        }
        // Alle 70 Positionen sind da, jede genau einmal.
        for index in [1, 35, 70] {
            let needle = format!("Position Nummer {index}");
            assert_eq!(
                texts(&document)
                    .iter()
                    .filter(|text| **text == needle)
                    .count(),
                1
            );
        }
    }

    #[test]
    fn leere_zeilen_des_editors_werden_nicht_gedruckt() {
        let mut src = source();
        src.doc.items.push(InvoiceItem {
            id: "leer".to_string(),
            quantity_milli: 1000,
            tax_rate_bp: 1900,
            ..InvoiceItem::default()
        });
        let with_blank = layout(&src);
        let without_blank = layout(&source());
        assert_eq!(with_blank, without_blank);
    }

    #[test]
    fn ohne_logo_steht_der_name_als_schriftzug_mit_logo_das_bild() {
        let plain = layout(&source());
        assert!(plain.logo.is_none());
        let (_, y, size, id) = find_text(&plain, "Kfz-Werkstatt Müller");
        assert!(y < mm(30.0) && size > 15.0 && id == FontId::Bold);

        let mut src = source();
        src.logo = Some(LogoAsset {
            sha256: "test".to_string(),
            mime: image::MIME_PNG.to_string(),
            data: crate::invoice::image::tests::sample_png(300, 60),
        });
        let with_logo = layout(&src);
        let logo = with_logo.logo.as_ref().expect("Logo gehört zum Dokument");
        assert_eq!((logo.pixel_width, logo.pixel_height), (300, 60));
        let placed = with_logo.pages[0]
            .ops
            .iter()
            .find_map(|op| match op {
                Op::Logo {
                    x,
                    y,
                    width,
                    height,
                } => Some((*x, *y, *width, *height)),
                _ => None,
            })
            .expect("Logo ist platziert");
        // Seitenverhältnis bleibt, das Bild endet am rechten Rand und passt in den Kopf.
        assert!((placed.2 / placed.3 - 5.0).abs() < 0.01);
        assert!((placed.0 + placed.2 - right()).abs() < 0.01);
        assert!(placed.2 <= mm(62.0) + 0.01 && placed.3 <= mm(24.0) + 0.01);
    }

    #[test]
    fn satz_ist_wiederholbar() {
        assert_eq!(layout(&source()), layout(&source()));
    }

    #[test]
    fn finanzamt_steht_in_der_fusszeile() {
        let mut src = source();
        src.issuer.tax_office = "Ingolstadt".to_string();
        assert!(has_text(&layout(&src), "Finanzamt Ingolstadt"));

        src.issuer.tax_office = "Finanzamt Ingolstadt".to_string();
        let doc = layout(&src);
        assert!(has_text(&doc, "Finanzamt Ingolstadt"));
        assert!(!has_text(&doc, "Finanzamt Finanzamt"));
    }

    #[test]
    fn akzentfarbe_wird_gelesen() {
        assert_eq!(parse_color("#c05621"), Rgb(192, 86, 33));
        assert_eq!(parse_color("#FFFFFF"), Rgb(255, 255, 255));
        assert_eq!(parse_color("kein"), Rgb(43, 108, 176));
        assert_eq!(parse_color("#12345"), Rgb(43, 108, 176));
        assert_eq!(parse_color("#12345ö"), Rgb(43, 108, 176));
    }
}
