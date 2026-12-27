const en = {
  title: 'Reusable templates',
  subtitle:
    'Portable plans for this project. Templates never create work until you explicitly apply them.',
  loading: 'Loading templates…',
  empty: 'No reusable templates in this project.',
  loadMore: 'Load more templates',
  captureProject: 'Capture project plan',
  captureProjectTitle: 'Capture the current project plan',
  captureProjectHint:
    'Only planned task content, hierarchy, dependencies, labels and project planning fields are captured. Active runtime state, grants and execution data are not copied.',
  name: 'Template name',
  nameHint: 'Shown in this project’s template list.',
  description: 'Description',
  descriptionHint: 'Optional context for people choosing this template.',
  submitCapture: 'Capture template',
  cancel: 'Cancel',
  close: 'Close',
  importTitle: 'Import a portable template',
  importHint:
    'Import an arkebraid.template v1 document. Review the preview before it becomes an inert template.',
  importFile: 'Choose JSON document',
  importPreview: 'Imported document preview',
  importSubmit: 'Import template',
  importInvalid: 'That file is not a valid arkebraid.template v1 document.',
  importWarning:
    'Imported text is authored content. Review it before sharing or applying it.',
  export: 'Export standalone JSON',
  exportHint:
    'Downloads the immutable portable document, not a database backup.',
  apply: 'Apply template',
  applyTitle: 'Apply this template',
  applyTask: 'Create the planned tasks in this project',
  applyProject:
    'Create a wholly new project from the planned fields (workspace owner only)',
  applyConsequenceTask:
    'Open, unassigned tasks will be created here. External edges become warnings only and create no links.',
  applyConsequenceProject:
    'A new project will be created with its planning fields and labels. Grants, review, reminder and repository settings are not copied.',
  applyConfirm: 'Confirm apply',
  applying: 'Applying template…',
  applySuccessTask: 'Created {{count}} task(s) from the template.',
  applySuccessProject: 'Created project {{name}} from the template.',
  openTask: 'Open created task',
  openProject: 'Open created project',
  archive: 'Archive template',
  restore: 'Restore template',
  archiving: 'Saving…',
  archiveConfirm:
    'Archive this template? Applying it is not possible while archived.',
  restoreConfirm: 'Restore this archived template?',
  archiveSuccess: 'Template archived.',
  restoreSuccess: 'Template restored.',
  edit: 'Edit metadata',
  editTitle: 'Edit template metadata',
  save: 'Save metadata',
  saving: 'Saving…',
  metadataSuccess: 'Template metadata updated.',
  importSuccess: 'Template imported.',
  stale: 'This template changed elsewhere. Reload it and try again.',
  version: 'Version {{version}}',
  state: 'State',
  stateActive: 'Active',
  stateArchived: 'Archived',
  showArchived: 'Show archived',
  showActive: 'Active only',
  kindTask: 'Task template',
  kindProject: 'Project template',
  pullIntent: 'Pull allowed',
  directionPrerequisite: 'prerequisite',
  directionDependent: 'dependent',
  hierarchy: 'Planned hierarchy',
  dependencies: 'Planned dependencies',
  dependencyEdge: '{{prerequisite}} must finish before {{dependent}}',
  externalEdges: 'External edges (warning only)',
  externalEdge:
    '{{node}} has an external {{direction}} edge. No outside work is linked.',
  labels: 'Labels',
  labelRecreate: 'A project clone recreates these project-local labels.',
  labelMapHint:
    'A task apply maps these to existing same-project labels; unmapped labels are reported.',
  noLabels: 'No labels in this plan.',
  labelMapped: 'Will map to existing label',
  labelUnmapped: 'Will be reported as unmapped',
  externalWarning:
    'External edges are shown for review. Applying never creates links, blockers or outside identities.',
  unmappedWarning:
    'Task templates map only same-project labels. Unmapped labels are reported after apply.',
  taskCreate: 'Capture task subtree',
  taskCreateTitle: 'Capture this task subtree',
  taskCreateHint:
    'Captures the selected task and its descendants as a portable template. Active claims and execution data are not copied.',
  taskCaptured:
    'Template captured. You can manage it in the project templates.',
  openTemplates: 'Open project templates',
  cloneOnlyOwner:
    'Only a workspace owner can clone a project template into a new project.',
  readOnly: 'Your access is read-only, so template changes are disabled.',
  warnings: 'Warnings',
  relatedProject: 'Created project',
};

