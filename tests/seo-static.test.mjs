import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const domain = 'https://duplarmoveis.com.br/';
const read = path => readFileSync(path, 'utf8');

test('página institucional declara um único domínio canônico e metadados sociais consistentes', () => {
  const html = read('index.html');
  assert.equal((html.match(/rel="canonical"/g) || []).length, 1);
  assert.ok(html.includes('<link rel="canonical" href="' + domain + '">'));
  assert.ok(html.includes('<meta name="robots" content="index,follow,max-image-preview:large">'));
  assert.ok(html.includes('<html lang="pt-BR">'));
  assert.ok(html.includes('<meta property="og:url" content="' + domain + '">'));
  assert.ok(html.includes('<meta property="og:locale" content="pt_BR">'));
  assert.ok(html.includes('https://duplarmoveis.com.br/assets/video/hero-duplar-poster-v2.jpg'));
  assert.ok(!html.includes('https://duplarmoveis.netlify.app/assets/'));
  assert.ok(html.includes('name="twitter:card" content="summary_large_image"'));
  assert.ok(html.includes('Marcenaria e Móveis Planejados no Ceará'));
  assert.ok(existsSync('assets/video/hero-duplar-poster-v2.jpg'));
});

test('dados estruturados utilizam somente informações públicas identificadas', () => {
  const html = read('index.html');
  const parts = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
  assert.equal(parts.length, 1);
  const data = JSON.parse(parts[0][1]);
  assert.equal(data['@context'], 'https://schema.org');
  assert.equal(data['@type'], 'LocalBusiness');
  assert.equal(data['@id'], domain + '#empresa');
  assert.equal(data.url, domain);
  assert.equal(data.telephone, '+55 88 98173-4015');
  assert.equal(data.areaServed.name, 'Ceará');
  assert.ok(!('aggregateRating' in data));
  assert.ok(!('openingHours' in data));
  assert.ok(!('streetAddress' in data));
});

test('robots e sitemap anunciam apenas a página institucional, não o portal', () => {
  const robots = read('robots.txt');
  const sitemap = read('sitemap.xml');
  assert.ok(robots.includes('Sitemap: ' + domain + 'sitemap.xml'));
  assert.equal((sitemap.match(/<loc>/g) || []).length, 1);
  assert.ok(sitemap.includes('<loc>' + domain + '</loc>'));
  assert.ok(!sitemap.includes('/cliente/'));
  assert.ok(!sitemap.includes('/admin'));
  assert.ok(!sitemap.includes('/equipe.html'));
  const netlify = read('netlify.toml');
  assert.equal((netlify.match(/X-Robots-Tag = "noindex, nofollow"/g) || []).length, 4);
  for (const name of ['cliente/index.html', 'equipe.html']) {
    assert.match(read(name), /name="robots" content="noindex,nofollow"/);
  }
});

test('publicação gera arquivos de descoberta na raiz do site', () => {
  execFileSync(process.execPath, ['scripts/build.mjs']);
  for (const name of ['robots.txt', 'sitemap.xml', 'index.html']) {
    assert.ok(existsSync('dist/' + name), name + ' na saída do build');
  }
  assert.ok(read('dist/index.html').includes('rel="canonical" href="' + domain + '"'));
  assert.ok(read('dist/sitemap.xml').includes('<loc>' + domain + '</loc>'));
});

test('landing e publicação não incluem as páginas de serviços removidas', () => {
  const html = read('index.html');
  const sitemap = read('sitemap.xml');
  assert.ok(!html.includes('id="especialidades"'));
  assert.ok(!html.includes('footer-service-links'));
  assert.ok(!html.includes('seo-specialties'));
  assert.ok(!read('theme-monochrome.css').includes('footer-service-links'));
  assert.ok(html.includes('"addressLocality": "Morrinhos"'));
  execFileSync(process.execPath, ['scripts/build.mjs']);
  for (const slug of ['moveis-planejados','marcenaria-sob-medida','cozinhas-planejadas']) {
    assert.ok(!html.includes('href="'+slug+'/"'));
    assert.ok(!sitemap.includes('/'+slug+'/'));
    assert.ok(!existsSync(slug+'/index.html'));
    assert.ok(!existsSync('dist/'+slug+'/index.html'));
  }
  assert.ok(!existsSync('servicos.css'));
  assert.ok(!existsSync('dist/servicos.css'));
});
