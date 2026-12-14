// Generates the Android (Trusted Web Activity) project for GlitchGrid.
// Run by the GitHub Actions workflow: node android/generate.js <host> <outDir> [iconBaseUrl]
const { TwaGenerator, TwaManifest, ConsoleLog } = require('@bubblewrap/core');
const path = require('path');
const fs = require('fs');

const host = process.argv[2];
const outDir = path.resolve(process.argv[3] || 'android-build');
const iconBase = process.argv[4] || `https://${host}`;
const versionCode = parseInt(process.env.VERSION_CODE || '1', 10);
if (!host) { console.error('usage: node generate.js <host> <outDir> [iconBaseUrl]'); process.exit(1); }

const manifest = new TwaManifest({
  packageId: 'com.glitchgridstudios.projectmanager',
  host,
  name: 'GlitchGrid Project Manager',
  launcherName: 'GlitchGrid',
  display: 'standalone',
  orientation: 'default',
  themeColor: '#111216',
  themeColorDark: '#111216',
  navigationColor: '#111216',
  navigationColorDark: '#111216',
  navigationDividerColor: '#111216',
  navigationDividerColorDark: '#111216',
  backgroundColor: '#111216',
  enableNotifications: false,
  startUrl: '/?source=app',
  iconUrl: `${iconBase}/icons/icon-512.png`,
  maskableIconUrl: `${iconBase}/icons/maskable-512.png`,
  splashScreenFadeOutDuration: 300,
  signingKey: { path: './android.keystore', alias: 'glitchgrid' },
  appVersion: `1.0.${versionCode}`,
  appVersionCode: versionCode,
  fallbackType: 'customtabs',
  enableSiteSettingsShortcut: false,
  minSdkVersion: 24,
  generatorApp: 'glitchgrid-ci',
});

(async () => {
  await new TwaGenerator().createTwaProject(outDir, manifest, new ConsoleLog('twa'));
  // Build without code shrinking: the app is tiny, and shrinking is the most likely
  // thing to break a Trusted Web Activity on some phones.
  const gradleFile = path.join(outDir, 'app', 'build.gradle');
  const gradle = fs.readFileSync(gradleFile, 'utf8').replace(/minifyEnabled true/g, 'minifyEnabled false');
  fs.writeFileSync(gradleFile, gradle);
  console.log('Android project generated in', outDir, 'for', host, 'version', versionCode);
})().catch((e) => { console.error(e); process.exit(1); });
