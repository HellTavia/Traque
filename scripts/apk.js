// Compile l'APK de debug, sous Windows comme sous Linux/macOS.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

const win = process.platform === 'win32';
const gradlew = win ? 'gradlew.bat' : './gradlew';
const res = spawnSync(gradlew, ['assembleDebug'], { cwd: 'android', stdio: 'inherit', shell: win });
if (res.status !== 0) process.exit(res.status ?? 1);

const apk = 'android/app/build/outputs/apk/debug/app-debug.apk';
if (existsSync(apk)) console.log(`\n✅ APK prêt : ${apk}\n`);
