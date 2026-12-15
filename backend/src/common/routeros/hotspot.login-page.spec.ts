import {
  defaultHtmlDirectoryFor,
  deployLoginPage,
  loginPageDirectoryFor,
  restoreLoginPage,
} from './hotspot.ops';
import type { ApiRow, RouterOsApiClient } from './routeros-api.client';

const BASE = 'https://pay.mikrolan.net/public/login-pages/tok';
const FILES = [
  { name: 'ml-aaaaaaaa.css', url: `${BASE}/ml-aaaaaaaa.css`, content: 'body{}' },
  { name: 'login.html', url: `${BASE}/login.html`, content: '<html></html>' },
];
const OPTS = { serverName: 'mikrolan', files: FILES, walledGardenHosts: ['pay.mikrolan.net'] };

/** Routeur simulé : un serveur hotspot, un profil, des fichiers et un walled-garden en mémoire. */
function makeRouter(init: {
  htmlDirectory?: string;
  /** Ce que le routeur reçoit à la place du contenu attendu, par nom de fichier. */
  tampered?: Record<string, string>;
  fetchFails?: boolean;
  garden?: ApiRow[];
  files?: ApiRow[];
}) {
  const state = {
    htmlDirectory: init.htmlDirectory ?? 'hotspot',
    files: [...(init.files ?? [])],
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
      case '/tool/fetch': {
        if (init.fetchFails) throw new Error('fetch failed');
        const path = value(words, 'dst-path') ?? '';
        const name = path.split('/').pop() ?? '';
        const sent = FILES.find((f) => f.url === value(words, 'url'))?.content ?? '';
        state.files.push({ '.id': `*f${state.files.length}`, name: path, contents: init.tampered?.[name] ?? sent });
        return [];
      }
      case '/file/print':
        return words[2] ? state.files.filter((f) => `?name=${f.name}` === words[2]) : state.files;
      case '/file/remove':
        state.files = state.files.filter((f) => `=.id=${f['.id']}` !== words[1]);
        return [];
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
    expect(state.files.map((f) => f.name)).toEqual([
      'flash/mikrolan-login/ml-aaaaaaaa.css',
      'flash/mikrolan-login/login.html',
    ]);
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

  it('fichier altéré en chemin, même de taille identique : refusé, retour au dossier précédent', async () => {
    const forged = '<html></htmX>';
    expect(forged).toHaveLength(FILES[1].content.length);
    const { client, state } = makeRouter({ tampered: { 'login.html': forged } });

    await expect(deployLoginPage(client, OPTS)).rejects.toThrow('does not match');
    expect(state.htmlDirectory).toBe('hotspot');
    expect(state.garden).toEqual([]);
  });

  it("retire les styles et scripts d'une publication précédente, rien d'autre", async () => {
    const { client, state } = makeRouter({
      htmlDirectory: 'mikrolan-login',
      files: [
        { '.id': '*a', name: 'mikrolan-login/ml-00000000.css', contents: 'old' },
        { '.id': '*b', name: 'mikrolan-login/status.html', contents: 'usine' },
        { '.id': '*c', name: 'hotspot/ml-11111111.css', contents: 'ailleurs' },
      ],
    });

    await deployLoginPage(client, OPTS);
    expect(state.files.map((f) => f.name)).toEqual([
      'mikrolan-login/status.html',
      'hotspot/ml-11111111.css',
      'mikrolan-login/ml-aaaaaaaa.css',
      'mikrolan-login/login.html',
    ]);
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
