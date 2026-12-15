import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import App from "./App";
import { installFakeBackend } from "./test/fakeBackend";
import { COMPLETE_INVOICE_SETTINGS } from "./test/fakeInvoices";

beforeEach(() => {
  window.localStorage.clear();
});

describe("Fahrzeugberichte ohne eigenen Bereich", () => {
  it("hat keinen eigenen Berichte-Tab, startet Berichte direkt am Fahrzeug und listet sie bei Stammdaten und Rechnungen", async () => {
    const backend = installFakeBackend({
      invoiceSettings: COMPLETE_INVOICE_SETTINGS,
      vehicles: [
        {
          customerName: "Max Mustermann",
          vehicleName: "VW Golf VII",
          licensePlate: "RO-XY 42",
        },
      ],
      customers: [
        {
          name: "Max Mustermann",
          vehicles: [
            {
              vehicleName: "VW Golf VII",
              licensePlate: "RO-XY 42",
            },
          ],
        },
      ],
    });
    const user = userEvent.setup();
    render(<App />);

    await screen.findByText("Fahrzeuge");

    // Kein eigener Berichte-Tab in der Seitenleiste.
    const nav = screen.getByRole("navigation");
    expect(within(nav).queryByRole("button", { name: "Berichte" })).not.toBeInTheDocument();

    // Direkt am Fahrzeug neben „Rechnung“ auf „Bericht“ klicken.
    await user.click(await screen.findByRole("button", { name: "Bericht für RO-XY 42" }));

    await screen.findByRole("heading", { name: "Fahrzeugbericht" });
    expect(screen.queryByRole("heading", { name: "Positionen" })).not.toBeInTheDocument();
    expect(screen.queryByText("Gesamtbetrag")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Kennzeichen")).toHaveValue("RO-XY 42");

    const titleInput = screen.getByLabelText("Überschrift");
    await user.clear(titleInput);
    await user.type(titleInput, "Zustandsbericht");
    await user.tab();

    const bodyInput = screen.getByLabelText("Berichtstext");
    await user.type(bodyInput, "Bremsen vorne geprüft, Reifenprofil 5 mm.");
    await user.tab();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Zustandsbericht" })).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "PDF speichern …" }));
    await screen.findByText(/Gespeichert:/);
    expect(backend.invoices.files.saved).toEqual([
      "/saved/Zustandsbericht RO-XY 42 Max Mustermann.pdf",
    ]);

    await user.click(screen.getByRole("button", { name: "Öffnen und drucken" }));
    expect(backend.invoices.files.opened).toEqual([
      "/opened/Zustandsbericht RO-XY 42 Max Mustermann.pdf",
    ]);

    // Zurück zur Rechnungsliste: der Bericht steht dort unter „Berichte“.
    await user.click(screen.getByRole("button", { name: "Zurück zur Liste" }));
    await screen.findByRole("button", { name: "Zustandsbericht für Max Mustermann öffnen" });
    await user.click(screen.getByRole("button", { name: /Berichte/ }));
    expect(screen.getByText(/RO-XY 42/)).toBeInTheDocument();

    // In der Kundenakte (Stammdaten): eigener Abschnitt „Berichte“ unter „Rechnungen“
    // und „Bericht“-Knopf direkt neben „Rechnung“ am Fahrzeug.
    await user.click(within(nav).getByRole("button", { name: "Kunden" }));
    await user.click(await screen.findByRole("button", { name: "Max Mustermann öffnen" }));

    const reportsSection = await screen.findByRole("region", { name: "Berichte" });
    expect(within(reportsSection).getByText("Zustandsbericht")).toBeInTheDocument();

    const vehiclesSection = screen.getByRole("region", { name: "Fahrzeuge" });
    expect(within(vehiclesSection).getByRole("button", { name: "Rechnung" })).toBeInTheDocument();
    expect(within(vehiclesSection).getByRole("button", { name: "Bericht" })).toBeInTheDocument();

    // Klick auf den Bericht in der Kundenakte öffnet ihn wieder.
    await user.click(within(reportsSection).getByRole("button", { name: /Zustandsbericht/ }));
    await screen.findByRole("heading", { name: "Zustandsbericht" });
  });

  it("lässt einen Bericht über + Bericht anlegen, löschen und per Rückgängig wiederherstellen", async () => {
    installFakeBackend({ invoiceSettings: COMPLETE_INVOICE_SETTINGS });
    const user = userEvent.setup();
    render(<App />);

    await screen.findByText("Fahrzeuge");
    await user.click(screen.getByRole("button", { name: "Rechnungen" }));
    await user.click(await screen.findByRole("button", { name: "+ Bericht" }));
    await screen.findByRole("heading", { name: "Fahrzeugbericht" });

    await user.click(screen.getByRole("button", { name: "Löschen" }));
    await screen.findByText("Noch keine Rechnungen.");

    await user.click(screen.getByRole("button", { name: "Rückgängig" }));
    await screen.findByRole("heading", { name: "Fahrzeugbericht" });
  });

  it("fügt die Befundbericht-Gliederung ein und speichert Fahrbereitschaft sowie Aussteller", async () => {
    installFakeBackend({ invoiceSettings: COMPLETE_INVOICE_SETTINGS });
    const user = userEvent.setup();
    render(<App />);

    await screen.findByText("Fahrzeuge");
    await user.click(screen.getByRole("button", { name: "Rechnungen" }));
    await user.click(await screen.findByRole("button", { name: "+ Bericht" }));
    await screen.findByRole("heading", { name: "Fahrzeugbericht" });

    await user.click(screen.getByRole("button", { name: "Gliederung einfügen" }));

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Technischer Befundbericht" })).toBeInTheDocument();
    });
    expect((screen.getByLabelText("Berichtstext") as HTMLTextAreaElement).value).toContain(
      "1. Kundenbeanstandung / Anlass der Untersuchung",
    );

    await user.selectOptions(screen.getByLabelText("Fahrbereitschaft"), "notRoadworthy");
    expect(screen.getByLabelText("Fahrbereitschaft")).toHaveValue("notRoadworthy");

    const examinerInput = screen.getByLabelText("Aussteller / Prüfer");
    await user.type(examinerInput, "Matthias Weber · Service Werkstatt");
    await user.tab();
    expect(examinerInput).toHaveValue("Matthias Weber · Service Werkstatt");

    const signatureToggle = screen.getByRole("checkbox", {
      name: "Unterschrifts- & Stempelblock drucken",
    });
    expect(signatureToggle).toBeChecked();
    await user.click(signatureToggle);
    expect(screen.queryByLabelText("Aussteller / Prüfer")).not.toBeInTheDocument();
  });

  it("lädt mehrere Fotos per Handy-QR-Code sowie vom Computer in die Foto-Anlage", async () => {
    const backend = installFakeBackend({ invoiceSettings: COMPLETE_INVOICE_SETTINGS });
    const user = userEvent.setup();
    render(<App />);

    await screen.findByText("Fahrzeuge");
    await user.click(screen.getByRole("button", { name: "Rechnungen" }));
    await user.click(await screen.findByRole("button", { name: "+ Bericht" }));
    await screen.findByRole("heading", { name: "Fahrzeugbericht" });

    // QR-Code-Dialog öffnen.
    await user.click(screen.getByRole("button", { name: "Fotos per Handy (QR)" }));
    const dialog = await screen.findByRole("dialog", { name: "Fotos per Handy hinzufügen" });
    expect(within(dialog).getByAltText("QR-Code für Handy-Fotos")).toBeInTheDocument();

    // Handy schickt zwei Fotos mit Bildunterschriften und schließt ab.
    backend.invoices.simulateReportPhonePhotos(["Tacho 128.400 km", "Zylinderkopf"], true);

    await waitFor(
      () => {
        expect(
          within(dialog).getByText("2 Fotos wurden in die Foto-Anlage übernommen."),
        ).toBeInTheDocument();
      },
      { timeout: 3000 },
    );

    await user.click(within(dialog).getByRole("button", { name: "Schließen" }));
    await screen.findByRole("heading", { name: "Foto-Anlage (2)" });
    expect(screen.getByLabelText("Bildunterschrift Foto 1")).toHaveValue("Tacho 128.400 km");
    expect(screen.getByLabelText("Bildunterschrift Foto 2")).toHaveValue("Zylinderkopf");

    // Foto vom Computer ergänzen und Bildunterschrift bearbeiten.
    await user.click(screen.getByRole("button", { name: "Vom Computer …" }));
    await screen.findByRole("heading", { name: "Foto-Anlage (3)" });

    const caption3 = screen.getByLabelText("Bildunterschrift Foto 3");
    await user.type(caption3, "FIN Typenschild");
    await user.tab();
    expect(caption3).toHaveValue("FIN Typenschild");

    // Ein Foto wieder entfernen.
    await user.click(screen.getByRole("button", { name: "Foto 1 entfernen" }));
    await screen.findByRole("heading", { name: "Foto-Anlage (2)" });
  });
});
