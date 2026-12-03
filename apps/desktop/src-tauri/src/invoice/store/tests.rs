use super::*;
use crate::error::ErrorCode;
use crate::invoice::image::tests::sample_png;
use crate::models::{NewPayment, NewVehicle, PaymentPatch, Vehicle};

fn test_conn() -> Connection {
    let mut conn = Connection::open_in_memory().expect("In-Memory-Datenbank");
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();
    db::migrate(&mut conn).expect("Migration");
    conn
}

fn complete_settings() -> InvoiceSettings {
    InvoiceSettings {
        company_name: "Kfz-Werkstatt Müller".to_string(),
        street: "Hauptstraße 12".to_string(),
        zip: "83022".to_string(),
        city: "Rosenheim".to_string(),
        tax_number: "156/123/45678".to_string(),
        iban: "DE89 3704 0044 0532 0130 00".to_string(),
        bic: "cobadeffxxx".to_string(),
        ..InvoiceSettings::default()
    }
}

/// Datenbank einer Werkstatt mit vollständigen Betriebsangaben.
fn workshop() -> Connection {
    let conn = test_conn();
    update_settings(&conn, complete_settings()).unwrap();
    conn
}

fn current_year(conn: &Connection) -> i32 {
    dates::year_of(&today(conn).unwrap()).unwrap()
}

fn vehicle(conn: &Connection, customer: &str, name: &str, plate: &str) -> Vehicle {
    db::create_vehicle(
        conn,
        NewVehicle {
            customer_name: customer.to_string(),
            vehicle_name: name.to_string(),
            license_plate: plate.to_string(),
            ..NewVehicle::default()
        },
    )
    .unwrap()
}

fn open_payment(
    conn: &Connection,
    vehicle_id: Option<&str>,
    customer: &str,
    amount_cents: i64,
    note: &str,
) -> Payment {
    db::create_payment(
        conn,
        NewPayment {
            vehicle_id: vehicle_id.map(str::to_string),
            customer_name: customer.to_string(),
            amount_cents,
            note: note.to_string(),
        },
    )
    .unwrap()
}

fn filled_item(description: &str, quantity_milli: i64, price: i64) -> InvoiceItem {
    InvoiceItem {
        id: String::new(),
        description: description.to_string(),
        quantity_milli,
        unit: String::new(),
        unit_price_cents: price,
        tax_rate_bp: 1900,
        source_payment_id: None,
    }
}

fn from_vehicle(id: &str) -> NewDraft {
    NewDraft {
        vehicle_id: Some(id.to_string()),
        ..NewDraft::default()
    }
}

fn from_payment(id: &str) -> NewDraft {
    NewDraft {
        payment_id: Some(id.to_string()),
        ..NewDraft::default()
    }
}

fn copy_of(id: &str) -> NewDraft {
    NewDraft {
        copy_of: Some(id.to_string()),
        ..NewDraft::default()
    }
}

/// Entwurf mit Kunde, Anschrift und einer Position.
fn draft(conn: &Connection, customer: &str, price: i64) -> InvoiceDetail {
    let created = create_draft(conn, NewDraft::default()).unwrap();
    let mut doc = created.doc.clone();
    doc.recipient = Recipient {
        name: customer.to_string(),
        extra: String::new(),
        street: "Gartenweg 3".to_string(),
        zip: "83024".to_string(),
        city: "Rosenheim".to_string(),
    };
    doc.items = vec![filled_item("Inspektion", 1000, price)];
    update_draft(conn, &created.summary.id, doc).unwrap()
}

fn issued(conn: &Connection, customer: &str, price: i64) -> InvoiceDetail {
    let draft = draft(conn, customer, price);
    issue(conn, &draft.summary.id).unwrap()
}

fn with_settings(conn: &Connection, change: impl FnOnce(&mut InvoiceSettings)) {
    let mut settings = get_settings(conn).unwrap();
    change(&mut settings);
    update_settings(conn, settings).unwrap();
}

#[test]
fn texte_werden_gesaeubert() {
    assert_eq!(
        clean_line("  Kfz \t Müller \n GmbH ", 120),
        "Kfz Müller GmbH"
    );
    assert_eq!(clean_line("abcdef", 3), "abc");
    assert_eq!(clean_line("ab cdef", 3), "ab");
    assert_eq!(
        clean_text(" Zeile  eins \r\n\r\n\r\n Zeile zwei \n", 500),
        "Zeile eins\n\nZeile zwei"
    );
    assert_eq!(clean_text("", 10), "");
    assert_eq!(clean_text("abcdef", 4), "abcd");
}

#[test]
fn iban_pruefziffer_und_schreibweise() {
    assert!(is_valid_iban("DE89370400440532013000"));
    assert!(is_valid_iban("AT611904300234573201"));
    assert!(is_valid_iban("GB82WEST12345698765432"));
    // Ein Tippfehler oder Zahlendreher fällt auf.
    assert!(!is_valid_iban("DE89370400440532013001"));
    assert!(!is_valid_iban("DE89370400440523013000"));
    // Deutsche IBAN haben genau 22 Zeichen.
    assert!(!is_valid_iban("DE8937040044053201300"));
    assert!(!is_valid_iban("de89370400440532013000"));
    assert!(!is_valid_iban("DE89 3704 0044 0532 0130 00"));
    assert!(!is_valid_iban(""));
    assert_eq!(
        format_iban("DE89370400440532013000"),
        "DE89 3704 0044 0532 0130 00"
    );
    assert_eq!(format_iban(""), "");
}

