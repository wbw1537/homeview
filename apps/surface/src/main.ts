import './zod-config';
import { createApp } from 'vue';
import { registerA2uiSurfaceElement } from '@homeview/a2ui-kit';
import '@homeview/a2ui-kit/styles.css';
import App from './App.vue';
import './theme.css';
import './surface.css';

registerA2uiSurfaceElement();
createApp(App).mount('#app');
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  void navigator.serviceWorker.register('/sw.js').catch(() => {});
}