const de = {
  title: 'Wiederverwendbare Vorlagen',
  subtitle:
    'Portable Pläne für dieses Projekt. Vorlagen erzeugen erst dann Arbeit, wenn du sie ausdrücklich anwendest.',
  loading: 'Vorlagen werden geladen…',
  empty: 'In diesem Projekt gibt es keine wiederverwendbaren Vorlagen.',
  loadMore: 'Weitere Vorlagen laden',
  captureProject: 'Projektplan erfassen',
  captureProjectTitle: 'Aktuellen Projektplan erfassen',
  captureProjectHint:
    'Erfasst nur geplante Aufgabeninhalte, Hierarchie, Abhängigkeiten, Labels und Planungsfelder. Aktiver Laufzeitstatus, Berechtigungen und Ausführungsdaten werden nicht kopiert.',
  name: 'Vorlagenname',
  nameHint: 'Erscheint in der Vorlagenliste dieses Projekts.',
  description: 'Beschreibung',
  descriptionHint: 'Optionale Einordnung für Personen, die die Vorlage wählen.',
  submitCapture: 'Vorlage erfassen',
  cancel: 'Abbrechen',
  close: 'Schließen',
  importTitle: 'Portable Vorlage importieren',
  importHint:
    'Importiere ein arkebraid.template-v1-Dokument. Prüfe die Vorschau, bevor es als passive Vorlage übernommen wird.',
  importFile: 'JSON-Dokument wählen',
  importPreview: 'Vorschau des importierten Dokuments',
  importSubmit: 'Vorlage importieren',
  importInvalid:
    'Diese Datei ist kein gültiges arkebraid.template-v1-Dokument.',
  importWarning:
    'Importierter Text ist verfasster Inhalt. Prüfe ihn, bevor du ihn teilst oder anwendest.',
  export: 'Eigenständiges JSON exportieren',
  exportHint:
    'Lädt das unveränderliche portable Dokument herunter, keine Datenbanksicherung.',
  apply: 'Vorlage anwenden',
  applyTitle: 'Diese Vorlage anwenden',
  applyTask: 'Geplante Aufgaben in diesem Projekt erzeugen',
  applyProject:
    'Neues Projekt aus den geplanten Feldern erzeugen (nur Workspace-Owner)',
  applyConsequenceTask:
    'Offene, nicht zugewiesene Aufgaben werden hier erzeugt. Externe Kanten bleiben Warnungen und erzeugen keine Verknüpfungen.',
  applyConsequenceProject:
    'Ein neues Projekt wird mit Planungsfeldern und Labels erzeugt. Berechtigungen, Review-, Erinnerungs- und Repository-Einstellungen werden nicht kopiert.',
  applyConfirm: 'Anwendung bestätigen',
  applying: 'Vorlage wird angewendet…',
  applySuccessTask: '{{count}} Aufgabe(n) aus der Vorlage erzeugt.',
  applySuccessProject: 'Projekt {{name}} aus der Vorlage erzeugt.',
  openTask: 'Erzeugte Aufgabe öffnen',
  openProject: 'Erzeugtes Projekt öffnen',
  archive: 'Vorlage archivieren',
  restore: 'Vorlage wiederherstellen',
  archiving: 'Wird gespeichert…',
  archiveConfirm:
    'Diese Vorlage archivieren? Eine Anwendung ist im archivierten Zustand nicht möglich.',
  restoreConfirm: 'Diese archivierte Vorlage wiederherstellen?',
  archiveSuccess: 'Vorlage archiviert.',
  restoreSuccess: 'Vorlage wiederhergestellt.',
  edit: 'Metadaten bearbeiten',
  editTitle: 'Vorlagen-Metadaten bearbeiten',
  save: 'Metadaten speichern',
  saving: 'Wird gespeichert…',
  metadataSuccess: 'Vorlagen-Metadaten aktualisiert.',
  importSuccess: 'Vorlage importiert.',
  stale:
    'Diese Vorlage wurde anderweitig geändert. Lade sie neu und versuche es erneut.',
  version: 'Version {{version}}',
  state: 'Status',
  stateActive: 'Aktiv',
  stateArchived: 'Archiviert',
  showArchived: 'Archivierte zeigen',
  showActive: 'Nur aktive',
  kindTask: 'Aufgabenvorlage',
  kindProject: 'Projektvorlage',
  pullIntent: 'Pull erlaubt',
  directionPrerequisite: 'Voraussetzung',
  directionDependent: 'abhängig',
  hierarchy: 'Geplante Hierarchie',
  dependencies: 'Geplante Abhängigkeiten',
  dependencyEdge: '{{prerequisite}} muss vor {{dependent}} abgeschlossen sein',
  externalEdges: 'Externe Kanten (nur Warnung)',
  externalEdge:
    '{{node}} hat eine externe {{direction}}-Kante. Es wird keine externe Arbeit verknüpft.',
  labels: 'Labels',
  labelRecreate: 'Ein Projekt-Klon erzeugt diese projektlokalen Labels neu.',
  labelMapHint:
    'Eine Aufgabenanwendung ordnet sie vorhandenen Labels desselben Projekts zu; nicht zugeordnete werden gemeldet.',
  noLabels: 'Keine Labels in diesem Plan.',
  labelMapped: 'Wird vorhandenem Label zugeordnet',
  labelUnmapped: 'Wird als nicht zugeordnet gemeldet',
  externalWarning:
    'Externe Kanten dienen der Prüfung. Beim Anwenden entstehen keine Verknüpfungen, Blocker oder externen Identitäten.',
  unmappedWarning:
    'Aufgabenvorlagen ordnen nur Labels desselben Projekts zu. Nicht zugeordnete Labels werden nach dem Anwenden gemeldet.',
  taskCreate: 'Aufgaben-Teilbaum erfassen',
  taskCreateTitle: 'Diesen Aufgaben-Teilbaum erfassen',
  taskCreateHint:
    'Erfasst die ausgewählte Aufgabe und ihre Nachfolger als portable Vorlage. Aktive Claims und Ausführungsdaten werden nicht kopiert.',
  taskCaptured:
    'Vorlage erfasst. Du kannst sie unter den Projektvorlagen verwalten.',
  openTemplates: 'Projektvorlagen öffnen',
  cloneOnlyOwner:
    'Nur ein Workspace-Owner kann eine Projektvorlage in ein neues Projekt klonen.',
  readOnly:
    'Dein Zugriff ist schreibgeschützt, daher sind Vorlagenänderungen deaktiviert.',
  warnings: 'Warnungen',
  relatedProject: 'Erzeugtes Projekt',
};

