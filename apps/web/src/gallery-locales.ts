// Dev/test-only gallery labels. This module is compiled only into the
// gallery entry; it is not imported by the production app or the packaged
// i18n catalogue.
export const galleryLocales = {
  en: {
    title: 'UI state gallery',
    subtitle:
      'Development and test fixture. Synthetic data only; no workspace records are read or written.',
    fixtureNote:
      'This page is excluded from the production build, route and navigation.',
    loading: 'Loading',
    empty: 'Empty',
    error: 'Error',
    conflict: 'Stale version conflict',
    retry: 'Queued and retrying',
    success: 'Success',
    retryAgain: 'Retry again',
    conflictResolved: 'Conflict resolved.',
    conflictKept: 'Local edit kept.',
  },
  de: {
    title: 'UI-Zustandsgalerie',
    subtitle:
      'Entwicklungs- und Testfixtur. Nur synthetische Daten; es werden keine Workspace-Datensätze gelesen oder geschrieben.',
    fixtureNote:
      'Diese Seite ist aus dem Produktions-Build, der Route und der Navigation ausgenommen.',
    loading: 'Lädt',
    empty: 'Leer',
    error: 'Fehler',
    conflict: 'Konflikt durch veraltete Version',
    retry: 'In Warteschlange und Wiederholung',
    success: 'Erfolg',
    retryAgain: 'Erneut wiederholen',
    conflictResolved: 'Konflikt gelöst.',
    conflictKept: 'Lokale Änderung beibehalten.',
  },
  es: {
    title: 'Galería de estados de la interfaz',
    subtitle:
      'Accesorio de desarrollo y pruebas. Solo datos sintéticos; no se leen ni se escriben registros del espacio de trabajo.',
    fixtureNote:
      'Esta página está excluida de la compilación de producción, la ruta y la navegación.',
    loading: 'Cargando',
    empty: 'Vacío',
    error: 'Error',
    conflict: 'Conflicto por versión obsoleta',
    retry: 'En cola y reintentando',
    success: 'Correcto',
    retryAgain: 'Reintentar de nuevo',
    conflictResolved: 'Conflicto resuelto.',
    conflictKept: 'Cambio local conservado.',
  },
  fr: {
    title: "Galerie des états de l'interface",
    subtitle:
      "Accessoire de développement et de test. Données synthétiques uniquement ; aucun enregistrement d'espace de travail n'est lu ni écrit.",
    fixtureNote:
      'Cette page est exclue de la compilation de production, de la route et de la navigation.',
    loading: 'Chargement',
    empty: 'Vide',
    error: 'Erreur',
    conflict: 'Conflit de version obsolète',
    retry: 'En file et réessai',
    success: 'Succès',
    retryAgain: 'Réessayer à nouveau',
    conflictResolved: 'Conflit résolu.',
    conflictKept: 'Modification locale conservée.',
  },
} as const;
