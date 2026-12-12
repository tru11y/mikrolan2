# FreeRADIUS (PR3) — moteur protocole délégué à l'API

FreeRADIUS ne contient AUCUNE logique métier ni base locale : il reçoit les
Access-Request / Accounting-Request des routeurs MikroTik et délègue toute la
décision à l'API NestJS via `rlm_rest` (HTTP, loopback `127.0.0.1:3002`). La
réponse de l'API (Accept/Reject, débits, quota, Session-Timeout) est appliquée
telle quelle.

**Surface réseau : RADIUS n'est joignable QUE par le tunnel WireGuard
`wg-mgmt`.** Les sockets écoutent sur `10.20.0.1` (jamais `*`), et le firewall
n'ouvre `1812/1813` que sur `wg-mgmt` (cf. `backend/deploy/wg-mgmt.conf.example`).
Aucune ouverture sur l'IP publique.

## Pièces

| Fichier (dépôt) | Destination VPS | Rôle |
|---|---|---|
| `install-radius.sh` | — (lancé à la main, root) | installe/maj, idempotent |
| `freeradius/mods-available/rest` | `/etc/freeradius/3.0/mods-available/rest` | appels HTTP vers l'API |
| `freeradius/sites-available/mikrolan` | `/etc/freeradius/3.0/sites-available/mikrolan` | virtual server (remplace `default`) |
| `freeradius/mikrolan-secrets.conf.example` | `/etc/freeradius/3.0/mikrolan-secrets.conf` (à la main) | `X-Radius-Token` partagé |
| `freeradius/clients.conf.include.example` | doc | `$INCLUDE clients.d/` + bloc client type |
| `systemd/freeradius.service.d/mikrolan.conf` | `/etc/systemd/system/freeradius.service.d/mikrolan.conf` | ordre de démarrage, restart |
| `mikrolan-radius-sync` | `/usr/local/sbin/mikrolan-radius-sync` (root:root 0750) | wrapper root : valide, écrit `clients.d/`, **restart** freeradius, écrit l'ack |
| `systemd/mikrolan-radius-sync.path` | `/etc/systemd/system/mikrolan-radius-sync.path` | surveille le spool écrit par l'API |
| `systemd/mikrolan-radius-sync.service` | `/etc/systemd/system/mikrolan-radius-sync.service` | oneshot root : pipe le spool dans le wrapper |

## Mapping des clés JSON (rest ↔ API)

`mods-available/rest` POSTe un JSON **plat** dont les clés correspondent
exactement à `backend/src/modules/radius/dto/radius.schemas.ts`
(`authorizeSchema` / `accountingSchema`, helper `singleString`). On n'utilise
PAS l'encodage par défaut de `rlm_rest` (JSON imbriqué `{"attr":{"type","value":[...]}}`,
incompatible) : on passe par l'option `data` avec un gabarit explicite.

- authorize : `User-Name`, `NAS-IP-Address`, `Calling-Station-Id`.
- accounting : `User-Name`, `Acct-Status-Type`, `Acct-Session-Id`,
  `Acct-Unique-Session-Id`, `Acct-Input-Octets`, `Acct-Output-Octets`,
  `Acct-Input-Gigawords`, `Acct-Output-Gigawords`, `Acct-Session-Time`,
  `NAS-IP-Address`.

**Sécurité :** `NAS-IP-Address` vaut TOUJOURS `%{Packet-Src-IP-Address}` (IP
source UDP authentifiée par FreeRADIUS contre le secret par-client), JAMAIS
l'attribut `NAS-IP-Address` fourni par le NAS (falsifiable). L'API sélectionne
le tenant uniquement sur cette IP source (`resolveNas`) : un attribut client ne
peut pas désigner le tenant d'un autre (sinon bypass d'isolation cross-tenant).
La réponse `authorize` renvoie `control:Auth-Type` (`Accept`|`Reject`) et les
attributs `reply:` (dont `reply:Acct-Interim-Interval = 30`).

## Préfixe d'URL `/api`

