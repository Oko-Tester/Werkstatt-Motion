import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { UserEvent } from "@testing-library/user-event";
import { clearMocks } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import App from "./App";
import { installFakeBackend } from "./test/fakeBackend";
import type { FakeBackend } from "./test/fakeBackend";
import { COMPLETE_INVOICE_SETTINGS, decodeFakePreview } from "./test/fakeInvoices";
import type { InvoiceDetail, InvoiceDoc, InvoiceSettings } from "./types";

afterEach(() => {
  clearMocks();
});

const YEAR = new Date().getFullYear();
const FIRST = `RE-${YEAR}-0001`;
const SECOND = `RE-${YEAR}-0002`;

/** Beträge stehen mit geschütztem Leerzeichen vor dem Euro-Zeichen im Feld. */
const euro = (text: string) => text.replace(" ", " ");

interface Seed {
  payments?: Array<{ customerName: string; amountCents: number; note?: string }>;
  invoiceSettings?: Partial<InvoiceSettings>;
  /** Legt vor dem Start Rechnungen an, als wären sie schon länger da. */
  prepare?: (backend: FakeBackend) => void;
}

async function start(seed: Seed = {}) {
  const backend = installFakeBackend({
    vehicles: [{ customerName: "Müller, Anna", vehicleName: "VW Golf", licensePlate: "M-AB 1" }],
    payments: seed.payments,
    invoiceSettings: seed.invoiceSettings ?? COMPLETE_INVOICE_SETTINGS,
  });
  seed.prepare?.(backend);
  const user = userEvent.setup();
  render(<App />);
  // Der Name steht je nach Bestand auch bei den offenen Zahlungen.
  await screen.findAllByDisplayValue("Müller, Anna");
  const nav = screen.getByRole("navigation", { name: "Bereiche" });
  const header = screen.getByRole("banner");
  return { backend, user, nav, header };
}

async function openInvoices(user: UserEvent, nav: HTMLElement) {
  await user.click(within(nav).getByRole("button", { name: "Rechnungen" }));
  return screen.findByRole("region", { name: "Rechnungen" });
}

/** Stellt im Fake eine Rechnung, ohne die Oberfläche zu bemühen. */
function issuedInvoice(
  backend: FakeBackend,
  customer: string,
  items: Array<[string, number]>,
  change: (doc: InvoiceDoc) => void = () => {},
): InvoiceDetail {
  const handle = backend.invoices.handle;
  const draft = handle("create_invoice_draft", { input: {} })?.result as InvoiceDetail;
  const doc: InvoiceDoc = {
    ...draft.doc,
    recipient: { name: customer, extra: "", street: "Gartenweg 3", zip: "83024", city: "Rosenheim" },
    items: items.map(([description, unitPriceCents], index) => ({
      id: `pos-${index}`,
      description,
      quantityMilli: 1000,
      unit: "",
      unitPriceCents,
      taxRateBp: 1900,
    })),
  };
  change(doc);
  handle("update_invoice_draft", { id: draft.id, doc });
  const issued = handle("issue_invoice", { id: draft.id })?.result as { invoice: InvoiceDetail };
  return issued.invoice;
}

