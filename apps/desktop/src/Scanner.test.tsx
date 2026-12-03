import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { clearMocks } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import App from "./App";
import { installFakeBackend } from "./test/fakeBackend";
import type { ExtractedRegistration } from "./types";

afterEach(() => {
  clearMocks();
});

const SAMPLE_SCAN: ExtractedRegistration = {
  customerName: "Max Mustermann",
  street: "Werkstattweg 7",
  zip: "85049",
  city: "Ingolstadt",
  vehicleName: "VW Golf VII",
  licensePlate: "IN-WM 123",
  vin: "WVWZZZAUZFW123456",
  firstRegistration: "14.03.2015",
  warnings: [],
};

describe("Fahrzeugschein-Scanner: Einstellungen", () => {
  it("speichert, testet und entfernt den Mistral API-Key", async () => {
    const backend = installFakeBackend();
    const user = userEvent.setup();
    render(<App />);

    const nav = await screen.findByRole("navigation", { name: "Bereiche" });
    await user.click(within(nav).getByRole("button", { name: "Einstellungen" }));
    const settings = await screen.findByRole("region", { name: "Einstellungen" });
    await user.click(within(settings).getByRole("button", { name: "Fahrzeugschein-Scanner" }));

    const detail = await screen.findByRole("region", {
      name: "Einstellungen für Fahrzeugschein-Scanner",
    });
    expect(within(detail).getByText("Noch nicht eingerichtet")).toBeInTheDocument();

    const input = within(detail).getByLabelText("API-Key");
    await user.type(input, "mistral-test-key");
    await user.click(within(detail).getByRole("button", { name: "Prüfen & speichern" }));

    expect(await within(detail).findByText("Eingerichtet (EU-Endpunkt aktiv)")).toBeInTheDocument();
    expect(backend.scanner.apiKeyConfigured).toBe(true);
    expect(input).toHaveValue("");

    await user.click(within(detail).getByRole("button", { name: "Verbindung testen" }));
    expect(
      await within(detail).findByText("Verbindung zu Mistral EU (api.eu.mistral.ai) erfolgreich."),
    ).toBeInTheDocument();

    await user.click(within(detail).getByRole("button", { name: "Schlüssel entfernen" }));
    await user.click(within(detail).getByRole("button", { name: "Wirklich entfernen" }));
    expect(await within(detail).findByText("Noch nicht eingerichtet")).toBeInTheDocument();
    expect(backend.scanner.apiKeyConfigured).toBe(false);
  });

  it("zeigt eine klare Fehlermeldung bei abgelehntem API-Key", async () => {
    const backend = installFakeBackend();
    backend.planFailure("save_mistral_api_key", {
      code: "scanner",
      message: "Der Mistral API-Key wurde abgelehnt. Bitte in den Einstellungen prüfen.",
    });
    const user = userEvent.setup();
    render(<App />);

    const nav = await screen.findByRole("navigation", { name: "Bereiche" });
    await user.click(within(nav).getByRole("button", { name: "Einstellungen" }));
    const settings = await screen.findByRole("region", { name: "Einstellungen" });
    await user.click(within(settings).getByRole("button", { name: "Fahrzeugschein-Scanner" }));

    const detail = await screen.findByRole("region", {
      name: "Einstellungen für Fahrzeugschein-Scanner",
    });
    await user.type(within(detail).getByLabelText("API-Key"), "falsch");
    await user.click(within(detail).getByRole("button", { name: "Prüfen & speichern" }));

    expect(
      await within(detail).findByText(
        "Der Mistral API-Key wurde abgelehnt. Bitte in den Einstellungen prüfen.",
      ),
    ).toBeInTheDocument();
    expect(backend.scanner.apiKeyConfigured).toBe(false);
  });
});