#[test]
fn einstellungen_haben_vorgaben_und_werden_gesaeubert() {
    let conn = test_conn();
    let defaults = get_settings(&conn).unwrap();
    assert_eq!(defaults, InvoiceSettings::default());
    assert_eq!(defaults.missing_fields().len(), 3);
    assert_eq!(defaults.tax_mode(), TaxMode::Gross);

    let saved = update_settings(
        &conn,
        InvoiceSettings {
            company_name: "  Kfz   Müller ".to_string(),
            iban: "de89 3704 0044 0532 0130 00".to_string(),
            bic: " cobadeffxxx".to_string(),
            vat_id: "de 123456789".to_string(),
            accent_color: "#C05621".to_string(),
            payment_term_days: 9999,
            default_tax_rate_bp: -5,
            footer_note: " Inhaber:  Max Müller \n\n\n Amtsgericht Traunstein ".to_string(),
            ..complete_settings()
        },
    )
    .unwrap();
    assert_eq!(saved.company_name, "Kfz Müller");
    assert_eq!(saved.iban, "DE89370400440532013000");
    assert_eq!(saved.bic, "COBADEFFXXX");
    assert_eq!(saved.vat_id, "DE123456789");
    assert_eq!(saved.accent_color, "#c05621");
    assert_eq!(saved.payment_term_days, 365);
    assert_eq!(saved.default_tax_rate_bp, 1900);
    assert_eq!(
        saved.footer_note,
        "Inhaber: Max Müller\n\nAmtsgericht Traunstein"
    );
    assert_eq!(get_settings(&conn).unwrap(), saved);
    assert!(saved.missing_fields().is_empty());

    for (field, broken) in [
        (
            "iban",
            InvoiceSettings {
                iban: "DE00370400440532013000".to_string(),
                ..saved.clone()
            },
        ),
        (
            "bic",
            InvoiceSettings {
                bic: "ABC".to_string(),
                ..saved.clone()
            },
        ),
        (
            "vatId",
            InvoiceSettings {
                vat_id: "DE12".to_string(),
                ..saved.clone()
            },
        ),
        (
            "numberFormat",
            InvoiceSettings {
                number_format: "RE-{JJJJ}".to_string(),
                ..saved.clone()
            },
        ),
    ] {
        let err = update_settings(&conn, broken).unwrap_err();
        assert_eq!(err.code, ErrorCode::Validation);
        assert_eq!(err.field.as_deref(), Some(field));
    }
    // Abgelehnte Eingaben ändern nichts.
    assert_eq!(get_settings(&conn).unwrap(), saved);

    let fallback = update_settings(
        &conn,
        InvoiceSettings {
            accent_color: "rot".to_string(),
            ..saved.clone()
        },
    )
    .unwrap();
    assert_eq!(fallback.accent_color, DEFAULT_ACCENT_COLOR);
}

#[test]
fn leerer_entwurf_hat_heute_als_datum_und_die_texte_der_einstellungen() {
    let conn = workshop();
    let draft = create_draft(&conn, NewDraft::default()).unwrap();
    assert_eq!(draft.summary.status, InvoiceStatus::Draft);
    assert_eq!(draft.summary.kind, InvoiceKind::Invoice);
    assert_eq!(draft.summary.number, None);
    assert_eq!(draft.doc.invoice_date, today(&conn).unwrap());
    assert_eq!(draft.doc.service_date, draft.doc.invoice_date);
    assert_eq!(draft.doc.payment_method, PaymentMethod::Transfer);
    assert_eq!(draft.doc.payment_term_days, 14);
    assert_eq!(draft.doc.intro, InvoiceSettings::default().intro_text);
    assert_eq!(draft.doc.closing, InvoiceSettings::default().closing_text);
    assert_eq!(draft.doc.items.len(), 1);
    assert!(is_blank_item(&draft.doc.items[0]));
    assert_eq!(draft.doc.items[0].quantity_milli, 1000);
    assert_eq!(draft.doc.items[0].tax_rate_bp, 1900);
    assert!(draft.prices_include_tax && !draft.small_business);

    // Kunde und Positionen fehlen noch: Beides sperrt das Stellen.
    let blocking: Vec<&str> = draft
        .checks
        .iter()
        .filter(|check| check.blocking)
        .map(|check| check.field.as_str())
        .collect();
    assert_eq!(blocking, vec!["recipient.name", "items"]);
    assert_eq!(list_invoices(&conn).unwrap().len(), 1);
}

#[test]
fn entwurf_aus_fahrzeug_uebernimmt_kunde_fahrzeug_und_offene_betraege() {
    let conn = workshop();
    let golf = vehicle(&conn, "Schneider", "VW Golf", "m-ab 1234");
    let corsa = vehicle(&conn, "Huber", "Opel Corsa", "RO-H 1");
    let brakes = open_payment(&conn, Some(&golf.id), "Schneider", 48650, "Bremsen vorne");
    let service = open_payment(&conn, Some(&golf.id), "Schneider", 12000, "");
    let paid = open_payment(&conn, Some(&golf.id), "Schneider", 5000, "Anzahlung");
    db::mark_payment_paid(&conn, &paid.id).unwrap();
    open_payment(&conn, Some(&corsa.id), "Huber", 9900, "Ölwechsel");

    let draft = create_draft(&conn, from_vehicle(&golf.id)).unwrap();
    assert_eq!(draft.summary.vehicle_id.as_deref(), Some(golf.id.as_str()));
    assert_eq!(draft.doc.recipient.name, "Schneider");
    assert_eq!(draft.doc.vehicle.name, "VW Golf");
    assert_eq!(draft.doc.vehicle.license_plate, "M-AB 1234");
    // Nur die offenen Beträge dieses Fahrzeugs werden zu Positionen.
    let mut items: Vec<(String, i64, Option<String>)> = draft
        .doc
        .items
        .iter()
        .map(|item| {
            (
                item.description.clone(),
                item.unit_price_cents,
                item.source_payment_id.clone(),
            )
        })
        .collect();
    items.sort();
    assert_eq!(
        items,
        vec![
            ("Bremsen vorne".to_string(), 48650, Some(brakes.id.clone())),
            (
                "Werkstattleistung".to_string(),
                12000,
                Some(service.id.clone())
            ),
        ]
    );
    assert_eq!(draft.totals.gross_cents, 60650);
    assert_eq!(draft.summary.gross_cents, 60650);

    // Ein zweiter Klick auf „Rechnung“ öffnet denselben Entwurf wieder.
    let again = create_draft(&conn, from_vehicle(&golf.id)).unwrap();
    assert_eq!(again.summary.id, draft.summary.id);
    assert_eq!(list_invoices(&conn).unwrap().len(), 1);

    let err = create_draft(&conn, from_vehicle("fehlt")).unwrap_err();
    assert_eq!(err.code, ErrorCode::NotFound);
}

