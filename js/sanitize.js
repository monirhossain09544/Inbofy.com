/**
 * Safe HTML Sanitization for untrusted incoming email bodies.
 *
 * Follows modern-web-guidance `sanitize-untrusted-html`:
 * 1. Uses native Sanitizer API (`Element.prototype.setHTML`) when available.
 * 2. Falls back to conditionally imported DOMPurify with matching strict config
 *    (ALLOW_ARIA_ATTR: false, ALLOW_DATA_ATTR: false, KEEP_CONTENT: false).
 * 3. Includes an offline strict DOM-walker safety net if CDN import is unreachable.
 */

const ALLOWED_ELEMENTS = [
  'div', 'p', 'br', 'hr',
  'h1', 'h2', 'h3', 'h4',
  'strong', 'b', 'em', 'i', 'u', 's', 'small',
  'ul', 'ol', 'li', 'blockquote', 'pre', 'code', 'span',
  'table', 'thead', 'tbody', 'tr', 'th', 'td',
  'a',
];

const ALLOWED_ATTRIBUTES = ['class', 'href', 'title', 'target', 'rel'];

let domPurifyPromise = null;

function loadDOMPurify() {
  if (!domPurifyPromise) {
    domPurifyPromise = import('https://cdn.jsdelivr.net/npm/dompurify@3.2.4/+esm')
      .then((mod) => mod.default ?? mod)
      .catch(() => null);
  }
  return domPurifyPromise;
}

/**
 * Offline strict allowlist DOM cleaner (never uses innerHTML on live container).
 */
function fallbackCleanNodes(rawHtml) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(rawHtml, 'text/html');
  const allowedSet = new Set(ALLOWED_ELEMENTS);
  const attrSet = new Set(ALLOWED_ATTRIBUTES);

  function cloneSafe(node) {
    if (node.nodeType === Node.TEXT_NODE) {
      return document.createTextNode(node.textContent || '');
    }
    if (node.nodeType !== Node.ELEMENT_NODE) {
      return null;
    }
    const tag = node.tagName.toLowerCase();
    // Match native Sanitizer API behavior: remove disallowed elements AND their content
    if (!allowedSet.has(tag)) {
      return null;
    }
    const el = document.createElement(tag);
    for (const attr of Array.from(node.attributes)) {
      const name = attr.name.toLowerCase();
      if (!attrSet.has(name)) continue;
      if (name === 'href') {
        const val = attr.value.trim();
        if (!/^https?:\/\//i.test(val) && !/^mailto:/i.test(val)) continue;
      }
      el.setAttribute(name, attr.value);
    }
    if (tag === 'a') {
      el.setAttribute('target', '_blank');
      el.setAttribute('rel', 'noopener noreferrer nofollow');
    }
    for (const child of Array.from(node.childNodes)) {
      const cleaned = cloneSafe(child);
      if (cleaned) el.appendChild(cleaned);
    }
    return el;
  }

  const frag = document.createDocumentFragment();
  for (const child of Array.from(doc.body.childNodes)) {
    const cleaned = cloneSafe(child);
    if (cleaned) frag.appendChild(cleaned);
  }
  return frag;
}

export async function safeRenderEmailHTML(container, rawHtml) {
  if ('setHTML' in Element.prototype) {
    container.setHTML(rawHtml, {
      sanitizer: {
        elements: ALLOWED_ELEMENTS,
        attributes: ALLOWED_ATTRIBUTES,
      },
    });
  } else {
    const DOMPurify = await loadDOMPurify();
    if (DOMPurify && typeof DOMPurify.sanitize === 'function') {
      container.innerHTML = DOMPurify.sanitize(rawHtml, {
        ALLOWED_TAGS: [...ALLOWED_ELEMENTS, '#text'],
        ALLOWED_ATTR: ALLOWED_ATTRIBUTES,
        ALLOW_ARIA_ATTR: false,
        ALLOW_DATA_ATTR: false,
        KEEP_CONTENT: false,
      });
    } else {
      container.replaceChildren(fallbackCleanNodes(rawHtml));
    }
  }

  // Enforce safe link targets post-sanitization
  for (const link of container.querySelectorAll('a[href]')) {
    const href = (link.getAttribute('href') || '').trim();
    if (!/^https?:\/\//i.test(href) && !/^mailto:/i.test(href)) {
      link.removeAttribute('href');
    } else {
      link.setAttribute('target', '_blank');
      link.setAttribute('rel', 'noopener noreferrer nofollow');
    }
  }
}

/**
 * Generates an RFC-822 style raw message view for developer inspection / .eml download.
 */
export function buildRawRfc822(msg) {
  const dateStr = new Date(msg.receivedAt).toUTCString();
  const domain = msg.to.split('@')[1] || 'inbofy.com';
  return [
    `Delivered-To: ${msg.to}`,
    `Received: by mx.cloudflare.net (Inbofy Edge Worker) with ESMTPS id ${msg.id}`,
    `        for <${msg.to}>; ${dateStr}`,
    `Authentication-Results: ${domain}; spf=${msg.spf.toLowerCase()}; dkim=${msg.dkim.toLowerCase()}`,
    `From: ${msg.fromName} <${msg.fromEmail}>`,
    `To: <${msg.to}>`,
    `Date: ${dateStr}`,
    `Subject: ${msg.subject}`,
    `Message-ID: <${msg.id}@${msg.fromEmail.split('@')[1]}>`,
    `MIME-Version: 1.0`,
    `Content-Type: text/plain; charset="UTF-8"`,
    ``,
    msg.text,
  ].join('\r\n');
}
