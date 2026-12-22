/** Opens a link of a page in the browser (only web and mail addresses). */
export function openLink(href: string | null | undefined): void {
  if (href && /^(https?|mailto):/i.test(href)) window.open(href, '_blank', 'noopener,noreferrer');
}
