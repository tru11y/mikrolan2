// DOIT être le tout premier import des specs d'autorisation RADIUS : pose
// RADIUS_ENABLED et RADIUS_INTERNAL_TOKEN AVANT que le require de src/app.module
// n'évalue ConfigModule.forRoot (lecture + validation synchrone de l'env à
// l'évaluation du décorateur @Module). Sans le token ici, RadiusInternalGuard
// resterait fail-closed (aucun token accepté) et tout authorize tomberait en 403.
process.env.RADIUS_ENABLED = 'true';

/** Secret partagé que les specs envoient dans l'en-tête X-Radius-Token. */
export const RADIUS_TEST_TOKEN = 'test-radius-shared-secret';
process.env.RADIUS_INTERNAL_TOKEN = RADIUS_TEST_TOKEN;
