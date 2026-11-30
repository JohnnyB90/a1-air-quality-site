// Render only the publish copy, after CMS cards and generated articles exist.
const fs = require('node:fs');
const path = require('node:path');

const schemaScript = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g;
const guidesRegion = /(<!-- RESOURCE_GUIDES_START -->)([\s\S]*?)(<!-- RESOURCE_GUIDES_END -->)/;
const cardDate = /(<span style="display:block;font-size:\.78rem;color:var\(--gray-600\);margin-bottom:\.75rem;">)[\s\S]*?(<\/span>)/;
const fullDate = new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' });

function dateLabel(iso) {
  const date = new Date(iso + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== iso) {
    throw new Error('Invalid article date: ' + iso);
  }
  return fullDate.format(date);
}

function editorialUpdate(html, article, definition) {
  // These generated articles also inherit generic site dates. Only the editor's
  // per-article update is a reliable revision date for the resource listing.
  if (definition) return definition.updated;
  const byline = html.match(/Last updated:\s*([A-Z][a-z]+ \d{1,2}, \d{4})<\/p>/);
  if (!byline) return article.dateModified;
  const iso = new Date(byline[1] + ' UTC').toISOString().slice(0, 10);
  if (dateLabel(iso) !== byline[1]) throw new Error('Invalid update byline: ' + byline[1]);
  return iso;
}

function datedCard(root, html, definitions) {
  const heading = html.match(/<h3><a href="(\/blog\/([a-z0-9-]+)\.html)">/);
  if (!heading || !cardDate.test(html)) throw new Error('Invalid article card on Resources');
  const [, href, slug] = heading;
  const page = fs.readFileSync(path.join(root, 'blog', slug + '.html'), 'utf8');
  const article = Array.from(page.matchAll(schemaScript), m => JSON.parse(m[1])).find(s => s['@type'] === 'Article');
  const url = article?.mainEntityOfPage?.['@id'];
  if (!url || new URL(url).pathname !== href) throw new Error('Article identity mismatch for ' + href);
  const published = article.datePublished;
  const updated = editorialUpdate(page, article, definitions[slug]);
  const dates = ['Published <time datetime="' + published + '">' + dateLabel(published) + '</time>'];
  const item = { '@type': 'Article', headline: article.headline, url, datePublished: published, description: article.description, author: article.author };
  if (updated) {
    const label = dateLabel(updated);
    if (updated < published) throw new Error('Revision precedes publication for ' + href);
    if (updated > published) {
      dates.push('Updated <time datetime="' + updated + '">' + label + '</time>');
      item.dateModified = updated;
    }
  }
  return { html: html.replace(cardDate, (_, open, close) => open + dates.join(' · ') + close), item, latest: updated || published };
}

module.exports = function buildResourceIndex(root, definitions) {
  const file = path.join(root, 'resources.html');
  const html = fs.readFileSync(file, 'utf8');
  const region = html.match(guidesRegion);
  if (!region) throw new Error('Missing resource guide markers');
  const cards = Array.from(region[2].matchAll(/<article class="service-card">[\s\S]*?<\/article>/g), m => datedCard(root, m[0], definitions));
  if (!cards.length || new Set(cards.map(c => c.item.url)).size !== cards.length) throw new Error('Empty or duplicate resource cards');
  cards.sort((a, b) => b.latest.localeCompare(a.latest) || b.item.datePublished.localeCompare(a.item.datePublished) || a.item.url.localeCompare(b.item.url));
  const reordered = html.replace(guidesRegion, (_, open, body, close) => [open, ...cards.map(c => c.html), close].join('\n'));
  let collections = 0;
  const result = reordered.replace(schemaScript, (script, json) => {
    const schema = JSON.parse(json);
    if (schema['@type'] !== 'CollectionPage') return script;
    if (schema.mainEntity?.['@type'] !== 'ItemList') throw new Error('Missing Resources item list');
    collections++;
    schema.mainEntity.itemListElement = cards.map(({item}, index) => ({ '@type': 'ListItem', position: index + 1, item }));
    return '<script type="application/ld+json">' + JSON.stringify(schema, null, 2).replace(/</g, '\\u003c') + '</script>';
  });
  if (collections !== 1) throw new Error('Expected one resource collection');
  fs.writeFileSync(file, result);
};
