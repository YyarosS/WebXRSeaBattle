import { AppController } from './client/AppController.js';

async function bootstrap() {
  let THREE = null;
  let GLTFLoader = null;

  try {
    THREE = await import('https://unpkg.com/three@0.164.1/build/three.module.js');
    const gltfMod = await import('https://unpkg.com/three@0.164.1/examples/jsm/loaders/GLTFLoader.js');
    GLTFLoader = gltfMod.GLTFLoader;
  } catch {
    // Офлайн-режим: 2D-тактический интерфейс продолжит работу даже без CDN Three.js
  }

  const app = new AppController({ THREE, GLTFLoader });
  await app.init();
  window.__seaBattleApp = app;
}

bootstrap();
