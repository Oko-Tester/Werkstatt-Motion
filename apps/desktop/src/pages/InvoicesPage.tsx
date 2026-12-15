import { useEffect, useMemo, useRef, useState } from "react";
import * as api from "../api";
import { toApiError } from "../api";
import { InvoiceStateBadge } from "../components/invoices/InvoicePreview";
import { InvoiceWorkspace } from "../components/invoices/InvoiceWorkspace";
import { ReportWorkspace } from "../components/reports/ReportWorkspace";
import { formatInvoiceDate, invoiceState, invoiceTitle } from "../invoices";
import type { InvoiceState } from "../invoices";
import { formatCents } from "../money";
import { useAreaNavigation } from "../state/AreasProvider";
import { useFeedback } from "../state/feedback";
import { HeaderActions, HeaderStart } from "../state/headerSlots";
import { useAreaSearchRef } from "../state/searchFocus";
import { INVOICES_AREA_ID } from "../state/useInvoiceBridge";
import { useWorkshop } from "../state/WorkshopProvider";
import type { InvoiceSummary, VehicleReportSummary } from "../types";

type Filter = "all" | "draft" | "open" | "paid" | "report";

const FILTERS: ReadonlyArray<{ id: Filter; label: string }> = [
  { id: "all", label: "Alle" },
  { id: "draft", label: "Entwürfe" },
  { id: "open", label: "Offen" },
  { id: "paid", label: "Bezahlt" },
  { id: "report", label: "Berichte" },
];

function matchesInvoiceFilter(state: InvoiceState, filter: Filter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "draft":
      return state === "draft";
    case "open":
      return state === "open" || state === "overdue";
    case "paid":
      return state === "paid";
    case "report":
      return false;
  }
}

/**
 * Rechnungen & Berichte: die Liste aller Entwürfe, gestellten Rechnungen und
 * Fahrzeugberichte, oder – sobald ein Dokument geöffnet ist – dessen Editor mit
 * Live-Vorschau. Welches offen ist, merkt sich die App über einen Bereichswechsel hinweg.
 */
export function InvoicesPage() {
  const { invoices, reports } = useWorkshop();
  if (reports.openId !== null) {
    return (
      <ReportWorkspace
        key={reports.openId}
        id={reports.openId}
        onClose={reports.close}
        onOpen={reports.open}
      />
    );
  }
  if (invoices.openId !== null) {
    return (
      <InvoiceWorkspace
        key={invoices.openId}
        id={invoices.openId}
        onClose={invoices.close}
        onOpen={invoices.open}
      />
    );
  }
  return <InvoiceList />;
}

