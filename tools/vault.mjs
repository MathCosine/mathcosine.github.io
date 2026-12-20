#!/usr/bin/env node
// Builds the password-protected version of the site, and gets the source back out of it.
//
//   node tools/vault.mjs pack   <password> <built-site> <source> <out>
//       built-site: the output of `jekyll build` on the source
//       writes <out>: password pages, public css/js, and vault/*.enc (pages, photo,
//       pdfs, and the whole source as a tarball), all scrambled with the password
//
//   node tools/vault.mjs unpack <password> <site> <dest>
//       unscrambles <site>/vault/source.tar.gz.enc into <dest> so it can be edited
//
// Every .enc file is: salt (16 bytes) | iv (12) | AES-GCM data, key = PBKDF2-SHA256(password, salt).

import { readFileSync, writeFileSync, mkdirSync, cpSync, readdirSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ITERATIONS = 600000;
const subtle = globalThis.crypto.subtle;
const te = new TextEncoder();

async function deriveKey(password, salt) {
  const base = await subtle.importKey('raw', te.encode(password), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey({ name: 'PBKDF2', salt, iterations: ITERATIONS, hash: 'SHA-256' },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

async function seal(key, salt, bytes) {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes));
  return Buffer.concat([Buffer.from(salt), Buffer.from(iv), Buffer.from(ct)]);
}

async function unseal(password, bytes) {
  const key = await deriveKey(password, bytes.subarray(0, 16));
  return Buffer.from(await subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(16, 28) }, key, bytes.subarray(28)));
}

function htmlFiles(dir, base = dir) {
  return readdirSync(dir).flatMap(name => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return htmlFiles(p, base);
    return name.endsWith('.html') ? [relative(base, p)] : [];
  });
}

// scrambled files get names that say nothing about what's inside
function idOf(path) {
  return createHash('sha256').update(path).digest('hex').slice(0, 16);
}

function routeOf(rel) {
  if (rel === '404.html') return '/404';
  return '/' + rel.replace(/(^|\/)index\.html$/, '$1');
}

const SHELL = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Password required</title>
<meta name="robots" content="noindex, nofollow">
<link rel="icon" href="/assets/img/favicon.svg" type="image/svg+xml">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Source+Serif+4:ital,opsz,wght@0,8..60,400;0,8..60,600;0,8..60,700;1,8..60,400&family=Source+Code+Pro:wght@400&display=swap">
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css">
<link rel="stylesheet" href="/assets/css/style.css">
<script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.js"></script>
<script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/contrib/auto-render.min.js"></script>
<script defer src="/assets/js/vendor/marked.min.js"></script>
<script defer src="/assets/js/lock.js"></script>
<script defer src="/assets/js/site.js"></script>
<script defer src="/assets/js/vault.js"></script>
</head>
<body class="vault-body">
<main class="vault">
<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/></svg>
<form id="vault-form">
<label class="sr-only" for="vault-pw">Password</label>
<div class="unlock-row"><input type="password" id="vault-pw" placeholder="Password" autocomplete="current-password" required><button class="btn" type="submit">Unlock</button></div>
<p class="unlock-msg" id="vault-msg" aria-live="polite"></p>
</form>
<noscript><p>This page needs JavaScript.</p></noscript>
</main>
</body>
</html>
`;

async function pack(password, built, source, out) {
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const key = await deriveKey(password, salt);
  mkdirSync(join(out, 'vault'), { recursive: true });

  const pages = {};
  const files = new Set();
  for (const rel of htmlFiles(built)) {
    const html = readFileSync(join(built, rel), 'utf8');
    const title = (html.match(/<title>([\s\S]*?)<\/title>/) || [, ''])[1].trim();
    let body = (html.match(/<body[^>]*>([\s\S]*)<\/body>/) || [, ''])[1];
    // photos and pdfs are scrambled separately and unscrambled in the browser when needed
    body = body.replace(/<img([^>]*?)\ssrc="\/assets\/img\/([^"]+)"/g, (m, pre, name) => {
      if (name === 'favicon.svg') return m;
      files.add('assets/img/' + name);
      return `<img${pre} data-vault-img="${idOf('assets/img/' + name)}"`;
    });
    body = body.replace(/<a([^>]*?)\shref="\/files\/([^"]+)"/g, (m, pre, name) => {
      files.add('files/' + name);
      return `<a${pre} href="#" data-vault-file="${idOf('files/' + name)}"`;
    });
    pages[routeOf(rel)] = { title, body };
  }
  writeFileSync(join(out, 'vault', 'pages.enc'), await seal(key, salt, te.encode(JSON.stringify({ pages }))));
  for (const f of files) {
    writeFileSync(join(out, 'vault', idOf(f) + '.enc'), await seal(key, salt, readFileSync(join(built, f))));
  }

  const tarball = execFileSync('tar', ['-czf', '-', '--exclude=./_site', '--exclude=./.jekyll-cache', '-C', source, '.']);
  writeFileSync(join(out, 'vault', 'source.tar.gz.enc'), await seal(key, salt, tarball));

  for (const route of Object.keys(pages)) {
    const shellPath = route === '/404' ? '404.html' : join(route.slice(1), 'index.html');
    mkdirSync(dirname(join(out, shellPath)), { recursive: true });
    writeFileSync(join(out, shellPath), SHELL);
  }

  cpSync(join(built, 'assets', 'css'), join(out, 'assets', 'css'), { recursive: true });
  cpSync(join(built, 'assets', 'js'), join(out, 'assets', 'js'), { recursive: true });
  mkdirSync(join(out, 'assets', 'img'), { recursive: true });
  cpSync(join(built, 'assets', 'img', 'favicon.svg'), join(out, 'assets', 'img', 'favicon.svg'));
  mkdirSync(join(out, 'tools'), { recursive: true });
  cpSync(fileURLToPath(import.meta.url), join(out, 'tools', 'vault.mjs'));
  writeFileSync(join(out, '.nojekyll'), '');
  writeFileSync(join(out, 'robots.txt'), 'User-agent: *\nDisallow: /\n');
  writeFileSync(join(out, 'README.md'),
    'A personal website. Everything on it is password-protected: the pages, images, files and the\n' +
    'site source are stored encrypted in `vault/`, and the pages here only ask for the password.\n\n' +
    'To edit it, unpack the source with the password, change it, rebuild, and pack again:\n\n' +
    '```\nnode tools/vault.mjs unpack <password> . ../site-source\n' +
    'cd ../site-source && jekyll build -d ../site-built && cd -\n' +
    'node tools/vault.mjs pack <password> ../site-built ../site-source <out>\n```\n');

  console.log(`packed ${Object.keys(pages).length} pages (${Object.keys(pages).join(', ')}) and ${files.size} files: ${[...files].join(', ')}`);
}

async function unpack(password, site, dest) {
  const tarball = await unseal(password, readFileSync(join(site, 'vault', 'source.tar.gz.enc')));
  mkdirSync(dest, { recursive: true });
  execFileSync('tar', ['-xzf', '-', '-C', dest], { input: tarball });
  console.log('source unpacked into', dest);
}

const [cmd, ...args] = process.argv.slice(2);
if (cmd === 'pack' && args.length === 4) await pack(...args);
else if (cmd === 'unpack' && args.length === 3) await unpack(...args);
else {
  console.error('usage:\n  node tools/vault.mjs pack <password> <built-site> <source> <out>\n  node tools/vault.mjs unpack <password> <site> <dest>');
  process.exit(1);
}
