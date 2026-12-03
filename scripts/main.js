import { AppController } from './client/AppController.js';

async function bootstrap() {
  let THREE = null;
  let GLTFLoader = null;

  try {
    THREE = await import('three');
    const gltfMod = await import('three/addons/loaders/GLTFLoader.js');
    GLTFLoader = gltfMod.GLTFLoader;
  } catch (err) {
    console.warn('Не удалось загрузить Three.js/GLTFLoader:', err);
  }

  const app = new AppController({ THREE, GLTFLoader });
  await app.init();
  window.__seaBattleApp = app;
}

bootstrap();
