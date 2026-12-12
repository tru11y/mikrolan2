import {
  defaultHtmlDirectoryFor,
  deployLoginPage,
  loginPageDirectoryFor,
  restoreLoginPage,
} from './hotspot.ops';
import type { ApiRow, RouterOsApiClient } from './routeros-api.client';

const URL = 'https://pay.mikrolan.net/public/login-pages/tok/login.html';
const OPTS = { serverName: 'mikrolan', url: URL, expectedBytes: 6000, walledGardenHosts: ['pay.mikrolan.net'] };

/** Routeur simulé : un serveur hotspot, un profil, des fichiers et un walled-garden en mémoire. */
function makeRouter(init: { htmlDirectory?: string; fetchedSize?: number; fetchFails?: boolean; garden?: ApiRow[] }) {
  const state = {
    htmlDirectory: init.htmlDirectory ?? 'hotspot',
    files: [] as ApiRow[],
    garden: [...(init.garden ?? [])],
    sets: [] as string[],
  };
  const value = (words: string[], key: string) =>
    words.find((w) => w.startsWith(`=${key}=`))?.slice(key.length + 2);
  const command = jest.fn(async (words: string[]): Promise<ApiRow[]> => {
    switch (words[0]) {
      case '/ip/hotspot/print':
        return [{ '.id': '*s', name: 'mikrolan', profile: 'hsprof' }];
      case '/ip/hotspot/profile/print':
        return [{ '.id': '*p', name: 'hsprof', 'html-directory': state.htmlDirectory }];
      case '/ip/hotspot/profile/set':
        state.htmlDirectory = value(words, 'html-directory') ?? state.htmlDirectory;
        state.sets.push(state.htmlDirectory);
        return [];
      case '/tool/fetch':
        if (init.fetchFails) throw new Error('fetch failed');
        state.files.push({ name: value(words, 'dst-path') ?? '', size: String(init.fetchedSize ?? 6000) });
        return [];
      case '/file/print':
        return state.files.filter((f) => `?name=${f.name}` === words[2]);
      case '/ip/hotspot/walled-garden/ip/print':
        return state.garden;
      case '/ip/hotspot/walled-garden/ip/add':
        state.garden.push({ '.id': `*g${state.garden.length}`, 'dst-host': value(words, 'dst-host') ?? '', comment: value(words, 'comment') ?? '' });
        return [];
      case '/ip/hotspot/walled-garden/ip/remove':
        state.garden = state.garden.filter((g) => `=.id=${g['.id']}` !== words[1]);
        return [];
      default:
        return [];
    }
  });
  return { client: { command } as unknown as RouterOsApiClient, state };
}

describe('dossiers de la page de connexion', () => {
  it.each([
    ['hotspot', 'mikrolan-login'],
    ['flash/hotspot', 'flash/mikrolan-login'],
    ['disk1/pages/hs', 'disk1/pages/mikrolan-login'],
  ])('à côté de « %s » → « %s »', (current, expected) => {
    expect(loginPageDirectoryFor(current)).toBe(expected);
  });

  it("retrouve le dossier d'usine du même support", () => {
    expect(defaultHtmlDirectoryFor('flash/mikrolan-login')).toBe('flash/hotspot');
    expect(defaultHtmlDirectoryFor('mikrolan-login')).toBe('hotspot');
  });
});

describe('deployLoginPage', () => {
  it('bascule sur notre dossier, télécharge la page et ouvre le portail', async () => {
    const { client, state } = makeRouter({ htmlDirectory: 'flash/hotspot' });

    await expect(deployLoginPage(client, OPTS)).resolves.toEqual({
      directory: 'flash/mikrolan-login',
      previousDirectory: 'flash/hotspot',
    });
    expect(state.htmlDirectory).toBe('flash/mikrolan-login');
    expect(state.files).toEqual([{ name: 'flash/mikrolan-login/login.html', size: '6000' }]);
    expect(state.garden.map((g) => g['dst-host'])).toEqual(['pay.mikrolan.net']);
  });

  it('changement de modèle : le dossier précédent reste celui d\'origine', async () => {
    const { client, state } = makeRouter({ htmlDirectory: 'mikrolan-login' });

    await expect(deployLoginPage(client, OPTS)).resolves.toEqual({
      directory: 'mikrolan-login',
      previousDirectory: null,
    });
    expect(state.sets).toEqual([]);
  });

  it('téléchargement en échec : retour immédiat au dossier précédent', async () => {
    const { client, state } = makeRouter({ fetchFails: true });

    await expect(deployLoginPage(client, OPTS)).rejects.toThrow('fetch failed');
    expect(state.sets).toEqual(['mikrolan-login', 'hotspot']);
    expect(state.garden).toEqual([]);
  });

  it('fichier tronqué : refusé, retour au dossier précédent', async () => {
    const { client, state } = makeRouter({ fetchedSize: 120 });

    await expect(deployLoginPage(client, OPTS)).rejects.toThrow('not written');
    expect(state.htmlDirectory).toBe('hotspot');
  });

  it('walled-garden : retire nos hôtes périmés, garde ceux des autres, sans doublon', async () => {
    const { client, state } = makeRouter({
      garden: [
        { '.id': '*1', 'dst-host': 'pay.mikrolan.net', comment: 'mikrolan-pay' },
        { '.id': '*2', 'dst-host': 'ancien.example', comment: 'mikrolan-pay' },
        { '.id': '*3', 'dst-host': 'banque.example', comment: 'opérateur' },
      ],
    });

    await deployLoginPage(client, OPTS);
    expect(state.garden.map((g) => g['.id'])).toEqual(['*1', '*3']);
  });
});

describe('restoreLoginPage', () => {
  it("remet l'ancien dossier et referme nos hôtes seulement", async () => {
    const { client, state } = makeRouter({
      htmlDirectory: 'mikrolan-login',
      garden: [
        { '.id': '*1', 'dst-host': 'pay.mikrolan.net', comment: 'mikrolan-pay' },
        { '.id': '*3', 'dst-host': 'banque.example', comment: 'opérateur' },
      ],
    });

    await restoreLoginPage(client, { serverName: 'mikrolan', previousDirectory: 'hotspot' });
    expect(state.htmlDirectory).toBe('hotspot');
    expect(state.garden.map((g) => g['.id'])).toEqual(['*3']);
  });
});