const es = {
  title: 'Plantillas reutilizables',
  subtitle:
    'Planes portables para este proyecto. Las plantillas no crean trabajo hasta que las aplicas explícitamente.',
  loading: 'Cargando plantillas…',
  empty: 'No hay plantillas reutilizables en este proyecto.',
  loadMore: 'Cargar más plantillas',
  captureProject: 'Capturar plan del proyecto',
  captureProjectTitle: 'Capturar el plan actual del proyecto',
  captureProjectHint:
    'Solo se capturan contenido de tareas planificado, jerarquía, dependencias, etiquetas y campos de planificación. No se copian estado de ejecución, permisos ni datos de ejecución.',
  name: 'Nombre de la plantilla',
  nameHint: 'Se muestra en la lista de plantillas de este proyecto.',
  description: 'Descripción',
  descriptionHint: 'Contexto opcional para quienes elijan esta plantilla.',
  submitCapture: 'Capturar plantilla',
  cancel: 'Cancelar',
  close: 'Cerrar',
  importTitle: 'Importar una plantilla portátil',
  importHint:
    'Importa un documento arkebraid.template v1. Revisa la vista previa antes de convertirlo en una plantilla inerte.',
  importFile: 'Elegir documento JSON',
  importPreview: 'Vista previa del documento importado',
  importSubmit: 'Importar plantilla',
  importInvalid: 'Ese archivo no es un documento arkebraid.template v1 válido.',
  importWarning:
    'El texto importado es contenido redactado. Revísalo antes de compartirlo o aplicarlo.',
  export: 'Exportar JSON independiente',
  exportHint:
    'Descarga el documento portátil inmutable, no una copia de seguridad de la base de datos.',
  apply: 'Aplicar plantilla',
  applyTitle: 'Aplicar esta plantilla',
  applyTask: 'Crear las tareas planificadas en este proyecto',
  applyProject:
    'Crear un proyecto nuevo con los campos planificados (solo propietario del espacio)',
  applyConsequenceTask:
    'Se crearán tareas abiertas y sin asignar aquí. Los bordes externos solo generan advertencias y no crean vínculos.',
  applyConsequenceProject:
    'Se creará un proyecto nuevo con sus campos de planificación y etiquetas. No se copian permisos, revisión, recordatorios ni repositorios.',
  applyConfirm: 'Confirmar aplicación',
  applying: 'Aplicando plantilla…',
  applySuccessTask: 'Se crearon {{count}} tarea(s) desde la plantilla.',
  applySuccessProject: 'Se creó el proyecto {{name}} desde la plantilla.',
  openTask: 'Abrir tarea creada',
  openProject: 'Abrir proyecto creado',
  archive: 'Archivar plantilla',
  restore: 'Restaurar plantilla',
  archiving: 'Guardando…',
  archiveConfirm:
    '¿Archivar esta plantilla? No se podrá aplicar mientras esté archivada.',
  restoreConfirm: '¿Restaurar esta plantilla archivada?',
  archiveSuccess: 'Plantilla archivada.',
  restoreSuccess: 'Plantilla restaurada.',
  edit: 'Editar metadatos',
  editTitle: 'Editar metadatos de la plantilla',
  save: 'Guardar metadatos',
  saving: 'Guardando…',
  metadataSuccess: 'Metadatos de la plantilla actualizados.',
  importSuccess: 'Plantilla importada.',
  stale: 'Esta plantilla cambió en otro lugar. Recárgala e inténtalo de nuevo.',
  version: 'Versión {{version}}',
  state: 'Estado',
  stateActive: 'Activa',
  stateArchived: 'Archivada',
  showArchived: 'Mostrar archivadas',
  showActive: 'Solo activas',
  kindTask: 'Plantilla de tarea',
  kindProject: 'Plantilla de proyecto',
  pullIntent: 'Pull permitido',
  directionPrerequisite: 'prerequisito',
  directionDependent: 'dependiente',
  hierarchy: 'Jerarquía planificada',
  dependencies: 'Dependencias planificadas',
  dependencyEdge: '{{prerequisite}} debe terminar antes de {{dependent}}',
  externalEdges: 'Bordes externos (solo advertencia)',
  externalEdge:
    '{{node}} tiene un borde externo de {{direction}}. No se vincula trabajo externo.',
  labels: 'Etiquetas',
  labelRecreate: 'Un clon de proyecto recrea estas etiquetas locales.',
  labelMapHint:
    'Una aplicación de tarea las asigna a etiquetas existentes del mismo proyecto; las no asignadas se informan.',
  noLabels: 'No hay etiquetas en este plan.',
  labelMapped: 'Se asignará a una etiqueta existente',
  labelUnmapped: 'Se informará como no asignada',
  externalWarning:
    'Los bordes externos son para revisión. Al aplicar no se crean vínculos, bloqueos ni identidades externas.',
  unmappedWarning:
    'Las plantillas de tarea solo asignan etiquetas del mismo proyecto. Las no asignadas se informan tras aplicar.',
  taskCreate: 'Capturar subárbol de tarea',
  taskCreateTitle: 'Capturar este subárbol de tarea',
  taskCreateHint:
    'Captura la tarea seleccionada y sus descendientes como plantilla portátil. No se copian reclamaciones activas ni datos de ejecución.',
  taskCaptured:
    'Plantilla capturada. Puedes gestionarla en las plantillas del proyecto.',
  openTemplates: 'Abrir plantillas del proyecto',
  cloneOnlyOwner:
    'Solo un propietario del espacio puede clonar una plantilla de proyecto en uno nuevo.',
  readOnly:
    'Tu acceso es de solo lectura, así que los cambios de plantillas están desactivados.',
  warnings: 'Advertencias',
  relatedProject: 'Proyecto creado',
};

