import { createRoot } from 'react-dom/client';
import 'diff2html/bundles/css/diff2html.min.css';
import 'highlight.js/styles/github.css';
import '@xyflow/react/dist/style.css';
import './fonts.css';
import './styles.css';
import { api } from './api';
import { App } from './App';
import { LiveApp } from './live/LiveApp';
import { CompareApp } from './compare/CompareApp';

const root = createRoot(document.getElementById('root')!);
api.mode()
  .then(({ mode }) => root.render(mode === 'live' ? <LiveApp /> : mode === 'compare' ? <CompareApp /> : <App />))
  .catch((e: Error) => root.render(<div className="error page">{e.message}</div>));
