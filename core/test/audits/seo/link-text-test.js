/**
 * @license
 * Copyright 2017 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'assert/strict';

import LinkTextAudit from '../../../audits/seo/link-text.js';

describe('SEO: link text audit', () => {
  it('fails when link with non descriptive text is found', () => {
    const invalidLink = {href: 'https://example.com/otherpage.html', text: 'click here', rel: '', textLang: 'en'};
    const invalidLinkDe = {href: 'https://example.com/otherpage.html', text: 'klicke hier', rel: '', textLang: 'de'};
    const invalidLinkEs = {href: 'https://example.com/otherpage.html', text: 'click aquí', rel: '', textLang: 'es'};
    const invalidLinkEnUs = {href: 'https://example.com/otherpage.html', text: 'click here', rel: '', textLang: 'en-US'};
    const invalidLinkDeDe = {href: 'https://example.com/otherpage.html', text: 'klicke hier', rel: '', textLang: 'de-DE'};
    const artifacts = {
      URL: {
        finalDisplayedUrl: 'https://example.com/page.html',
      },
      AnchorElements: [
        {href: 'https://example.com/otherpage.html', text: 'legit link text', rel: '', textLang: 'en'},
        invalidLink,
        invalidLinkDe,
        invalidLinkEs,
        {href: 'https://example.com/otherpage.html', text: 'legit link text', rel: '', textLang: 'en'},
        {href: 'https://example.com/otherpage.html', text: 'legitimer Link-Text', rel: '', textLang: 'de'},
        invalidLinkEnUs,
        invalidLinkDeDe,
      ],
    };

    const auditResult = LinkTextAudit.audit(artifacts);
    assert.equal(auditResult.score, 0);
    assert.equal(auditResult.details.items.length, 5);
    assert.equal(auditResult.details.items[0].href, invalidLink.href);
    assert.equal(auditResult.details.items[0].text, invalidLink.text);
    assert.equal(auditResult.details.items[1].href, invalidLinkDe.href);
    assert.equal(auditResult.details.items[1].text, invalidLinkDe.text);
    assert.equal(auditResult.details.items[2].href, invalidLinkEs.href);
    assert.equal(auditResult.details.items[2].text, invalidLinkEs.text);
    assert.equal(auditResult.details.items[3].href, invalidLinkEnUs.href);
    assert.equal(auditResult.details.items[3].text, invalidLinkEnUs.text);
    assert.equal(auditResult.details.items[4].href, invalidLinkDeDe.href);
    assert.equal(auditResult.details.items[4].text, invalidLinkDeDe.text);
  });

  it('matches the language of the link text case-insensitively', () => {
    const href = 'https://example.com/otherpage.html';
    const artifacts = {
      URL: {
        finalDisplayedUrl: 'https://example.com/page.html',
      },
      AnchorElements: [
        {href, text: 'click here', rel: '', textLang: 'EN'},
        {href, text: 'click here', rel: '', textLang: 'EN-us'},
        {href, text: 'klicke hier', rel: '', textLang: 'De-DE'},
        // Still only compared against the texts of its own language.
        {href, text: 'klicke hier', rel: '', textLang: 'EN'},
        {href, text: 'legit link text', rel: '', textLang: 'EN'},
      ],
    };

    const auditResult = LinkTextAudit.audit(artifacts);
    assert.equal(auditResult.score, 0);
    assert.deepEqual(
      auditResult.details.items.map(item => [item.text, item.textLang]),
      [['click here', 'EN'], ['click here', 'EN-us'], ['klicke hier', 'De-DE']]);
  });

  it('collapses whitespace inside the link text', () => {
    const href = 'https://example.com/otherpage.html';
    const texts = ['click\u00a0here', 'click\nhere', 'click  here'];
    const auditResult = LinkTextAudit.audit({
      URL: {finalDisplayedUrl: 'https://example.com/page.html'},
      AnchorElements: [
        ...texts.map(text => ({href, text, rel: '', textLang: 'en'})),
        {href, text: 'legit\nlink  text', rel: '', textLang: 'en'},
      ],
    });
    assert.equal(auditResult.score, 0);
    assert.deepEqual(auditResult.details.items.map(item => item.text), texts);
  });

  it('matches link text with decomposed characters', () => {
    const href = 'https://example.com/otherpage.html';
    const texts = ['Aqui\u0301', 'click aqui\u0301'];
    const auditResult = LinkTextAudit.audit({
      URL: {finalDisplayedUrl: 'https://example.com/page.html'},
      AnchorElements: [
        ...texts.map(text => ({href, text, rel: '', textLang: 'es'})),
        {href, text: 'informacio\u0301n legal', rel: '', textLang: 'es'},
      ],
    });
    assert.equal(auditResult.score, 0);
    assert.deepEqual(auditResult.details.items.map(item => item.text), texts);
  });

  it('considers all non descriptive link texts with unknown language', () => {
    const artifacts = {
      URL: {
        finalDisplayedUrl: 'https://example.com/page.html',
      },
      AnchorElements: [
        {href: 'https://example.com/otherpage.html', text: 'legit link text', rel: ''},
        {href: 'https://example.com/otherpage.html', text: 'click here', rel: ''},
        {href: 'https://example.com/otherpage.html', text: 'klicke hier', rel: ''},
        {href: 'https://example.com/otherpage.html', text: 'click aquí', rel: ''},
      ],
    };

    const auditResult = LinkTextAudit.audit(artifacts);
    assert.equal(auditResult.score, 0);
    assert.equal(auditResult.details.items.length, 3);
  });

  it('ignores links pointing to the main document', () => {
    const artifacts = {
      URL: {
        finalDisplayedUrl: 'https://example.com/page.html',
      },
      AnchorElements: [
        {href: 'https://example.com/otherpage.html', text: 'legit link text', rel: ''},
        {href: 'https://example.com/page.html', text: 'click here', rel: ''},
        {href: 'https://example.com/page.html#test', text: 'click here', rel: ''},
        {href: 'https://example.com/otherpage.html', text: 'legit link text', rel: ''},
      ],
    };

    const auditResult = LinkTextAudit.audit(artifacts);
    assert.equal(auditResult.score, 1);
  });

  it('ignores javascript: links', () => {
    const artifacts = {
      URL: {
        finalDisplayedUrl: 'https://example.com/page.html',
      },
      AnchorElements: [
        {href: 'javascript:alert(1)', text: 'click here', rel: ''},
        {href: 'JavaScript:window.location="/otherpage.html"', text: 'click here', rel: ''},
        {href: 'JAVASCRIPT:void(0)', text: 'click here', rel: ''},
      ],
    };

    const auditResult = LinkTextAudit.audit(artifacts);
    assert.equal(auditResult.score, 1);
  });

  it('ignores mailto: links', () => {
    const artifacts = {
      URL: {
        finalDisplayedUrl: 'https://example.com/page.html',
      },
      AnchorElements: [
        {href: 'mailto:info@example.com', text: 'click here', rel: ''},
        {href: 'mailto:mailmaster@localhost', text: 'click here', rel: ''},
      ],
    };

    const auditResult = LinkTextAudit.audit(artifacts);
    assert.equal(auditResult.score, 1);
  });

  it('ignores links with no href', () => {
    const artifacts = {
      URL: {
        finalDisplayedUrl: 'https://example.com/page.html',
      },
      AnchorElements: [
        {href: '', text: 'click here', rel: ''},
      ],
    };

    const auditResult = LinkTextAudit.audit(artifacts);
    assert.equal(auditResult.score, 1);
  });

  it('ignores links with nofollow', () => {
    const artifacts = {
      URL: {
        finalDisplayedUrl: 'https://example.com/page.html',
      },
      AnchorElements: [
        {href: 'https://example.com/a', text: 'click here', rel: 'noopener nofollow'},
        {href: 'https://example.com/b', text: 'click here', rel: 'ugc NoFollow'},
      ],
    };

    const auditResult = LinkTextAudit.audit(artifacts);
    assert.equal(auditResult.score, 1);
  });

  it('checks links where nofollow is only part of a rel token', () => {
    const {score} = LinkTextAudit.audit({
      URL: {finalDisplayedUrl: 'https://example.com/'},
      AnchorElements: [
        {href: 'https://example.com/a', text: 'click here', rel: 'nofollowed'},
      ],
    });
    assert.equal(score, 0);
  });

  it('passes when all links have descriptive texts', () => {
    const artifacts = {
      URL: {
        finalDisplayedUrl: 'https://example.com/page.html',
      },
      AnchorElements: [
        {href: 'https://example.com/otherpage.html', text: 'legit link text', rel: '', textLang: 'en'},
        {href: 'https://example.com/otherpage.html', text: 'legitimer Link-Text', rel: '', textLang: 'de'},
        {href: 'http://example.com/page.html?test=test', text: 'legit link text', rel: '', textLang: 'en'},
        {href: 'file://Users/user/Desktop/file.png', text: 'legit link text', rel: '', textLang: 'en'},
      ],
    };

    const auditResult = LinkTextAudit.audit(artifacts);
    assert.equal(auditResult.score, 1);
  });

  it('fails when link text is a full URL', () => {
    const invalidHttpsLink = {
      href: 'https://example.com/otherpage.html',
      text: 'https://example.com/otherpage.html',
      rel: '',
      textLang: 'en',
    };
    const invalidHttpLink = {
      href: 'http://example.com/otherpage.html',
      text: 'http://example.com/otherpage.html',
      rel: '',
      textLang: 'en',
    };
    const invalidUrlWithTrailingSlash = {
      href: 'https://example.com/',
      text: 'https://example.com/',
      rel: '',
      textLang: 'en',
    };
    const invalidUppercaseWithWhitespace = {
      href: 'https://example.com/docs',
      text: '  HTTPS://example.com/docs?q=1#top  ',
      rel: '',
      textLang: 'en',
    };
    const artifacts = {
      URL: {
        finalDisplayedUrl: 'https://example.com/page.html',
      },
      AnchorElements: [
        {href: 'https://example.com/otherpage.html', text: 'legit link text', rel: '', textLang: 'en'},
        invalidHttpsLink,
        invalidHttpLink,
        invalidUrlWithTrailingSlash,
        invalidUppercaseWithWhitespace,
      ],
    };

    const auditResult = LinkTextAudit.audit(artifacts);
    assert.equal(auditResult.score, 0);
    assert.equal(auditResult.details.items.length, 4);
    assert.equal(auditResult.details.items[0].href, invalidHttpsLink.href);
    assert.equal(auditResult.details.items[0].text, invalidHttpsLink.text);
    assert.equal(auditResult.details.items[1].href, invalidHttpLink.href);
    assert.equal(auditResult.details.items[1].text, invalidHttpLink.text);
    assert.equal(auditResult.details.items[2].href, invalidUrlWithTrailingSlash.href);
    assert.equal(auditResult.details.items[2].text, invalidUrlWithTrailingSlash.text);
    assert.equal(auditResult.details.items[3].href, invalidUppercaseWithWhitespace.href);
    assert.equal(auditResult.details.items[3].text, invalidUppercaseWithWhitespace.text.trim());
  });

  it('passes when link text is not a standalone HTTP/HTTPS URL', () => {
    const artifacts = {
      URL: {
        finalDisplayedUrl: 'https://example.com/page.html',
      },
      AnchorElements: [
        {href: 'https://example.com/docs', text: 'https://example.com/ - Documentation', rel: '', textLang: 'en'},
        {href: 'https://example.com/docs', text: 'https://example.com/ (opens in new tab)', rel: '', textLang: 'en'},
        {href: 'https://example.com/docs', text: 'https://example.com/\nRead the docs', rel: '', textLang: 'en'},
        {href: 'https://example.com/docs', text: 'http:foo', rel: '', textLang: 'en'},
        {href: 'https://example.com/docs', text: 'https:bar', rel: '', textLang: 'en'},
        {href: 'https://example.com/docs', text: 'https://', rel: '', textLang: 'en'},
        {href: 'https://example.com/', text: 'example.com', rel: '', textLang: 'en'},
        {href: 'https://example.com/', text: 'www.example.com', rel: '', textLang: 'en'},
        {href: 'https://example.com/file', text: 'ftp://example.com/file', rel: '', textLang: 'en'},
        {href: 'https://example.com/contact', text: 'mailto:info@example.com', rel: '', textLang: 'en'},
      ],
    };

    const auditResult = LinkTextAudit.audit(artifacts);
    assert.equal(auditResult.score, 1);
  });
});