#[test]
fn entwurf_aus_offenem_betrag() {
    let conn = workshop();
    let payment = open_payment(&conn, None, "Lang", 12990, "Inspektion");
    let draft = create_draft(&conn, from_payment(&payment.id)).unwrap();
    assert_eq!(draft.doc.recipient.name, "Lang");
    assert_eq!(draft.doc.items.len(), 1);
    assert_eq!(draft.doc.items[0].description, "Inspektion");
    assert_eq!(draft.doc.items[0].unit_price_cents, 12990);
    assert_eq!(
        draft.doc.items[0].source_payment_id.as_deref(),
        Some(payment.id.as_str())
    );
    let again = create_draft(&conn, from_payment(&payment.id)).unwrap();
    assert_eq!(again.summary.id, draft.summary.id);

    // Mit Fahrzeug an der Zahlung kommen dessen Angaben mit.
    let golf = vehicle(&conn, "Schneider", "VW Golf", "M-AB 1");
    let linked = open_payment(&conn, Some(&golf.id), "Schneider", 5000, "");
    let with_vehicle = create_draft(&conn, from_payment(&linked.id)).unwrap();
    assert_eq!(
        with_vehicle.summary.vehicle_id.as_deref(),
        Some(golf.id.as_str())
    );
    assert_eq!(with_vehicle.doc.vehicle.name, "VW Golf");
    assert_eq!(with_vehicle.doc.items[0].description, "Werkstattleistung");

    // Bezahlte Beträge sind nicht mehr offen.
    let paid = open_payment(&conn, None, "Bar", 100, "");
    db::mark_payment_paid(&conn, &paid.id).unwrap();
    let err = create_draft(&conn, from_payment(&paid.id)).unwrap_err();
    assert_eq!(err.field.as_deref(), Some("paymentId"));
    assert_eq!(
        create_draft(&conn, from_payment("fehlt")).unwrap_err().code,
        ErrorCode::NotFound
    );
}

#[test]
fn wer_netto_rechnet_bekommt_die_steuer_herausgerechnet() {
    let conn = workshop();
    with_settings(&conn, |settings| settings.prices_include_tax = false);
    let payment = open_payment(&conn, None, "Lang", 11900, "Inspektion");
    let draft = create_draft(&conn, from_payment(&payment.id)).unwrap();
    assert_eq!(draft.doc.items[0].unit_price_cents, 10000);
    assert_eq!(draft.totals.gross_cents, 11900);
    assert!(!draft.prices_include_tax);
}

#[test]
fn speichern_saeubert_und_prueft_den_entwurf() {
    let conn = workshop();
    let created = create_draft(&conn, NewDraft::default()).unwrap();
    let id = created.summary.id.clone();
    let mut doc = created.doc.clone();
    doc.recipient.name = "  Anna   Müller ".to_string();
    doc.vehicle.license_plate = " ro  am 12 ".to_string();
    doc.vehicle.vin = " wvw zzz auz fw 123456 ".to_string();
    doc.payment_term_days = 4000;
    doc.items = vec![
        InvoiceItem {
            id: "a".to_string(),
            description: "  Öl  wechsel ".to_string(),
            quantity_milli: 1000,
            unit: " Stk ".to_string(),
            unit_price_cents: 8900,
            tax_rate_bp: 99_999,
            source_payment_id: None,
        },
        InvoiceItem {
            id: "a".to_string(),
            description: "Filter".to_string(),
            quantity_milli: 2000,
            unit: String::new(),
            unit_price_cents: 1500,
            tax_rate_bp: 700,
            source_payment_id: Some("kein gültiger Schlüssel!".to_string()),
        },
    ];
    let saved = update_draft(&conn, &id, doc).unwrap();
    assert_eq!(saved.doc.recipient.name, "Anna Müller");
    assert_eq!(saved.summary.customer_name, "Anna Müller");
    assert_eq!(saved.doc.vehicle.license_plate, "RO AM 12");
    assert_eq!(saved.summary.license_plate, "RO AM 12");
    assert_eq!(saved.doc.vehicle.vin, "WVWZZZAUZFW123456");
    assert_eq!(saved.doc.payment_term_days, 365);
    assert_eq!(saved.doc.items[0].description, "Öl wechsel");
    assert_eq!(saved.doc.items[0].unit, "Stk");
    assert_eq!(saved.doc.items[0].tax_rate_bp, 1900);
    assert_eq!(saved.doc.items[0].id, "a");
    // Doppelte Schlüssel werden ersetzt, damit jede Position ansprechbar bleibt.
    assert_ne!(saved.doc.items[1].id, "a");
    assert_eq!(saved.doc.items[1].tax_rate_bp, 700);
    assert_eq!(saved.doc.items[1].source_payment_id, None);
    assert_eq!(saved.totals.line_totals, vec![8900, 3000]);
    assert_eq!(saved.totals.gross_cents, 11900);

    let mut bad = saved.doc.clone();
    bad.invoice_date = "2026-02-30".to_string();
    assert_eq!(
        update_draft(&conn, &id, bad).unwrap_err().field.as_deref(),
        Some("invoiceDate")
    );
    let mut bad = saved.doc.clone();
    bad.service_date = "gestern".to_string();
    assert_eq!(
        update_draft(&conn, &id, bad).unwrap_err().field.as_deref(),
        Some("serviceDate")
    );
    let mut many = saved.doc.clone();
    many.items = (0..=MAX_ITEMS)
        .map(|index| filled_item(&format!("P{index}"), 1000, 100))
        .collect();
    assert_eq!(
        update_draft(&conn, &id, many).unwrap_err().field.as_deref(),
        Some("items")
    );
    // Abgelehnte Eingaben lassen den gespeicherten Entwurf, wie er war.
    assert_eq!(get_invoice(&conn, &id).unwrap(), saved);

    // Ohne Leistungsdatum gilt das Rechnungsdatum.
    let mut same_day = saved.doc.clone();
    same_day.service_date = String::new();
    assert_eq!(
        update_draft(&conn, &id, same_day).unwrap().doc.service_date,
        saved.doc.invoice_date
    );
    assert_eq!(
        update_draft(&conn, "fehlt", saved.doc).unwrap_err().code,
        ErrorCode::NotFound
    );
}

