const ALLOWED = new Set(['P', 'BR', 'HR', 'PRE', 'CODE', 'SPAN', 'B', 'STRONG', 'I', 'EM', 'DEL', 'S', 'UL', 'OL', 'LI', 'DL', 'DT', 'DD', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TH', 'TD', 'A', 'SUP', 'SUB', 'DIV']);
const DROPPED = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'TEMPLATE', 'SVG', 'MATH']);

/** Documentation comes from any library: only its text and simple form stay, and links to the web. */
export function cleanHtml(html: string): string {
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  for (const element of [...body.querySelectorAll('*')]) {
    const name = element.tagName.toUpperCase();
    if (DROPPED.has(name)) {
      element.remove();
      continue;
    }
    const href = name === 'A' ? element.getAttribute('href') : null;
    const style = element.className;
    for (const { name: attribute } of [...element.attributes]) element.removeAttribute(attribute);
    if (!ALLOWED.has(name) || (name === 'A' && !/^https?:\/\//i.test(href ?? ''))) {
      element.replaceWith(...element.childNodes);
    } else if (href) {
      element.setAttribute('href', href);
      element.setAttribute('target', '_blank');
      element.setAttribute('rel', 'noopener noreferrer');
    } else if (name === 'SPAN' && typeof style === 'string' && style) element.className = style;
  }
  return body.innerHTML;
}
