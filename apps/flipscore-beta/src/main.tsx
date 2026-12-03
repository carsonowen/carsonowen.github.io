import { createRoot } from 'react-dom/client';
import './index.css';

const root = createRoot(document.getElementById('root')!);

// Each build loads only its own start-up code, so the web version never carries
// the demo data (or your drop_sources.json, which the demo shows).
if (import.meta.env.VITE_DATA_SOURCE === 'pages') {
  // The web version (GitHub Pages): sign-in, an in-browser engine, the shared drops feed.
  void import('./web/boot').then((m) => m.boot(root));
} else {
  // Demo (mock data) or the local server (live).
  void import('./classicBoot').then((m) => m.boot(root));
}