#[test]
fn stellen_vergibt_die_nummer_und_setzt_den_betrag_unter_die_offenen_zahlungen() {
    let conn = workshop();
    let year = current_year(&conn);
    let draft = draft(&conn, "Anna Müller", 48650);
    let invoice = issue(&conn, &draft.summary.id).unwrap();

    assert_eq!(invoice.summary.status, InvoiceStatus::Issued);
    assert_eq!(
        invoice.summary.number.as_deref(),
        Some(format!("RE-{year}-0001").as_str())
    );
    assert_eq!(invoice.summary.gross_cents, 48650);
    assert_eq!(
        invoice.summary.due_date,
        dates::add_days(&invoice.doc.invoice_date, 14)
    );
    assert_eq!(invoice.summary.paid_at, None);
    assert!(invoice.summary.issued_at.is_some());
    assert!(invoice.checks.is_empty());
    assert_eq!(
        (invoice.totals.net_cents, invoice.totals.tax_cents),
        (40882, 7768)
    );

    let open = db::list_open_payments(&conn).unwrap();
    assert_eq!(open.len(), 1);
    assert_eq!(open[0].amount_cents, 48650);
    assert_eq!(open[0].customer_name, "Anna Müller");
    assert_eq!(
        open[0].invoice_id.as_deref(),
        Some(invoice.summary.id.as_str())
    );
    assert_eq!(open[0].invoice_number, invoice.summary.number);

    let second = issued(&conn, "Huber", 10000);
    assert_eq!(
        second.summary.number.as_deref(),
        Some(format!("RE-{year}-0002").as_str())
    );
    // Dieselbe Rechnung lässt sich kein zweites Mal stellen.
    let err = issue(&conn, &invoice.summary.id).unwrap_err();
    assert_eq!(err.field.as_deref(), Some("status"));
    assert_eq!(db::list_open_payments(&conn).unwrap().len(), 2);
}

#[test]
fn gestellte_rechnungen_sind_unveraenderlich() {
    let conn = workshop();
    let invoice = issued(&conn, "Anna Müller", 48650);
    let id = invoice.summary.id.clone();

    let mut doc = invoice.doc.clone();
    doc.items[0].unit_price_cents = 1;
    assert_eq!(
        update_draft(&conn, &id, doc).unwrap_err().field.as_deref(),
        Some("status")
    );
    assert_eq!(
        discard_draft(&conn, &id).unwrap_err().field.as_deref(),
        Some("status")
    );
    assert_eq!(
        restore_draft(&conn, &id).unwrap_err().field.as_deref(),
        Some("status")
    );

    // Auch an den Regeln der App vorbei lässt die Datenbank nichts zu.
    for statement in [
        "UPDATE invoices SET gross_cents = 1 WHERE id = ?1",
        "UPDATE invoices SET doc = '{}' WHERE id = ?1",
        "UPDATE invoices SET status = 'draft', number = NULL WHERE id = ?1",
        "DELETE FROM invoices WHERE id = ?1",
    ] {
        assert!(conn.execute(statement, [&id]).is_err(), "{statement}");
    }
    purge_discarded_drafts(&conn).unwrap();
    assert_eq!(get_invoice(&conn, &id).unwrap(), invoice);

    // Spätere Änderungen der Einstellungen ändern die gestellte Rechnung nicht.
    with_settings(&conn, |settings| {
        settings.company_name = "Neuer Name GmbH".to_string();
        settings.small_business = true;
    });
    assert_eq!(get_invoice(&conn, &id).unwrap(), invoice);
    let source = render_source(&conn, &id).unwrap();
    assert_eq!(source.issuer.company_name, "Kfz-Werkstatt Müller");
    assert!(!source.issuer.small_business);
    assert_eq!(source.watermark, None);
    assert_eq!(source.number, invoice.summary.number);
}

#[test]
fn offene_betraege_gehen_in_der_rechnung_auf() {
    let conn = workshop();
    let golf = vehicle(&conn, "Schneider", "VW Golf", "M-AB 1");
    let brakes = open_payment(&conn, Some(&golf.id), "Schneider", 48650, "Bremsen vorne");
    let oil = open_payment(&conn, Some(&golf.id), "Schneider", 8900, "Ölwechsel");
    let tires = open_payment(&conn, Some(&golf.id), "Schneider", 20000, "Reifen");

    let draft = create_draft(&conn, from_vehicle(&golf.id)).unwrap();
    // Die Reifen zahlt der Kunde getrennt: Die Position kommt aus der Rechnung.
    let mut doc = draft.doc.clone();
    doc.items
        .retain(|item| item.source_payment_id.as_deref() != Some(tires.id.as_str()));
    update_draft(&conn, &draft.summary.id, doc).unwrap();
    let invoice = issue(&conn, &draft.summary.id).unwrap();
    assert_eq!(invoice.summary.gross_cents, 57550);
    assert!(invoice
        .doc
        .items
        .iter()
        .all(|item| item.source_payment_id.is_none()));

    // Offen sind jetzt die Rechnung und die Reifen – nicht mehr drei Einzelbeträge.
    let mut open: Vec<(i64, bool)> = db::list_open_payments(&conn)
        .unwrap()
        .iter()
        .map(|payment| (payment.amount_cents, payment.invoice_id.is_some()))
        .collect();
    open.sort();
    assert_eq!(open, vec![(20000, false), (57550, true)]);

    let sources = [
        db::get_payment(&conn, &brakes.id).unwrap(),
        db::get_payment(&conn, &oil.id).unwrap(),
    ];
    let linked = sources
        .iter()
        .filter(|payment| payment.invoice_id.is_some())
        .count();
    let absorbed = sources
        .iter()
        .filter(|payment| payment.archived_at.is_some())
        .count();
    assert_eq!((linked, absorbed), (1, 1));
    // An der Zahlung der Rechnung stehen die Notizen beider Beträge, nicht nur die erste –
    // in der Reihenfolge der Positionen. (Beide Beträge entstehen hier im selben
    // Augenblick; welcher zuerst kommt, ist deshalb nicht festgelegt.)
    let invoice_payment = sources
        .iter()
        .find(|payment| payment.invoice_id.is_some())
        .unwrap();
    let positions: Vec<&str> = invoice
        .doc
        .items
        .iter()
        .map(|item| item.description.as_str())
        .collect();
    assert_eq!(invoice_payment.note, positions.join(" · "));
    let mut notes: Vec<&str> = invoice_payment.note.split(" · ").collect();
    notes.sort_unstable();
    assert_eq!(notes, vec!["Bremsen vorne", "Ölwechsel"]);
    let tires_now = db::get_payment(&conn, &tires.id).unwrap();
    assert_eq!(tires_now.invoice_id, None);
    assert_eq!(tires_now.archived_at, None);
}

