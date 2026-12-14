import {
  parseStrictJson,
  DuplicateJsonKeyError,
  RadiusJsonParseError,
} from './radius-json.util';

describe('parseStrictJson', () => {
  it('parse un objet plat RADIUS normal', () => {
    const raw =
      '{"User-Name":"code1","Calling-Station-Id":"AA:BB","NAS-IP-Address":"10.0.0.1"}';
    expect(parseStrictJson(raw)).toEqual({
      'User-Name': 'code1',
      'Calling-Station-Id': 'AA:BB',
      'NAS-IP-Address': '10.0.0.1',
    });
  });

  it('rejette une clé dupliquée NAS-IP-Address injectée via Calling-Station-Id (regression audit-p2 radius-inject)', () => {
    // Charge d'attaque : Calling-Station-Id ferme la chaîne et rouvre une clé
    // NAS-IP-Address pointant vers le routeur d'un autre tenant.
    const raw =
      '{"User-Name":"code1","NAS-IP-Address":"10.0.0.1","Calling-Station-Id":"aa","NAS-IP-Address":"10.9.9.9"}';
    expect(() => parseStrictJson(raw)).toThrow(DuplicateJsonKeyError);
    try {
      parseStrictJson(raw);
    } catch (e) {
      expect((e as DuplicateJsonKeyError).key).toBe('NAS-IP-Address');
    }
  });

  it('rejette toute clé dupliquée quelle qu’elle soit', () => {
    expect(() => parseStrictJson('{"a":1,"a":2}')).toThrow(DuplicateJsonKeyError);
  });

  it('rejette une clé dupliquée imbriquée', () => {
    expect(() => parseStrictJson('{"x":{"k":1,"k":2}}')).toThrow(DuplicateJsonKeyError);
  });

  it('accepte la même clé dans deux objets distincts', () => {
    expect(parseStrictJson('[{"k":1},{"k":2}]')).toEqual([{ k: 1 }, { k: 2 }]);
  });

  it('gère chaînes échappées, nombres, booléens, null, tableaux', () => {
    const raw = '{"s":"a\\"b","n":-3.5e2,"b":true,"z":null,"arr":[1,"x",false]}';
    expect(parseStrictJson(raw)).toEqual({
      s: 'a"b',
      n: -350,
      b: true,
      z: null,
      arr: [1, 'x', false],
    });
  });

  it('ne confond pas une clé dupliquée avec une valeur chaîne contenant le même texte', () => {
    const raw = '{"NAS-IP-Address":"x\\",\\"NAS-IP-Address\\":\\"y"}';
    expect(parseStrictJson(raw)).toEqual({
      'NAS-IP-Address': 'x","NAS-IP-Address":"y',
    });
  });

  it('rejette un JSON invalide', () => {
    expect(() => parseStrictJson('{"a":}')).toThrow(RadiusJsonParseError);
    expect(() => parseStrictJson('{"a":1}trailing')).toThrow(RadiusJsonParseError);
  });
});
