// Vérifie que src/firebase-config.js a bien été rempli.
import { readFileSync } from 'node:fs';
const src = readFileSync('src/firebase-config.js', 'utf8');
if (src.includes('REMPLACER')) {
  console.error('\n❌ src/firebase-config.js contient encore des « REMPLACER ».');
  console.error('   Colle la configuration de ton projet Firebase (étape 1 du README).\n');
  process.exit(1);
}
if (!/databaseURL:\s*'https:\/\//.test(src)) {
  console.error('\n❌ databaseURL manquant dans src/firebase-config.js (crée d’abord la Realtime Database).\n');
  process.exit(1);
}
console.log('✅ Configuration Firebase présente.');