#[test]
fn bar_und_karte_gelten_beim_stellen_als_bezahlt() {
    let conn = workshop();
    for method in [PaymentMethod::Cash, PaymentMethod::Card] {
        let draft = draft(&conn, "Barzahler", 8900);
        let mut doc = draft.doc.clone();
        doc.payment_method = method;
        update_draft(&conn, &draft.summary.id, doc).unwrap();
        let invoice = issue(&conn, &draft.summary.id).unwrap();
        assert!(invoice.summary.paid_at.is_some());
        assert_eq!(invoice.summary.due_date, None);
    }
    assert!(db::list_open_payments(&conn).unwrap().is_empty());
    assert_eq!(db::list_paid_payments(&conn).unwrap().len(), 2);
}

#[test]
fn stellen_verlangt_vollstaendige_angaben() {
    // Noch ohne Betriebsangaben.
    let conn = test_conn();
    let draft = draft(&conn, "Anna", 5000);
    let id = draft.summary.id.clone();
    let err = issue(&conn, &id).unwrap_err();
    assert_eq!(err.code, ErrorCode::Validation);
    assert_eq!(err.field.as_deref(), Some("settings"));
    assert!(err.message.contains("Steuernummer oder USt-IdNr."));
    update_settings(&conn, complete_settings()).unwrap();

    let base = get_invoice(&conn, &id).unwrap().doc;
    let item_id = base.items[0].id.clone();
    let expect = |change: &dyn Fn(&mut InvoiceDoc), field: &str| {
        let mut doc = base.clone();
        change(&mut doc);
        update_draft(&conn, &id, doc).unwrap();
        let err = issue(&conn, &id).unwrap_err();
        assert_eq!(err.code, ErrorCode::Validation);
        assert_eq!(err.field.as_deref(), Some(field), "{}", err.message);
    };
    expect(&|doc| doc.recipient.name.clear(), "recipient.name");
    expect(&|doc| doc.items.clear(), "items");
    expect(&|doc| doc.items[0].unit_price_cents = 0, "items");
    expect(&|doc| doc.items[0].unit_price_cents = -5000, "items");
    expect(
        &|doc| doc.items[0].quantity_milli = 0,
        &format!("items.{item_id}.quantity"),
    );
    expect(
        &|doc| doc.items[0].description.clear(),
        &format!("items.{item_id}.description"),
    );

    // Kein Versuch hat eine Nummer verbraucht.
    assert!(list_invoices(&conn)
        .unwrap()
        .iter()
        .all(|invoice| invoice.number.is_none()));
    assert_eq!(settings_view(&conn).unwrap().next_counter, 1);

    update_draft(&conn, &id, base.clone()).unwrap();
    let invoice = issue(&conn, &id).unwrap();
    assert!(invoice
        .summary
        .number
        .as_deref()
        .unwrap()
        .ends_with("-0001"));
}

#[test]
fn hinweise_ohne_sperre() {
    let conn = workshop();
    with_settings(&conn, |settings| settings.iban.clear());
    let created = create_draft(&conn, NewDraft::default()).unwrap();
    let id = created.summary.id.clone();
    let mut doc = created.doc.clone();
    doc.recipient.name = "Anna".to_string();
    doc.items = vec![filled_item("Motor", 1000, 25_001)];
    let detail = update_draft(&conn, &id, doc.clone()).unwrap();
    let hints: Vec<(&str, bool)> = detail
        .checks
        .iter()
        .map(|check| (check.field.as_str(), check.blocking))
        .collect();
    assert_eq!(
        hints,
        vec![("recipient.street", false), ("settings.iban", false)]
    );

    // Genau 250 € sind noch eine Kleinbetragsrechnung: kein Hinweis zur Anschrift.
    doc.items[0].unit_price_cents = 25_000;
    let detail = update_draft(&conn, &id, doc).unwrap();
    assert!(!detail
        .checks
        .iter()
        .any(|check| check.field == "recipient.street"));
    // Hinweise sperren das Stellen nicht.
    assert!(issue(&conn, &id).is_ok());
}

#[test]
fn nummernkreis_beginnt_jedes_jahr_neu_und_laesst_sich_vorstellen() {
    let conn = workshop();
    let year = current_year(&conn);
    let issue_dated = |date: &str| {
        let draft = draft(&conn, "Kunde", 1000);
        let mut doc = draft.doc.clone();
        doc.invoice_date = date.to_string();
        doc.service_date = date.to_string();
        update_draft(&conn, &draft.summary.id, doc).unwrap();
        issue(&conn, &draft.summary.id)
            .unwrap()
            .summary
            .number
            .unwrap()
    };
    assert_eq!(issue_dated("2031-03-01"), "RE-2031-0001");
    assert_eq!(issue_dated("2031-03-02"), "RE-2031-0002");
    assert_eq!(issue_dated("2032-01-02"), "RE-2032-0001");
    // Eine nachträglich auf das alte Jahr datierte Rechnung zählt dort weiter.
    assert_eq!(issue_dated("2031-12-31"), "RE-2031-0003");

    // Umstieg von einem anderen Programm: Es geht bei 137 weiter.
    set_next_counter(&conn, 137).unwrap();
    let view = settings_view(&conn).unwrap();
    assert_eq!(view.next_number, format!("RE-{year}-0137"));
    assert_eq!(view.next_counter, 137);
    assert_eq!(
        issued(&conn, "Kunde", 1000).summary.number.unwrap(),
        format!("RE-{year}-0137")
    );
    // Zurück geht es nie: 137 ist vergeben.
    let err = set_next_counter(&conn, 137).unwrap_err();
    assert_eq!(err.field.as_deref(), Some("nextCounter"));
    assert!(err.message.contains("138"), "{}", err.message);
    set_next_counter(&conn, 138).unwrap();
    assert_eq!(settings_view(&conn).unwrap().next_counter, 138);
}

