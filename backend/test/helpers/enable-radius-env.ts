// Effet de bord importé AVANT src/app.module : ConfigModule.forRoot lit
// process.env et exécute validateEnv de façon synchrone à l'évaluation du
// décorateur @Module (au require), bien avant beforeAll. RADIUS_ENABLED doit
// donc être posé ici, à l'import, pour que le module RADIUS soit actif.
process.env.RADIUS_ENABLED = 'true';
