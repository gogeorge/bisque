/** Bisque's own chrome strings. Artifact titles and labels come from the artifact, per locale. */
const STRINGS = {
  en: {
    addView: "Add a view", addPage: "Add a page", try: "Try:", apply: "Apply", adjust: "Adjust", discard: "Discard", reads: "Reads", changes: "Changes", placed: "Placed",
    nothing: "nothing", forYou: "for you only", livePreview: "live preview, your data", undo: "Undo", added: "Added", shareTeam: "Share with team",
    makePrivate: "Make private", hideForMe: "Hide for me", remove: "Remove", edit: "Revise…", showQuery: "How this is computed", needsAttention: "Needs attention",
    composerTitle: "Add to this page", ask: "Describe a view or a tool…", send: "Send", thinking: "Working on it…", rejected: "The host rejected this proposal",
    cancel: "Cancel", confirm: "Confirm", by: "by", which: "Which one did you mean?", noMatch: "No match for", adjusted: "Adjusted after the preview",
    notAvailable: "Not available here", nearest: "Nearest option", close: "Close", workspace: "shared with team", undeclared: "This artifact asked for something it did not declare",
    runs: "Runs on your data in this browser; the assistant never sees it.", empty: "No rows for this selection.", waiting: "Waiting for page context",
    conflict: "Someone else changed this artifact, so your version was not saved. It is still shown here; close and reopen to start from their version.",
    themeTitle: "New look", themeScope: "the look of the app for everyone in the workspace", previewing: "previewing", themeApplied: "Theme applied",
    automation: "Automation", automationSaved: "Automation saved", matchesToday: "Matches today", firstRun: "Its first run reports these", runsOnServer: "Runs on this app's server on schedule, as you",
    noMatchesToday: "Nothing matches today, so the first run would be quiet.",
  },
  ro: {
    addView: "Adaugă o vizualizare", addPage: "Adaugă o pagină", try: "Încearcă:", apply: "Aplică", adjust: "Ajustează", discard: "Renunță", reads: "Citește", changes: "Modifică", placed: "Plasat",
    nothing: "nimic", forYou: "doar pentru tine", livePreview: "previzualizare pe datele tale", undo: "Anulează", added: "Adăugat", shareTeam: "Partajează cu echipa",
    makePrivate: "Fă privat", hideForMe: "Ascunde pentru mine", remove: "Elimină", edit: "Revizuiește…", showQuery: "Cum se calculează", needsAttention: "Necesită atenție",
    composerTitle: "Adaugă pe această pagină", ask: "Descrie o vizualizare sau un instrument…", send: "Trimite", thinking: "Lucrez la asta…", rejected: "Aplicația a respins propunerea",
    cancel: "Anulează", confirm: "Confirmă", by: "de", which: "La care te-ai referit?", noMatch: "Nicio potrivire pentru", adjusted: "Ajustat după previzualizare",
    notAvailable: "Indisponibil aici", nearest: "Cea mai apropiată opțiune", close: "Închide", workspace: "partajat cu echipa", undeclared: "Acest artefact a cerut ceva nedeclarat",
    runs: "Rulează pe datele tale în acest browser; asistentul nu le vede.", empty: "Niciun rând pentru această selecție.", waiting: "Se așteaptă contextul paginii",
    conflict: "Altcineva a modificat acest artefact, așa că versiunea ta nu a fost salvată. Este încă afișată aici; închide și redeschide pentru a porni de la versiunea lor.",
    themeTitle: "Aspect nou", themeScope: "aspectul aplicației pentru toată echipa", previewing: "previzualizare", themeApplied: "Tema a fost aplicată",
    automation: "Automatizare", automationSaved: "Automatizare salvată", matchesToday: "Se potrivesc azi", firstRun: "Prima rulare le raportează", runsOnServer: "Rulează pe serverul aplicației, programat, în numele tău",
    noMatchesToday: "Nimic nu se potrivește azi, așa că prima rulare nu ar trimite nimic.",
  },
} as const;

export type StringKey = keyof (typeof STRINGS)["en"];

export function t(locale: string, key: StringKey): string {
  return (STRINGS as Record<string, Record<StringKey, string>>)[locale]?.[key] ?? STRINGS.en[key];
}
