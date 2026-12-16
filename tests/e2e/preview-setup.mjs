import { preview } from 'vite';

export default async function startProductionPreview(config) {
  const { port } = new URL(config.projects[0].use.baseURL);
  const { httpServer } = await preview({
    preview: { host: '127.0.0.1', port: Number(port), strictPort: true },
  });
  return () =>
    new Promise((resolve, reject) => {
      httpServer.close((error) => (error ? reject(error) : resolve()));
      httpServer.closeAllConnections();
    });
}