#[test]
fn formatwechsel_vergibt_keine_nummer_doppelt() {
    let conn = workshop();
    let set_format = |format: &str| {
        with_settings(&conn, |settings| {
            settings.number_format = format.to_string()
        });
    };
    let issue_dated = |date: &str| {
        let draft = draft(&conn, "Kunde", 1000);
        let mut doc = draft.doc.clone();
        doc.invoice_date = date.to_string();
        update_draft(&conn, &draft.summary.id, doc).unwrap();
        issue(&conn, &draft.summary.id)
            .unwrap()
            .summary
            .number
            .unwrap()
    };

    // Ohne Jahr im Format gibt es einen einzigen Nummernkreis.
    set_format("{NNN}");
    assert_eq!(issue_dated("2031-01-01"), "001");
    assert_eq!(issue_dated("2032-01-01"), "002");
    // Mit Jahr beginnt ein neuer Kreis bei 1 …
    set_format("R{JJ}-{N}");
    assert_eq!(issue_dated("2031-06-01"), "R31-1");
    // … und der alte zählt später dort weiter, wo er war.
    set_format("{NNN}");
    assert_eq!(issue_dated("2031-07-01"), "003");

    // Lautet eine neue Nummer zufällig wie eine alte, wird sie übersprungen. Der
    // Kreis des Jahres 2031 steht nach „R31-1“ bei 1 und zählt mit 2 weiter; die
    // „2031-4“ gibt es schon aus dem Format ohne Jahr.
    set_format("2031-{N}");
    assert_eq!(issue_dated("2031-08-01"), "2031-4");
    set_format("{JJJJ}-{N}");
    let numbers: Vec<String> = (0..4).map(|_| issue_dated("2031-09-01")).collect();
    assert_eq!(numbers, vec!["2031-2", "2031-3", "2031-5", "2031-6"]);

    let all: Vec<String> = list_invoices(&conn)
        .unwrap()
        .into_iter()
        .filter_map(|invoice| invoice.number)
        .collect();
    let unique: HashSet<&String> = all.iter().collect();
    assert_eq!(unique.len(), all.len());
}

#[test]
fn storno_erzeugt_eine_stornorechnung_und_nimmt_den_offenen_betrag_heraus() {
    let conn = workshop();
    let invoice = issued(&conn, "Anna Müller", 48650);
    let id = invoice.summary.id.clone();
    let number = invoice.summary.number.clone().unwrap();

    let storno = cancel(&conn, &id).unwrap();
    assert_eq!(storno.summary.kind, InvoiceKind::Cancellation);
    assert_eq!(storno.summary.status, InvoiceStatus::Issued);
    assert_eq!(
        storno.summary.cancels_number.as_deref(),
        Some(number.as_str())
    );
    assert!(storno.summary.number.as_deref().unwrap().ends_with("-0002"));
    assert_eq!(storno.summary.gross_cents, -48650);
    assert_eq!(
        (storno.totals.net_cents, storno.totals.tax_cents),
        (-40882, -7768)
    );
    assert_eq!(storno.doc.items[0].quantity_milli, -1000);
    assert!(storno.doc.intro.contains(&number));
    assert_eq!(storno.doc.invoice_date, today(&conn).unwrap());
    assert_eq!(storno.summary.due_date, None);

    // Die Rechnung selbst bleibt, wie sie war, und gilt nun als storniert.
    let original = get_invoice(&conn, &id).unwrap();
    assert_eq!(original.summary.cancelled_by_number, storno.summary.number);
    assert_eq!(original.doc, invoice.doc);
    assert_eq!(original.totals, invoice.totals);
    assert!(db::list_open_payments(&conn).unwrap().is_empty());
    assert!(db::list_paid_payments(&conn).unwrap().is_empty());

    assert_eq!(
        cancel(&conn, &id).unwrap_err().field.as_deref(),
        Some("status")
    );
    assert_eq!(
        cancel(&conn, &storno.summary.id)
            .unwrap_err()
            .field
            .as_deref(),
        Some("kind")
    );
    let draft = draft(&conn, "Entwurf", 100);
    assert_eq!(
        cancel(&conn, &draft.summary.id)
            .unwrap_err()
            .field
            .as_deref(),
        Some("status")
    );
    assert_eq!(
        set_paid(&conn, &id, true).unwrap_err().field.as_deref(),
        Some("status")
    );
    assert_eq!(
        set_paid(&conn, &storno.summary.id, true)
            .unwrap_err()
            .field
            .as_deref(),
        Some("status")
    );

    let source = render_source(&conn, &storno.summary.id).unwrap();
    assert_eq!(source.kind, InvoiceKind::Cancellation);
    assert_eq!(
        source.cancels,
        Some((number, invoice.doc.invoice_date.clone()))
    );
    assert_eq!(source.watermark, None);
}

#[test]
fn storno_einer_bezahlten_rechnung_laesst_die_zahlung_in_der_historie() {
    let conn = workshop();
    let invoice = issued(&conn, "Anna", 5000);
    set_paid(&conn, &invoice.summary.id, true).unwrap();
    cancel(&conn, &invoice.summary.id).unwrap();
    assert_eq!(db::list_paid_payments(&conn).unwrap().len(), 1);
    assert!(get_invoice(&conn, &invoice.summary.id)
        .unwrap()
        .summary
        .paid_at
        .is_some());
}

#[test]
fn bezahlt_ist_dieselbe_zahlung_wie_bei_den_offenen_zahlungen() {
    let conn = workshop();
    let invoice = issued(&conn, "Anna", 5000);
    let id = invoice.summary.id.clone();

    let paid = set_paid(&conn, &id, true).unwrap();
    assert!(paid.summary.paid_at.is_some());
    assert!(db::list_open_payments(&conn).unwrap().is_empty());
    assert_eq!(db::list_paid_payments(&conn).unwrap().len(), 1);
    let reopened = set_paid(&conn, &id, false).unwrap();
    assert_eq!(reopened.summary.paid_at, None);

    // „✓ Bezahlt“ bei den offenen Zahlungen wirkt genauso auf die Rechnung.
    let payment = db::list_open_payments(&conn).unwrap().remove(0);
    db::mark_payment_paid(&conn, &payment.id).unwrap();
    assert!(get_invoice(&conn, &id).unwrap().summary.paid_at.is_some());
    db::restore_payment(&conn, &payment.id).unwrap();
    assert_eq!(get_invoice(&conn, &id).unwrap().summary.paid_at, None);

    let draft = draft(&conn, "Entwurf", 100);
    assert_eq!(
        set_paid(&conn, &draft.summary.id, true)
            .unwrap_err()
            .field
            .as_deref(),
        Some("status")
    );
}

