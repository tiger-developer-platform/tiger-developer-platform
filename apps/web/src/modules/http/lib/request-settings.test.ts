import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { HttpCollection, HttpCollectionNode } from '@tiger-developer-platform/contracts';

import { parseCurl } from './curl.ts';
import { parsePostman } from './postman.ts';
import { exportPostmanCollection } from './postman-export.ts';
import { createOptions, createRequest, DEFAULT_REQUEST_OPTIONS, toCurl, toSendRequest } from '@tiger-developer-platform/http-engine/request';

const custom = {
  ...DEFAULT_REQUEST_OPTIONS,
  maxRedirects: 3,
  followOriginalMethod: true,
  followAuthorizationHeader: true,
  encodeUrl: false,
  httpVersion: 'auto' as const,
  tlsDisabledProtocols: ['TLSv1', 'TLSv1.1', 'TLSv1.3'] as const,
  ciphers: ['ECDHE-RSA-AES128-GCM-SHA256', 'TLS_AES_128_GCM_SHA256'],
};

describe('request settings', () => {
  it('fill in defaults for requests saved before they existed', () => {
    assert.deepEqual(createOptions({ followRedirects: false, timeoutSeconds: 90, insecure: true }), {
      ...DEFAULT_REQUEST_OPTIONS,
      followRedirects: false,
      timeoutSeconds: 90,
      insecure: true,
    });
    // Out of range or unknown values.
    const odd = createOptions({ maxRedirects: 500, httpVersion: 'http3', tlsDisabledProtocols: ['TLSv1', 'TLSv1.1', 'TLSv1.2', 'TLSv1.3'] });
    assert.equal(odd.maxRedirects, 100);
    assert.equal(odd.httpVersion, 'http1');
    assert.deepEqual(odd.tlsDisabledProtocols, DEFAULT_REQUEST_OPTIONS.tlsDisabledProtocols);
  });

  it('tell the service only what differs from its defaults', () => {
    const plain = toSendRequest(createRequest({ url: 'https://api.test/a' }));
    assert.deepEqual(
      Object.keys(plain).filter((key) => !['method', 'url', 'headers', 'body', 'timeoutMs', 'followRedirects'].includes(key)),
      ['encodeUrl'],
    );
    const sent = toSendRequest(createRequest({ url: 'https://api.test/a', options: custom }));
    assert.equal(sent.maxRedirects, 3);
    assert.equal(sent.followOriginalMethod, true);
    assert.equal(sent.followAuthorizationHeader, true);
    assert.equal(sent.encodeUrl, undefined);
    assert.equal(sent.http2, true);
    assert.deepEqual(sent.tlsDisabledProtocols, ['TLSv1', 'TLSv1.1', 'TLSv1.3']);
    assert.deepEqual(sent.ciphers, custom.ciphers);
    // Redirect settings mean nothing when redirects are not followed.
    const manual = toSendRequest(createRequest({ url: 'https://api.test/a', options: { ...custom, followRedirects: false } }));
    assert.equal(manual.maxRedirects, undefined);
    assert.equal(manual.followOriginalMethod, undefined);
  });

  it('go through cURL and back', () => {
    const command = toCurl(createRequest({ url: 'https://api.test/a', options: custom }));
    assert.match(command, /--location-trusted --max-redirs 3 --post301 --post302 --post303 --http2/);
    assert.match(command, /--tlsv1\.2 --tls-max 1\.2/);
    assert.match(command, /--ciphers 'ECDHE-RSA-AES128-GCM-SHA256' --tls13-ciphers 'TLS_AES_128_GCM_SHA256'|--ciphers ECDHE-RSA-AES128-GCM-SHA256 --tls13-ciphers TLS_AES_128_GCM_SHA256/);
    const back = parseCurl(command).request.options;
    assert.equal(back.maxRedirects, 3);
    assert.equal(back.followOriginalMethod, true);
    assert.equal(back.followAuthorizationHeader, true);
    assert.equal(back.httpVersion, 'auto');
    assert.deepEqual(back.tlsDisabledProtocols, ['TLSv1', 'TLSv1.1', 'TLSv1.3']);
    assert.deepEqual(back.ciphers, ['ECDHE-RSA-AES128-GCM-SHA256', 'TLS_AES_128_GCM_SHA256']);
    // Plain commands keep the defaults.
    assert.deepEqual(parseCurl('curl -L https://api.test').request.options, DEFAULT_REQUEST_OPTIONS);
    assert.equal(parseCurl('curl -L --max-redirs -1 https://api.test').request.options.maxRedirects, 100);
  });

  it('go through Postman and back', () => {
    const collection: HttpCollection = {
      id: 'c1',
      name: 'Settings',
      variables: [],
      auth: null,
      script: '',
      createdAt: '',
      updatedAt: '',
    } as unknown as HttpCollection;
    const nodes = [
      { id: 'n1', collectionId: 'c1', parentId: null, kind: 'request', name: 'Custom', position: 0, request: createRequest({ url: 'https://api.test/a', options: custom }), auth: null, script: '' },
      { id: 'n2', collectionId: 'c1', parentId: null, kind: 'request', name: 'Plain', position: 1, request: createRequest({ url: 'https://api.test/b' }), auth: null, script: '' },
    ] as unknown as HttpCollectionNode[];
    const { json } = exportPostmanCollection(collection, nodes, { includeSecrets: false });
    const items = (JSON.parse(json) as { item: Array<{ name: string; protocolProfileBehavior?: unknown }> }).item;
    assert.deepEqual(items[0].protocolProfileBehavior, {
      maxRedirects: 3,
      followOriginalHttpMethod: true,
      followAuthorizationHeader: true,
      disableUrlEncoding: true,
      protocolVersion: 'auto',
      tlsDisabledProtocols: ['TLSv1', 'TLSv1_1', 'TLSv1_3'],
      tlsCipherSelection: custom.ciphers,
    });
    assert.equal(items[1].protocolProfileBehavior, undefined);

    const back = parsePostman(json);
    assert.equal(back.kind, 'collection');
    if (back.kind !== 'collection') return;
    const options = (name: string) => createRequest(back.items.find((item) => item.name === name)?.request).options;
    assert.deepEqual(options('Custom'), custom);
    assert.deepEqual(options('Plain'), DEFAULT_REQUEST_OPTIONS);
  });
});
