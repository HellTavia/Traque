// ⚠️ Remplace ces valeurs par celles de TON projet Firebase
// (Console Firebase → Paramètres du projet → Vos applications → Application Web → Config).
// Ces valeurs ne sont pas secrètes : la sécurité vient des règles (database.rules.json).
export const firebaseConfig = {
  apiKey: 'REMPLACER',
  authDomain: 'REMPLACER.firebaseapp.com',
  databaseURL: 'https://REMPLACER-default-rtdb.europe-west1.firebasedatabase.app',
  projectId: 'REMPLACER',
  appId: 'REMPLACER',
};

export const isConfigured = !Object.values(firebaseConfig).some((v) => String(v).includes('REMPLACER'));
