import { createHmac } from 'node:crypto';
import { verifyJekoSignature } from './jeko-signature';

const SECRET = 'whsec-test';
const BODY = '{"id":"tx-1","transactionDetails":{"reference":"abc"}}';
const SIGNATURE = createHmac('sha256', SECRET).update(BODY).digest('hex');

describe('verifyJekoSignature', () => {
  it('accepte la signature du corps brut, quelle que soit la casse hexadécimale', () => {
    expect(verifyJekoSignature(BODY, SIGNATURE, SECRET)).toBe(true);
    expect(verifyJekoSignature(BODY, SIGNATURE.toUpperCase(), SECRET)).toBe(true);
  });

  it.each([
    ['corps modifié', BODY.replace('tx-1', 'tx-2'), SIGNATURE, SECRET],
    ['autre secret', BODY, SIGNATURE, 'autre'],
    ['signature absente', BODY, undefined, SECRET],
    ['signature tronquée', BODY, SIGNATURE.slice(0, 10), SECRET],
    ['secret vide', BODY, createHmac('sha256', '').update(BODY).digest('hex'), ''],
  ])('refuse : %s', (_label, body, signature, secret) => {
    expect(verifyJekoSignature(body, signature, secret)).toBe(false);
  });
});
