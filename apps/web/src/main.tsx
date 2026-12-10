import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { createI18n } from '@arkebraid/i18n';
import { App } from './App.js';
import { readDisplayPreferences } from './preferences.js';
import './styles.css';

const instance = await createI18n(readDisplayPreferences().locale);
const root = document.getElementById('root');
if (!root) throw new Error('Application root is missing');
createRoot(root).render(
  <StrictMode>
    <I18nextProvider i18n={instance}>
      <App i18n={instance} />
    </I18nextProvider>
  </StrictMode>,
);
