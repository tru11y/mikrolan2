// En-tête de corrélation : repris de la requête entrante si présent (propagation
// depuis le reverse proxy / client), sinon généré par requête. Renvoyé tel quel
// dans la réponse pour que le client puisse corréler ses appels aux logs serveur.
export const REQUEST_ID_HEADER = 'x-request-id';
