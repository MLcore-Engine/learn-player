import React from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';
import App from './App';
import LiveOutput from './components/live/LiveOutput';
import type { LiveOutputAPI } from './types/live';
import { createLiveBrowserApi } from './services/liveBrowserApi';
import 'bootstrap/dist/css/bootstrap.min.css';

document.addEventListener('DOMContentLoaded', () => {
  const rootElement = document.getElementById('root');
  if (!rootElement) {
    console.error('找不到root元素，无法挂载React应用');
    return;
  }

  const root = ReactDOM.createRoot(rootElement);
  const nativeOutputApi = (window as Window & { lepLiveOutput?: LiveOutputAPI }).lepLiveOutput;
  const browserOutputApi = nativeOutputApi ? undefined : createLiveBrowserApi();
  const outputApi = nativeOutputApi || browserOutputApi;
  root.render(
    // <React.StrictMode>
    outputApi ? <LiveOutput api={outputApi} product={Boolean(browserOutputApi)} /> : <App />
    // </React.StrictMode>
  );

  console.log('React应用已挂载到DOM', {
    rootElement,
    clientHeight: rootElement.clientHeight,
    clientWidth: rootElement.clientWidth
  });
});
