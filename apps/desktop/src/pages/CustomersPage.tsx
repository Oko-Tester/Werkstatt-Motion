import { useEffect, useMemo, useRef, useState } from "react";
import * as api from "../api";
import { toApiError } from "../api";
import { CustomerWorkspace, NewCustomerWorkspace } from "../components/customers/CustomerWorkspace";
import { formatCents } from "../money";
import { HeaderActions, HeaderStart } from "../state/headerSlots";
import { useAreaSearchRef } from "../state/searchFocus";
import { useWorkshop } from "../state/WorkshopProvider";
import type { CustomerSummary } from "../types";

type Filter = "all" | "open";

const FILTERS: ReadonlyArray<{ id: Filter; label: string }> = [
  { id: "all", label: "Alle" },
  { id: "open", label: "Offene Beträge" },
];

/**
 * Kundenverzeichnis: Liste aller Kunden mit Stammdaten, oder – sobald einer
 * geöffnet ist – dessen Kundenakte mit Fahrzeugen und Rechnungen.
 */
export function CustomersPage() {
  const { customers } = useWorkshop();
  if (customers.openTarget === "new") {
    return (
      <NewCustomerWorkspace
        onClose={customers.close}
        onCreated={(id) => customers.open(id)}
      />
    );
  }
  if (customers.openTarget !== null) {
    return (
      <CustomerWorkspace
        key={customers.openTarget}
        id={customers.openTarget}
        onClose={customers.close}
        onOpen={customers.open}
      />
    );
  }
  return <CustomerList />;
}

function CustomerList() {
  const { customers, invoices } = useWorkshop();
  const searchRef = useAreaSearchRef();
  const [list, setList] = useState<CustomerSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const alive = useRef(true);

  async function load() {
    setError(null);
    try {
      const next = await api.listCustomers();
      if (alive.current) setList(next);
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
  }, []);

  const openCustomers = useMemo(() => list.filter((entry) => entry.openCents > 0), [list]);
  const totalOpenCents = useMemo(
    () => openCustomers.reduce((sum, entry) => sum + entry.openCents, 0),
    [openCustomers],
  );

  const visible = useMemo(() => {
    const query = search.trim().toLocaleLowerCase("de-DE");
    return list.filter((customer) => {
      if (filter === "open" && customer.openCents <= 0) return false;
      if (query === "") return true;
      return [
        customer.name,
        customer.extra,
        customer.street,
        customer.zip,
        customer.city,
        customer.phone,
        customer.email,
        customer.note,
      ].some((value) => value.toLocaleLowerCase("de-DE").includes(query));
    });
  }, [list, search, filter]);

  return (
    <section className="invoices-workspace" aria-label="Kunden">
      <HeaderStart>
        <div className="header-heading">
          <h2>Kunden</h2>
          <p>Stammdaten, Anschriften und Vorgänge</p>
        </div>
        <label className="history-search">
          <span className="visually-hidden">Kunden durchsuchen</span>
          <input
            ref={searchRef}
            type="search"
            value={search}
            placeholder="Name, Anschrift, Telefon oder E-Mail …"
            aria-label="Kunden durchsuchen"
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
      </HeaderStart>
      <HeaderActions>
        <button type="button" className="btn btn-primary" onClick={customers.startNew}>
          + Kunde
        </button>
      </HeaderActions>

      <div className="invoices-toolbar">
        <div className="invoices-filters" role="group" aria-label="Kunden filtern">
          {FILTERS.map((entry) => (
            <button
              key={entry.id}
              type="button"
              className={entry.id === filter ? "invoices-filter is-active" : "invoices-filter"}
              aria-pressed={entry.id === filter}
              onClick={() => setFilter(entry.id)}
            >
              {entry.label}
              <span>{entry.id === "all" ? list.length : openCustomers.length}</span>
            </button>
          ))}
        </div>
        <p className="invoices-summary">
          {list.length === 1 ? "1 Kunde" : `${list.length} Kunden`}
          {totalOpenCents > 0 && (
            <>
              {" · Offen: "}
              <strong>{formatCents(totalOpenCents)}</strong>
            </>
          )}
        </p>
      </div>

      <div className="history-group invoices-list">
        {loading ? (
          <p className="history-state">Kunden werden geladen …</p>
        ) : error !== null ? (
          <div className="load-error history-state" role="alert">
            <span>{error}</span>
            <button type="button" className="btn btn-secondary" onClick={() => void load()}>
              Erneut laden
            </button>
          </div>
        ) : list.length === 0 ? (
          <div className="invoices-empty">
            <p>Noch keine Kunden im Verzeichnis.</p>
            <p>
              Lege deinen ersten Kunden mit „+ Kunde“ an – Anschrift und Kontaktdaten stehen dann
              sofort bei Fahrzeugen und Rechnungen bereit.
            </p>
          </div>
        ) : (
          <div className="history-table-wrap">
            <table className="history-table invoices-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Anschrift</th>
                  <th>Kontakt</th>
                  <th>Vorgänge</th>
                  <th className="history-money">Offen</th>
                  <th>
                    <span className="visually-hidden">Aktion</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {visible.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="history-empty">
                      Keine passenden Kunden
                    </td>
                  </tr>
                ) : (
                  visible.map((customer) => {
                    const address = [
                      customer.street,
                      [customer.zip, customer.city].filter(Boolean).join(" "),
                    ]
                      .filter(Boolean)
                      .join(", ");
                    const contact = [customer.phone, customer.email].filter(Boolean).join(" · ");
                    const counts = [
                      customer.vehicleCount > 0
                        ? `${customer.vehicleCount} ${customer.vehicleCount === 1 ? "Fahrzeug" : "Fahrzeuge"}`
                        : "",
                      customer.invoiceCount > 0
                        ? `${customer.invoiceCount} ${customer.invoiceCount === 1 ? "Rechnung" : "Rechnungen"}`
                        : "",
                    ]
                      .filter(Boolean)
                      .join(" · ");
                    return (
                      <tr
                        key={customer.id}
                        className="invoices-row"
                        onClick={() => customers.open(customer.id)}
                      >
                        <td>
                          <button
                            type="button"
                            className="invoices-open"
                            aria-label={`${customer.name} öffnen`}
                            onClick={(event) => {
                              event.stopPropagation();
                              customers.open(customer.id);
                            }}
                          >
                            {customer.name}
                          </button>
                          {customer.extra !== "" && (
                            <span className="customer-row-extra">{customer.extra}</span>
                          )}
                        </td>
                        <td>{address || "–"}</td>
                        <td>{contact || "–"}</td>
                        <td>{counts || "–"}</td>
                        <td className="history-money">
                          {customer.openCents > 0 ? formatCents(customer.openCents) : "–"}
                        </td>
                        <td className="invoices-action">
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            aria-label={`Rechnung für ${customer.name} anlegen`}
                            onClick={(event) => {
                              event.stopPropagation();
                              void invoices.startFromCustomer(customer.id);
                            }}
                          >
                            + Rechnung
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