#[test]
fn betrag_einer_rechnung_laesst_sich_bei_den_zahlungen_nicht_aendern() {
    let conn = workshop();
    let invoice = issued(&conn, "Anna", 5000);
    let number = invoice.summary.number.clone().unwrap();
    let payment = db::list_open_payments(&conn).unwrap().remove(0);

    let err = db::update_payment(
        &conn,
        &payment.id,
        PaymentPatch {
            amount_cents: Some(1),
            ..PaymentPatch::default()
        },
    )
    .unwrap_err();
    assert_eq!(err.field.as_deref(), Some("amountCents"));
    assert!(err.message.contains(&number));
    let err = db::update_payment(
        &conn,
        &payment.id,
        PaymentPatch {
            customer_name: Some("Jemand anders".to_string()),
            ..PaymentPatch::default()
        },
    )
    .unwrap_err();
    assert_eq!(err.field.as_deref(), Some("customerName"));

    // Die Notiz bleibt frei; unveränderte Werte stören nicht.
    let noted = db::update_payment(
        &conn,
        &payment.id,
        PaymentPatch {
            note: Some(" zahlt Freitag ".to_string()),
            amount_cents: Some(5000),
            customer_name: Some("Anna".to_string()),
            ..PaymentPatch::default()
        },
    )
    .unwrap();
    assert_eq!(noted.note, "zahlt Freitag");
    assert_eq!(noted.amount_cents, 5000);
    assert_eq!(noted.invoice_id, payment.invoice_id);
    assert_eq!(noted.invoice_number.as_deref(), Some(number.as_str()));
}

#[test]
fn verwerfen_laesst_sich_bis_zum_naechsten_start_zurueckholen() {
    let conn = workshop();
    let draft = draft(&conn, "Anna", 5000);
    let id = draft.summary.id.clone();

    discard_draft(&conn, &id).unwrap();
    assert!(list_invoices(&conn).unwrap().is_empty());
    assert_eq!(
        get_invoice(&conn, &id).unwrap_err().code,
        ErrorCode::NotFound
    );
    assert_eq!(
        update_draft(&conn, &id, draft.doc.clone())
            .unwrap_err()
            .code,
        ErrorCode::NotFound
    );
    assert_eq!(issue(&conn, &id).unwrap_err().code, ErrorCode::NotFound);

    let restored = restore_draft(&conn, &id).unwrap();
    assert_eq!(restored.doc, draft.doc);
    assert_eq!(list_invoices(&conn).unwrap().len(), 1);

    discard_draft(&conn, &id).unwrap();
    purge_discarded_drafts(&conn).unwrap();
    assert_eq!(
        restore_draft(&conn, &id).unwrap_err().code,
        ErrorCode::NotFound
    );
    // Ein Entwurf verbraucht keine Nummer.
    assert_eq!(settings_view(&conn).unwrap().next_counter, 1);
}

#[test]
fn vorschlaege_lernen_aus_gestellten_rechnungen() {
    let conn = workshop();
    assert!(list_catalog(&conn).unwrap().is_empty());
    assert!(list_recipients(&conn).unwrap().is_empty());
    let golf = vehicle(&conn, "Anna Müller", "VW Golf", "RO-AM 12");

    let first = create_draft(&conn, from_vehicle(&golf.id)).unwrap();
    let mut doc = first.doc.clone();
    doc.recipient.street = "Gartenweg 3".to_string();
    doc.recipient.zip = "83024".to_string();
    doc.recipient.city = "Rosenheim".to_string();
    doc.vehicle.vin = "WVWZZZAUZFW123456".to_string();
    doc.items = vec![
        InvoiceItem {
            unit: "Std".to_string(),
            ..filled_item("Arbeitszeit", 1500, 9500)
        },
        filled_item("Ölwechsel", 1000, 8900),
        filled_item("Nachlass", 1000, -1000),
    ];
    update_draft(&conn, &first.summary.id, doc).unwrap();
    issue(&conn, &first.summary.id).unwrap();

    // Leistungen sind gemerkt, der Nachlass nicht.
    let catalog = list_catalog(&conn).unwrap();
    let mut names: Vec<&str> = catalog
        .iter()
        .map(|entry| entry.description.as_str())
        .collect();
    names.sort();
    assert_eq!(names, vec!["Arbeitszeit", "Ölwechsel"]);
    let work = catalog
        .iter()
        .find(|entry| entry.description == "Arbeitszeit")
        .unwrap();
    assert_eq!(
        (
            work.unit.as_str(),
            work.unit_price_cents,
            work.tax_rate_bp,
            work.use_count
        ),
        ("Std", 9500, 1900, 1)
    );

    // Der Kunde kommt wieder: Anschrift und FIN stehen schon im neuen Entwurf.
    let second = create_draft(&conn, from_vehicle(&golf.id)).unwrap();
    assert_ne!(second.summary.id, first.summary.id);
    assert_eq!(second.doc.recipient.street, "Gartenweg 3");
    assert_eq!(second.doc.recipient.zip, "83024");
    assert_eq!(second.doc.recipient.city, "Rosenheim");
    assert_eq!(second.doc.vehicle.vin, "WVWZZZAUZFW123456");
    // Der Betrag der ersten Rechnung ist keine neue Position.
    assert!(second.doc.items.iter().all(is_blank_item));

    // Neuer Preis: Der Vorschlag nennt den zuletzt berechneten.
    let mut doc = second.doc.clone();
    doc.items = vec![filled_item("arbeitszeit", 1000, 9900)];
    update_draft(&conn, &second.summary.id, doc).unwrap();
    issue(&conn, &second.summary.id).unwrap();
    let catalog = list_catalog(&conn).unwrap();
    assert_eq!(catalog.len(), 2);
    // Das Häufigste steht oben.
    assert_eq!(catalog[0].description, "arbeitszeit");
    assert_eq!(
        (catalog[0].unit_price_cents, catalog[0].use_count),
        (9900, 2)
    );

    let recipients = list_recipients(&conn).unwrap();
    assert_eq!(recipients.len(), 1);
    assert_eq!(recipients[0].name, "Anna Müller");
    assert_eq!(recipients[0].street, "Gartenweg 3");

    // Wechsel zwischen brutto und netto: Gemerkte Preise wären jetzt falsch.
    with_settings(&conn, |settings| settings.prices_include_tax = false);
    assert!(list_catalog(&conn).unwrap().is_empty());
}