describe("Rechnungen: Liste und Einrichtung", () => {
  it("zeigt eine leere Liste und führt zu den fehlenden Betriebsangaben", async () => {
    const { user, nav, header } = await start({ invoiceSettings: {} });
    const page = await openInvoices(user, nav);

    expect(within(header).getByRole("heading", { name: "Rechnungen" })).toBeInTheDocument();
    expect(within(header).getByRole("button", { name: "+ Rechnung" })).toBeInTheDocument();
    expect(await within(page).findByText("Noch keine Rechnungen.")).toBeInTheDocument();
    expect(
      within(page).getByText(
        "Bevor du die erste Rechnung stellst, fehlt noch: Name des Betriebs, Anschrift, Steuernummer oder USt-IdNr..",
      ),
    ).toBeInTheDocument();

    await user.click(within(page).getByRole("button", { name: "Einstellungen öffnen" }));
    const settings = await screen.findByRole("region", { name: "Einstellungen für Rechnungen" });
    expect(await within(settings).findByRole("textbox", { name: "Name des Betriebs" })).toHaveValue(
      "",
    );
  });

  it("listet Entwürfe zuerst, zeigt den Stand und filtert", async () => {
    const { user, nav } = await start({
      prepare: (backend) => {
        issuedInvoice(backend, "Huber", [["Inspektion", 24900]]);
        issuedInvoice(backend, "Lang", [["Reifenwechsel", 6900]], (doc) => {
          doc.paymentMethod = "cash";
        });
        backend.invoices.handle("create_invoice_draft", { input: {} });
      },
    });
    const page = await openInvoices(user, nav);

    const rows = await within(page).findAllByRole("row");
    // Kopfzeile, dann der Entwurf, dann die neueste gestellte Rechnung.
    expect(rows).toHaveLength(4);
    expect(within(rows[1]).getByText("Entwurf", { selector: "button" })).toBeInTheDocument();
    expect(within(rows[2]).getByText(SECOND)).toBeInTheDocument();
    expect(within(rows[2]).getByText("Bezahlt")).toBeInTheDocument();
    expect(within(rows[3]).getByText(FIRST)).toBeInTheDocument();
    expect(within(rows[3]).getByText("Offen")).toBeInTheDocument();
    expect(within(page).getByText("249,00 €", { selector: "strong" })).toBeInTheDocument();

    const filters = within(page).getByRole("group", { name: "Rechnungen filtern" });
    await user.click(within(filters).getByRole("button", { name: /Offen/ }));
    expect(within(page).getAllByRole("row")).toHaveLength(2);
    expect(within(page).getByText(FIRST)).toBeInTheDocument();

    await user.click(within(filters).getByRole("button", { name: /Alle/ }));
    await user.type(screen.getByRole("searchbox", { name: "Rechnungen durchsuchen" }), "lang");
    expect(within(page).getAllByRole("row")).toHaveLength(2);
    expect(within(page).getByText(SECOND)).toBeInTheDocument();
  });

  it("markiert eine offene Rechnung in der Liste als bezahlt und nimmt es zurück", async () => {
    const { backend, user, nav } = await start({
      prepare: (seeded) => {
        issuedInvoice(seeded, "Huber", [["Inspektion", 24900]]);
      },
    });
    const page = await openInvoices(user, nav);

    await user.click(
      await within(page).findByRole("button", { name: `Rechnung ${FIRST} als bezahlt markieren` }),
    );
    expect(await within(page).findByText("Bezahlt", { selector: ".invoice-badge" })).toBeInTheDocument();
    expect(backend.payments[0].paidAt).not.toBeNull();
    expect(within(page).getByText("Nichts offen")).toBeInTheDocument();

    const bar = screen.getByText(`Rechnung ${FIRST} als bezahlt markiert`).closest("div");
    await user.click(within(bar as HTMLElement).getByRole("button", { name: "Rückgängig" }));
    expect(await within(page).findByText("Offen", { selector: ".invoice-badge" })).toBeInTheDocument();
    expect(backend.payments[0].paidAt).toBeNull();
  });
});

