import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';

// The React front end (web/): the whole logged-in app. `npm run build` writes it to web/dist;
// Express serves its hashed assets under /app-assets and its index.html for each app page
// (routes/pages.js). WEB_APP_DIST points somewhere else (the test suite uses a stub).

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function distDir() {
  return process.env.WEB_APP_DIST || path.join(root, 'web', 'dist');
}

function indexFile() {
  return path.join(distDir(), 'index.html');
}

export function webAppBuilt() {
  return fs.existsSync(indexFile());
}

// Hashed file names, so they can be cached for good.
export function webAppAssets() {
  return (req, res, next) =>
    express.static(path.join(distDir(), 'app-assets'), { immutable: true, maxAge: '1y', fallthrough: true })(req, res, next);
}

// Route middleware for an app page: sends the app's index.html, never cached, so a deploy's new
// asset names reach everyone. Without a build there's nothing to show, so say how to make one
// rather than a bare 404.
export function serveWebApp(req, res) {
  if (!webAppBuilt()) {
    req.log.error('web/dist is missing: the front end has not been built');
    return res
      .status(503)
      .type('html')
      .send(
        '<!doctype html><meta charset="utf-8"><title>Front end not built</title>' +
          '<p>The app\'s front end hasn\'t been built yet. Run <code>npm run build</code> on the server, then reload.</p>'
      );
  }
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(indexFile());
}