const fr = {
  title: 'Modèles réutilisables',
  subtitle:
    'Plans portables pour ce projet. Les modèles ne créent du travail que lorsque vous les appliquez explicitement.',
  loading: 'Chargement des modèles…',
  empty: 'Aucun modèle réutilisable dans ce projet.',
  loadMore: 'Charger plus de modèles',
  captureProject: 'Capturer le plan du projet',
  captureProjectTitle: 'Capturer le plan actuel du projet',
  captureProjectHint:
    'Seuls le contenu des tâches planifiées, la hiérarchie, les dépendances, les libellés et les champs de planification sont capturés. L’état d’exécution, les autorisations et les données d’exécution ne sont pas copiés.',
  name: 'Nom du modèle',
  nameHint: 'Affiché dans la liste des modèles de ce projet.',
  description: 'Description',
  descriptionHint: 'Contexte facultatif pour ceux qui choisissent ce modèle.',
  submitCapture: 'Capturer le modèle',
  cancel: 'Annuler',
  close: 'Fermer',
  importTitle: 'Importer un modèle portable',
  importHint:
    'Importez un document arkebraid.template v1. Vérifiez l’aperçu avant de l’enregistrer comme modèle inerte.',
  importFile: 'Choisir un document JSON',
  importPreview: 'Aperçu du document importé',
  importSubmit: 'Importer le modèle',
  importInvalid:
    'Ce fichier n’est pas un document arkebraid.template v1 valide.',
  importWarning:
    'Le texte importé est un contenu rédigé. Vérifiez-le avant de le partager ou de l’appliquer.',
  export: 'Exporter le JSON autonome',
  exportHint:
    'Télécharge le document portable immuable, pas une sauvegarde de base de données.',
  apply: 'Appliquer le modèle',
  applyTitle: 'Appliquer ce modèle',
  applyTask: 'Créer les tâches planifiées dans ce projet',
  applyProject:
    'Créer un projet entièrement nouveau à partir des champs planifiés (propriétaire de l’espace uniquement)',
  applyConsequenceTask:
    'Des tâches ouvertes et non assignées seront créées ici. Les arêtes externes restent des avertissements et ne créent aucun lien.',
  applyConsequenceProject:
    'Un nouveau projet sera créé avec ses champs de planification et ses libellés. Les autorisations, révisions, rappels et dépôts ne sont pas copiés.',
  applyConfirm: 'Confirmer l’application',
  applying: 'Application du modèle…',
  applySuccessTask: '{{count}} tâche(s) créée(s) depuis le modèle.',
  applySuccessProject: 'Projet {{name}} créé depuis le modèle.',
  openTask: 'Ouvrir la tâche créée',
  openProject: 'Ouvrir le projet créé',
  archive: 'Archiver le modèle',
  restore: 'Restaurer le modèle',
  archiving: 'Enregistrement…',
  archiveConfirm:
    'Archiver ce modèle ? Son application sera impossible tant qu’il est archivé.',
  restoreConfirm: 'Restaurer ce modèle archivé ?',
  archiveSuccess: 'Modèle archivé.',
  restoreSuccess: 'Modèle restauré.',
  edit: 'Modifier les métadonnées',
  editTitle: 'Modifier les métadonnées du modèle',
  save: 'Enregistrer les métadonnées',
  saving: 'Enregistrement…',
  metadataSuccess: 'Métadonnées du modèle mises à jour.',
  importSuccess: 'Modèle importé.',
  stale: 'Ce modèle a changé ailleurs. Rechargez-le et réessayez.',
  version: 'Version {{version}}',
  state: 'État',
  stateActive: 'Actif',
  stateArchived: 'Archivé',
  showArchived: 'Afficher les archivés',
  showActive: 'Actifs uniquement',
  kindTask: 'Modèle de tâche',
  kindProject: 'Modèle de projet',
  pullIntent: 'Pull autorisé',
  directionPrerequisite: 'prerequisite',
  directionDependent: 'dépendant',
  hierarchy: 'Hiérarchie planifiée',
  dependencies: 'Dépendances planifiées',
  dependencyEdge: '{{prerequisite}} doit finir avant {{dependent}}',
  externalEdges: 'Arêtes externes (avertissement uniquement)',
  externalEdge:
    '{{node}} a une arête externe {{direction}}. Aucun travail externe n’est lié.',
  labels: 'Libellés',
  labelRecreate: 'Un clon de projet recrée ces libellés locaux.',
  labelMapHint:
    'Une application de tâche les associe aux libellés existants du même projet ; les non associés sont signalés.',
  noLabels: 'Aucun libellé dans ce plan.',
  labelMapped: 'Sera associé à un libellé existant',
  labelUnmapped: 'Sera signalé comme non associé',
  externalWarning:
    'Les arêtes externes servent à la revue. L’application ne crée ni lien, ni blocage, ni identité externe.',
  unmappedWarning:
    'Les modèles de tâche n’associent que les libellés du même projet. Les libellés non associés sont signalés après application.',
  taskCreate: 'Capturer le sous-arbre de tâche',
  taskCreateTitle: 'Capturer ce sous-arbre de tâche',
  taskCreateHint:
    'Capture la tâche sélectionnée et ses descendants comme modèle portable. Les revendications actives et les données d’exécution ne sont pas copiées.',
  taskCaptured:
    'Modèle capturé. Vous pouvez le gérer dans les modèles du projet.',
  openTemplates: 'Ouvrir les modèles du projet',
  cloneOnlyOwner:
    'Seul un propriétaire de l’espace peut cloner un modèle de projet dans un nouveau projet.',
  readOnly:
    'Votre accès est en lecture seule, les modifications de modèles sont donc désactivées.',
  warnings: 'Avertissements',
  relatedProject: 'Projet créé',
};

export const templates = { en, de, es, fr } as const;
