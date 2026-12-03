//! Kalendertage ohne Uhrzeit und ohne Zeitzone (`YYYY-MM-DD`), wie sie auf einer
//! Rechnung stehen. Bewusst ohne Datumsbibliothek: gebraucht werden nur Prüfen,
//! Tage addieren und die deutsche Schreibweise.

/// Zerlegt `YYYY-MM-DD` in Jahr, Monat und Tag. Nur echte Kalendertage.
pub fn parse(value: &str) -> Option<(i32, u32, u32)> {
    let bytes = value.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return None;
    }
    let digits = |range: std::ops::Range<usize>| -> Option<u32> {
        bytes[range].iter().try_fold(0u32, |value, byte| {
            byte.is_ascii_digit()
                .then(|| value * 10 + u32::from(byte - b'0'))
        })
    };
    let year = digits(0..4)? as i32;
    let month = digits(5..7)?;
    let day = digits(8..10)?;
    if year < 1 || !(1..=12).contains(&month) || day < 1 || day > days_in_month(year, month) {
        return None;
    }
    Some((year, month, day))
}

pub fn is_valid(value: &str) -> bool {
    parse(value).is_some()
}

fn is_leap_year(year: i32) -> bool {
    year % 4 == 0 && (year % 100 != 0 || year % 400 == 0)
}

fn days_in_month(year: i32, month: u32) -> u32 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if is_leap_year(year) => 29,
        2 => 28,
        _ => 0,
    }
}

/// Tage seit dem 1.1.1970 (proleptischer gregorianischer Kalender).
fn days_from_civil(year: i32, month: u32, day: u32) -> i64 {
    let year = i64::from(year) - i64::from(month <= 2);
    let era = year.div_euclid(400);
    let year_of_era = year.rem_euclid(400);
    let month = i64::from(month);
    let day_of_year = (153 * (month + if month > 2 { -3 } else { 9 }) + 2) / 5 + i64::from(day) - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}

fn civil_from_days(days: i64) -> (i32, u32, u32) {
    let shifted = days + 719_468;
    let era = shifted.div_euclid(146_097);
    let day_of_era = shifted.rem_euclid(146_097);
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_index = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_index + 2) / 5 + 1;
    let month = if month_index < 10 {
        month_index + 3
    } else {
        month_index - 9
    };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    (year as i32, month as u32, day as u32)
}

/// Zählt Tage weiter (z. B. Rechnungsdatum plus Zahlungsziel).
pub fn add_days(value: &str, days: i64) -> Option<String> {
    let (year, month, day) = parse(value)?;
    let (year, month, day) = civil_from_days(days_from_civil(year, month, day) + days);
    (1..=9999)
        .contains(&year)
        .then(|| format!("{year:04}-{month:02}-{day:02}"))
}

/// `2026-11-19` → `19.11.2026`. Ungültige Werte bleiben, wie sie sind.
pub fn german(value: &str) -> String {
    match parse(value) {
        Some((year, month, day)) => format!("{day:02}.{month:02}.{year:04}"),
        None => value.to_string(),
    }
}

pub fn year_of(value: &str) -> Option<i32> {
    parse(value).map(|(year, _, _)| year)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nur_echte_kalendertage_sind_gueltig() {
        assert_eq!(parse("2026-11-19"), Some((2026, 11, 19)));
        assert_eq!(parse("2028-02-29"), Some((2028, 2, 29)));
        for invalid in [
            "2026-02-29",
            "2026-13-01",
            "2026-00-10",
            "2026-11-31",
            "2026-11-00",
            "0000-01-01",
            "26-11-19",
            "2026/11/19",
            "2026-11-19T10:00",
            "2026-1a-19",
            "",
        ] {
            assert!(!is_valid(invalid), "{invalid} darf nicht gültig sein");
        }
    }

    #[test]
    fn tage_addieren_geht_ueber_monat_jahr_und_schalttag() {
        assert_eq!(add_days("2026-11-19", 14).as_deref(), Some("2026-12-03"));
        assert_eq!(add_days("2026-12-25", 14).as_deref(), Some("2027-01-08"));
        assert_eq!(add_days("2028-02-28", 1).as_deref(), Some("2028-02-29"));
        assert_eq!(add_days("2027-02-28", 1).as_deref(), Some("2027-03-01"));
        assert_eq!(add_days("2026-03-01", -1).as_deref(), Some("2026-02-28"));
        assert_eq!(add_days("2026-11-19", 0).as_deref(), Some("2026-11-19"));
        assert_eq!(add_days("kein-datum", 3), None);
    }

    #[test]
    fn tageszaehlung_ist_umkehrbar() {
        for days in [-800_000, -1, 0, 1, 365, 20_000, 2_000_000] {
            let (year, month, day) = civil_from_days(days);
            assert_eq!(days_from_civil(year, month, day), days);
        }
        assert_eq!(days_from_civil(1970, 1, 1), 0);
        assert_eq!(days_from_civil(2000, 3, 1), 11_017);
    }

    #[test]
    fn deutsche_schreibweise() {
        assert_eq!(german("2026-11-09"), "09.11.2026");
        assert_eq!(german("unbekannt"), "unbekannt");
        assert_eq!(year_of("2027-01-08"), Some(2027));
    }
}
