// Rückgängig für die Routenplanung, ohne Browser-Abhängigkeiten.
// Nach jedem Speichern wird der Stand verglichen: So zählt jede Änderung der Route, egal wo sie ausgelöst wurde.

/** limit: so viele Schritte werden aufgehoben */
export function history(limit = 30) {
  const steps = [];
  let now = null, group = null;
  const content = (s) => JSON.stringify([s.route, s.startAlt]);
  const snap = ({ route, startAlt, auto, routeName, ratio, flight }) => JSON.parse(JSON.stringify({ route, startAlt: startAlt ?? null, auto: auto ?? null, routeName: routeName ?? '', ratio, next: flight?.next ?? null }));
  return {
    /** Stand melden. by: Eingabefeld, in dem gerade getippt wird; alles darin Getippte zählt als ein Schritt */
    note(state, by = null) {
      const next = snap(state);
      if (now && content(next) !== content(now)) {
        if (!by || by !== group || !steps.length) {
          const { ratio, routeName, ...step } = now;
          // Gleitzahl und Name nur zurücknehmen, wenn sie sich zusammen mit der Route geändert haben (andere Route geladen, Route gelöscht)
          if (ratio !== next.ratio) step.ratio = ratio;
          if (routeName !== next.routeName) step.routeName = routeName;
          steps.push(step);
          if (steps.length > limit) steps.shift();
        }
        group = by;
      }
      now = next;
    },
    /** Eingabefeld verlassen: die nächste Eingabe ist ein neuer Schritt */
    settle() { group = null; },
    /** Letzte Änderung: {route, startAlt, auto, next, ratio?, routeName?} zum Übernehmen in den Zustand, oder null */
    undo() {
      const step = steps.pop();
      if (!step) return null;
      group = null;
      now = { ...now, ...step };
      return JSON.parse(JSON.stringify(step));
    },
    get size() { return steps.length; },
  };
}