L'API monte toutes ses routes sous `setGlobalPrefix('api')` (`backend/src/main.ts`).
Les endpoints réels sont donc **`/api/internal/radius/authorize`** et
**`/api/internal/radius/accounting`** (c'est ce qui est configuré dans
`mods-available/rest`).

## Installer / mettre à jour (manuel, root)

Le CI ne déploie rien sous `/etc/freeradius`, `/etc/systemd` ni
`/usr/local/sbin`. Tout se fait à la main sur le VPS, depuis une copie à jour du
dépôt.

```bash
# 1. Installe paquets + conf (idempotent)
sudo backend/deploy/radius/install-radius.sh

# 2. Pose le secret partagé (MÊME valeur que RADIUS_INTERNAL_TOKEN de backend/.env)
#    Groupe = utilisateur du démon : `freerad` (Debian/Ubuntu), `radiusd` (RHEL).
sudo install -o root -g freerad -m 0640 \
  backend/deploy/radius/freeradius/mikrolan-secrets.conf.example \
  /etc/freeradius/3.0/mikrolan-secrets.conf
sudo nano /etc/freeradius/3.0/mikrolan-secrets.conf   # remplacer le token

# 3. Vérifier la conf AVANT de démarrer, puis démarrer
sudo freeradius -XC          # doit afficher « Configuration appears to be OK »
sudo systemctl start freeradius
```

> Le wrapper root `mikrolan-radius-sync`, le couple d'units `path`/`service` et
> le répertoire spool sont posés par `install-radius.sh` (étape 1). **Il n'y a
> plus de règle sudoers** : l'API (`NoNewPrivileges=true`) ne peut pas `sudo` ;
> le script purge d'ailleurs l'ancienne règle `/etc/sudoers.d/mikrolan-radius`
> si elle traîne. Si l'API a été déployée APRÈS l'install, relancer
> `sudo MIKROLAN_API_USER=mikrolan backend/deploy/radius/install-radius.sh` pour
> préparer le spool (owner correct).

`install-radius.sh` supprime les symlinks `sites-enabled/default`,
`sites-enabled/inner-tunnel` et `mods-enabled/eap` (ce dernier exige une section
`Auth-Type EAP` qui ne vivait que dans `default` : laissé actif, il casse
`freeradius -XC`), active `mods-enabled/rest` et `sites-enabled/mikrolan`, et
ajoute `$INCLUDE clients.d/` à `clients.conf`.

## Flux de génération des clients (NAS)

L'API connaît les routeurs (`Router.radiusSecretEncrypted`, déchiffré par
`CryptoService`). Pour (ré)enrôler les NAS, elle génère le contenu complet de
`clients.d/mikrolan-clients.conf` (blocs `client nas_<id> { ipaddr=10.20.0.x
secret=<...> nas_type=other shortname=... }`).

L'API tourne avec `NoNewPrivileges=true` : elle **ne peut pas `sudo`**. Le
chaînon API → FreeRADIUS est donc découplé (pas de pipe sudo) :

1. L'API écrit le contenu de façon atomique (tmp voisin + `rename`) dans le
   **spool** `/opt/mikrolan2/backend/run/radius-clients.req` (seul emplacement
   inscriptible vu `ProtectSystem=strict`), en 0600.
2. L'unit systemd `mikrolan-radius-sync.path` (root) surveille ce spool ; le
   `rename`-en-place déclenche l'oneshot `mikrolan-radius-sync.service` (root).
