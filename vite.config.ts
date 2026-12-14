import { defineConfig } from 'vite';
import app from './worker/health.ts';

export default defineConfig({
  plugins: [{
    name: 'local-hono',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!/^\/api(?:\/|\?|$)/.test(req.url ?? '')) return next();
        try {
          const response = await app.request(req.url!, { method: req.method });
          res.statusCode = response.status;
          response.headers.forEach((value, name) => res.setHeader(name, value));
          res.end(await response.text());
        } catch (error) {
          next(error);
        }
      });
    },
  }],
});
