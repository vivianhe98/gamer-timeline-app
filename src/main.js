import { createApp } from 'vue';
import App from './App.vue';
import './style.css';

try {
  createApp(App).mount('#app');
} catch (error) {
  console.error('应用启动失败：', error);

  document.getElementById('app').innerHTML = `
    <main style="max-width: 600px; margin: 15vh auto; padding: 20px; font-family: sans-serif;">
      <h1>应用启动失败</h1>
      <p>请刷新页面。如果仍无法打开，请检查 GitHub Actions 的构建记录。</p>
    </main>
  `;
}
