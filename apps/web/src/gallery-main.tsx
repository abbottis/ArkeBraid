import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { createI18n, locales } from '@arkebraid/i18n';
import { galleryLocales as galleryResources } from './gallery-locales.js';
import { Gallery } from './Gallery.js';
import { readDisplayPreferences } from './preferences.js';

async function main(): Promise<void> {
  const display = readDisplayPreferences();
  const instance = await createI18n(display.locale);
  // addResourceBundle registers the namespace on the instance.
  for (const locale of locales) {
    instance.addResourceBundle(
      locale,
      'gallery',
      galleryResources[locale],
      true,
      true,
    );
  }
  const rootElement = document.getElementById('root');
  if (!rootElement) throw new Error('Gallery root is missing');
  createRoot(rootElement).render(
    <StrictMode>
      <I18nextProvider i18n={instance}>
        <Gallery i18n={instance} />
      </I18nextProvider>
    </StrictMode>,
  );
}

void main();
