//! Rechnungen als Dateien: der Dateiname, die automatische Ablage in einem Ordner
//! und das Öffnen im PDF-Programm des Rechners. Der Ablageordner gehört zu diesem
//! Rechner, nicht zu den Daten – er steht deshalb in einer eigenen Datei neben der
//! Datenbank und wandert nicht mit einer Sicherung auf einen anderen Rechner.

use std::path::{Path, PathBuf};
#[cfg(not(target_os = "windows"))]
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};

use serde::{Deserialize, Serialize};

use crate::error::ApiError;

use super::model::InvoiceKind;

pub const SETTINGS_FILE: &str = "rechnungen.json";
/// Unterordner für Rechnungen, die zum Ansehen geöffnet werden.
const OPENED_DIR: &str = "rechnungen";
/// So viele Fassungen derselben Rechnung dürfen nebeneinander geöffnet liegen.
const MAX_OPENED_COPIES: u32 = 9;

/// Der Ordner für Rechnungen, die zum Ansehen geöffnet werden.
///
/// Unter Windows liegt er im Temp-Ordner des Benutzers statt bei den App-Daten: Chrome –
/// dort oft das PDF-Programm – lädt keine Dateien aus `AppData\Roaming` oder
/// `AppData\Local` und zeigt stattdessen eine Fehlerseite; aus `Temp` lädt es sie.
/// Der Unterordner heißt wie der Datenordner, damit sich mehrere Installationen nicht
/// in die Quere kommen.
pub fn opened_dir(data_dir: &Path) -> PathBuf {
    if cfg!(target_os = "windows") {
        let name = data_dir
            .file_name()
            .unwrap_or_else(|| std::ffi::OsStr::new("werkstatt-motion"));
        std::env::temp_dir().join(name).join(OPENED_DIR)
    } else {
        data_dir.join(OPENED_DIR)
    }
}

