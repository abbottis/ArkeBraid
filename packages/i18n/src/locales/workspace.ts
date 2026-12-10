import type { Locale } from '../locale.js';

const en = {
  home: 'Home',
  search: 'Search',
  homeView: {
    projects: 'Projects',
    assigned: 'Assigned to me',
    openQuestions: 'Open questions',
    noProjects: 'There are no projects to display.',
    noAssigned: 'No unfinished tasks are assigned to you in these projects.',
    noQuestions: 'There are no open questions in these projects.',
    moreProjects: 'Load more projects',
    moreAssigned: 'View all assigned work in this project',
    moreQuestions: 'View all project questions',
    nextTitle: 'Up next',
    nextAnswer: 'Answer',
    nextResume: 'Resume',
    nextReady: 'Ready to start',
    nextAnswerEmpty:
      'No open questions are addressed to you in these projects.',
    nextResumeEmpty: 'You have no resumable tasks in these projects.',
    nextReadyEmpty: 'There is no eligible work to start in these projects.',
    nextPartial:
      'Some projects could not be checked for ready work or answers.',
    nextTruncated: 'Showing the first {{count}} items per project.',
  },
  searchView: {
    input: 'Search projects, tasks, questions and ideas',
    results: 'Search results for “{{query}}”',
    noResults: 'No matching results.',
    more: 'Load more results',
    limit: 'Enter at most 128 characters.',
    kind: {
      project: 'Project',
      task: 'Task',
      question: 'Question',
      idea: 'Idea',
    },
  },
  quickSwitcher: {
    dialog: 'Quick switcher',
    trigger: 'Search or command',
    openQuestions: 'Open questions',
    resumableWork: 'Resumable work',
    newTask: 'New task',
  },
};

