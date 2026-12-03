import { AppController } from './client/AppController.js';

async function bootstrap() {
  let THREE = null;
  let GLTFLoader = null;

  try {
    THREE = await import('three');
    const gltfMod = await import('three/addons/loaders/GLTFLoader.js');
    GLTFLoader = gltfMod.GLTFLoader;
  } catch {
    // Офлайн-режим: 2D-тактический интерфейс продолжит работу даже без CDN Three.js
  }

  const app = new AppController({ THREE, GLTFLoader });
  await app.init();
  window.__seaBattleApp = app;
}

bootstrap();
