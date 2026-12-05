import { AppController } from './client/AppController.js';

async function loadThreeRuntime() {
  let THREE = null;
  let GLTFLoader = null;

  const threeUrls = [
    'three',
    'https://unpkg.com/three@0.160.0/build/three.module.js',
  ];
  for (const url of threeUrls) {
    try {
      THREE = await import(url);
      if (THREE) break;
    } catch (err) {
      console.warn(`Не удалось загрузить Three.js (${url}):`, err);
    }
  }

  if (THREE) {
    const loaderUrls = [
      'three/addons/loaders/GLTFLoader.js',
      'https://unpkg.com/three@0.160.0/examples/jsm/loaders/GLTFLoader.js',
    ];
    for (const url of loaderUrls) {
      try {
        const gltfMod = await import(url);
        if (gltfMod?.GLTFLoader) {
          GLTFLoader = gltfMod.GLTFLoader;
          break;
        }
      } catch (err) {
        console.warn(`Не удалось загрузить GLTFLoader (${url}):`, err);
      }
    }
  }

  return { THREE, GLTFLoader };
}

async function bootstrap() {
  const { THREE, GLTFLoader } = await loadThreeRuntime();

  const app = new AppController({ THREE, GLTFLoader });
  await app.init();
  window.__seaBattleApp = app;
}

bootstrap().catch((err) => {
  console.error('Ошибка запуска приложения:', err);
});
