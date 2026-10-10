'use strict';
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');
process.env.WEB_TEMPLATE_ROOT ||= __dirname;
module.exports = import(pathToFileURL(join(__dirname, 'apps/backend/dist/server.js')).href)
  .then(({ startServer }) => startServer())
  .catch(() => {
    console.error('No se pudo iniciar la aplicación. Comprueba configuración y versión Node.');
    process.exitCode = 1;
  });
