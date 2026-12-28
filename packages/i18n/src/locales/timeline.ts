const en = {
  title: 'Timeline',
  subtitle:
    'Dated tasks and active milestone targets in one ascending chronological list, with same-project prerequisites shown for the tasks on this page. This view is read only and never changes task state.',
  previous: 'Previous month',
  next: 'Next month',
  today: 'This month',
  range: '{{from}} – {{to}}',
  lifecycleFilter: 'Lifecycle',
  lifecycleAll: 'All tasks',
  savedView: 'Saved view',
  savedViewAll: 'No saved view',
  unsupportedView:
    'This saved view uses filters the timeline cannot apply, so none of its filters are applied.',
  loading: 'Loading timeline…',
  empty: 'Nothing is dated in this range.',
  error: 'The timeline could not be loaded.',
  retry: 'Retry',
  showMore: 'Load more',
  truncated: 'More entries exist beyond this page.',
  undated:
    'Some in-scope tasks have no due date and are not shown on the timeline.',
  dependenciesIncomplete:
    'The dependency hint may be incomplete: some prerequisites were clipped or are not on this page.',
  unknownTask: 'Untitled task',
  openTask: 'Open task',
  openMilestone: 'Open milestone',
  taskEntry: '{{title}} (task #{{number}})',
  after: 'After: ',
};

const de = {
  title: 'Zeitleiste',
  subtitle:
    'Datierte Aufgaben und aktive Meilenstein-Ziele in einer aufsteigenden chronologischen Liste, mit gleichprojektigen Vorgaben für die Aufgaben auf dieser Seite. Diese Ansicht ist schreibgeschützt und verändert niemals den Aufgabenstatus.',
  previous: 'Vorheriger Monat',
  next: 'Nächster Monat',
  today: 'Dieser Monat',
  range: '{{from}} – {{to}}',
  lifecycleFilter: 'Lebenszyklus',
  lifecycleAll: 'Alle Aufgaben',
  savedView: 'Gespeicherte Ansicht',
  savedViewAll: 'Keine gespeicherte Ansicht',
  unsupportedView:
    'Diese gespeicherte Ansicht verwendet Filter, die die Zeitleiste nicht anwenden kann, daher werden keine ihrer Filter angewendet.',
  loading: 'Zeitleiste wird geladen…',
  empty: 'In diesem Zeitraum ist nichts datiert.',
  error: 'Die Zeitleiste konnte nicht geladen werden.',
  retry: 'Erneut versuchen',
  showMore: 'Mehr laden',
  truncated: 'Weitere Einträge liegen über diese Seite hinaus.',
  undated:
    'Einige Aufgaben im Geltungsbereich haben kein Fälligkeitsdatum und werden auf der Zeitleiste nicht angezeigt.',
  dependenciesIncomplete:
    'Der Hinweis zu Abhängigkeiten ist möglicherweise unvollständig, weil einige Vorgaben abgeschnitten wurden oder nicht auf dieser Seite liegen.',
  unknownTask: 'Unbenannte Aufgabe',
  openTask: 'Aufgabe öffnen',
  openMilestone: 'Meilenstein öffnen',
  taskEntry: '{{title}} (Aufgabe #{{number}})',
  after: 'Nach: ',
};

const es = {
  title: 'Línea de tiempo',
  subtitle:
    'Tareas con fecha y objetivos de hitos activos en una lista cronológica ascendente, con los requisitos del mismo proyecto de las tareas de esta página. Esta vista es de solo lectura y nunca cambia el estado de las tareas.',
  previous: 'Mes anterior',
  next: 'Mes siguiente',
  today: 'Este mes',
  range: '{{from}} – {{to}}',
  lifecycleFilter: 'Ciclo de vida',
  lifecycleAll: 'Todas las tareas',
  savedView: 'Vista guardada',
  savedViewAll: 'Sin vista guardada',
  unsupportedView:
    'Esta vista guardada usa filtros que la línea de tiempo no puede aplicar, así que no se aplica ninguno de sus filtros.',
  loading: 'Cargando la línea de tiempo…',
  empty: 'No hay nada con fecha en este intervalo.',
  error: 'No se pudo cargar la línea de tiempo.',
  retry: 'Reintentar',
  showMore: 'Cargar más',
  truncated: 'Hay más entradas fuera de esta página.',
  undated:
    'Algunas tareas del ámbito no tienen fecha de vencimiento y no se muestran en la línea de tiempo.',
  dependenciesIncomplete:
    'La indicación de dependencias puede estar incompleta: algunos requisitos se recortaron o no están en esta página.',
  unknownTask: 'Tarea sin título',
  openTask: 'Abrir tarea',
  openMilestone: 'Abrir hito',
  taskEntry: '{{title}} (tarea n.º {{number}})',
  after: 'Después de: ',
};

const fr = {
  title: 'Chronologie',
  subtitle:
    'Tâches datées et objectifs des jalons actifs dans une liste chronologique ascendante, avec les prérequis du même projet pour les tâches de cette page. Cette vue est en lecture seule et ne modifie jamais l’état des tâches.',
  previous: 'Mois précédent',
  next: 'Mois suivant',
  today: 'Ce mois-ci',
  range: '{{from}} – {{to}}',
  lifecycleFilter: 'Cycle de vie',
  lifecycleAll: 'Toutes les tâches',
  savedView: 'Vue enregistrée',
  savedViewAll: 'Aucune vue enregistrée',
  unsupportedView:
    'Cette vue enregistrée utilise des filtres que la chronologie ne peut pas appliquer, donc aucun de ses filtres n’est appliqué.',
  loading: 'Chargement de la chronologie…',
  empty: 'Rien de daté sur cette période.',
  error: 'La chronologie n’a pas pu être chargée.',
  retry: 'Réessayer',
  showMore: 'Charger plus',
  truncated: 'D’autres entrées existent au-delà de cette page.',
  undated:
    'Certaines tâches du périmètre n’ont pas de date d’échéance et ne figurent pas dans la chronologie.',
  dependenciesIncomplete:
    'L’indication des dépendances peut être incomplète : certains prérequis ont été tronqués ou ne sont pas sur cette page.',
  unknownTask: 'Tâche sans titre',
  openTask: 'Ouvrir la tâche',
  openMilestone: 'Ouvrir le jalon',
  taskEntry: '{{title}} (tâche n° {{number}})',
  after: 'Après : ',
};

export const timeline = { en, de, es, fr };
