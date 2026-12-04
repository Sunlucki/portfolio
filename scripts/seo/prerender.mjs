// After `vite build`: writes the landing's words into its built pages (dist/index.html, dist/ru/index.html and so
// on), so a parser that runs no JavaScript (search engines' first pass, AI agents, link readers) reads everything the
// page shows: who Bogdan is, the stack, the services, every project, video and track. The words come from where the
// page takes them (src/content.ts and src/i18n, loaded here once per language), so they cannot drift apart.
//   - in the page: <main id="static"> inside #root, plain semantic HTML. It is not displayed (no layout, no paint, no
//     pictures fetched) unless scripts are off, and React replaces it when it draws the page.
//   - in the head: schema.org data for the projects, services, videos and music, tied to the person already there.
//   - beside the page: the same as Markdown (llms-full.txt, one per language) and an index of it all (/llms.txt).
//   node scripts/seo/prerender.mjs        (npm run build runs it)
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createServer } from 'vite';
import { LANGS, LANG_NAMES, langPath } from '../../src/i18n/langs.ts';

const ROOT = resolve(import.meta.dirname, '../..');
const DIST = join(ROOT, 'dist');
const SITE = 'https://sunlucki.pl';
const films = JSON.parse(readFileSync(join(ROOT, 'src/videos.json'), 'utf8'));

// the page's modules read the browser as they load (i18n/index.ts): what they ask of it, for a language
function browser(lang) {
  globalThis.location = { pathname: langPath(lang) };
  globalThis.localStorage = { getItem: () => lang, setItem() {} };
  globalThis.document = { documentElement: { style: { setProperty() {} } }, querySelector: () => null };
}

const escape = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
const iso = (seconds) => `PT${Math.floor(seconds / 60)}M${seconds % 60}S`;
const link = (x, a) => ({ x, a });