describe("Rechnungen: vom Fahrzeug zur gestellten Rechnung", () => {
  it("legt aus einem Fahrzeug einen Entwurf mit Kunde, Fahrzeug und offenem Betrag an", async () => {
    const { backend, user, nav } = await start({
      payments: [{ customerName: "Müller, Anna", amountCents: 48650, note: "Bremsen vorne" }],
    });

    await user.click(screen.getByRole("button", { name: "Rechnung für M-AB 1" }));
    const workspace = await screen.findByRole("region", { name: "Rechnung (Entwurf)" });

    // Der Bereich hat gewechselt, und alles Bekannte ist eingetragen.
    expect(within(nav).getByRole("button", { name: "Rechnungen" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(await within(workspace).findByRole("combobox", { name: "Kunde" })).toHaveValue(
      "Müller, Anna",
    );
    expect(within(workspace).getByRole("textbox", { name: "Fahrzeug" })).toHaveValue("VW Golf");
    expect(within(workspace).getByRole("textbox", { name: "Kennzeichen" })).toHaveValue("M-AB 1");
    expect(
      within(workspace).getByRole("combobox", { name: "Bezeichnung (Position 1)" }),
    ).toHaveValue("Bremsen vorne");
    expect(within(workspace).getByRole("textbox", { name: "Einzelpreis (Position 1)" })).toHaveValue(
      euro("486,50 €"),
    );
    const totals = within(workspace).getByLabelText("Summen");
    expect(within(totals).getByText("486,50 €")).toBeInTheDocument();
    expect(within(totals).getByText("77,68 €")).toBeInTheDocument();
    expect(within(totals).getByText("408,82 €")).toBeInTheDocument();

    // Die Vorschau zeigt denselben Stand.
    const preview = await within(workspace).findByRole("img", {
      name: "Vorschau Rechnung (Entwurf)",
    });
    const svg = decodeFakePreview((preview.getAttribute("src") ?? "").split("base64,")[1]);
    expect(svg).toContain("Müller, Anna");
    expect(svg).toContain("486,50");

    // Ein zweiter Klick am Fahrzeug öffnet denselben Entwurf, statt einen neuen anzulegen.
    await user.click(within(nav).getByRole("button", { name: "Fahrzeuge" }));
    await user.click(await screen.findByRole("button", { name: "Rechnung für M-AB 1" }));
    await screen.findByRole("region", { name: "Rechnung (Entwurf)" });
    expect(backend.invoices.list).toHaveLength(1);
  });

  it("stellt die Rechnung in zwei Schritten und setzt den Betrag unter die offenen Zahlungen", async () => {
    const { backend, user, nav, header } = await start({
      payments: [{ customerName: "Müller, Anna", amountCents: 48650, note: "Bremsen vorne" }],
    });
    await user.click(screen.getByRole("button", { name: "Rechnung für M-AB 1" }));
    const draft = await screen.findByRole("region", { name: "Rechnung (Entwurf)" });
    // Über 250 € ohne Anschrift: ein Hinweis, aber keine Sperre.
    expect(
      await within(draft).findByText("Über 250 € gehört die Anschrift des Kunden auf die Rechnung."),
    ).toBeInTheDocument();

    await user.click(within(header).getByRole("button", { name: "Rechnung stellen" }));
    const confirm = within(header).getByRole("group", { name: "Rechnung stellen bestätigen" });
    expect(backend.invoices.list[0].summary.number).toBeNull();
    await user.click(within(confirm).getByRole("button", { name: "Jetzt stellen" }));

    const issued = await screen.findByRole("region", { name: `Rechnung ${FIRST}` });
    expect(within(issued).getByRole("status")).toHaveTextContent(`Rechnung ${FIRST} gestellt.`);
    expect(within(header).getByText("Offen")).toBeInTheDocument();
    // Gestellt heißt unveränderlich: Es gibt keine Eingabefelder mehr.
    expect(within(issued).queryByRole("textbox")).not.toBeInTheDocument();
    expect(within(issued).queryByRole("combobox")).not.toBeInTheDocument();
    expect(within(header).queryByRole("button", { name: "Rechnung stellen" })).not.toBeInTheDocument();

    // Der offene Betrag von vorher ist jetzt die Zahlung der Rechnung – nicht doppelt.
    expect(backend.payments).toHaveLength(1);
    expect(backend.payments[0]).toMatchObject({
      amountCents: 48650,
      invoiceNumber: FIRST,
      paidAt: null,
      archivedAt: null,
    });

    // Bei den offenen Zahlungen steht er mit der Nummer, Kunde und Betrag nur zum Lesen.
    await user.click(within(nav).getByRole("button", { name: "Fahrzeuge" }));
    const payments = await screen.findByRole("region", { name: "Offene Zahlungen" });
    expect(within(payments).getByRole("button", { name: `Rechnung ${FIRST} öffnen` })).toBeInTheDocument();
    expect(within(payments).queryByRole("combobox")).not.toBeInTheDocument();
    expect(within(payments).queryByRole("textbox", { name: /Betrag/ })).not.toBeInTheDocument();
    expect(
      within(payments).queryByRole("button", { name: "Rechnung für Müller, Anna schreiben" }),
    ).not.toBeInTheDocument();

    // „✓ Bezahlt“ dort gilt auch für die Rechnung.
    await user.click(
      within(payments).getByRole("button", { name: "Zahlung von Müller, Anna als bezahlt markieren" }),
    );
    // Zurück im Bereich steht die Rechnung noch offen da – jetzt als bezahlt.
    await user.click(within(nav).getByRole("button", { name: "Rechnungen" }));
    await screen.findByRole("region", { name: `Rechnung ${FIRST}` });
    expect(await within(header).findByText("Bezahlt")).toBeInTheDocument();
    await user.click(within(header).getByRole("button", { name: "Zurück zur Liste" }));
    const list = await screen.findByRole("region", { name: "Rechnungen" });
    expect(await within(list).findByText("Bezahlt", { selector: ".invoice-badge" })).toBeInTheDocument();
  });

  it("zeigt bei der Zahlung einer Rechnung deren Fahrzeug, auch ohne Verknüpfung", async () => {
    await start({
      prepare: (seeded) => {
        // Eine Rechnung, die nicht aus der Fahrzeugliste entstanden ist.
        issuedInvoice(seeded, "Huber", [["Inspektion", 24900]], (doc) => {
          doc.vehicle = { ...doc.vehicle, name: "BMW 320d", licensePlate: "RO-TH 88" };
        });
      },
    });
    const payments = await screen.findByRole("region", { name: "Offene Zahlungen" });
    expect(await within(payments).findByText("BMW 320d · RO-TH 88")).toBeInTheDocument();
    expect(within(payments).queryByText("Kein Fahrzeug verknüpft")).not.toBeInTheDocument();
  });

  it("springt über „Anzeigen“ bei einem Hinweis zum betroffenen Feld, markiert und fokussiert es", async () => {
    const { user, nav, header } = await start();
    await openInvoices(user, nav);
    await user.click(within(header).getByRole("button", { name: "+ Rechnung" }));
    const draft = await screen.findByRole("region", { name: "Rechnung (Entwurf)" });

    const scrolled: Element[] = [];
    const origScrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };

    try {
      const hints = await within(draft).findByRole("list", { name: "Hinweise zur Rechnung" });
      const itemsCheck = within(hints).getByText("Mindestens eine Position eintragen").closest("li")!;
      await user.click(within(itemsCheck).getByRole("button", { name: "Anzeigen" }));

      const itemsSection = draft.querySelector('[data-check-field="items"]');
      expect(itemsSection).toHaveClass("is-check-target");
      expect(scrolled.at(-1)).toBe(itemsSection);
      expect(document.activeElement).toBe(
        within(draft).getByRole("combobox", { name: "Bezeichnung (Position 1)" }),
      );

      const customerCheck = within(hints).getByText("Kunde angeben").closest("li")!;
      await user.click(within(customerCheck).getByRole("button", { name: "Anzeigen" }));

      const customerField = draft.querySelector('[data-check-field="recipient.name"]');
      expect(customerField).toHaveClass("is-check-target");
      expect(itemsSection).not.toHaveClass("is-check-target");
      expect(scrolled.at(-1)).toBe(customerField);
      expect(document.activeElement).toBe(within(draft).getByRole("combobox", { name: "Kunde" }));
    } finally {
      Element.prototype.scrollIntoView = origScrollIntoView;
    }
  });

  it("sperrt das Stellen, bis Kunde und Position da sind, und rechnet beim Tippen mit", async () => {
    const { backend, user, nav, header } = await start();
    await openInvoices(user, nav);
    await user.click(within(header).getByRole("button", { name: "+ Rechnung" }));
    const draft = await screen.findByRole("region", { name: "Rechnung (Entwurf)" });

    const hints = await within(draft).findByRole("list", { name: "Hinweise zur Rechnung" });
    expect(within(hints).getByText("Kunde angeben")).toBeInTheDocument();
    expect(within(hints).getByText("Mindestens eine Position eintragen")).toBeInTheDocument();
    const issue = within(header).getByRole("button", { name: "Rechnung stellen" });
    expect(issue).toBeDisabled();

    await user.type(within(draft).getByRole("combobox", { name: "Kunde" }), "Huber");
    await user.tab();
    await user.type(
      within(draft).getByRole("combobox", { name: "Bezeichnung (Position 1)" }),
      "Arbeitszeit",
    );
    await user.tab();
    const quantity = within(draft).getByRole("textbox", { name: "Menge (Position 1)" });
    await user.clear(quantity);
    await user.type(quantity, "1,5");
    // Die Einheit hat eine Vorschlagsliste und meldet sich darum als Auswahlfeld.
    await user.type(within(draft).getByRole("combobox", { name: "Einheit (Position 1)" }), "Std");
    await user.type(within(draft).getByRole("textbox", { name: "Einzelpreis (Position 1)" }), "95");
    await user.tab();

    await waitFor(() => expect(issue).toBeEnabled());
    expect(backend.invoices.list[0].doc.items[0]).toMatchObject({
      description: "Arbeitszeit",
      quantityMilli: 1500,
      unit: "Std",
      unitPriceCents: 9500,
    });
    expect(backend.invoices.list[0].doc.recipient.name).toBe("Huber");
    // 1,5 × 95,00 € = 142,50 € brutto, darin 22,75 € Umsatzsteuer.
    const totals = within(draft).getByLabelText("Summen");
    expect(within(totals).getByText("142,50 €")).toBeInTheDocument();
    expect(within(totals).getByText("22,75 €")).toBeInTheDocument();
    expect(within(draft).queryByRole("list", { name: "Hinweise zur Rechnung" })).not.toBeInTheDocument();

    // Eine ungültige Eingabe bleibt am Feld stehen und wird nicht gespeichert.
    const price = within(draft).getByRole("textbox", { name: "Einzelpreis (Position 1)" });
    await user.clear(price);
    await user.type(price, "viel");
    await user.tab();
    expect(within(draft).getByRole("alert")).toHaveTextContent("Ungültiger Betrag, z. B. 486,50");
    expect(backend.invoices.list[0].doc.items[0].unitPriceCents).toBe(9500);
  });

  it("gilt bei Barzahlung sofort als bezahlt", async () => {
    const { backend, user, header } = await start({
      payments: [{ customerName: "Müller, Anna", amountCents: 8900, note: "Ölwechsel" }],
    });
    await user.click(screen.getByRole("button", { name: "Rechnung für Müller, Anna schreiben" }));
    const draft = await screen.findByRole("region", { name: "Rechnung (Entwurf)" });
    expect(
      await within(draft).findByRole("combobox", { name: "Bezeichnung (Position 1)" }),
    ).toHaveValue("Ölwechsel");

    await user.selectOptions(within(draft).getByRole("combobox", { name: "Zahlung" }), "Bar bezahlt");
    // Ein Zahlungsziel gibt es nur bei Überweisung.
    expect(
      within(draft).queryByRole("textbox", { name: "Zahlungsziel (Tage)" }),
    ).not.toBeInTheDocument();
    await user.click(within(header).getByRole("button", { name: "Rechnung stellen" }));
    await user.click(within(header).getByRole("button", { name: "Jetzt stellen" }));

    await screen.findByRole("region", { name: `Rechnung ${FIRST}` });
    expect(within(header).getByText("Bezahlt")).toBeInTheDocument();
    expect(backend.payments).toHaveLength(1);
    expect(backend.payments[0].paidAt).not.toBeNull();
    expect(within(header).queryByRole("button", { name: "✓ Bezahlt" })).not.toBeInTheDocument();
  });

  it("schlägt gemerkte Leistungen vor und trägt Einheit und Preis mit ein", async () => {
    const { backend, user, nav, header } = await start({
      prepare: (seeded) => {
        issuedInvoice(seeded, "Huber", [["Ölwechsel inkl. Filter", 8900]]);
      },
    });
    await openInvoices(user, nav);
    await user.click(within(header).getByRole("button", { name: "+ Rechnung" }));
    const draft = await screen.findByRole("region", { name: "Rechnung (Entwurf)" });

    await user.type(
      await within(draft).findByRole("combobox", { name: "Bezeichnung (Position 1)" }),
      "öl",
    );
    const suggestions = await screen.findByRole("listbox", { name: "Gemerkte Leistungen" });
    expect(within(suggestions).getByRole("option")).toHaveTextContent("Ölwechsel inkl. Filter");
    expect(within(suggestions).getByRole("option")).toHaveTextContent("89,00 €");
    await user.keyboard("{Enter}");

    await waitFor(() =>
      expect(backend.invoices.list[1].doc.items[0]).toMatchObject({
        description: "Ölwechsel inkl. Filter",
        unitPriceCents: 8900,
      }),
    );
    expect(within(draft).getByRole("textbox", { name: "Einzelpreis (Position 1)" })).toHaveValue(
      euro("89,00 €"),
    );
  });

  it("fügt Positionen hinzu und entfernt sie wieder", async () => {
    const { backend, user, nav, header } = await start();
    await openInvoices(user, nav);
    await user.click(within(header).getByRole("button", { name: "+ Rechnung" }));
    const draft = await screen.findByRole("region", { name: "Rechnung (Entwurf)" });
    await within(draft).findByRole("combobox", { name: "Bezeichnung (Position 1)" });

    await user.click(within(draft).getByRole("button", { name: "+ Position" }));
    const second = await within(draft).findByRole("combobox", { name: "Bezeichnung (Position 2)" });
    // Die neue Zeile hat gleich den Cursor.
    expect(second).toHaveFocus();
    await user.type(second, "Kleinmaterial");
    await user.tab();
    await waitFor(() => expect(backend.invoices.list[0].doc.items).toHaveLength(2));

    await user.click(within(draft).getByRole("button", { name: "Position 1 entfernen" }));
    await waitFor(() => expect(backend.invoices.list[0].doc.items).toHaveLength(1));
    expect(
      within(draft).getByRole("combobox", { name: "Bezeichnung (Position 1)" }),
    ).toHaveValue("Kleinmaterial");
    // Die letzte Zeile verschwindet nie ganz: Es bleibt eine leere zum Weitertippen.
    await user.click(within(draft).getByRole("button", { name: "Position 1 entfernen" }));
    await waitFor(() =>
      expect(
        within(draft).getByRole("combobox", { name: "Bezeichnung (Position 1)" }),
      ).toHaveValue(""),
    );
  });
});

describe("Rechnungen: gestellt ist unveränderlich", () => {
  it("storniert mit einer Stornorechnung und nimmt den offenen Betrag heraus", async () => {
    const { backend, user, nav, header } = await start({
      prepare: (seeded) => {
        issuedInvoice(seeded, "Huber", [["Inspektion", 24900]]);
      },
    });
    const page = await openInvoices(user, nav);
    await user.click(await within(page).findByRole("button", { name: `Rechnung ${FIRST} für Huber öffnen` }));
    const invoice = await screen.findByRole("region", { name: `Rechnung ${FIRST}` });

    await user.click(await within(invoice).findByRole("button", { name: "Stornieren …" }));
    const confirm = within(invoice).getByRole("group", { name: "Stornieren bestätigen" });
    expect(backend.invoices.list).toHaveLength(1);
    await user.click(within(confirm).getByRole("button", { name: "Stornieren" }));

    expect(await within(invoice).findByRole("status")).toHaveTextContent(
      `Storniert mit Stornorechnung ${SECOND}.`,
    );
    expect(within(header).getByText("Storniert")).toBeInTheDocument();
    // Storniert wird nur einmal, und bezahlt werden kann die Rechnung nicht mehr.
    expect(within(invoice).queryByRole("button", { name: "Stornieren …" })).not.toBeInTheDocument();
    expect(within(header).queryByRole("button", { name: "✓ Bezahlt" })).not.toBeInTheDocument();
    expect(backend.payments[0].archivedAt).not.toBeNull();

    await user.click(within(invoice).getByRole("button", { name: "Stornorechnung öffnen" }));
    const storno = await screen.findByRole("region", { name: `Stornorechnung ${SECOND}` });
    expect(await within(storno).findByText(FIRST)).toBeInTheDocument();
    expect(within(storno).getByText("-249,00 €")).toBeInTheDocument();

    await user.click(within(header).getByRole("button", { name: "Zurück zur Liste" }));
    const list = await screen.findByRole("region", { name: "Rechnungen" });
    expect(await within(list).findByText("Storno", { selector: ".invoice-badge" })).toBeInTheDocument();
    expect(within(list).getByText("Storniert", { selector: ".invoice-badge" })).toBeInTheDocument();
    expect(within(list).getByText("Nichts offen")).toBeInTheDocument();
  });

  it("kopiert eine Rechnung als neuen Entwurf", async () => {
    const { backend, user, nav } = await start({
      prepare: (seeded) => {
        issuedInvoice(seeded, "Huber", [["Inspektion", 24900]]);
      },
    });
    const page = await openInvoices(user, nav);
    await user.click(await within(page).findByRole("button", { name: `Rechnung ${FIRST} für Huber öffnen` }));
    const invoice = await screen.findByRole("region", { name: `Rechnung ${FIRST}` });

    await user.click(await within(invoice).findByRole("button", { name: "Als neuen Entwurf kopieren" }));
    const draft = await screen.findByRole("region", { name: "Rechnung (Entwurf)" });
    expect(await within(draft).findByRole("combobox", { name: "Kunde" })).toHaveValue("Huber");
    expect(
      within(draft).getByRole("combobox", { name: "Bezeichnung (Position 1)" }),
    ).toHaveValue("Inspektion");
    expect(backend.invoices.list).toHaveLength(2);
    expect(backend.invoices.list[0].summary.number).toBe(FIRST);
  });

  it("öffnet und speichert das PDF", async () => {
    const { backend, user, nav, header } = await start({
      prepare: (seeded) => {
        issuedInvoice(seeded, "Huber", [["Inspektion", 24900]]);
      },
    });
    const page = await openInvoices(user, nav);
    await user.click(await within(page).findByRole("button", { name: `Rechnung ${FIRST} für Huber öffnen` }));
    const invoice = await screen.findByRole("region", { name: `Rechnung ${FIRST}` });

    await user.click(await within(header).findByRole("button", { name: "Öffnen und drucken" }));
    await waitFor(() => expect(backend.invoices.files.opened).toEqual([`${FIRST} Huber.pdf`]));

    // Abgebrochener Speichern-Dialog: bewusst keine Meldung.
    backend.planCancel("save_invoice_pdf");
    await user.click(within(header).getByRole("button", { name: "PDF speichern …" }));
    await waitFor(() => expect(backend.calls).toContain("save_invoice_pdf"));
    expect(within(invoice).queryByRole("status")).not.toBeInTheDocument();

    await user.click(within(header).getByRole("button", { name: "PDF speichern …" }));
    expect(await within(invoice).findByRole("status")).toHaveTextContent(
      `Gespeichert: /home/werkstatt/Dokumente/${FIRST} Huber.pdf`,
    );
  });

  it("verwirft einen Entwurf und holt ihn über Rückgängig zurück", async () => {
    const { backend, user, nav, header } = await start();
    await openInvoices(user, nav);
    await user.click(within(header).getByRole("button", { name: "+ Rechnung" }));
    const draft = await screen.findByRole("region", { name: "Rechnung (Entwurf)" });
    await user.type(await within(draft).findByRole("combobox", { name: "Kunde" }), "Huber");
    await user.tab();
    await waitFor(() => expect(backend.invoices.list[0].doc.recipient.name).toBe("Huber"));

    await user.click(within(header).getByRole("button", { name: "Verwerfen" }));
    const list = await screen.findByRole("region", { name: "Rechnungen" });
    expect(await within(list).findByText("Noch keine Rechnungen.")).toBeInTheDocument();
    expect(backend.invoices.list[0].discarded).toBe(true);

    const bar = screen.getByText("Entwurf für Huber verworfen").closest("div");
    await user.click(within(bar as HTMLElement).getByRole("button", { name: "Rückgängig" }));
    const restored = await screen.findByRole("region", { name: "Rechnung (Entwurf)" });
    expect(await within(restored).findByRole("combobox", { name: "Kunde" })).toHaveValue("Huber");
    expect(backend.invoices.list[0].discarded).toBe(false);
  });
});

describe("Rechnungen: Einstellungen und Automatik", () => {
  async function openSettings(seed: Seed = {}) {
    const context = await start(seed);
    await context.user.click(within(context.nav).getByRole("button", { name: "Einstellungen" }));
    const list = await screen.findByRole("list", { name: "Einstellungsgruppen" });
    await context.user.click(within(list).getByRole("button", { name: "Rechnungen" }));
    const settings = await screen.findByRole("region", { name: "Einstellungen für Rechnungen" });
    await within(settings).findByRole("textbox", { name: "Name des Betriebs" });
    return { ...context, settings };
  }

  it("speichert Angaben beim Verlassen des Feldes und zeigt die Musterrechnung", async () => {
    const { backend, user, settings } = await openSettings({ invoiceSettings: {} });
    expect(within(settings).getByRole("status")).toHaveTextContent(
      "Für die erste Rechnung fehlt noch: Name des Betriebs, Anschrift, Steuernummer oder USt-IdNr..",
    );

    await user.type(within(settings).getByRole("textbox", { name: "Name des Betriebs" }), "Kfz Huber");
    await user.type(
      within(settings).getByRole("textbox", { name: "Straße und Hausnummer" }),
      "Hauptstraße 1",
    );
    await user.type(within(settings).getByRole("textbox", { name: "PLZ" }), "83022");
    await user.type(within(settings).getByRole("textbox", { name: "Ort" }), "Rosenheim");
    await user.type(within(settings).getByRole("textbox", { name: "Steuernummer" }), "156/123/45678");
    await user.tab();

    await waitFor(() =>
      expect(backend.invoices.state.settings).toMatchObject({
        companyName: "Kfz Huber",
        street: "Hauptstraße 1",
        zip: "83022",
        city: "Rosenheim",
        taxNumber: "156/123/45678",
      }),
    );
    await waitFor(() => expect(within(settings).queryByRole("status")).not.toBeInTheDocument());
    expect(within(settings).getByText(FIRST)).toBeInTheDocument();

    const sample = await within(settings).findByRole("img", { name: "Vorschau Musterrechnung" });
    await waitFor(() =>
      expect(
        decodeFakePreview((sample.getAttribute("src") ?? "").split("base64,")[1]),
      ).toContain("Kfz Huber"),
    );
  });

  it("meldet eine falsche IBAN am Feld und behält die alte", async () => {
    const { backend, user, settings } = await openSettings();
    const iban = within(settings).getByRole("textbox", { name: "IBAN" });
    expect(iban).toHaveValue("DE89 3704 0044 0532 0130 00");

    await user.clear(iban);
    await user.type(iban, "DE-falsch");
    await user.tab();

    expect(await within(settings).findByRole("alert")).toHaveTextContent(
      "Die IBAN stimmt nicht (Prüfziffer). Bitte noch einmal prüfen.",
    );
    expect(backend.invoices.state.settings.iban).toBe("DE89370400440532013000");
  });

  it("stellt den Nummernkreis nur nach vorn", async () => {
    const { user, settings } = await openSettings({
      prepare: (seeded) => {
        issuedInvoice(seeded, "Huber", [["Inspektion", 24900]]);
      },
    });
    expect(within(settings).getByText(SECOND)).toBeInTheDocument();

    const next = within(settings).getByRole("textbox", { name: "Weiter bei" });
    await user.clear(next);
    await user.type(next, "137");
    await user.tab();
    expect(await within(settings).findByText(`RE-${YEAR}-0137`)).toBeInTheDocument();

    await user.clear(next);
    await user.type(next, "1");
    await user.tab();
    expect(await within(settings).findByRole("alert")).toHaveTextContent(
      "Die nächste Nummer muss mindestens 2 sein, weil 1 schon vergeben ist.",
    );
  });

  it("wählt Logo und Ablageordner über die Dialoge", async () => {
    const { backend, user, settings } = await openSettings();

    await user.click(within(settings).getByRole("button", { name: "Bild wählen …" }));
    expect(await within(settings).findByRole("img", { name: "Logo des Betriebs" })).toBeInTheDocument();
    await user.click(within(settings).getByRole("button", { name: "Entfernen" }));
    await waitFor(() => expect(backend.invoices.state.logo).toBeNull());

    // Abgebrochener Dialog: nichts ändert sich.
    backend.planCancel("choose_invoice_export_dir");
    await user.click(within(settings).getByRole("button", { name: "Ordner wählen …" }));
    await waitFor(() => expect(backend.calls).toContain("choose_invoice_export_dir"));
    expect(backend.invoices.files.exportDir).toBeNull();

    await user.click(within(settings).getByRole("button", { name: "Ordner wählen …" }));
    expect(await within(settings).findByText("/home/werkstatt/Rechnungen")).toBeInTheDocument();
  });

  it("legt mit der Automatik einen Entwurf an, sobald ein Fahrzeug fertig ist", async () => {
    const { backend, user, nav, settings } = await openSettings({
      payments: [{ customerName: "Müller, Anna", amountCents: 48650, note: "Bremsen vorne" }],
    });
    await user.click(
      within(settings).getByRole("checkbox", {
        name: "Rechnung vorbereiten, sobald ein Fahrzeug fertig ist",
      }),
    );
    await waitFor(() => expect(backend.invoices.state.settings.autoDraftOnDone).toBe(true));

    await user.click(within(nav).getByRole("button", { name: "Fahrzeuge" }));
    await user.click(await screen.findByRole("button", { name: "Fertig (M-AB 1)" }));

    const bar = (await screen.findByText("Rechnungsentwurf für M-AB 1 liegt bereit")).closest("div");
    expect(backend.invoices.list).toHaveLength(1);
    expect(backend.invoices.list[0].doc.items[0].description).toBe("Bremsen vorne");

    await user.click(within(bar as HTMLElement).getByRole("button", { name: "Öffnen" }));
    const draft = await screen.findByRole("region", { name: "Rechnung (Entwurf)" });
    expect(await within(draft).findByRole("combobox", { name: "Kunde" })).toHaveValue(
      "Müller, Anna",
    );
  });

  it("lässt „Fertig“ ohne Automatik, wie es war", async () => {
    const { backend, user } = await start();
    await user.click(screen.getByRole("button", { name: "Fertig (M-AB 1)" }));
    await waitFor(() => expect(backend.vehicles[0].isDone).toBe(true));
    expect(backend.invoices.list).toHaveLength(0);
    expect(screen.queryByText(/Rechnungsentwurf/)).not.toBeInTheDocument();
  });
});

describe("Rechnungen: Ablage als PDF", () => {
  it("legt die gestellte Rechnung im Ordner ab und meldet ehrlich, wenn das scheitert", async () => {
    const { backend, user, header } = await start({
      payments: [{ customerName: "Müller, Anna", amountCents: 8900, note: "Ölwechsel" }],
      prepare: (seeded) => {
        seeded.invoices.files.exportDir = "/media/usb/Rechnungen";
      },
    });
    await user.click(screen.getByRole("button", { name: "Rechnung für M-AB 1" }));
    await screen.findByRole("region", { name: "Rechnung (Entwurf)" });
    await user.click(await within(header).findByRole("button", { name: "Rechnung stellen" }));
    await user.click(within(header).getByRole("button", { name: "Jetzt stellen" }));

    const first = await screen.findByRole("region", { name: `Rechnung ${FIRST}` });
    expect(within(first).getByRole("status")).toHaveTextContent(
      `Rechnung ${FIRST} gestellt und abgelegt: /media/usb/Rechnungen/${YEAR}/${FIRST} Müller, Anna.pdf`,
    );

    // Der Stick ist weg: Die Rechnung ist trotzdem gestellt, nur die Ablage fehlt.
    backend.invoices.files.exportError = "Der Ablageordner ist nicht erreichbar.";
    await user.click(within(first).getByRole("button", { name: "Als neuen Entwurf kopieren" }));
    await screen.findByRole("region", { name: "Rechnung (Entwurf)" });
    await user.click(await within(header).findByRole("button", { name: "Rechnung stellen" }));
    await user.click(within(header).getByRole("button", { name: "Jetzt stellen" }));

    const second = await screen.findByRole("region", { name: `Rechnung ${SECOND}` });
    expect(within(second).getByRole("alert")).toHaveTextContent(
      `Rechnung ${SECOND} ist gestellt. Das PDF wurde aber nicht abgelegt: Der Ablageordner ist nicht erreichbar.`,
    );
    expect(backend.invoices.list[1].summary.number).toBe(SECOND);
  });
});
