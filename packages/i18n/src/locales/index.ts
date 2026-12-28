import type { Resource } from 'i18next';
import { de } from './de.js';
import { en } from './en.js';
import { es } from './es.js';
import { fr } from './fr.js';
import { projectSettings } from './projectSettings.js';
import { taskPlanning } from './taskPlanning.js';
import { workspace } from './workspace.js';
import { collaboration } from './collaboration.js';
import { kanban } from './kanban.js';
import { taskMovement } from './taskMovement.js';
import { viewPreferences } from './viewPreferences.js';
import { notifications } from './notifications.js';
import { decisions } from './decisions.js';
import { recurrence } from './recurrence.js';
import { templates } from './templates.js';
import { milestones } from './milestones.js';
import { calendar } from './calendar.js';
import { timeline } from './timeline.js';

export const resources = {
  en: {
    ...en,
    projectSettings: projectSettings.en,
    taskPlanning: taskPlanning.en,
    workspace: workspace.en,
    collaboration: collaboration.en,
    kanban: kanban.en,
    taskMovement: taskMovement.en,
    viewPreferences: viewPreferences.en,
    notifications: notifications.en,
    decisions: decisions.en,
    recurrence: recurrence.en,
    templates: templates.en,
    milestones: milestones.en,
    calendar: calendar.en,
    timeline: timeline.en,
  },
  de: {
    ...de,
    projectSettings: projectSettings.de,
    taskPlanning: taskPlanning.de,
    workspace: workspace.de,
    collaboration: collaboration.de,
    kanban: kanban.de,
    taskMovement: taskMovement.de,
    viewPreferences: viewPreferences.de,
    notifications: notifications.de,
    decisions: decisions.de,
    recurrence: recurrence.de,
    templates: templates.de,
    milestones: milestones.de,
    calendar: calendar.de,
    timeline: timeline.de,
  },
  es: {
    ...es,
    projectSettings: projectSettings.es,
    taskPlanning: taskPlanning.es,
    workspace: workspace.es,
    collaboration: collaboration.es,
    kanban: kanban.es,
    taskMovement: taskMovement.es,
    viewPreferences: viewPreferences.es,
    notifications: notifications.es,
    decisions: decisions.es,
    recurrence: recurrence.es,
    templates: templates.es,
    milestones: milestones.es,
    calendar: calendar.es,
    timeline: timeline.es,
  },
  fr: {
    ...fr,
    projectSettings: projectSettings.fr,
    taskPlanning: taskPlanning.fr,
    workspace: workspace.fr,
    collaboration: collaboration.fr,
    kanban: kanban.fr,
    taskMovement: taskMovement.fr,
    viewPreferences: viewPreferences.fr,
    notifications: notifications.fr,
    decisions: decisions.fr,
    recurrence: recurrence.fr,
    templates: templates.fr,
    milestones: milestones.fr,
    calendar: calendar.fr,
    timeline: timeline.fr,
  },
} satisfies Resource;
