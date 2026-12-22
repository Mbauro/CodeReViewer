import { createRoot } from 'react-dom/client';
import '@xterm/xterm/css/xterm.css';
import '../fonts.css';
import '../styles.css';
import './desktop.css';
import { Shell } from './Shell';

createRoot(document.getElementById('root')!).render(
  window.desktop ? <Shell bridge={window.desktop} /> : <div className="error page">This page only works inside the CodeReViewer desktop app.</div>,
);