3. Ce service **pipe le spool dans le wrapper root** sur STDIN (jamais argv →
   aucun secret en ligne de commande/journal). Le wrapper valide le format, écrit
   atomiquement `/etc/freeradius/3.0/clients.d/mikrolan-clients.conf`
   (0600 `freerad:freerad` — l'utilisateur du démon), sérialise via `flock`, puis
   `systemctl restart freeradius`. **restart et non reload (HUP)** : FreeRADIUS
   3.0.x ne recharge PAS les clients (NAS) sur SIGHUP — un routeur fraîchement
   provisionné resterait « unknown client » jusqu'au prochain restart. Les
   sessions tombent brièvement à chaque sync, acceptable car l'enrôlement d'un
   NAS est rare. Il journalise uniquement le nombre de clients et un hash court
   — jamais un secret.

### Accusé d'application (ack) — `RADIUS_SYNC_ACK`

Déposer le spool ne prouve pas que FreeRADIUS a redémarré. Après un restart
**réussi**, le wrapper écrit atomiquement un accusé
`/opt/mikrolan2/backend/run/radius-clients.ack` (0644, lisible par l'API) :

```json
{"sha256":"<hash du fichier appliqué>","appliedAt":"<ISO 8601 UTC>"}
```

Le hash est celui du `clients.conf` effectivement écrit, identique à celui que
l'API calcule sur le contenu spoolé. En cas d'échec (validation ou restart), le
wrapper n'écrit **pas** d'ack de succès mais un `radius-clients.err` (même hash) ;
aucun secret n'apparaît dans l'ack, l'err ou un journal.

Côté API (`RadiusClientsSyncService.sync()`), le comportement dépend du flag
`RADIUS_SYNC_ACK` :

- **`false` (défaut)** : `sync()` retourne dès le spool déposé (comportement
  historique). **À garder tant que le nouveau wrapper n'est pas déployé** sur le
  VPS — sinon l'API attendrait un ack qui n'arrive jamais.
- **`true`** : `sync()` poll l'ack (toutes les 500 ms, timeout 10 s) jusqu'à voir
  un ack au hash attendu et récent. Succès → `sync()` réussit. Timeout / hash
  divergent / ack périmé → `sync()` échoue, donc `syncRadiusClients` retourne
  `false` et les vouchers concernés restent **non distribuables** (fail-closed).

Séquence de déploiement : installer le nouveau wrapper (étape 1,
`install-radius.sh`), **puis** passer `RADIUS_SYNC_ACK=true` dans `backend/.env`
et `systemctl restart mikrolan-api`.

### Coupure de session : API RouterOS (principal), CoA (best-effort)

> **CoA RFC 5176 inefficace sur hotspot MikroTik** (`Disconnect-NAK` /
> `Error-Cause 406 Unsupported-Extension`, testé 2× en prod) ; la coupure réelle
> = API RouterOS (`/ip/hotspot/active/remove`, `RadiusActiveDisconnectService`,
> flag `RADIUS_ACTIVE_DISCONNECT_ENABLED`, ON par défaut). Le CoA est conservé en
> best-effort pour du matériel futur compatible — d'où `RADIUS_COA_ENABLED=false`
> par défaut.

Observabilité : si la coupure API joint le routeur mais ne trouve aucune session
active pour un code dont le quota est épuisé (`removeHotspotActiveByUser` → 0),
une alerte « coupure quota: session hotspot introuvable pour `<code>` sur routeur
`<id>` (fuite conso possible) » part via `AlertService` (dédup par cooldown).

### CoA entrant sur le routeur (`/radius incoming`)

Au provisioning d'un membre RADIUS (`provisionMember`), l'API active
`/radius incoming accept=yes port=3799` sur le routeur (op idempotente
`ensureRadiusIncoming`). Sans ça, RouterOS ignore les paquets CoA/Disconnect
émis par le VPS (`radius-coa.service`) et `disconnectVoucherEverywhere` reste
inopérant même avec `RADIUS_COA_ENABLED=true`.

**Prérequis firewall (non géré par le code) :** le port `3799/udp` doit être
joignable du VPS vers le routeur via `wg-mgmt` (cf. checklist §6).

## Rotation du token interne

1. Générer un nouveau secret.
2. Mettre à jour `RADIUS_INTERNAL_TOKEN` dans `backend/.env`.
3. Mettre la MÊME valeur dans `/etc/freeradius/3.0/mikrolan-secrets.conf`.
4. **Relancer `sudo backend/deploy/radius/install-radius.sh`** : le token est aussi
   injecté dans le virtual server (`REST-HTTP-Header`, cf. ci-dessous) — l'install
   recopie le site et réinjecte la nouvelle valeur. Le script redémarre ensuite
   freeradius via l'unit path si besoin ; sinon `sudo systemctl restart freeradius`.
5. `sudo systemctl restart mikrolan-api`.

Les deux valeurs doivent toujours coïncider, sinon toute auth est rejetée
(fail-closed).

## CHECKLIST de validation (1 routeur test)

À faire après la première installation, depuis le VPS (RADIUS n'écoute que sur
`10.20.0.1`) ou depuis le routeur test via le tunnel.

1. **Access-Accept + VSA MikroTik** — abonnement actif :
   ```bash
   radtest -t pap <user> <pass> 10.20.0.1 0 <secret>
   # Attendu : Access-Accept, avec Session-Timeout et (si débit configuré)
   # Mikrotik-Rate-Limit / Mikrotik-Total-Limit, et Acct-Interim-Interval = 30.
   ```
2. **API down → Access-Reject** (fail-closed) :
   ```bash
   sudo systemctl stop mikrolan-api
   radtest -t pap <user> <pass> 10.20.0.1 0 <secret>   # Attendu : Access-Reject
   sudo systemctl start mikrolan-api
   ```
3. **Accounting Start / Interim / Stop** (via `radclient`) :
   ```bash
   printf 'User-Name=<user>,Acct-Status-Type=Start,Acct-Session-Id=test-1,Acct-Unique-Session-Id=test-1\n' \
     | radclient -x 10.20.0.1:1813 acct <secret>
   # idem Interim-Update puis Stop (avec Acct-Input/Output-Octets, Acct-Session-Time).
   ```
4. **Écoute bornée au tunnel** — seul `10.20.0.1` doit apparaître :
   ```bash
   sudo ss -ulpn | grep ':181'    # uniquement 10.20.0.1:1812 et 10.20.0.1:1813
   ```
5. **Fermé sur l'IP publique** :
   ```bash
   nmap -sU -p 1812,1813 <IP_PUBLIQUE_VPS>   # Attendu : filtered (jamais open)
   ```
6. **CoA / Disconnect (3799)** — si `RADIUS_COA_ENABLED` : vérifier qu'un
   paquet Disconnect est accepté via `wg-mgmt` et que `3799` reste fermé sur
   l'IP publique. (Le port 3799 n'est PAS ouvert par ce PR : l'ajouter aux
   règles `wg-mgmt` le jour où le CoA sortant/entrant est activé.)

## TODO / points dépendant de la machine (à vérifier sur le VPS)

- **En-tête `X-Radius-Token` sur `rlm_rest`** : la directive `header = "..."` du
  module `rest` est acceptée par `freeradius -XC` mais **IGNORÉE à l'exécution sur
  3.0.26** (ajoutée plus tard en amont) → aucun en-tête n'était émis, l'API
  répondait 403 et toute auth échouait. Correctif durable : l'en-tête est posé via
  l'attribut de contrôle **`REST-HTTP-Header`** dans le virtual server
  (`sites-available/mikrolan`, sections `authorize`/`authenticate`/`accounting`,
  avant chaque `rest`). Le token (secret) est injecté dans ce fichier par
  `install-radius.sh` (marqueur `@RADIUS_INTERNAL_TOKEN@` → valeur réelle lue dans
  `mikrolan-secrets.conf` ou `$RADIUS_INTERNAL_TOKEN`), jamais committé en clair.
  Les lignes `header=` sont conservées (sans effet) en prévision d'une montée de
  version. Déjà actif en prod (hot-patch manuel), cette conf le rend reproductible.
- **Dictionnaire MikroTik** : `Mikrotik-Rate-Limit` / `Mikrotik-Total-Limit`
  supposent `dictionary.mikrotik` chargé (fourni par le paquet freeradius).
  Vérifier dans `freeradius -XC` qu'aucun attribut inconnu n'est signalé.
- **Pool `${thread[pool]...}`** : les références héritent de `radiusd.conf`.
  Si une variable manque sur cette version, remplacer par des valeurs fixes
  (start=1, min=1, max=4, spare=2).
- **Chaîne vide sur attribut optionnel** : le schéma refuse `""` pour les
  `optionalString` (min(1)). En pratique MikroTik envoie toujours
  `Calling-Station-Id`. Si un NAS ne l'envoie pas, `authorize` renverra 400 →
  `fail` → reject. Durcissement éventuel (tolérer `""` côté API) hors scope PR3.
