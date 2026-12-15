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
});