// A language's page as blocks: { h: level, x, id? } | { p: parts } | { ul: parts[] }, a part a string or a link.
function blocks(lang, { content: c, i18n: { t, fill, LOCALE } }) {
  const out = [];
  const h = (level, x, id) => out.push({ h: level, x, id });
  const p = (...parts) => parts.some(Boolean) && out.push({ p: parts.filter(Boolean) });
  const ul = (items) => items.length && out.push({ ul: items.map((item) => (Array.isArray(item) ? item.filter(Boolean) : [item])) });
  const month = new Intl.DateTimeFormat(LOCALE, { month: 'long', year: 'numeric' });
  const when = ([from, to]) => [from, to].filter(Boolean).map((ym) => month.format(new Date(`${ym}-15T12:00:00`))).join(' – ');
  const number = (n) => n.toLocaleString(LOCALE);

  h(1, `${t.name}: ${t.role}`);
  p(`${fill(t.hero.heading, { name: t.name, role: t.hero.tagline })}. ${t.location}.`);
  ul([
    [link(c.PERSON.email, `mailto:${c.PERSON.email}`)],
    [link('LinkedIn', c.PERSON.linkedin)],
    [link('GitHub', c.PERSON.github)],
    [link(t.contact.cv, `${langPath(lang)}cv/`)],
  ]);
  p(`${t.language}: `, ...LANGS.flatMap((other, i) => [i ? ', ' : '', link(LANG_NAMES[other], langPath(other))]));

  h(2, t.manifesto.label, 'manifesto');
  p(c.PHRASES.map((phrase) => c.phraseText(phrase).replace(/\n/g, ' ')).join(' '));

  h(2, t.about.title, 'about');
  p(`${t.about.hello} ${c.ABOUT_HELLO.handle}.`);
  p(t.about.text);
  h(3, t.about.story.question);
  p(c.phraseText(t.about.story.text) + ' ' + t.about.story.philosophy);

  h(2, t.numbers.title, 'numbers');
  ul(c.NUMBERS.map((n) => `${number(n.value)}${n.suffix} ${n.label}`));

  h(2, t.stack.title, 'stack');
  p(t.stack.intro);
  for (const folder of c.STACK) {
    h(3, folder.name);
    ul(folder.items);
  }

  h(2, t.services.title, 'services');
  for (const service of c.SERVICES) {
    h(3, service.name);
    p(service.description);
  }

  h(2, t.projects.title, 'projects');
  for (const project of c.PROJECTS) {
    h(3, project.name);
    p(project.category);
    p(project.description);
    p(`${t.stack.title}: ${project.stack.join(', ')}.`);
    if (project.promo) p(`${t.projects.scenarios}: ${project.promo.chapters.map((chapter) => chapter.label).join(', ')}.`);
    if (project.stores) ul(project.stores.map((store) => [link(store.name, store.href)]));
    if (project.slides) ul(project.slides.map((slide) => [slide.url ? link(slide.label, slide.url) : slide.label, ': ', slide.frames.map((frame) => frame.alt).join('; ')]));
    if (project.live) p(link(project.liveLabel ?? t.buttons.live, project.live));
  }

  h(2, t.apps.title, 'apps');
  p(t.apps.caption);
  for (const app of c.MOBILE_APPS.apps) {
    h(3, `${app.label}: ${app.tagline}`);
    ul(app.screens.map((screen) => `${screen.caption}: ${screen.alt}`));
  }

  h(2, t.graphics.title, 'graphics');
  for (const project of Object.values(c.GRAPHICS)) {
    h(3, project.name);
    p([project.kind, project.with, when(project.when)].filter(Boolean).join(' · '));
    const things = c.PRINT_KINDS[project.slug];
    if (things) p([...new Set(things.map((kind) => t.graphics.things[kind]))].join(', ') + '.');
    if (project.client) p(`${t.graphics.client}: ${project.client}`);
    if (project.problem) p(`${t.graphics.problem}: ${project.problem}`);
    if (project.solution) p(`${t.graphics.solution}: ${project.solution}`);
  }

  h(2, t.video.title, 'video');
  p(c.VIDEO_VIEWS.map(({ platform, views }) => fill(t.video.viewsOn, { n: `${number(views / 10)} MLN`, platform })).join('. ') + '.');
  ul(
    videos(c).map((film) => [
      link(film.title, film.youtube ? `https://www.youtube.com/watch?v=${film.youtube}` : `/video/${film.slug}.mp4`),
      film.credit ? ` · ${t.video.credits[film.credit] ?? film.credit}` : '',
      ` · ${clock(film.seconds)}`,
      film.views ? ` · ${fill(t.video.views, { n: number(film.views) })}` : '',
    ]),
  );

  h(2, t.music.title, 'music');
  p(`${c.MUSIC.artist} · ${c.MUSIC.album}: `, ...c.MUSIC.links.flatMap((item, i) => [i ? ', ' : '', link(item.label, item.href)]));
  ul(c.MUSIC.tracks.map((track) => `${track.artist ? `${track.artist} · ` : ''}${track.title} · ${clock(track.seconds)}`));

  h(2, t.contact.title, 'contact');
  p(fill(t.contact.pitch, { location: t.location }) + ' ' + t.contact.b2b + '.');
  p(link(c.PERSON.email, `mailto:${c.PERSON.email}`), ' · ', link('LinkedIn', c.PERSON.linkedin), ' · ', link('GitHub', c.PERSON.github), ' · ', link(t.contact.cv, `${langPath(lang)}cv/`));
  return out;
}

// the Video section's films in its order (sections/VideoSection.tsx)
function videos(c) {
  const rank = (film) => (c.VIDEO_ORDER.includes(film.slug) ? c.VIDEO_ORDER.indexOf(film.slug) : c.VIDEO_ORDER.length);
  return [...films, ...c.YOUTUBE_FILMS].map((film, i) => ({ film, i })).sort((a, b) => rank(a.film) - rank(b.film) || a.i - b.i).map(({ film }) => film);
}

