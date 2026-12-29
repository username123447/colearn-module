import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spec} from './openapi.js';

const assets = dirname(fileURLToPath(import.meta.resolve('swagger-ui-dist')));
const page = `<!doctype html>
<html lang="ru"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="icon" href="data:,">
<title>SYNCLY · API</title>
<link rel="stylesheet" href="/api/docs/swagger-ui.css">
</head><body style="margin:0">
<div id="swagger-ui"></div>
<script src="/api/docs/swagger-ui-bundle.js"></script>
<script src="/api/docs/init.js"></script>
</body></html>`;

const init = `SwaggerUIBundle({
  dom_id: '#swagger-ui',
  url: '/api/openapi.json',
  validatorUrl: null,
  queryConfigEnabled: false,
  deepLinking: true,
  filter: true,
  docExpansion: 'none',
  defaultModelsExpandDepth: -1,
  withCredentials: true,
  requestInterceptor(request) {
    // The API expects JSON even for actions that take no parameters.
    if (request.method === 'DELETE' && !request.body) {
      request.headers['Content-Type'] = 'application/json';
      request.body = '{}';
    }
    return request;
  }
});`;

export function registerSwagger(app) {
  app.get('/api/openapi.json',(req,res)=>res.json(spec));
  app.get('/api/docs',(req,res)=>{
    res.set('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; frame-ancestors 'none'; base-uri 'none'");
    res.type('html').send(page);
  });
  app.get('/api/docs/init.js',(req,res)=>res.type('js').send(init));
  for (const file of ['swagger-ui.css','swagger-ui-bundle.js']) {
    app.get('/api/docs/'+file,(req,res)=>res.sendFile(join(assets,file)));
  }
}
