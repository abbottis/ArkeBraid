import type { Resource } from 'i18next';
import { de } from './de.js';
import { en } from './en.js';
import { es } from './es.js';
import { fr } from './fr.js';
import { p41Project } from './p41Project.js';
import { p41Tasks } from './p41Tasks.js';
import { p41Home } from './p41Home.js';
import { p41Content } from './p41Content.js';
import { p42Board } from './p42Board.js';
import { p42Tasks } from './p42Tasks.js';
import { p44View } from './p44View.js';
import { notifications } from './notifications.js';

export const resources = {
  en: {
    ...en,
    p41Project: p41Project.en,
    p41Tasks: p41Tasks.en,
    p41Home: p41Home.en,
    p41Content: p41Content.en,
    p42Board: p42Board.en,
    p42Tasks: p42Tasks.en,
    p44View: p44View.en,
    notifications: notifications.en,
  },
  de: {
    ...de,
    p41Project: p41Project.de,
    p41Tasks: p41Tasks.de,
    p41Home: p41Home.de,
    p41Content: p41Content.de,
    p42Board: p42Board.de,
    p42Tasks: p42Tasks.de,
    p44View: p44View.de,
    notifications: notifications.de,
  },
  es: {
    ...es,
    p41Project: p41Project.es,
    p41Tasks: p41Tasks.es,
    p41Home: p41Home.es,
    p41Content: p41Content.es,
    p42Board: p42Board.es,
    p42Tasks: p42Tasks.es,
    p44View: p44View.es,
    notifications: notifications.es,
  },
  fr: {
    ...fr,
    p41Project: p41Project.fr,
    p41Tasks: p41Tasks.fr,
    p41Home: p41Home.fr,
    p41Content: p41Content.fr,
    p42Board: p42Board.fr,
    p42Tasks: p42Tasks.fr,
    p44View: p44View.fr,
    notifications: notifications.fr,
  },
} satisfies Resource;
