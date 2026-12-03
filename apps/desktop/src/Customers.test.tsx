import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { clearMocks } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import App from "./App";
import { installFakeBackend } from "./test/fakeBackend";
import { COMPLETE_INVOICE_SETTINGS } from "./test/fakeInvoices";

afterEach(() => {
  clearMocks();
});

async function openCustomers(seed?: Parameters<typeof installFakeBackend>[0]) {
  const backend = installFakeBackend({
    invoiceSettings: COMPLETE_INVOICE_SETTINGS,
    ...seed,
  });
  const user = userEvent.setup();
  render(<App />);
  const nav = await screen.findByRole("navigation", { name: "Bereiche" });
  await user.click(within(nav).getByRole("button", { name: "Kunden" }));
  await screen.findByRole("region", { name: "Kunden" });
  return { backend, user, nav };
}

describe("Kundenverzeichnis", () => {
  it("legt einen neuen Kunden an und öffnet dessen Kundenakte", async () => {
    const { backend, user } = await openCustomers();

    expect(await screen.findByText("Noch keine Kunden im Verzeichnis.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "+ Kunde" }));
    await screen.findByRole("region", { name: "Neuer Kunde" });

    await user.type(screen.getByLabelText("Name"), "Muster Transport");
    await user.type(screen.getByLabelText("Zusatz"), "GmbH");
    await user.type(screen.getByLabelText("Straße und Hausnummer"), "Ringstraße 10");
    await user.type(screen.getByLabelText("PLZ"), "85051");
    await user.type(screen.getByLabelText("Ort"), "Ingolstadt");
    await user.type(screen.getByLabelText("Telefon"), "0841 123456");
    await user.type(screen.getByLabelText("E-Mail"), "info@muster.example");
    await user.click(screen.getByRole("button", { name: "Kunde anlegen" }));

    expect(await screen.findByRole("region", { name: "Muster Transport" })).toBeInTheDocument();
    expect(backend.customers).toHaveLength(1);
    expect(backend.customers[0].city).toBe("Ingolstadt");
    expect(backend.customers[0].phone).toBe("0841 123456");
  });

  it("bearbeitet Stammdaten beim Verlassen des Feldes und startet direkt eine Rechnung mit Anschrift", async () => {
    const { backend, user } = await openCustomers({
      customers: [
        {
          name: "Autohaus Nord",
          extra: "Fuhrpark",
          street: "Nordallee 1",
          zip: "85053",
          city: "Ingolstadt",
          phone: "0841 1111",
        },
      ],
      vehicles: [
        { customerName: "Autohaus Nord", vehicleName: "VW Crafter", licensePlate: "IN-AN 10" },
      ],
      payments: [{ customerName: "Autohaus Nord", amountCents: 25_000, note: "Service" }],
    });

    await user.click(await screen.findByRole("button", { name: "Autohaus Nord öffnen" }));
    const workspace = await screen.findByRole("region", { name: "Autohaus Nord" });

    // Fahrzeuge und offene Zahlungen stehen in der Kundenakte.
    expect(within(workspace).getByText("VW Crafter")).toBeInTheDocument();
    expect(within(workspace).getByText("Service")).toBeInTheDocument();
    expect(within(workspace).getAllByText("250,00 €").length).toBeGreaterThanOrEqual(1);

    // Telefonnummer ändern und Feld verlassen speichert direkt.
    const phoneInput = within(workspace).getByLabelText("Telefon");
    await user.clear(phoneInput);
    await user.type(phoneInput, "0841 9999");
    await user.tab();
    await waitFor(() => expect(backend.customers[0].phone).toBe("0841 9999"));

    // Direkt aus der Kundenakte eine neue Rechnung starten übernimmt die Anschrift.
    await user.click(screen.getByRole("button", { name: "+ Rechnung" }));
    await screen.findByRole("region", { name: "Rechnung (Entwurf)" });
    expect(screen.getByDisplayValue("Autohaus Nord")).toBeInTheDocument();
    expect(screen.getByDisplayValue("Fuhrpark")).toBeInTheDocument();
    expect(screen.getByDisplayValue("Nordallee 1")).toBeInTheDocument();
    expect(screen.getByDisplayValue("85053")).toBeInTheDocument();
    expect(screen.getByDisplayValue("Ingolstadt")).toBeInTheDocument();
  });

  it("filtert nach offenen Beträgen, sucht und stellt entfernte Kunden über Rückgängig wieder her", async () => {
    const { user } = await openCustomers({
      customers: [
        { name: "Alpha GmbH", city: "Ingolstadt", phone: "0841 100" },
        { name: "Beta Bau", city: "München", phone: "089 200" },
      ],
      payments: [{ customerName: "Beta Bau", amountCents: 15_000, note: "Bremsen" }],
    });

    expect(await screen.findByRole("button", { name: "Alpha GmbH öffnen" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Beta Bau öffnen" })).toBeInTheDocument();

    // Filter „Offene Beträge“ zeigt nur Beta Bau.
    await user.click(screen.getByRole("button", { name: /Offene Beträge/ }));
    expect(screen.queryByRole("button", { name: "Alpha GmbH öffnen" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Beta Bau öffnen" })).toBeInTheDocument();

    // Zurück auf Alle, dann Suche nach Ort.
    await user.click(screen.getByRole("button", { name: /Alle/ }));
    await user.type(screen.getByRole("searchbox", { name: "Kunden durchsuchen" }), "Ingolstadt");
    expect(screen.getByRole("button", { name: "Alpha GmbH öffnen" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Beta Bau öffnen" })).not.toBeInTheDocument();

    // Öffnen, entfernen und über Rückgängig zurückholen.
    await user.click(screen.getByRole("button", { name: "Alpha GmbH öffnen" }));
    await screen.findByRole("region", { name: "Alpha GmbH" });
    await user.click(screen.getByRole("button", { name: "Entfernen" }));
    await screen.findByRole("region", { name: "Kunden" });
    expect(screen.queryByRole("button", { name: "Alpha GmbH öffnen" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Rückgängig" }));
    expect(await screen.findByRole("region", { name: "Alpha GmbH" })).toBeInTheDocument();
  });

  it("legt mehrere Fahrzeuge pro Kunde an, bearbeitet sie und lässt sie in der Rechnung mit einem Klick wählen", async () => {
    const { backend, user } = await openCustomers({
      customers: [
        {
          name: "Fuhrpark Huber",
          street: "Fauststr. 49",
          zip: "85051",
          city: "Ingolstadt",
        },
      ],
    });

    await user.click(await screen.findByRole("button", { name: "Fuhrpark Huber öffnen" }));
    const workspace = await screen.findByRole("region", { name: "Fuhrpark Huber" });

    // Erstes Fahrzeug anlegen.
    await user.click(within(workspace).getByRole("button", { name: "+ Fahrzeug" }));
    await user.type(within(workspace).getByLabelText("Fahrzeug"), "VW Crafter");
    await user.type(within(workspace).getByLabelText("Kennzeichen"), "in-bh 24");
    await user.type(within(workspace).getByLabelText("FIN"), "WV1ZZZ2E123456");
    await user.click(within(workspace).getByRole("button", { name: "Fahrzeug speichern" }));
    expect(await within(workspace).findByText("VW Crafter")).toBeInTheDocument();

    // Zweites Fahrzeug anlegen.
    await user.click(within(workspace).getByRole("button", { name: "+ Fahrzeug" }));
    await user.type(within(workspace).getByLabelText("Fahrzeug"), "Mercedes Vito");
    await user.type(within(workspace).getByLabelText("Kennzeichen"), "IN-BH 25");
    await user.click(within(workspace).getByRole("button", { name: "Fahrzeug speichern" }));
    expect(await within(workspace).findByText("Mercedes Vito")).toBeInTheDocument();
    expect(backend.customerVehicles).toHaveLength(2);

    // Zweites Fahrzeug bearbeiten.
    const editButtons = within(workspace).getAllByRole("button", { name: "Bearbeiten" });
    await user.click(editButtons[0]);
    const nameInput = within(workspace).getByLabelText("Fahrzeug");
    await user.clear(nameInput);
    await user.type(nameInput, "Mercedes Vito Lang");
    await user.click(within(workspace).getByRole("button", { name: "Änderungen speichern" }));
    expect(await within(workspace).findByText("Mercedes Vito Lang")).toBeInTheDocument();

    // Direkt für ein Fahrzeug eine Rechnung starten und im Editor mit einem Klick wechseln.
    const invoiceButtons = within(workspace).getAllByRole("button", { name: "Rechnung" });
    await user.click(invoiceButtons[0]);
    await screen.findByRole("region", { name: "Rechnung (Entwurf)" });
    expect(screen.getByDisplayValue("Mercedes Vito Lang")).toBeInTheDocument();
    expect(screen.getByDisplayValue("IN-BH 25")).toBeInTheDocument();

    // Beide Fahrzeuge stehen als Klick-Auswahl bereit; Klick wechselt sofort zu VW Crafter + FIN.
    const picker = await screen.findByRole("group", { name: "Fahrzeuge des Kunden" });
    await user.click(within(picker).getByRole("button", { name: "VW Crafter · IN-BH 24" }));
    expect(screen.getByDisplayValue("VW Crafter")).toBeInTheDocument();
    expect(screen.getByDisplayValue("IN-BH 24")).toBeInTheDocument();
    expect(screen.getByDisplayValue("WV1ZZZ2E123456")).toBeInTheDocument();
  });

  it("verbindet Fahrzeugliste und Kundenakte in beide Richtungen samt Autocomplete", async () => {
    const backend = installFakeBackend({
      customers: [
        {
          name: "Alexander Remer",
          phone: "0841 555666",
          vehicles: [
            { vehicleName: "Audi A4", licensePlate: "IN-AR 45" },
            { vehicleName: "VW Bus T6", licensePlate: "IN-AR 46" },
          ],
        },
      ],
    });
    const user = userEvent.setup();
    render(<App />);

    // 1. In der Fahrzeugliste über Autocomplete Stammkunde + Stammfahrzeug in einem Schritt wählen.
    await user.click(await screen.findByRole("button", { name: "Fahrzeug hinzufügen" }));
    const draftCustomer = document.activeElement as HTMLInputElement;
    const draftRow = draftCustomer.closest("tr")!;
    await user.type(draftCustomer, "Alex");

    const suggestion = await screen.findByRole("option", { name: /Alexander Remer.*VW Bus T6/ });
    await user.click(suggestion);

    expect(within(draftRow).getByPlaceholderText("Kunde")).toHaveValue("Alexander Remer");
    expect(within(draftRow).getByPlaceholderText("Fahrzeug")).toHaveValue("VW Bus T6");
    expect(within(draftRow).getByPlaceholderText("Kennzeichen")).toHaveValue("IN-AR 46");

    // Zeile verlassen speichert den Vorgang.
    await user.click(screen.getByRole("searchbox", { name: "Fahrzeuge durchsuchen" }));
    await waitFor(() => expect(backend.vehicles).toHaveLength(1));

    // 2. Direktsprung aus der Fahrzeugzeile in die Kundenakte.
    await user.click(
      await screen.findByRole("button", { name: "Kundenakte von Alexander Remer öffnen" }),
    );
    const workspace = await screen.findByRole("region", { name: "Alexander Remer" });
    expect(within(workspace).getByDisplayValue("0841 555666")).toBeInTheDocument();

    // 3. Zweites Stammfahrzeug direkt aus der Kundenakte „In Werkstatt“ übernehmen.
    const audiRow = within(workspace).getByText("Audi A4").closest("li")!;
    await user.click(within(audiRow).getByRole("button", { name: "In Werkstatt" }));

    await screen.findByRole("region", { name: "Fahrzeuge" });
    expect(await screen.findByDisplayValue("IN-AR 45")).toBeInTheDocument();
    expect(backend.vehicles).toHaveLength(2);
  });

  it("legt beim Eintragen in der Fahrzeugliste direkt einen Kunden an und speichert spätere Rechnungsangaben per Klick beim Kunden", async () => {
    const backend = installFakeBackend({
      invoiceSettings: COMPLETE_INVOICE_SETTINGS,
    });
    const user = userEvent.setup();
    render(<App />);

    // 1. Neuen Kunden + Fahrzeug in der Fahrzeugliste anlegen -> entsteht sofort im Kundenverzeichnis.
    await user.click(await screen.findByRole("button", { name: "Fahrzeug hinzufügen" }));
    const draftCustomer = document.activeElement as HTMLInputElement;
    const draftRow = draftCustomer.closest("tr")!;
    await user.type(draftCustomer, "Lisa Sommer");
    await user.type(within(draftRow).getByPlaceholderText("Fahrzeug"), "Skoda Octavia");
    await user.type(within(draftRow).getByPlaceholderText("Kennzeichen"), "IN-LS 77");
    await user.click(screen.getByRole("searchbox", { name: "Fahrzeuge durchsuchen" }));

    await waitFor(() => expect(backend.vehicles).toHaveLength(1));
    expect(backend.customers).toHaveLength(1);
    expect(backend.customers[0].name).toBe("Lisa Sommer");
    expect(backend.customerVehicles).toHaveLength(1);

    // 2. Rechnung für das Fahrzeug starten und Anschrift + FIN im Entwurf ergänzen.
    await user.click(await screen.findByRole("button", { name: "Rechnung für IN-LS 77" }));
    const workspace = await screen.findByRole("region", { name: "Rechnung (Entwurf)" });

    await user.type(within(workspace).getByLabelText("Straße und Hausnummer"), "Sonnenweg 5");
    await user.type(within(workspace).getByLabelText("PLZ"), "85051");
    await user.type(within(workspace).getByLabelText("Ort"), "Ingolstadt");
    await user.tab();

    // Dezenter 1-Klick-Button zum direkten Speichern beim Kunden erscheint sofort im Entwurf.
    const saveAddressBtn = await within(workspace).findByRole("button", {
      name: "Beim Kunden speichern",
    });
    await user.click(saveAddressBtn);
    await waitFor(() => expect(backend.customers[0].street).toBe("Sonnenweg 5"));
    expect(backend.customers[0].zip).toBe("85051");
    expect(backend.customers[0].city).toBe("Ingolstadt");

    // FIN im Fahrzeugblock ergänzen und per Klick ans Stammfahrzeug übernehmen.
    await user.type(within(workspace).getByLabelText("FIN"), "TMBJJ7NE123456789");
    await user.tab();
    const syncVehicleBtn = await within(workspace).findByRole("button", {
      name: "Beim Fahrzeug ergänzen",
    });
    await user.click(syncVehicleBtn);
    await waitFor(() => expect(backend.customerVehicles[0].vin).toBe("TMBJJ7NE123456789"));

    // Adresse im Entwurf ändern -> „Beim Kunden aktualisieren“ aktualisiert die Kundenakte bewusst.
    const streetInput = within(workspace).getByLabelText("Straße und Hausnummer");
    await user.clear(streetInput);
    await user.type(streetInput, "Hauptstraße 9");
    await user.tab();
    const updateAddressBtn = await within(workspace).findByRole("button", {
      name: "Beim Kunden aktualisieren",
    });
    await user.click(updateAddressBtn);
    await waitFor(() => expect(backend.customers[0].street).toBe("Hauptstraße 9"));
  });

  it("führt doppelte Kunden über die Kundenakte inkl. Vorschau und gestellter Rechnung zusammen", async () => {
    const { backend, user } = await openCustomers({
      customers: [
        {
          name: "Max Müller",
          phone: "0841 55500",
          note: "Stammkunde",
        },
        {
          name: "Müller",
          street: "Gartenweg 3",
          zip: "85051",
          city: "Ingolstadt",
          vehicles: [{ vehicleName: "VW Golf", licensePlate: "IN-MM 1", vin: "WVWZZZ1KZ99999999" }],
        },
      ],
      payments: [{ customerName: "Müller", amountCents: 12_000, note: "Service" }],
    });

    // Eine gestellte Rechnung auf dem Duplikat „Müller“ anlegen.
    const draft = backend.invoices.handle("create_invoice_draft", {
      input: { customerId: backend.customers[1].id },
    })?.result as { id: string; doc: { items: Array<{ description: string; unitPriceCents: number }> } };
    draft.doc.items[0].description = "Bremsen";
    draft.doc.items[0].unitPriceCents = 15_000;
    backend.invoices.handle("update_invoice_draft", { id: draft.id, doc: draft.doc });
    const issued = backend.invoices.handle("issue_invoice", { id: draft.id })?.result as {
      invoice: { number: string };
    };

    // Zielkunden öffnen und „Zusammenführen …“ starten.
    await user.click(await screen.findByRole("button", { name: "Max Müller öffnen" }));
    const workspace = await screen.findByRole("region", { name: "Max Müller" });
    await user.click(screen.getByRole("button", { name: "Zusammenführen …" }));

    const dialog = await screen.findByRole("dialog", { name: "Kunden zusammenführen" });
    await user.click(within(dialog).getByRole("radio", { name: /Müller/ }));

    // Vorschau zeigt ergänzte Felder und GoBD-Hinweis.
    const preview = within(dialog).getByLabelText("Vorschau der Zusammenführung");
    expect(preview).toHaveTextContent("Straße, PLZ, Ort");
    expect(preview).toHaveTextContent("Gestellte Rechnungen bleiben unverändert");

    await user.click(within(dialog).getByRole("button", { name: "Zusammenführen" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Kunden zusammenführen" })).not.toBeInTheDocument();
    });

    // Zielkunde zeigt jetzt die ergänzte Anschrift, das Fahrzeug, die offene Zahlung und die gestellte Rechnung.
    expect(within(workspace).getByDisplayValue("Gartenweg 3")).toBeInTheDocument();
    expect(within(workspace).getByDisplayValue("0841 55500")).toBeInTheDocument();
    expect(within(workspace).getAllByText("VW Golf").length).toBeGreaterThanOrEqual(1);
    expect(within(workspace).getByText("Service")).toBeInTheDocument();
    expect(within(workspace).getByText(`Rechnung ${issued.invoice.number}`)).toBeInTheDocument();

    // Zurück zur Liste: Duplikat ist verschwunden.
    await user.click(screen.getByRole("button", { name: "Zurück zur Liste" }));
    await screen.findByRole("region", { name: "Kunden" });
    expect(screen.getByRole("button", { name: "Max Müller öffnen" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Müller öffnen" })).not.toBeInTheDocument();
  });
});
