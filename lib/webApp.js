import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';

// The React front end (web/, see docs/react-migration-plan.md). `npm run build` writes it to
// web/dist; Express serves its hashed assets under /app-assets and its index.html for each page
// that has moved to React. A page that hasn't moved yet keeps its EJS view, and so does every
// page while web/dist hasn't been built (a fresh clone, the test suite), so the app never sits
// half-broken. WEB_APP_DIST points somewhere else (tests use it).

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

// Route middleware for a page that has moved to React: sends the app's index.html (never
// cached, so a deploy's new asset names reach everyone), or falls through to the EJS handler
// after it when there's no build.
export function serveWebApp(req, res, next) {
  if (!webAppBuilt()) return next();
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(indexFile());
}
