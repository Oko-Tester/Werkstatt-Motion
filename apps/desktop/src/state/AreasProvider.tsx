import { createContext, useContext, useMemo, useState } from "react";
import type { ReactNode } from "react";
import type { Area } from "../areas";

interface AreaNavigation {
  activeAreaId: string;
  /** Wechselt in einen Bereich. Unbekannte Kennungen bleiben ohne Wirkung. */
  openArea: (id: string) => void;
  /** Wechselt in die Einstellungen und wählt dort einen Eintrag (Kennung des Bereichs). */
  openSettings: (entryId: string) => void;
  /** Eintrag, den die Einstellungen als Nächstes zeigen sollen. */
  settingsEntry: string | null;
  /** Die Einstellungen melden, dass sie den gewünschten Eintrag zeigen. */
  clearSettingsEntry: () => void;
}

interface AreasContextValue extends AreaNavigation {
  areas: readonly Area[];
}

const AreasContext = createContext<AreasContextValue | null>(null);

/** Kennung des Bereichs „Einstellungen“ in der Bereichsliste. */
const SETTINGS_AREA_ID = "settings";

/**
 * Reicht die Bereichsliste an die Seiten weiter und merkt sich, welcher Bereich
 * gerade offen ist. So kann eine Seite in einen anderen Bereich führen – etwa von
 * einem Fahrzeug zu dessen Rechnung.
 */
export function AreasProvider({
  areas,
  children,
}: {
  areas: readonly Area[];
  children: ReactNode;
}) {
  const [activeAreaId, setActiveAreaId] = useState(areas[0].id);
  const [settingsEntry, setSettingsEntry] = useState<string | null>(null);

  const value = useMemo<AreasContextValue>(() => {
    function openArea(id: string) {
      if (areas.some((area) => area.id === id)) setActiveAreaId(id);
    }
    return {
      areas,
      activeAreaId,
      openArea,
      openSettings(entryId) {
        setSettingsEntry(entryId);
        openArea(SETTINGS_AREA_ID);
      },
      settingsEntry,
      clearSettingsEntry() {
        setSettingsEntry(null);
      },
    };
  }, [areas, activeAreaId, settingsEntry]);

  return <AreasContext.Provider value={value}>{children}</AreasContext.Provider>;
}

function useAreasContext(): AreasContextValue {
  const context = useContext(AreasContext);
  if (context === null) {
    throw new Error("useAreas braucht einen AreasProvider");
  }
  return context;
}

export function useAreas(): readonly Area[] {
  return useAreasContext().areas;
}

/** Der offene Bereich und der Wechsel in einen anderen. */
export function useAreaNavigation(): AreaNavigation {
  return useAreasContext();
}