const htmlParts = (parts) => parts.map((part) => (typeof part === 'string' ? escape(part) : `<a href="${escape(part.a)}">${escape(part.x)}</a>`)).join('');
const toHtml = (list) =>
  list
    .map((b) =>
      b.h ? `<h${b.h}${b.id ? ` id="s-${b.id}"` : ''}>${escape(b.x)}</h${b.h}>` : b.p ? `<p>${htmlParts(b.p)}</p>` : `<ul>${b.ul.map((item) => `<li>${htmlParts(item)}</li>`).join('')}</ul>`,
    )
    .join('\n');
const absolute = (href) => (href.startsWith('/') ? SITE + href : href);
const mdParts = (parts) => parts.map((part) => (typeof part === 'string' ? part : `[${part.x}](${absolute(part.a)})`)).join('');
const toMarkdown = (list) => list.map((b) => (b.h ? `${'#'.repeat(b.h)} ${b.x}` : b.p ? mdParts(b.p) : b.ul.map((item) => `- ${mdParts(item)}`).join('\n'))).join('\n\n') + '\n';

// schema.org: what the page holds, tied to the person in the page's head (vite.config.ts)
function data(lang, { content: c, i18n: { t } }) {
  const me = { '@id': `${SITE}/#person` };
  const url = `${SITE}${langPath(lang)}`;
  const list = (id, name, items) => ({ '@type': 'ItemList', '@id': `${url}#${id}`, name, numberOfItems: items.length, itemListElement: items.map((item, i) => ({ '@type': 'ListItem', position: i + 1, item })) });
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        ...me,
        '@type': 'Person',
        email: `mailto:${c.PERSON.email}`,
        knowsAbout: c.STACK.flatMap((folder) => folder.items),
        hasOccupation: { '@type': 'Occupation', name: t.role, occupationLocation: { '@type': 'City', name: 'Poznań' }, skills: c.STACK.map((folder) => folder.name).join(', ') },
        makesOffer: c.SERVICES.map((service) => ({ '@type': 'Offer', itemOffered: { '@type': 'Service', name: service.name, description: service.description, provider: me } })),
      },
      list(
        'projects',
        t.projects.title,
        c.PROJECTS.map((project) => ({
          '@type': project.promo ? 'SoftwareApplication' : 'CreativeWork',
          name: project.name,
          description: project.description,
          ...(project.promo ? { applicationCategory: 'BusinessApplication', operatingSystem: 'Web, iOS' } : {}),
          ...(project.live ? { url: project.live } : {}),
          image: project.images.map((image) => SITE + image),
          keywords: project.stack.join(', '),
          creator: me,
        })),
      ),
      list(
        'apps',
        t.apps.title,
        c.MOBILE_APPS.apps.map((app) => ({ '@type': 'MobileApplication', name: app.label, description: app.tagline, operatingSystem: 'iOS', applicationCategory: 'BusinessApplication', image: app.screens.map((screen) => SITE + screen.image), creator: me })),
      ),
      list(
        'graphics',
        t.graphics.title,
        Object.values(c.GRAPHICS).map((project) => ({
          '@type': 'CreativeWork',
          name: project.name,
          description: [project.kind, project.client, project.problem, project.solution].filter(Boolean).join(' '),
          dateCreated: project.when[0],
          image: project.pictures.slice(0, 3).map((picture) => SITE + picture.src),
          creator: me,
        })),
      ),
      list(
        'video',
        t.video.title,
        videos(c).map((film) => ({
          '@type': 'CreativeWork',
          additionalType: 'https://schema.org/VideoObject',
          name: film.title,
          url: film.youtube ? `https://www.youtube.com/watch?v=${film.youtube}` : `${SITE}/video/${film.slug}.mp4`,
          thumbnailUrl: film.youtube ? `https://i.ytimg.com/vi/${film.youtube}/maxresdefault.jpg` : `${SITE}/video/${film.slug}.webp`,
          duration: iso(film.seconds),
          ...(film.credit ? { description: t.video.credits[film.credit] ?? film.credit } : {}),
          contributor: me,
        })),
      ),
      {
        '@type': 'MusicAlbum',
        '@id': `${SITE}/#album`,
        name: c.MUSIC.album,
        byArtist: { '@type': 'MusicGroup', name: c.MUSIC.artist, sameAs: c.MUSIC.links.map((item) => item.href), member: me },
        numTracks: c.MUSIC.tracks.length,
        track: c.MUSIC.tracks.map((track) => ({ '@type': 'MusicRecording', name: track.title, duration: iso(track.seconds) })),
      },
    ],
  };
}