/// Räumt die zum Ansehen geöffneten Kopien weg. Sie sind nur eine Ansicht – die App
/// setzt jede Rechnung bei Bedarf neu –, und Kundendaten sollen nicht liegen bleiben.
/// Was ein PDF-Programm gerade noch festhält, bleibt bis zum nächsten Mal.
pub fn clear_opened(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let is_ours = path
            .extension()
            .is_some_and(|extension| extension == "pdf" || extension == "tmp");
        if is_ours && entry.file_type().is_ok_and(|kind| kind.is_file()) {
            let _ = std::fs::remove_file(path);
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct FileSettings {
    /// Ordner, in den jede gestellte Rechnung zusätzlich als PDF gelegt wird.
    pub export_dir: Option<String>,
}

/// Liest die Einstellungen; fehlt die Datei oder ist sie unlesbar, gilt „kein Ordner“.
pub fn load_settings(path: &Path) -> FileSettings {
    std::fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

pub fn save_settings(path: &Path, settings: &FileSettings) -> Result<(), ApiError> {
    let bytes = serde_json::to_vec_pretty(settings)
        .map_err(|_| ApiError::invoice("Der Ablageordner konnte nicht gespeichert werden"))?;
    std::fs::write(path, bytes)
        .map_err(|_| ApiError::invoice("Der Ablageordner konnte nicht gespeichert werden"))
}

/// Dateiname einer Rechnung, z. B. `RE-2026-0012 Müller.pdf`. Zeichen, die in
/// Dateinamen nicht erlaubt sind (etwa `/` in der Nummer), werden zu `-`.
pub fn file_name(kind: InvoiceKind, number: Option<&str>, customer: &str) -> String {
    let label = match (number, kind) {
        (Some(number), InvoiceKind::Invoice) => number.to_string(),
        (Some(number), InvoiceKind::Cancellation) => format!("Storno {number}"),
        (None, _) => "Rechnung Entwurf".to_string(),
    };
    let raw = format!("{label} {customer}");
    let mut name = String::with_capacity(raw.len());
    for character in raw.chars() {
        let safe = match character {
            '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '-',
            other if other.is_control() => ' ',
            other => other,
        };
        // Mehrere Leerzeichen hintereinander zu einem.
        if safe == ' ' && name.ends_with(' ') {
            continue;
        }
        name.push(safe);
    }
    let name: String = name.trim().chars().take(80).collect();
    // Windows mag weder Punkt noch Leerzeichen am Ende eines Namens.
    let name = name.trim_end_matches(['.', ' ']);
    format!("{name}.pdf")
}

static TEMP_FILE_COUNTER: AtomicU64 = AtomicU64::new(0);

fn write_error() -> ApiError {
    ApiError::invoice("Die PDF-Datei konnte nicht geschrieben werden")
}

/// Schreibt eine Datei vollständig unter vorläufigem Namen und benennt sie dann um.
/// So liegt nie eine halbe Rechnung im Ordner.
pub fn write_atomically(dir: &Path, name: &str, bytes: &[u8]) -> Result<PathBuf, ApiError> {
    use std::io::Write;

    let path = dir.join(name);
    let unique = TEMP_FILE_COUNTER.fetch_add(1, Ordering::Relaxed);
    let temporary = dir.join(format!(".{name}.{}-{unique}.tmp", std::process::id()));
    let written = (|| -> std::io::Result<()> {
        let mut file = std::fs::File::create(&temporary)?;
        file.write_all(bytes)?;
        file.sync_all()
    })();
    if written.is_err() || std::fs::rename(&temporary, &path).is_err() {
        let _ = std::fs::remove_file(&temporary);
        return Err(write_error());
    }
    Ok(path)
}

/// Legt eine gestellte Rechnung im Ablageordner ab: `<Ordner>/<Jahr>/<Name>.pdf`.
/// Der Ordner selbst wird nie angelegt – ist der USB-Stick nicht eingesteckt oder das
/// Netzlaufwerk nicht verbunden, entsteht so nichts an falscher Stelle.
pub fn export(dir: &Path, year: &str, name: &str, bytes: &[u8]) -> Result<PathBuf, ApiError> {
    if !dir.is_dir() {
        return Err(ApiError::invoice(
            "Der Ablageordner ist nicht erreichbar. Ist das Laufwerk verbunden?",
        ));
    }
    let year_dir = dir.join(year);
    std::fs::create_dir_all(&year_dir).map_err(|_| write_error())?;
    write_atomically(&year_dir, name, bytes)
}

/// Schreibt eine Rechnung in den Ordner zum Ansehen, um sie zu öffnen. Liegt dort schon
/// genau diese Datei, bleibt sie unberührt – so stört es nicht, wenn sie noch im
/// PDF-Programm geöffnet ist.
///
/// Hat sich die Rechnung geändert (ein Entwurf nach der nächsten Eingabe), während das
/// PDF-Programm die alte Fassung noch festhält, lässt sich die Datei nicht ersetzen.
/// Dann bekommt die neue Fassung einen Zähler im Namen, statt mit einem Fehler zu enden.
pub fn write_for_opening(dir: &Path, name: &str, bytes: &[u8]) -> Result<PathBuf, ApiError> {
    std::fs::create_dir_all(dir).map_err(|_| write_error())?;
    let (stem, extension) = name.rsplit_once('.').unwrap_or((name, "pdf"));
    for copy in 1..=MAX_OPENED_COPIES {
        let candidate = if copy == 1 {
            name.to_string()
        } else {
            format!("{stem} ({copy}).{extension}")
        };
        if std::fs::read(dir.join(&candidate)).is_ok_and(|existing| existing == bytes) {
            return Ok(dir.join(candidate));
        }
        if let Ok(path) = write_atomically(dir, &candidate, bytes) {
            return Ok(path);
        }
    }
    Err(write_error())
}

fn open_error() -> ApiError {
    ApiError::invoice("Die Rechnung konnte nicht geöffnet werden. Bitte als PDF speichern.")
}

/// Öffnet eine Datei mit dem Programm, das der Rechner dafür vorsieht.
///
/// Unter Windows geht der Pfad als UTF-16 direkt an die Shell. Der bequeme Umweg über
/// `rundll32 url.dll,FileProtocolHandler` rechnet ihn in die Windows-Codepage um und
/// verliert dabei Zeichen wie ş, ı, ł oder č – die Datei heißt dann anders, und es
/// öffnet sich ohne jede Meldung nichts.
#[cfg(target_os = "windows")]
pub fn open_file(path: &Path) -> Result<(), ApiError> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::System::Com::{
        CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
    };
    use windows_sys::Win32::UI::Shell::{
        ShellExecuteExW, SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC, SHELLEXECUTEINFOW,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    let file: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();

    // Ein eigener Thread, weil die Shell COM braucht und die Threads der App davon
    // unberührt bleiben sollen. `SEE_MASK_NOASYNC` lässt den Aufruf erst zurückkehren,
    // wenn der Start angestoßen ist; `SEE_MASK_FLAG_NO_UI` unterdrückt Fehlerfenster
    // von Windows – scheitert es, meldet die App das selbst.
    let opened = std::thread::spawn(move || {
        // SAFETY: `info` ist vollständig mit Nullen vorbelegt (gültig für diese
        // Struktur) und danach nur mit ihrer Größe, Schaltern und dem Zeiger auf
        // `file` gefüllt. `file` ist nullterminiertes UTF-16 und lebt bis nach dem
        // Aufruf. COM wird nur dann wieder freigegeben, wenn es hier belegt wurde.
        unsafe {
            let com = CoInitializeEx(
                std::ptr::null(),
                (COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) as u32,
            );
            let mut info: SHELLEXECUTEINFOW = std::mem::zeroed();
            info.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
            info.fMask = SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI;
            info.lpFile = file.as_ptr();
            info.nShow = SW_SHOWNORMAL;
            let started = ShellExecuteExW(&mut info) != 0;
            if com >= 0 {
                CoUninitialize();
            }
            started
        }
    })
    .join()
    .unwrap_or(false);

    if opened {
        Ok(())
    } else {
        Err(open_error())
    }
}

#[cfg(target_os = "macos")]
fn open_command(path: &Path) -> Command {
    let mut command = Command::new("open");
    command.arg(path);
    command
}

#[cfg(all(unix, not(target_os = "macos")))]
fn open_command(path: &Path) -> Command {
    let mut command = Command::new("xdg-open");
    command.arg(path);
    // Ein AppImage biegt die Bibliothekspfade auf seine eigenen Bibliotheken um; das
    // PDF-Programm soll mit denen des Systems starten.
    if std::env::var_os("APPIMAGE").is_some() {
        command.env_remove("LD_LIBRARY_PATH");
    }
    command
}

/// Öffnet eine Datei mit dem Programm, das der Rechner dafür vorsieht.
#[cfg(not(target_os = "windows"))]
pub fn open_file(path: &Path) -> Result<(), ApiError> {
    let mut command = open_command(path);
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let mut child = command.spawn().map_err(|_| open_error())?;
    // Das Hilfsprogramm endet sofort; abholen, damit kein Zombie-Prozess bleibt.
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::ErrorCode;

    #[test]
    fn dateiname_aus_nummer_und_kunde() {
        assert_eq!(
            file_name(InvoiceKind::Invoice, Some("RE-2026-0012"), "Müller, Anna"),
            "RE-2026-0012 Müller, Anna.pdf"
        );
        assert_eq!(
            file_name(InvoiceKind::Cancellation, Some("RE-2026-0013"), "Yıldız"),
            "Storno RE-2026-0013 Yıldız.pdf"
        );
        assert_eq!(
            file_name(InvoiceKind::Invoice, None, "Huber"),
            "Rechnung Entwurf Huber.pdf"
        );
    }

    #[test]
    fn dateiname_ohne_verbotene_zeichen() {
        assert_eq!(
            file_name(
                InvoiceKind::Invoice,
                Some("26/007"),
                "Auto: \"Schmidt\" <GmbH>|?*"
            ),
            "26-007 Auto- -Schmidt- -GmbH----.pdf"
        );
        assert_eq!(
            file_name(
                InvoiceKind::Invoice,
                Some("R1"),
                "  Kunde\t mit \n Umbruch.  "
            ),
            "R1 Kunde mit Umbruch.pdf"
        );
        assert_eq!(file_name(InvoiceKind::Invoice, Some("R1"), ""), "R1.pdf");
        // Sehr lange Namen werden gekürzt, die Endung bleibt.
        let long = file_name(InvoiceKind::Invoice, Some("R1"), &"x".repeat(300));
        assert_eq!(long.chars().count(), 84);
        assert!(long.ends_with(".pdf"));
    }

    #[test]
    fn ablage_je_jahr_ohne_den_ordner_selbst_anzulegen() {
        let base = tempfile::tempdir().unwrap();
        let path = export(base.path(), "2026", "RE-2026-0001 Huber.pdf", b"%PDF-test").unwrap();
        assert_eq!(
            path,
            base.path().join("2026").join("RE-2026-0001 Huber.pdf")
        );
        assert_eq!(std::fs::read(&path).unwrap(), b"%PDF-test");
        // Noch einmal dieselbe Rechnung: Die Datei wird ersetzt, nichts bleibt liegen.
        export(base.path(), "2026", "RE-2026-0001 Huber.pdf", b"%PDF-neu").unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"%PDF-neu");
        let names: Vec<String> = std::fs::read_dir(base.path().join("2026"))
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, vec!["RE-2026-0001 Huber.pdf"]);

        // Fehlt der Ordner (Stick nicht eingesteckt), entsteht er nicht von selbst.
        let missing = base.path().join("nicht-da");
        let err = export(&missing, "2026", "x.pdf", b"x").unwrap_err();
        assert_eq!(err.code, ErrorCode::Invoice);
        assert!(!missing.exists());
    }

    fn names_in(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn ordner_zum_ansehen_liegt_unter_windows_im_temp_ordner() {
        let data_dir = Path::new("daten").join("de.werkstattmotion.desktop");
        let dir = opened_dir(&data_dir);
        if cfg!(target_os = "windows") {
            // Nicht bei den App-Daten: Von dort lädt Chrome keine Dateien.
            assert_eq!(
                dir,
                std::env::temp_dir()
                    .join("de.werkstattmotion.desktop")
                    .join("rechnungen")
            );
        } else {
            assert_eq!(dir, data_dir.join("rechnungen"));
        }
    }

    #[test]
    fn zum_ansehen_bleibt_dieselbe_fassung_unberuehrt_und_eine_neue_ersetzt_sie() {
        let base = tempfile::tempdir().unwrap();
        let dir = base.path().join("neu").join("rechnungen");

        // Der Ordner entsteht bei Bedarf.
        let path = write_for_opening(&dir, "RE-1 Ayşe Yıldız.pdf", b"%PDF-eins").unwrap();
        assert_eq!(path, dir.join("RE-1 Ayşe Yıldız.pdf"));
        let written = std::fs::metadata(&path).unwrap().modified().unwrap();

        // Dieselbe Fassung noch einmal: nichts wird neu geschrieben.
        let again = write_for_opening(&dir, "RE-1 Ayşe Yıldız.pdf", b"%PDF-eins").unwrap();
        assert_eq!(again, path);
        assert_eq!(
            std::fs::metadata(&path).unwrap().modified().unwrap(),
            written
        );

        // Eine geänderte Fassung ersetzt die Datei, ohne Reste zu hinterlassen.
        let changed = write_for_opening(&dir, "RE-1 Ayşe Yıldız.pdf", b"%PDF-zwei").unwrap();
        assert_eq!(changed, path);
        assert_eq!(std::fs::read(&path).unwrap(), b"%PDF-zwei");
        assert_eq!(names_in(&dir), vec!["RE-1 Ayşe Yıldız.pdf"]);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn haelt_ein_programm_die_datei_fest_bekommt_die_neue_fassung_einen_zaehler() {
        use std::os::windows::fs::OpenOptionsExt;

        let base = tempfile::tempdir().unwrap();
        let dir = base.path();
        let first = write_for_opening(dir, "Rechnung Entwurf Huber.pdf", b"%PDF-alt").unwrap();

        // So hält ein PDF-Programm eine geöffnete Datei fest: lesen ja, ersetzen nein.
        const FILE_SHARE_READ: u32 = 1;
        let held = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .open(&first)
            .unwrap();

        let second = write_for_opening(dir, "Rechnung Entwurf Huber.pdf", b"%PDF-neu").unwrap();
        assert_eq!(second, dir.join("Rechnung Entwurf Huber (2).pdf"));
        assert_eq!(std::fs::read(&second).unwrap(), b"%PDF-neu");
        assert_eq!(std::fs::read(&first).unwrap(), b"%PDF-alt");

        // Dieselbe neue Fassung noch einmal nimmt wieder die zweite Datei, und die alte
        // Fassung findet weiterhin ihre erste.
        assert_eq!(
            write_for_opening(dir, "Rechnung Entwurf Huber.pdf", b"%PDF-neu").unwrap(),
            second
        );
        assert_eq!(
            write_for_opening(dir, "Rechnung Entwurf Huber.pdf", b"%PDF-alt").unwrap(),
            first
        );
        assert_eq!(
            names_in(dir),
            vec![
                "Rechnung Entwurf Huber (2).pdf",
                "Rechnung Entwurf Huber.pdf"
            ]
        );
        drop(held);
    }

    #[test]
    fn aufraeumen_entfernt_nur_die_eigenen_kopien() {
        let base = tempfile::tempdir().unwrap();
        let dir = base.path();
        std::fs::write(dir.join("RE-1 Huber.pdf"), b"%PDF").unwrap();
        std::fs::write(dir.join(".RE-2 Lang.pdf.4711-0.tmp"), b"halb").unwrap();
        std::fs::write(dir.join("notiz.txt"), b"bleibt").unwrap();
        std::fs::create_dir(dir.join("unterordner.pdf")).unwrap();

        clear_opened(dir);
        assert_eq!(names_in(dir), vec!["notiz.txt", "unterordner.pdf"]);

        // Fehlt der Ordner, passiert nichts.
        clear_opened(&dir.join("nicht-da"));
        assert!(!dir.join("nicht-da").exists());
    }

    #[test]
    fn einstellungen_ueberstehen_das_speichern_und_defekte_dateien() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(SETTINGS_FILE);
        assert_eq!(load_settings(&path), FileSettings::default());

        let settings = FileSettings {
            export_dir: Some("D:\\Rechnungen".to_string()),
        };
        save_settings(&path, &settings).unwrap();
        assert_eq!(load_settings(&path), settings);

        std::fs::write(&path, b"kein json").unwrap();
        assert_eq!(load_settings(&path), FileSettings::default());
    }
}
