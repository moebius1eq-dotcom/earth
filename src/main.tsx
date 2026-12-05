import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import './styles.css';
import {projectFeed} from './state/feed';
import {App} from './ui/App';
import {ErrorBoundary} from './ui/ErrorBoundary';
import {installPageZoomGuard} from './ui/pageZoomGuard';

const container = document.getElementById('root');
if (!container) throw new Error('index.html is missing #root');

// Data loading has the lifetime of the page, not of a component, so it starts here.
projectFeed.start();
installPageZoomGuard();

createRoot(container).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