#[test]
fn kopie_uebernimmt_den_inhalt_als_neuen_entwurf() {
    let conn = workshop();
    let invoice = issued(&conn, "Anna Müller", 48650);
    let copy = create_draft(&conn, copy_of(&invoice.summary.id)).unwrap();
    assert_eq!(copy.summary.status, InvoiceStatus::Draft);
    assert_eq!(copy.summary.number, None);
    assert_ne!(copy.summary.id, invoice.summary.id);
    assert_eq!(copy.doc.recipient, invoice.doc.recipient);
    assert_eq!(copy.doc.items.len(), 1);
    assert_eq!(copy.doc.items[0].description, "Inspektion");
    assert_eq!(copy.doc.items[0].unit_price_cents, 48650);
    assert_ne!(copy.doc.items[0].id, invoice.doc.items[0].id);
    assert_eq!(copy.doc.invoice_date, today(&conn).unwrap());

    let storno = cancel(&conn, &invoice.summary.id).unwrap();
    assert_eq!(
        create_draft(&conn, copy_of(&storno.summary.id))
            .unwrap_err()
            .field
            .as_deref(),
        Some("copyOf")
    );
    assert_eq!(
        create_draft(&conn, copy_of("fehlt")).unwrap_err().code,
        ErrorCode::NotFound
    );
}

#[test]
fn liste_zeigt_entwuerfe_zuerst_dann_die_neueste_rechnung() {
    let conn = workshop();
    let first = issued(&conn, "Erste", 1000);
    let second = issued(&conn, "Zweite", 2000);
    let draft = draft(&conn, "Entwurf", 3000);
    let ids: Vec<String> = list_invoices(&conn)
        .unwrap()
        .into_iter()
        .map(|invoice| invoice.id)
        .collect();
    assert_eq!(
        ids,
        vec![draft.summary.id, second.summary.id, first.summary.id]
    );
}

#[test]
fn entwurf_folgt_den_einstellungen_bis_er_gestellt_wird() {
    let conn = workshop();
    let draft = draft(&conn, "Anna", 11900);
    assert_eq!(draft.totals.tax_cents, 1900);

    with_settings(&conn, |settings| settings.small_business = true);
    let now = get_invoice(&conn, &draft.summary.id).unwrap();
    assert!(now.small_business);
    assert_eq!((now.totals.tax_cents, now.totals.gross_cents), (0, 11900));
    assert_eq!(list_invoices(&conn).unwrap()[0].gross_cents, 11900);

    let source = render_source(&conn, &draft.summary.id).unwrap();
    assert_eq!(source.watermark, Some("ENTWURF"));
    assert_eq!(source.number, None);
    assert!(source.issuer.small_business);
    assert_eq!(
        source.due_date,
        dates::add_days(&draft.doc.invoice_date, 14)
    );
}

#[test]
fn logo_gehoert_zur_rechnung_von_damals() {
    let conn = workshop();
    let old_logo = sample_png(40, 20);
    set_logo(&conn, &old_logo).unwrap();
    assert!(settings_view(&conn)
        .unwrap()
        .logo_data_url
        .unwrap()
        .starts_with("data:image/png;base64,"));
    let invoice = issued(&conn, "Anna", 5000);

    // Neues Logo, dann gar keins: Die Rechnung behält das Logo von damals.
    set_logo(&conn, &sample_png(80, 20)).unwrap();
    assert_eq!(
        render_source(&conn, &invoice.summary.id)
            .unwrap()
            .logo
            .unwrap()
            .data,
        old_logo
    );
    clear_logo(&conn).unwrap();
    assert!(settings_view(&conn).unwrap().logo_data_url.is_none());
    assert_eq!(
        render_source(&conn, &invoice.summary.id)
            .unwrap()
            .logo
            .unwrap()
            .data,
        old_logo
    );
    // Das nie benutzte Logo ist weg, das alte bleibt, weil die Rechnung es braucht.
    let stored: i64 = conn
        .query_row("SELECT COUNT(*) FROM invoice_assets", [], |row| row.get(0))
        .unwrap();
    assert_eq!(stored, 1);

    assert_eq!(
        set_logo(&conn, b"kein bild").unwrap_err().field.as_deref(),
        Some("logo")
    );
}

#[test]
fn musterrechnung_geht_auch_ohne_betriebsangaben() {
    let conn = test_conn();
    let sample = sample_source(&conn).unwrap();
    assert_eq!(sample.watermark, Some("MUSTER"));
    assert_eq!(sample.issuer.company_name, "Ihr Betrieb");
    assert!(sample.number.as_deref().unwrap().ends_with("-0001"));
    assert_eq!(sample.doc.items.len(), 4);

    update_settings(&conn, complete_settings()).unwrap();
    assert_eq!(
        sample_source(&conn).unwrap().issuer.company_name,
        "Kfz-Werkstatt Müller"
    );
    // Das Muster hinterlässt nichts in der Datenbank.
    assert!(list_invoices(&conn).unwrap().is_empty());
    assert_eq!(settings_view(&conn).unwrap().next_counter, 1);
}

#[test]
fn pdf_und_vorschau_einer_gestellten_rechnung() {
    let conn = workshop();
    let invoice = issued(&conn, "Anna Müller", 48650);
    let id = invoice.summary.id.clone();
    let number = invoice.summary.number.clone().unwrap();

    let (name, bytes) = crate::invoice::render_pdf(&conn, &id).unwrap();
    assert_eq!(name, format!("{number} Anna Müller.pdf"));
    assert!(bytes.starts_with(b"%PDF-1.7"));
    // Dieselbe Rechnung ergibt jederzeit wieder dieselbe Datei, auch nachdem sich
    // die Einstellungen geändert haben.
    assert_eq!(crate::invoice::render_pdf(&conn, &id).unwrap().1, bytes);
    with_settings(&conn, |settings| {
        settings.company_name = "Umbenannt".to_string();
        settings.accent_color = "#c05621".to_string();
    });
    assert_eq!(crate::invoice::render_pdf(&conn, &id).unwrap().1, bytes);

    assert_eq!(crate::invoice::render_preview(&conn, &id).unwrap().len(), 1);
    assert_eq!(crate::invoice::render_sample(&conn).unwrap().len(), 1);
    assert_eq!(
        crate::invoice::render_pdf(&conn, "fehlt").unwrap_err().code,
        ErrorCode::NotFound
    );
}