// (shown as a plain readable page only when scripts are off: a browser that runs the page never lays it out)
const STYLE = `<style>#static{display:none}</style>
    <noscript><style>#static{display:block;max-width:46rem;margin:0 auto;padding:2rem 1.25rem;font:1rem/1.6 system-ui,sans-serif;color:#D7E2EA}#static a{color:#fff}body{background:#0C0C0C}</style></noscript>`;

const vite = await createServer({ root: ROOT, server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', logLevel: 'error' });
try {
  const index = [];
  for (const lang of LANGS) {
    browser(lang);
    vite.moduleGraph.invalidateAll();
    const page = { content: await vite.ssrLoadModule('/src/content.ts'), i18n: await vite.ssrLoadModule('/src/i18n/index.ts') };
    if (page.i18n.lang !== lang) throw new Error(`seo: asked for ${lang}, the page loaded ${page.i18n.lang}`);
    const list = blocks(lang, page);
    const path = langPath(lang);
    const file = join(DIST, path, 'index.html');
    const html = readFileSync(file, 'utf8');
    if (!html.includes('<div id="root"></div>')) throw new Error(`seo: ${path} has no empty #root to write into`);
    const head = [
      `<meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1" />`,
      `<link rel="alternate" type="text/markdown" href="${path}llms-full.txt" title="This page as Markdown" />`,
      `<script type="application/ld+json">${JSON.stringify(data(lang, page)).replace(/</g, '\\u003c')}</script>`,
      STYLE,
    ].join('\n    ');
    writeFileSync(
      file,
      html.replace('</head>', `  ${head}\n  </head>`).replace('<div id="root"></div>', `<div id="root"><main id="static">\n${toHtml(list)}\n</main></div>`),
    );
    const t = page.i18n.t;
    writeFileSync(join(DIST, path, 'llms-full.txt'), `> ${t.meta.description}\n> ${SITE}${path}\n\n${toMarkdown(list)}`);
    index.push(`- [${LANG_NAMES[lang]}](${SITE}${path}llms-full.txt): ${t.meta.title}`);
    console.log(`written ${path} (${list.length} blocks, ${Math.round(toHtml(list).length / 1024)} KB)`);
  }
  browser('en');
  vite.moduleGraph.invalidateAll();
  const { t } = await vite.ssrLoadModule('/src/i18n/index.ts');
  writeFileSync(
    join(DIST, 'llms.txt'),
    [
      `# ${t.name}`,
      `> ${t.meta.description}`,
      `The site is one page in seven languages (${SITE}/) and a CV. Each page's HTML holds all of its words without JavaScript; the same as Markdown is below.`,
      `## The whole page as Markdown\n${index.join('\n')}`,
      `## CV\n- [CV as plain text](${SITE}/cv/cv.txt): experience, projects, skills, education\n- [CV as JSON Resume](${SITE}/cv/resume.json)\n- [CV as PDF](${SITE}/cv/Bogdan_Nenadovic_CV.pdf)\n- [CV page](${SITE}/cv/)`,
      `## Contact\n- Email: bogdan@simbia.eu\n- [LinkedIn](https://www.linkedin.com/in/sunlucki)\n- [GitHub](https://github.com/Sunlucki)`,
    ].join('\n\n') + '\n',
  );
} finally {
  await vite.close();
}
