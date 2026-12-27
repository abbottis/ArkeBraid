export const notifications = {
  en: {
    title: 'Inbox',
    pageTitle: 'Inbox · ArkeBraid',
    filter: 'Show notifications',
    all: 'All',
    unread: 'Unread',
    unreadItem: 'Unread',
    read: 'Read',
    markRead: 'Mark as read',
    marking: 'Marking as read…',
    marked: 'Notification marked as read.',
    empty: 'No notifications yet.',
    emptyUnread: 'No unread notifications.',
    loadMore: 'Load more notifications',
    question_created: 'A question was addressed to you',
    question_reopened: 'A question addressed to you was reopened',
    question_reassigned: 'A question was reassigned to you',
    question_answered: 'Your question received an answer',
    task_assigned: 'A task was assigned to you',
    task_review_requested: 'A task is waiting for your review',
    task_review_decided: 'Your submitted task was reviewed',
    task_due_reminder: 'A task you are assigned is due',
    question_unanswered_reminder:
      'A question addressed to you is still unanswered',
    task_review_pending_reminder: 'A task is still waiting for your review',
    task_progress_stale_reminder:
      'Work you maintain has had no progress for seven days',
    email_subject: '[ArkeBraid] {{title}}',
    email_summary_question_created:
      '{{actorName}} addressed a question to you in {{projectName}}.',
    email_summary_question_reopened:
      '{{actorName}} reopened a question assigned to you in {{projectName}}.',
    email_summary_question_reassigned:
      '{{actorName}} assigned a question to you in {{projectName}}.',
    email_summary_question_answered:
      '{{actorName}} answered your question in {{projectName}}.',
    email_summary_task_assigned:
      '{{actorName}} assigned a task to you in {{projectName}}.',
    email_summary_task_review_requested:
      '{{actorName}} submitted a task for review in {{projectName}}.',
    email_summary_task_review_decided:
      '{{actorName}} decided on your submitted task in {{projectName}}.',
    email_summary_task_due_reminder:
      'A task assigned to you in {{projectName}} is due.',
    email_summary_question_unanswered_reminder:
      'A question addressed to you in {{projectName}} is still unanswered.',
    email_summary_task_review_pending_reminder:
      'A task in {{projectName}} is still waiting for your review.',
    email_summary_task_progress_stale_reminder:
      'Work you maintain in {{projectName}} has had no progress for seven days.',
    email_project: 'Project',
    email_requester: 'From',
    email_task: 'Task',
    email_link: 'Open this notification in ArkeBraid',
    email_security:
      'This automated message was sent to your verified ArkeBraid email address. Do not reply; replies are not monitored.',
    telegram_summary_question_created:
      '{{actorName}} addressed a question to you in {{projectName}}.',
    telegram_summary_question_reopened:
      '{{actorName}} reopened a question assigned to you in {{projectName}}.',
    telegram_summary_question_reassigned:
      '{{actorName}} assigned a question to you in {{projectName}}.',
    telegram_summary_question_answered:
      '{{actorName}} answered your question in {{projectName}}.',
    telegram_summary_task_assigned:
      '{{actorName}} assigned a task to you in {{projectName}}.',
    telegram_summary_task_review_requested:
      '{{actorName}} submitted a task for review in {{projectName}}.',
    telegram_summary_task_review_decided:
      '{{actorName}} decided on your submitted task in {{projectName}}.',
    telegram_summary_task_due_reminder:
      'A task assigned to you in {{projectName}} is due.',
    telegram_summary_question_unanswered_reminder:
      'A question addressed to you in {{projectName}} is still unanswered.',
    telegram_summary_task_review_pending_reminder:
      'A task in {{projectName}} is still waiting for your review.',
    telegram_summary_task_progress_stale_reminder:
      'Work you maintain in {{projectName}} has had no progress for seven days.',
    telegram_task: 'Task',
    telegram_link: 'Open this notification in ArkeBraid',
    telegram_security:
      'Automated ArkeBraid message · verified destination · do not reply',
    settingsTitle: 'Notification channels',
    settingsDescription:
      'Choose which verified channels can send you notifications.',
    verified: 'Destination verified',
    unverified: 'No verified destination',
    email: 'Email',
    telegram: 'Telegram',
    allow_email: 'Allow email notifications',
    allow_telegram: 'Allow Telegram notifications',
    reminderSettingsTitle: 'Work reminders',
    reminderSettingsDescription:
      'Get one automatic reminder per local day for work that needs attention. Every category is off until you turn it on, and reminders only use your verified channels.',
    reminder_due_tasks: 'Tasks due',
    reminder_due_tasks_help: 'A task assigned to you reaches its due date.',
    reminder_unanswered_questions: 'Unanswered questions',
    reminder_unanswered_questions_help:
      'A question addressed to you stays open.',
    reminder_review_pending: 'Reviews waiting',
    reminder_review_pending_help: 'A submitted task waits for your review.',
    reminder_stale_progress: 'Stalled work',
    reminder_stale_progress_help:
      'Work you maintain has no progress for seven days.',
    reminderAllowNamed: 'Allow {{category}} reminders',
    reminderSaving: 'Saving reminder preferences…',
    reminderSaved: 'Reminder preferences saved.',
    reminderConflict:
      'These reminder preferences changed elsewhere. Review the latest settings before making another change.',
    reminderSystem: 'Automatic reminder',
    reminderSourceTask: 'Task',
    reminderSourceQuestion: 'Question',
    settingsConflict:
      'These preferences changed elsewhere. Review the latest settings before making another change.',
    saving: 'Saving notification preferences…',
    saved: 'Notification preferences saved.',
    deliveryTitle: 'Notification deliveries',
    deliveryDescription:
      'Review the delivery state of your notifications. Retry a failed delivery only while its verified destination still exists.',
    filterLabel: 'Filter deliveries',
    stateAll: 'All states',
    statePending: 'Pending',
    stateProcessing: 'Processing',
    stateSent: 'Sent',
    stateFailed: 'Failed',
    stateDeadLetter: 'Dead letter',
    channel: 'Channel',
    state: 'State',
    locale: 'Locale',
    attempts: 'Attempts',
    lastError: 'Last error',
    createdAt: 'Created',
    lastAttemptAt: 'Last attempt',
    nextAttemptAt: 'Next attempt',
    retryDelivery: 'Retry delivery',
    retrying: 'Retrying…',
    retryQueued: 'Retry queued. The delivery will run again.',
    deliveryEmpty: 'No notification deliveries match this filter.',
    deliveryLoading: 'Loading notification deliveries…',
    deliveryPrivacy:
      'Notification destinations and credentials are never shown here.',
    webhooksTitle: 'Outgoing webhooks',
    webhooksDescription:
      'Deliver signed project and workspace events to opt-in HTTPS destinations with observable retries.',
    webhooksNotConfigured:
      'Webhook signing is disabled because WEBHOOK_SECRET_KEY is not configured on the server.',
    webhookName: 'Name',
    webhookUrl: 'HTTPS endpoint URL',
    webhookScope: 'Scope',
    webhookScopeWorkspace: 'All workspace projects',
    webhookEvents: 'Events',
    webhookCreate: 'Add webhook',
    webhookSecretDisclosure:
      'Signing secret (shown once — store it safely now):',
    webhookCopySecret: 'Copy secret',
    webhookCopied: 'Copied',
    webhookRotateSecret: 'Rotate secret',
    webhookPing: 'Send test ping',
    webhookEnable: 'Enable',
    webhookDisable: 'Pause',
    webhookDelete: 'Delete',
    webhookEmpty: 'No outgoing webhooks configured.',
    webhookDeliveriesTitle: 'Webhook deliveries',
    webhookDeliveryEmpty: 'No webhook deliveries match this filter.',
    webhookHttpStatus: 'HTTP {{status}}',
    webhookPingQueued: 'Test ping queued.',
    verifyHeading: 'Verify destination',
    verifyDestinationPlaceholderEmail: 'you@example.com',
    verifyDestinationPlaceholderTelegram: '@your-username',
    verifyStart: 'Start verification',
    verifyStarting: 'Starting verification…',
    verifyCodeLabel: 'Verification code',
    verifyConfirm: 'Verify',
    verifyConfirming: 'Verifying…',
    verifyPending: 'Verification pending. Check your inbox.',
    verifySuccess: 'Destination verified.',
    unbindChannel: 'Remove channel',
    unbindConfirm: 'Remove this notification channel?',
  },
  de: {
    title: 'Postfach',
    pageTitle: 'Postfach · ArkeBraid',
    filter: 'Benachrichtigungen anzeigen',
    all: 'Alle',
    unread: 'Ungelesen',
    unreadItem: 'Ungelesen',
    read: 'Gelesen',
    markRead: 'Als gelesen markieren',
    marking: 'Wird als gelesen markiert …',
    marked: 'Benachrichtigung als gelesen markiert.',
    empty: 'Noch keine Benachrichtigungen.',
    emptyUnread: 'Keine ungelesenen Benachrichtigungen.',
    loadMore: 'Weitere Benachrichtigungen laden',
    question_created: 'Eine Frage wurde an dich gerichtet',
    question_reopened: 'Eine Frage an dich wurde wieder geöffnet',
    question_reassigned: 'Eine Frage wurde dir neu zugewiesen',
    question_answered: 'Deine Frage wurde beantwortet',
    task_assigned: 'Dir wurde eine Aufgabe zugewiesen',
    task_review_requested: 'Eine Aufgabe wartet auf deine Prüfung',
    task_review_decided: 'Deine eingereichte Aufgabe wurde geprüft',
    task_due_reminder: 'Eine dir zugewiesene Aufgabe ist fällig',
    question_unanswered_reminder:
      'Eine an dich gerichtete Frage ist noch unbeantwortet',
    task_review_pending_reminder: 'Eine Aufgabe wartet noch auf deine Prüfung',
    task_progress_stale_reminder:
      'Von dir gepflegte Arbeit hat seit sieben Tagen keine Fortschritte',
    email_subject: '[ArkeBraid] {{title}}',
    email_summary_question_created:
      '{{actorName}} hat eine Frage an dich in {{projectName}} gerichtet.',
    email_summary_question_reopened:
      '{{actorName}} hat eine dir zugewiesene Frage in {{projectName}} wieder geöffnet.',
    email_summary_question_reassigned:
      '{{actorName}} hat dir eine Frage in {{projectName}} zugewiesen.',
    email_summary_question_answered:
      '{{actorName}} hat deine Frage in {{projectName}} beantwortet.',
    email_summary_task_assigned:
      '{{actorName}} hat dir eine Aufgabe in {{projectName}} zugewiesen.',
    email_summary_task_review_requested:
      '{{actorName}} hat eine Aufgabe in {{projectName}} zur Prüfung eingereicht.',
    email_summary_task_review_decided:
      '{{actorName}} hat über deine eingereichte Aufgabe in {{projectName}} entschieden.',
    email_summary_task_due_reminder:
      'Eine dir in {{projectName}} zugewiesene Aufgabe ist fällig.',
    email_summary_question_unanswered_reminder:
      'Eine an dich in {{projectName}} gerichtete Frage ist noch unbeantwortet.',
    email_summary_task_review_pending_reminder:
      'Eine Aufgabe in {{projectName}} wartet noch auf deine Prüfung.',
    email_summary_task_progress_stale_reminder:
      'Von dir in {{projectName}} gepflegte Arbeit hat seit sieben Tagen keine Fortschritte.',
    email_project: 'Projekt',
    email_requester: 'Absender',
    email_task: 'Aufgabe',
    email_link: 'Diese Benachrichtigung in ArkeBraid öffnen',
    email_security:
      'Diese automatische Nachricht wurde an deine bestätigte ArkeBraid-E-Mail-Adresse gesendet. Antworte nicht; Antworten werden nicht gelesen.',
    telegram_summary_question_created:
      '{{actorName}} hat eine Frage an dich in {{projectName}} gerichtet.',
    telegram_summary_question_reopened:
      '{{actorName}} hat eine dir zugewiesene Frage in {{projectName}} wieder geöffnet.',
    telegram_summary_question_reassigned:
      '{{actorName}} hat dir eine Frage in {{projectName}} zugewiesen.',
    telegram_summary_question_answered:
      '{{actorName}} hat deine Frage in {{projectName}} beantwortet.',
    telegram_summary_task_assigned:
      '{{actorName}} hat dir eine Aufgabe in {{projectName}} zugewiesen.',
    telegram_summary_task_review_requested:
      '{{actorName}} hat eine Aufgabe in {{projectName}} zur Prüfung eingereicht.',
    telegram_summary_task_review_decided:
      '{{actorName}} hat über deine eingereichte Aufgabe in {{projectName}} entschieden.',
    telegram_summary_task_due_reminder:
      'Eine dir in {{projectName}} zugewiesene Aufgabe ist fällig.',
    telegram_summary_question_unanswered_reminder:
      'Eine an dich in {{projectName}} gerichtete Frage ist noch unbeantwortet.',
    telegram_summary_task_review_pending_reminder:
      'Eine Aufgabe in {{projectName}} wartet noch auf deine Prüfung.',
    telegram_summary_task_progress_stale_reminder:
      'Von dir in {{projectName}} gepflegte Arbeit hat seit sieben Tagen keine Fortschritte.',
    telegram_task: 'Aufgabe',
    telegram_link: 'Diese Benachrichtigung in ArkeBraid öffnen',
    telegram_security:
      'Automatische ArkeBraid-Nachricht · bestätigtes Empfangsziel · nicht antworten',
    settingsTitle: 'Benachrichtigungskanäle',
    settingsDescription:
      'Wähle, über welche bestätigten Kanäle du Benachrichtigungen erhältst.',
    verified: 'Empfangsziel bestätigt',
    unverified: 'Kein bestätigtes Empfangsziel',
    email: 'E-Mail',
    telegram: 'Telegram',
    allow_email: 'E-Mail-Benachrichtigungen erlauben',
    allow_telegram: 'Telegram-Benachrichtigungen erlauben',
    reminderSettingsTitle: 'Arbeitserinnerungen',
    reminderSettingsDescription:
      'Erhalte eine automatische Erinnerung pro lokalem Tag für Arbeit, die Aufmerksamkeit braucht. Jede Kategorie ist aus, bis du sie aktivierst; Erinnerungen nutzen nur deine bestätigten Kanäle.',
    reminder_due_tasks: 'Fällige Aufgaben',
    reminder_due_tasks_help:
      'Eine dir zugewiesene Aufgabe erreicht ihr Fälligkeitsdatum.',
    reminder_unanswered_questions: 'Unbeantwortete Fragen',
    reminder_unanswered_questions_help:
      'Eine an dich gerichtete Frage bleibt offen.',
    reminder_review_pending: 'Ausstehende Prüfungen',
    reminder_review_pending_help:
      'Eine eingereichte Aufgabe wartet auf deine Prüfung.',
    reminder_stale_progress: 'Stillstehende Arbeit',
    reminder_stale_progress_help:
      'Von dir gepflegte Arbeit hat sieben Tage lang keine Fortschritte.',
    reminderAllowNamed: 'Erinnerungen für {{category}} erlauben',
    reminderSaving: 'Erinnerungseinstellungen werden gespeichert …',
    reminderSaved: 'Erinnerungseinstellungen gespeichert.',
    reminderConflict:
      'Diese Erinnerungseinstellungen wurden an anderer Stelle geändert. Prüfe den aktuellen Stand, bevor du etwas änderst.',
    reminderSystem: 'Automatische Erinnerung',
    reminderSourceTask: 'Aufgabe',
    reminderSourceQuestion: 'Frage',
    settingsConflict:
      'Diese Einstellungen wurden an anderer Stelle geändert. Prüfe den aktuellen Stand, bevor du etwas änderst.',
    saving: 'Benachrichtigungseinstellungen werden gespeichert …',
    saved: 'Benachrichtigungseinstellungen gespeichert.',
    deliveryTitle: 'Benachrichtigungszustellungen',
    deliveryDescription:
      'Prüfe den Zustellstatus deiner Benachrichtigungen. Wiederhole eine fehlgeschlagene Zustellung nur, solange ihr verifiziertes Ziel noch existiert.',
    filterLabel: 'Zustellungen filtern',
    stateAll: 'Alle Zustände',
    statePending: 'Ausstehend',
    stateProcessing: 'Wird verarbeitet',
    stateSent: 'Gesendet',
    stateFailed: 'Fehlgeschlagen',
    stateDeadLetter: 'Unzustellbar',
    channel: 'Kanal',
    state: 'Zustand',
    locale: 'Sprache',
    attempts: 'Versuche',
    lastError: 'Letzter Fehler',
    createdAt: 'Erstellt',
    lastAttemptAt: 'Letzter Versuch',
    nextAttemptAt: 'Nächster Versuch',
    retryDelivery: 'Zustellung wiederholen',
    retrying: 'Wird wiederholt…',
    retryQueued: 'Wiederholung eingereiht. Die Zustellung läuft erneut.',
    deliveryEmpty: 'Keine Benachrichtigungszustellungen für diesen Filter.',
    deliveryLoading: 'Benachrichtigungszustellungen werden geladen…',
    deliveryPrivacy: 'Ziele und Zugangsdaten werden hier niemals angezeigt.',
    webhooksTitle: 'Ausgehende Webhooks',
    webhooksDescription:
      'Sende signierte Projekt- und Workspace-Ereignisse an explizit eingerichtete HTTPS-Ziele mit nachvollziehbaren Wiederholungen.',
    webhooksNotConfigured:
      'Webhook-Signierung ist deaktiviert, da WEBHOOK_SECRET_KEY auf dem Server nicht konfiguriert ist.',
    webhookName: 'Name',
    webhookUrl: 'HTTPS-Ziel-URL',
    webhookScope: 'Bereich',
    webhookScopeWorkspace: 'Alle Workspace-Projekte',
    webhookEvents: 'Ereignisse',
    webhookCreate: 'Webhook hinzufügen',
    webhookSecretDisclosure:
      'Signatur-Secret (wird nur einmal angezeigt – jetzt sicher speichern):',
    webhookCopySecret: 'Secret kopieren',
    webhookCopied: 'Kopiert',
    webhookRotateSecret: 'Secret rotieren',
    webhookPing: 'Test-Ping senden',
    webhookEnable: 'Aktivieren',
    webhookDisable: 'Pausieren',
    webhookDelete: 'Löschen',
    webhookEmpty: 'Keine ausgehenden Webhooks eingerichtet.',
    webhookDeliveriesTitle: 'Webhook-Zustellungen',
    webhookDeliveryEmpty:
      'Keine Webhook-Zustellungen entsprechen diesem Filter.',
    webhookHttpStatus: 'HTTP {{status}}',
    webhookPingQueued: 'Test-Ping eingereiht.',
    verifyHeading: 'Empfangsziel bestätigen',
    verifyDestinationPlaceholderEmail: 'du@example.com',
    verifyDestinationPlaceholderTelegram: '@dein-benutzername',
    verifyStart: 'Bestätigung starten',
    verifyStarting: 'Bestätigung wird gestartet …',
    verifyCodeLabel: 'Bestätigungscode',
    verifyConfirm: 'Bestätigen',
    verifyConfirming: 'Wird bestätigt …',
    verifyPending: 'Bestätigung ausstehend. Prüfe dein Postfach.',
    verifySuccess: 'Empfangsziel bestätigt.',
    unbindChannel: 'Kanal entfernen',
    unbindConfirm: 'Diesen Benachrichtigungskanal entfernen?',
  },
  es: {
    title: 'Bandeja de entrada',
    pageTitle: 'Bandeja de entrada · ArkeBraid',
    filter: 'Mostrar notificaciones',
    all: 'Todas',
    unread: 'Sin leer',
    unreadItem: 'Sin leer',
    read: 'Leída',
    markRead: 'Marcar como leída',
    marking: 'Marcando como leída…',
    marked: 'Notificación marcada como leída.',
    empty: 'Aún no hay notificaciones.',
    emptyUnread: 'No hay notificaciones sin leer.',
    loadMore: 'Cargar más notificaciones',
    question_created: 'Te han dirigido una pregunta',
    question_reopened: 'Se ha reabierto una pregunta dirigida a ti',
    question_reassigned: 'Te han reasignado una pregunta',
    question_answered: 'Han respondido a tu pregunta',
    task_assigned: 'Te han asignado una tarea',
    task_review_requested: 'Una tarea espera tu revisión',
    task_review_decided: 'Tu tarea enviada fue revisada',
    task_due_reminder: 'Una tarea asignada a ti vence',
    question_unanswered_reminder:
      'Una pregunta dirigida a ti sigue sin respuesta',
    task_review_pending_reminder: 'Una tarea sigue esperando tu revisión',
    task_progress_stale_reminder:
      'El trabajo que mantienes lleva siete días sin avances',
    email_subject: '[ArkeBraid] {{title}}',
    email_summary_question_created:
      '{{actorName}} te ha dirigido una pregunta en {{projectName}}.',
    email_summary_question_reopened:
      '{{actorName}} ha reabierto una pregunta asignada a ti en {{projectName}}.',
    email_summary_question_reassigned:
      '{{actorName}} te ha asignado una pregunta en {{projectName}}.',
    email_summary_question_answered:
      '{{actorName}} ha respondido a tu pregunta en {{projectName}}.',
    email_summary_task_assigned:
      '{{actorName}} te ha asignado una tarea en {{projectName}}.',
    email_summary_task_review_requested:
      '{{actorName}} ha enviado una tarea a revisión en {{projectName}}.',
    email_summary_task_review_decided:
      '{{actorName}} ha decidido sobre tu tarea enviada en {{projectName}}.',
    email_summary_task_due_reminder:
      'Una tarea asignada a ti en {{projectName}} vence.',
    email_summary_question_unanswered_reminder:
      'Una pregunta dirigida a ti en {{projectName}} sigue sin respuesta.',
    email_summary_task_review_pending_reminder:
      'Una tarea en {{projectName}} sigue esperando tu revisión.',
    email_summary_task_progress_stale_reminder:
      'El trabajo que mantienes en {{projectName}} lleva siete días sin avances.',
    email_project: 'Proyecto',
    email_requester: 'Remitente',
    email_task: 'Tarea',
    email_link: 'Abrir esta notificación en ArkeBraid',
    email_security:
      'Este mensaje automático se ha enviado a tu dirección de correo verificada de ArkeBraid. No respondas; las respuestas no se supervisan.',
    telegram_summary_question_created:
      '{{actorName}} te ha dirigido una pregunta en {{projectName}}.',
    telegram_summary_question_reopened:
      '{{actorName}} ha reabierto una pregunta asignada a ti en {{projectName}}.',
    telegram_summary_question_reassigned:
      '{{actorName}} te ha asignado una pregunta en {{projectName}}.',
    telegram_summary_question_answered:
      '{{actorName}} ha respondido a tu pregunta en {{projectName}}.',
    telegram_summary_task_assigned:
      '{{actorName}} te ha asignado una tarea en {{projectName}}.',
    telegram_summary_task_review_requested:
      '{{actorName}} ha enviado una tarea a revisión en {{projectName}}.',
    telegram_summary_task_review_decided:
      '{{actorName}} ha decidido sobre tu tarea enviada en {{projectName}}.',
    telegram_summary_task_due_reminder:
      'Una tarea asignada a ti en {{projectName}} vence.',
    telegram_summary_question_unanswered_reminder:
      'Una pregunta dirigida a ti en {{projectName}} sigue sin respuesta.',
    telegram_summary_task_review_pending_reminder:
      'Una tarea en {{projectName}} sigue esperando tu revisión.',
    telegram_summary_task_progress_stale_reminder:
      'El trabajo que mantienes en {{projectName}} lleva siete días sin avances.',
    telegram_task: 'Tarea',
    telegram_link: 'Abrir esta notificación en ArkeBraid',
    telegram_security:
      'Mensaje automático de ArkeBraid · destino verificado · no responder',
    settingsTitle: 'Canales de notificación',
    settingsDescription:
      'Elige por qué canales verificados quieres recibir notificaciones.',
    verified: 'Destino verificado',
    unverified: 'Sin destino verificado',
    email: 'Correo electrónico',
    telegram: 'Telegram',
    allow_email: 'Permitir notificaciones por correo electrónico',
    allow_telegram: 'Permitir notificaciones por Telegram',
    reminderSettingsTitle: 'Recordatorios de trabajo',
    reminderSettingsDescription:
      'Recibe un recordatorio automático por día local para el trabajo que requiere tu atención. Cada categoría está desactivada hasta que la actives, y los recordatorios solo usan tus canales verificados.',
    reminder_due_tasks: 'Tareas vencidas',
    reminder_due_tasks_help:
      'Una tarea asignada a ti alcanza su fecha de vencimiento.',
    reminder_unanswered_questions: 'Preguntas sin respuesta',
    reminder_unanswered_questions_help:
      'Una pregunta dirigida a ti sigue abierta.',
    reminder_review_pending: 'Revisiones pendientes',
    reminder_review_pending_help: 'Una tarea enviada espera tu revisión.',
    reminder_stale_progress: 'Trabajo estancado',
    reminder_stale_progress_help:
      'El trabajo que mantienes lleva siete días sin avances.',
    reminderAllowNamed: 'Permitir recordatorios de {{category}}',
    reminderSaving: 'Guardando los ajustes de recordatorios…',
    reminderSaved: 'Ajustes de recordatorios guardados.',
    reminderConflict:
      'Estos ajustes de recordatorios se han modificado en otro lugar. Revisa los ajustes actuales antes de hacer otro cambio.',
    reminderSystem: 'Recordatorio automático',
    reminderSourceTask: 'Tarea',
    reminderSourceQuestion: 'Pregunta',
    settingsConflict:
      'Estos ajustes se han modificado en otro lugar. Revisa los ajustes actuales antes de hacer otro cambio.',
    saving: 'Guardando los ajustes de notificaciones…',
    saved: 'Ajustes de notificaciones guardados.',
    deliveryTitle: 'Entregas de notificaciones',
    deliveryDescription:
      'Revisa el estado de entrega de tus notificaciones. Reintenta una entrega fallida solo mientras su destino verificado siga existiendo.',
    filterLabel: 'Filtrar entregas',
    stateAll: 'Todos los estados',
    statePending: 'Pendiente',
    stateProcessing: 'Procesando',
    stateSent: 'Enviada',
    stateFailed: 'Fallida',
    stateDeadLetter: 'No entregable',
    channel: 'Canal',
    state: 'Estado',
    locale: 'Idioma',
    attempts: 'Intentos',
    lastError: 'Último error',
    createdAt: 'Creada',
    lastAttemptAt: 'Último intento',
    nextAttemptAt: 'Próximo intento',
    retryDelivery: 'Reintentar entrega',
    retrying: 'Reintentando…',
    retryQueued: 'Reintento en cola. La entrega se ejecutará de nuevo.',
    deliveryEmpty: 'Ninguna entrega de notificación coincide con este filtro.',
    deliveryLoading: 'Cargando entregas de notificaciones…',
    deliveryPrivacy:
      'Los destinos y las credenciales de notificación nunca se muestran aquí.',
    webhooksTitle: 'Webhooks salientes',
    webhooksDescription:
      'Envía eventos firmados de proyectos y espacios de trabajo a destinos HTTPS opcionales con reintentos observables.',
    webhooksNotConfigured:
      'La firma de webhooks está desactivada porque WEBHOOK_SECRET_KEY no está configurada en el servidor.',
    webhookName: 'Nombre',
    webhookUrl: 'URL HTTPS de destino',
    webhookScope: 'Ámbito',
    webhookScopeWorkspace: 'Todos los proyectos del espacio',
    webhookEvents: 'Eventos',
    webhookCreate: 'Añadir webhook',
    webhookSecretDisclosure:
      'Secreto de firma (se muestra una sola vez; guárdalo ahora):',
    webhookCopySecret: 'Copiar secreto',
    webhookCopied: 'Copiado',
    webhookRotateSecret: 'Rotar secreto',
    webhookPing: 'Enviar ping de prueba',
    webhookEnable: 'Activar',
    webhookDisable: 'Pausar',
    webhookDelete: 'Eliminar',
    webhookEmpty: 'No hay webhooks salientes configurados.',
    webhookDeliveriesTitle: 'Entregas de webhook',
    webhookDeliveryEmpty:
      'Ninguna entrega de webhook coincide con este filtro.',
    webhookHttpStatus: 'HTTP {{status}}',
    webhookPingQueued: 'Ping de prueba en cola.',
    verifyHeading: 'Verificar destino',
    verifyDestinationPlaceholderEmail: 'tu@ejemplo.com',
    verifyDestinationPlaceholderTelegram: '@tu-usuario',
    verifyStart: 'Iniciar verificación',
    verifyStarting: 'Iniciando verificación…',
    verifyCodeLabel: 'Código de verificación',
    verifyConfirm: 'Verificar',
    verifyConfirming: 'Verificando…',
    verifyPending: 'Verificación pendiente. Revisa tu bandeja de entrada.',
    verifySuccess: 'Destino verificado.',
    unbindChannel: 'Quitar canal',
    unbindConfirm: '¿Quitar este canal de notificación?',
  },
  fr: {
    title: 'Boîte de réception',
    pageTitle: 'Boîte de réception · ArkeBraid',
    filter: 'Afficher les notifications',
    all: 'Toutes',
    unread: 'Non lues',
    read: 'Lue',
    unreadItem: 'Non lue',
    markRead: 'Marquer comme lue',
    marking: 'Marquage comme lue…',
    marked: 'Notification marquée comme lue.',
    empty: 'Pas encore de notifications.',
    emptyUnread: 'Aucune notification non lue.',
    loadMore: 'Charger plus de notifications',
    question_created: 'Une question vous a été adressée',
    question_reopened: 'Une question qui vous était adressée a été rouverte',
    question_reassigned: 'Une question vous a été réattribuée',
    question_answered: 'Votre question a reçu une réponse',
    task_assigned: 'Une tâche vous a été attribuée',
    task_review_requested: 'Une tâche attend votre révision',
    task_review_decided: 'Votre tâche soumise a été révisée',
    task_due_reminder: 'Une tâche qui vous est attribuée arrive à échéance',
    question_unanswered_reminder:
      'Une question qui vous est adressée reste sans réponse',
    task_review_pending_reminder: 'Une tâche attend toujours votre révision',
    task_progress_stale_reminder:
      'Un travail que vous suivez stagne depuis sept jours',
    email_subject: '[ArkeBraid] {{title}}',
    email_summary_question_created:
      '{{actorName}} vous a adressé une question dans {{projectName}}.',
    email_summary_question_reopened:
      '{{actorName}} a rouvert une question qui vous était attribuée dans {{projectName}}.',
    email_summary_question_reassigned:
      '{{actorName}} vous a attribué une question dans {{projectName}}.',
    email_summary_question_answered:
      '{{actorName}} a répondu à votre question dans {{projectName}}.',
    email_summary_task_assigned:
      '{{actorName}} vous a attribué une tâche dans {{projectName}}.',
    email_summary_task_review_requested:
      '{{actorName}} a soumis une tâche à révision dans {{projectName}}.',
    email_summary_task_review_decided:
      '{{actorName}} a statué sur votre tâche soumise dans {{projectName}}.',
    email_summary_task_due_reminder:
      'Une tâche qui vous est attribuée dans {{projectName}} arrive à échéance.',
    email_summary_question_unanswered_reminder:
      'Une question qui vous est adressée dans {{projectName}} reste sans réponse.',
    email_summary_task_review_pending_reminder:
      'Une tâche dans {{projectName}} attend toujours votre révision.',
    email_summary_task_progress_stale_reminder:
      'Un travail que vous suivez dans {{projectName}} stagne depuis sept jours.',
    email_project: 'Projet',
    email_requester: 'Expéditeur',
    email_task: 'Tâche',
    email_link: 'Ouvrir cette notification dans ArkeBraid',
    email_security:
      'Ce message automatique a été envoyé à votre adresse e-mail ArkeBraid vérifiée. Ne répondez pas ; les réponses ne sont pas surveillées.',
    telegram_summary_question_created:
      '{{actorName}} vous a adressé une question dans {{projectName}}.',
    telegram_summary_question_reopened:
      '{{actorName}} a rouvert une question qui vous était attribuée dans {{projectName}}.',
    telegram_summary_question_reassigned:
      '{{actorName}} vous a attribué une question dans {{projectName}}.',
    telegram_summary_question_answered:
      '{{actorName}} a répondu à votre question dans {{projectName}}.',
    telegram_summary_task_assigned:
      '{{actorName}} vous a attribué une tâche dans {{projectName}}.',
    telegram_summary_task_review_requested:
      '{{actorName}} a soumis une tâche à révision dans {{projectName}}.',
    telegram_summary_task_review_decided:
      '{{actorName}} a statué sur votre tâche soumise dans {{projectName}}.',
    telegram_summary_task_due_reminder:
      'Une tâche qui vous est attribuée dans {{projectName}} arrive à échéance.',
    telegram_summary_question_unanswered_reminder:
      'Une question qui vous est adressée dans {{projectName}} reste sans réponse.',
    telegram_summary_task_review_pending_reminder:
      'Une tâche dans {{projectName}} attend toujours votre révision.',
    telegram_summary_task_progress_stale_reminder:
      'Un travail que vous suivez dans {{projectName}} stagne depuis sept jours.',
    telegram_task: 'Tâche',
    telegram_link: 'Ouvrir cette notification dans ArkeBraid',
    telegram_security:
      'Message automatique ArkeBraid · destination vérifiée · ne pas répondre',
    settingsTitle: 'Canaux de notification',
    settingsDescription:
      'Choisissez les canaux vérifiés par lesquels recevoir vos notifications.',
    verified: 'Destination vérifiée',
    unverified: 'Aucune destination vérifiée',
    email: 'E-mail',
    telegram: 'Telegram',
    allow_email: 'Autoriser les notifications par e-mail',
    allow_telegram: 'Autoriser les notifications par Telegram',
    reminderSettingsTitle: 'Rappels de travail',
    reminderSettingsDescription:
      'Recevez un rappel automatique par jour local pour le travail qui demande votre attention. Chaque catégorie est désactivée jusqu’à son activation, et les rappels utilisent uniquement vos canaux vérifiés.',
    reminder_due_tasks: 'Tâches à échéance',
    reminder_due_tasks_help:
      'Une tâche qui vous est attribuée atteint son échéance.',
    reminder_unanswered_questions: 'Questions sans réponse',
    reminder_unanswered_questions_help:
      'Une question qui vous est adressée reste ouverte.',
    reminder_review_pending: 'Révisions en attente',
    reminder_review_pending_help: 'Une tâche soumise attend votre révision.',
    reminder_stale_progress: 'Travail bloqué',
    reminder_stale_progress_help:
      'Un travail que vous suivez n’a pas progressé pendant sept jours.',
    reminderAllowNamed: 'Autoriser les rappels pour {{category}}',
    reminderSaving: 'Enregistrement des préférences de rappel…',
    reminderSaved: 'Préférences de rappel enregistrées.',
    reminderConflict:
      'Ces préférences de rappel ont été modifiées ailleurs. Consultez les réglages actuels avant de faire un autre changement.',
    reminderSystem: 'Rappel automatique',
    reminderSourceTask: 'Tâche',
    reminderSourceQuestion: 'Question',
    settingsConflict:
      'Ces préférences ont été modifiées ailleurs. Consultez les réglages actuels avant de faire un autre changement.',
    saving: 'Enregistrement des préférences de notification…',
    saved: 'Préférences de notification enregistrées.',
    deliveryTitle: 'Livraisons de notifications',
    deliveryDescription:
      'Consultez l’état de livraison de vos notifications. Réessayez une livraison échouée uniquement si sa destination vérifiée existe encore.',
    filterLabel: 'Filtrer les livraisons',
    stateAll: 'Tous les états',
    statePending: 'En attente',
    stateProcessing: 'En cours',
    stateSent: 'Envoyée',
    stateFailed: 'Échouée',
    stateDeadLetter: 'Non distribuable',
    channel: 'Canal',
    state: 'État',
    locale: 'Langue',
    attempts: 'Tentatives',
    lastError: 'Dernière erreur',
    createdAt: 'Créée',
    lastAttemptAt: 'Dernière tentative',
    nextAttemptAt: 'Prochaine tentative',
    retryDelivery: 'Réessayer la livraison',
    retrying: 'Nouvelle tentative…',
    retryQueued: 'Nouvelle tentative en file. La livraison reprendra.',
    deliveryEmpty:
      'Aucune livraison de notification ne correspond à ce filtre.',
    deliveryLoading: 'Chargement des livraisons de notifications…',
    deliveryPrivacy:
      'Les destinations et les identifiants de notification ne sont jamais affichés ici.',
    webhooksTitle: 'Webhooks sortants',
    webhooksDescription:
      'Envoyez des événements signés de projet et d’espace de travail vers des destinations HTTPS opt-in avec tentatives observables.',
    webhooksNotConfigured:
      'La signature des webhooks est désactivée car WEBHOOK_SECRET_KEY n’est pas configurée sur le serveur.',
    webhookName: 'Nom',
    webhookUrl: 'URL HTTPS cible',
    webhookScope: 'Portée',
    webhookScopeWorkspace: 'Tous les projets de l’espace',
    webhookEvents: 'Événements',
    webhookCreate: 'Ajouter un webhook',
    webhookSecretDisclosure:
      'Secret de signature (affiché une seule fois — conservez-le maintenant) :',
    webhookCopySecret: 'Copier le secret',
    webhookCopied: 'Copié',
    webhookRotateSecret: 'Faire pivoter le secret',
    webhookPing: 'Envoyer un ping de test',
    webhookEnable: 'Activer',
    webhookDisable: 'Mettre en pause',
    webhookDelete: 'Supprimer',
    webhookEmpty: 'Aucun webhook sortant configuré.',
    webhookDeliveriesTitle: 'Livraisons de webhook',
    webhookDeliveryEmpty:
      'Aucune livraison de webhook ne correspond à ce filtre.',
    webhookHttpStatus: 'HTTP {{status}}',
    webhookPingQueued: 'Ping de test mis en file d’attente.',
    verifyHeading: 'Vérifier la destination',
    verifyDestinationPlaceholderEmail: 'vous@exemple.com',
    verifyDestinationPlaceholderTelegram: '@votre-identifiant',
    verifyStart: 'Démarrer la vérification',
    verifyStarting: 'Démarrage de la vérification…',
    verifyCodeLabel: 'Code de vérification',
    verifyConfirm: 'Vérifier',
    verifyConfirming: 'Vérification…',
    verifyPending:
      'Vérification en attente. Consultez votre boîte de réception.',
    verifySuccess: 'Destination vérifiée.',
    unbindChannel: 'Retirer le canal',
    unbindConfirm: 'Retirer ce canal de notification ?',
  },
} as const;
