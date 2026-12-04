'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const files = new Map([
    ['/', ['browser-fixture.html', 'text/html; charset=utf-8']],
    ['/AutoTabletools.user.js', ['AutoTabletools.user.js', 'text/javascript; charset=utf-8']]
]);
http.createServer((request, response) => {
    const entry = files.get(new URL(request.url, 'http://localhost').pathname);
    if (!entry || request.method !== 'GET') { response.writeHead(404); response.end(); return; }
    response.writeHead(200, {'content-type': entry[1], 'cache-control':'no-store',
        'content-security-policy': "default-src 'self' 'unsafe-inline' blob: data:; connect-src 'none'"});
    fs.createReadStream(path.join(__dirname, entry[0])).pipe(response);
}).listen(8765, '127.0.0.1', () => console.log('AutoTable local fixture ready on http://127.0.0.1:8765'));
