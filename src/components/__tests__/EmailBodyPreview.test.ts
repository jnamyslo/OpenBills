import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { EmailBodyPreview } from '../EmailBodyPreview';

const PAYLOAD = '<img src=x onerror=alert(document.domain)><script>alert(1)</script><p>Rechnung</p>';
const render = (html: string) => renderToStaticMarkup(createElement(EmailBodyPreview, { html }));

describe('EmailBodyPreview', () => {
  it('rendert den Mail-Inhalt in einem iframe statt direkt im DOM', () => {
    const markup = render(PAYLOAD);
    expect(markup).toContain('<iframe');
    expect(markup).not.toContain('<img');
    expect(markup).not.toContain('<script');
  });

  it('sperrt Skripte und Same-Origin-Zugriff über ein leeres sandbox-Attribut', () => {
    const markup = render(PAYLOAD);
    expect(markup).toContain('sandbox=""');
    expect(markup).not.toContain('allow-scripts');
    expect(markup).not.toContain('allow-same-origin');
  });

  it('übergibt den Inhalt über srcDoc (maskiert im Attribut)', () => {
    const markup = render('<p>Rechnung</p>');
    expect(markup).toContain('srcDoc="&lt;p&gt;Rechnung&lt;/p&gt;"');
  });

  it('sendet keinen Referrer', () => {
    expect(render('<p>x</p>')).toContain('referrerPolicy="no-referrer"');
  });
});
