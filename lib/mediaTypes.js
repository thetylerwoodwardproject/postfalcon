import path from 'node:path';

// Common image/video MIME types and their file extensions. Dependency-free on purpose:
// lib/mcpServer.js imports it, and mcp/server.js runs that on the user's own machine.
export const EXTENSIONS = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/heic': '.heic',
  'image/heif': '.heif',
  'image/avif': '.avif',
  'video/mp4': '.mp4',
  'video/quicktime': '.mov',
  'video/webm': '.webm',
  'video/x-m4v': '.m4v',
};

const TYPES_BY_EXTENSION = Object.fromEntries(Object.entries(EXTENSIONS).map(([type, ext]) => [ext, type]));
TYPES_BY_EXTENSION['.jpeg'] = 'image/jpeg';

// The type a file name's extension implies, for callers that hand over bytes without one
// (lib/mcpServer.js's file_path) and for servers that answer application/octet-stream.
export function mediaTypeForName(name) {
  return TYPES_BY_EXTENSION[path.extname(String(name)).toLowerCase()] || null;
}
