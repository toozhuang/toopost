#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const POSTS_DIR = path.join(ROOT, 'posts');
const OUT_POSTS_DIR = path.join(ROOT, 'p');

const SITE = {
  title: 'toopost',
  subtitle: '个人总结、配置记录与持续更新的知识备忘录',
  repoUrl: 'https://github.com/toozhuang/toopost',
  siteUrl: 'https://toozhuang.github.io/toopost/',
};

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function parseFrontmatter(raw) {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return { meta: {}, body: raw };
  const meta = {};
  for (const line of match[1].split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim();
    meta[key] = val;
  }
  return { meta, body: match[2].trim() };
}

function slugifyHeading(text, used) {
  const base = text
    .replace(/<[^>]+>/g, '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-') || 'section';
  let id = base;
  let n = 2;
  while (used.has(id)) {
    id = `${base}-${n++}`;
  }
  used.add(id);
  return id;
}

function renderInline(text) {
  const codes = [];
  let s = text.replace(/`([^`]+)`/g, (_, code) => {
    const token = `\u0000CODE${codes.length}\u0000`;
    codes.push(`<code>${escapeHtml(code)}</code>`);
    return token;
  });

  s = escapeHtml(s);
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/\*([^*]+)\*/g, '<em>$1</em>');

  s = s.replace(/\u0000CODE(\d+)\u0000/g, (_, idx) => codes[Number(idx)]);
  return s;
}

function isTableSeparator(line) {
  return /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);
}

function splitTableRow(line) {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  return trimmed.split('|').map((c) => c.trim());
}

function parseMarkdown(md) {
  const lines = md.split(/\r?\n/);
  const html = [];
  const toc = [];
  const usedIds = new Set();
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) {
      i++;
      continue;
    }

    // Fenced code block
    if (/^```/.test(line.trim())) {
      const lang = line.trim().slice(3).trim();
      i++;
      const codeLines = [];
      while (i < lines.length && !/^```/.test(lines[i].trim())) {
        codeLines.push(lines[i]);
        i++;
      }
      i++;
      const langAttr = lang ? ` class="lang-${escapeHtml(lang)}"` : '';
      html.push(`<pre><code${langAttr}>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
      continue;
    }

    // Horizontal rule
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      html.push('<hr>');
      i++;
      continue;
    }

    // Heading
    const hMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (hMatch) {
      const level = hMatch[1].length;
      const rawText = hMatch[2].trim();
      const id = slugifyHeading(rawText, usedIds);
      if (level === 2 || level === 3) {
        toc.push({ level, id, text: rawText.replace(/\*\*/g, '').replace(/`/g, '') });
      }
      html.push(`<h${level} id="${id}">${renderInline(rawText)}</h${level}>`);
      i++;
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const bqLines = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        bqLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i++;
      }
      html.push(`<blockquote>${bqLines.map((l) => `<p>${renderInline(l)}</p>`).join('')}</blockquote>`);
      continue;
    }

    // Table
    if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      const thead = `<thead><tr>${headers.map((h) => `<th>${renderInline(h)}</th>`).join('')}</tr></thead>`;
      const tbody = `<tbody>${rows
        .map((r) => `<tr>${headers.map((_, idx) => `<td>${renderInline(r[idx] ?? '')}</td>`).join('')}</tr>`)
        .join('')}</tbody>`;
      html.push(`<div class="table-wrap"><table>${thead}${tbody}</table></div>`);
      continue;
    }

    // Unordered or ordered list (supports 1 level of nested sub-bullets)
    if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
      const isOrdered = /^\s*\d+\.\s+/.test(line);
      const tag = isOrdered ? 'ol' : 'ul';
      const items = [];

      while (i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i])) {
        const cur = lines[i];
        const indent = cur.match(/^(\s*)/)[1].length;
        const itemText = cur.replace(/^\s*([-*]|\d+\.)\s+/, '');
        if (indent >= 2 && items.length > 0) {
          items[items.length - 1].children.push(itemText);
        } else {
          items.push({ text: itemText, children: [] });
        }
        i++;
      }

      const rendered = items
        .map((item) => {
          const sub =
            item.children.length > 0
              ? `<ul>${item.children.map((c) => `<li>${renderInline(c)}</li>`).join('')}</ul>`
              : '';
          return `<li>${renderInline(item.text)}${sub}</li>`;
        })
        .join('');
      html.push(`<${tag}>${rendered}</${tag}>`);
      continue;
    }

    // Paragraph
    const pLines = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,4})\s+/.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i]) &&
      !/^\s*([-*]|\d+\.)\s+/.test(lines[i]) &&
      !/^\s*([-*_])\1{2,}\s*$/.test(lines[i]) &&
      !/^```/.test(lines[i].trim()) &&
      !(lines[i].includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
    ) {
      pLines.push(lines[i].trim());
      i++;
    }
    html.push(`<p>${renderInline(pLines.join(' '))}</p>`);
  }

  return { html: html.join('\n'), toc };
}

function estimateReadingMinutes(text) {
  const cjk = (text.match(/[\u4e00-\u9fff]/g) || []).length;
  const words = (text.replace(/[\u4e00-\u9fff]/g, ' ').match(/[A-Za-z0-9_]+/g) || []).length;
  return Math.max(1, Math.round((cjk + words * 1.5) / 380));
}

const SHARED_CSS = `
:root {
  --bg: #fafaf9;
  --surface: #ffffff;
  --surface-subtle: #f4f4f2;
  --text: #1c1917;
  --text-muted: #57534e;
  --text-faint: #78716c;
  --border: #e7e5e4;
  --accent: #0f766e;
  --accent-soft: #f0fdfa;
  --accent-border: #99f6e4;
  --code-bg: #f3f2ef;
  --shadow: 0 1px 2px rgba(28, 25, 23, 0.04), 0 6px 20px rgba(28, 25, 23, 0.03);
}

[data-theme="dark"] {
  --bg: #111110;
  --surface: #191918;
  --surface-subtle: #222220;
  --text: #f5f5f4;
  --text-muted: #a8a29e;
  --text-faint: #78716c;
  --border: #2c2b29;
  --accent: #2dd4bf;
  --accent-soft: rgba(45, 212, 191, 0.1);
  --accent-border: rgba(45, 212, 191, 0.28);
  --code-bg: #262523;
  --shadow: 0 1px 2px rgba(0, 0, 0, 0.25);
}

* { box-sizing: border-box; }

html {
  -webkit-text-size-adjust: 100%;
  scroll-behavior: smooth;
}

body {
  margin: 0;
  background: var(--bg);
  color: var(--text);
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif;
  font-size: 16px;
  line-height: 1.75;
  -webkit-font-smoothing: antialiased;
}

a { color: var(--accent); text-decoration: none; }
a:hover { text-decoration: underline; }

.container {
  max-width: 820px;
  margin: 0 auto;
  padding: 28px 20px 72px;
}

.topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-bottom: 20px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 32px;
}

.brand {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  color: var(--text);
  font-weight: 700;
  font-size: 1.15rem;
  letter-spacing: -0.02em;
}
.brand:hover { text-decoration: none; opacity: 0.85; }
.brand-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: var(--accent);
  display: inline-block;
}

.topbar-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

.btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text-muted);
  font-size: 13px;
  cursor: pointer;
  transition: border-color 0.15s, color 0.15s, background 0.15s;
}
.btn:hover {
  border-color: var(--accent);
  color: var(--text);
  text-decoration: none;
}

.hero { margin-bottom: 28px; }
.hero h1 {
  margin: 0 0 8px;
  font-size: clamp(1.65rem, 4vw, 2.15rem);
  letter-spacing: -0.025em;
  line-height: 1.25;
}
.hero p {
  margin: 0;
  color: var(--text-muted);
  font-size: 0.98rem;
}

.controls {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: center;
  margin-bottom: 22px;
}

.search-input {
  flex: 1 1 220px;
  padding: 10px 14px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text);
  font-size: 14px;
  outline: none;
}
.search-input:focus { border-color: var(--accent); }

.tag-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 22px;
}

.tag {
  display: inline-flex;
  align-items: center;
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 12px;
  background: var(--surface-subtle);
  color: var(--text-muted);
  border: 1px solid transparent;
  cursor: pointer;
  transition: all 0.15s;
}
.tag:hover, .tag.active {
  background: var(--accent-soft);
  color: var(--accent);
  border-color: var(--accent-border);
}

.post-list {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.post-card {
  display: block;
  padding: 20px 22px;
  border-radius: 16px;
  background: var(--surface);
  border: 1px solid var(--border);
  box-shadow: var(--shadow);
  color: inherit;
  transition: transform 0.15s, border-color 0.15s;
}
.post-card:hover {
  transform: translateY(-1px);
  border-color: var(--accent);
  text-decoration: none;
}

.post-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: center;
  font-size: 13px;
  color: var(--text-faint);
  margin-bottom: 6px;
}

.post-card h2 {
  margin: 0 0 8px;
  font-size: 1.2rem;
  line-height: 1.38;
  color: var(--text);
}

.post-card p {
  margin: 0 0 12px;
  color: var(--text-muted);
  font-size: 0.94rem;
  line-height: 1.65;
}

.card-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

/* Article page */
.article-header {
  margin-bottom: 28px;
}
.article-header h1 {
  margin: 10px 0 12px;
  font-size: clamp(1.55rem, 4.2vw, 2.1rem);
  line-height: 1.3;
  letter-spacing: -0.02em;
}
.article-summary {
  margin: 0 0 14px;
  color: var(--text-muted);
  font-size: 1rem;
}

.toc {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 14px;
  padding: 14px 18px;
  margin-bottom: 28px;
}
.toc summary {
  cursor: pointer;
  font-weight: 600;
  font-size: 14px;
  color: var(--text);
  list-style: none;
}
.toc summary::-webkit-details-marker { display: none; }
.toc ul {
  margin: 10px 0 0;
  padding-left: 18px;
  font-size: 14px;
}
.toc li { margin: 5px 0; }
.toc li.toc-h3 { margin-left: 14px; font-size: 13.5px; color: var(--text-muted); }

.prose {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 18px;
  padding: 28px 28px 34px;
  box-shadow: var(--shadow);
}

.prose h2 {
  margin: 34px 0 14px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--border);
  font-size: 1.32rem;
  line-height: 1.35;
}
.prose h2:first-child { margin-top: 0; }
.prose h3 {
  margin: 24px 0 10px;
  font-size: 1.08rem;
  line-height: 1.4;
}
.prose p { margin: 0 0 14px; }
.prose ul, .prose ol { margin: 0 0 16px; padding-left: 22px; }
.prose li { margin: 6px 0; }
.prose li > ul { margin-top: 6px; margin-bottom: 4px; }

.prose blockquote {
  margin: 18px 0;
  padding: 14px 18px;
  border-left: 3px solid var(--accent);
  background: var(--accent-soft);
  border-radius: 0 12px 12px 0;
  color: var(--text);
}
.prose blockquote p:last-child { margin-bottom: 0; }

.prose code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 0.88em;
  padding: 2px 6px;
  border-radius: 6px;
  background: var(--code-bg);
}
.prose pre {
  overflow-x: auto;
  padding: 14px 16px;
  border-radius: 12px;
  background: var(--code-bg);
  margin: 16px 0;
}
.prose pre code { padding: 0; background: none; }

.prose hr {
  border: 0;
  border-top: 1px solid var(--border);
  margin: 26px 0;
}

.table-wrap {
  width: 100%;
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
  margin: 18px 0;
  border: 1px solid var(--border);
  border-radius: 12px;
}

.prose table {
  width: 100%;
  border-collapse: collapse;
  min-width: 600px;
  font-size: 14.5px;
  line-height: 1.6;
}
.prose th, .prose td {
  text-align: left;
  vertical-align: top;
  padding: 12px 14px;
  border-bottom: 1px solid var(--border);
}
.prose thead th {
  background: var(--surface-subtle);
  font-weight: 600;
  white-space: nowrap;
}
.prose tbody tr:last-child td { border-bottom: 0; }

.footer {
  margin-top: 36px;
  padding-top: 20px;
  border-top: 1px solid var(--border);
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 10px;
  font-size: 13px;
  color: var(--text-faint);
}

.empty-state {
  text-align: center;
  padding: 40px 20px;
  color: var(--text-muted);
  background: var(--surface);
  border: 1px dashed var(--border);
  border-radius: 14px;
}

@media (max-width: 640px) {
  .container { padding: 18px 14px 56px; }
  .prose { padding: 20px 16px 24px; border-radius: 14px; }
  .post-card { padding: 16px 16px; }
}
`;

const THEME_SCRIPT = `
<script>
(function() {
  const stored = localStorage.getItem('toopost-theme');
  const preferred = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  const theme = stored || preferred;
  document.documentElement.setAttribute('data-theme', theme);
  window.toggleTheme = function() {
    const cur = document.documentElement.getAttribute('data-theme');
    const next = cur === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem('toopost-theme', next);
    const btn = document.getElementById('theme-btn');
    if (btn) btn.textContent = next === 'dark' ? '☀️ 浅色' : '🌙 深色';
  };
  document.addEventListener('DOMContentLoaded', function() {
    const btn = document.getElementById('theme-btn');
    if (btn) btn.textContent = theme === 'dark' ? '☀️ 浅色' : '🌙 深色';
  });
})();
</script>`;

function renderLayout({ title, description, body, backHref = null, rawUrl = null }) {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
  <title>${escapeHtml(title)}</title>
  <meta name="description" content="${escapeHtml(description)}">
  <style>${SHARED_CSS}</style>
  ${THEME_SCRIPT}
</head>
<body>
  <div class="container">
    <header class="topbar">
      <a class="brand" href="${backHref || './'}">
        <span class="brand-dot"></span>
        <span>${SITE.title}</span>
      </a>
      <div class="topbar-actions">
        ${backHref ? `<a class="btn" href="${backHref}">← 全部 Post</a>` : ''}
        ${rawUrl ? `<a class="btn" href="${rawUrl}" target="_blank" rel="noopener noreferrer">Markdown 源码</a>` : `<a class="btn" href="${SITE.repoUrl}" target="_blank" rel="noopener noreferrer">GitHub</a>`}
        <button id="theme-btn" class="btn" type="button" onclick="toggleTheme()">🌙 深色</button>
      </div>
    </header>
    ${body}
    <footer class="footer">
      <span>${SITE.title} · 跨终端个人备忘与总结</span>
      <a href="${SITE.repoUrl}" target="_blank" rel="noopener noreferrer">toozhuang/toopost</a>
    </footer>
  </div>
</body>
</html>
`;
}

function build() {
  fs.mkdirSync(OUT_POSTS_DIR, { recursive: true });

  const files = fs
    .readdirSync(POSTS_DIR)
    .filter((f) => f.endsWith('.md'))
    .sort()
    .reverse();

  const posts = files.map((filename) => {
    const slug = filename.replace(/\.md$/, '');
    const raw = fs.readFileSync(path.join(POSTS_DIR, filename), 'utf8');
    const { meta, body } = parseFrontmatter(raw);
    const { html, toc } = parseMarkdown(body);
    const tags = (meta.tags || '')
      .split(/[,，]/)
      .map((t) => t.trim())
      .filter(Boolean);
    const date = meta.date || slug.slice(0, 10);
    const updated = meta.updated || date;
    const title = meta.title || slug;
    const summary = meta.summary || '';
    const readMinutes = estimateReadingMinutes(body);

    return {
      slug,
      filename,
      title,
      date,
      updated,
      tags,
      summary,
      readMinutes,
      html,
      toc,
    };
  });

  // Sort by date descending
  posts.sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.slug.localeCompare(a.slug));

  // Generate individual post pages
  for (const post of posts) {
    const tocHtml =
      post.toc.length > 0
        ? `<details class="toc" open>
            <summary>目录导航（点击折叠）</summary>
            <ul>
              ${post.toc
                .map(
                  (h) =>
                    `<li class="toc-h${h.level}"><a href="#${h.id}">${escapeHtml(h.text)}</a></li>`
                )
                .join('\n')}
            </ul>
          </details>`
        : '';

    const tagsHtml = post.tags.map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join('');
    const updatedText = post.updated && post.updated !== post.date ? ` · 更新于 ${escapeHtml(post.updated)}` : '';

    const articleBody = `
      <div class="article-header">
        <div class="post-meta">
          <span>发布于 ${escapeHtml(post.date)}${updatedText}</span>
          <span>·</span>
          <span>约 ${post.readMinutes} 分钟阅读</span>
        </div>
        <h1>${escapeHtml(post.title)}</h1>
        ${post.summary ? `<p class="article-summary">${escapeHtml(post.summary)}</p>` : ''}
        <div class="card-tags">${tagsHtml}</div>
      </div>
      ${tocHtml}
      <article class="prose">
        ${post.html}
      </article>
    `;

    const pageHtml = renderLayout({
      title: `${post.title} · ${SITE.title}`,
      description: post.summary || post.title,
      body: articleBody,
      backHref: '../',
      rawUrl: `${SITE.repoUrl}/blob/master/posts/${post.filename}`,
    });

    fs.writeFileSync(path.join(OUT_POSTS_DIR, `${post.slug}.html`), pageHtml, 'utf8');
  }

  // Generate index.html
  const allTags = [...new Set(posts.flatMap((p) => p.tags))];

  const cardsHtml = posts
    .map(
      (p) => `
      <a class="post-card" href="./p/${encodeURIComponent(p.slug)}.html" data-tags="${escapeHtml(p.tags.join('|'))}" data-search="${escapeHtml((p.title + ' ' + p.summary + ' ' + p.tags.join(' ')).toLowerCase())}">
        <div class="post-meta">
          <span>${escapeHtml(p.date)}</span>
          <span>·</span>
          <span>约 ${p.readMinutes} 分钟</span>
        </div>
        <h2>${escapeHtml(p.title)}</h2>
        ${p.summary ? `<p>${escapeHtml(p.summary)}</p>` : ''}
        <div class="card-tags">${p.tags.map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join('')}</div>
      </a>`
    )
    .join('\n');

  const indexBody = `
    <section class="hero">
      <h1>${SITE.title}</h1>
      <p>${SITE.subtitle}（共 ${posts.length} 篇）</p>
    </section>
    <div class="controls">
      <input id="search-input" class="search-input" type="search" placeholder="搜索标题、关键词或标签…" oninput="filterPosts()">
    </div>
    <div class="tag-bar">
      <button type="button" class="tag active" data-tag="" onclick="selectTag(this)">全部</button>
      ${allTags.map((t) => `<button type="button" class="tag" data-tag="${escapeHtml(t)}" onclick="selectTag(this)">${escapeHtml(t)}</button>`).join('')}
    </div>
    <main id="post-list" class="post-list">
      ${cardsHtml}
    </main>
    <div id="empty-state" class="empty-state" style="display:none;">没有找到匹配的 Post</div>
    <script>
      let activeTag = '';
      function selectTag(el) {
        activeTag = el.getAttribute('data-tag') || '';
        document.querySelectorAll('.tag-bar .tag').forEach(b => b.classList.toggle('active', b === el));
        filterPosts();
      }
      function filterPosts() {
        const q = (document.getElementById('search-input').value || '').trim().toLowerCase();
        const cards = document.querySelectorAll('.post-card');
        let visible = 0;
        cards.forEach(card => {
          const tags = (card.getAttribute('data-tags') || '').split('|').filter(Boolean);
          const text = card.getAttribute('data-search') || '';
          const matchTag = !activeTag || tags.includes(activeTag);
          const matchQuery = !q || text.includes(q);
          const show = matchTag && matchQuery;
          card.style.display = show ? 'block' : 'none';
          if (show) visible++;
        });
        document.getElementById('empty-state').style.display = visible === 0 ? 'block' : 'none';
      }
    </script>
  `;

  const indexHtml = renderLayout({
    title: `${SITE.title} · 个人总结与备忘合集`,
    description: SITE.subtitle,
    body: indexBody,
  });

  fs.writeFileSync(path.join(ROOT, 'index.html'), indexHtml, 'utf8');

  // Auto-generate README.md
  const readmeLines = [
    '# toopost',
    '',
    `${SITE.subtitle}。`,
    '',
    `- 网页阅读地址（多终端直达）：${SITE.siteUrl}`,
    '- 原始 Markdown 目录：[`posts/`](./posts/)',
    '',
    '## 全部 Post',
    '',
    '| 日期 | 标题 | 标签 | 网页版 |',
    '| :--- | :--- | :--- | :--- |',
    ...posts.map(
      (p) =>
        `| ${p.date} | [${p.title}](./posts/${p.filename}) | ${p.tags.join(' / ')} | [在线阅读](${SITE.siteUrl}p/${p.slug}.html) |`
    ),
    '',
    '## 如何新增或更新 Post',
    '',
    '1. 在 `posts/` 目录下新增或编辑 `YYYY-MM-DD-slug.md`（带 YAML frontmatter）。',
    '2. 运行 `node scripts/build.mjs` 重新生成首页、文章静态页与本 `README.md`。',
    '3. 提交并推送至 `master` 分支，GitHub Pages 自动生效。',
    '',
  ];

  fs.writeFileSync(path.join(ROOT, 'README.md'), readmeLines.join('\n'), 'utf8');
  console.log(`Built ${posts.length} post(s) -> index.html, p/*.html, README.md`);
}

build();
