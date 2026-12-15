-- Rôle applicatif non-superuser pour le runtime MikroLan.
--
-- Contexte : jusqu'ici un seul rôle `mikrolan` (superuser + propriétaire) servait à la
-- fois l'application, les migrations et pgBackRest. On sépare le RUNTIME (rôle
-- `mikrolan_app`, non-superuser, DML seul) du propriétaire/migration (`mikrolan`, qui
-- garde la DDL et pgBackRest). Objectif : une compromission de l'app ne donne pas de
-- superuser SQL.
--
-- Idempotent : rejouable sans erreur.
--
-- Exécuter EN TANT QUE `mikrolan` (propriétaire), sur la base `mikrolan`. Le mot de passe
-- est passé en variable psql et N'EST JAMAIS écrit dans ce fichier versionné :
--
--   psql "postgresql://mikrolan:<DB_PASSWORD>@127.0.0.1:5544/mikrolan" \
--     -v app_password="'<mot-de-passe-mikrolan_app>'" \
--     -f create-app-role.sql
--
-- (les guillemets simples internes font partie de la valeur passée à :'app_password')

\set ON_ERROR_STOP on

-- 1. Rôle de connexion non-superuser (créé s'il manque ; mot de passe (re)posé à chaque run).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mikrolan_app') THEN
    CREATE ROLE mikrolan_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT;
  END IF;
END
$$;
ALTER ROLE mikrolan_app WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD :'app_password';

-- 2. Accès au schéma, SANS CREATE (l'app ne fait aucune DDL).
GRANT CONNECT ON DATABASE mikrolan TO mikrolan_app;
GRANT USAGE ON SCHEMA public TO mikrolan_app;

-- 3. DML sur les objets EXISTANTS.
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO mikrolan_app;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO mikrolan_app;

-- 4. DML automatique sur les objets FUTURS créés par `mikrolan` (chaque migration).
--    Sans cela, l'app perdrait l'accès aux tables ajoutées par les migrations suivantes.
ALTER DEFAULT PRIVILEGES FOR ROLE mikrolan IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO mikrolan_app;
ALTER DEFAULT PRIVILEGES FOR ROLE mikrolan IN SCHEMA public
  GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO mikrolan_app;