export const workspace = {
  en,
  de: {
    home: 'Startseite',
    search: 'Suche',
    homeView: {
      projects: 'Projekte',
      assigned: 'Mir zugewiesen',
      openQuestions: 'Offene Fragen',
      noProjects: 'Es gibt keine Projekte zum Anzeigen.',
      noAssigned:
        'In diesen Projekten sind dir keine unerledigten Aufgaben zugewiesen.',
      noQuestions: 'In diesen Projekten gibt es keine offenen Fragen.',
      moreProjects: 'Weitere Projekte laden',
      moreAssigned: 'Alle mir zugewiesenen Aufgaben in diesem Projekt anzeigen',
      moreQuestions: 'Alle Fragen im Projekt anzeigen',
      nextTitle: 'Jetzt dran',
      nextAnswer: 'Antworten',
      nextResume: 'Fortsetzen',
      nextReady: 'Startklar',
      nextAnswerEmpty:
        'In diesen Projekten sind dir keine offenen Fragen zugewiesen.',
      nextResumeEmpty:
        'Du hast in diesen Projekten keine fortsetzbaren Aufgaben.',
      nextReadyEmpty:
        'In diesen Projekten gibt es keine berechtigte Arbeit zum Starten.',
      nextPartial:
        'Einige Projekte konnten nicht auf bereitstehende Arbeit oder Antworten geprüft werden.',
      nextTruncated:
        'Es werden die ersten {{count}} Elemente pro Projekt angezeigt.',
    },
    searchView: {
      input: 'Projekte, Aufgaben, Fragen und Ideen durchsuchen',
      results: 'Suchergebnisse für „{{query}}“',
      noResults: 'Keine passenden Ergebnisse.',
      more: 'Weitere Ergebnisse laden',
      limit: 'Gib höchstens 128 Zeichen ein.',
      kind: {
        project: 'Projekt',
        task: 'Aufgabe',
        question: 'Frage',
        idea: 'Idee',
      },
    },
    quickSwitcher: {
      dialog: 'Schnellschalter',
      trigger: 'Suchen oder Befehl',
      openQuestions: 'Offene Fragen',
      resumableWork: 'Fortsetzbare Arbeit',
      newTask: 'Neue Aufgabe',
    },
  },
  es: {
    home: 'Inicio',
    search: 'Buscar',
    homeView: {
      projects: 'Proyectos',
      assigned: 'Asignado a mí',
      openQuestions: 'Preguntas abiertas',
      noProjects: 'No hay proyectos que mostrar.',
      noAssigned: 'No tienes tareas pendientes asignadas en estos proyectos.',
      noQuestions: 'No hay preguntas abiertas en estos proyectos.',
      moreProjects: 'Cargar más proyectos',
      moreAssigned: 'Ver todas mis tareas asignadas en este proyecto',
      moreQuestions: 'Ver todas las preguntas del proyecto',
      nextTitle: 'A continuación',
      nextAnswer: 'Responder',
      nextResume: 'Continuar',
      nextReady: 'Listo para empezar',
      nextAnswerEmpty:
        'No hay preguntas abiertas dirigidas a ti en estos proyectos.',
      nextResumeEmpty: 'No tienes tareas reanudables en estos proyectos.',
      nextReadyEmpty:
        'No hay trabajo elegible para empezar en estos proyectos.',
      nextPartial:
        'No se pudieron comprobar algunos proyectos para trabajo listo o respuestas.',
      nextTruncated:
        'Se muestran los primeros {{count}} elementos por proyecto.',
    },
    searchView: {
      input: 'Buscar proyectos, tareas, preguntas e ideas',
      results: 'Resultados de búsqueda de «{{query}}»',
      noResults: 'No hay resultados que coincidan.',
      more: 'Cargar más resultados',
      limit: 'Introduce como máximo 128 caracteres.',
      kind: {
        project: 'Proyecto',
        task: 'Tarea',
        question: 'Pregunta',
        idea: 'Idea',
      },
    },
    quickSwitcher: {
      dialog: 'Selector rápido',
      trigger: 'Buscar o comando',
      openQuestions: 'Preguntas abiertas',
      resumableWork: 'Trabajo reanudable',
      newTask: 'Nueva tarea',
    },
  },
  fr: {
    home: 'Accueil',
    search: 'Rechercher',
    homeView: {
      projects: 'Projets',
      assigned: 'Mes tâches',
      openQuestions: 'Questions ouvertes',
      noProjects: 'Aucun projet à afficher.',
      noAssigned:
        'Aucune tâche en cours ou à faire ne vous est attribuée dans ces projets.',
      noQuestions: 'Il n’y a aucune question ouverte dans ces projets.',
      moreProjects: 'Charger plus de projets',
      moreAssigned:
        'Voir toutes les tâches qui me sont attribuées dans ce projet',
      moreQuestions: 'Voir toutes les questions du projet',
      nextTitle: 'À suivre',
      nextAnswer: 'Répondre',
      nextResume: 'Reprendre',
      nextReady: 'Prêt à démarrer',
      nextAnswerEmpty:
        'Aucune question ouverte ne vous est adressée dans ces projets.',
      nextResumeEmpty: 'Vous n’avez aucune tâche à reprendre dans ces projets.',
      nextReadyEmpty: 'Aucun travail éligible à démarrer dans ces projets.',
      nextPartial:
        'Certains projets n’ont pas pu être vérifiés pour le travail prêt ou les réponses.',
      nextTruncated: 'Affichage des {{count}} premiers éléments par projet.',
    },
    searchView: {
      input: 'Rechercher des projets, des tâches, des questions et des idées',
      results: 'Résultats de recherche pour « {{query}} »',
      noResults: 'Aucun résultat correspondant.',
      more: 'Charger plus de résultats',
      limit: 'Saisissez au maximum 128 caractères.',
      kind: {
        project: 'Projet',
        task: 'Tâche',
        question: 'Question',
        idea: 'Idée',
      },
    },
    quickSwitcher: {
      dialog: 'Sélecteur rapide',
      trigger: 'Rechercher ou commander',
      openQuestions: 'Questions ouvertes',
      resumableWork: 'Travail à reprendre',
      newTask: 'Nouvelle tâche',
    },
  },
} satisfies Record<Locale, typeof en>;