describe("Fahrzeugschein-Scanner: Rechnungsentwurf", () => {
  it("verweist ohne API-Key direkt in die Scanner-Einstellungen", async () => {
    installFakeBackend();
    const user = userEvent.setup();
    render(<App />);

    const nav = await screen.findByRole("navigation", { name: "Bereiche" });
    await user.click(within(nav).getByRole("button", { name: "Rechnungen" }));
    await user.click(await screen.findByRole("button", { name: "+ Rechnung" }));
    await user.click(await screen.findByRole("button", { name: "Fahrzeugschein scannen" }));

    const dialog = await screen.findByRole("dialog", { name: "Fahrzeugschein scannen" });
    expect(within(dialog).getByText(/eigener Mistral API-Key benötigt/i)).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "Einstellungen öffnen" }));
    expect(
      await screen.findByRole("region", { name: "Einstellungen für Fahrzeugschein-Scanner" }),
    ).toBeInTheDocument();
  });

  it("liest über Handy-QR aus, erlaubt Prüf-Korrekturen und legt den neuen Kunden mit an", async () => {
    const backend = installFakeBackend();
    backend.scanner.apiKeyConfigured = true;
    backend.scanner.pollQueue.push(
      { state: "processing" },
      {
        state: "done",
        data: {
          ...SAMPLE_SCAN,
          warnings: ["Die FIN hat 16 statt 17 Zeichen – bitte im Fahrzeugschein (Feld E) prüfen."],
        },
      },
    );
    const user = userEvent.setup();
    render(<App />);

    const nav = await screen.findByRole("navigation", { name: "Bereiche" });
    await user.click(within(nav).getByRole("button", { name: "Rechnungen" }));
    await user.click(await screen.findByRole("button", { name: "+ Rechnung" }));
    await user.click(await screen.findByRole("button", { name: "Fahrzeugschein scannen" }));

    const dialog = await screen.findByRole("dialog", { name: "Fahrzeugschein scannen" });
    expect(await within(dialog).findByAltText("QR-Code für Handy-Kamera")).toBeInTheDocument();

    // Nach dem Polling erscheint die Prüf-Vorschau samt vollständigem Erstzulassungsdatum.
    const ezInput = await within(dialog).findByRole(
      "textbox",
      { name: "Erstzulassung" },
      { timeout: 3000 },
    );
    expect(ezInput).toHaveValue("14.03.2015");
    expect(within(dialog).getByText(/16 statt 17 Zeichen/)).toBeInTheDocument();

    // Feld korrigieren und ein Feld abwählen.
    const vinInput = within(dialog).getByRole("textbox", { name: "FIN" });
    await user.clear(vinInput);
    await user.type(vinInput, "WVWZZZAUZFW999999");

    const streetCheckbox = within(dialog).getByRole("checkbox", {
      name: "Straße und Hausnummer",
    });
    await user.click(streetCheckbox);

    // Kundenverzeichnis-Checkbox ist standardmäßig aktiviert.
    const createCustomerCheck = within(dialog).getByRole("checkbox", {
      name: /Neuen Kunden „Max Mustermann“ im Kundenverzeichnis anlegen/,
    });
    expect(createCustomerCheck).toBeChecked();

    // Gruppen-Umschalter testen: Fahrzeug komplett ab- und wieder auswählen.
    await user.click(within(dialog).getByRole("button", { name: "Fahrzeug: Alles abwählen" }));
    expect(within(dialog).getByRole("checkbox", { name: "FIN" })).not.toBeChecked();
    await user.click(within(dialog).getByRole("button", { name: "Fahrzeug: Alles auswählen" }));
    expect(within(dialog).getByRole("checkbox", { name: "FIN" })).toBeChecked();

    await user.click(within(dialog).getByRole("button", { name: "In Rechnung übernehmen" }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    // Felder stehen im Rechnungsentwurf (abgewählte Straße blieb leer).
    expect(screen.getByRole("combobox", { name: "Kunde" })).toHaveValue("Max Mustermann");
    expect(screen.getByRole("textbox", { name: "Straße und Hausnummer" })).toHaveValue("");
    expect(screen.getByRole("textbox", { name: "PLZ" })).toHaveValue("85049");
    expect(screen.getByRole("textbox", { name: "Ort" })).toHaveValue("Ingolstadt");
    expect(screen.getByRole("textbox", { name: "Fahrzeug" })).toHaveValue("VW Golf VII");
    expect(screen.getByRole("textbox", { name: "Kennzeichen" })).toHaveValue("IN-WM 123");
    expect(screen.getByRole("textbox", { name: "FIN" })).toHaveValue("WVWZZZAUZFW999999");
    expect(screen.getByRole("textbox", { name: "Erstzulassung" })).toHaveValue("14.03.2015");

    // Kunde wurde ins Kundenverzeichnis übernommen.
    expect(backend.customers).toHaveLength(1);
    expect(backend.customers[0].name).toBe("Max Mustermann");
    expect(backend.customers[0].zip).toBe("85049");
    expect(backend.customers[0].city).toBe("Ingolstadt");
  });

  it("ergänzt fehlende Anschrift bei vorhandenem Kunden statt ein Duplikat anzulegen", async () => {
    const backend = installFakeBackend({
      customers: [{ name: "Max Mustermann", phone: "0841 12345" }],
    });
    backend.scanner.apiKeyConfigured = true;
    backend.scanner.fileResult = SAMPLE_SCAN;
    const user = userEvent.setup();
    render(<App />);

    const nav = await screen.findByRole("navigation", { name: "Bereiche" });
    await user.click(within(nav).getByRole("button", { name: "Rechnungen" }));
    await user.click(await screen.findByRole("button", { name: "+ Rechnung" }));
    await user.click(await screen.findByRole("button", { name: "Fahrzeugschein scannen" }));

    const dialog = await screen.findByRole("dialog", { name: "Fahrzeugschein scannen" });
    await within(dialog).findByAltText("QR-Code für Handy-Kamera");
    await user.click(within(dialog).getByRole("button", { name: "Datei vom PC wählen …" }));

    const updateCheck = await within(dialog).findByRole("checkbox", {
      name: /Fehlende Anschrift bei „Max Mustermann“ im Kundenverzeichnis ergänzen/,
    });
    expect(updateCheck).toBeChecked();

    await user.click(within(dialog).getByRole("button", { name: "In Rechnung übernehmen" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    expect(backend.customers).toHaveLength(1);
    expect(backend.customers[0].street).toBe("Werkstattweg 7");
    expect(backend.customers[0].phone).toBe("0841 12345");
  });
});

describe("Fahrzeugschein-Scanner: Fahrzeugliste", () => {
  it("legt ein neues Fahrzeug per Datei-Upload inkl. Notiz und Kundenverzeichnis an", async () => {
    const backend = installFakeBackend();
    backend.scanner.apiKeyConfigured = true;
    backend.scanner.fileResult = SAMPLE_SCAN;
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "Fahrzeugschein scannen" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Fahrzeugschein scannen – neues Fahrzeug",
    });
    await within(dialog).findByAltText("QR-Code für Handy-Kamera");
    await user.click(within(dialog).getByRole("button", { name: "Datei vom PC wählen …" }));

    await within(dialog).findByRole("textbox", { name: "Erstzulassung" });
    const noteCheck = within(dialog).getByRole("checkbox", {
      name: /FIN und Erstzulassung in der Fahrzeug-Notiz vermerken/,
    });
    expect(noteCheck).toBeChecked();

    await user.click(within(dialog).getByRole("button", { name: "Fahrzeug anlegen" }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    expect(backend.vehicles).toHaveLength(1);
    expect(backend.vehicles[0].customerName).toBe("Max Mustermann");
    expect(backend.vehicles[0].vehicleName).toBe("VW Golf VII");
    expect(backend.vehicles[0].licensePlate).toBe("IN-WM 123");
    expect(backend.vehicles[0].note).toBe("FIN: WVWZZZAUZFW123456 · EZ: 14.03.2015");
    expect(backend.customers).toHaveLength(1);
    expect(backend.customers[0].name).toBe("Max Mustermann");
    expect(backend.customerVehicles).toHaveLength(1);
    expect(backend.customerVehicles[0]).toMatchObject({
      customerId: backend.customers[0].id,
      vehicleName: "VW Golf VII",
      licensePlate: "IN-WM 123",
      vin: "WVWZZZAUZFW123456",
      firstRegistration: "14.03.2015",
    });
  });

  it("speichert ein gescanntes Fahrzeug beim vorhandenen Stammkunden als Stammfahrzeug ohne Duplikat", async () => {
    const backend = installFakeBackend({
      customers: [
        {
          name: "Max Mustermann",
          street: "Werkstattweg 7",
          zip: "85049",
          city: "Ingolstadt",
        },
      ],
    });
    backend.scanner.apiKeyConfigured = true;
    backend.scanner.fileResult = SAMPLE_SCAN;
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "Fahrzeugschein scannen" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Fahrzeugschein scannen – neues Fahrzeug",
    });
    await within(dialog).findByAltText("QR-Code für Handy-Kamera");
    await user.click(within(dialog).getByRole("button", { name: "Datei vom PC wählen …" }));

    const saveVehicleCheck = await within(dialog).findByRole("checkbox", {
      name: /Fahrzeug „VW Golf VII · IN-WM 123“ als Stammfahrzeug beim Kunden speichern/,
    });
    expect(saveVehicleCheck).toBeChecked();

    await user.click(within(dialog).getByRole("button", { name: "Fahrzeug anlegen" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    expect(backend.customers).toHaveLength(1);
    expect(backend.customerVehicles).toHaveLength(1);
    expect(backend.customerVehicles[0]).toMatchObject({
      customerId: backend.customers[0].id,
      vehicleName: "VW Golf VII",
      licensePlate: "IN-WM 123",
      vin: "WVWZZZAUZFW123456",
      firstRegistration: "14.03.2015",
    });
  });

  it("beendet die laufende Handy-Sitzung sauber beim Abbrechen", async () => {
    const backend = installFakeBackend();
    backend.scanner.apiKeyConfigured = true;
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "Fahrzeugschein scannen" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Fahrzeugschein scannen – neues Fahrzeug",
    });
    await within(dialog).findByAltText("QR-Code für Handy-Kamera");

    await user.click(within(dialog).getByRole("button", { name: "Abbrechen" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(backend.scanner.cancelledSessions).toEqual(["scan-1"]);
  });
});
