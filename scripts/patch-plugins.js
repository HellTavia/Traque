// Correctifs appliqués après `npm install` : certains plugins Capacitor
// communautaires utilisent encore une syntaxe Gradle retirée du plugin Android
// Gradle 9 (utilisé par Capacitor 9). On les aligne sans toucher à leur code.
import { existsSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const root = 'node_modules/@capacitor-community';
if (!existsSync(root)) process.exit(0);

// Version d'AGP utilisée par le projet Android (si déjà généré)
let agp = null;
if (existsSync('android/build.gradle')) {
  agp = readFileSync('android/build.gradle', 'utf8').match(/com\.android\.tools\.build:gradle:([\d.]+)/)?.[1] ?? null;
}

for (const pkg of readdirSync(root)) {
  const file = join(root, pkg, 'android', 'build.gradle');
  if (!existsSync(file)) continue;
  let src = readFileSync(file, 'utf8');
  const before = src;
  src = src
    .replace(/\blintOptions\s*\{/g, 'lint {')
    .replace(/'proguard-android\.txt'/g, "'proguard-android-optimize.txt'")
    .replace(/^(\s*)compileSdkVersion\s+(?!=)/gm, '$1compileSdk = ');
  if (agp) src = src.replace(/com\.android\.tools\.build:gradle:[\d.]+/g, `com.android.tools.build:gradle:${agp}`);
  if (src !== before) {
    writeFileSync(file, src);
    console.log(`[patch-plugins] ${pkg} adapté à AGP ${agp ?? '9'}`);
  }
}