function InvoiceList() {
  const { invoices, reports } = useWorkshop();
  const { showNotice, showUndo, clearUndo } = useFeedback();
  const { openSettings } = useAreaNavigation();
  const searchRef = useAreaSearchRef();
  const [list, setList] = useState<InvoiceSummary[]>([]);
  const [reportList, setReportList] = useState<VehicleReportSummary[]>([]);
  const [missing, setMissing] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const alive = useRef(true);

  async function load() {
    setError(null);
    try {
      const [nextList, nextReports, settings] = await Promise.all([
        api.listInvoices(),
        api.listVehicleReports().catch(() => []),
        api.getInvoiceSettings().catch(() => null),
      ]);
      if (!alive.current) return;
      setList(nextList);
      setReportList(nextReports);
      setMissing(settings?.missing ?? []);
    } catch (err) {
      if (alive.current) setError(toApiError(err).message);
    } finally {
      if (alive.current) setLoading(false);
    }
  }

  useEffect(() => {
    alive.current = true;
    void load();
    return () => {
      alive.current = false;
    };
    // Die Liste gehört nur dieser Seite und wird bei jedem Öffnen frisch geladen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const rows = useMemo(
    () => list.map((invoice) => ({ invoice, state: invoiceState(invoice) })),
    [list],
  );
  const counts = useMemo(() => {
    const result: Record<Filter, number> = {
      all: rows.length + reportList.length,
      draft: 0,
      open: 0,
      paid: 0,
      report: reportList.length,
    };
    for (const row of rows) {
      for (const entry of FILTERS) {
        if (entry.id !== "all" && entry.id !== "report" && matchesInvoiceFilter(row.state, entry.id)) {
          result[entry.id] += 1;
        }
      }
    }
    return result;
  }, [rows, reportList.length]);

  const visibleInvoices = useMemo(() => {
    const query = search.trim().toLocaleLowerCase("de-DE");
    return rows.filter(({ invoice, state }) => {
      if (!matchesInvoiceFilter(state, filter)) return false;
      if (query === "") return true;
      return [
        invoice.number,
        invoice.customerName,
        invoice.vehicleName,
        invoice.licensePlate,
        formatInvoiceDate(invoice.invoiceDate),
      ].some((value) => value?.toLocaleLowerCase("de-DE").includes(query));
    });
  }, [rows, search, filter]);

  const visibleReports = useMemo(() => {
    if (filter !== "all" && filter !== "report") return [];
    const query = search.trim().toLocaleLowerCase("de-DE");
    if (query === "") return reportList;
    return reportList.filter((report) =>
      [
        report.title || "Fahrzeugbericht",
        report.customerName,
        report.vehicleName,
        report.licensePlate,
        formatInvoiceDate(report.reportDate),
      ].some((value) => value.toLocaleLowerCase("de-DE").includes(query)),
    );
  }, [reportList, search, filter]);

  const openRows = rows.filter((row) => row.state === "open" || row.state === "overdue");
  const openCents = openRows.reduce((sum, row) => sum + row.invoice.grossCents, 0);
  const overdueCents = openRows
    .filter((row) => row.state === "overdue")
    .reduce((sum, row) => sum + row.invoice.grossCents, 0);

  async function setPaid(invoice: InvoiceSummary, paid: boolean) {
    try {
      await api.setInvoicePaid(invoice.id, paid);
      await invoices.refreshPayments();
      await load();
      if (paid) {
        showUndo(`${invoiceTitle(invoice)} als bezahlt markiert`, () => {
          clearUndo();
          void setPaid(invoice, false);
        });
      }
    } catch (err) {
      showNotice(toApiError(err).message);
    }
  }

  const totalCount = list.length + reportList.length;
  const visibleCount = visibleInvoices.length + visibleReports.length;

  return (
    <section className="invoices-workspace" aria-label="Rechnungen">
      <HeaderStart>
        <div className="header-heading">
          <h2>Rechnungen</h2>
          <p>Entwürfe, offene und bezahlte Rechnungen sowie Fahrzeugberichte</p>
        </div>
        <label className="history-search">
          <span className="visually-hidden">Rechnungen durchsuchen</span>
          <input
            ref={searchRef}
            type="search"
            value={search}
            placeholder="Nummer, Kunde oder Kennzeichen …"
            aria-label="Rechnungen durchsuchen"
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
      </HeaderStart>
      <HeaderActions>
        <button type="button" className="btn btn-secondary" onClick={() => void reports.startEmpty()}>
          + Bericht
        </button>
        <button type="button" className="btn btn-primary" onClick={() => void invoices.startEmpty()}>
          + Rechnung
        </button>
      </HeaderActions>

      {missing.length > 0 && (
        <div className="invoice-setup" role="status">
          <span>Bevor du die erste Rechnung stellst, fehlt noch: {missing.join(", ")}.</span>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => openSettings(INVOICES_AREA_ID)}
          >
            Einstellungen öffnen
          </button>
        </div>
      )}

      <div className="invoices-toolbar">
        <div className="invoices-filters" role="group" aria-label="Rechnungen filtern">
          {FILTERS.map((entry) => (
            <button
              key={entry.id}
              type="button"
              className={entry.id === filter ? "invoices-filter is-active" : "invoices-filter"}
              aria-pressed={entry.id === filter}
              onClick={() => setFilter(entry.id)}
            >
              {entry.label}
              <span>{counts[entry.id]}</span>
            </button>
          ))}
        </div>
        <p className="invoices-summary">
          {openRows.length === 0 ? (
            "Nichts offen"
          ) : (
            <>
              Offen: <strong>{formatCents(openCents)}</strong>
              {overdueCents > 0 && (
                <span className="is-overdue"> · davon überfällig: {formatCents(overdueCents)}</span>
              )}
            </>
          )}
        </p>
      </div>

      <div className="history-group invoices-list">
        {loading ? (
          <p className="history-state">Rechnungen werden geladen …</p>
        ) : error !== null ? (
          <div className="load-error history-state" role="alert">
            <span>{error}</span>
            <button type="button" className="btn btn-secondary" onClick={() => void load()}>
              Erneut laden
            </button>
          </div>
        ) : totalCount === 0 ? (
          <div className="invoices-empty">
            <p>Noch keine Rechnungen.</p>
            <p>
              Leg die erste mit „+ Rechnung“ oder „+ Bericht“ an – oder klick in der Fahrzeugliste
              direkt neben einem Fahrzeug auf Rechnung oder Bericht: Kunde und Fahrzeug sind dann
              schon eingetragen.
            </p>
          </div>
        ) : (
          <div className="history-table-wrap">
            <table className="history-table invoices-table">
              <thead>
                <tr>
                  <th>Nummer</th>
                  <th>Datum</th>
                  <th>Kunde</th>
                  <th>Fahrzeug</th>
                  <th className="history-money">Betrag</th>
                  <th>Stand</th>
                  <th>
                    <span className="visually-hidden">Aktion</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {visibleCount === 0 ? (
                  <tr>
                    <td colSpan={7} className="history-empty">
                      {filter === "report" ? "Keine passenden Berichte" : "Keine passenden Rechnungen"}
                    </td>
                  </tr>
                ) : (
                  <>
                    {visibleInvoices.map(({ invoice, state }) => {
                      const title = invoiceTitle(invoice);
                      const who = invoice.customerName === "" ? "" : ` für ${invoice.customerName}`;
                      return (
                        <tr
                          key={invoice.id}
                          className="invoices-row"
                          onClick={() => invoices.open(invoice.id)}
                        >
                          <td>
                            <button
                              type="button"
                              className="invoices-open"
                              aria-label={`${title}${who} öffnen`}
                              onClick={(event) => {
                                event.stopPropagation();
                                invoices.open(invoice.id);
                              }}
                            >
                              {invoice.number ?? "Entwurf"}
                            </button>
                          </td>
                          <td>{formatInvoiceDate(invoice.invoiceDate)}</td>
                          <td>{invoice.customerName || "–"}</td>
                          <td>
                            {[invoice.vehicleName, invoice.licensePlate].filter(Boolean).join(" · ") ||
                              "–"}
                          </td>
                          <td className="history-money">{formatCents(invoice.grossCents)}</td>
                          <td>
                            <InvoiceStateBadge state={state} />
                            {state === "overdue" && (
                              <span className="invoices-due">
                                seit {formatInvoiceDate(invoice.dueDate)}
                              </span>
                            )}
                          </td>
                          <td className="invoices-action">
                            {(state === "open" || state === "overdue") && (
                              <button
                                type="button"
                                className="btn btn-success-outline btn-sm"
                                aria-label={`${title} als bezahlt markieren`}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  void setPaid(invoice, true);
                                }}
                              >
                                ✓ Bezahlt
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                    {visibleReports.map((report) => {
                      const title = report.title.trim() === "" ? "Fahrzeugbericht" : report.title;
                      const who = report.customerName === "" ? "" : ` für ${report.customerName}`;
                      return (
                        <tr
                          key={report.id}
                          className="invoices-row"
                          onClick={() => reports.open(report.id)}
                        >
                          <td>
                            <button
                              type="button"
                              className="invoices-open"
                              aria-label={`${title}${who} öffnen`}
                              onClick={(event) => {
                                event.stopPropagation();
                                reports.open(report.id);
                              }}
                            >
                              {title}
                            </button>
                          </td>
                          <td>{formatInvoiceDate(report.reportDate)}</td>
                          <td>{report.customerName || "–"}</td>
                          <td>
                            {[report.vehicleName, report.licensePlate].filter(Boolean).join(" · ") ||
                              "–"}
                          </td>
                          <td className="history-money">–</td>
                          <td>
                            <span className="invoice-badge">Bericht</span>
                          </td>
                          <td className="invoices-action" />
                        </tr>
                      );
                    })}
                  </>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
